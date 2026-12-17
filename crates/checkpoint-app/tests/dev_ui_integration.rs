//! Testes de Integração da Interface de Desenvolvimento (DEV-UI-01).

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;
use tempfile::tempdir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::{watch, Mutex};
use uuid::Uuid;

use checkpoint_app::pipeline::handle_stable_event;
use checkpoint_app::ui::{
    start_dev_ui_server, DashboardSummary, DevUiEventLevel, DevUiState, LocationView,
    ReconciliationView, RestoreApiResponse, SnapshotView,
};
use checkpoint_app::Reconciler;
use checkpoint_core::models::{Confidence, Game, Platform, SaveLocation, SaveLocationType};
use checkpoint_db::repositories::{BackupsRepo, FilesRepo, GamesRepo, SaveLocationsRepo};
use checkpoint_db::Database;
use checkpoint_monitor::events::{StableFileEvent, StableFileEventKind};

/// Helper para requisições HTTP GET na DEV-UI.
async fn http_get(addr: SocketAddr, path: &str) -> (u16, String) {
    let mut stream = TcpStream::connect(addr)
        .await
        .expect("Falha ao conectar no servidor DEV-UI");
    let req = format!(
        "GET {} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n\r\n",
        path, addr
    );
    stream.write_all(req.as_bytes()).await.unwrap();
    let mut resp = String::new();
    stream.read_to_string(&mut resp).await.unwrap();

    let status = resp
        .lines()
        .next()
        .unwrap()
        .split_whitespace()
        .nth(1)
        .unwrap()
        .parse::<u16>()
        .unwrap();

    let body = resp.split("\r\n\r\n").nth(1).unwrap_or("").to_string();
    (status, body)
}

/// Helper para extrair o token de sessão embutido no HTML da DEV-UI.
async fn fetch_session_token(addr: SocketAddr) -> String {
    let (status, html) = http_get(addr, "/").await;
    assert_eq!(status, 200);
    let marker = r#"name="checkpoint-token" content=""#;
    let start = html
        .find(marker)
        .expect("Meta tag checkpoint-token não encontrada no HTML")
        + marker.len();
    let end = html[start..].find('"').unwrap() + start;
    html[start..end].to_string()
}

/// Helper para requisições HTTP POST autenticadas na DEV-UI.
async fn http_post(addr: SocketAddr, path: &str, json_body: &str) -> (u16, String) {
    let token = fetch_session_token(addr).await;
    let mut stream = TcpStream::connect(addr)
        .await
        .expect("Falha ao conectar no servidor DEV-UI");
    let req = format!(
        "POST {} HTTP/1.1\r\nHost: {}\r\nX-Checkpoint-Token: {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        path,
        addr,
        token,
        json_body.len(),
        json_body
    );
    stream.write_all(req.as_bytes()).await.unwrap();
    let mut resp = String::new();
    stream.read_to_string(&mut resp).await.unwrap();

    let status = resp
        .lines()
        .next()
        .unwrap()
        .split_whitespace()
        .nth(1)
        .unwrap()
        .parse::<u16>()
        .unwrap();

    let body = resp.split("\r\n\r\n").nth(1).unwrap_or("").to_string();
    (status, body)
}

/// Helper para requisições brutas customizadas (para testar segurança de Origin/Host/Token).
async fn http_raw(addr: SocketAddr, raw_req: &str) -> (u16, String) {
    let mut stream = TcpStream::connect(addr)
        .await
        .expect("Falha ao conectar no servidor DEV-UI");
    stream.write_all(raw_req.as_bytes()).await.unwrap();
    let mut resp = String::new();
    stream.read_to_string(&mut resp).await.unwrap();

    let status = resp
        .lines()
        .next()
        .unwrap()
        .split_whitespace()
        .nth(1)
        .unwrap()
        .parse::<u16>()
        .unwrap();

    let body = resp.split("\r\n\r\n").nth(1).unwrap_or("").to_string();
    (status, body)
}

