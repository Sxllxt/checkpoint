const { invoke } = window.__TAURI__.core;

// ── Barrinha discreta de operação ─────────────────────────────────────────────
// Só a barra fina no topo do conteúdo: sem card e sem textos mudando (o app
// é para todo tipo de usuário). Conta operações simultâneas e a sincronização
// em segundo plano (arquivos pendentes) para não sumir no meio de outra.
const activityBar = (() => {
    let running = 0;          // operações disparadas pelo usuário
    let background = false;   // sincronização em segundo plano (pendentes > 0)
    let hideTimer = null;

    function barEl() { return document.getElementById("op-bar"); }
    function announce(text) {
        const live = document.getElementById("op-bar-live");
        if (live) live.textContent = text;
    }
    function show(state) {
        const bar = barEl();
        if (!bar) return;
        bar.className = `op-bar on ${state}`;
    }
    function finishState(ok, label) {
        show(ok ? "done" : "error");
        if (label) announce(label);
        clearTimeout(hideTimer);
        hideTimer = setTimeout(() => {
            const bar = barEl();
            if (bar) bar.className = "op-bar";
        }, ok ? 1200 : 3500);
    }

    return {
        start(label) {
            running += 1;
            clearTimeout(hideTimer);
            show("running");
            if (label) announce(label);
        },
        finish(ok = true, label = "") {
            running = Math.max(0, running - 1);
            if (running > 0 || background) return; // outra operação ainda roda
            finishState(ok, label);
        },
        setBackground(active) {
            if (active && !background) {
                background = true;
                clearTimeout(hideTimer);
                show("running");
                announce("Sincronizando...");
            } else if (!active && background) {
                background = false;
                if (running === 0) finishState(true, "Sincronização concluída.");
            }
        },
    };
})();

async function withActivityBar(startLabel, fn, doneLabel, errorLabel) {
    activityBar.start(startLabel);
    try {
        const result = await fn();
        activityBar.finish(true, doneLabel);
        return result;
    } catch (e) {
        activityBar.finish(false, errorLabel);
        throw e;
    }
}

// Polling leve dos arquivos pendentes: só enquanto houver pendentes,
// a cada 5s, e para sozinho ao zerar. Sem polling permanente.
let pendingSyncPollTimer = null;
function watchPendingSync(pendingSync) {
    activityBar.setBackground(pendingSync > 0);
    if (pendingSync > 0 && !pendingSyncPollTimer) {
        pendingSyncPollTimer = setInterval(async () => {
            try {
                const data = await invoke("get_dashboard_status");
                const pending = data.sync_pending_count ?? 0;
                activityBar.setBackground(pending > 0);
                if (pending === 0) {
                    clearInterval(pendingSyncPollTimer);
                    pendingSyncPollTimer = null;
                    loadInicio(); // atualiza banner/KPIs uma vez ao terminar
                }
            } catch (e) {
                console.error("Erro ao verificar sincronização pendente:", e);
                clearInterval(pendingSyncPollTimer);
                pendingSyncPollTimer = null;
                activityBar.setBackground(false);
            }
        }, 5000);
    }
}

// ── Cantos arredondados da janela ─────────────────────────────────────────────
// Janela transparente + border-radius no contêiner (style.css). Ao maximizar,
// os cantos voltam a ser retos para não sobrar buraco nos cantos da tela.
let windowCornersFrame = null;
async function syncWindowCorners() {
    try {
        const maximized = await invoke("window_is_maximized");
        document.body.classList.toggle("window-maximized", Boolean(maximized));
    } catch (e) {
        console.error("Erro ao verificar estado da janela:", e);
    }
}
window.addEventListener("resize", () => {
    if (windowCornersFrame) cancelAnimationFrame(windowCornersFrame);
    windowCornersFrame = requestAnimationFrame(syncWindowCorners);
});

// ── Utilitários ───────────────────────────────────────────────────────────────

function escapeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

// Delegação global segura (compatível com CSP script-src 'self', sem onclick/onerror inline)
document.addEventListener("click", (event) => {
    const actionEl = event.target.closest("[data-action]");
    if (!actionEl) return;

    const action = actionEl.dataset.action;
    switch (action) {
        case "trigger-scan":
            window.triggerScanGames?.();
            break;
        case "open-add-game":
            if (typeof window.openAddGameModal === "function") {
                window.openAddGameModal();
            } else {
                document.getElementById("btn-open-add-game")?.click();
            }
            break;
        case "delete-game":
            event.stopPropagation();
            window.confirmDeleteGame?.(actionEl.dataset.locId || "", actionEl.dataset.gameName || "");
            break;
        case "open-game-details":
            window.openGameDetails?.(actionEl.dataset.locId || "");
            break;
        case "restore-snapshot":
            window.handleRestoreSnapshot?.(
                actionEl.dataset.snapshotId || "",
                actionEl.dataset.gameName || "",
                Number(actionEl.dataset.version || 0),
                actionEl.dataset.targetType || null
            );
            break;
        case "quick-enable-onedrive":
            window.quickEnableOneDrive?.(actionEl.dataset.folderPath || "");
            break;
        case "activate-cloud-provider":
            window.activateCloudProvider?.(
                actionEl.dataset.provider || "local_folder",
                actionEl.dataset.folderPath || ""
            );
            break;
        case "disable-cloud":
            window.disableCloudSync?.();
            break;
        case "open-cloud-folder": {
            const p = actionEl.dataset.folderPath || "";
            if (p) {
                invoke("open_path_in_explorer", { path: p }).catch((e) =>
                    showToast(`Erro ao abrir pasta: ${e}`, "error")
                );
            }
            break;
        }
        case "open-logs":
            invoke("open_logs_folder").catch((e) =>
                showToast(`Erro ao abrir pasta de logs: ${e}`, "error")
            );
            break;
        case "unignore-location": {
            const ignoredId = actionEl.dataset.ignoredId || "";
            if (ignoredId) {
                invoke("unignore_location", { id: ignoredId })
                    .then(() => {
                        showToast("Jogo desbloqueado! Clique em Buscar Jogos para monitorá-lo novamente.", "success");
                        loadIgnoredLocations();
                    })
                    .catch((e) => showToast(`Erro ao desbloquear: ${e}`, "error"));
            }
            break;
        }
        case "refresh-cloud-games":
            loadCloudCatalog();
            break;
        case "restore-from-cloud": {
            const gName = actionEl.dataset.gameName || "";
            if (gName) {
                window.handleRestoreGameFromCloud?.(gName, actionEl);
            }
            break;
        }
        case "atividade-load-more":
            atividadeVisibleLimit += 40;
            renderAtividadeList();
            break;
        case "open-cloud-modal":
            window.openCloudModal?.();
            break;
        case "select-cloud-folder":
            window.selectCloudFolder?.(actionEl.dataset.provider || "", actionEl.dataset.folderPath || "");
            break;
        case "pick-folder": {
            const targetId = actionEl.dataset.targetInput || "";
            const dialogTitle = actionEl.dataset.dialogTitle || "Selecionar Pasta";
            const inputEl = targetId ? document.getElementById(targetId) : null;
            const initialPath = inputEl?.value?.trim() || null;
            invoke("pick_folder", { title: dialogTitle, initialPath })
                .then((selected) => {
                    if (selected && inputEl) {
                        inputEl.value = selected;
                        // Se estiver adicionando jogo e o nome estiver vazio, sugere o nome da pasta
                        if (targetId === "add-game-path") {
                            const nameInput = document.getElementById("add-game-name");
                            if (nameInput && !nameInput.value.trim()) {
                                const folderName = selected.replace(/[\\/]+$/, "").split(/[\\/]/).pop();
                                if (folderName) nameInput.value = folderName;
                            }
                        }
                    }
                })
                .catch((err) => showToast(`Não foi possível abrir o seletor de pastas: ${err}`, "error"));
            break;
        }
    }
});

document.addEventListener(
    "error",
    (event) => {
        const img = event.target;
        if (img && img.tagName === "IMG" && img.dataset.coverFallback === "1") {
            window.handleCoverError?.(
                img,
                img.dataset.appId || "",
                img.dataset.gameName || "",
                img.dataset.initials || "?",
                img.dataset.gradClass || "grad-0"
            );
        }
    },
    true
);

function timeAgo(isoString) {
    if (!isoString) return "—";
    const now = new Date();
    const then = new Date(isoString);
    const diff = Math.floor((now - then) / 1000);
    if (diff < 60) return "agora mesmo";
    if (diff < 3600) return `há ${Math.floor(diff / 60)} min`;
    if (diff < 86400) return `há ${Math.floor(diff / 3600)}h`;
    return then.toLocaleDateString("pt-BR", { day: "2-digit", month: "short" });
}

function formatHour(isoString) {
    if (!isoString) return "—";
    const d = new Date(isoString);
    const today = new Date();
    const prefix = d.toDateString() === today.toDateString() ? "Hoje" : d.toLocaleDateString("pt-BR", { day: "2-digit", month: "short" });
    return `${prefix}, ${d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`;
}

