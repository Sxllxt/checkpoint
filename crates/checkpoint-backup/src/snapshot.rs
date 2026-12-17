use anyhow::Result;
use checkpoint_core::models::{Backup, SyncStatus};
use chrono::Utc;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};
use tracing::{debug, info};
use uuid::Uuid;

/// Motor de snapshots/versões de saves.
#[allow(dead_code)]
pub struct SnapshotManager {
    /// Diretório raiz de backups locais.
    backup_root: PathBuf,
    /// Número máximo de versões a manter por arquivo.
    max_versions: u32,
}

impl SnapshotManager {
    pub fn new(backup_root: PathBuf, max_versions: u32) -> Self {
        Self {
            backup_root,
            max_versions,
        }
    }

    /// Cria um snapshot do arquivo de save, retornando o Backup criado.
    /// Para compatibilidade, delega para `create_snapshot_in_location` sem raiz de localização.
    pub async fn create_snapshot(
        &self,
        file_id: Uuid,
        game_name: &str,
        source_path: &Path,
        next_version: u32,
    ) -> Result<Backup> {
        self.create_snapshot_in_location(file_id, game_name, source_path, None, next_version)
            .await
    }

    /// Cria um snapshot preservando a subpasta relativa dentro de `location_root`
    /// (ex: `ManualSave-14/sav.dat` → `backup_root/<game>/latest/ManualSave-14/sav.dat`),
    /// impedindo que múltiplos slots com o mesmo nome de arquivo se sobrescrevam.
    pub async fn create_snapshot_in_location(
        &self,
        file_id: Uuid,
        game_name: &str,
        source_path: &Path,
        location_root: Option<&Path>,
        next_version: u32,
    ) -> Result<Backup> {
        let rel_path = compute_relative_save_path(source_path, location_root)?;
        let safe_game_name = sanitize_name(game_name);

        let version_dir = self.backup_root.join(&safe_game_name).join("latest");
        let daily_dir = self.backup_root.join(&safe_game_name).join("daily");

        let dest = version_dir.join(&rel_path);
        let dest_daily = daily_dir.join(&rel_path);

        if let Some(parent) = dest.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }
        if let Some(parent) = dest_daily.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }

        tokio::fs::copy(source_path, &dest).await?;

        let mut update_daily = true;
        if dest_daily.exists() {
            if let Ok(meta) = tokio::fs::metadata(&dest_daily).await {
                if let Ok(mod_time) = meta.modified() {
                    let mod_dt: chrono::DateTime<chrono::Local> = mod_time.into();
                    if mod_dt.date_naive() == chrono::Local::now().date_naive() {
                        update_daily = false;
                    }
                }
            }
        }
        if update_daily {
            let _ = tokio::fs::copy(source_path, &dest_daily).await;
        }

        info!(
            "Snapshot criado: {} → {}",
            source_path.display(),
            dest.display()
        );

        let backup = Backup {
            id: Uuid::new_v4(),
            file_id,
            version: next_version,
            cloud_path: None,
            drive_file_id: None,
            content_hash: None,
            sync_status: SyncStatus::Pending,
            created_at: Utc::now(),
        };

        Ok(backup)
    }

    /// Retorna o caminho do objeto imutável endereçado por hash BLAKE3:
    /// `<backup_root>/<safe_game>/objects/<hash[..2]>/<hash>`.
    pub fn object_path(&self, game_name: &str, content_hash: &str) -> PathBuf {
        let safe_game_name = sanitize_name(game_name);
        let prefix = if content_hash.len() >= 2 {
            &content_hash[..2]
        } else {
            "00"
        };
        self.backup_root
            .join(safe_game_name)
            .join("objects")
            .join(prefix)
            .join(content_hash)
    }

    /// Armazena uma cópia física imutável do arquivo em `objects/<hash[..2]>/<hash>`.
    /// Se o objeto já existir (mesmo conteúdo), não duplica nem reescreve no disco.
    pub async fn store_content_object(
        &self,
        game_name: &str,
        source_path: &Path,
        content_hash: &str,
    ) -> Result<PathBuf> {
        if content_hash.len() < 4 || !content_hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            anyhow::bail!(
                "Hash BLAKE3 inválido para objeto imutável: '{}'",
                content_hash
            );
        }

        let obj_path = self.object_path(game_name, content_hash);
        if obj_path.exists() {
            return Ok(obj_path);
        }

        if let Some(parent) = obj_path.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }

        let tmp_path = obj_path.with_extension(format!("tmp_{}", Uuid::new_v4().simple()));
        if let Err(e) = tokio::fs::copy(source_path, &tmp_path).await {
            let _ = tokio::fs::remove_file(&tmp_path).await;
            return Err(e.into());
        }

        if let Err(e) = tokio::fs::rename(&tmp_path, &obj_path).await {
            let _ = tokio::fs::remove_file(&tmp_path).await;
            // Em caso de corrida concorrente onde outro worker criou o mesmo objeto:
            if obj_path.exists() {
                return Ok(obj_path);
            }
            return Err(e.into());
        }

        debug!("Objeto imutável gravado: {}", obj_path.display());
        Ok(obj_path)
    }

    /// Remove um objeto imutável em `objects/<hash[..2]>/<hash>` quando não houver mais referências no banco.
    pub async fn remove_content_object(&self, game_name: &str, content_hash: &str) -> Result<()> {
        if content_hash.len() < 4 || !content_hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Ok(());
        }
        let obj_path = self.object_path(game_name, content_hash);
        if obj_path.exists() {
            tokio::fs::remove_file(&obj_path).await?;
            debug!("Objeto imutável podado: {}", obj_path.display());
        }
        Ok(())
    }

    /// Restaura um backup para o caminho de destino.
    /// Segurança:
    /// 1. Valida a existência da versão de origem ANTES de qualquer modificação no disco;
    /// 2. Cria backup de segurança único (sem nunca sobrescrever backups anteriores);
    /// 3. Realiza a restauração de forma atômica via arquivo temporário e rename;
    /// 4. Preserva o destino original em caso de qualquer falha na cópia.
    pub async fn restore_snapshot(
        &self,
        file_id: Uuid,
        game_name: &str,
        version: u32,
        dest_path: &Path,
    ) -> Result<Option<PathBuf>> {
        let filename = dest_path
            .file_name()
            .ok_or_else(|| anyhow::anyhow!("Caminho de destino inválido: sem nome de arquivo"))?;

        let dest_parent = dest_path.parent().unwrap_or_else(|| Path::new("."));
        if !dest_parent.exists() {
            tokio::fs::create_dir_all(dest_parent).await?;
        }

        let safe_game_name = sanitize_name(game_name);

        // Validação antecipada da versão de origem (nunca alterar o disco se a versão não existir)
        let version_dir = self.backup_root.join(&safe_game_name).join("latest");

        let mut source = version_dir.join(filename);
        if !source.exists() {
            let daily_source = self
                .backup_root
                .join(&safe_game_name)
                .join("daily")
                .join(filename);
            if daily_source.exists() {
                source = daily_source;
            }
        }

        if !source.exists() {
            anyhow::bail!(
                "Versão {} do arquivo {} não encontrada em {}",
                version,
                file_id,
                version_dir.display()
            );
        }

        if source.is_dir() {
            anyhow::bail!(
                "Restauração recursiva de diretórios não é suportada diretamente em restore_snapshot: {}",
                source.display()
            );
        }

        // Passo 1: backup de segurança com identificador único resistente a colisões
        let safety_path = if dest_path.exists() {
            let orig_name = filename.to_string_lossy();
            let mut candidate;
            let mut counter = 0u32;
            loop {
                let unique_suffix = format!("{}_{:04x}", Uuid::new_v4().simple(), counter);
                let safety_name = format!("{}.savevault_safety_{}", orig_name, unique_suffix);
                candidate = dest_parent.join(safety_name);
                if !candidate.exists() {
                    break;
                }
                counter += 1;
            }

            tokio::fs::copy(dest_path, &candidate).await.map_err(|e| {
                anyhow::anyhow!(
                    "Falha ao criar backup de segurança em '{}': {}",
                    candidate.display(),
                    e
                )
            })?;
            debug!("Backup de segurança criado: {}", candidate.display());
            Some(candidate)
        } else {
            None
        };

        // Passo 2: cópia atômica via arquivo temporário no mesmo diretório de destino
        let orig_name = filename.to_string_lossy();
        let tmp_path = dest_parent.join(format!(
            "{}.restore_tmp_{}",
            orig_name,
            Uuid::new_v4().simple()
        ));

        if let Err(e) = tokio::fs::copy(&source, &tmp_path).await {
            let _ = tokio::fs::remove_file(&tmp_path).await;
            anyhow::bail!("Falha ao copiar versão {} para staging: {}", version, e);
        }

        // Move/renomeia atomicamente sobre o destino
        if let Err(e) = tokio::fs::rename(&tmp_path, dest_path).await {
            let _ = tokio::fs::remove_file(&tmp_path).await;
            anyhow::bail!(
                "Falha ao aplicar restauração atômica em '{}': {}. Destino permanece intacto.",
                dest_path.display(),
                e
            );
        }

        info!(
            "Restauração concluída: {} → {}",
            source.display(),
            dest_path.display()
        );
        Ok(safety_path)
    }

    /// Remove o diretório físico do snapshot correspondente à versão.
    /// Ex.: `backup_root/file_id/v{version}`
    pub async fn remove_snapshot_version(
        &self,
        _file_id: Uuid,
        _game_name: &str,
        _version: u32,
    ) -> Result<()> {
        // O novo design não usa pastas v{}, usa apenas `latest` e `daily` que se sobrescrevem.
        // A nuvem gerencia as versões. Nada a deletar localmente.
        Ok(())
    }
}