#[tokio::test]
async fn test_dev_ui_state_dashboard_and_views() {
    let temp_root = tempdir().expect("Falha ao criar tempdir");
    let db_path = temp_root.path().join("vault.db");
    let db = Database::open(&db_path).expect("Falha ao abrir banco");

    let backup_dir = temp_root.path().join("backups");
    let save_dir = temp_root.path().join("saves");
    std::fs::create_dir_all(&save_dir).unwrap();
    std::fs::create_dir_all(&backup_dir).unwrap();

    // 1. Cadastra Game e SaveLocation
    let game = Game::new(
        "Cyberpunk Odyssey",
        Platform::Steam,
        Some("999999".into()),
        Confidence::High,
    );
    GamesRepo::new(&db.conn).insert(&game).unwrap();

    let save_loc = SaveLocation::new(game.id, save_dir.clone(), SaveLocationType::Directory);
    let saved_loc = SaveLocationsRepo::new(&db.conn).upsert(&save_loc).unwrap();

    // 2. Cria arquivo e snapshot via pipeline
    let save_file = save_dir.join("save_slot_01.dat");
    std::fs::write(&save_file, "save_conteudo_v1").unwrap();

    let event = StableFileEvent {
        save_location_id: saved_loc.id,
        path: save_file.clone(),
        kind: StableFileEventKind::Created,
        size_bytes: "save_conteudo_v1".len() as u64,
        observed_at: std::time::SystemTime::now(),
    };
    handle_stable_event(&db.conn, &event, &backup_dir, 5)
        .await
        .unwrap();

    let db_mutex = Arc::new(Mutex::new(db.conn));
    let state = DevUiState::new(
        db_mutex,
        db_path.clone(),
        backup_dir.clone(),
        None,
        Duration::from_secs(30),
    );

    // 3. Valida Dashboard
    let dashboard = state.get_dashboard().await.unwrap();
    assert_eq!(dashboard.app_status, "Online");
    assert_eq!(dashboard.db_status, "Connected");
    assert_eq!(dashboard.save_locations_count, 1);
    assert_eq!(dashboard.monitored_files_count, 1);
    assert_eq!(dashboard.snapshots_count, 1);
    assert_eq!(dashboard.watcher_status, "Running");
    assert_eq!(dashboard.reconciler_status, "Running");

    // 4. Valida Save Locations View
    let locations = state.get_locations().await.unwrap();
    assert_eq!(locations.len(), 1);
    assert_eq!(locations[0].game_name, "Cyberpunk Odyssey");
    assert!(locations[0].exists_on_disk);
    assert_eq!(locations[0].monitored_files_count, 1);

    // 5. Valida Snapshots View
    let snapshots = state.get_snapshots().await.unwrap();
    assert_eq!(snapshots.len(), 1);
    assert_eq!(snapshots[0].game_name, "Cyberpunk Odyssey");
    assert_eq!(snapshots[0].version, 1);
    assert!(snapshots[0].physical_exists);
}

#[tokio::test]
async fn test_dev_ui_scan_location() {
    let temp_root = tempdir().expect("Falha ao criar tempdir");
    let db_path = temp_root.path().join("vault.db");
    let db = Database::open(&db_path).expect("Falha ao abrir banco");

    let backup_dir = temp_root.path().join("backups");
    let save_dir = temp_root.path().join("game_saves");
    std::fs::create_dir_all(&save_dir).unwrap();

    let game = Game::new("Stardew Valley", Platform::Steam, None, Confidence::High);
    GamesRepo::new(&db.conn).insert(&game).unwrap();

    let save_loc = SaveLocation::new(game.id, save_dir.clone(), SaveLocationType::Directory);
    let saved_loc = SaveLocationsRepo::new(&db.conn).upsert(&save_loc).unwrap();

    // Cria arquivos físicos na pasta
    std::fs::write(save_dir.join("save1.sav"), "dados_1").unwrap();
    std::fs::write(save_dir.join("save2.sav"), "dados_2_longos").unwrap();

    let db_mutex = Arc::new(Mutex::new(db.conn));
    let state = DevUiState::new(db_mutex, db_path, backup_dir, None, Duration::from_secs(30));

    let result = state.scan_location(saved_loc.id).await.unwrap();
    assert_eq!(result.files_found.len(), 2);
    assert!(result.files_found.iter().any(|f| f.filename == "save1.sav"));
    assert!(result.files_found.iter().any(|f| f.filename == "save2.sav"));
}