function formatBytes(bytes) {
    if (!bytes || bytes === 0) return "0 B";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1048576).toFixed(1)} MB`;
}

// ── Notificações Flutuantes (Toast) ──────────────────────────────────────────

function showToast(message, type = "info") {
    const container = document.getElementById("toast-container");
    if (!container) return;
    // Toast em formato de bandeirinha de checkpoint: mastro com bolinha
    // dourada + flâmula com recorte em V (ver .toast-* no style.css).
    const toast = document.createElement("div");
    toast.className = `toast ${type}`;
    toast.setAttribute("role", "status");
    const pole = document.createElement("span");
    pole.className = "toast-pole";
    pole.setAttribute("aria-hidden", "true");
    const flag = document.createElement("span");
    flag.className = "toast-flag";
    const icons = {
        success: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4.5 12.5 5 5 10-11"/></svg>',
        error: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
        info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="8" r="1.4" fill="currentColor" stroke="none"/><path d="M12 11.5V17"/></svg>'
    };
    const iconSpan = document.createElement("span");
    iconSpan.className = "toast-icon";
    iconSpan.innerHTML = icons[type] || icons.info;
    const msgSpan = document.createElement("span");
    msgSpan.className = "toast-message";
    msgSpan.textContent = String(message ?? "");
    flag.append(iconSpan, msgSpan);
    toast.append(pole, flag);
    container.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add("show"));
    setTimeout(() => {
        toast.classList.add("leaving");
        setTimeout(() => toast.remove(), 260);
    }, 4000);
}

// ── Diálogo Moderno de Confirmação In-App ─────────────────────────────────────

function showConfirmDialog(title, message, options = {}) {
    return new Promise((resolve) => {
        const modal = document.getElementById("modal-confirm");
        const titleEl = document.getElementById("modal-confirm-title");
        const msgEl = document.getElementById("modal-confirm-message");
        const okBtn = document.getElementById("modal-confirm-ok");
        const cancelBtn = document.getElementById("modal-confirm-cancel");
        const closeBtn = document.getElementById("modal-confirm-close");
        if (!modal) {
            resolve(window.confirm(`${title}\n\n${message}`));
            return;
        }
        titleEl.textContent = title;
        msgEl.textContent = message;
        okBtn.textContent = options.confirmLabel || "Confirmar";
        cancelBtn.textContent = options.cancelLabel || "Cancelar";
        okBtn.className = options.danger ? "btn-danger" : "btn-primary";
        modal.classList.remove("hidden");

        const cleanup = () => {
            modal.classList.add("hidden");
            okBtn.removeEventListener("click", onOk);
            cancelBtn.removeEventListener("click", onCancel);
            closeBtn?.removeEventListener("click", onCancel);
            document.removeEventListener("keydown", onKeyDown);
        };
        const onOk = () => { cleanup(); resolve(true); };
        const onCancel = () => { cleanup(); resolve(false); };
        const onKeyDown = (e) => {
            if (e.key === "Escape") onCancel();
        };

        okBtn.addEventListener("click", onOk);
        cancelBtn.addEventListener("click", onCancel);
        closeBtn?.addEventListener("click", onCancel);
        document.addEventListener("keydown", onKeyDown);
    });
}

// ── Tema Escuro / Claro (Dark Mode) ──────────────────────────────────────────

function initTheme() {
    const saved = localStorage.getItem("checkpoint_theme");
    const isDark = saved !== "light";
    setTheme(isDark);
}

function setTheme(dark) {
    const sunIcon = document.getElementById("theme-icon-sun");
    const moonIcon = document.getElementById("theme-icon-moon");
    const themeLabel = document.getElementById("theme-toggle-label");
    if (dark) {
        document.body.classList.add("dark");
        if (sunIcon) sunIcon.style.display = "block";
        if (moonIcon) moonIcon.style.display = "none";
        if (themeLabel) themeLabel.textContent = "Modo Claro";
        localStorage.setItem("checkpoint_theme", "dark");
    } else {
        document.body.classList.remove("dark");
        if (sunIcon) sunIcon.style.display = "none";
        if (moonIcon) moonIcon.style.display = "block";
        if (themeLabel) themeLabel.textContent = "Modo Escuro";
        localStorage.setItem("checkpoint_theme", "light");
    }
}

document.getElementById("btn-theme-toggle")?.addEventListener("click", () => {
    const isDark = document.body.classList.contains("dark");
    setTheme(!isDark);
});

// ── Central de Ajuda & Guia Rápido ───────────────────────────────────────────

document.getElementById("btn-open-help")?.addEventListener("click", () => {
    document.getElementById("modal-help")?.classList.remove("hidden");
});
document.getElementById("btn-close-help")?.addEventListener("click", () => {
    document.getElementById("modal-help")?.classList.add("hidden");
});
document.getElementById("btn-help-close")?.addEventListener("click", () => {
    document.getElementById("modal-help")?.classList.add("hidden");
});

// ── Controles da Janela (Nativos via IPC) ──────────────────────────────────────

const btnTitleMin = document.getElementById("titlebar-minimize");
const btnTitleMax = document.getElementById("titlebar-maximize");
const btnTitleClose = document.getElementById("titlebar-close");

[btnTitleMin, btnTitleMax, btnTitleClose].forEach(btn => {
    if (!btn) return;
    btn.addEventListener("pointerdown", (e) => e.stopPropagation());
    btn.addEventListener("mousedown", (e) => e.stopPropagation());
    btn.addEventListener("click", (e) => e.stopPropagation());
});

btnTitleMin?.addEventListener("click", () => {
    invoke("window_minimize").catch(console.error);
});
btnTitleMax?.addEventListener("click", () => {
    invoke("window_toggle_maximize").catch(console.error);
});
btnTitleClose?.addEventListener("click", () => {
    invoke("window_close").catch(console.error);
});

// Duplo clique na barra de título para maximizar/restaurar
document.querySelector(".titlebar-drag-spacer")?.addEventListener("dblclick", () => {
    invoke("window_toggle_maximize").catch(console.error);
});
document.querySelector(".titlebar-brand")?.addEventListener("dblclick", () => {
    invoke("window_toggle_maximize").catch(console.error);
});

// ── Navegação de Abas ─────────────────────────────────────────────────────────

const tabs = {
    "nav-inicio":       "tab-inicio",
    "nav-jogos":        "tab-jogos",
    "nav-atividade":    "tab-atividade",
    "nav-nuvem":        "tab-nuvem",
    "nav-config":       "tab-config",
};

function showTab(navId) {
    Object.values(tabs).forEach(tabId => {
        const el = document.getElementById(tabId);
        if (el) el.classList.add("hidden");
    });
    Object.keys(tabs).forEach(id => {
        const el = document.getElementById(id);
        if (el) el.classList.remove("active");
    });
    const tabId = tabs[navId];
    const tab = document.getElementById(tabId);
    if (tab) tab.classList.remove("hidden");
    const nav = document.getElementById(navId);
    if (nav) nav.classList.add("active");
}

Object.keys(tabs).forEach(navId => {
    document.getElementById(navId)?.addEventListener("click", (e) => {
        e.preventDefault();
        showTab(navId);
        if (navId === "nav-jogos") loadJogos();
        if (navId === "nav-atividade") loadAtividade();
        if (navId === "nav-nuvem") loadNuvem();
        if (navId === "nav-config") loadConfig();
    });
});

document.getElementById("link-ver-todos")?.addEventListener("click", (e) => {
    e.preventDefault();
    showTab("nav-jogos");
    loadJogos();
});

// ── Aba: Início ───────────────────────────────────────────────────────────────

// Ícones vetoriais SVG oficiais dos provedores de nuvem
function getGoogleDriveIcon(size = 18) {
    const height = Math.round(size * 78 / 87.3);
    return `<svg style="width:${size}px;height:${height}px;flex-shrink:0;vertical-align:middle;" viewBox="0 0 87.3 78" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="m6.6 66.85 3.85 6.65c.8 1.4 1.95 2.5 3.3 3.3l13.75-23.8h-27.5c0 1.55.4 3.1 1.2 4.5z" fill="#0066da"/>
        <path d="m43.65 25-13.75-23.8c-1.35.8-2.5 1.9-3.3 3.3l-25.4 44a9.06 9.06 0 0 0 -1.2 4.5h27.5z" fill="#00ac47"/>
        <path d="m73.55 76.8c1.35-.8 2.5-1.9 3.3-3.3l1.6-2.75 7.65-13.25c.8-1.4 1.2-2.95 1.2-4.5h-27.502l5.852 11.5z" fill="#ea4335"/>
        <path d="m43.65 25 13.75-23.8c-1.35-.8-2.9-1.2-4.5-1.2h-18.5c-1.6 0-3.15.45-4.5 1.2z" fill="#00832d"/>
        <path d="m59.8 53h-32.3l-13.75 23.8c1.35.8 2.9 1.2 4.5 1.2h50.8c1.6 0 3.15-.45 4.5-1.2z" fill="#2684fc"/>
        <path d="m73.4 26.5-12.7-22c-.8-1.4-1.95-2.5-3.3-3.3l-13.75 23.8 16.15 28h27.45c0-1.55-.4-3.1-1.2-4.5z" fill="#ffba00"/>
    </svg>`;
}

function getOneDriveIcon(size = 20) {
    const height = Math.round(size * 18 / 24);
    return `<svg style="width:${size}px;height:${height}px;flex-shrink:0;vertical-align:middle;" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M10.15 17.5H4.25A3.25 3.25 0 0 1 1 14.25a3.25 3.25 0 0 1 2.94-3.23A4.5 4.5 0 0 1 12.63 9.4a4.48 4.48 0 0 1 2.27 1.58A5 5 0 0 0 10.15 17.5z" fill="#0364B8"/>
        <path d="M18.5 17.5h-8.35a5 5 0 0 1 4.75-6.52c.6 0 1.18.1 1.72.3A4.25 4.25 0 0 1 18.5 9a4.25 4.25 0 0 1 4.25 4.25A4.25 4.25 0 0 1 18.5 17.5z" fill="#1490DF"/>
        <path d="M18.5 17.5h-8.35a4.98 4.98 0 0 1 2.68-4.42 4.24 4.24 0 0 1 2.07-.58 4.25 4.25 0 0 1 3.6 2 4.25 4.25 0 0 1 0 3z" fill="#28A8EA"/>
    </svg>`;
}

function getCloudWarnIcon(size = 18) {
    return `<svg style="width:${size}px;height:${size}px;flex-shrink:0;vertical-align:middle;color:#d97706;" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/></svg>`;
}

function identifyCloudProvider(providerType, path = "", name = "") {
    const p = (providerType || "").toLowerCase();
    const s = (path || "").toLowerCase();
    const n = (name || "").toLowerCase();

    // 1. OneDrive verificado primeiro para evitar falso-positivo com substring "drive"
    const isOneDrive = (p === "onedrive") || n.includes("onedrive") || s.includes("onedrive");
    if (isOneDrive) {
        return "onedrive";
    }

    // 2. Google Drive
    const isGDrive = (p === "google_drive")
        || n.includes("google")
        || n.includes("drive")
        || s.includes("google")
        || s.includes("meu drive")
        || s.includes("my drive")
        || s.startsWith("g:")
        || s.startsWith("h:");
    if (isGDrive) {
        return "google_drive";
    }

    if (p === "local_folder" || s.length > 0) {
        return "local_folder";
    }
    return "none";
}

// Resolução de imagem de capa quando a URL estática falha (404 ou erro de rede)
window.handleCoverError = async function(img, appId, gameName, initials, gradClass) {
    if (!img.dataset.retried) {
        img.dataset.retried = "1";
        try {
            const resolvedUrl = await invoke("resolve_game_cover", { 
                appId: appId || null, 
                gameName: gameName || null 
            });
            if (resolvedUrl && resolvedUrl !== img.src) {
                img.src = resolvedUrl;
                return;
            }
        } catch (_) {}
    }
    const isSmall = img.classList.contains("game-cover-art-sm");
    const avatar = document.createElement("div");
    avatar.className = `game-avatar ${gradClass}`;
    if (isSmall) {
        avatar.style.width = "38px";
        avatar.style.height = "38px";
    } else {
        avatar.style.width = "44px";
        avatar.style.height = "44px";
        avatar.style.fontSize = "14px";
    }
    avatar.textContent = initials;
    img.replaceWith(avatar);
};

async function updateCloudBadge() {
    try {
        const cloudCfg = await invoke("get_cloud_config");
        cachedCloudConfig = cloudCfg;
        const badgeEl = document.getElementById("cloud-status-badge");
        const iconEl = document.getElementById("cloud-badge-icon");
        const textEl = document.getElementById("cloud-badge-text");
        if (!badgeEl) return;

        badgeEl.classList.remove("cloud-badge-onedrive", "cloud-badge-gdrive", "cloud-badge-warning");

        const identified = identifyCloudProvider(cloudCfg.provider, cloudCfg.local_sync_path);

        if (cloudCfg.enabled) {
            if (identified === "google_drive") {
                if (iconEl) iconEl.innerHTML = getGoogleDriveIcon(17);
                if (textEl) textEl.textContent = "Google Drive";
                badgeEl.classList.add("cloud-badge-gdrive");
                badgeEl.title = `Google Drive Conectado em: ${cloudCfg.local_sync_path}\nClique para gerenciar`;
            } else if (identified === "onedrive") {
                if (iconEl) iconEl.innerHTML = getOneDriveIcon(19);
                if (textEl) textEl.textContent = "OneDrive";
                badgeEl.classList.add("cloud-badge-onedrive");
                badgeEl.title = `Microsoft OneDrive Conectado em: ${cloudCfg.local_sync_path}\nClique para gerenciar`;
            } else {
                if (iconEl) iconEl.innerHTML = `<svg style="width:16px;height:16px;flex-shrink:0;vertical-align:middle;" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z"/></svg>`;
                if (textEl) textEl.textContent = "Pasta Local";
                badgeEl.title = `Sincronização ativa em: ${cloudCfg.local_sync_path}\nClique para gerenciar`;
            }
        } else {
            if (iconEl) iconEl.innerHTML = getCloudWarnIcon(17);
            if (textEl) textEl.textContent = "Nuvem Inativa";
            badgeEl.classList.add("cloud-badge-warning");
            badgeEl.title = "Clique para configurar a sincronização em nuvem";
        }
    } catch (e) {
        console.error("Erro ao atualizar badge de nuvem:", e);
    }
}

