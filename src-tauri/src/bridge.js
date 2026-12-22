// Injetado antes da interface carregar: o mesmo `window.wincare` que o
// preload.cjs (Electron) expõe.
//
// Só algumas funções já existem em Rust (IMPL). As outras não podem faltar no
// objeto: quando falta, várias telas caem nos dados de demonstração do
// navegador e mostram números falsos. Então toda função ainda não migrada
// existe e responde "ainda não disponível nesta versão", e a tela mostra o erro.
(() => {
  const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);
  // Idioma salvo pelo processo principal (src/i18n.rs), como no Electron.
  let locale = window.__WINCARE_LOCALE__ || null;

  // Eventos do processo principal: o Rust chama window.__wincareEmit(canal, dados).
  const listeners = new Map();
  const on = (channel) => (handler) => {
    if (typeof handler !== "function") return () => {};
    if (!listeners.has(channel)) listeners.set(channel, new Set());
    listeners.get(channel).add(handler);
    return () => listeners.get(channel)?.delete(handler);
  };
  window.__wincareEmit = (channel, payload) => {
    for (const handler of listeners.get(channel) || []) {
      try {
        handler(payload);
      } catch (error) {
        console.error(error);
      }
    }
  };
  const MESSAGES = {
    "pt-BR": "Ainda não disponível na versão Tauri do WinCare.",
    en: "Not available in the Tauri version of WinCare yet.",
    es: "Aún no disponible en la versión Tauri de WinCare.",
  };
  const unavailable = (name) => {
    let current = locale;
    try {
      current = window.localStorage.getItem("wincare-locale") || locale;
    } catch {
      /* usa o inicial */
    }
    const error = new Error(MESSAGES[current] || MESSAGES["pt-BR"]);
    error.code = "unavailable";
    error.feature = name;
    return error;
  };

  const IMPL = {
    locale,
    setLocale: (value) => {
      locale = value;
      return invoke("set_locale", { locale: value });
    },
    getAppVersion: () => invoke("app_version"),
    // A janela principal não tem a barra do Windows: os botões ficam no topo do app.
    windowControls:
      window.__TAURI_INTERNALS__.metadata?.currentWindow?.label === "main"
        ? {
            minimize: () => invoke("plugin:window|minimize"),
            toggleMaximize: () => invoke("plugin:window|toggle_maximize"),
            close: () => invoke("plugin:window|close"),
            isMaximized: () => invoke("plugin:window|is_maximized"),
          }
        : undefined,
    systemInfo: () => invoke("system_info"),
    disks: () => invoke("disks"),
    topProcesses: () => invoke("top_processes"),
    processes: () => invoke("processes"),
    cpuBreakdown: () => invoke("cpu_breakdown"),
    // Só ajusta a aparência da janela no Electron: aqui não faz nada.
    setNativeTheme: async () => ({ ok: true }),
    // A tela guarda o zoom nas Configurações e manda aplicar (0,8 a 2).
    setZoomFactor: (factor) => {
      const value = Number(factor);
      if (Number.isFinite(value)) invoke("set_zoom", { factor: value }).catch(() => {});
    },
    isElevated: () => invoke("is_elevated"),
    // Etapa 2: bandeja, alertas e notificações (src/background.rs).
    backgroundState: () => invoke("background_state"),
    setBackgroundSettings: (patch) => invoke("set_background_settings", { patch: patch || {} }),
    checkAlertsNow: () => invoke("check_alerts_now"),
    snoozeAlerts: (hours) => invoke("snooze_alerts", { hours: Number(hours) || 0 }),
    testNotification: () => invoke("test_notification"),
    takeTrayCommand: () => invoke("take_tray_command"),
    onBackgroundChanged: on("backgroundChanged"),
    onTrayCommand: (handler) =>
      on("trayCommand")((command) => {
        if (command && typeof command.type === "string") handler(command);
      }),
    // Etapa 3: atualizador (src/updater.rs).
    checkForUpdate: () => invoke("check_for_update"),
    applyUpdate: () => invoke("apply_update"),
    openReleasePage: () => invoke("open_release_page"),
    onUpdateProgress: on("updateProgress"),
    onUpdateAvailable: on("updateAvailable"),
    // Etapa 4: Inicialização, Programas e limpeza de navegadores/apps.
    listStartup: () => invoke("list_startup"),
    setStartupEnabled: (id, enabled) =>
      invoke("set_startup_enabled", { id: String(id || ""), enabled: !!enabled }),
    cleanerScan: () => invoke("cleaner_scan"),
    cleanerClean: (ids) => invoke("cleaner_clean", { ids: (ids || []).map(String) }),
    listPrograms: () => invoke("list_programs"),
    uninstallProgram: (id) => invoke("uninstall_program", { id: String(id || "") }),
    scanLeftovers: (id) => invoke("scan_leftovers", { id: String(id || "") }),
    removeLeftovers: (ids) => invoke("remove_leftovers", { ids: (ids || []).map(String) }),
    // Etapa 5: ferramentas do catálogo (src/tools.rs). A linha de comando só
    // identifica a ferramenta; a que não for do catálogo não roda.
    run: async (command, onData, options = {}) => {
      // Etapa 7: as ferramentas de reparo mandam cada linha enquanto rodam
      // (evento "runData" com o runId deste pedido).
      const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const stop = on("runData")((data) => {
        if (data && data.runId === runId && typeof onData === "function") onData(data.chunk);
      });
      try {
        const out = await invoke("run_tool", {
          command: String(command || ""),
          elevated: !!(options && options.elevated),
          runId,
        });
        if (!out || out.unavailable) throw unavailable("run");
        if (out.output && typeof onData === "function") onData(out.output);
        return { code: out.code, result: out.result, output: out.output || "" };
      } finally {
        stop();
      }
    },
    // Etapa 11: "PC lento", encerrar processos e perfis de energia. Só ids.
    slowCheck: () => invoke("slow_check"),
    slowCheckEndApp: (key) => invoke("slow_check_end_app", { key: String(key || "") }),
    endProcess: (pid) => invoke("end_process", { pid: Math.trunc(Number(pid)) || 0 }),
    powerPlan: (payload) =>
      invoke("power_plan", {
        action: payload && payload.action === "set" ? "set" : "list",
        profile: String((payload && payload.profile) || ""),
      }),
    // Etapa 10: telas Sistema e Redes (src/system.rs, src/network.rs).
    securityStatus: () => invoke("security_status"),
    problemDevices: () => invoke("problem_devices"),
    browserExtensions: () => invoke("browser_extensions"),
    batteryReport: () => invoke("battery_report"),
    openBatteryReport: () => invoke("open_battery_report"),
    networkStatus: () => invoke("network_status"),
    speedTest: () => invoke("speed_test"),
    // Etapa 9: atualizar programas pelo winget (src/winget.rs). Só ids.
    programUpdates: () => invoke("program_updates"),
    programUpdateEnqueue: (ids) =>
      invoke("program_update_enqueue", { ids: (Array.isArray(ids) ? ids : []).map(String) }),
    programUpdateCancel: () => invoke("program_update_cancel"),
    programUpdateState: () => invoke("program_update_state"),
    programUpdateDismiss: () => invoke("program_update_dismiss"),
    programUpdateIgnore: (id, mode) =>
      invoke("program_update_ignore", {
        id: String(id || ""),
        mode: mode === "all" ? "all" : "version",
      }),
    programUpdateRestore: (id) => invoke("program_update_restore", { id: String(id || "") }),
    onProgramUpdateQueue: on("programUpdateQueue"),
    // Etapa 8: Histórico e Agendamento (src/history.rs, src/scheduler.rs).
    recordHealth: (score) => invoke("record_health", { score: Number(score) }),
    maintenanceHistory: () => invoke("maintenance_history"),
    clearMaintenanceHistory: () => invoke("clear_maintenance_history"),
    onHistoryChanged: on("historyChanged"),
    listSchedules: () => invoke("list_schedules"),
    setSchedule: (job, config) =>
      invoke("set_schedule", { job: String(job || ""), config: config || {} }),
    removeSchedule: (job) => invoke("remove_schedule", { job: String(job || "") }),
    runScheduleNow: (job) => invoke("run_schedule_now", { job: String(job || "") }),
    createRestorePoint: (description) =>
      invoke("create_restore_point", { description: String(description || "") }),
    restartAsAdmin: () => invoke("restart_as_admin"),
    optimizeMemory: () => invoke("optimize_memory"),
    storageForgotten: (age) => invoke("storage_forgotten", { age: String(age || "180d") }),
    storageTrash: (ids, source) =>
      invoke("storage_trash", {
        ids: (ids || []).map(String),
        // Só para o título no Histórico.
        source: ["duplicates", "photos", "forgotten"].includes(source) ? source : "files",
      }),
    storageReveal: (id) => invoke("storage_reveal", { id: String(id || "") }),
    // Etapa 6: tela Disco (src/storage.rs, src/snapshots.rs, src/disk.rs).
    storageScanStart: (options) =>
      invoke("storage_scan_start", {
        target: options && options.target === "folder" ? "folder" : "drive",
        drive: String((options && options.drive) || ""),
      }),
    storageScanStatus: () => invoke("storage_scan_status"),
    storageScanCancel: () => invoke("storage_scan_cancel"),
    storageChildren: (id) => invoke("storage_children", { id: id ? String(id) : null }),
    storageFind: (filters) => {
      const f = filters || {};
      return invoke("storage_find", {
        category: String(f.category || "all"),
        size: String(f.size || "any"),
        age: String(f.age || "any"),
        sort: String(f.sort || "size"),
      });
    },
    storageOwners: (ids) => invoke("storage_owners", { ids: (ids || []).map(String) }),
    storageDuplicatesStart: (minSize) =>
      invoke("storage_duplicates_start", { minSize: String(minSize || "1mb") }),
    storageDuplicates: () => invoke("storage_duplicates"),
    storagePhotosStart: () => invoke("storage_photos_start"),
    storagePhotos: () => invoke("storage_photos"),
    storageSnapshots: () => invoke("storage_snapshots"),
    storageSnapshotSave: () => invoke("storage_snapshot_save"),
    storageSnapshotDelete: (id) => invoke("storage_snapshot_delete", { id: String(id || "") }),
    storageSnapshotCompare: (a, b) =>
      invoke("storage_snapshot_compare", { a: String(a || ""), b: String(b || "") }),
    diskBreakdown: (drive, refresh) =>
      invoke("disk_breakdown", { drive: String(drive || "C"), refresh: !!refresh }),
    diskHealth: (details) => invoke("disk_health", { details: !!details }),
    diskUsage: () => invoke("disk_usage"),
    clearDiskFolder: (id) => invoke("clear_disk_folder", { id: String(id || "") }),
    // Etapa 12: detalhes (exportar, atalhos, tempo de inicialização,
    // Bluetooth, mini painel da bandeja, teclado).
    exportTable: (payload) =>
      invoke("export_table", { payload: payload && typeof payload === "object" ? payload : {} }),
    saveReportPdf: (html, defaultName, title) =>
      invoke("save_report_pdf", {
        html: String(html ?? ""),
        defaultName: String(defaultName || ""),
        title: typeof title === "string" ? title : "",
      }),
    saveTextFile: (content, defaultName, title) =>
      invoke("save_text_file", {
        content: String(content ?? ""),
        defaultName: String(defaultName || ""),
        title: typeof title === "string" ? title : "",
      }),
    // O histórico local fica no localStorage da página (o mesmo em todas as janelas).
    clearStorage: async () => {
      try {
        window.localStorage.clear();
        return { ok: true };
      } catch {
        return { ok: false };
      }
    },
    shortcuts: () => invoke("shortcuts_state"),
    setShortcuts: (patch) => {
      const clean = {};
      for (const key of ["startMenu", "desktop"]) {
        if (typeof patch?.[key] === "boolean") clean[key] = patch[key];
      }
      return invoke("set_shortcuts", { patch: clean });
    },
    taskbarState: () => invoke("taskbar_state"),
    pinToTaskbar: () => invoke("taskbar_pin"),
    powerState: () => invoke("power_state"),
    scheduleShutdown: (seconds) =>
      invoke("power_schedule", { seconds: Math.round(Number(seconds) || 0) }),
    cancelShutdown: () => invoke("power_cancel"),
    bootTimes: () => invoke("boot_times"),
    bluetooth: () => invoke("bluetooth"),
    panelExpand: (expanded) => invoke("panel_expand", { expanded: !!expanded }),
    panelClose: () => invoke("panel_close"),
    // Só números: qualquer outra coisa volta ao tamanho padrão.
    panelResize: (size) => {
      const width = Number(size?.width);
      const height = Number(size?.height);
      return invoke(
        "panel_resize",
        Number.isFinite(width) && Number.isFinite(height)
          ? { width, height }
          : { width: null, height: null },
      );
    },
    panelOpenApp: (to) => invoke("panel_open_app", { to: String(to || "/") }),
    quitApp: () => invoke("app_quit"),
    // Aba Gamer (src/gamer.rs). A tela manda só ids e liga/desliga.
    gamerState: () => invoke("gamer_state"),
    gamerOverlayState: () => invoke("gamer_overlay_state"),
    gamerSessions: () => invoke("gamer_sessions"),
    gamerClearSessions: () => invoke("gamer_clear_sessions"),
    gamerSetGameMode: (enabled) => invoke("gamer_set_game_mode", { enabled: !!enabled }),
    gamerSetSettings: (patch) => invoke("gamer_set_settings", { patch: patch || {} }),
    gamerMarkGame: (mark, exe) =>
      invoke("gamer_mark_game", { mark: !!mark, exe: typeof exe === "string" ? exe : null }),
    gamerLibrary: () => invoke("gamer_library"),
    gamerChecks: (online) => invoke("gamer_checks", { online: online === true }),
    gamerFix: (id) => invoke("gamer_fix", { id: String(id || "") }),
    gamerPing: () => invoke("gamer_ping"),
    onPanelVisibility: (handler) =>
      on("panelVisibility")((visible) => typeof handler === "function" && handler(!!visible)),
    onZoomCommand: on("zoomCommand"),
    onPageShortcut: on("pageShortcut"),
    // No Electron vem do menu "Exibir"; aqui não há menu (F1 e "?" já abrem na tela).
    onShowShortcuts: on("showShortcuts"),
  };

  /*
   * Teclado que o processo principal do Electron tratava (before-input-event):
   * Ctrl +/−/0 e Ctrl + roda do mouse (zoom), Alt+1…9/0 (páginas) e Esc no
   * mini painel. Mesmas regras de window-ui.cjs. (Electron)
   */
  const ZOOM_IN = new Set(["+", "=", "Add"]);
  const ZOOM_OUT = new Set(["-", "_", "Subtract"]);
  window.addEventListener(
    "keydown",
    (event) => {
      // Com uma confirmação aberta, o Esc fecha só ela (a própria janela trata).
      if (
        window.__WINCARE_PANEL__ &&
        event.key === "Escape" &&
        !document.querySelector('[aria-modal="true"]')
      ) {
        event.preventDefault();
        event.stopPropagation();
        invoke("panel_escape").catch(() => {});
        return;
      }
      // Ctrl+Alt é AltGr no Windows (digita símbolos): fica de fora.
      if ((event.ctrlKey || event.metaKey) && !event.altKey) {
        const { key, code } = event;
        let zoom = null;
        if (ZOOM_IN.has(key) || code === "NumpadAdd") zoom = "in";
        else if (ZOOM_OUT.has(key) || code === "NumpadSubtract") zoom = "out";
        else if (key === "0" || code === "Digit0" || code === "Numpad0") zoom = "reset";
        if (zoom) {
          event.preventDefault();
          window.__wincareEmit("zoomCommand", zoom);
        }
        return;
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        const digit = /^Digit([0-9])$/.exec(event.code || "");
        if (digit) {
          event.preventDefault();
          window.__wincareEmit("pageShortcut", digit[1]);
        }
      }
    },
    true,
  );
  window.addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey || !event.deltaY) return;
      event.preventDefault();
      window.__wincareEmit("zoomCommand", event.deltaY < 0 ? "in" : "out");
    },
    { passive: false, capture: true },
  );

  // Erros e avisos da interface vão para o log do app (logs\wincare.log), como o
  // console-message do Electron. O Rust limita a 30 por minuto e a 500 letras.
  const report = (level, parts) => {
    try {
      const message = parts
        .map((p) => (p instanceof Error ? `${p.message} ${p.stack || ""}` : String(p)))
        .join(" ")
        .slice(0, 600);
      invoke("log_renderer", { level, message }).catch(() => {});
    } catch {
      /* o log nunca pode quebrar a tela */
    }
  };
  for (const level of ["error", "warn"]) {
    const original = console[level].bind(console);
    console[level] = (...parts) => {
      original(...parts);
      report(level, parts);
    };
  }
  window.addEventListener("error", (event) =>
    report("error", [event.error || event.message, `(${event.filename}:${event.lineno})`]),
  );
  window.addEventListener("unhandledrejection", (event) =>
    report("error", ["Promessa rejeitada:", event.reason]),
  );

  window.wincare = new Proxy(IMPL, {
    get(target, prop) {
      if (prop in target) return target[prop];
      // Não é uma promessa nem um objeto serializável.
      if (typeof prop !== "string" || prop === "then" || prop === "toJSON") return undefined;
      // Eventos (onTrayCommand, onUpdateProgress…): nunca disparam.
      if (/^on[A-Z]/.test(prop)) return () => () => {};
      return () => Promise.reject(unavailable(prop));
    },
    has() {
      return true;
    },
  });
})();
