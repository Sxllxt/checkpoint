# Frontend & Contrato IPC — checkpoint

Este documento detalha a camada de interface desktop do **checkpoint**, baseada em **Tauri v2** + **Vanilla JS/CSS**, cobrindo o catálogo de comandos IPC, o gerenciamento de estado no backend (`DevUiState` e `ui/models.rs`), o design system responsivo e as otimizações de consumo de memória RAM.

---

## 1. Arquitetura da Interface Desktop

O **checkpoint** opta por uma abordagem de **altíssimo desempenho e zero overhead**, dispensando NodeJS, React, Electron ou bundlers pesados em tempo de execução:

```
crates/checkpoint-app/ui/frontend/
├── index.html   # Estrutura semântica (Titlebar, Sidebar, Abas, Modais, Toasts)
├── style.css    # Design System (~1000 linhas de CSS puro com variáveis modernas)
└── app.js       # Controlador Vanilla JS (ES6+) que gerencia estado e chamadas IPC
```

### Características da Camada Visual:
* **Janela Frameless Customizada:** A titlebar nativa do Windows é substituída por uma barra personalizada com controle de arrasto (`data-tauri-drag-region`) e botões nativos estilizados (Minimizar, Maximizar, Fechar).
* **System Tray Integrada:** Ao fechar a janela no botão "X", o evento `CloseRequested` é interceptado via `api.prevent_close()` e a janela é apenas ocultada (`window.hide()`), continuando a operar em segundo plano na bandeja do sistema com menu de contexto.
* **Otimização de Memória (15MB - 25MB RAM):** A cada evento de minimizar, ocultar, perda de foco ou a cada 30 segundos, o processo invoca `SetProcessWorkingSetSize` tanto no processo principal quanto em todos os processos filhos da WebView2 (renderer, GPU process, network service).
* **Temas Claro e Escuro Nativo:** Suporte completo com persistência em `localStorage` e variáveis CSS dinâmicas (`.dark`).

---

## 2. Catálogo Completo de Comandos IPC

Todas as chamadas frontend utilizam o wrapper assíncrono oficial do Tauri v2:
```javascript
const { invoke } = window.__TAURI__.core;
const resultado = await invoke("nome_do_comando", { parametro: valor });
```

Abaixo está a especificação completa de todos os **37 comandos IPC** registrados no backend (`tauri_app.rs`):

