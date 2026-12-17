//! Modelos e DTOs de transferência (View Models) entre o backend Rust e a interface gráfica/API.

use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// Nível de severidade de um evento registrado na DEV-UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum DevUiEventLevel {
    Info,
    Success,
    Warning,
    Error,
}

/// Registro de evento para o log visual da DEV-UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DevUiEvent {
    pub id: u64,
    pub timestamp: String,
    pub level: DevUiEventLevel,
    pub message: String,
    pub details: Option<String>,
}

/// Resumo geral do sistema para o Dashboard.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DashboardSummary {
    pub app_status: String,
    pub db_status: String,
    pub db_path: String,
    pub backup_root: String,
    pub save_locations_count: usize,
    pub monitored_files_count: usize,
    pub snapshots_count: usize,
    pub sync_pending_count: usize,
    pub watcher_status: String,
    pub reconciler_status: String,
    pub reconciliation_interval_secs: u64,
    pub last_reconciliation_time: Option<String>,
    pub next_reconciliation_time: Option<String>,
    pub last_event: Option<DevUiEvent>,
    pub last_error: Option<String>,
}

/// Visão de um SaveLocation cadastrado.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocationView {
    pub id: Uuid,
    pub game_id: Uuid,
    pub game_name: String,
    pub platform: String,
    pub path: String,
    pub location_type: String,
    pub exists_on_disk: bool,
    pub monitored_files_count: usize,
    #[serde(default)]
    pub save_slots_count: usize,
    #[serde(default)]
    pub total_size_bytes: u64,
    #[serde(default)]
    pub total_size_formatted: String,
    pub last_check: String,
    #[serde(default)]
    pub cover_url: Option<String>,
    #[serde(default)]
    pub last_backup_time: Option<String>,
}

/// Item da lista de jogos/locais ignorados (Blacklist).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IgnoredLocationView {
    pub id: String,
    pub path: String,
    pub game_name: String,
    pub created_at: String,
}

/// Prévia do impacto em disco antes de remover um local de save monitorado.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemovalPreview {
    pub game_name: String,
    pub other_locations_count: usize,
    pub will_delete_local_backups: bool,
    pub local_backup_bytes: u64,
}

/// Resumo de um jogo disponível no catálogo da nuvem (`savevault_manifest.json`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudGameBackupView {
    pub game_name: String,
    pub platform: String,
    pub target_path: String,
    pub files_count: usize,
    pub latest_backup_at: String,
}

/// Resultado de uma restauração completa de jogo a partir da nuvem (Disaster Recovery).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudRestoreResult {
    pub game_name: String,
    pub files_restored: usize,
    pub files_failed: usize,
    pub target_path: String,
}

/// Arquivo físico descoberto durante varredura manual.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscoveredFileView {
    pub path: String,
    pub filename: String,
    pub size_bytes: u64,
    pub size_formatted: String,
    pub modified_at: String,
}

/// Resultado do scan sob demanda de um SaveLocation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanLocationResult {
    pub location_id: Uuid,
    pub files_found: Vec<DiscoveredFileView>,
    pub scanned_at: String,
}

/// Visão estruturada de um Snapshot para a UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotView {
    pub id: Uuid,
    pub file_id: Uuid,
    pub game_name: String,
    pub file_path: String,
    pub file_name: String,
    pub version: u32,
    pub size_bytes: u64,
    pub size_formatted: String,
    pub hash: String,
    pub short_hash: String,
    pub created_at: String,
    pub physical_path: String,
    pub physical_exists: bool,
    pub sync_status: String,
}

/// Informações de um Safety Backup individual.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SafetyBackupItem {
    pub filename: String,
    pub path: String,
    pub size_bytes: u64,
    pub size_formatted: String,
    pub modified_at: String,
}

/// Grupo de Safety Backups associados a um arquivo original.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SafetyBackupGroup {
    pub original_file_id: Uuid,
    pub original_path: String,
    pub original_name: String,
    pub game_name: String,
    pub backups: Vec<SafetyBackupItem>,
}

/// Visão detalhada do status de Reconciliação.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReconciliationView {
    pub status: String,
    pub interval_secs: u64,
    pub is_running: bool,
    pub last_run: Option<String>,
    pub next_run: Option<String>,
    pub locations_scanned: usize,
    pub files_seen: usize,
    pub files_added: usize,
    pub files_changed: usize,
    pub files_removed: usize,
    pub errors: usize,
    pub duration_ms: u64,
}

/// Resposta de uma operação de restauração para a UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RestoreApiResponse {
    pub success: bool,
    pub snapshot_id: Option<Uuid>,
    pub version: Option<u32>,
    pub dest_path: Option<String>,
    pub safety_backup_path: Option<String>,
    pub restored_hash: Option<String>,
    pub bytes_restored: Option<u64>,
    pub error: Option<String>,
    pub details: Option<String>,
}

/// Resultado da otimização preventiva e limpeza do banco SQLite.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OptimizationResult {
    pub purged_sync_items: usize,
    pub db_size_bytes: u64,
    pub db_size_formatted: String,
}

/// Resultado da exportação do pacote de backup em arquivo .ZIP.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportResult {
    pub export_path: String,
    pub file_size_bytes: u64,
    pub file_size_formatted: String,
}

/// Resultado da limpeza de jogos e locais não reconhecidos / órfãos.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanResult {
    pub locations_removed: usize,
    pub games_removed: usize,
}

/// DTO para transferência de configurações com o frontend.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConfigDto {
    pub max_versions: u32,
    pub debounce_ms: u64,
    pub reconciliation_interval_secs: u64,
    pub log_level: String,
    pub backup_dir: String,
    pub database_path: String,
    #[serde(default)]
    pub autostart: bool,
    #[serde(default)]
    pub cloud_sync_path: Option<String>,
}

/// Configurações detalhadas da nuvem para a UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudConfigView {
    pub provider: String,
    pub local_sync_path: String,
    pub enabled: bool,
    pub detected_folders: Vec<checkpoint_cloud::DetectedCloudFolder>,
}

/// Formata bytes de forma legível.
pub fn format_bytes(bytes: u64) -> String {
    if bytes < 1024 {
        format!("{} B", bytes)
    } else if bytes < 1024 * 1024 {
        format!("{:.1} KB", bytes as f64 / 1024.0)
    } else if bytes < 1024 * 1024 * 1024 {
        format!("{:.2} MB", bytes as f64 / (1024.0 * 1024.0))
    } else {
        format!("{:.2} GB", bytes as f64 / (1024.0 * 1024.0 * 1024.0))
    }
}