#[tokio::test]
async fn test_dev_ui_restore_success_and_safety_backup() {
    let temp_root = tempdir().expect("Falha ao criar tempdir");
    let db_path = temp_root.path().join("vault.db");
    let db = Database::open(&db_path).expect("Falha ao abrir banco");

    let backup_dir = temp_root.path().join("backups");
    let save_dir = temp_root.path().join("game_saves");
    std::fs::create_dir_all(&save_dir).unwrap();

    let save_file = save_dir.join("player.sav");

    let game = Game::new("Dark Souls", Platform::Steam, None, Confidence::High);
    GamesRepo::new(&db.conn).insert(&game).unwrap();

    let save_loc = SaveLocation::new(game.id, save_dir.clone(), SaveLocationType::Directory);
    let saved_loc = SaveLocationsRepo::new(&db.conn).upsert(&save_loc).unwrap();

    // v1: arquivo inicial
    std::fs::write(&save_file, "soul_level_1").unwrap();
    let event1 = StableFileEvent {
        save_location_id: saved_loc.id,
        path: save_file.clone(),
        kind: StableFileEventKind::Created,
        size_bytes: "soul_level_1".len() as u64,
        observed_at: std::time::SystemTime::now(),
    };
    handle_stable_event(&db.conn, &event1, &backup_dir, 5)
        .await
        .unwrap();

    // Modifica arquivo no disco para simular estado alterado
    std::fs::write(&save_file, "conteudo_corrompido_ou_novo").unwrap();

    let files_repo = FilesRepo::new(&db.conn);
    let file = files_repo.find_by_path(&save_file).unwrap().unwrap();
    let backups_repo = BackupsRepo::new(&db.conn);
    let all_backups = backups_repo.list_by_file(file.id).unwrap();
    assert_eq!(all_backups.len(), 1);
    let snapshot_id = all_backups[0].id;

    let db_mutex = Arc::new(Mutex::new(db.conn));
    let state = DevUiState::new(db_mutex, db_path, backup_dir, None, Duration::from_secs(30));

    // Executa Restore via DEV-UI
    let resp = state.trigger_restore(snapshot_id, None, None).await;
    assert!(resp.success);
    assert_eq!(resp.version, Some(1));
    assert!(resp.safety_backup_path.is_some());

    // Verifica que o arquivo no disco voltou para "soul_level_1"
    let restored_content = std::fs::read_to_string(&save_file).unwrap();
    assert_eq!(restored_content, "soul_level_1");

    // Verifica que Safety Backup foi listado na UI
    let safety_groups = state.get_safety_backups().await.unwrap();
    assert_eq!(safety_groups.len(), 1);
    assert_eq!(safety_groups[0].backups.len(), 1);
    assert!(safety_groups[0].backups[0]
        .filename
        .contains(".savevault_safety_"));
}

#[tokio::test]
async fn test_dev_ui_restore_error_handling() {
    let temp_root = tempdir().expect("Falha ao criar tempdir");
    let db_path = temp_root.path().join("vault.db");
    let db = Database::open(&db_path).expect("Falha ao abrir banco");
    let backup_dir = temp_root.path().join("backups");

    let db_mutex = Arc::new(Mutex::new(db.conn));
    let state = DevUiState::new(db_mutex, db_path, backup_dir, None, Duration::from_secs(30));

    let nonexistent_id = Uuid::new_v4();
    let resp = state.trigger_restore(nonexistent_id, None, None).await;

    assert!(!resp.success);
    assert!(resp.error.is_some());
    assert!(resp.details.is_some());
    assert!(resp.error.unwrap().contains("não encontrado"));

    let events = state.get_events().await;
    assert!(events.iter().any(|e| e.level == DevUiEventLevel::Error));
}