/// Sanitiza o nome do jogo para ser um nome de diretório válido em todos os sistemas operacionais.
pub fn sanitize_name(name: &str) -> String {
    name.replace(&['\\', '/', ':', '*', '?', '"', '<', '>', '|'][..], "_")
}

/// Calcula o caminho relativo seguro de `source_path` dentro de `location_root`,
/// preservando subpastas de slots de save (ex: `ManualSave-14\sav.dat`).
///
/// - Compara prefixos de forma case-insensitive (compatível com caminhos Windows).
/// - Se `location_root` for `None`, igual ao próprio arquivo, ou não for ancestral
///   de `source_path`, retorna apenas o `file_name()`.
/// - Rejeita componentes inseguros (`..`, prefixos de drive) garantindo que o resultado
///   nunca escape do diretório de backup.
pub fn compute_relative_save_path(
    source_path: &Path,
    location_root: Option<&Path>,
) -> Result<PathBuf> {
    let filename = source_path
        .file_name()
        .ok_or_else(|| anyhow::anyhow!("Caminho inválido: sem nome de arquivo"))?;

    let Some(root) = location_root else {
        return Ok(PathBuf::from(filename));
    };

    let src_comps: Vec<std::path::Component<'_>> = source_path.components().collect();
    let root_comps: Vec<std::path::Component<'_>> = root.components().collect();

    if root_comps.is_empty() || src_comps.len() <= root_comps.len() {
        return Ok(PathBuf::from(filename));
    }

    let prefix_matches = root_comps.iter().zip(src_comps.iter()).all(|(a, b)| {
        a.as_os_str().to_string_lossy().to_lowercase()
            == b.as_os_str().to_string_lossy().to_lowercase()
    });

    if !prefix_matches {
        return Ok(PathBuf::from(filename));
    }

    let mut rel = PathBuf::new();
    for comp in &src_comps[root_comps.len()..] {
        match comp {
            std::path::Component::Normal(part) => rel.push(part),
            _ => return Ok(PathBuf::from(filename)),
        }
    }

    if rel.as_os_str().is_empty() {
        Ok(PathBuf::from(filename))
    } else {
        Ok(rel)
    }
}