document.getElementById("cloud-status-badge")?.addEventListener("click", () => {
    showTab("nav-nuvem");
    loadNuvem();
});

async function loadInicio() {
    let latestLocBackup = null;
    try {
        const locs = await invoke("get_locations");
        cachedLocations = locs;
        latestLocBackup = locs.find(l => l.last_backup_time)?.last_backup_time;

        // Jogos recentes: prioriza jogos que possuem histórico de backup ou arquivos monitorados
        const comAtividade = locs.filter(l => l.last_backup_time || (l.monitored_files_count > 0));
        renderJogosRecentes((comAtividade.length > 0 ? comAtividade : locs).slice(0, 6));
    } catch (e) {
        console.error("Erro ao carregar jogos recentes:", e);
    }

    await updateCloudBadge();

    try {
        const data = await invoke("get_dashboard_status");

        const elGames = document.getElementById("kpi-games");
        const elSaves = document.getElementById("kpi-saves");
        const elSavesLabel = document.getElementById("kpi-saves-label");
        const elTime = document.getElementById("kpi-time");
        const totalGames = data.save_locations_count ?? 0;
        const totalFiles = data.snapshots_count ?? 0;
        const pendingSync = data.sync_pending_count ?? 0;
        watchPendingSync(pendingSync);

        if (elGames) elGames.textContent = totalGames;
        if (elSaves) elSaves.textContent = totalFiles;
        if (elSavesLabel) {
            elSavesLabel.textContent = pendingSync > 0
                ? `arquivos (${pendingSync} pendentes)`
                : "arquivos protegidos";
        }
        if (elTime) {
            if (data.last_reconciliation_time) {
                elTime.textContent = formatHour(data.last_reconciliation_time);
            } else if (latestLocBackup) {
                elTime.textContent = timeAgo(latestLocBackup);
            } else {
                elTime.textContent = "—";
            }
        }

        const bannerTitle = document.getElementById("status-title");
        const bannerText = document.getElementById("status-text");
        const bannerIcon = document.getElementById("status-icon-circle");
        const cloudEnabled = Boolean(cachedCloudConfig?.enabled);
        const cloudId = identifyCloudProvider(cachedCloudConfig?.provider, cachedCloudConfig?.local_sync_path);
        const cloudLabel = cloudId === "google_drive" ? "Google Drive"
                         : cloudId === "onedrive" ? "Microsoft OneDrive"
                         : "sua pasta na nuvem";

        if (bannerIcon) {
            bannerIcon.classList.remove("status-warn", "status-syncing", "status-idle");
        }

        if (totalGames === 0) {
            if (bannerTitle) bannerTitle.textContent = "Nenhum jogo monitorado";
            if (bannerText) bannerText.textContent = "Clique em Buscar Jogos abaixo para detectar seus saves automaticamente.";
            if (bannerIcon) bannerIcon.classList.add("status-idle");
        } else if (!cloudEnabled) {
            if (bannerTitle) bannerTitle.textContent = "Protegido localmente";
            if (bannerText) bannerText.textContent = "Seus saves estão seguros neste PC. Conecte o Google Drive ou OneDrive na aba Nuvem para cópia remota.";
            if (bannerIcon) bannerIcon.classList.add("status-warn");
        } else if (pendingSync > 0) {
            if (bannerTitle) bannerTitle.textContent = "Sincronizando com a nuvem...";
            if (bannerText) bannerText.textContent = `${pendingSync} arquivo(s) aguardando envio para ${cloudLabel}.`;
            if (bannerIcon) bannerIcon.classList.add("status-syncing");
        } else {
            if (bannerTitle) bannerTitle.textContent = "Tudo protegido";
            if (bannerText) bannerText.textContent = `Seus saves estão seguros neste PC e sincronizados com ${cloudLabel}.`;
        }
    } catch (e) {
        console.error("Erro ao carregar dashboard:", e);
    }
}

