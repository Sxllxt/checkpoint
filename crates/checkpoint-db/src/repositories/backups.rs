use anyhow::Result;
use checkpoint_core::models::{Backup, SyncStatus};
use chrono::{DateTime, Utc};
use rusqlite::{params, Connection};
use std::collections::HashSet;
use uuid::Uuid;

pub struct BackupsRepo<'a> {
    pub conn: &'a Connection,
}

impl<'a> BackupsRepo<'a> {
    pub fn new(conn: &'a Connection) -> Self {
        Self { conn }
    }

    pub fn insert(&self, backup: &Backup) -> Result<()> {
        self.conn.execute(
            "INSERT INTO backups (id, file_id, version, cloud_path, drive_file_id, content_hash, sync_status, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                backup.id.to_string(),
                backup.file_id.to_string(),
                backup.version as i64,
                backup.cloud_path,
                backup.drive_file_id,
                backup.content_hash,
                sync_status_to_str(&backup.sync_status),
                backup.created_at.to_rfc3339(),
            ],
        )?;
        Ok(())
    }

    pub fn list_by_file(&self, file_id: Uuid) -> Result<Vec<Backup>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, file_id, version, cloud_path, drive_file_id, content_hash, sync_status, created_at
             FROM backups WHERE file_id = ?1 ORDER BY version DESC",
        )?;
        let backups = stmt
            .query_map(params![file_id.to_string()], row_to_backup)?
            .filter_map(|r| r.ok())
            .collect();
        Ok(backups)
    }

    pub fn find_by_id(&self, id: Uuid) -> Result<Option<Backup>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, file_id, version, cloud_path, drive_file_id, content_hash, sync_status, created_at
             FROM backups WHERE id = ?1",
        )?;
        let mut rows = stmt.query_map(params![id.to_string()], row_to_backup)?;
        Ok(rows.next().transpose()?)
    }

    /// Conta quantos registros em `backups` ainda referenciam um determinado `content_hash`.
    /// Usado na poda segura para garantir que objetos em `objects/` não sejam apagados enquanto em uso.
    pub fn count_by_content_hash(&self, content_hash: &str) -> Result<usize> {
        let count: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM backups WHERE content_hash = ?1",
            params![content_hash],
            |row| row.get(0),
        )?;
        Ok(count.max(0) as usize)
    }

    /// Retorna o conjunto de todos os `content_hash` atualmente referenciados em `backups`.
    /// Usado pela coleta de objetos órfãos em `objects/<xx>/<hash>`.
    /// Propaga qualquer erro de leitura do SQLite (nunca descarta linhas com `filter_map`)
    /// para evitar tratar um hash válido como órfão.
    pub fn list_referenced_content_hashes(&self) -> Result<HashSet<String>> {
        let mut stmt = self.conn.prepare(
            "SELECT DISTINCT content_hash FROM backups
             WHERE content_hash IS NOT NULL AND content_hash != ''",
        )?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        let hashes: HashSet<String> = rows.collect::<rusqlite::Result<HashSet<String>>>()?;
        Ok(hashes)
    }

    /// Retorna o total de registros existentes na tabela `backups`.
    pub fn count_all(&self) -> Result<usize> {
        let count: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM backups", [], |row| row.get(0))?;
        Ok(count.max(0) as usize)
    }

    /// Verifica se o `drive_file_id` de `backup` é compartilhado com outro backup restante
    /// ou aponta para uma cópia ativa compartilhada (`latest/`) enquanto existem outras versões
    /// do mesmo `file_id` no banco (inclusive se o upload da versão mais nova ainda estiver pendente/falho).
    ///
    /// Quando retorna `true`, **NUNCA** se deve executar `SyncOperation::Delete` remoto,
    /// pois isso apagaria a cópia atual na nuvem (`<Jogo>/latest/<arquivo>`).
    pub fn is_cloud_ref_protected_from_delete(
        &self,
        backup: &Backup,
        drive_file_id: &str,
    ) -> Result<bool> {
        is_cloud_ref_protected_from_delete_conn(self.conn, backup, drive_file_id)
    }

    /// Remove registros de backup mais antigos que `days_to_keep`, **preservando sempre
    /// a versão mais recente (`MAX(version)`) de cada `file_id`**, independente da idade.
    ///
    /// Retorna `(quantidade_removida, hashes_dos_registros_removidos)` para permitir
    /// a poda segura dos arquivos físicos em `objects/`.
    pub fn prune_old_records_returning_hashes(
        &self,
        days_to_keep: u32,
    ) -> Result<(usize, Vec<String>)> {
        let cutoff = (Utc::now() - chrono::Duration::days(days_to_keep as i64)).to_rfc3339();
        let tx = self.conn.unchecked_transaction()?;

        let targets: Vec<(String, Option<String>)> = {
            let mut stmt = tx.prepare(
                "SELECT b.id, b.content_hash
                 FROM backups b
                 WHERE b.created_at < ?1
                   AND b.id NOT IN (
                       SELECT b1.id
                       FROM backups b1
                       WHERE b1.version = (
                           SELECT MAX(b2.version)
                           FROM backups b2
                           WHERE b2.file_id = b1.file_id
                       )
                   )",
            )?;
            let rows: Vec<(String, Option<String>)> = stmt
                .query_map(params![cutoff], |row| Ok((row.get(0)?, row.get(1)?)))?
                .filter_map(|r| r.ok())
                .collect();
            rows
        };

        let mut deleted = 0usize;
        let mut removed_hashes = Vec::new();

        for (id, content_hash) in targets {
            tx.execute(
                "DELETE FROM sync_queue WHERE backup_id = ?1 AND operation = 'upload'",
                params![id],
            )?;
            let n = tx.execute("DELETE FROM backups WHERE id = ?1", params![id])?;
            deleted += n;
            if let Some(h) = content_hash {
                if !h.is_empty() {
                    removed_hashes.push(h);
                }
            }
        }

        tx.commit()?;
        Ok((deleted, removed_hashes))
    }

    pub fn prune_old_records(&self, days_to_keep: u32) -> Result<usize> {
        let (deleted, _) = self.prune_old_records_returning_hashes(days_to_keep)?;
        Ok(deleted)
    }

    pub fn update_sync_status(&self, id: Uuid, status: &SyncStatus) -> Result<()> {
        self.conn.execute(
            "UPDATE backups SET sync_status = ?1 WHERE id = ?2",
            params![sync_status_to_str(status), id.to_string()],
        )?;
        Ok(())
    }

    /// Atualiza os metadados de nuvem (`cloud_path` lógico e `drive_file_id` remoto).
    pub fn update_cloud_metadata(
        &self,
        id: Uuid,
        cloud_path: &str,
        drive_file_id: &str,
    ) -> Result<()> {
        self.conn.execute(
            "UPDATE backups SET cloud_path = ?1, drive_file_id = ?2 WHERE id = ?3",
            params![cloud_path, drive_file_id, id.to_string()],
        )?;
        Ok(())
    }

    /// Remove um backup específico pelo ID.
    pub fn delete(&self, id: Uuid) -> Result<()> {
        self.conn
            .execute("DELETE FROM backups WHERE id = ?1", params![id.to_string()])?;
        Ok(())
    }

    /// Limpa os metadados de nuvem (`cloud_path` e `drive_file_id`) e atualiza o `sync_status`.
    pub fn clear_cloud_metadata(&self, id: Uuid, status: &SyncStatus) -> Result<()> {
        self.conn.execute(
            "UPDATE backups SET cloud_path = NULL, drive_file_id = NULL, sync_status = ?1 WHERE id = ?2",
            params![sync_status_to_str(status), id.to_string()],
        )?;
        Ok(())
    }

    /// Remove versões antigas mantendo apenas as N mais recentes por file_id.
    ///
    /// Preservação da referência remota:
    /// - Se o backup antigo NÃO possui `drive_file_id`, é deletado imediatamente do banco de dados.
    /// - Se o backup antigo POSSUI `drive_file_id`, a referência remota é preservada enfileirando
    ///   uma operação `SyncOperation::Delete` na `sync_queue`. O registro do backup é mantido no
    ///   SQLite para preservar a integridade referencial da chave estrangeira e a identidade do
    ///   objeto remoto até que a deleção na nuvem seja confirmada pelo `SyncEngine`.
    pub fn prune_old_versions(&self, file_id: Uuid, keep: u32) -> Result<Vec<Backup>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, file_id, version, cloud_path, drive_file_id, content_hash, sync_status, created_at
             FROM backups WHERE file_id = ?1 AND id NOT IN (
                 SELECT id FROM backups WHERE file_id = ?1 ORDER BY version DESC LIMIT ?2
             )",
        )?;
        let old_backups: Vec<Backup> = stmt
            .query_map(params![file_id.to_string(), keep as i64], row_to_backup)?
            .filter_map(|r| r.ok())
            .collect();

        let tx = self.conn.unchecked_transaction()?;

        for b in &old_backups {
            if let Some(ref drive_id) = b.drive_file_id {
                // Se o drive_file_id é compartilhado com outra versão ou aponta para a cópia
                // ativa (`latest/`) com versões mais novas presentes, NÃO enfileira Delete remoto
                // (senão apagaria o save atual na nuvem); remove apenas o registro antigo do DB.
                if is_cloud_ref_protected_from_delete_conn(&tx, b, drive_id)? {
                    tx.execute(
                        "DELETE FROM sync_queue WHERE backup_id = ?1",
                        params![b.id.to_string()],
                    )?;
                    tx.execute(
                        "DELETE FROM backups WHERE id = ?1",
                        params![b.id.to_string()],
                    )?;
                    continue;
                }

                // Preserva a referência remota exclusiva (ex.: File ID opaco por versão):
                // enfileira SyncOperation::Delete se ainda não estiver na fila.
                let mut check_stmt = tx.prepare(
                    "SELECT COUNT(*) FROM sync_queue WHERE backup_id = ?1 AND operation = 'delete'",
                )?;
                let count: i64 =
                    check_stmt.query_row(params![b.id.to_string()], |row| row.get(0))?;
                if count == 0 {
                    // Cancela qualquer upload pendente deste backup antigo para não enviar versão já podada
                    tx.execute(
                        "DELETE FROM sync_queue WHERE backup_id = ?1 AND operation = 'upload'",
                        params![b.id.to_string()],
                    )?;
                    tx.execute(
                        "INSERT INTO sync_queue (id, backup_id, operation, status, attempts, created_at)
                         VALUES (?1, ?2, 'delete', 'pending', 0, ?3)",
                        params![
                            Uuid::new_v4().to_string(),
                            b.id.to_string(),
                            Utc::now().to_rfc3339(),
                        ],
                    )?;
                }
            } else {
                // Sem drive_file_id: nunca esteve na nuvem, pode ser removido imediatamente
                tx.execute(
                    "DELETE FROM backups WHERE id = ?1",
                    params![b.id.to_string()],
                )?;
            }
        }

        tx.commit()?;
        Ok(old_backups)
    }
}

