# checkpoint

[![CI](https://github.com/pedrojunior01/checkpoint/actions/workflows/ci.yml/badge.svg)](https://github.com/pedrojunior01/checkpoint/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/pedrojunior01/checkpoint)](https://github.com/pedrojunior01/checkpoint/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

English | [Português (Brasil)](README.pt-BR.md)

Automatic game save backup and cloud sync desktop app for Windows, written in Rust with a Tauri v2 interface.

![checkpoint dashboard](docs/assets/dashboard.png)

## Overview

`checkpoint` runs quietly in the Windows system tray, detects installed games and their save directories, watches for save writes in real time, and syncs versioned backups to your cloud folder.

- **Multi-store discovery:** Detects games from Steam, Epic Games, Xbox / Game Pass, GOG Galaxy, EA, Ubisoft, and common emulators using the Ludusavi manifest (cached locally with ETag/304 and a fast Windows index), plus manual folder selection.
- **Real-time monitoring:** Watches save directories via `ReadDirectoryChangesW` with adaptive debouncing, file-lock handling, and cache/temp filtering.
- **Subfolder and slot preservation:** Keeps multi-slot directory structures intact (for example, `AutoSave-0\sav.dat`, `ManualSave-1\sav.dat`) instead of flattening files.
- **Deduplicated snapshots:** Uses streaming BLAKE3 hashing and maintains two restore tiers (`latest` and `daily`) in a local SQLite database.
- **Safe restore:** Creates a timestamped safety backup of the current live save before restoring an older snapshot with atomic file replacement.
- **Readable cloud layout and new-PC recovery:** Syncs to Google Drive, OneDrive, or any custom folder under `<GameName>/latest/...`, and lets you restore backed-up games on another PC directly from the Cloud tab.
- **Blacklist and diagnostics:** Ignored games can be managed and re-enabled in Settings, and runtime logs are written to `%APPDATA%\checkpoint\logs\checkpoint.log` with automatic 5 MB rotation.

## Download

Pre-built Windows x64 binaries are available on the [Releases](https://github.com/pedrojunior01/checkpoint/releases/latest) page:

- `checkpoint-setup-v1.1.1.exe` — Windows installer (Inno Setup, optional Start with Windows)
- `checkpoint-setup-v1.1.1.exe.sha256` — Installer SHA-256 checksum
- `checkpoint-v1.1.1-windows-x64.zip` — Portable archive
- `checkpoint-v1.1.1-windows-x64.zip.sha256` — Portable SHA-256 checksum

### Requirements

- Windows 10 (build 19041+) or Windows 11 x64
- WebView2 Runtime (pre-installed on Windows 10/11)

## Building from Source

Requires Rust 1.75+ (MSVC toolchain recommended on Windows).

```powershell
git clone https://github.com/pedrojunior01/checkpoint.git
cd checkpoint

# Run desktop app (default feature: desktop)
cargo run -p checkpoint-app

# Build optimized standalone executable (target\release\checkpoint.exe)
cargo build -p checkpoint-app --release

# Run test suite
cargo test --workspace
```

### CLI & Headless Usage

```powershell
checkpoint --version
checkpoint --help
checkpoint list
checkpoint add "Game Name" "C:\Path\To\Saves"
checkpoint restore list
checkpoint restore <snapshot-id>
```

To build or run without the desktop GUI:

```powershell
cargo run -p checkpoint-app --no-default-features
cargo run -p checkpoint-app --bin scan_report
```

## Workspace Layout

```text
checkpoint/
├── crates/
│   ├── checkpoint-core/       # Domain models, config, Windows path normalization, autostart
│   ├── checkpoint-db/         # Bundled SQLite (WAL mode) and schema migrations
│   ├── checkpoint-discovery/  # Store/emulator detectors, Ludusavi manifest cache, heuristics
│   ├── checkpoint-monitor/    # Filesystem watcher, debouncer, and noise filtering
│   ├── checkpoint-backup/     # Streaming BLAKE3 hashing, snapshot storage, safe restore
│   ├── checkpoint-cloud/      # Cloud sync folder detection, Google Drive / OneDrive OAuth (PKCE)
│   ├── checkpoint-sync/       # Transactional async sync queue with backoff
│   └── checkpoint-app/        # Desktop app (Tauri v2), IPC commands, CLI, scan_report
├── docs/                     # Architecture, database schema, IPC contract, developer guide
├── installer/                # Inno Setup script (checkpoint.iss)
└── scripts/                  # Release packaging script (package-release.ps1)
```

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Crates Guide](docs/CRATES_GUIDE.md)
- [Frontend & IPC](docs/FRONTEND_AND_IPC.md)
- [Database Schema](docs/DATABASE_SCHEMA.md)
- [Development Guide](docs/DEVELOPMENT_GUIDE.md)
- [Project Status](docs/PROJECT_STATUS.md)
- [Privacy Policy](docs/PRIVACY_POLICY.md)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## License

MIT — see [LICENSE](LICENSE).