/// Estatísticas retornadas pela coleta de objetos órfãos em `objects/<xx>/<hash>`.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct OrphanCleanupStats {
    pub removed_files: usize,
    pub freed_bytes: u64,
}

/// Calcula o diretório de backup seguro para um jogo dentro de `backup_root`,
/// garantindo que o caminho resultante é um filho direto válido (nunca vazio, `.` ou `..`).
pub fn safe_game_backup_dir(backup_root: &Path, game_name: &str) -> Option<PathBuf> {
    let trimmed = game_name.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return None;
    }
    let safe_name = sanitize_name(trimmed);
    if safe_name.is_empty()
        || safe_name == "."
        || safe_name == ".."
        || safe_name.contains('/')
        || safe_name.contains('\\')
    {
        return None;
    }
    let candidate = backup_root.join(&safe_name);
    if candidate == backup_root || candidate.parent() != Some(backup_root) {
        return None;
    }
    Some(candidate)
}

/// Calcula o tamanho total em bytes dos arquivos regulares dentro de um diretório (sem seguir symlinks).
pub fn dir_size_bytes(dir: &Path) -> u64 {
    if !dir.exists() || !dir.is_dir() {
        return 0;
    }
    let mut total = 0u64;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(current) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&current) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            if ft.is_dir() {
                stack.push(entry.path());
            } else if ft.is_file() {
                if let Ok(meta) = entry.metadata() {
                    total = total.saturating_add(meta.len());
                }
            }
        }
    }
    total
}