| Comando | Parâmetros Rust / JS | Retorno (Rust / JS) | Descrição e Comportamento |
| :--- | :--- | :--- | :--- |
| `window_minimize` | `window: WebviewWindow` | `Result<(), String>` | Minimiza a janela e força a liberação imediata de memória ociosa (`trim_process_memory`). |
| `window_toggle_maximize`| `window: WebviewWindow` | `Result<(), String>` | Alterna a janela entre o estado maximizado e a dimensão restaurada normal. |
| `window_is_maximized` | `window: WebviewWindow` | `bool` | Informa se a janela está maximizada; o frontend usa para tirar os cantos arredondados ao maximizar. |
| `window_close` | `window: WebviewWindow` | `Result<(), String>` | Oculta a janela (`window.hide()`), mantendo o daemon ativo no System Tray. |
| `get_config` | *(nenhum)* | `Result<ConfigDto, String>` | Retorna os parâmetros de configuração ativos no `config.toml` e o status de autostart no Registro. |
| `save_config` | `new_cfg: ConfigDto` | `Result<String, String>` | Valida e salva novas configurações no `config.toml` e atualiza a chave `HKCU\...\Run` do Windows. |
| `open_path_in_explorer` | `path: String` | `Result<(), String>` | Abre o diretório no Windows Explorer (`explorer.exe`), criando a pasta se ela ainda não existir. |
| `open_folder` | `path: String` | `Result<(), String>` | Alias ergonômico para `open_path_in_explorer`. |
| `open_logs_folder` | *(nenhum)* | `Result<(), String>` | Abre `%APPDATA%\checkpoint\logs` no Windows Explorer para inspeção do `checkpoint.log`. |
| `pick_folder` | `title: Option<String>`, `initial_path: Option<String>` | `Result<Option<String>, String>` | Abre o seletor nativo de pastas do Windows via `rfd`. |
| `get_dashboard_status` | *(State Arc<DevUiState>)* | `Result<DashboardSummary, String>` | Retorna contadores agregados para os KPIs (total de jogos, saves monitorados, pendências em nuvem). |
| `get_locations` | *(State Arc<DevUiState>)* | `Result<Vec<LocationView>, String>` | Retorna os jogos monitorados ordenados pela data do backup mais recente, com contagem de slots, tamanho em MB e capas. |
| `get_snapshots` | *(State Arc<DevUiState>)* | `Result<Vec<SnapshotView>, String>` | Lista todos os snapshots versionados ordenados cronologicamente do mais novo para o mais antigo. |
| `get_safety_backups` | *(State Arc<DevUiState>)* | `Result<Vec<SafetyBackupGroup>, String>` | Varre o disco procurando cópias de escape automáticas (`.savevault_safety_*`) geradas para cada jogo. |
| `get_reconciliation_status`| *(State Arc<DevUiState>)* | `Result<ReconciliationView, String>` | Informa se o reconciliador está rodando, o intervalo e os resultados da última varredura. |
| `trigger_reconcile` | *(State Arc<DevUiState>)* | `Result<String, String>` | Dispara manualmente uma varredura de reconciliação sob demanda e reporta os arquivos processados. |
| `backup_game_now` | `location_id: String` | `Result<String, String>` | Executa backup imediato de todos os arquivos de save de um jogo específico e enfileira sincronização em nuvem. |
| `scan_games` | *(State Arc<DevUiState>)* | `Result<ScanResultView, String>` | Executa a varredura e descoberta multiplataforma (Steam, Epic, Xbox, GOG, EA, Ubisoft, emuladores e Ludusavi). |
| `clean_unrecognized_games` | *(State Arc<DevUiState>)* | `Result<usize, String>` | Remove registros órfãos ou de jogos genéricos não mapeados do histórico da interface. |
| `rename_game` | `location_id: String`, `new_name: String` | `Result<String, String>` | Renomeia o jogo associado à localização no SQLite (aplicando a todos os seus locais de save). |
| `get_location_removal_preview` | `location_id: String` | `Result<RemovalPreview, String>` | Calcula quantas outras localizações restam para o jogo e o espaço em bytes que será liberado em `backups/<Jogo>` caso seja a última. |
| `remove_game_location` | `location_id: String` | `Result<u64, String>` | Remove o monitoramento do local, adiciona à blacklist de ignorados e, se for a última localização do jogo, apaga `backups/<Jogo>` do disco retornando os bytes liberados. |
| `get_ignored_locations` | *(State Arc<DevUiState>)* | `Result<Vec<IgnoredLocationView>, String>` | Lista os jogos/pastas atualmente presentes na blacklist (`ignored_locations`). |
| `unignore_location` | `id: String` | `Result<(), String>` | Remove um item da blacklist para que possa voltar a ser descoberto e monitorado. |
| `restore_snapshot` | `snapshot_id: String`, `target_type: Option<String>` | `Result<RestoreApiResponse, String>` | Executa a rotina de restauração segura em 4 etapas (validação de hash, Safety Backup e rename atômico). |
| `restore_game_saves` | `location_id: String`, `target_type: String` | `Result<RestoreApiResponse, String>` | Restaura todos os arquivos de save de um jogo específico buscando diretamente a camada `latest` ou `daily`. |
| `add_game` | `name: String`, `path: String` | `Result<LocationView, String>` | Cadastra manualmente um novo jogo (`Platform::Generic`) e seu local de save no SQLite. |
| `optimize_database` | *(State Arc<DevUiState>)* | `Result<OptimizationResult, String>` | Remove itens concluídos antigos (>30 dias) da fila de sync e executa `VACUUM` no SQLite. |
| `export_backup_zip` | *(State Arc<DevUiState>)* | `Result<ExportResult, String>` | Compacta o diretório de backups em um `.zip` na pasta Downloads em thread dedicada (`spawn_blocking`). |
| `get_cloud_config` | *(State Arc<DevUiState>)* | `Result<CloudConfigView, String>` | Retorna a configuração de nuvem atual e pastas de nuvem detectadas na máquina (Google Drive, OneDrive). |
| `list_cloud_games` | *(State Arc<DevUiState>)* | `Result<Vec<CloudGameEntry>, String>` | Lista o catálogo de jogos com backup disponível na pasta de nuvem configurada (Disaster Recovery). |
| `restore_game_from_cloud` | `game_name: String`, `destination_path: String` | `Result<RestoreApiResponse, String>` | Restaura um jogo inteiro a partir da nuvem para uma pasta de destino (com validação anti-traversal, Safety Backup e rename atômico). |
| `update_cloud_config` | `provider: Option<String>`, `local_sync_path: Option<String>`, `enabled: Option<bool>` | `Result<CloudConfigView, String>` | Atualiza os parâmetros de nuvem e notifica o `SyncWorker` em tempo de execução via canal interno. |
| `resolve_game_cover` | `app_id: Option<String>`, `game_name: Option<String>` | `Result<Option<String>, String>` | Resolve a capa oficial via AppID, mapeamento de alias ou busca dinâmica na Steam Store Search API. |
| `get_app_version` | *(nenhum)* | `String` | Retorna a versão compilada (`CARGO_PKG_VERSION`) do executável. |
| `check_for_updates` | `force_refresh: Option<bool>` | `Result<UpdateCheckResult, String>` | Consulta a última Release oficial no GitHub (com cache de 6h em checagens silenciosas e comparação SemVer com pré-release). |
| `install_update` | `installer_url: String`, `installer_name: String`, `installer_sha256_url: Option<String>` | `Result<(), String>` | Valida URL oficial, exige e confere hash SHA-256 obrigatório (`.exe.sha256`) + assinatura PE (`MZ`), inicia o instalador Inno Setup e encerra o app graciosamente. |
| `open_release_url` | `url: String` | `Result<(), String>` | Valida que a URL pertence às releases oficiais do repositório e abre no navegador padrão. |

