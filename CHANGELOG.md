# Changelog

All notable changes to **checkpoint** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.1] - 2026-12-17

### Added
- Runtime log rotation in `checkpoint-app::logging` (`TeeLogWriter` rotates `checkpoint.log` to `checkpoint.log.old` at 5 MB during execution, capping `logs/` at ~10 MB even when running continuously).
- Safe 14-day quarantine for unreferenced content-addressed objects (`backup_root/.quarantine/<YYYY-MM-DD>/`) instead of permanent deletion on startup, with automatic expiration purge after 14 days and refreshed `mtime` on newly stored objects.
- Disk space preview (`get_location_removal_preview` IPC command) showing the exact size to be freed before removing a monitored game.

### Fixed
- Removing a game now cleans up its local `backups/<Game>` folder on disk only when no other monitored location (of the same game or a homonymous game on another platform sharing the same sanitized folder name) references it.
- Protected shared cloud copies (`<Game>/latest/<file>` and shared `drive_file_id`s) from being deleted when older backup versions are pruned, even when a newer version's upload is pending or failed.
- Guarded daemon/headless startup maintenance (`--once` / `scan`) behind `SingleInstanceGuard` so it never races with a running desktop instance, and restricted 30-day record pruning to daemon mode while always preserving `MAX(version)` per file.
- Propagated SQLite read errors strictly in `BackupsRepo::list_referenced_content_hashes` instead of silently skipping rows.

## [1.1.0] - 2026-12-07

### Added
- Built-in update checker via GitHub Releases (`updater.rs`) with 1-click official installer download, mandatory SHA-256 verification against `.exe.sha256`, SemVer pre-release comparison, 6-hour silent check cache, and rate-limit handling.
- Installer SHA-256 checksum generation (`checkpoint-setup-v*.exe.sha256`) in `scripts/package-release.ps1`.
- Inline game renaming (`rename_game` IPC command and UI control in the Game Details modal with explicit confirmation).
- Studio codename translation in `GenericDetector` (e.g. `PioneerGame` -> `ARC Raiders`, `Discovery` -> `THE FINALS`) and structural subfolder climbing (`Data`, `Saved`, `Profiles`, etc.) without dropping real save folders.
- Automated frontend-to-backend IPC contract tests (`tests/ipc_contract.rs`) verifying all `invoke(...)` calls exist in `tauri::generate_handler!` and enforcing CSP compliance (no inline event handlers).

### Changed
- Renamed all 8 workspace crates from `savevault-*` to `checkpoint-*` (`checkpoint-core`, `checkpoint-db`, `checkpoint-discovery`, `checkpoint-backup`, `checkpoint-monitor`, `checkpoint-sync`, `checkpoint-cloud`, `checkpoint-app`) while preserving full backward compatibility with legacy data files (`savevault.db`, `savevault_manifest.json`, `.savevault_safety_*`, and `%APPDATA%\SaveVault` migration).
- Redesigned the **Atividade (Histórico de Backups)** tab into compact single-line rows grouped by day (`Hoje`, `Ontem`, date), with real-time text search, stripped SteamID64 prefixes (full path on hover tooltip), unified filter toolbar, and 40-item pagination.
- Replaced the sidebar ticket icon on the **Jogos** tab with a gamepad icon.
- Hardened `checkpoint-monitor` (`watcher.rs`, `debouncer.rs`) to recover safely from poisoned mutex locks instead of panicking.
- Updated `SECURITY.md` (supported `1.x` versions and updater security model) and synchronized metrics across `docs/` and `CONTRIBUTING.md` (260 workspace tests, 36 IPC commands).

### Security
- Updated `serde_json` to `1.0.157` resolving `RUSTSEC-2026-0649` and `RUSTSEC-2026-0650`.

## [1.0.1] - 2026-12-07

### Added
- Real content-addressed versioned backups under `objects/<hash[..2]>/<hash>` (SQLite migration `007_backups_content_hash`), enabling exact historical version restoration from the Activity tab with BLAKE3 integrity verification and reference-counted object pruning.
- Portable Windows profile paths (`%LOCALAPPDATA%`, `%APPDATA%`, `%USERPROFILE%`) in cloud manifests with automatic cross-PC expansion and legacy `C:\Users\<OtherUser>\...` remapping.

### Fixed
- Strict `daily` restore now returns an explicit error if no daily snapshot exists instead of falling back silently to `latest`.
- Cloud restore now aborts overwriting a save if creating the pre-restore safety backup fails, and uses `.restore_tmp_` staging (with `.cloud_tmp_` also ignored by watchers).
- Removed duplicate System Tray icon caused by declaring `trayIcon` in both `tauri.conf.json` and `TrayIconBuilder`.
- Removed periodic 30-second `trim_process_memory` loop (trimming now runs only when minimizing/hiding to tray).

### Security
- Disabled the local HTTP DEV-UI server (`127.0.0.1:4040`) by default in desktop mode (`CHECKPOINT_DEV_UI=1` opt-in).
- Enforced exact `Origin` and `Host` header validation (blocking prefix spoofing and DNS rebinding) and a per-session `X-Checkpoint-Token` header on all `POST` endpoints.

## [1.0.0] - 2026-12-05

### Added
- Native Windows desktop application (Tauri v2, `windows_subsystem = "windows"` with `AttachConsole` for CLI flags) and Inno Setup installer (`checkpoint-setup-v1.0.0.exe`).
- Multi-store game discovery (Steam, Epic Games, Xbox/Game Pass, GOG, EA, Ubisoft, emulators, Ludusavi manifest with ETag/304 cache and Windows JSON index) plus native folder picker (`rfd`).
- Full subfolder and multi-slot save preservation across backup, restore, and cloud sync.
- Readable cloud layout (`<GameName>/latest/...`) for Google Drive, OneDrive, and custom folders, plus Disaster Recovery catalog restoration from the Cloud tab.
- Persistent rotating logs at `%APPDATA%\checkpoint\logs\checkpoint.log` (5 MB rotation) and Blacklist manager for ignored games (`006_ignored_locations`).
- GitHub Actions CI with `rustfmt`, `clippy -D warnings`, workspace tests, `cargo-audit` (0 vulnerabilities), and clean Windows MSVC release packaging with smoke tests.

### Security
- Implemented RFC 7636 PKCE `S256` for Google Drive and OneDrive OAuth flows.
- Enabled restricted Tauri CSP, replaced inline DOM handlers with delegated listeners, eliminated PowerShell command injection in ZIP export, migrated from `serde_yaml` to `serde_yaml_ng`, and updated `rusqlite` to `0.43`.