#[tokio::test]
async fn test_dev_ui_reconciliation_trigger() {
    let temp_root = tempdir().expect("Falha ao criar tempdir");
    let db_path = temp_root.path().join("vault.db");
    let db = Database::open(&db_path).expect("Falha ao abrir banco");

    let backup_dir = temp_root.path().join("backups");
    let save_dir = temp_root.path().join("game_saves");
    std::fs::create_dir_all(&save_dir).unwrap();

    let game = Game::new("Terraria", Platform::Steam, None, Confidence::High);
    GamesRepo::new(&db.conn).insert(&game).unwrap();

    let save_loc = SaveLocation::new(game.id, save_dir.clone(), SaveLocationType::Directory);
    SaveLocationsRepo::new(&db.conn).upsert(&save_loc).unwrap();

    // Cria arquivo no disco sem passar pelo pipeline
    std::fs::write(save_dir.join("world.wld"), "dados_do_mundo").unwrap();

    let db_mutex = Arc::new(Mutex::new(db.conn));
    let reconciler = Arc::new(Reconciler::new(db_mutex.clone(), backup_dir.clone(), 5));

    let state = DevUiState::new(
        db_mutex,
        db_path,
        backup_dir,
        Some(reconciler),
        Duration::from_secs(30),
    );

    // Aciona Reconciliação manual
    let rep = state.trigger_reconcile().await.unwrap();
    assert_eq!(rep.locations_scanned, 1);
    assert_eq!(rep.files_seen, 1);
    assert_eq!(rep.files_added, 1);

    let status = state.get_reconciliation_status().await.unwrap();
    assert_eq!(status.files_seen, 1);
    assert_eq!(status.files_added, 1);
    assert!(status.last_run.is_some());
}

#[tokio::test]
async fn test_dev_ui_http_server_endpoints_and_shutdown() {
    let temp_root = tempdir().expect("Falha ao criar tempdir");
    let db_path = temp_root.path().join("vault.db");
    let db = Database::open(&db_path).expect("Falha ao abrir banco");
    let backup_dir = temp_root.path().join("backups");

    let db_mutex = Arc::new(Mutex::new(db.conn));
    let state = Arc::new(DevUiState::new(
        db_mutex,
        db_path,
        backup_dir,
        None,
        Duration::from_secs(30),
    ));

    let (shutdown_tx, shutdown_rx) = watch::channel(false);

    // Inicia o servidor em porta dinâmica (0)
    let (addr, server_handle) = start_dev_ui_server(state.clone(), 0, shutdown_rx)
        .await
        .expect("Falha ao iniciar servidor DEV-UI");

    // 1. Testa GET / (Assets HTML)
    let (status, html) = http_get(addr, "/").await;
    assert_eq!(status, 200);
    assert!(html.contains("checkpoint"));
    assert!(html.contains("DEV-UI-01"));

    // 2. Testa GET /api/dashboard
    let (status, dash_body) = http_get(addr, "/api/dashboard").await;
    assert_eq!(status, 200);
    let dash: DashboardSummary = serde_json::from_str(&dash_body).unwrap();
    assert_eq!(dash.app_status, "Online");

    // 3. Testa GET /api/locations
    let (status, locs_body) = http_get(addr, "/api/locations").await;
    assert_eq!(status, 200);
    let locs: Vec<LocationView> = serde_json::from_str(&locs_body).unwrap();
    assert!(locs.is_empty());

    // 4. Testa GET /api/snapshots
    let (status, snaps_body) = http_get(addr, "/api/snapshots").await;
    assert_eq!(status, 200);
    let snaps: Vec<SnapshotView> = serde_json::from_str(&snaps_body).unwrap();
    assert!(snaps.is_empty());

    // 5. Testa GET /api/reconciliation
    let (status, recon_body) = http_get(addr, "/api/reconciliation").await;
    assert_eq!(status, 200);
    let recon: ReconciliationView = serde_json::from_str(&recon_body).unwrap();
    assert_eq!(recon.status, "Idle");

    // 6. Testa GET /api/events
    let (status, events_body) = http_get(addr, "/api/events").await;
    assert_eq!(status, 200);
    assert!(events_body.contains("Servidor DEV-UI iniciado"));

    // 7. Testa POST /api/restore (erro gracioso para snapshot inexistente)
    let bad_payload = serde_json::json!({
        "snapshot_id": Uuid::new_v4().to_string()
    })
    .to_string();
    let (status, restore_body) = http_post(addr, "/api/restore", &bad_payload).await;
    assert_eq!(status, 200);
    let restore_resp: RestoreApiResponse = serde_json::from_str(&restore_body).unwrap();
    assert!(!restore_resp.success);
    assert!(restore_resp.error.unwrap().contains("não encontrado"));

    // 8. Testa rota 404
    let (status, _) = http_get(addr, "/api/rota_inexistente").await;
    assert_eq!(status, 404);

    // 9. Shutdown gracioso
    let _ = shutdown_tx.send(true);
    let server_res = tokio::time::timeout(Duration::from_secs(3), server_handle).await;
    assert!(server_res.is_ok(), "Servidor demorou para encerrar");
}