---

## 3. Gerenciamento de Estado no Backend (`DevUiState`)

O `DevUiState` atua como facade unificado de estado em memória para toda a aplicação:

```rust
pub struct DevUiState {
    pub db: Arc<Mutex<Connection>>,
    pub db_path: PathBuf,
    pub backup_root: PathBuf,
    pub reconciler: Option<Arc<Reconciler>>,
    pub reconciliation_interval: Duration,
    pub watcher_active: AtomicBool,
    pub reconciler_active: AtomicBool,
    event_counter: AtomicU64,
    recent_events: Mutex<VecDeque<DevUiEvent>>,
    last_error: Mutex<Option<String>>,
    pub sync_worker: Mutex<Option<Arc<SyncWorker>>>,
    pub steam_cover_cache: std::sync::Mutex<HashMap<String, String>>,
}
```

### Resolução e Cache de Capas em Alta Resolução (`steam_covers.json`):
O sistema garante capas oficiais verticais em alta definição (600x900) tanto para jogos catalogados na Steam quanto para jogos genéricos sem AppID prévio:
1. **Nível 1 (Memória RAM):** `steam_cover_cache: Mutex<HashMap<String, String>>` para lookup imediato em $O(1)$.
2. **Nível 2 (Arquivo Local Persistente):** `%APPDATA%\checkpoint\steam_covers.json`. Cada nova capa descoberta via API ou busca dinâmica é persistida atomicamente no disco, sobrevivendo a reinicializações.
3. **Nível 3 (Resolução em Cascata na Rede):**
   * **Se possuir `app_id`:** Gera diretamente a URL da arte vertical oficial da biblioteca na CDN Cloudflare da Steam (`https://shared.cloudflare.steamstatic.com/store_item_assets/steam/apps/{app_id}/library_600x900_2x.jpg` com fallback para `header.jpg`).
   * **Se for jogo genérico (`game_name`):**
     * **Aliases Conhecidos (`map_game_name_to_steam_id`):** Mapeia nomes abreviados de pastas para AppIDs oficiais (ex: `KOFXV` → 1498570, `MortalShell2` → 1110910, `RSDragonwilds` → 1790600, `PioneerGame` → 1808500 / ARC Raiders, `DYSMANTLE` → 846770).
     * **Steam Store Search API (`resolve_cover_by_name`):** Consulta `https://store.steampowered.com/api/storesearch/?term={clean_name}` (limpando numerações romanas ou sufixos comuns) e obtém o AppID correspondente.