function renderJogosRecentes(locations) {
    const container = document.getElementById("jogos-recentes-list");
    if (!container) return;
    if (!locations || locations.length === 0) {
        container.innerHTML = `
        <div style="text-align:center;padding:26px 16px;background:rgba(255,255,255,0.02);border:1px dashed var(--border-color, #334155);border-radius:12px;">
            <div style="font-size:28px;margin-bottom:8px;">🎮</div>
            <h3 style="font-size:15px;font-weight:600;margin-bottom:6px;color:var(--text-primary, #f1f5f9);">Nenhum jogo monitorado no momento</h3>
            <p style="font-size:13px;color:#94a3b8;max-width:440px;margin:0 auto 16px auto;">O Checkpoint busca jogos instalados da Steam, GOG e pastas locais de saves. Clique no botão abaixo para escanear seu computador.</p>
            <div style="display:flex;justify-content:center;gap:10px;flex-wrap:wrap;">
                <button data-action="trigger-scan" class="btn-primary" style="display:inline-flex;align-items:center;gap:8px;padding:8px 18px;font-size:13px;">
                    <svg width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/></svg>
                    <span>Escanear Jogos Agora</span>
                </button>
                <button data-action="open-add-game" class="btn-secondary" style="display:inline-flex;align-items:center;gap:6px;padding:8px 14px;font-size:13px;">
                    <span>+ Adicionar Manualmente</span>
                </button>
            </div>
        </div>`;
        return;
    }
    // Jogos encontrados — reseta o contador de auto-refresh
    window._discoveryAutoRefreshCount = 0;

    container.innerHTML = locations.map((loc, i) => {

        const rawName = loc.game_name || "Jogo";
        const initials = rawName.substring(0, 2).toUpperCase();
        const gradClass = `grad-${i % 6}`;
        const appId = (loc.cover_url?.match(/\/apps\/(\d+)\//)?.[1]) || "";
        const avatarHtml = loc.cover_url
            ? `<img src="${escapeHtml(loc.cover_url)}" class="game-cover-art game-cover-art-sm" data-cover-fallback="1" data-app-id="${escapeHtml(appId)}" data-game-name="${escapeHtml(rawName)}" data-initials="${escapeHtml(initials)}" data-grad-class="${gradClass}" alt="${escapeHtml(rawName)}" />`
            : `<div class="game-avatar ${gradClass}" data-loc-id="${escapeHtml(loc.id)}" style="width:40px;height:40px;">${escapeHtml(initials)}</div>`;

        const timeSubtext = loc.last_backup_time ? `Backup ${timeAgo(loc.last_backup_time)}` : (loc.platform || "PC");
        const countLabel = (loc.save_slots_count > 0 && loc.save_slots_count < (loc.monitored_files_count ?? 0))
            ? `${Number(loc.save_slots_count)} slot(s)`
            : `${Number(loc.monitored_files_count ?? 0)} arquivo(s)`;
        const sizeLabel = loc.total_size_bytes > 0 ? ` · ${loc.total_size_formatted}` : "";
        const statusBadge = loc.last_backup_time
            ? `<span class="badge-synced" title="Último backup: ${escapeHtml(loc.last_backup_time)}">Protegido</span>`
            : `<span class="badge-synced">Ativo</span>`;

        return `
        <div class="game-item game-card-clickable" data-action="open-game-details" data-loc-id="${escapeHtml(loc.id)}">
            ${avatarHtml}
            <div class="game-info">
                <p class="game-name">${escapeHtml(rawName)}</p>
                <p class="game-subtext">${escapeHtml(countLabel)}${escapeHtml(sizeLabel)} · ${escapeHtml(timeSubtext)}</p>
            </div>
            ${statusBadge}
        </div>`;
    }).join("");

    // Resolução dinâmica em segundo plano para jogos que ainda não possuem URL estática
    locations.forEach((loc, i) => {
        if (!loc.cover_url && loc.game_name) {
            const initials = (loc.game_name || "?").substring(0, 2).toUpperCase();
            const gradClass = `grad-${i % 6}`;
            const safeGameName = (loc.game_name || "").replace(/'/g, "\\'");
            invoke("resolve_game_cover", { appId: null, gameName: loc.game_name }).then(url => {
                if (url) {
                    loc.cover_url = url;
                    const avatarEl = container.querySelector(`.game-avatar[data-loc-id="${loc.id}"]`);
                    if (avatarEl) {
                        const img = document.createElement("img");
                        img.src = url;
                        img.className = "game-cover-art game-cover-art-sm";
                        img.style.width = "38px";
                        img.style.height = "38px";
                        img.alt = loc.game_name;
                        img.onerror = () => window.handleCoverError(img, "", safeGameName, initials, gradClass);
                        avatarEl.replaceWith(img);
                    }
                }
            }).catch(() => {});
        }
    });
}

// ── Aba: Jogos ────────────────────────────────────────────────────────────────

let cachedLocations = [];

async function loadJogos() {
    const container = document.getElementById("jogos-list");
    if (!container) return;
    container.innerHTML = `<p style="font-size:13px;color:#94a3b8;">Carregando jogos...</p>`;
    try {
        cachedLocations = await invoke("get_locations");
        const query = document.getElementById("jogos-search-input")?.value?.trim() || "";
        renderJogosList(query);
    } catch (e) {
        container.innerHTML = `<p style="font-size:13px;color:#ef4444;">Erro ao carregar jogos: ${escapeHtml(e)}</p>`;
    }
}

function renderJogosList(query = "") {
    const container = document.getElementById("jogos-list");
    if (!container) return;

    const lowerQuery = query.toLowerCase();
    const filtered = cachedLocations.filter(loc => {
        const name = (loc.game_name || "").toLowerCase();
        const path = (loc.path || "").toLowerCase();
        return name.includes(lowerQuery) || path.includes(lowerQuery);
    });

    if (filtered.length === 0) {
        if (query) {
            container.innerHTML = `<p style="font-size:13px;color:#94a3b8;padding:12px 0;">Nenhum jogo encontrado para "${escapeHtml(query)}".</p>`;
        } else {
            container.innerHTML = `
            <div style="text-align:center;padding:36px 16px;background:rgba(255,255,255,0.03);border:1px dashed #cbd5e1;border-radius:12px;margin-top:8px;">
                <p style="font-size:14px;font-weight:600;color:#64748b;margin-bottom:6px;">Nenhum jogo detectado nesta máquina</p>
                <p style="font-size:12.5px;color:#94a3b8;margin-bottom:16px;">Você pode fazer uma varredura automática agora ou adicionar uma pasta de save manualmente.</p>
                <div style="display:inline-flex;gap:10px;">
                    <button data-action="trigger-scan" class="btn-primary" style="display:inline-flex;align-items:center;gap:6px;font-size:13px;padding:8px 14px;">
                        <svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/></svg>
                        <span>Escanear Jogos Instalados</span>
                    </button>
                    <button data-action="open-add-game" class="btn-secondary" style="font-size:13px;padding:8px 14px;">
                        + Adicionar Pasta
                    </button>
                </div>
            </div>`;
        }
        return;
    }

    container.innerHTML = filtered.map((loc, i) => {
        const rawName = loc.game_name || "Jogo Desconhecido";
        const initials = rawName.substring(0, 2).toUpperCase();
        const gradClass = `grad-${i % 6}`;
        const appId = (loc.cover_url?.match(/\/apps\/(\d+)\//)?.[1]) || "";
        const avatarHtml = loc.cover_url
            ? `<img src="${escapeHtml(loc.cover_url)}" class="game-cover-art" data-cover-fallback="1" data-app-id="${escapeHtml(appId)}" data-game-name="${escapeHtml(rawName)}" data-initials="${escapeHtml(initials)}" data-grad-class="${gradClass}" alt="${escapeHtml(rawName)}" />`
            : `<div class="game-avatar ${gradClass}" data-loc-id="${escapeHtml(loc.id)}" style="width:44px;height:44px;font-size:14px;">${escapeHtml(initials)}</div>`;

        const countLabel = (loc.save_slots_count > 0 && loc.save_slots_count < (loc.monitored_files_count ?? 0))
            ? `${Number(loc.save_slots_count)} slot(s) (${Number(loc.monitored_files_count ?? 0)} arquivos)`
            : `${Number(loc.monitored_files_count ?? 0)} arquivo(s)`;
        const sizeLabel = loc.total_size_bytes > 0 ? ` · ${loc.total_size_formatted}` : "";

        return `
        <div class="content-card game-card-clickable" style="display:flex;align-items:center;gap:14px;margin-bottom:10px;padding:14px;" data-action="open-game-details" data-loc-id="${escapeHtml(loc.id)}">
            ${avatarHtml}
            <div class="game-info">
                <p class="game-name" style="font-size:14px;">${escapeHtml(rawName)}</p>
                <p class="game-subtext game-path-text">${escapeHtml(loc.path || "")}</p>
                <p class="game-subtext">${escapeHtml(countLabel)}${escapeHtml(sizeLabel)} · ${escapeHtml(loc.platform || "Genérica")}${loc.last_backup_time ? ` · Backup ${escapeHtml(timeAgo(loc.last_backup_time))}` : ""}</p>
            </div>
            <div style="display:flex;align-items:center;gap:8px;">
                <span class="badge-synced">Monitorado</span>
                <button class="btn-secondary" style="padding:5px 8px;font-size:12px;color:#ef4444;border-color:rgba(239,68,68,0.25);display:inline-flex;align-items:center;" title="Remover jogo do monitoramento" data-action="delete-game" data-loc-id="${escapeHtml(loc.id)}" data-game-name="${escapeHtml(rawName)}">
                    <svg width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
                </button>
            </div>
        </div>`;
    }).join("");

    // Resolução dinâmica em segundo plano para jogos da lista geral
    filtered.forEach((loc, i) => {
        if (!loc.cover_url && loc.game_name) {
            const initials = (loc.game_name || "?").substring(0, 2).toUpperCase();
            const gradClass = `grad-${i % 6}`;
            const safeGameName = (loc.game_name || "").replace(/'/g, "\\'");
            invoke("resolve_game_cover", { appId: null, gameName: loc.game_name }).then(url => {
                if (url) {
                    loc.cover_url = url;
                    const avatarEl = container.querySelector(`.game-avatar[data-loc-id="${loc.id}"]`);
                    if (avatarEl) {
                        const img = document.createElement("img");
                        img.src = url;
                        img.className = "game-cover-art";
                        img.alt = loc.game_name;
                        img.onerror = () => window.handleCoverError(img, "", safeGameName, initials, gradClass);
                        avatarEl.replaceWith(img);
                    }
                }
            }).catch(() => {});
        }
    });
}

// Filtro em tempo real no campo de busca
document.getElementById("jogos-search-input")?.addEventListener("input", (e) => {
    renderJogosList(e.target.value.trim());
});

window.openAddGameModal = function() {
    const nameInput = document.getElementById("add-game-name");
    const pathInput = document.getElementById("add-game-path");
    if (nameInput) nameInput.value = "";
    if (pathInput) pathInput.value = "";
    document.getElementById("modal-add-game")?.classList.remove("hidden");
    if (nameInput) nameInput.focus();
};

window.triggerScanGames = async function() {
    const buttons = [
        document.getElementById("btn-scan-games"),
        document.getElementById("btn-scan-games-recentes"),
    ].filter(Boolean);

    const savedState = buttons.map(b => ({ btn: b, html: b.innerHTML }));
    buttons.forEach(b => {
        b.disabled = true;
        b.innerHTML = `<span class="btn-spinner"></span> <span>Buscando...</span>`;
    });

    try {
        const res = await withActivityBar(
            "Buscando jogos...",
            () => invoke("scan_games"),
            "Busca concluída.",
            "Não foi possível buscar os jogos."
        );
        showToast(`Busca concluída — ${res.games_count} jogo(s) detectado(s).`, "success");
        await loadJogos();
        await loadInicio();
    } catch (err) {
        console.error("Erro ao buscar jogos:", err);
        showToast("Não foi possível buscar os jogos. Tente de novo.", "error");
    } finally {
        savedState.forEach(s => {
            s.btn.disabled = false;
            s.btn.innerHTML = s.html;
        });
    }
};

document.getElementById("btn-scan-games")?.addEventListener("click", () => {
    window.triggerScanGames();
});
document.getElementById("btn-scan-games-recentes")?.addEventListener("click", () => {
    window.triggerScanGames();
});

document.getElementById("btn-clean-games")?.addEventListener("click", async () => {
    const btn = document.getElementById("btn-clean-games");
    const originalHtml = btn ? btn.innerHTML : "";
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = `<span style="width:13px;height:13px;border:2px solid currentColor;border-top-color:transparent;border-radius:50%;display:inline-block;animation:spin 0.8s linear infinite;"></span><span>Limpando...</span>`;
    }
    try {
        const res = await invoke("clean_unrecognized_games");
        if (res.locations_removed > 0 || res.games_removed > 0) {
            showToast(`Limpeza concluída! ${res.games_removed} jogo(s) e ${res.locations_removed} local(is) não reconhecidos foram removidos.`, "success");
        } else {
            showToast("Nenhum registro antigo ou órfão encontrado para remover.", "info");
        }
        await loadJogos();
        await loadInicio();
    } catch (err) {
        showToast(`Erro na limpeza: ${err}`, "error");
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = originalHtml;
        }
    }
});


// ── Modal: Detalhes do Jogo ──────────────────────────────────────────────────

window.openGameDetails = function(locationId) {
    const loc = cachedLocations.find(l => String(l.id) === String(locationId));
    if (!loc) return;

    const modal = document.getElementById("modal-game-details");
    const titleEl = document.getElementById("modal-details-title");
    const pathEl = document.getElementById("modal-details-path");
    const filesEl = document.getElementById("modal-details-files");
    const diskEl = document.getElementById("modal-details-disk");
    const backupEl = document.getElementById("modal-details-backup");
    const openBtn = document.getElementById("btn-details-open-folder");

    if (titleEl) titleEl.textContent = loc.game_name || "Detalhes do Jogo";

    // Controle de renomeação inline do jogo
    const renameRow = document.getElementById("details-rename-row");
    const renameInput = document.getElementById("details-rename-input");
    const renameToggleBtn = document.getElementById("btn-details-rename-toggle");
    const renameSaveBtn = document.getElementById("btn-details-rename-save");
    const renameCancelBtn = document.getElementById("btn-details-rename-cancel");
    if (renameRow) renameRow.classList.add("hidden");
    if (renameInput) renameInput.value = loc.game_name || "";
    if (renameToggleBtn) {
        renameToggleBtn.onclick = () => {
            if (!renameRow) return;
            renameRow.classList.toggle("hidden");
            if (!renameRow.classList.contains("hidden") && renameInput) {
                renameInput.value = titleEl?.textContent || loc.game_name || "";
                renameInput.focus();
                renameInput.select();
            }
        };
    }
    if (renameCancelBtn) {
        renameCancelBtn.onclick = () => renameRow?.classList.add("hidden");
    }
    if (renameSaveBtn) {
        renameSaveBtn.onclick = async () => {
            const newName = (renameInput?.value || "").trim();
            if (!newName) {
                showToast("Digite um nome válido para o jogo.", "error");
                return;
            }
            const oldName = titleEl?.textContent || loc.game_name || "este jogo";
            if (newName === oldName) {
                renameRow?.classList.add("hidden");
                return;
            }
            const confirmed = await showConfirmDialog(
                "Confirmar renomeação",
                `Renomear "${oldName}" para "${newName}"?\n\nO novo nome será aplicado ao registro deste jogo, a todos os seus locais de save monitorados e ao histórico de backups no checkpoint.`,
                { confirmLabel: "Renomear" }
            );
            if (!confirmed) return;
            renameSaveBtn.disabled = true;
            try {
                const updated = await invoke("rename_game", {
                    locationId: String(loc.id),
                    newName
                });
                if (titleEl) titleEl.textContent = updated;
                renameRow?.classList.add("hidden");
                showToast(`Jogo renomeado para "${updated}".`, "success");
                await loadJogos();
                await loadInicio();
            } catch (err) {
                showToast(`Erro ao renomear jogo: ${err}`, "error");
            } finally {
                renameSaveBtn.disabled = false;
            }
        };
    }
    if (pathEl) pathEl.textContent = loc.path || "—";
    if (filesEl) filesEl.textContent = `${loc.monitored_files_count ?? 0} arquivo(s)`;
    if (backupEl) backupEl.textContent = loc.last_backup_time ? timeAgo(loc.last_backup_time) : "Nenhum";
    if (diskEl) {
        diskEl.textContent = loc.exists_on_disk ? "Detectado no Disco" : "Caminho Não Encontrado";
        diskEl.style.color = loc.exists_on_disk ? "#10b981" : "#ef4444";
    }

    if (openBtn) {
        openBtn.onclick = () => {
            invoke("open_folder", { path: loc.path }).catch(err => {
                showToast(`Erro ao abrir pasta: ${err}`, "error");
            });
        };
    }

    const backupNowBtn = document.getElementById("btn-details-backup-now");
    if (backupNowBtn) {
        backupNowBtn.disabled = false;
        backupNowBtn.textContent = "Fazer Backup Agora";
        backupNowBtn.onclick = async () => {
            backupNowBtn.disabled = true;
            backupNowBtn.innerHTML = `<span class="btn-spinner"></span> Fazendo backup...`;
            try {
                const msg = await withActivityBar(
                    "Fazendo backup...",
                    () => invoke("backup_game_now", { locationId: loc.id }),
                    "Backup concluído.",
                    "Não foi possível fazer o backup."
                );
                showToast(msg, "success");
                await loadJogos();
                await loadInicio();
                if (backupEl) backupEl.textContent = "agora mesmo";
            } catch (err) {
                console.error("Erro ao fazer backup:", err);
                showToast("Não foi possível fazer o backup. Tente de novo.", "error");
            } finally {
                backupNowBtn.disabled = false;
                backupNowBtn.textContent = "Fazer Backup Agora";
            }
        };
    }

    const deleteBtn = document.getElementById("btn-details-delete-game");
    if (deleteBtn) {
        deleteBtn.onclick = () => {
            window.confirmDeleteGame(loc.id, loc.game_name);
        };
    }

    const btnRestoreLatest = document.getElementById("btn-details-restore-latest");
    const btnRestoreDaily = document.getElementById("btn-details-restore-daily");
    if (btnRestoreLatest) {
        btnRestoreLatest.onclick = () => window.handleRestoreGame(loc.id, loc.game_name, "latest");
    }
    if (btnRestoreDaily) {
        btnRestoreDaily.onclick = () => window.handleRestoreGame(loc.id, loc.game_name, "daily");
    }

    modal?.classList.remove("hidden");
};

window.handleRestoreGame = async function(locationId, gameName, targetType) {
    const isDaily = targetType === "daily";
    const typeLabel = isDaily ? "Save Diário (Daily)" : "Último Save (Latest)";
    const typeDesc = isDaily 
        ? "Você está prestes a reverter o jogo para o marco congelado no início do dia. Isso desfará qualquer problema ou alteração ocorrida durante as sessões de hoje."
        : "Você está prestes a restaurar a cópia mais recente salva pelo jogo.";

    const confirmed = await showConfirmDialog(
        `Restaurar: ${typeLabel}`,
        `${typeDesc}\n\nJogo: "${gameName}"\n\nFique tranquilo: um Safety Backup do seu save atual será criado antes da substituição.`
    );
    if (!confirmed) return;

    activityBar.start("Restaurando save...");
    try {
        const result = await invoke("restore_game_saves", { locationId: String(locationId), targetType });
        activityBar.finish(Boolean(result.success), result.success ? "Restauração concluída." : "Não foi possível restaurar.");
        if (result.success) {
            showToast(`Restauração de "${gameName}" (${typeLabel}) concluída com sucesso!`, "success");
            document.getElementById("modal-game-details")?.classList.add("hidden");
            await loadInicio();
            await loadJogos();
            await loadAtividade();
        } else {
            showToast(`Falha na restauração: ${result.error || "Erro desconhecido"}`, "error");
        }
    } catch (e) {
        activityBar.finish(false, "Não foi possível restaurar.");
        console.error("Erro ao restaurar:", e);
        showToast("Não foi possível restaurar. Tente de novo.", "error");
    }
};

window.confirmDeleteGame = async function(locationId, gameName) {
    const displayName = gameName || "este jogo";
    let preview = null;
    try {
        preview = await invoke("get_location_removal_preview", { locationId: String(locationId) });
    } catch (_) {
        preview = null;
    }

    let diskLine = "• Os backups locais deste jogo serão removidos do disco ao parar de monitorar.";
    if (preview) {
        if (!preview.will_delete_local_backups) {
            diskLine = `• Este jogo ainda possui ${preview.other_locations_count} outra(s) pasta(s) monitorada(s), portanto os backups locais em disco serão preservados.`;
        } else if (preview.local_backup_bytes > 0) {
            diskLine = `• Os backups locais em disco (${formatBytes(preview.local_backup_bytes)}) serão apagados para liberar espaço.`;
        } else {
            diskLine = "• Nenhum backup local adicional em disco precisa ser apagado.";
        }
    }

    const confirmed = await showConfirmDialog(
        "Parar de monitorar jogo?",
        `Deseja remover "${displayName}" do monitoramento do checkpoint?\n\n${diskLine}\n• Seus saves originais na pasta do jogo e backups já enviados para a nuvem NÃO serão apagados.\n• O jogo vai para a lista de Jogos Ignorados e pode ser reativado a qualquer momento em Configurações.`,
        { confirmLabel: "Parar de Monitorar", danger: true }
    );
    if (!confirmed) {
        return;
    }
    try {
        const freedBytes = await invoke("remove_game_location", { locationId: String(locationId) });
        const freedMsg = freedBytes > 0 ? ` (${formatBytes(freedBytes)} liberados)` : "";
        showToast(`"${displayName}" foi removido do monitoramento${freedMsg}.`, "success");
        document.getElementById("modal-game-details")?.classList.add("hidden");
        await loadJogos();
        await loadInicio();
        await loadAtividade();
    } catch (err) {
        showToast(`Erro ao remover jogo: ${err}`, "error");
    }
};

document.getElementById("btn-close-details")?.addEventListener("click", () => {
    document.getElementById("modal-game-details")?.classList.add("hidden");
});
document.getElementById("btn-details-close")?.addEventListener("click", () => {
    document.getElementById("modal-game-details")?.classList.add("hidden");
});

// ── Modal: Adicionar Jogo Manualmente ────────────────────────────────────────

document.getElementById("btn-open-add-game")?.addEventListener("click", () => {
    const nameInput = document.getElementById("add-game-name");
    const pathInput = document.getElementById("add-game-path");
    if (nameInput) nameInput.value = "";
    if (pathInput) pathInput.value = "";
    document.getElementById("modal-add-game")?.classList.remove("hidden");
    nameInput?.focus();
});

document.getElementById("btn-close-add-game")?.addEventListener("click", () => {
    document.getElementById("modal-add-game")?.classList.add("hidden");
});
document.getElementById("btn-cancel-add-game")?.addEventListener("click", () => {
    document.getElementById("modal-add-game")?.classList.add("hidden");
});

document.getElementById("btn-submit-add-game")?.addEventListener("click", async () => {
    const name = document.getElementById("add-game-name")?.value?.trim();
    const path = document.getElementById("add-game-path")?.value?.trim();

    if (!name || !path) {
        showToast("Por favor, preencha o nome do jogo e o caminho da pasta.", "error");
        return;
    }

    const btn = document.getElementById("btn-submit-add-game");
    if (btn) {
        btn.textContent = "Adicionando...";
        btn.disabled = true;
    }

    try {
        await invoke("add_game", { name, path });
        showToast(`Jogo "${name}" adicionado com sucesso!`, "success");
        document.getElementById("modal-add-game")?.classList.add("hidden");
        loadJogos();
    } catch (e) {
        showToast(`Erro ao adicionar jogo: ${e}`, "error");
    } finally {
        if (btn) {
            btn.textContent = "Adicionar Jogo";
            btn.disabled = false;
        }
    }
});

// ── Aba: Atividade ────────────────────────────────────────────────────────────

let cachedSnapshots = [];
let atividadeVisibleLimit = 40;

async function loadAtividade() {
    const container = document.getElementById("atividade-list");
    if (!container) return;
    container.innerHTML = `<p style="font-size:13px;color:#94a3b8;">Carregando histórico...</p>`;
    try {
        cachedSnapshots = await invoke("get_snapshots");
        populateAtividadeGameFilter();
        renderAtividadeList();
    } catch (e) {
        container.innerHTML = `<p style="font-size:13px;color:#ef4444;">Erro: ${escapeHtml(e)}</p>`;
    }
}

function populateAtividadeGameFilter() {
    const filterSelect = document.getElementById("atividade-game-filter");
    if (!filterSelect) return;

    const currentVal = filterSelect.value;
    const uniqueGames = [...new Set(cachedSnapshots.map(s => s.game_name).filter(Boolean))].sort();

    filterSelect.innerHTML = `<option value="">Todos os jogos (${cachedSnapshots.length})</option>` +
        uniqueGames.map(g => `<option value="${escapeHtml(g)}">${escapeHtml(g)}</option>`).join("");

    if (uniqueGames.includes(currentVal)) {
        filterSelect.value = currentVal;
    }
}

function isAuxiliarySaveFile(fileName) {
    const lower = (fileName || "").toLowerCase();
    return lower.endsWith(".png")
        || lower.endsWith(".jpg")
        || lower.endsWith(".jpeg")
        || lower.endsWith(".webp")
        || lower.endsWith(".vdf")
        || lower.endsWith("metadata.9.json")
        || lower.endsWith("enabledmods.json");
}

function formatCompactSaveLabel(rawFile) {
    if (!rawFile) return "";
    // Remove prefixo longo de SteamID64 (17 dígitos) para leitura mais limpa (mantido completo no tooltip)
    return rawFile.replace(/^\d{15,20}[\\/]/, "");
}

function formatDateGroupLabel(isoString) {
    if (!isoString) return "Anteriores";
    const d = new Date(isoString);
    if (Number.isNaN(d.getTime())) return "Anteriores";
    const today = new Date();
    const yesterday = new Date();
    yesterday.setDate(today.getDate() - 1);

    if (d.toDateString() === today.toDateString()) return "Hoje";
    if (d.toDateString() === yesterday.toDateString()) return "Ontem";
    return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "short", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

function formatShortTime(isoString) {
    if (!isoString) return "";
    const d = new Date(isoString);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

function renderAtividadeList() {
    const container = document.getElementById("atividade-list");
    if (!container) return;

    const filterVal = document.getElementById("atividade-game-filter")?.value || "";
    const searchQuery = (document.getElementById("atividade-search-input")?.value || "").trim().toLowerCase();
    const onlySaves = Boolean(document.getElementById("atividade-only-saves")?.checked);

    let filtered = filterVal
        ? cachedSnapshots.filter(s => s.game_name === filterVal)
        : cachedSnapshots;

    const totalBeforeAux = filtered.length;
    if (onlySaves) {
        const primaryOnly = filtered.filter(s => !isAuxiliarySaveFile(s.file_name));
        if (primaryOnly.length > 0) {
            filtered = primaryOnly;
        }
    }

    if (searchQuery) {
        filtered = filtered.filter(s =>
            (s.game_name || "").toLowerCase().includes(searchQuery)
            || (s.file_name || "").toLowerCase().includes(searchQuery)
        );
    }

    const subtitleEl = document.getElementById("atividade-count-subtitle");
    if (subtitleEl) {
        const hiddenAux = onlySaves ? Math.max(0, totalBeforeAux - filtered.length) : 0;
        subtitleEl.textContent = hiddenAux > 0 && !searchQuery
            ? `Exibindo ${filtered.length} saves principais (${hiddenAux} auxiliares ocultos) · Restauração segura com Safety Backup`
            : `${filtered.length} backup(s) pronto(s) para restauração segura (com Safety Backup automático)`;
    }

    if (!filtered || filtered.length === 0) {
        container.innerHTML = `<p style="font-size:13px;color:#94a3b8;padding:12px 0;">Nenhum backup encontrado para os critérios selecionados.</p>`;
        return;
    }

    const visibleItems = filtered.slice(0, atividadeVisibleLimit);

    // Agrupa por dia preservando a ordem cronológica decrescente
    const groups = [];
    const groupMap = new Map();
    for (const s of visibleItems) {
        const label = formatDateGroupLabel(s.created_at);
        if (!groupMap.has(label)) {
            const arr = [];
            groupMap.set(label, arr);
            groups.push({ label, items: arr });
        }
        groupMap.get(label).push(s);
    }

    const groupsHtml = groups.map(group => {
        const rowsHtml = group.items.map(s => {
            const rawName = s.game_name || "Arquivo de Save";
            const fullFile = s.file_name || s.short_hash || "";
            const compactFile = formatCompactSaveLabel(fullFile);
            const ver = Number(s.version ?? 0);
            const sizeText = s.size_formatted || formatBytes(s.size_bytes);
            const hourText = formatShortTime(s.created_at) || timeAgo(s.created_at);

            return `
            <div class="activity-row">
                <div class="activity-row-main">
                    <span class="activity-dot" title="Backup íntegro"></span>
                    <span class="activity-game-name">${escapeHtml(rawName)}</span>
                    <span class="activity-file-path" title="${escapeHtml(fullFile)}">${escapeHtml(compactFile)}</span>
                </div>
                <div class="activity-row-meta">
                    <span class="activity-ver-pill">v${ver}</span>
                    <span class="activity-meta-text">${escapeHtml(sizeText)}</span>
                    <span class="activity-meta-text" title="${escapeHtml(timeAgo(s.created_at))}">${escapeHtml(hourText)}</span>
                    <button
                        data-action="restore-snapshot"
                        data-snapshot-id="${escapeHtml(s.id)}"
                        data-game-name="${escapeHtml(rawName)}"
                        data-version="${ver}"
                        data-target-type=""
                        class="btn-restore activity-restore-btn" title="Restaurar exatamente a versão ${ver} deste arquivo">
                        Restaurar
                    </button>
                </div>
            </div>`;
        }).join("");

        return `
        <div>
            <div class="activity-date-label">${escapeHtml(group.label)}</div>
            <div class="activity-group-card">${rowsHtml}</div>
        </div>`;
    }).join("");

    const remaining = filtered.length - visibleItems.length;
    const loadMoreHtml = remaining > 0
        ? `<div style="display:flex;justify-content:center;padding:4px 0 8px;">
            <button type="button" class="btn-secondary" data-action="atividade-load-more" style="font-size:12px;padding:6px 14px;">
                Mostrar mais (${remaining} restantes)
            </button>
           </div>`
        : "";

    container.innerHTML = groupsHtml + loadMoreHtml;
}

document.getElementById("atividade-game-filter")?.addEventListener("change", () => {
    atividadeVisibleLimit = 40;
    renderAtividadeList();
});
document.getElementById("atividade-only-saves")?.addEventListener("change", () => {
    atividadeVisibleLimit = 40;
    renderAtividadeList();
});
document.getElementById("atividade-search-input")?.addEventListener("input", () => {
    atividadeVisibleLimit = 40;
    renderAtividadeList();
});

window.handleRestoreSnapshot = async function(id, gameName, version, targetType = null) {
    const isDaily = targetType === "daily";
    const isLatest = targetType === "latest";
    const typeLabel = isDaily
        ? "Marco Diário (Daily)"
        : isLatest
            ? "Último Save (Latest)"
            : `Versão ${version}`;
    const confirmed = await showConfirmDialog(
        `Restaurar ${typeLabel}`,
        `Deseja restaurar a ${typeLabel} do save de "${gameName}"?\n\nUm Safety Backup do arquivo atual será criado automaticamente antes da substituição.`
    );
    if (!confirmed) return;

    activityBar.start("Restaurando save...");
    try {
        const result = await invoke("restore_snapshot", { snapshotId: id, targetType: targetType || null });
        activityBar.finish(Boolean(result.success), result.success ? "Restauração concluída." : "Não foi possível restaurar.");
        if (result.success) {
            showToast(`Restauração concluída! Save revertido para ${typeLabel}.`, "success");
            loadAtividade();
        } else {
            showToast(`Falha na restauração: ${result.error || "Erro desconhecido"}`, "error");
        }
    } catch (e) {
        activityBar.finish(false, "Não foi possível restaurar.");
        console.error("Erro ao restaurar:", e);
        showToast("Não foi possível restaurar. Tente de novo.", "error");
    }
};

// ── Aba: Nuvem ────────────────────────────────────────────────────────────────

let cachedCloudConfig = null;

async function loadNuvem() {
    const container = document.getElementById("nuvem-info");
    if (!container) return;
    try {
        cachedCloudConfig = await invoke("get_cloud_config");
        const prov = cachedCloudConfig.provider;
        const localPath = cachedCloudConfig.local_sync_path || "";
        const identified = identifyCloudProvider(prov, localPath);
        const detected = cachedCloudConfig.detected_folders || [];

        const provName = identified === "onedrive" ? "Microsoft OneDrive" :
                         identified === "google_drive" ? "Google Drive" :
                         prov === "local_folder" ? "Pasta Sincronizada Local" : "Desativado (somente backup local)";

        const isConnected = cachedCloudConfig.enabled;
        const iconBg = isConnected
            ? (identified === "onedrive" ? "rgba(0,120,212,0.14)" : identified === "google_drive" ? "rgba(52,168,83,0.14)" : "rgba(99,102,241,0.14)")
            : "rgba(100,116,139,0.14)";
        const iconHtml = identified === "google_drive" ? getGoogleDriveIcon(26)
                       : identified === "onedrive" ? getOneDriveIcon(28)
                       : "📁";

        const gdriveDetected = detected.find(
            f => (f.provider_type === "google_drive") || (f.name || "").toLowerCase().includes("google")
        );
        const gdriveFolder = gdriveDetected ? (gdriveDetected.savevault_folder || gdriveDetected.sync_folder) : "";

        const oneDriveDetected = detected.find(
            f => (f.provider_type === "onedrive") || (f.name || "").toLowerCase().includes("onedrive")
        );
        const oneDriveFolder = oneDriveDetected ? (oneDriveDetected.savevault_folder || oneDriveDetected.sync_folder) : "";

        const isGdriveActive = isConnected && identified === "google_drive";
        const isOneDriveActive = isConnected && identified === "onedrive";
        const isCustomActive = isConnected && !isGdriveActive && !isOneDriveActive;

        const gdriveCard = `
            <div class="content-card" style="padding:14px 16px;display:flex;align-items:center;justify-content:space-between;gap:12px;${isGdriveActive ? "border-color:#10b981;" : ""}">
                <div style="display:flex;align-items:center;gap:12px;min-width:0;">
                    <div style="width:40px;height:40px;border-radius:10px;background:rgba(52,168,83,0.12);display:flex;align-items:center;justify-content:center;flex-shrink:0;">
                        ${getGoogleDriveIcon(24)}
                    </div>
                    <div style="min-width:0;">
                        <div style="display:flex;align-items:center;gap:8px;">
                            <p style="font-size:14px;font-weight:600;" class="game-name">Google Drive</p>
                            ${isGdriveActive ? `<span class="badge-synced">Ativo</span>` : ""}
                        </div>
                        <p class="game-subtext" style="font-size:12px;margin-top:2px;word-break:break-all;">
                            ${gdriveFolder
                                ? `Detectado: <span style="font-family:ui-monospace, monospace;">${escapeHtml(gdriveFolder)}</span>`
                                : "Google Drive para Desktop não detectado. Instale o app ou selecione a pasta manualmente."}
                        </p>
                    </div>
                </div>
                <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
                    ${gdriveFolder
                        ? (isGdriveActive
                            ? `<button type="button" class="btn-secondary" style="font-size:12px;" data-action="open-cloud-folder" data-folder-path="${escapeHtml(localPath || gdriveFolder)}">Abrir Pasta</button>`
                            : `<button type="button" class="btn-primary" style="font-size:12px;padding:6px 14px;" data-action="activate-cloud-provider" data-provider="google_drive" data-folder-path="${escapeHtml(gdriveFolder)}">Usar Google Drive</button>`)
                        : `<button type="button" class="btn-secondary" style="font-size:12px;" data-action="open-cloud-modal">Selecionar Pasta...</button>`}
                </div>
            </div>`;

        const oneDriveCard = `
            <div class="content-card" style="padding:14px 16px;display:flex;align-items:center;justify-content:space-between;gap:12px;${isOneDriveActive ? "border-color:#10b981;" : ""}">
                <div style="display:flex;align-items:center;gap:12px;min-width:0;">
                    <div style="width:40px;height:40px;border-radius:10px;background:rgba(0,120,212,0.12);display:flex;align-items:center;justify-content:center;flex-shrink:0;">
                        ${getOneDriveIcon(26)}
                    </div>
                    <div style="min-width:0;">
                        <div style="display:flex;align-items:center;gap:8px;">
                            <p style="font-size:14px;font-weight:600;" class="game-name">Microsoft OneDrive</p>
                            ${isOneDriveActive ? `<span class="badge-synced">Ativo</span>` : ""}
                        </div>
                        <p class="game-subtext" style="font-size:12px;margin-top:2px;word-break:break-all;">
                            ${oneDriveFolder
                                ? `Detectado: <span style="font-family:ui-monospace, monospace;">${escapeHtml(oneDriveFolder)}</span>`
                                : "OneDrive não detectado automaticamente neste computador."}
                        </p>
                    </div>
                </div>
                <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
                    ${oneDriveFolder
                        ? (isOneDriveActive
                            ? `<button type="button" class="btn-secondary" style="font-size:12px;" data-action="open-cloud-folder" data-folder-path="${escapeHtml(localPath || oneDriveFolder)}">Abrir Pasta</button>`
                            : `<button type="button" class="btn-primary" style="font-size:12px;padding:6px 14px;" data-action="activate-cloud-provider" data-provider="onedrive" data-folder-path="${escapeHtml(oneDriveFolder)}">Usar OneDrive</button>`)
                        : `<button type="button" class="btn-secondary" style="font-size:12px;" data-action="open-cloud-modal">Selecionar Pasta...</button>`}
                </div>
            </div>`;

        const customCard = `
            <div class="content-card" style="padding:14px 16px;display:flex;align-items:center;justify-content:space-between;gap:12px;${isCustomActive ? "border-color:#10b981;" : ""}">
                <div style="display:flex;align-items:center;gap:12px;min-width:0;">
                    <div style="width:40px;height:40px;border-radius:10px;background:rgba(100,116,139,0.12);display:flex;align-items:center;justify-content:center;flex-shrink:0;font-size:18px;">
                        📁
                    </div>
                    <div style="min-width:0;">
                        <div style="display:flex;align-items:center;gap:8px;">
                            <p style="font-size:14px;font-weight:600;" class="game-name">Pasta Personalizada (Dropbox, NAS, HD Externo)</p>
                            ${isCustomActive ? `<span class="badge-synced">Ativo</span>` : ""}
                        </div>
                        <p class="game-subtext" style="font-size:12px;margin-top:2px;word-break:break-all;">
                            ${isCustomActive && localPath
                                ? `Ativo em: <span style="font-family:ui-monospace, monospace;">${escapeHtml(localPath)}</span>`
                                : "Escolha qualquer pasta local sincronizada ou unidade externa para espelhar seus backups."}
                        </p>
                    </div>
                </div>
                <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
                    <button type="button" class="btn-secondary" style="font-size:12px;" data-action="open-cloud-modal">Escolher Pasta...</button>
                </div>
            </div>`;

        container.innerHTML = `
            <div class="content-card" style="display:flex;flex-direction:column;gap:14px;margin-bottom:16px;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
                    <div style="display:flex;align-items:center;gap:12px;">
                        <div style="width:42px;height:42px;border-radius:10px;background:${iconBg};display:flex;align-items:center;justify-content:center;">${iconHtml}</div>
                        <div>
                            <p style="font-size:14px;font-weight:600;" class="game-name">${escapeHtml(provName)}</p>
                            <p style="font-size:12px;color:${isConnected ? "#10b981" : "#f59e0b"};font-weight:500;">
                                ${isConnected ? "● Sincronização em Nuvem Ativa" : "○ Somente Backup Local (Nuvem Desativada)"}
                            </p>
                        </div>
                    </div>
                    <div style="display:flex;align-items:center;gap:8px;">
                        ${isConnected && localPath ? `<button type="button" data-action="open-cloud-folder" data-folder-path="${escapeHtml(localPath)}" class="btn-secondary" style="font-size:12px;">Abrir no Explorer</button>` : ""}
                        ${isConnected ? `<button type="button" data-action="disable-cloud" class="btn-secondary" style="font-size:12px;color:#ef4444;border-color:rgba(239,68,68,0.3);">Desativar</button>` : ""}
                    </div>
                </div>
                <div class="cloud-details-footer" style="font-size:12.5px;padding-top:12px;line-height:1.7;">
                    <p>📂 Diretório Ativo: <strong style="font-family:ui-monospace, monospace;font-size:12px;">${escapeHtml(isConnected && localPath ? localPath : "Nenhuma pasta de nuvem ativa")}</strong></p>
                </div>
            </div>
            <h3 style="font-size:13px;font-weight:600;color:#94a3b8;text-transform:uppercase;letter-spacing:0.04em;margin:4px 0 10px 2px;">Escolher Provedor de Nuvem</h3>
            <div style="display:flex;flex-direction:column;gap:10px;margin-bottom:20px;">
                ${gdriveCard}
                ${oneDriveCard}
                ${customCard}
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;margin:4px 0 10px 2px;">
                <h3 style="font-size:13px;font-weight:600;color:#94a3b8;text-transform:uppercase;letter-spacing:0.04em;">Backups na Nuvem (Restaurar em Novo PC)</h3>
                <button type="button" class="btn-secondary" style="font-size:11.5px;padding:4px 10px;" data-action="refresh-cloud-games">Atualizar Catálogo</button>
            </div>
            <div id="cloud-catalog-list" style="display:flex;flex-direction:column;gap:8px;">
                <p style="font-size:12.5px;color:#94a3b8;">Carregando catálogo da nuvem...</p>
            </div>`;
        loadCloudCatalog();
    } catch (e) {
        container.innerHTML = `<p style="font-size:13px;color:#ef4444;">Erro ao carregar status da nuvem: ${escapeHtml(e)}</p>`;
    }
}

async function loadCloudCatalog() {
    const listEl = document.getElementById("cloud-catalog-list");
    if (!listEl) return;
    try {
        const games = await invoke("list_cloud_games");
        if (!games || games.length === 0) {
            listEl.innerHTML = `<div class="content-card" style="padding:14px 16px;"><p style="font-size:12.5px;color:#94a3b8;">Nenhum backup encontrado ainda no catálogo remoto da nuvem. Assim que o primeiro backup for enviado para a nuvem, seus jogos aparecerão aqui prontos para restauração em qualquer PC.</p></div>`;
            return;
        }
        listEl.innerHTML = games.map(g => `
            <div class="content-card" style="padding:14px 16px;display:flex;align-items:center;justify-content:space-between;gap:12px;">
                <div style="min-width:0;">
                    <p style="font-size:14px;font-weight:600;" class="game-name">${escapeHtml(g.game_name)}</p>
                    <p class="game-subtext" style="font-size:12px;margin-top:2px;">${Number(g.files_count ?? 0)} arquivo(s) na nuvem · Último envio ${escapeHtml(timeAgo(g.latest_backup_at))}</p>
                    <p class="game-subtext" style="font-size:11px;font-family:ui-monospace, monospace;margin-top:2px;word-break:break-all;">Destino: ${escapeHtml(g.target_path)}</p>
                </div>
                <button type="button" class="btn-primary" style="font-size:12px;padding:7px 14px;flex-shrink:0;" data-action="restore-from-cloud" data-game-name="${escapeHtml(g.game_name)}">
                    Restaurar da Nuvem
                </button>
            </div>
        `).join("");
    } catch (e) {
        listEl.innerHTML = `<p style="font-size:12.5px;color:#ef4444;">Erro ao ler catálogo da nuvem: ${escapeHtml(e)}</p>`;
    }
}

window.handleRestoreGameFromCloud = async function(gameName, btnEl) {
    const confirmed = await showConfirmDialog(
        `Restaurar "${gameName}" da Nuvem`,
        `Deseja baixar e restaurar todos os arquivos de save de "${gameName}" diretamente da nuvem para este computador?\n\nFique tranquilo: se já existir algum save local na pasta de destino, um Safety Backup será criado automaticamente antes da substituição.`
    );
    if (!confirmed) return;

    const origText = btnEl ? btnEl.textContent : "";
    if (btnEl) {
        btnEl.disabled = true;
        btnEl.textContent = "Restaurando...";
    }
    activityBar.start("Restaurando da nuvem...");
    try {
        const res = await invoke("restore_game_from_cloud", { gameName });
        activityBar.finish(res.files_failed === 0, res.files_failed === 0 ? "Restauração concluída." : "Restauração parcial.");
        if (res.files_failed === 0) {
            showToast(`"${res.game_name}" restaurado da nuvem! ${res.files_restored} arquivo(s) gravado(s) com segurança.`, "success");
        } else {
            showToast(`Restauração parcial de "${res.game_name}": ${res.files_restored} restaurado(s), ${res.files_failed} falha(s).`, "error");
        }
        await loadInicio();
        await loadJogos();
    } catch (e) {
        activityBar.finish(false, "Não foi possível restaurar da nuvem.");
        console.error("Erro ao restaurar da nuvem:", e);
        showToast("Não foi possível restaurar da nuvem. Tente de novo.", "error");
    } finally {
        if (btnEl) {
            btnEl.disabled = false;
            btnEl.textContent = origText || "Restaurar da Nuvem";
        }
    }
};

window.activateCloudProvider = async function(provider, folderPath) {
    try {
        await invoke("update_cloud_config", {
            provider,
            localSyncPath: folderPath,
            enabled: true,
        });
        const label = provider === "google_drive" ? "Google Drive" : provider === "onedrive" ? "Microsoft OneDrive" : "Pasta Personalizada";
        showToast(`${label} ativado com sucesso!`, "success");
        await loadNuvem();
        await updateCloudBadge();
        await loadInicio();
    } catch (e) {
        showToast(`Erro ao ativar provedor: ${e}`, "error");
    }
};

window.disableCloudSync = async function() {
    const confirmed = await showConfirmDialog(
        "Desativar Sincronização em Nuvem",
        "Seus backups locais continuarão funcionando normalmente, mas novos saves não serão enviados para a nuvem até você reativar um provedor."
    );
    if (!confirmed) return;
    try {
        await invoke("update_cloud_config", {
            provider: "none",
            localSyncPath: null,
            enabled: false,
        });
        showToast("Sincronização em nuvem desativada.", "info");
        await loadNuvem();
        await updateCloudBadge();
    } catch (e) {
        showToast(`Erro ao desativar nuvem: ${e}`, "error");
    }
};

window.quickEnableOneDrive = async function(folderPath) {
    return window.activateCloudProvider("onedrive", folderPath);
};

window.openCloudModal = function() {
    const modal = document.getElementById("modal-cloud-config");
    const listEl = document.getElementById("cloud-detected-list");
    const customInput = document.getElementById("cloud-custom-path");

    if (customInput && cachedCloudConfig) {
        customInput.value = cachedCloudConfig.local_sync_path || "";
    }

    if (listEl && cachedCloudConfig) {
        const folders = cachedCloudConfig.detected_folders || [];
        if (folders.length === 0) {
            listEl.innerHTML = `<p style="font-size:12px;color:#94a3b8;">Nenhum cliente de nuvem padrão (OneDrive/Drive) detectado automaticamente nas pastas comuns.</p>`;
        } else {
            listEl.innerHTML = folders.map(f => {
                const targetFolder = f.savevault_folder || f.sync_folder || f.path || "";
                const provType = f.provider_type || f.provider || "";
                const identified = identifyCloudProvider(provType, targetFolder, f.name);
                const icon = identified === "onedrive" ? getOneDriveIcon(22) 
                           : identified === "google_drive" ? getGoogleDriveIcon(20) 
                           : "📁";
                return `
                <div class="content-card" style="padding:10px 14px;display:flex;align-items:center;justify-content:space-between;cursor:pointer;" data-action="select-cloud-folder" data-provider="${escapeHtml(provType || identified)}" data-folder-path="${escapeHtml(targetFolder)}">
                    <div style="display:flex;align-items:center;gap:12px;">
                        <span style="display:flex;align-items:center;justify-content:center;width:24px;height:24px;">${icon}</span>
                        <div>
                            <p style="font-weight:600;font-size:13px;" class="game-name">${escapeHtml(f.name || "Nuvem")}</p>
                            <p class="game-subtext" style="font-size:11.5px;font-family:ui-monospace, monospace;">${escapeHtml(targetFolder)}</p>
                        </div>
                    </div>
                    <button type="button" class="btn-secondary" style="font-size:11px;padding:4px 10px;">Usar Esta</button>
                </div>
            `;
            }).join("");
        }
    }

    modal?.classList.remove("hidden");
};

window.selectCloudFolder = function(provider, path) {
    const customInput = document.getElementById("cloud-custom-path");
    if (customInput) customInput.value = path;
};

document.getElementById("btn-open-cloud-config")?.addEventListener("click", () => {
    window.openCloudModal();
});
document.getElementById("btn-close-cloud")?.addEventListener("click", () => {
    document.getElementById("modal-cloud-config")?.classList.add("hidden");
});
document.getElementById("btn-cancel-cloud")?.addEventListener("click", () => {
    document.getElementById("modal-cloud-config")?.classList.add("hidden");
});

document.getElementById("btn-save-cloud")?.addEventListener("click", async () => {
    const customPath = document.getElementById("cloud-custom-path")?.value?.trim() || "";
    const btn = document.getElementById("btn-save-cloud");
    if (btn) {
        btn.textContent = "Salvando...";
        btn.disabled = true;
    }

    try {
        let provider = "none";
        if (customPath) {
            if (customPath.toLowerCase().includes("onedrive")) {
                provider = "onedrive";
            } else if (customPath.toLowerCase().includes("google")) {
                provider = "google_drive";
            } else {
                provider = "local_folder";
            }
        }
        const enabled = Boolean(customPath);
        await invoke("update_cloud_config", {
            provider,
            localSyncPath: customPath || null,
            enabled,
        });
        showToast("Configuração da nuvem salva com sucesso!", "success");
        document.getElementById("modal-cloud-config")?.classList.add("hidden");
        await loadNuvem();
        await updateCloudBadge();
    } catch (e) {
        showToast(`Erro ao salvar nuvem: ${e}`, "error");
    } finally {
        if (btn) {
            btn.textContent = "Salvar Provedor";
            btn.disabled = false;
        }
    }
});

// ── Aba: Configurações ────────────────────────────────────────────────────────

async function loadConfig() {
    try {
        const cfg = await invoke("get_config");

        const elBackupDir = document.getElementById("cfg-backup-dir");
        const elCloudSync = document.getElementById("cfg-cloud-sync-path");
        const elDbPath = document.getElementById("cfg-database-path");
        const elMaxVersions = document.getElementById("cfg-max-versions");
        const elReconcile = document.getElementById("cfg-reconcile-interval");
        const elDebounce = document.getElementById("cfg-debounce-ms");
        const elLogLevel = document.getElementById("cfg-log-level");
        const elAutostart = document.getElementById("cfg-autostart");

        if (elBackupDir) elBackupDir.value = cfg.backup_dir || "";
        if (elCloudSync) elCloudSync.value = cfg.cloud_sync_path || "";
        if (elDbPath) elDbPath.value = cfg.database_path || "";
        if (elMaxVersions) elMaxVersions.value = String(cfg.max_versions || 10);
        if (elReconcile) elReconcile.value = String(cfg.reconciliation_interval_secs || 30);
        if (elDebounce) elDebounce.value = String(cfg.debounce_ms || 2000);
        if (elLogLevel) elLogLevel.value = cfg.log_level || "info";
        if (elAutostart) elAutostart.checked = Boolean(cfg.autostart);
    } catch (e) {
        console.error("Erro ao carregar configurações:", e);
    }
    loadIgnoredLocations();
}

async function loadIgnoredLocations() {
    const container = document.getElementById("ignored-locations-list");
    if (!container) return;
    try {
        const items = await invoke("get_ignored_locations");
        if (!items || items.length === 0) {
            container.innerHTML = `<p style="font-size:12px;color:#94a3b8;">Nenhum jogo ignorado no momento.</p>`;
            return;
        }
        container.innerHTML = items.map(item => `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;border-radius:8px;background:rgba(148,163,184,0.08);">
                <div style="min-width:0;">
                    <p style="font-size:13px;font-weight:600;" class="game-name">${escapeHtml(item.game_name)}</p>
                    <p style="font-size:11px;font-family:ui-monospace, monospace;color:#94a3b8;word-break:break-all;">${escapeHtml(item.path)}</p>
                </div>
                <button type="button" class="btn-secondary" style="font-size:11.5px;padding:4px 10px;flex-shrink:0;" data-action="unignore-location" data-ignored-id="${escapeHtml(item.id)}">
                    Desbloquear
                </button>
            </div>
        `).join("");
    } catch (e) {
        container.innerHTML = `<p style="font-size:12px;color:#ef4444;">Erro ao carregar blacklist: ${escapeHtml(e)}</p>`;
    }
}

// Botão Salvar Configurações
document.getElementById("btn-save-config")?.addEventListener("click", async () => {
    const btn = document.getElementById("btn-save-config");
    if (btn) {
        btn.textContent = "Salvando...";
        btn.disabled = true;
    }

    try {
        const backupDir = document.getElementById("cfg-backup-dir")?.value?.trim() || "";
        const cloudSyncPath = document.getElementById("cfg-cloud-sync-path")?.value?.trim() || null;
        const maxVersions = parseInt(document.getElementById("cfg-max-versions")?.value, 10) || 10;
        const reconciliationInterval = parseInt(document.getElementById("cfg-reconcile-interval")?.value, 10) || 30;
        const debounceMs = parseInt(document.getElementById("cfg-debounce-ms")?.value, 10) || 2000;
        const logLevel = document.getElementById("cfg-log-level")?.value || "info";
        const databasePath = document.getElementById("cfg-database-path")?.value || "";
        const autostart = Boolean(document.getElementById("cfg-autostart")?.checked);

        const payload = {
            max_versions: maxVersions,
            debounce_ms: debounceMs,
            reconciliation_interval_secs: reconciliationInterval,
            log_level: logLevel,
            backup_dir: backupDir,
            database_path: databasePath,
            autostart,
            cloud_sync_path: cloudSyncPath,
        };

        const result = await invoke("save_config", { newCfg: payload });
        showToast(result || "Configurações salvas com sucesso!", "success");
        await loadConfig();
        await loadNuvem();
        await updateCloudBadge();
    } catch (e) {
        showToast(`Erro ao salvar configurações: ${e}`, "error");
    } finally {
        if (btn) {
            btn.textContent = "Salvar Alterações";
            btn.disabled = false;
        }
    }
});

// Botão Abrir Pasta de Backups no Explorer
document.getElementById("btn-open-backup-dir")?.addEventListener("click", () => {
    const path = document.getElementById("cfg-backup-dir")?.value;
    if (path) {
        invoke("open_path_in_explorer", { path }).catch(err => showToast(`Erro: ${err}`, "error"));
    }
});

// Botão Abrir Pasta de Nuvem no Explorer
document.getElementById("btn-open-cloud-sync-dir")?.addEventListener("click", () => {
    const path = document.getElementById("cfg-cloud-sync-path")?.value;
    if (path) {
        invoke("open_path_in_explorer", { path }).catch(err => showToast(`Erro: ${err}`, "error"));
    }
});

// Botão Abrir Pasta do Banco no Explorer
document.getElementById("btn-open-db-dir")?.addEventListener("click", () => {
    const path = document.getElementById("cfg-database-path")?.value;
    if (path) {
        invoke("open_path_in_explorer", { path }).catch(err => showToast(`Erro: ${err}`, "error"));
    }
});

// Botão Manutenção: Otimizar Banco SQLite
document.getElementById("btn-optimize-db")?.addEventListener("click", async () => {
    const btn = document.getElementById("btn-optimize-db");
    if (btn) {
        btn.textContent = "Otimizando...";
        btn.disabled = true;
    }
    try {
        const res = await invoke("optimize_database");
        showToast(`Banco otimizado! ${res.purged_sync_items} itens antigos limpos. Tamanho atual: ${res.db_size_formatted}`, "success");
    } catch (e) {
        showToast(`Falha na otimização: ${e}`, "error");
    } finally {
        if (btn) {
            btn.textContent = "🧹 Otimizar Banco de Dados";
            btn.disabled = false;
        }
    }
});

// Botão Manutenção: Exportar Backups em ZIP
document.getElementById("btn-export-zip")?.addEventListener("click", async () => {
    const btn = document.getElementById("btn-export-zip");
    if (btn) {
        btn.textContent = "Gerando ZIP...";
        btn.disabled = true;
    }
    try {
        const res = await invoke("export_backup_zip");
        showToast(`Backup ZIP gerado com sucesso (${res.file_size_formatted}) em Downloads!`, "success");
    } catch (e) {
        showToast(`Falha na exportação: ${e}`, "error");
    } finally {
        if (btn) {
            btn.textContent = "📦 Exportar Backups (ZIP)";
            btn.disabled = false;
        }
    }
});

// ── Botão Sincronizar Agora ──────────────────────────────────────────────────

document.getElementById("btn-reconcile")?.addEventListener("click", async () => {
    const btn = document.getElementById("btn-reconcile");
    const originalHtml = btn ? btn.innerHTML : "";
    if (btn) {
        btn.innerHTML = `<span class="btn-spinner"></span> Sincronizando...`;
        btn.disabled = true;
    }
    try {
        await withActivityBar(
            "Sincronizando...",
            () => invoke("trigger_reconcile"),
            "Sincronização concluída.",
            "Não foi possível sincronizar."
        );
        showToast("Sincronização concluída.", "success");
        loadInicio();
    } catch (e) {
        console.error("Erro ao sincronizar:", e);
        showToast("Não foi possível sincronizar. Tente de novo.", "error");
    } finally {
        if (btn) {
            btn.innerHTML = originalHtml;
            btn.disabled = false;
        }
    }
});

// ── Verificação e Instalação de Atualizações (GitHub Releases) ───────────────

let latestUpdateInfo = null;
const DEFAULT_RELEASES_URL = "https://github.com/pedrojunior01/checkpoint/releases/latest";

async function initAppVersion() {
    const versionEl = document.getElementById("app-current-version");
    try {
        const ver = await invoke("get_app_version");
        if (versionEl) versionEl.textContent = `v${ver}`;
    } catch {
        if (versionEl) versionEl.textContent = "—";
    }
}

async function runUpdateCheck(silent = false) {
    const checkBtn = document.getElementById("btn-check-updates");
    const updateLine = document.getElementById("update-line");
    const versionEl = document.getElementById("app-current-version");
    const panel = document.getElementById("update-available-panel");
    const installBtn = document.getElementById("btn-install-update");
    const updateCard = document.getElementById("sidebar-update-card");

    if (!silent && checkBtn) {
        checkBtn.disabled = true;
        checkBtn.classList.add("spinning");
    }

    try {
        const info = await invoke("check_for_updates", { forceRefresh: !silent });
        latestUpdateInfo = info;

        if (info.update_available) {
            // Card simplificado: uma linha + botão, versão sempre dinâmica.
            if (updateLine) updateLine.textContent = "Nova versão disponível";
            versionEl?.classList.add("hidden");
            if (installBtn) {
                const canAutoInstall = Boolean(info.installer_url && info.installer_name && info.installer_sha256_url);
                installBtn.textContent = canAutoInstall
                    ? `Atualizar para v${info.latest_version}`
                    : "Atualizar no GitHub";
            }
            panel?.classList.remove("hidden");
            updateCard?.classList.add("available");
            if (!silent) {
                showToast(`Nova versão v${info.latest_version} disponível!`, "info");
            }
        } else {
            if (updateLine) updateLine.textContent = "Checkpoint";
            if (versionEl) {
                versionEl.textContent = `v${info.current_version}`;
                versionEl.classList.remove("hidden");
            }
            panel?.classList.add("hidden");
            updateCard?.classList.remove("available");
            if (!silent) {
                showToast("Você já está na versão mais recente.", "success");
            }
        }
    } catch (e) {
        console.error("Erro ao verificar atualizações:", e);
        if (!silent) {
            showToast("Não foi possível verificar atualizações. Tente de novo.", "error");
        }
    } finally {
        if (!silent && checkBtn) {
            checkBtn.disabled = false;
            checkBtn.classList.remove("spinning");
        }
    }
}

document.getElementById("btn-check-updates")?.addEventListener("click", () => {
    runUpdateCheck(false);
});


document.getElementById("btn-install-update")?.addEventListener("click", async () => {
    if (!latestUpdateInfo) return;
    if (!latestUpdateInfo.installer_url || !latestUpdateInfo.installer_name || !latestUpdateInfo.installer_sha256_url) {
        invoke("open_release_url", {
            url: latestUpdateInfo.release_url || DEFAULT_RELEASES_URL
        }).catch((e) => showToast(`Erro ao abrir página de release: ${e}`, "error"));
        return;
    }

    const confirmed = await showConfirmDialog(
        `Atualizar para v${latestUpdateInfo.latest_version}`,
        `O instalador oficial (${latestUpdateInfo.installer_name}) será baixado diretamente do GitHub.\n\nAssim que o instalador abrir, o checkpoint será encerrado automaticamente para aplicar a atualização com segurança.`,
        { confirmLabel: "Baixar e Instalar" }
    );
    if (!confirmed) return;

    const btn = document.getElementById("btn-install-update");
    if (btn) {
        btn.disabled = true;
        btn.textContent = "Baixando...";
    }
    try {
        await invoke("install_update", {
            installerUrl: latestUpdateInfo.installer_url,
            installerName: latestUpdateInfo.installer_name,
            installerSha256Url: latestUpdateInfo.installer_sha256_url || null
        });
        showToast("Atualização baixada. Fechando o checkpoint para atualizar...", "success");
    } catch (e) {
        console.error("Erro ao baixar atualização:", e);
        showToast("Não foi possível baixar a atualização. Tente de novo.", "error");
        if (btn) {
            btn.disabled = false;
            btn.textContent = `Atualizar para v${latestUpdateInfo.latest_version}`;
        }
    }
});

// ── Inicialização ────────────────────────────────────────────────────────────

document.addEventListener("DOMContentLoaded", () => {
    initTheme();
    syncWindowCorners();
    initAppVersion();
    showTab("nav-inicio");
    loadInicio();
    setTimeout(() => runUpdateCheck(true), 3000);
    setInterval(() => {
        const activeTab = document.querySelector(".nav-item.active")?.id;
        if (activeTab === "nav-inicio") {
            loadInicio();
        } else if (activeTab === "nav-atividade") {
            loadAtividade();
        }
    }, 10000);
});