/// Verifica (usando `Connection` ou `Transaction`) se um `drive_file_id` não pode ser deletado
/// na nuvem porque outro backup restante compartilha o mesmo ID/caminho ou porque aponta para
/// uma pasta compartilhada `latest/` enquanto o arquivo ainda possui outras versões no banco.
fn is_cloud_ref_protected_from_delete_conn(
    conn: &Connection,
    backup: &Backup,
    drive_file_id: &str,
) -> Result<bool> {
    let backup_id_str = backup.id.to_string();

    // 1. Outro backup restante referencia o mesmo drive_file_id (ex.: mesmo caminho na pasta local)
    let shared_drive_id_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM backups WHERE id != ?1 AND LOWER(drive_file_id) = LOWER(?2)",
        params![backup_id_str, drive_file_id],
        |row| row.get(0),
    )?;
    if shared_drive_id_count > 0 {
        return Ok(true);
    }

    // 2. O drive_file_id é um caminho compartilhado (ex.: `<Jogo>/latest/<arquivo>` usado pelo
    //    LocalFolderProvider ou igual ao cloud_path) e existe outra versão do mesmo `file_id`
    //    no banco (mesmo se o upload da versão mais nova ainda estiver pendente ou tiver falhado).
    let lower_id = drive_file_id.to_ascii_lowercase();
    let is_shared_latest_path = lower_id.contains("/latest/")
        || lower_id.contains("\\latest\\")
        || backup
            .cloud_path
            .as_deref()
            .map(|cp| cp.eq_ignore_ascii_case(drive_file_id))
            .unwrap_or(false);

    if is_shared_latest_path {
        let other_versions_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM backups WHERE file_id = ?1 AND id != ?2",
            params![backup.file_id.to_string(), backup_id_str],
            |row| row.get(0),
        )?;
        if other_versions_count > 0 {
            return Ok(true);
        }
    }

    Ok(false)
}