#[tokio::test]
async fn test_dev_ui_security_origin_host_and_token_enforcement() {
    let temp_root = tempdir().unwrap();
    let db_path = temp_root.path().join("vault_sec.db");
    let db = Database::open(&db_path).unwrap();
    let backup_dir = temp_root.path().join("backups");
    std::fs::create_dir_all(&backup_dir).unwrap();

    let state = Arc::new(DevUiState::new(
        Arc::new(Mutex::new(db.conn)),
        db_path,
        backup_dir,
        None,
        Duration::from_secs(30),
    ));

    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    let (addr, server_handle) = start_dev_ui_server(state.clone(), 0, shutdown_rx)
        .await
        .expect("Falha ao iniciar servidor DEV-UI");
    let port = addr.port();

    // 1. Origens falsas / prefix-spoofing devem receber 403
    for bad_origin in [
        "http://evil.com",
        "http://localhost.evil.com",
        "http://127.0.0.1.nip.io",
        "http://localhostattacker.net",
        &format!("http://127.0.0.1:{}", port.wrapping_add(1)),
    ] {
        let req = format!(
            "GET /api/dashboard HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nOrigin: {}\r\nConnection: close\r\n\r\n",
            port, bad_origin
        );
        let (status, _) = http_raw(addr, &req).await;
        assert_eq!(status, 403, "Origin '{}' deveria ser bloqueada", bad_origin);
    }

    // 2. Host inválido (DNS rebinding) ou ausente deve receber 403
    let rebind_req = format!(
        "GET /api/dashboard HTTP/1.1\r\nHost: localhost.evil.com:{}\r\nConnection: close\r\n\r\n",
        port
    );
    let (status, _) = http_raw(addr, &rebind_req).await;
    assert_eq!(status, 403, "Host de DNS rebinding deveria ser bloqueado");

    let no_host_req = "GET /api/dashboard HTTP/1.1\r\nConnection: close\r\n\r\n";
    let (status, _) = http_raw(addr, no_host_req).await;
    assert_eq!(status, 403, "Requisição sem Host deveria ser bloqueada");

    // 3. Origin exata e Host exato devem passar (200)
    let ok_req = format!(
        "GET /api/dashboard HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nOrigin: http://127.0.0.1:{}\r\nConnection: close\r\n\r\n",
        port, port
    );
    let (status, _) = http_raw(addr, &ok_req).await;
    assert_eq!(status, 200);

    // 4. POST sem token ou com token inválido deve receber 403
    let post_no_token = format!(
        "POST /api/reconcile-now HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        port
    );
    let (status, _) = http_raw(addr, &post_no_token).await;
    assert_eq!(status, 403, "POST sem token deveria ser bloqueado");

    let post_bad_token = format!(
        "POST /api/reconcile-now HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-Checkpoint-Token: invalido\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        port
    );
    let (status, _) = http_raw(addr, &post_bad_token).await;
    assert_eq!(status, 403, "POST com token inválido deveria ser bloqueado");

    let _ = shutdown_tx.send(true);
    let _ = tokio::time::timeout(Duration::from_secs(3), server_handle).await;
}

