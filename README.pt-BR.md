# checkpoint

[![CI](https://github.com/pedrojunior01/checkpoint/actions/workflows/ci.yml/badge.svg)](https://github.com/pedrojunior01/checkpoint/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/pedrojunior01/checkpoint)](https://github.com/pedrojunior01/checkpoint/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[English](README.md) | Português (Brasil)

Aplicativo desktop para Windows de backup automático e sincronização em nuvem de saves de jogos, escrito em Rust com interface Tauri v2.

![Interface do checkpoint](docs/assets/dashboard.png)

## Visão Geral

O `checkpoint` roda em segundo plano na bandeja do Windows, detecta jogos instalados e suas pastas de save, acompanha gravações em tempo real e mantém cópias versionadas sincronizadas com a sua pasta na nuvem.

- **Detecção multiplataforma:** Encontra jogos da Steam, Epic Games, Xbox / Game Pass, GOG Galaxy, EA, Ubisoft e emuladores usando o manifesto do Ludusavi (com cache local via ETag/304 e índice rápido para Windows), além de permitir adicionar qualquer pasta manualmente.
- **Monitoramento em tempo real:** Observa diretórios de save via `ReadDirectoryChangesW` com debounce adaptativo, tolerância a arquivos travados pelo jogo e filtro de caches temporários.
- **Preservação de subpastas e slots:** Mantém a estrutura original de pastas de saves com múltiplos slots (como `AutoSave-0\sav.dat`, `ManualSave-1\sav.dat`) sem sobrescrever arquivos.
- **Snapshots com deduplicação:** Usa hash BLAKE3 em streaming e mantém duas camadas de restauração (`latest` e `daily`) indexadas em SQLite local.
- **Restauração segura:** Cria automaticamente um safety backup do save atual antes de restaurar uma versão anterior com substituição atômica.
- **Nuvem organizada e recuperação em novo PC:** Sincroniza para Google Drive, OneDrive ou pasta personalizada em `<NomeDoJogo>/latest/...`, permitindo restaurar jogos inteiros em outro computador pela aba Nuvem.
- **Jogos ignorados e logs:** Jogos removidos do monitoramento podem ser gerenciados e reativados em Configurações, e os logs de execução ficam em `%APPDATA%\checkpoint\logs\checkpoint.log` com rotação automática a cada 5 MB.

## Download

Os binários pré-compilados para Windows x64 estão disponíveis na página de [Releases](https://github.com/pedrojunior01/checkpoint/releases/latest):

- `checkpoint-setup-v1.1.0.exe` — Instalador para Windows (Inno Setup, com opção de iniciar com o Windows)
- `checkpoint-setup-v1.1.0.exe.sha256` — Checksum SHA-256 do instalador
- `checkpoint-v1.1.0-windows-x64.zip` — Versão portátil
- `checkpoint-v1.1.0-windows-x64.zip.sha256` — Checksum SHA-256 da versão portátil

### Requisitos

- Windows 10 (build 19041+) ou Windows 11 x64
- WebView2 Runtime (já incluído no Windows 10/11)

## Compilação a partir do Código-Fonte

Requer Rust 1.75+ (toolchain MSVC recomendada no Windows).

```powershell
git clone https://github.com/pedrojunior01/checkpoint.git
cd checkpoint

# Executar a interface desktop (feature padrão: desktop)
cargo run -p checkpoint-app

# Compilar binário release otimizado (target\release\checkpoint.exe)
cargo build -p checkpoint-app --release

# Rodar a suíte de testes
cargo test --workspace
```

### Uso via CLI e Modo Headless

```powershell
checkpoint --version
checkpoint --help
checkpoint list
checkpoint add "Nome do Jogo" "C:\Caminho\Dos\Saves"
checkpoint restore list
checkpoint restore <id-do-snapshot>
```

Para compilar ou rodar sem a interface gráfica:

```powershell
cargo run -p checkpoint-app --no-default-features
cargo run -p checkpoint-app --bin scan_report
```

## Estrutura do Workspace

```text
checkpoint/
├── crates/
│   ├── checkpoint-core/       # Modelos de domínio, configuração, caminhos Windows e autostart
│   ├── checkpoint-db/         # SQLite embarcado (modo WAL) e migrações
│   ├── checkpoint-discovery/  # Detectores de lojas/emuladores, cache Ludusavi e heurísticas
│   ├── checkpoint-monitor/    # Watcher de sistema de arquivos, debounce e filtro de ruído
│   ├── checkpoint-backup/     # Hash BLAKE3 em streaming, snapshots e restauração segura
│   ├── checkpoint-cloud/      # Detecção de pastas na nuvem e OAuth 2.0 (PKCE) para Drive/OneDrive
│   ├── checkpoint-sync/       # Fila assíncrona transacional de sincronização com backoff
│   └── checkpoint-app/        # App desktop (Tauri v2), comandos IPC, CLI e scan_report
├── docs/                     # Arquitetura, esquema do banco, contrato IPC e guia de dev
├── installer/                # Script do Inno Setup (checkpoint.iss)
└── scripts/                  # Script de empacotamento de release (package-release.ps1)
```

## Documentação

- [Arquitetura](docs/ARCHITECTURE.md)
- [Guia dos Crates](docs/CRATES_GUIDE.md)
- [Frontend e IPC](docs/FRONTEND_AND_IPC.md)
- [Esquema do Banco de Dados](docs/DATABASE_SCHEMA.md)
- [Guia de Desenvolvimento](docs/DEVELOPMENT_GUIDE.md)
- [Status do Projeto](docs/PROJECT_STATUS.md)
- [Política de Privacidade](docs/PRIVACY_POLICY.md)

## Contribuição

Consulte [CONTRIBUTING.md](CONTRIBUTING.md) e [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Licença

MIT — consulte [LICENSE](LICENSE).