4. **Tratamento Visual no Frontend (`handleCoverError`):** No caso de imagens inacessíveis ou títulos inexistentes na Steam, o frontend substitui dinamicamente o `<img>` por um avatar estilizado com gradiente CSS e as iniciais do jogo, evitando ícones quebrados na interface.

---

## 4. Componentes e Padrões da Interface

### 4.1. Navegação por Abas
A navegação ocorre sem recarregamento de página (*Single Page Application*):
* **Início (`nav-inicio`):** Cards de KPIs (Jogos, Saves, Tempo), status da sincronização com a nuvem e lista dinâmica de **Jogos Recentes** com selos de tempo relativo (`Backup há X min`, `agora mesmo`).
* **Jogos (`nav-jogos`):** Lista completa de jogos com campo de pesquisa em tempo real, caminhos físicos e modal de detalhes.
* **Atividade (`nav-atividade`):** Feed cronológico decrescente de todos os snapshots com filtro por jogo e botão de restauração.
* **Nuvem (`nav-nuvem`):** Status dos provedores, detecção automática de pastas locais (OneDrive/Google Drive) e botão de alternância.
* **Configurações (`nav-config`):** Parâmetros de retenção de versões, tempo de debounce, autostart e ferramentas de manutenção (otimização do banco e exportação em ZIP).
* **Card de Atualização na Sidebar (`sidebar-update-card`):** Simplificado para uma linha só, no rodapé da sidebar, acima de Configurações. Atualizado: check verde + `Checkpoint vX.Y.Z` (versão dinâmica de `get_app_version`) e botão de ícone para verificar. Com nova versão: `Nova versão disponível` + botão em largura total `Atualizar para vX.Y.Z`, com a versão vinda de `check_for_updates` (`latest_version`), sem parágrafo nem notas de versão no card.
* **Identidade Visual:** A marca do app (sidebar e barra de título) é uma bandeirinha de checkpoint em SVG inline, combinando com o toast. O modo escuro usa brilho ambiente em gradientes CSS e painéis translúcidos (vidro falso, sem `backdrop-filter` generalizado); o modo claro usa superfícies sólidas opacas, fundo uniforme e nenhum bloom, para nenhuma cor se sobrepor na faixa superior.

### 4.2. Diálogos e Feedback Visual
* **Modal de Confirmação In-App (`showConfirmDialog`):** Diálogo assíncrono baseado em `Promise<boolean>` estilizado com a paleta do app, eliminando o feio e bloqueante `window.confirm()` nativo do browser.
* **Sistema de Toasts Flutuantes (`showToast`):** Notificações em formato de bandeirinha de checkpoint (mastro com bolinha dourada e flâmula com recorte em V) fincadas no canto inferior direito, com auto-dismiss após 4 segundos e cores distintas para `success` (verde), `error` (vermelho) e `info` (azul/ciano).
* **Formatação de Tempo Relativo (`timeAgo`):** Converte strings ISO 8601 em descrições amigáveis em português (`agora mesmo`, `há 15 min`, `há 2h`, `10 de out`).
* **Polling Leve Inteligente:** Um `setInterval` de 10 segundos atualiza periodicamente apenas a aba que está visível no momento (`nav-inicio` ou `nav-atividade`), sem desperdiçar ciclos de CPU em abas ocultas.
* **Barrinha de Operação (`op-bar`):** Indicador discreto de operação em andamento — só uma barra fina no topo da área de conteúdo, sem card e sem textos mudando (linguagem simples para todo tipo de usuário). Desliza azul ao buscar jogos, sincronizar, fazer backup ou restaurar; fica verde por ~1,2s ao concluir e vermelha por ~3,5s em erro, com o aviso em texto no toast. Conta operações simultâneas (`activityBar`) e também aparece na sincronização em segundo plano enquanto `sync_pending_count > 0`, com polling leve de 5s apenas enquanto houver arquivos pendentes, parando ao zerar.
* **Janela com Cantos Arredondados:** A janela é transparente (`transparent: true`, `shadow: false` no `tauri.conf.json` — a sombra nativa em janela transparente gera borda branca no Windows) e o contêiner raiz recorta a interface com `border-radius: 16px` e borda sutil. Ao maximizar, o frontend consulta `window_is_maximized` (no resize) e aplica `.window-maximized`, voltando aos cantos retos.