#[tokio::test]
async fn test_remove_game_location_cleans_disk_only_on_last_location() {
    let temp_root = tempdir().expect("Falha ao criar tempdir");
    let db_path = temp_root.path().join("vault.db");
    let db = Database::open(&db_path).expect("Falha ao abrir banco");
    let backup_dir = temp_root.path().join("backups");

    let save_dir_1 = temp_root.path().join("saves_slot_a");
    let save_dir_2 = temp_root.path().join("saves_slot_b");
    std::fs::create_dir_all(&save_dir_1).unwrap();
    std::fs::create_dir_all(&save_dir_2).unwrap();

    // Cria backups físicos simulados em backups/Elden Ring/{latest,objects}
    let game_backup_dir = backup_dir.join("Elden Ring");
    let latest_file = game_backup_dir.join("latest").join("ER0000.sl2");
    let obj_file = game_backup_dir
        .join("objects")
        .join("ab")
        .join("ab1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcd");
    std::fs::create_dir_all(latest_file.parent().unwrap()).unwrap();
    std::fs::create_dir_all(obj_file.parent().unwrap()).unwrap();
    std::fs::write(&latest_file, vec![1u8; 4096]).unwrap();
    std::fs::write(&obj_file, vec![2u8; 8192]).unwrap();

    let game = Game::new(
        "Elden Ring",
        Platform::Steam,
        Some("1245620".into()),
        Confidence::High,
    );
    GamesRepo::new(&db.conn).insert(&game).unwrap();

    let loc1 = SaveLocation::new(game.id, save_dir_1.clone(), SaveLocationType::Directory);
    let loc2 = SaveLocation::new(game.id, save_dir_2.clone(), SaveLocationType::Directory);
    SaveLocationsRepo::new(&db.conn).upsert(&loc1).unwrap();
    SaveLocationsRepo::new(&db.conn).upsert(&loc2).unwrap();

    let db_mutex = Arc::new(Mutex::new(db.conn));
    let state = DevUiState::new(
        db_mutex,
        db_path,
        backup_dir.clone(),
        None,
        Duration::from_secs(30),
    );

    // Com 2 locations: preview deve avisar que NÃO apaga backups físicos
    let preview_multi = state.get_location_removal_preview(loc1.id).await.unwrap();
    assert_eq!(preview_multi.other_locations_count, 1);
    assert!(!preview_multi.will_delete_local_backups);
    assert_eq!(preview_multi.local_backup_bytes, 0);

    // Remover 1ª location deve preservar backups/Elden Ring intacto (A2)
    let freed_first = state.remove_game_location(loc1.id).await.unwrap();
    assert_eq!(freed_first, 0);
    assert!(
        game_backup_dir.exists() && latest_file.exists() && obj_file.exists(),
        "Pasta de backups deve permanecer enquanto existir outra location do jogo"
    );

    // Agora restando só loc2: preview deve indicar exclusão + tamanho exato (12288 bytes)
    let preview_last = state.get_location_removal_preview(loc2.id).await.unwrap();
    assert_eq!(preview_last.other_locations_count, 0);
    assert!(preview_last.will_delete_local_backups);
    assert_eq!(preview_last.local_backup_bytes, 4096 + 8192);

    // Remover última location apaga backups/Elden Ring do disco e retorna bytes liberados (H3)
    let freed_last = state.remove_game_location(loc2.id).await.unwrap();
    assert_eq!(freed_last, 4096 + 8192);
    assert!(
        !game_backup_dir.exists(),
        "Pasta de backups do jogo deve ser apagada após remover a última location"
    );
    // Saves originais do jogo permanecem intactos
    assert!(save_dir_1.exists() && save_dir_2.exists());
}