fn row_to_backup(row: &rusqlite::Row) -> rusqlite::Result<Backup> {
    let id: String = row.get(0)?;
    let file_id: String = row.get(1)?;
    let version: i64 = row.get(2)?;
    let cloud_path: Option<String> = row.get(3)?;
    let drive_file_id: Option<String> = row.get(4)?;
    let content_hash: Option<String> = row.get(5)?;
    let status_str: String = row.get(6)?;
    let created_str: String = row.get(7)?;
    Ok(Backup {
        id: Uuid::parse_str(&id).unwrap_or_else(|_| Uuid::new_v4()),
        file_id: Uuid::parse_str(&file_id).unwrap_or_else(|_| Uuid::new_v4()),
        version: version as u32,
        cloud_path,
        drive_file_id,
        content_hash,
        sync_status: str_to_sync_status(&status_str),
        created_at: created_str
            .parse::<DateTime<Utc>>()
            .unwrap_or_else(|_| Utc::now()),
    })
}

pub fn sync_status_to_str(s: &SyncStatus) -> &'static str {
    match s {
        SyncStatus::Pending => "pending",
        SyncStatus::Synced => "synced",
        SyncStatus::Failed => "failed",
        SyncStatus::PendingOffline => "pending_offline",
    }
}

pub fn str_to_sync_status(s: &str) -> SyncStatus {
    match s {
        "synced" => SyncStatus::Synced,
        "failed" => SyncStatus::Failed,
        "pending_offline" => SyncStatus::PendingOffline,
        _ => SyncStatus::Pending,
    }
}