/// Remove arquivos físicos em `<backup_root>/*/objects/<xx>/<hash>` cujo `<hash>`
/// não esteja presente em `referenced_hashes`.
///
/// Regras de segurança:
/// - **Nunca** toca em `latest/` ou `daily/`.
/// - Ignora arquivos `.tmp*` ou nomes que não sejam hashes hexadecimais válidos (`len >= 32`).
/// - Ignora arquivos modificados mais recentemente que `min_age` para evitar corrida com backups recém-gravados.
pub fn collect_orphan_objects(
    backup_root: &Path,
    referenced_hashes: &HashSet<String>,
    min_age: Duration,
) -> Result<OrphanCleanupStats> {
    let mut stats = OrphanCleanupStats::default();
    if !backup_root.exists() || !backup_root.is_dir() {
        return Ok(stats);
    }

    let now = SystemTime::now();
    let game_dirs = match std::fs::read_dir(backup_root) {
        Ok(rd) => rd,
        Err(_) => return Ok(stats),
    };

    for game_entry in game_dirs.flatten() {
        let Ok(game_ft) = game_entry.file_type() else {
            continue;
        };
        if !game_ft.is_dir() || game_ft.is_symlink() {
            continue;
        }
        let objects_dir = game_entry.path().join("objects");
        if !objects_dir.exists() || !objects_dir.is_dir() {
            continue;
        }

        let Ok(buckets) = std::fs::read_dir(&objects_dir) else {
            continue;
        };
        for bucket_entry in buckets.flatten() {
            let Ok(bucket_ft) = bucket_entry.file_type() else {
                continue;
            };
            if !bucket_ft.is_dir() || bucket_ft.is_symlink() {
                continue;
            }
            let bucket_path = bucket_entry.path();
            let Ok(obj_entries) = std::fs::read_dir(&bucket_path) else {
                continue;
            };

            for obj_entry in obj_entries.flatten() {
                let Ok(obj_ft) = obj_entry.file_type() else {
                    continue;
                };
                if !obj_ft.is_file() || obj_ft.is_symlink() {
                    continue;
                }
                let file_name = obj_entry.file_name();
                let Some(name_str) = file_name.to_str() else {
                    continue;
                };
                // Ignora temporários e qualquer arquivo que não seja hash hexadecimal válido
                if name_str.contains(".tmp")
                    || name_str.len() < 32
                    || !name_str.bytes().all(|b| b.is_ascii_hexdigit())
                {
                    continue;
                }

                let hash_lower = name_str.to_ascii_lowercase();
                if referenced_hashes.contains(&hash_lower) || referenced_hashes.contains(name_str) {
                    continue;
                }

                let Ok(meta) = obj_entry.metadata() else {
                    continue;
                };
                if !min_age.is_zero() {
                    if let Ok(modified) = meta.modified() {
                        if let Ok(age) = now.duration_since(modified) {
                            if age < min_age {
                                continue;
                            }
                        } else {
                            // Timestamp no futuro (clock skew) — preserva por segurança
                            continue;
                        }
                    }
                }

                let size = meta.len();
                if std::fs::remove_file(obj_entry.path()).is_ok() {
                    stats.removed_files += 1;
                    stats.freed_bytes = stats.freed_bytes.saturating_add(size);
                }
            }

            // Limpa subpasta <xx> se ficou vazia (best-effort)
            let _ = std::fs::remove_dir(&bucket_path);
        }
    }

    Ok(stats)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[tokio::test]
    async fn multi_slot_subfolders_do_not_overwrite_each_other() {
        let tmp = tempdir().unwrap();
        let game_root = tmp.path().join("Cyberpunk 2077");
        let slot_a = game_root.join("AutoSave-0");
        let slot_b = game_root.join("ManualSave-14");
        let backup_root = tmp.path().join("backups");

        std::fs::create_dir_all(&slot_a).unwrap();
        std::fs::create_dir_all(&slot_b).unwrap();

        let file_a = slot_a.join("sav.dat");
        let file_b = slot_b.join("sav.dat");
        std::fs::write(&file_a, b"SLOT_A_DATA").unwrap();
        std::fs::write(&file_b, b"SLOT_B_DATA").unwrap();

        let mgr = SnapshotManager::new(backup_root.clone(), 10);
        mgr.create_snapshot_in_location(
            Uuid::new_v4(),
            "Cyberpunk 2077",
            &file_a,
            Some(&game_root),
            1,
        )
        .await
        .unwrap();
        mgr.create_snapshot_in_location(
            Uuid::new_v4(),
            "Cyberpunk 2077",
            &file_b,
            Some(&game_root),
            1,
        )
        .await
        .unwrap();

        let latest_a = backup_root
            .join("Cyberpunk 2077")
            .join("latest")
            .join("AutoSave-0")
            .join("sav.dat");
        let latest_b = backup_root
            .join("Cyberpunk 2077")
            .join("latest")
            .join("ManualSave-14")
            .join("sav.dat");

        assert_eq!(std::fs::read(&latest_a).unwrap(), b"SLOT_A_DATA");
        assert_eq!(std::fs::read(&latest_b).unwrap(), b"SLOT_B_DATA");
    }

    #[test]
    fn collect_orphan_objects_removes_unreferenced_and_preserves_referenced_and_latest() {
        let tmp = tempdir().unwrap();
        let backup_root = tmp.path().join("backups");
        let game_dir = backup_root.join("Blasphemous");

        let hash_kept = "aabbccdd11223344556677889900aabbccdd11223344556677889900aabbccdd";
        let hash_orphan = "ffeeddcc11223344556677889900ffeeddcc11223344556677889900ffeeddcc";

        let kept_path = game_dir.join("objects").join("aa").join(hash_kept);
        let orphan_path = game_dir.join("objects").join("ff").join(hash_orphan);
        let tmp_obj_path = game_dir
            .join("objects")
            .join("ff")
            .join(format!("{}.tmp_1234", hash_orphan));
        let latest_path = game_dir.join("latest").join("savegame_0.save");
        let daily_path = game_dir.join("daily").join("savegame_0.save");

        std::fs::create_dir_all(kept_path.parent().unwrap()).unwrap();
        std::fs::create_dir_all(orphan_path.parent().unwrap()).unwrap();
        std::fs::create_dir_all(latest_path.parent().unwrap()).unwrap();
        std::fs::create_dir_all(daily_path.parent().unwrap()).unwrap();

        std::fs::write(&kept_path, b"KEPT_DATA").unwrap();
        std::fs::write(&orphan_path, b"ORPHAN_PAYLOAD_12345").unwrap();
        std::fs::write(&tmp_obj_path, b"IN_FLIGHT_TMP").unwrap();
        std::fs::write(&latest_path, b"LATEST_SAVE").unwrap();
        std::fs::write(&daily_path, b"DAILY_SAVE").unwrap();

        let mut refs = HashSet::new();
        refs.insert(hash_kept.to_string());

        // Com min_age alto (10 min), o órfão recém-criado é preservado para evitar corrida
        let stats_guarded =
            collect_orphan_objects(&backup_root, &refs, Duration::from_secs(600)).unwrap();
        assert_eq!(stats_guarded.removed_files, 0);
        assert!(orphan_path.exists());

        // Com min_age = 0, o órfão é coletado; referenciado, .tmp, latest/ e daily/ permanecem
        let stats = collect_orphan_objects(&backup_root, &refs, Duration::ZERO).unwrap();
        assert_eq!(stats.removed_files, 1);
        assert_eq!(stats.freed_bytes, b"ORPHAN_PAYLOAD_12345".len() as u64);
        assert!(!orphan_path.exists(), "Objeto órfão deve ser removido");
        assert!(kept_path.exists(), "Objeto referenciado deve permanecer");
        assert!(tmp_obj_path.exists(), "Arquivo .tmp em voo deve permanecer");
        assert!(latest_path.exists(), "latest/ nunca pode ser apagado");
        assert!(daily_path.exists(), "daily/ nunca pode ser apagado");
    }

    #[test]
    fn safe_game_backup_dir_blocks_empty_and_traversal() {
        let root = Path::new(r"C:\Users\Test\AppData\Roaming\checkpoint\backups");
        assert!(safe_game_backup_dir(root, "").is_none());
        assert!(safe_game_backup_dir(root, "   ").is_none());
        assert!(safe_game_backup_dir(root, ".").is_none());
        assert!(safe_game_backup_dir(root, "..").is_none());
        assert_eq!(
            safe_game_backup_dir(root, "Cyberpunk 2077"),
            Some(root.join("Cyberpunk 2077"))
        );
    }
}