#[tokio::test]
async fn test_remove_homonymous_game_preserves_shared_backup_dir() {
    let temp_root = tempdir().expect("Falha ao criar tempdir");
    let db_path = temp_root.path().join("vault.db");
    let db = Database::open(&db_path).expect("Falha ao abrir banco");
    let backup_dir = temp_root.path().join("backups");

    let save_steam = temp_root.path().join("saves_hades_steam");
    let save_epic = temp_root.path().join("saves_hades_epic");
    std::fs::create_dir_all(&save_steam).unwrap();
    std::fs::create_dir_all(&save_epic).unwrap();

    // Pasta compartilhada por jogos homônimos em plataformas diferentes (`Hades` vs `hades`)
    let shared_backup_dir = backup_dir.join("Hades");
    let latest_file = shared_backup_dir.join("latest").join("Profile1.sav");
    std::fs::create_dir_all(latest_file.parent().unwrap()).unwrap();
    std::fs::write(&latest_file, vec![7u8; 2048]).unwrap();

    let game_steam = Game::new(
        "Hades",
        Platform::Steam,
        Some("1145360".into()),
        Confidence::High,
    );
    let game_epic = Game::new("hades", Platform::Gog, None, Confidence::High);
    GamesRepo::new(&db.conn).insert(&game_steam).unwrap();
    GamesRepo::new(&db.conn).insert(&game_epic).unwrap();

    let loc_steam = SaveLocation::new(
        game_steam.id,
        save_steam.clone(),
        SaveLocationType::Directory,
    );
    let loc_epic = SaveLocation::new(game_epic.id, save_epic.clone(), SaveLocationType::Directory);
    SaveLocationsRepo::new(&db.conn).upsert(&loc_steam).unwrap();
    SaveLocationsRepo::new(&db.conn).upsert(&loc_epic).unwrap();

    let db_mutex = Arc::new(Mutex::new(db.conn));
    let state = DevUiState::new(
        db_mutex,
        db_path,
        backup_dir.clone(),
        None,
        Duration::from_secs(30),
    );

    // Remover o jogo da Steam NÃO pode apagar backups/Hades porque o homônimo da Epic ainda existe
    let preview_steam = state
        .get_location_removal_preview(loc_steam.id)
        .await
        .unwrap();
    assert_eq!(preview_steam.other_locations_count, 1);
    assert!(!preview_steam.will_delete_local_backups);
    assert_eq!(preview_steam.local_backup_bytes, 0);

    let freed_steam = state.remove_game_location(loc_steam.id).await.unwrap();
    assert_eq!(freed_steam, 0);
    assert!(
        shared_backup_dir.exists() && latest_file.exists(),
        "Remover jogo homônimo deve preservar backups/Hades do outro jogo"
    );

    // Ao remover também o homônimo da Epic (último restante), agora sim libera a pasta
    let preview_epic = state
        .get_location_removal_preview(loc_epic.id)
        .await
        .unwrap();
    assert_eq!(preview_epic.other_locations_count, 0);
    assert!(preview_epic.will_delete_local_backups);
    assert_eq!(preview_epic.local_backup_bytes, 2048);

    let freed_epic = state.remove_game_location(loc_epic.id).await.unwrap();
    assert_eq!(freed_epic, 2048);
    assert!(!shared_backup_dir.exists());
}
