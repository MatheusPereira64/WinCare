// Medição (WINCARE_TRACE_SPAWNS): antes de qualquer módulo pegar o child_process.
require("./trace-spawns.cjs");

/* Mais threads de E/S: varrer caches com centenas de milhares de arquivos é lento com 4. */
process.env.UV_THREADPOOL_SIZE = process.env.UV_THREADPOOL_SIZE || "16";

const {
  app,
  BrowserWindow,
  ipcMain,
  nativeTheme,
  shell,
  protocol,
  net,
  Menu,
  dialog,
  powerMonitor,
  screen,
} = require("electron");
const { createIdleRelease, releaseDelayMs, trackInflight } = require("./idle-release.cjs");
const { isUpdating: programUpdatesRunning } = require("./program-updates.cjs");

/** Chamadas do renderer em andamento: com alguma rodando, a janela escondida não é liberada. */
const inflightCalls = trackInflight(ipcMain);
const { spawn, exec, execFile } = require("child_process");
const fs = require("fs");
const path = require("path");
const url = require("url");
const os = require("os");
const logger = require("./logger.cjs");
const i18n = require("./i18n.cjs");
const updater = require("./updater.cjs");
const { enrichSystemInfo } = require("./system-metrics.cjs");
const { isWindowsAdmin, psFileJson } = require("./powershell.cjs");
const { registerNativeActions } = require("./native-actions.cjs");
const { parseJobArg, resolveSelfLaunch, runScheduledJob } = require("./scheduler.cjs");
const { parseApplyArgs, parseOkFile, parseRolledBack, runApply } = require("./update-apply.cjs");
const { optimizeMemory } = require("./memory-optimizer.cjs");
const history = require("./maintenance-history.cjs");
const background = require("./background.cjs");
const {
  disposeTrayPanel,
  hidePanel,
  initTrayPanel,
  preparePanel,
  togglePanel,
} = require("./tray-panel.cjs");
const { listProcesses } = require("./system-tools.cjs");
const { initShortcuts } = require("./shortcuts.cjs");
const { initBootTimes } = require("./boot-times.cjs");
const { countBatteries, readBatteryReport, writeFullBatteryReport } = require("./battery.cjs");
const { drivesForLetters, readDrives } = require("./disk-health.cjs");
const { intlLocale, t } = require("./i18n.cjs");
const {
  computeWindowBounds,
  isDevToolsShortcut,
  pageShortcutForInput,
  zoomCommandForInput,
} = require("./window-ui.cjs");

/** Espaço de uma unidade via Node (mais confiável que WMI no Electron). */
function readDriveSpace(rootPath) {
  try {
    const s = fs.statfsSync(rootPath);
    const total = Number(s.blocks) * Number(s.bsize);
    const free = Number(s.bfree) * Number(s.bsize);
    if (!Number.isFinite(total) || total <= 0) return null;
    return {
      totalBytes: total,
      freeBytes: free,
      usedPct: Math.round(((total - free) / total) * 100),
      freeGb: Math.round(free / 1024 ** 3),
      totalGb: Math.round(total / 1024 ** 3),
    };
  } catch {
    return null;
  }
}

function listFixedDriveLetters() {
  const letters = [];
  for (let i = 67; i <= 90; i++) {
    // C..Z
    const letter = String.fromCharCode(i);
    const root = `${letter}:\\`;
    try {
      if (fs.existsSync(root)) letters.push(letter);
    } catch {
      /* ignore */
    }
  }
  return letters;
}

let mainWindow = null;

const DIST = path.join(__dirname, "..", "dist");

const APP_NAME = "WinCare";
const APP_ID = "com.wincare.desktop";

app.setName(APP_NAME);
process.title = APP_NAME;

/** %APPDATA%\WinCare — compartilhada com a rotina agendada (que usa outro userData). */
const sharedDataDir = () => path.join(app.getPath("appData"), app.getName());

if (process.platform === "win32") {
  app.setAppUserModelId(APP_ID);
}

/**
 * Atualização: este é o WinCare.exe novo (na pasta temporária) trocando os
 * arquivos do app antigo. Sem janela, sem bandeja e sem trava de instância única.
 */
const applyUpdate = parseApplyArgs(process.argv);
if (applyUpdate) {
  app.disableHardwareAcceleration();
  app.whenReady().then(async () => {
    const code = await runApply(
      { ...applyUpdate, newVersion: app.getVersion() },
      path.dirname(process.execPath),
    );
    app.exit(code);
  });
}

/** Aberto pelo aplicador da atualização: avisa (arquivo de sinal) quando a janela carregou. */
const updateOkFile = !applyUpdate && parseOkFile(process.argv);
/** A atualização para esta versão falhou e o aplicador restaurou a anterior. */
const updateRolledBack = !applyUpdate && parseRolledBack(process.argv);

/** Rotina do Agendador de Tarefas: roda sem janela e em paralelo a uma instância aberta. */
const scheduledJob = !applyUpdate && parseJobArg(process.argv);
if (scheduledJob) {
  app.setPath("userData", path.join(app.getPath("userData"), "scheduled-runner"));
  app.disableHardwareAcceleration();
}

/** Aberto pela entrada "Abrir com o Windows": começa só na bandeja, sem janela. */
const launchedHidden =
  !applyUpdate && !scheduledJob && process.argv.includes(background.HIDDEN_ARG);
/** Sair de verdade (menu, bandeja, atualização): o fechar da janela não esconde. */
let isQuitting = false;

const hasSingleInstanceLock = !applyUpdate && !scheduledJob && app.requestSingleInstanceLock();
if (!applyUpdate && !scheduledJob && !hasSingleInstanceLock) {
  app.quit();
} else if (hasSingleInstanceLock) {
  // Abrir o WinCare de novo (atalho, .exe) mostra a janela que está na bandeja.
  app.on("second-instance", () => openApp({}));
}

function attachRendererConsoleLogger(webContents) {
  webContents.on("console-message", (details) => {
    const message = details.message ?? "";
    if (message.includes("Electron Security Warning")) return;
    const level = details.level ?? "info";
    if (level === "info" || level === "debug") return;
    const tag = level === "error" ? "error" : "warn";
    logger[tag](
      "renderer",
      `${message.slice(0, 500)} (${details.sourceId ?? "?"}:${details.lineNumber ?? "?"})`,
    );
  });
}

function clearRendererStorage() {
  const contents = mainWindow?.webContents;
  if (!contents || contents.isDestroyed()) return Promise.resolve({ ok: false });
  return contents.session
    .clearStorageData({ storages: ["localstorage"] })
    .then(() => ({ ok: true }))
    .catch(() => ({ ok: false }));
}

/**
 * O renderer guarda o zoom nas Configurações e o aplica; o processo principal
 * só traduz teclas, roda do mouse e menu em comandos ("in" | "out" | "reset").
 */
function sendZoomCommand(command) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send("wincare:zoomCommand", command);
}

function buildAppMenu() {
  const { logDir, logFile } = logger.getLogPaths();
  const template = [
    {
      label: APP_NAME,
      submenu: [
        {
          label: t("Limpar histórico local"),
          click: async () => {
            await clearRendererStorage();
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.reload();
            }
          },
        },
        {
          label: t("Abrir pasta de logs"),
          click: () => {
            if (logDir) shell.openPath(logDir);
          },
        },
        {
          label: t("Abrir arquivo de log"),
          click: () => {
            if (logFile) shell.openPath(logFile);
          },
        },
        {
          label: t("Verificar atualizações"),
          click: async () => {
            try {
              const info = await updater.checkForUpdate();
              if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send("wincare:updateAvailable", info);
              }
              if (!info.ok) {
                logger.warn("updater", "Verificação sem release", info.message || info.reason);
              }
            } catch (error) {
              logger.error(
                "updater",
                "Falha ao verificar atualizações (menu)",
                error instanceof Error ? error.message : error,
              );
            }
          },
        },
        {
          label: t("Abrir página de releases"),
          click: async () => {
            try {
              await updater.openLatestReleasePage();
            } catch (error) {
              logger.error(
                "updater",
                "Falha ao abrir releases",
                error instanceof Error ? error.message : error,
              );
            }
          },
        },
        { type: "separator" },
        { role: "quit", label: t("Sair") },
      ],
    },
    {
      label: t("Exibir"),
      submenu: [
        { role: "reload", label: t("Recarregar") },
        { role: "forceReload", label: t("Forçar recarregamento") },
        { type: "separator" },
        {
          label: t("Ferramentas de desenvolvedor"),
          accelerator: "F12",
          // A tecla é tratada no before-input-event; aqui só mostra o atalho.
          registerAccelerator: false,
          click: () => mainWindow?.webContents.toggleDevTools(),
        },
        { type: "separator" },
        {
          label: t("Aumentar zoom"),
          accelerator: "CmdOrCtrl+Plus",
          registerAccelerator: false,
          click: () => sendZoomCommand("in"),
        },
        {
          label: t("Diminuir zoom"),
          accelerator: "CmdOrCtrl+-",
          registerAccelerator: false,
          click: () => sendZoomCommand("out"),
        },
        {
          label: t("Tamanho padrão (100%)"),
          accelerator: "CmdOrCtrl+0",
          registerAccelerator: false,
          click: () => sendZoomCommand("reset"),
        },
        { type: "separator" },
        {
          label: t("Atalhos de teclado"),
          accelerator: "F1",
          // F1 e "?" já são tratados na página; aqui só mostra a tecla.
          registerAccelerator: false,
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send("wincare:showShortcuts");
            }
          },
        },
        { type: "separator" },
        { role: "togglefullscreen", label: t("Tela cheia") },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/**
 * Ícone para o Windows desenhar (atalhos, barra de tarefas). No app empacotado
 * o assets/ fica dentro do app.asar, que o Windows não lê: usa o próprio
 * WinCare.exe, que tem o ícone embutido. Em desenvolvimento, o .ico do projeto.
 */
function shellIconPath() {
  if (updater.isReleaseBuild()) return process.execPath;
  return path.join(__dirname, "assets", "icon.ico");
}

/**
 * Atalhos do Menu Iniciar com o ID do WinCare (o Electron cria um para as
 * notificações funcionarem) definem o ícone da barra de tarefas. Se foram
 * criados quando o .exe ainda tinha o ícone do Electron, o Windows guarda o
 * átomo: aponta cada um para o icon.ico. Só altera o ícone; não apaga nada.
 */
function fixShortcutIcons() {
  if (process.platform !== "win32") return;
  const ico = shellIconPath();
  const dir = path.join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs");
  if (!fs.existsSync(ico)) return;
  let entries = [];
  try {
    entries = fs.readdirSync(dir).filter((name) => name.toLowerCase().endsWith(".lnk"));
  } catch {
    return;
  }
  for (const name of entries) {
    const file = path.join(dir, name);
    try {
      const link = shell.readShortcutLink(file);
      if (link.appUserModelId !== APP_ID) continue;
      if (path.resolve(link.icon || "").toLowerCase() === ico.toLowerCase()) continue;
      shell.writeShortcutLink(file, "update", { icon: ico, iconIndex: 0 });
      logger.log("app", "Ícone do atalho atualizado", { shortcut: name });
    } catch {
      /* atalho de outro app ou sem permissão: ignora */
    }
  }
}

/**
 * Mostra o aviso "atualização disponível" no app (abrindo a janela se ela
 * estava só na bandeja). A janela recém-criada recebe o aviso depois de carregar.
 */
function showUpdatePrompt(info) {
  openApp({});
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  const send = () => {
    if (!win.isDestroyed()) win.webContents.send("wincare:updateAvailable", info);
  };
  if (win.webContents.isLoading())
    win.webContents.once("did-finish-load", () => setTimeout(send, 1500));
  else send();
}

/** Fundo da janela antes da interface carregar (sem lampejo escuro no tema claro). */
const WINDOW_BG = { dark: "#0d1117", light: "#eef1f6" };
const windowBgFile = () => path.join(app.getPath("userData"), "window-background.json");

function loadWindowBackground() {
  try {
    const color = JSON.parse(fs.readFileSync(windowBgFile(), "utf8")).color;
    if (Object.values(WINDOW_BG).includes(color)) return color;
  } catch {
    /* primeira vez: escuro */
  }
  return WINDOW_BG.dark;
}

function saveWindowBackground(color) {
  try {
    fs.writeFileSync(windowBgFile(), JSON.stringify({ color }), "utf8");
  } catch {
    /* sem isso a janela só abre escura */
  }
}

function resolveAppIcon() {
  // Janela e bandeja: o Electron lê o .ico de dentro do app.asar sem problema.
  const ico = path.join(__dirname, "assets", "icon.ico");
  const png256 = path.join(__dirname, "assets", "icon-256.png");
  const png = path.join(__dirname, "assets", "icon.png");
  if (fs.existsSync(ico)) return ico;
  if (fs.existsSync(png256)) return png256;
  if (fs.existsSync(png)) return png;
  return undefined;
}

/**
 * Mostra a janela (criando se o app está só na bandeja) e, se pedido, abre uma
 * página ou executa um comando da bandeja ("quick-checkup").
 */
function openApp({ to, command } = {}) {
  const route = background.isAllowedRoute(to) ? to : undefined;
  if (!mainWindow || mainWindow.isDestroyed()) {
    // A janela nova pede o comando pendente ao montar (wincare:takeTrayCommand).
    background.setPendingCommand(command);
    // Janela liberada na bandeja: volta na tela em que estava.
    createWindow(route || releasedRoute || undefined);
    releasedRoute = null;
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (route) mainWindow.webContents.send("wincare:trayCommand", { type: "navigate", to: route });
  if (command) mainWindow.webContents.send("wincare:trayCommand", command);
}

/*
 * Janela fechada para a bandeja: depois de 10 min escondida e sem nada
 * rodando, a janela é destruída (o processo da interface, ~100 MB medidos, sai
 * da memória). Abrir de novo recria na mesma tela, como quando o app abre com
 * o Windows direto na bandeja.
 */
let releasingWindow = false;
let releasedRoute = null;
const windowRelease = createIdleRelease({
  delayMs: releaseDelayMs(),
  canRelease: () =>
    !!mainWindow &&
    !mainWindow.isDestroyed() &&
    !mainWindow.isVisible() &&
    !isQuitting &&
    inflightCalls() === 0 &&
    // A fila de atualizações roda aqui, mas a tela mostra o andamento: espera acabar.
    !programUpdatesRunning(),
  release: () => {
    let hash = "";
    try {
      hash = new URL(mainWindow.webContents.getURL()).hash.replace(/^#/, "");
    } catch {
      hash = "";
    }
    releasedRoute = /^\/[a-z-]*$/.test(hash) ? hash : null;
    releasingWindow = true;
    logger.log("window", "Janela escondida liberada da memória", { route: releasedRoute });
    mainWindow.destroy();
  },
});

/** Última leitura do sistema (o monitor de temperatura reaproveita com a janela aberta). */
let lastSystemInfo = null;

function createWindow(initialRoute) {
  const icon =
    resolveAppIcon() ||
    (fs.existsSync(path.join(__dirname, "icon.ico"))
      ? path.join(__dirname, "icon.ico")
      : undefined);
  // Cabe no monitor onde está o cursor, já descontando a escala do Windows.
  let workArea;
  try {
    workArea = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  } catch {
    workArea = undefined;
  }
  const bounds = computeWindowBounds(workArea);
  mainWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    minWidth: bounds.minWidth,
    minHeight: bounds.minHeight,
    show: false,
    backgroundColor: loadWindowBackground(),
    title: APP_NAME,
    autoHideMenuBar: true,
    ...(icon ? { icon } : {}),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      // O preload entrega o idioma à tela antes do primeiro desenho.
      additionalArguments: [`--wincare-locale=${i18n.getLocale()}`],
    },
  });
  if (icon && process.platform === "win32") {
    try {
      mainWindow.setIcon(icon);
    } catch {
      /* ignore */
    }
  }
  // Com AppUserModelID próprio e sem atalho no Menu Iniciar, a barra de tarefas
  // pega o ícone do .exe (no desenvolvimento, uma cópia do electron.exe, e o
  // Windows ainda guarda em cache o ícone antigo). Apontar o .ico aqui resolve.
  const taskbarIcon = shellIconPath();
  if (process.platform === "win32" && fs.existsSync(taskbarIcon)) {
    try {
      const launch = resolveSelfLaunch();
      const quote = (value) => `"${String(value).replace(/"/g, "")}"`;
      mainWindow.setAppDetails({
        appId: APP_ID,
        appIconPath: taskbarIcon,
        appIconIndex: 0,
        relaunchCommand: [launch.exe, ...launch.args].map(quote).join(" "),
        relaunchDisplayName: APP_NAME,
      });
    } catch (error) {
      logger.warn("window", "setAppDetails", error instanceof Error ? error.message : error);
    }
  }

  // Maximiza antes de exibir: a janela não pisca no tamanho menor antes.
  // (maximize() já a torna visível, mas sem foco — show() foca.)
  if (bounds.maximize) mainWindow.maximize();
  mainWindow.show();

  mainWindow.webContents.on("before-input-event", (event, input) => {
    // preventDefault: o acelerador do menu não alterna de novo.
    if (isDevToolsShortcut(input)) {
      event.preventDefault();
      mainWindow.webContents.toggleDevTools();
      return;
    }
    // Ctrl +, Ctrl −, Ctrl 0 (e teclado numérico). preventDefault evita que a
    // página ou o menu processem a mesma tecla de novo.
    const zoom = zoomCommandForInput(input);
    if (zoom) {
      event.preventDefault();
      sendZoomCommand(zoom);
      return;
    }
    // Alt+1…9 / Alt+0: tratado aqui para não passar pelo menu (mnemônicos / "ding" do Windows).
    const page = pageShortcutForInput(input);
    if (page) {
      event.preventDefault();
      mainWindow.webContents.send("wincare:pageShortcut", page);
    }
  });

  // Ctrl + roda do mouse: o Electron só avisa, quem aplica é o renderer.
  mainWindow.webContents.on("zoom-changed", (_event, direction) => {
    if (direction === "in" || direction === "out") sendZoomCommand(direction);
  });

  attachRendererConsoleLogger(mainWindow.webContents);

  mainWindow.webContents.once("did-finish-load", () => {
    if (updateOkFile) {
      try {
        fs.writeFileSync(updateOkFile, app.getVersion(), "utf8");
        logger.log("updater", "Versão nova abriu", { version: app.getVersion() });
      } catch (error) {
        logger.warn(
          "updater",
          "Sinal de atualização",
          error instanceof Error ? error.message : error,
        );
      }
    }
    if (updateRolledBack) {
      logger.warn("updater", "Atualização desfeita", { failedVersion: updateRolledBack });
      void dialog.showMessageBox(mainWindow, {
        type: "warning",
        title: t("Atualização desfeita"),
        message: t("A versão {updateRolledBack} não abriu corretamente neste PC.", {
          updateRolledBack,
        }),
        detail: t(
          "O WinCare voltou sozinho para a versão anterior e seus dados não foram afetados. Tente de novo mais tarde ou baixe o ZIP da página de releases.",
        ),
        buttons: ["OK"],
      });
    }
  });

  mainWindow.webContents.on("did-fail-load", (_event, code, desc, url) => {
    logger.error("window", `Falha ao carregar ${url}`, { code, desc });
  });

  if (process.env.WINCARE_DEVTOOLS === "1") {
    mainWindow.webContents.openDevTools({ mode: "detach" });
  }

  // "Manter na bandeja": fechar esconde a janela; Sair (menu/bandeja) fecha de verdade.
  mainWindow.on("close", (event) => {
    if (isQuitting || releasingWindow || !background.keepInTray()) return;
    event.preventDefault();
    mainWindow.hide();
    background.onHiddenToTray();
    windowRelease.onHidden();
  });
  mainWindow.on("show", () => windowRelease.onShown());
  mainWindow.on("closed", () => {
    mainWindow = null;
    windowRelease.dispose();
    if (releasingWindow) {
      // Liberada na bandeja: o app continua (ícone e alertas).
      releasingWindow = false;
      return;
    }
    // O painel da bandeja (escondido) também é uma janela: sem isto o app não
    // sairia ao fechar a janela principal com "manter na bandeja" desligado.
    if (!isQuitting) app.quit();
  });

  mainWindow.loadURL(`app://wincare/index.html${initialRoute ? `#${initialRoute}` : ""}`);
  logger.log("window", "Janela criada", { url: "app://wincare/index.html" });
}

// ES modules can't be loaded over file:// (blocked by CORS), so the built SPA
// is served through a custom app:// protocol instead.
protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

if (scheduledJob) {
  app.whenReady().then(async () => {
    logger.initLogger(app);
    history.initHistory(sharedDataDir());
    const exitCode = await runScheduledJob(scheduledJob);
    history.flushHistory();
    app.exit(exitCode);
  });
} else if (hasSingleInstanceLock) {
  app.whenReady().then(() => {
    logger.initLogger(app);
    // Idioma: o salvo ou, na primeira vez, o do Windows (antes de qualquer janela/bandeja).
    const language = i18n.initLocale(app);
    logger.log("app", "Idioma", language);
    logger.log("app", "WinCare iniciado", {
      userData: app.getPath("userData"),
      logFile: logger.getLogPaths().logFile,
    });
    // Histórico de manutenção: a tela atualiza sozinha quando algo é registrado.
    history.initHistory(sharedDataDir(), {
      onChange: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("wincare:historyChanged");
        }
      },
    });
    buildAppMenu();
    // Idioma trocado na tela: menu (Exibir, Ajuda…) no idioma novo.
    i18n.onLocaleChange(() => buildAppMenu());
    fixShortcutIcons();
    // Primeira vez neste PC = ainda não há preferências do app salvas.
    const firstRun = !fs.existsSync(path.join(app.getPath("userData"), "Local Storage"));
    initShortcuts({
      appId: APP_ID,
      iconPath: shellIconPath(),
      supported: () => process.platform === "win32" && updater.isReleaseBuild(),
      firstRun,
    });
    initBootTimes();
    protocol.handle("app", (request) => {
      const { pathname } = new URL(request.url);
      let filePath = path.join(DIST, decodeURIComponent(pathname));
      if (!filePath.startsWith(DIST)) {
        filePath = path.join(DIST, "index.html");
      } else {
        try {
          if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
            filePath = path.join(DIST, "index.html");
          }
        } catch {
          filePath = path.join(DIST, "index.html");
        }
      }
      return net.fetch(url.pathToFileURL(filePath).toString());
    });
    // Só para o teste de atualização (scripts/test-update.cjs): simula uma versão
    // que roda mas não abre a janela. Exige a variável E o marcador na pasta do app.
    const testBroken = process.env.WINCARE_TEST_BROKEN_MARKER;
    if (
      testBroken &&
      fs.existsSync(
        path.join(path.dirname(process.execPath), "resources", path.basename(testBroken)),
      )
    ) {
      logger.warn("app", "Teste: versão marcada como quebrada, sem janela");
      return;
    }
    if (!launchedHidden) createWindow();
    background.initBackground({
      getWindow: () => mainWindow,
      openApp,
      quit: () => app.quit(),
      iconPath: resolveAppIcon(),
      badgeSourcePath: [
        path.join(__dirname, "assets", "icon-256.png"),
        path.join(__dirname, "assets", "icon.png"),
      ].find((p) => fs.existsSync(p)),
      launchedHidden,
      appId: APP_ID,
      getRecentSystemInfo: () => lastSystemInfo,
      checkForUpdate: () => updater.checkForUpdate(),
      promptUpdate: showUpdatePrompt,
      onTrayClick: (bounds) => togglePanel(bounds),
      // Mouse sobre o ícone: carrega o painel antes do clique.
      onTrayHover: () => preparePanel(),
      onTrayDoubleClick: () => {
        hidePanel();
        openApp({});
      },
    });
    initTrayPanel({ openApp, dataDir: app.getPath("userData") });
    // Sem bandeja (falhou ao criar) não dá para ficar só em segundo plano.
    if (launchedHidden && !background.keepInTray()) createWindow();
  });
  app.on("before-quit", () => {
    isQuitting = true;
  });
  // Na bandeja o app fica sem janela nenhuma (liberadas da memória): não sai.
  app.on("window-all-closed", () => {
    if (process.platform === "darwin" || (!isQuitting && background.keepInTray())) return;
    app.quit();
  });
  // A média de saúde do dia ainda na memória vai para o disco antes de sair.
  app.on("will-quit", () => {
    history.flushHistory();
    background.disposeBackground();
    disposeTrayPanel();
  });
  app.on("activate", () => BrowserWindow.getAllWindows().length === 0 && createWindow());
}

const MAX_STREAM_LINES = 300;
const DEFAULT_RUN_TIMEOUT_MS = 60000;
const LONG_REPAIR_TIMEOUT_MS = 30 * 60 * 1000;
const SPAWN_OPTS = { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] };

const commandTimeoutMs = (command, timeoutMs) => {
  if (typeof timeoutMs === "number" && timeoutMs > 0) return timeoutMs;
  if (/^tracert(\.exe)?\s/i.test(command)) return 90000;
  if (/^ping(\.exe)?\s/i.test(command)) return 15000;
  // SFC / DISM / CHKDSK — demoram muitos minutos; 60s padrão abortava no meio.
  if (/^(sfc|dism|chkdsk)(\.exe)?(\s|$)/i.test(command.trim())) return LONG_REPAIR_TIMEOUT_MS;
  return DEFAULT_RUN_TIMEOUT_MS;
};

const isBufferedCommand = (command) => {
  const trimmed = command.trim();
  return /^(ping|nslookup|ipconfig|tracert|netsh|wmic|powershell|cmd)\b/i.test(trimmed);
};

const toText = (chunk) => decodeWindowsBuffer(chunk);

function looksLikeUtf16(buf) {
  const sampleLen = Math.min(buf.length, 240);
  if (sampleLen < 16) return false;
  let nuls = 0;
  for (let i = 1; i < sampleLen; i += 2) if (buf[i] === 0) nuls++;
  return nuls / Math.floor(sampleLen / 2) > 0.65;
}

/** SFC/DISM no Windows costumam gravar UTF-16; cmd comum usa ANSI. */
function decodeWindowsBuffer(input, forceUtf16 = false) {
  if (!input) return "";
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (!buf.length) return "";

  const asUtf16 = (source) => {
    const even = source.length % 2 === 0 ? source : source.subarray(0, source.length - 1);
    let start = 0;
    if (even.length >= 2 && even[0] === 0xff && even[1] === 0xfe) start = 2;
    if (even.length >= 2 && even[0] === 0xfe && even[1] === 0xff) {
      const swapped = Buffer.from(even.subarray(2));
      swapped.swap16();
      return swapped.toString("utf16le").replace(/\u0000/g, "");
    }
    return even
      .subarray(start)
      .toString("utf16le")
      .replace(/\u0000/g, "");
  };

  if (forceUtf16) return asUtf16(buf);
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return asUtf16(buf);
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return asUtf16(buf);
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString("utf8");
  }
  if (looksLikeUtf16(buf)) return asUtf16(buf);

  const utf8 = buf.toString("utf8");
  if (!utf8.includes("\uFFFD")) return utf8.replace(/\u0000/g, "");
  return buf.toString("latin1").replace(/\u0000/g, "");
}

function readDecodedFile(file, trim = true) {
  try {
    if (!fs.existsSync(file)) return "";
    const text = decodeWindowsBuffer(fs.readFileSync(file));
    return trim ? text.trim() : text;
  } catch {
    return "";
  }
}

function linesFromCmdChunk(chunk) {
  if (!chunk) return [];
  return String(chunk)
    .replace(/\u0000/g, "")
    .split(/\r?\n/)
    .flatMap((line) => {
      const parts = line
        .split("\r")
        .map((part) => part.trim())
        .filter(Boolean);
      return parts.length ? [parts[parts.length - 1]] : [];
    });
}

const decodeOutput = (stdout, stderr) => `${toText(stdout)}${toText(stderr)}`;

const tailLine = (text) => text.trim().split(/\r?\n/).filter(Boolean).pop() || "";

const MAX_OUTPUT_CHARS = 50000;

/** Executa um comando e devolve saída completa na resposta IPC (sem streaming). */
function execBuffered(command, limitMs) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      logger.log("exec", "Concluído", {
        command: command.slice(0, 120),
        code: payload.code,
        result: payload.result?.slice(0, 160),
      });
      resolve(payload);
    };

    logger.log("exec", "Iniciando", { command: command.slice(0, 160), limitMs });

    const child = exec(
      command,
      {
        timeout: limitMs,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
        encoding: "buffer",
        shell: process.platform === "win32" ? process.env.ComSpec || "cmd.exe" : true,
      },
      (err, stdout, stderr) => {
        const output = decodeOutput(stdout, stderr).slice(0, MAX_OUTPUT_CHARS);
        const tail = tailLine(output);

        if (err && err.killed) {
          logger.warn("exec", "Timeout", { command: command.slice(0, 120) });
          finish({
            code: 1,
            result: t("Comando encerrado após {limitMs} segundos.", {
              limitMs: Math.round(limitMs / 1000),
            }),
            output,
          });
          return;
        }

        finish({
          code: typeof err?.code === "number" ? err.code : err ? 1 : 0,
          result: tail || (err ? err.message : t("Comando concluído com êxito.")),
          output,
        });
      },
    );

    // Safety kill — alguns comandos (nslookup/ipconfig) ignoram o timeout do exec.
    const killTimer = setTimeout(() => {
      if (settled) return;
      try {
        if (process.platform === "win32") {
          exec(`taskkill /PID ${child.pid} /T /F`, { windowsHide: true });
        } else {
          child.kill("SIGKILL");
        }
      } catch {
        /* ignore */
      }
      finish({
        code: 1,
        result: t("Comando encerrado após {limitMs} segundos.", {
          limitMs: Math.round(limitMs / 1000),
        }),
        output: "",
      });
    }, limitMs + 1500);

    child.on("exit", () => clearTimeout(killTimer));
  });
}

/** Short diagnostic commands — one exec, no streaming pipe issues. */
function runBufferedCommand(_event, { command, limitMs }) {
  return execBuffered(command, limitMs);
}

const cleanupFiles = (files) => {
  for (const file of files) {
    try {
      fs.unlinkSync(file);
    } catch {
      /* ignore */
    }
  }
};

/**
 * O comando fica intacto em um .cmd próprio e é chamado com a saída redirecionada:
 * envolver em parênteses no mesmo arquivo quebrava comandos com `(`, `)` ou aspas.
 */
function writeElevatedBatch(batFile, command, outFile, errFile) {
  const innerFile = batFile.replace(/\.cmd$/, ".inner.cmd");
  fs.writeFileSync(innerFile, `@echo off\r\n${command}\r\n`, "utf8");
  const bat = `@echo off\r\ncall "${innerFile}" 1>"${outFile}" 2>"${errFile}"\r\nexit /b %ERRORLEVEL%\r\n`;
  fs.writeFileSync(batFile, bat, "utf8");
  return innerFile;
}

/** Executa comando elevado e retorna saída completa (sem streaming IPC). */
function runElevatedBuffered(command, limitMs = 120000) {
  return new Promise((resolve) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const outFile = path.join(os.tmpdir(), `wincare-${id}.out.log`);
    const errFile = path.join(os.tmpdir(), `wincare-${id}.err.log`);
    const batFile = path.join(os.tmpdir(), `wincare-${id}.cmd`);
    const innerFile = writeElevatedBatch(batFile, command, outFile, errFile);

    const ps = `Start-Process -FilePath '${batFile.replace(/'/g, "''")}' -Verb RunAs -Wait -WindowStyle Hidden`;
    exec(
      `powershell -NoProfile -ExecutionPolicy Bypass -Command "${ps.replace(/"/g, '\\"')}"`,
      { timeout: limitMs, windowsHide: true },
      (err) => {
        const stdout = readDecodedFile(outFile);
        const stderr = readDecodedFile(errFile);
        cleanupFiles([outFile, errFile, batFile, innerFile]);

        if (!stdout && !stderr && err) {
          resolve({
            code: 1,
            result: t("Permissão de administrador negada ou cancelada."),
            output: "",
          });
          return;
        }

        const output = `${stdout}${stderr}`.slice(0, MAX_OUTPUT_CHARS);
        resolve({
          code: err && !stdout ? 1 : 0,
          result:
            tailLine(output) ||
            (err
              ? t("Falha ao executar com privilégios elevados.")
              : t("Comando concluído com êxito.")),
          output,
        });
      },
    );
  });
}

/** Runs a single command elevated via UAC and streams output from temp log files. */
function runElevatedCommand(event, { command, runId, limitMs = LONG_REPAIR_TIMEOUT_MS }) {
  const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const outFile = path.join(os.tmpdir(), `wincare-${id}.out.log`);
  const errFile = path.join(os.tmpdir(), `wincare-${id}.err.log`);
  const batFile = path.join(os.tmpdir(), `wincare-${id}.cmd`);
  const innerFile = writeElevatedBatch(batFile, command, outFile, errFile);

  return new Promise((resolve) => {
    let lastOutLen = 0;
    let lastErrLen = 0;
    let pollTimer = null;
    let sentLines = 0;
    let truncated = false;
    let settled = false;

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      if (pollTimer) clearInterval(pollTimer);
      cleanupFiles([outFile, errFile, batFile, innerFile]);
      resolve(payload);
    };

    const streamFile = (file, getLast, setLast) => {
      const content = readDecodedFile(file, false);
      const lastLen = getLast();
      if (content.length <= lastLen) return;
      const chunk = content.slice(lastLen);
      setLast(content.length);

      for (const line of linesFromCmdChunk(chunk)) {
        if (sentLines >= MAX_STREAM_LINES) {
          if (!truncated && !event.sender.isDestroyed()) {
            truncated = true;
            event.sender.send("wincare:data", {
              runId,
              chunk: t("[... saida truncada para manter a interface responsiva ...]\n"),
            });
          }
          continue;
        }
        sentLines++;
        if (!event.sender.isDestroyed()) {
          event.sender.send("wincare:data", { runId, chunk: `${line}\n` });
        }
      }
    };

    const poll = () => {
      streamFile(
        outFile,
        () => lastOutLen,
        (n) => {
          lastOutLen = n;
        },
      );
      streamFile(
        errFile,
        () => lastErrLen,
        (n) => {
          lastErrLen = n;
        },
      );
    };

    const ps = `Start-Process -FilePath '${batFile.replace(/'/g, "''")}' -Verb RunAs -Wait -WindowStyle Hidden`;
    const child = exec(
      `powershell -NoProfile -ExecutionPolicy Bypass -Command "${ps.replace(/"/g, '\\"')}"`,
      { timeout: limitMs, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err) => {
        poll();

        const stdout = readDecodedFile(outFile);
        const stderr = readDecodedFile(errFile);

        if (err && err.killed) {
          if (!event.sender.isDestroyed()) {
            event.sender.send("wincare:data", {
              runId,
              chunk: t("[Tempo limite de {limitMs}s atingido — comando encerrado.]\n", {
                limitMs: Math.round(limitMs / 1000),
              }),
            });
          }
          finish({
            code: 1,
            result: t("Comando encerrado após {limitMs} segundos.", {
              limitMs: Math.round(limitMs / 1000),
            }),
          });
          return;
        }

        if (!stdout && !stderr && err) {
          finish({ code: 1, result: t("Permissão de administrador negada ou cancelada.") });
          return;
        }

        const tail = (stdout || stderr).split(/\r?\n/).filter(Boolean).pop() || "";
        finish({
          code: err && !stdout ? 1 : 0,
          result:
            tail ||
            (err
              ? t("Falha ao executar com privilégios elevados.")
              : t("Comando concluído com êxito.")),
        });
      },
    );

    // Safety kill — Start-Process -Wait às vezes ignora o timeout do exec.
    const killTimer = setTimeout(() => {
      if (settled) return;
      try {
        if (child.pid && process.platform === "win32") {
          exec(`taskkill /PID ${child.pid} /T /F`, { windowsHide: true });
        } else {
          child.kill("SIGKILL");
        }
      } catch {
        /* ignore */
      }
      if (!event.sender.isDestroyed()) {
        event.sender.send("wincare:data", {
          runId,
          chunk: t("[Tempo limite de {limitMs}s atingido — comando encerrado.]\n", {
            limitMs: Math.round(limitMs / 1000),
          }),
        });
      }
      finish({
        code: 1,
        result: t("Comando encerrado após {limitMs} segundos.", {
          limitMs: Math.round(limitMs / 1000),
        }),
      });
    }, limitMs + 1500);

    child.on("exit", () => clearTimeout(killTimer));
    pollTimer = setInterval(poll, 400);
  });
}

/** Runs a command through cmd.exe and streams stdout/stderr back to the renderer. */
ipcMain.handle("wincare:run", async (event, payload) => {
  const startedAt = Date.now();
  const out = await runCommand(event, payload);
  // Reparos e limpezas entram no histórico com o resultado real do comando.
  history.recordCommand(payload?.command, out, Date.now() - startedAt);
  return out;
});

async function runCommand(event, { command, runId, elevated, timeoutMs }) {
  try {
    const limitMs = commandTimeoutMs(command, timeoutMs);

    if (elevated && process.platform === "win32") {
      return await runElevatedCommand(event, { command, runId, limitMs });
    }

    if (isBufferedCommand(command)) {
      return await runBufferedCommand(event, { command, runId, limitMs });
    }

    return await new Promise((resolve) => {
      const child = spawn(
        process.platform === "win32" ? "cmd.exe" : "sh",
        [process.platform === "win32" ? "/c" : "-c", command],
        SPAWN_OPTS,
      );

      let tail = "";
      let pending = "";
      let raw = Buffer.alloc(0);
      let lastDecodedLen = 0;
      let utf16Mode = false;
      let sentLines = 0;
      let truncated = false;
      let flushTimer = null;
      let settled = false;

      const finish = (code, result) => {
        if (settled) return;
        settled = true;
        if (flushTimer) clearTimeout(flushTimer);
        clearTimeout(killTimer);
        resolve({ code, result });
      };

      const killTimer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
        if (!event.sender.isDestroyed()) {
          event.sender.send("wincare:data", {
            runId,
            chunk: t("[Tempo limite de {limitMs}s atingido — comando encerrado.]\n", {
              limitMs: Math.round(limitMs / 1000),
            }),
          });
        }
        finish(
          1,
          t("Comando encerrado após {limitMs} segundos.", { limitMs: Math.round(limitMs / 1000) }),
        );
      }, limitMs);

      const flush = () => {
        flushTimer = null;
        if (!pending || event.sender.isDestroyed()) return;

        const parts = pending.split(/\r?\n/);
        pending = parts.pop() ?? "";

        for (const line of linesFromCmdChunk(parts.join("\n"))) {
          if (sentLines >= MAX_STREAM_LINES) {
            if (!truncated) {
              truncated = true;
              event.sender.send("wincare:data", {
                runId,
                chunk: t("[... saida truncada para manter a interface responsiva ...]\n"),
              });
            }
            continue;
          }
          sentLines++;
          tail = line;
          event.sender.send("wincare:data", { runId, chunk: `${line}\n` });
        }
      };

      const scheduleFlush = () => {
        if (flushTimer) return;
        flushTimer = setTimeout(flush, 40);
      };

      const ingest = (chunk, final = false) => {
        if (chunk && chunk.length) {
          const incoming = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          raw = Buffer.concat([raw, incoming]);
        }

        if (!utf16Mode) {
          if (raw.length >= 2 && raw[0] === 0xff && raw[1] === 0xfe) utf16Mode = true;
          else if (looksLikeUtf16(raw)) utf16Mode = true;
        }

        if (!final && !utf16Mode && raw.length < 24) return;

        const decoded = decodeWindowsBuffer(raw, utf16Mode);
        if (decoded.length <= lastDecodedLen) return;
        pending += decoded.slice(lastDecodedLen);
        lastDecodedLen = decoded.length;
        if (!final) scheduleFlush();
      };

      child.stdout.on("data", ingest);
      child.stderr.on("data", ingest);
      child.on("error", (err) => finish(1, err.message));
      child.on("close", (code) => {
        if (flushTimer) clearTimeout(flushTimer);
        ingest(Buffer.alloc(0), true);
        flush();
        if (pending.trim() && sentLines < MAX_STREAM_LINES) {
          for (const line of linesFromCmdChunk(pending)) {
            tail = line;
            event.sender.send("wincare:data", { runId, chunk: `${line}\n` });
          }
        }
        finish(
          code ?? 0,
          code === 0
            ? tail.trim().split(/\r?\n/).filter(Boolean).pop() || t("Comando concluído com êxito.")
            : t("O comando terminou com o código {code}.", { code }),
        );
      });
    });
  } catch (error) {
    return {
      code: 1,
      result: error instanceof Error ? error.message : t("Falha ao executar o comando."),
    };
  }
}

ipcMain.handle("wincare:getLogPath", () => logger.getLogPaths());

ipcMain.handle("wincare:getAppVersion", () => updater.getAppVersion());

ipcMain.handle("wincare:checkForUpdate", async () => {
  try {
    return await updater.checkForUpdate();
  } catch (error) {
    logger.error("updater", "checkForUpdate", error instanceof Error ? error.message : error);
    return {
      ok: false,
      currentVersion: updater.getAppVersion(),
      latestVersion: "",
      updateAvailable: false,
      canAutoUpdate: false,
      packaged: updater.isReleaseBuild(),
      htmlUrl: `https://github.com/${updater.GITHUB_OWNER}/${updater.GITHUB_REPO}/releases`,
      reason: "failed",
      message: error instanceof Error ? error.message : t("Falha ao consultar o GitHub."),
    };
  }
});

ipcMain.handle("wincare:applyUpdate", async (event) => {
  const sendProgress = (payload) => {
    try {
      event.sender.send("wincare:updateProgress", payload);
    } catch {
      /* ignore */
    }
  };
  return updater.downloadAndApplyUpdate(sendProgress);
});

ipcMain.handle("wincare:openReleasePage", async () => {
  try {
    return await updater.openLatestReleasePage();
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : t("Não foi possível abrir a página."),
    };
  }
});

/** Opens a native Windows console/app (devmgmt.msc, regedit, ms-settings:, ...). */
ipcMain.handle("wincare:open", async (_e, target) => {
  if (target.startsWith("ms-settings:")) {
    await shell.openExternal(target);
    return { code: 0, result: t("Configurações abertas.") };
  }
  exec(`start "" ${target}`, { shell: "cmd.exe" });
  return { code: 0, result: t("{target} aberto.", { target }) };
});

ipcMain.handle("wincare:clearStorage", () => clearRendererStorage());

/* Idioma escolhido na tela (introdução ou Configurações): bandeja e notificações seguem. */
ipcMain.handle("wincare:setLocale", (_e, locale) => ({ ok: i18n.setLocale(locale) }));

/* Mantém a barra de título da janela no mesmo tema da interface. */
ipcMain.handle("wincare:setNativeTheme", (_e, theme) => {
  // "system": segue o Windows (modo "Igual ao Windows" da Aparência).
  nativeTheme.themeSource = theme === "light" || theme === "system" ? theme : "dark";
  const dark = nativeTheme.shouldUseDarkColors;
  const color = dark ? WINDOW_BG.dark : WINDOW_BG.light;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(color);
  saveWindowBackground(color);
});

registerNativeActions();

ipcMain.handle("wincare:isElevated", () => isWindowsAdmin());

ipcMain.handle("wincare:restartAsAdmin", async () => {
  if (process.platform !== "win32") return { ok: false, reason: "not-windows" };

  const already = await isWindowsAdmin();
  if (already) return { ok: true, reason: "already-elevated" };

  try {
    const { isReleaseBuild, exe, args, cwd } = resolveSelfLaunch();

    logger.log("admin", "Preparando elevação", {
      isPackaged: app.isPackaged,
      isReleaseBuild,
      exe,
      args,
    });

    await elevateProcess(exe, args, cwd, { delayMs: 1200 });
    setTimeout(() => app.quit(), 200);
    return { ok: true };
  } catch (error) {
    logger.error("admin", "Falha ao elevar", error instanceof Error ? error.message : error);
    return {
      ok: false,
      reason: error instanceof Error ? error.message : t("Falha ao solicitar administrador."),
    };
  }
});

/**
 * Eleva um processo no Windows (seguro com espaços no path, ex.: LAB ITEGAM).
 * 1) Gera um .cmd com paths absolutos entre aspas
 * 2) Eleva esse .cmd via Shell.Application (VBS) — evita ArgumentList quebrado
 * 3) O .cmd espera um pouco para a instância atual liberar o single-instance lock
 */
function elevateProcess(exePath, args, workingDirectory, options = {}) {
  const delaySec = Math.max(2, Math.ceil((options.delayMs || 800) / 1000) + 1);
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const batFile = path.join(os.tmpdir(), `wincare-elevate-${id}.cmd`);
  const vbsFile = path.join(os.tmpdir(), `wincare-elevate-${id}.vbs`);

  const quotedArgs = args.map((a) => `"${String(a).replace(/"/g, "")}"`).join(" ");
  const bat = [
    "@echo off",
    `ping -n ${delaySec} 127.0.0.1 >nul`,
    `cd /d "${workingDirectory}"`,
    `"${exePath}" ${quotedArgs}`.trim(),
    'del "%~f0" >nul 2>&1',
    "",
  ].join("\r\n");
  fs.writeFileSync(batFile, bat, "utf8");

  // ShellExecute runas — FileName é o .cmd; parâmetros vazios (paths já estão no .cmd).
  const vbs = [
    'Set sh = CreateObject("Shell.Application")',
    `sh.ShellExecute "${batFile.replace(/"/g, '""')}", "", "", "runas", 0`,
    "",
  ].join("\r\n");
  fs.writeFileSync(vbsFile, vbs, "utf8");

  logger.log("admin", "Elevando via UAC", { exe: exePath, args, batFile });

  return new Promise((resolve, reject) => {
    exec(`cscript //nologo "${vbsFile}"`, { windowsHide: true }, (err) => {
      try {
        fs.unlinkSync(vbsFile);
      } catch {
        /* ignore */
      }
      if (err) {
        try {
          fs.unlinkSync(batFile);
        } catch {
          /* ignore */
        }
        reject(err);
        return;
      }
      resolve();
    });
  });
}

const psJson = (script, timeoutMs = 20000) =>
  new Promise((resolve, reject) => {
    exec(
      `powershell -NoProfile -ExecutionPolicy Bypass -Command "${script.replace(/"/g, '\\"')}"`,
      { maxBuffer: 1024 * 1024 * 8, timeout: timeoutMs, windowsHide: true },
      (err, stdout) => (err ? reject(err) : resolve(JSON.parse(stdout || "null"))),
    );
  });

ipcMain.handle("wincare:optimizeMemory", async () => {
  try {
    const out = await optimizeMemory();
    if (out?.ok && out.freedMb > 0) {
      history.recordEvent({
        kind: "optimize",
        action: "memory",
        title: t("Memória otimizada"),
        detail: t("{toLocaleString} MB de RAM liberados", {
          toLocaleString: Math.round(out.freedMb).toLocaleString(intlLocale()),
        }),
      });
    }
    return out;
  } catch (error) {
    logger.error("memory", "optimizeMemory", error instanceof Error ? error.message : error);
    return {
      ok: false,
      reason: "failed",
      message: error instanceof Error ? error.message : t("Falha ao otimizar a memória."),
      freedMb: 0,
    };
  }
});

ipcMain.handle("wincare:systemInfo", async () => {
  const uptimeSec = os.uptime();
  const days = Math.floor(uptimeSec / 86400);
  const hours = String(Math.floor((uptimeSec % 86400) / 3600)).padStart(2, "0");
  const minutes = String(Math.floor((uptimeSec % 3600) / 60)).padStart(2, "0");

  let extra = {};
  try {
    extra =
      (await psJson(
        "$os = Get-CimInstance Win32_OperatingSystem; " +
          "$cpu = (Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average; " +
          "$def = try { (Get-MpComputerStatus).RealTimeProtectionEnabled } catch { $null }; " +
          "$hfDate = try { (Get-HotFix | Sort-Object InstalledOn -Descending | Select-Object -First 1).InstalledOn } catch { $null }; " +
          "$hf = if ($hfDate) { $hfDate.ToString('dd/MM/yyyy') } else { 'Desconhecida' }; " +
          "$hfIso = if ($hfDate) { $hfDate.ToString('yyyy-MM-dd') } else { $null }; " +
          "@{ osName = $os.Caption; build = $os.BuildNumber; cpu = [int]$cpu; " +
          "defender = $def; lastUpdate = $hf; lastUpdateAt = $hfIso } | ConvertTo-Json -Compress",
      )) || {};
  } catch {
    extra = {};
  }

  const totalMem = os.totalmem();
  const memoryUsage = Math.round(((totalMem - os.freemem()) / totalMem) * 100);
  const cDrive = readDriveSpace("C:\\");
  const diskUsage = cDrive?.usedPct ?? 0;
  const diskTotalGb = cDrive?.totalGb ?? 0;
  const cpuFromWmi = typeof extra.cpu === "number" ? extra.cpu : null;
  const cpuUsage = cpuFromWmi ?? 0;
  const health = Math.max(
    0,
    Math.round(100 - cpuUsage * 0.2 - memoryUsage * 0.2 - Math.max(0, diskUsage - 70) * 1.2),
  );

  const base = {
    hostname: os.hostname(),
    osName: extra.osName || `${os.type()} ${os.release()}`,
    build: extra.build || os.release(),
    cpuUsage,
    memoryUsage,
    memoryTotalGb: Math.round(totalMem / 1024 ** 3),
    diskUsage,
    diskTotalGb,
    // i18n-ignore-start: campos antigos em formato fixo (a tela lê uptimeSeconds/defenderOn/lastUpdateAt).
    uptime: `${days} dias, ${hours}:${minutes}`,
    defenderStatus:
      extra.defender === true
        ? "Ativo e atualizado"
        : extra.defender === false
          ? "Desativado"
          : "Desconhecido",
    lastUpdate: extra.lastUpdate || "Desconhecida",
    // i18n-ignore-end
    // A tela formata estes no idioma escolhido (src/lib/wincare/systemText.ts).
    uptimeSeconds: Math.round(uptimeSec),
    defenderOn: typeof extra.defender === "boolean" ? extra.defender : null,
    lastUpdateAt: /^\d{4}-\d{2}-\d{2}$/.test(extra.lastUpdateAt || "") ? extra.lastUpdateAt : null,
    health,
    simulated: false,
  };

  let info = base;
  try {
    info = await enrichSystemInfo(base, { cpuFromWmi });
  } catch (error) {
    logger.warn(
      "metrics",
      "Falha ao enriquecer métricas",
      error instanceof Error ? error.message : error,
    );
  }
  // Saúde ao longo do tempo (média por dia) para o "antes e depois" do Histórico.
  history.recordHealth(info.health);
  lastSystemInfo = { at: Date.now(), info };
  return info;
});

ipcMain.handle("wincare:disks", async () => {
  const letters = listFixedDriveLetters();
  // Modelo/tipo/status pela partição de cada letra (não pela ordem das listas).
  const drives = await readDrives();
  return drivesForLetters(letters, drives)
    .map((drive) => {
      const space = readDriveSpace(`${drive.letter}\\`);
      if (!space || space.totalGb <= 0) return null;
      return { ...drive, freeGb: space.freeGb, totalGb: space.totalGb };
    })
    .filter(Boolean);
});

/** Expande %WINDIR%, %LOCALAPPDATA% etc. */
function expandWindowsPath(p) {
  return String(p || "").replace(/%([^%]+)%/gi, (_, name) => {
    const value = process.env[name] || process.env[name.toUpperCase()];
    return value || `%${name}%`;
  });
}

function stripDisabledSuffix(filePath) {
  return String(filePath || "").replace(/\.disabled$/i, "");
}

function findNearbyExe(dir, exeName) {
  const direct = path.join(dir, exeName);
  if (fs.existsSync(direct)) return direct;
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const nested = path.join(dir, entry.name, exeName);
      if (fs.existsSync(nested)) return nested;
    }
  } catch {
    /* ignore */
  }
  return null;
}

/** Caminhos de .exe / .lnk a partir da linha de comando do registro. */
function extractIconCandidates(command) {
  const cmd = String(command || "").trim();
  const candidates = [];

  const processStart = cmd.match(/--processStart\s+"?([^\s"]+\.exe)/i);
  const quotedExe = cmd.match(/"([^"]+)\\([^"\\]+\.exe)"/i);
  if (processStart && quotedExe) {
    const nearby = findNearbyExe(quotedExe[1], processStart[1]);
    if (nearby) candidates.push(nearby);
  }

  for (const match of cmd.matchAll(/"([^"]+\.(?:exe|lnk|msc))"/gi)) {
    candidates.push(expandWindowsPath(match[1]));
  }

  const unquoted = cmd.match(/^([A-Za-z]:\\[^\s"]+\.(?:exe|lnk))/i);
  if (unquoted) candidates.push(expandWindowsPath(unquoted[1]));

  const envPath = cmd.match(/^(%[^%]+%\\[^\s"]+\.exe)/i);
  if (envPath) candidates.push(expandWindowsPath(envPath[1]));

  return [...new Set(candidates.filter(Boolean))];
}

function resolveLnkTargets(lnkPaths) {
  return new Promise((resolve) => {
    const unique = [...new Set(lnkPaths.filter((p) => p && fs.existsSync(p)))];
    if (!unique.length) {
      resolve(new Map());
      return;
    }
    const tmp = path.join(os.tmpdir(), `wincare-lnk-${Date.now()}.json`);
    try {
      fs.writeFileSync(tmp, JSON.stringify(unique), "utf8");
    } catch {
      resolve(new Map());
      return;
    }
    const ps = [
      "$ErrorActionPreference = 'SilentlyContinue'",
      `$paths = Get-Content -LiteralPath '${tmp.replace(/'/g, "''")}' -Raw | ConvertFrom-Json`,
      "$sh = New-Object -ComObject WScript.Shell",
      "$out = @()",
      "foreach ($p in @($paths)) {",
      "  $t = $sh.CreateShortcut([string]$p).TargetPath",
      "  if ($t) { $out += [ordered]@{ src = [string]$p; target = [string]$t } }",
      "}",
      ",@($out) | ConvertTo-Json -Compress -Depth 3",
    ].join("; ");
    execFile(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps],
      { windowsHide: true, timeout: 20000 },
      (err, stdout) => {
        try {
          fs.unlinkSync(tmp);
        } catch {
          /* ignore */
        }
        const map = new Map();
        if (!err && stdout) {
          try {
            const parsed = JSON.parse(String(stdout).trim() || "null");
            const rows = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
            for (const row of rows) {
              if (row?.src && row?.target) map.set(String(row.src), String(row.target));
            }
          } catch {
            /* ignore */
          }
        }
        resolve(map);
      },
    );
  });
}

async function attachStartupIcons(items) {
  const lnkPaths = [];
  for (const item of items) {
    if (item.location === "startup-folder") {
      const file = stripDisabledSuffix(item.command);
      if (/\.lnk$/i.test(file)) lnkPaths.push(file);
    }
    for (const candidate of extractIconCandidates(item.command)) {
      if (/\.lnk$/i.test(candidate)) lnkPaths.push(candidate);
    }
  }
  const lnkMap = await resolveLnkTargets(lnkPaths);

  const fileByItem = items.map((item) => {
    if (item.location === "startup-folder") {
      const file = stripDisabledSuffix(item.command);
      if (lnkMap.has(file) && fs.existsSync(lnkMap.get(file))) return lnkMap.get(file);
      if (file && fs.existsSync(file) && /\.exe$/i.test(file)) return file;
    }
    for (const candidate of extractIconCandidates(item.command)) {
      const resolved = lnkMap.get(candidate) || candidate;
      if (resolved && fs.existsSync(resolved)) return resolved;
    }
    return null;
  });

  const iconCache = new Map();
  const uniqueFiles = [...new Set(fileByItem.filter(Boolean))];
  await Promise.all(
    uniqueFiles.map(async (filePath) => {
      try {
        const image = await app.getFileIcon(filePath, { size: "normal" });
        iconCache.set(filePath, image && !image.isEmpty() ? image.toDataURL() : "");
      } catch {
        iconCache.set(filePath, "");
      }
    }),
  );

  return items.map((item, index) => {
    const filePath = fileByItem[index];
    const iconDataUrl = filePath ? iconCache.get(filePath) : "";
    return iconDataUrl ? { ...item, iconDataUrl } : item;
  });
}

function parseRegSzLines(stdout) {
  const rows = [];
  for (const line of String(stdout || "").split(/\r?\n/)) {
    const match = line.match(/^\s{4}(.+?)\s+REG_(?:SZ|EXPAND_SZ)\s+(.*)$/i);
    if (!match) continue;
    const name = match[1].trim();
    if (!name) continue;
    rows.push({ name, command: (match[2] || "").trim() });
  }
  return rows;
}

function regQueryValues(key) {
  return new Promise((resolve) => {
    exec(`reg query "${key}"`, { windowsHide: true, timeout: 10000 }, (err, stdout) => {
      if (err || !stdout) {
        resolve([]);
        return;
      }
      resolve(parseRegSzLines(stdout));
    });
  });
}

function exeStemFromCommand(command) {
  const text = String(command || "");
  const processStart = text.match(/--processStart\s+"?([^\s"]+\.exe)/i);
  if (processStart) return path.basename(processStart[1], ".exe");
  const names = [...text.matchAll(/([A-Za-z0-9_\-]+\.exe)/gi)].map((m) => m[1]);
  const prefer = names.filter((n) => !/^(update|updater|installer|unins000|setup)\.exe$/i.test(n));
  const pick = prefer.at(-1) || names.at(-1);
  return pick ? path.basename(pick, ".exe") : "";
}

function listStartupFolderItems() {
  const dir = getUserStartupDir();
  const items = [];
  try {
    if (!fs.existsSync(dir)) return items;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() && !entry.isSymbolicLink()) continue;
      const lower = entry.name.toLowerCase();
      if (lower === "desktop.ini" || lower === "thumbs.db") continue;
      const enabled = !lower.endsWith(".disabled");
      let display = entry.name;
      if (!enabled) display = display.slice(0, -".disabled".length);
      display = path.parse(display).name;
      if (!display) continue;
      items.push({
        id: `startup-folder:${entry.name}`,
        name: display,
        command: path.join(dir, entry.name),
        location: "startup-folder",
        enabled,
        requiresAdmin: false,
      });
    }
  } catch {
    /* ignore */
  }
  return items;
}

async function collectStartupItems() {
  const items = [];
  const seen = new Set();
  const push = (item) => {
    const name = String(item?.name || "").trim();
    const id = String(item?.id || "").trim();
    if (!name || !id || seen.has(id)) return;
    seen.add(id);
    items.push({ ...item, name, id });
  };

  const runKeys = [
    ["HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run", "hkcu-run", false],
    ["HKCU\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run", "hkcu-run", false],
    ["HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Run", "hklm-run", true],
    ["HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run", "hklm-run", true],
  ];

  for (const [key, location, requiresAdmin] of runKeys) {
    const rows = await regQueryValues(key);
    for (const row of rows) {
      push({
        id: `${location}:${row.name}`,
        name: row.name,
        command: row.command,
        location,
        enabled: true,
        requiresAdmin,
      });
    }
  }

  for (const item of listStartupFolderItems()) push(item);

  const disabled = await regQueryValues("HKCU\\Software\\WinCare\\DisabledStartup");
  for (const row of disabled) {
    const sep = row.command.indexOf("||");
    const loc = sep >= 0 ? row.command.slice(0, sep) : "hkcu-run";
    const cmd = sep >= 0 ? row.command.slice(sep + 2) : row.command;
    const location = loc === "hklm-run" || loc === "startup-folder" ? loc : "hkcu-run";
    push({
      id: `${location}:${row.name}`,
      name: row.name,
      command: cmd,
      location,
      enabled: false,
      requiresAdmin: location === "hklm-run",
    });
  }

  return items;
}

async function enrichStartupProcesses(items) {
  try {
    const rows = await psJson(
      "Get-Process | Where-Object { $_.ProcessName -and $_.ProcessName -ne 'Idle' -and $_.ProcessName -ne 'System' } | Group-Object ProcessName | ForEach-Object { [ordered]@{ name = $_.Name; memMb = [int][math]::Round((($_.Group | Measure-Object WorkingSet64 -Sum).Sum)/1MB); count = $_.Count } } | ConvertTo-Json -Compress",
      20000,
    );
    const list = Array.isArray(rows) ? rows : rows ? [rows] : [];
    const cache = new Map();
    for (const row of list) {
      const name = String(row.name || "");
      if (!name) continue;
      cache.set(name.toLowerCase(), {
        memMb: Number(row.memMb) || 0,
        count: Number(row.count) || 0,
      });
    }
    return items.map((item) => {
      const stem = exeStemFromCommand(item.command) || item.name;
      const hit =
        cache.get(String(stem).toLowerCase()) || cache.get(String(item.name).toLowerCase());
      return {
        ...item,
        processName: stem || undefined,
        running: !!hit,
        memMb: hit?.memMb || 0,
        processCount: hit?.count || 0,
      };
    });
  } catch {
    return items.map((item) => ({
      ...item,
      processName: exeStemFromCommand(item.command) || item.name,
      running: false,
      memMb: 0,
      processCount: 0,
    }));
  }
}

/** Lista programas de inicialização (Run HKCU/HKLM + pasta Startup + desabilitados pelo WinCare). */
ipcMain.handle("wincare:listStartup", async () => {
  if (process.platform !== "win32") return [];
  try {
    const collected = await collectStartupItems();
    const mapped = await enrichStartupProcesses(collected);
    try {
      return await attachStartupIcons(mapped);
    } catch (iconError) {
      logger.warn(
        "startup",
        "Ícones da inicialização indisponíveis",
        iconError instanceof Error ? iconError.message : iconError,
      );
      return mapped;
    }
  } catch (error) {
    logger.error("startup", "listStartup falhou", error instanceof Error ? error.message : error);
    return [];
  }
});

function getUserStartupDir() {
  return path.join(
    process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"),
    "Microsoft",
    "Windows",
    "Start Menu",
    "Programs",
    "Startup",
  );
}

/** Resolve caminho do item da pasta Inicializar (nome do arquivo ou caminho absoluto legado). */
function resolveStartupFolderPath(raw) {
  const value = String(raw || "").trim();
  if (!value) return null;
  if (/^[A-Za-z]:[\\/]/.test(value) || value.includes("/") || value.includes("\\")) {
    return value;
  }
  return path.join(getUserStartupDir(), value);
}

function regQueryValue(key, name) {
  return new Promise((resolve) => {
    exec(
      `reg query "${key}" /v "${name.replace(/"/g, "")}"`,
      { windowsHide: true, timeout: 8000 },
      (err, stdout) => {
        if (err) {
          resolve(null);
          return;
        }
        const lines = String(stdout || "")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        for (const line of lines) {
          const m = line.match(/^(\S+)\s+REG_\w+\s+(.*)$/i);
          if (m && m[1].toLowerCase() === name.toLowerCase()) {
            resolve(m[2]);
            return;
          }
        }
        resolve(null);
      },
    );
  });
}

function regSetValue(key, name, value) {
  return new Promise((resolve, reject) => {
    const safeName = String(name).replace(/"/g, "");
    const safeValue = String(value).replace(/"/g, '\\"');
    exec(
      `reg add "${key}" /v "${safeName}" /t REG_SZ /d "${safeValue}" /f`,
      { windowsHide: true, timeout: 8000 },
      (err) => (err ? reject(err) : resolve()),
    );
  });
}

function regDeleteValue(key, name) {
  return new Promise((resolve) => {
    const safeName = String(name).replace(/"/g, "");
    exec(`reg delete "${key}" /v "${safeName}" /f`, { windowsHide: true, timeout: 8000 }, () =>
      resolve(),
    );
  });
}

function ensureRegKey(key) {
  return new Promise((resolve) => {
    exec(`reg add "${key}" /f`, { windowsHide: true, timeout: 8000 }, () => resolve());
  });
}

/** Ativa/desativa item de inicialização (HKCU e pasta Startup) em Node — sem PowerShell. */
/** Nome legível de um item de inicialização a partir do id ("hkcu-run:Discord" → "Discord"). */
function startupDisplayName(id) {
  const raw = String(id || "").replace(/^(hkcu-run|hklm-run|startup-folder):/, "");
  return (
    path.win32
      .basename(raw)
      .replace(/\.disabled$/i, "")
      .replace(/\.lnk$/i, "") || t("Programa")
  );
}

ipcMain.handle("wincare:setStartupEnabled", async (_e, payload) => {
  const out = await setStartupEnabled(payload || {});
  if (out?.ok) {
    const name = startupDisplayName(payload?.id);
    history.recordEvent({
      kind: "optimize",
      action: payload?.enabled ? "startup-enable" : "startup-disable",
      subject: name,
      title: payload?.enabled
        ? t("{name} voltou a abrir com o Windows", { name })
        : t("{name} não abre mais com o Windows", { name }),
    });
  }
  return out;
});

async function setStartupEnabled({ id, enabled }) {
  if (process.platform !== "win32") return { ok: false, reason: "not-windows" };
  try {
    const safeId = String(id || "");
    const wantEnabled = !!enabled;

    if (safeId.startsWith("startup-folder:")) {
      const raw = safeId.slice("startup-folder:".length);
      const target = resolveStartupFolderPath(raw);
      if (!target) return { ok: false, reason: t("Caminho de inicializacao invalido.") };

      const asDisabled = target.toLowerCase().endsWith(".disabled") ? target : `${target}.disabled`;
      const asEnabled = target.toLowerCase().endsWith(".disabled")
        ? target.slice(0, -".disabled".length)
        : target;

      if (wantEnabled) {
        const src = fs.existsSync(asDisabled)
          ? asDisabled
          : fs.existsSync(target) && target.toLowerCase().endsWith(".disabled")
            ? target
            : null;
        if (!src) {
          if (fs.existsSync(asEnabled)) return { ok: true };
          return { ok: false, reason: t("Arquivo de inicializacao nao encontrado.") };
        }
        fs.renameSync(src, asEnabled);
        return { ok: true };
      }

      const src = fs.existsSync(asEnabled)
        ? asEnabled
        : fs.existsSync(target) && !target.toLowerCase().endsWith(".disabled")
          ? target
          : null;
      if (!src) {
        if (fs.existsSync(asDisabled)) return { ok: true };
        return { ok: false, reason: t("Arquivo de inicializacao nao encontrado.") };
      }
      fs.renameSync(src, `${src}.disabled`);
      return { ok: true };
    }

    if (safeId.startsWith("hklm-run:")) {
      return {
        ok: false,
        reason: t("Itens do sistema (HKLM) exigem administrador. Use Executar como admin."),
      };
    }

    if (!safeId.startsWith("hkcu-run:")) {
      return { ok: false, reason: t("Tipo de item nao suportado.") };
    }

    const name = safeId.slice("hkcu-run:".length);
    if (!name || /[\\/]/.test(name)) {
      return { ok: false, reason: t("Nome de item invalido.") };
    }

    const runKey = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
    const disabledKey = "HKCU\\Software\\WinCare\\DisabledStartup";
    await ensureRegKey("HKCU\\Software\\WinCare");
    await ensureRegKey(disabledKey);

    if (wantEnabled) {
      const saved = await regQueryValue(disabledKey, name);
      if (!saved) {
        return { ok: false, reason: t("Nao ha valor salvo para reativar este item.") };
      }
      const cmd = saved.includes("||") ? saved.split("||").slice(1).join("||") : saved;
      await regSetValue(runKey, name, cmd);
      await regDeleteValue(disabledKey, name);
      return { ok: true };
    }

    const current = await regQueryValue(runKey, name);
    if (!current) {
      return { ok: false, reason: t("Item ja nao esta na inicializacao do usuario.") };
    }
    await regSetValue(disabledKey, name, `hkcu-run||${current}`);
    await regDeleteValue(runKey, name);
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : t("Falha ao alterar inicializacao."),
    };
  }
}

/** Processos com maior uso de CPU/memoria (amostra). */
/** Processos que mais usam CPU (% real entre leituras) e memória; também libera "Encerrar". */
ipcMain.handle("wincare:topProcesses", async () => {
  try {
    return await listProcesses();
  } catch {
    return [];
  }
});

/** Mede pastas que costumam ocupam espaço (C:) — timeouts curtos por pasta. */
ipcMain.handle("wincare:diskUsage", async () => {
  if (process.platform !== "win32") return [];
  try {
    const rows = await psFileJson(
      `
$ErrorActionPreference = 'SilentlyContinue'

function Get-DirSize([string]$path) {
  if (-not $path) { return 0 }
  if (-not (Test-Path -LiteralPath $path)) { return 0 }
  $sum = 0L
  try {
    Get-ChildItem -LiteralPath $path -Force -Recurse -File -ErrorAction SilentlyContinue |
      ForEach-Object { $sum += $_.Length }
  } catch {}
  return [double]$sum
}

$targets = @(
  @{ id = 'temp-user'; label = 'Temporários do usuário'; path = $env:TEMP; clearable = $true; hint = '%TEMP%' },
  @{ id = 'temp-win'; label = 'Temp do Windows'; path = (Join-Path $env:WINDIR 'Temp'); clearable = $true; hint = 'C:\\Windows\\Temp' },
  @{ id = 'downloads'; label = 'Downloads'; path = (Join-Path $env:USERPROFILE 'Downloads'); clearable = $false; hint = 'Revise manualmente antes de apagar' },
  @{ id = 'recycle'; label = 'Lixeira'; path = 'RecycleBin'; clearable = $true; hint = 'Itens na Lixeira' },
  @{ id = 'inet-cache'; label = 'Cache do Internet Explorer/Edge legado'; path = (Join-Path $env:LOCALAPPDATA 'Microsoft\\Windows\\INetCache'); clearable = $true },
  @{ id = 'thumb-cache'; label = 'Cache de miniaturas'; path = (Join-Path $env:LOCALAPPDATA 'Microsoft\\Windows\\Explorer'); clearable = $false; hint = 'Use Limpar cache do Windows na aba Limpeza' },
  @{ id = 'wu-download'; label = 'Download do Windows Update'; path = (Join-Path $env:WINDIR 'SoftwareDistribution\\Download'); clearable = $false; hint = 'Use Limpar cache do Windows Update' }
)

$result = @()
foreach ($t in $targets) {
  $size = 0
  if ($t.id -eq 'recycle') {
    try {
      $shell = New-Object -ComObject Shell.Application
      $ns = $shell.NameSpace(0xA)
      if ($ns) { foreach ($i in $ns.Items()) { $size += [double]$i.Size } }
    } catch { $size = 0 }
  } else {
    $size = Get-DirSize $t.path
  }
  $result += [ordered]@{
    id = $t.id
    label = $t.label
    path = $t.path
    sizeBytes = [double]$size
    clearable = [bool]$t.clearable
    hint = $t.hint
  }
}

,@($result) | ConvertTo-Json -Compress -Depth 4
`,
      120000,
    );
    const list = Array.isArray(rows) ? rows : rows ? [rows] : [];
    return list;
  } catch (error) {
    logger.error("disk", "diskUsage falhou", error instanceof Error ? error.message : error);
    return [];
  }
});

const CLEARABLE_FOLDERS = new Set(["temp-user", "temp-win", "recycle", "inet-cache"]);
const DISK_FOLDER_TITLES = {
  get "temp-user"() {
    return t("Temporários do usuário limpos");
  },
  get "temp-win"() {
    return t("Temporários do Windows limpos");
  },
  get recycle() {
    return t("Lixeira esvaziada");
  },
  get "inet-cache"() {
    return t("Cache de internet limpo");
  },
};

ipcMain.handle("wincare:clearDiskFolder", async (_e, { id }) => {
  if (process.platform !== "win32") return { ok: false, reason: "not-windows" };
  const folderId = String(id || "");
  if (!CLEARABLE_FOLDERS.has(folderId)) {
    return { ok: false, reason: t("Esta pasta não pode ser limpa automaticamente.") };
  }
  try {
    const result = await psFileJson(
      `
$ErrorActionPreference = 'SilentlyContinue'
$id = ${JSON.stringify(folderId)}
$freed = 0

function Clear-Dir([string]$path) {
  if (-not (Test-Path -LiteralPath $path)) { return 0 }
  $before = 0L
  Get-ChildItem -LiteralPath $path -Force -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object { $before += $_.Length }
  Get-ChildItem -LiteralPath $path -Force -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
  return [double]$before
}

switch ($id) {
  'temp-user' { $freed = Clear-Dir $env:TEMP }
  'temp-win' { $freed = Clear-Dir (Join-Path $env:WINDIR 'Temp') }
  'inet-cache' { $freed = Clear-Dir (Join-Path $env:LOCALAPPDATA 'Microsoft\\Windows\\INetCache') }
  'recycle' {
    try { Clear-RecycleBin -Force -ErrorAction Stop; $freed = 1 } catch { $freed = 0 }
  }
}

@{ ok = $true; freedBytes = [double]$freed } | ConvertTo-Json -Compress
`,
      90000,
    );
    const out = result && typeof result === "object" ? result : { ok: true, freedBytes: 0 };
    if (out.ok) {
      history.recordEvent({
        kind: "cleanup",
        action: `folder-${folderId}`,
        title: DISK_FOLDER_TITLES[folderId],
        // A Lixeira não informa o tamanho aqui (o script devolve 1 quando esvaziou).
        freedBytes: folderId === "recycle" ? undefined : out.freedBytes,
      });
    }
    return out;
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : t("Falha ao limpar pasta."),
    };
  }
});

const POWER_GUIDS = {
  battery: "a1841308-3541-4fab-bc81-f71556f20b4a",
  balanced: "381b4222-f694-41f0-9685-ff5bb260df2e",
  gaming: "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c",
  work: "381b4222-f694-41f0-9685-ff5bb260df2e",
};

function runPowerCfg(args, timeoutMs = 12000) {
  return new Promise((resolve) => {
    execFile(
      "powercfg.exe",
      args,
      { windowsHide: true, timeout: timeoutMs, encoding: "buffer" },
      (err, stdout) => {
        if (err && !stdout) {
          resolve("");
          return;
        }
        resolve(decodeWindowsBuffer(stdout));
      },
    );
  });
}

function parsePowerPlans(text) {
  const plans = [];
  const re =
    /(\*)?\s*([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\s+\(([^)]+)\)/g;
  let m;
  while ((m = re.exec(String(text || "")))) {
    plans.push({
      guid: m[2].toLowerCase(),
      name: m[3].trim(),
      active: !!m[1],
    });
  }
  return plans;
}

ipcMain.handle("wincare:powerPlan", async (_e, payload = {}) => {
  if (process.platform !== "win32") {
    return { ok: false, reason: "not-windows", plans: [], active: null };
  }
  const action = payload.action || "list";
  const profile = payload.profile;

  if (action === "set" && profile && POWER_GUIDS[profile]) {
    let guid = POWER_GUIDS[profile];
    let out = await runPowerCfg(["/setactive", guid]);
    if (/does not exist|não existe|not exist/i.test(out) && profile === "gaming") {
      await runPowerCfg(["-duplicatescheme", guid]);
      out = await runPowerCfg(["/setactive", guid]);
    }
  }

  const listed = await runPowerCfg(["/list"]);
  const plans = parsePowerPlans(listed);
  const active = plans.find((p) => p.active) || null;
  return { ok: true, plans, active };
});

/* Bateria: saúde, ciclos e histórico do `powercfg /batteryreport`, mais o estado de energia agora. */
ipcMain.handle("wincare:batteryReport", async () => {
  if (process.platform !== "win32") {
    return { ok: false, reason: "not-windows", hasBattery: false, batteries: [], history: [] };
  }
  try {
    // Desktop: a consulta CIM basta; o relatório só é gerado quando há bateria.
    if ((await countBatteries()) === 0) {
      return { ok: true, hasBattery: false, batteries: [], history: [] };
    }
    const report = await readBatteryReport();
    if (!report.hasBattery) return report;
    const plans = parsePowerPlans(await runPowerCfg(["/list"]));
    const active = plans.find((p) => p.active) || null;
    return {
      ...report,
      onBattery: powerMonitor.isOnBatteryPower(),
      activePlan: active ? { guid: active.guid, name: active.name } : null,
    };
  } catch (error) {
    logger.error("battery", "batteryReport falhou", error instanceof Error ? error.message : error);
    return {
      ok: false,
      reason: error instanceof Error ? error.message : t("Falha ao ler a bateria."),
      hasBattery: false,
      batteries: [],
      history: [],
    };
  }
});

/* Relatório completo do Windows (HTML) na pasta de dados do app, aberto no navegador padrão. */
ipcMain.handle("wincare:openBatteryReport", async () => {
  try {
    const file = await writeFullBatteryReport(path.join(app.getPath("userData"), "reports"));
    const error = await shell.openPath(file);
    return error ? { ok: false, reason: error } : { ok: true, path: file };
  } catch (error) {
    logger.error(
      "battery",
      "openBatteryReport falhou",
      error instanceof Error ? error.message : error,
    );
    return {
      ok: false,
      reason: error instanceof Error ? error.message : t("Falha ao gerar o relatório."),
    };
  }
});

function collectStorageIntel() {
  const home = os.homedir();
  const roots = ["Downloads", "Documents", "Desktop", "Videos", "Pictures", "Music"]
    .map((name) => path.join(home, name))
    .filter((dir) => {
      try {
        return fs.existsSync(dir);
      } catch {
        return false;
      }
    });

  const skipDir = /^(node_modules|\.git|\.svn|AppData|Windows)$/i;
  const files = [];
  let visited = 0;
  const maxVisited = 10000;

  const walk = (dir, depth) => {
    if (visited >= maxVisited || depth > 7) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (visited >= maxVisited) return;
      visited++;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (skipDir.test(ent.name) || ent.name.startsWith(".")) continue;
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        try {
          const st = fs.statSync(full);
          if (st.size >= 8 * 1024 * 1024) {
            files.push({ path: full, name: ent.name, sizeBytes: st.size });
          }
        } catch {
          /* ignore locked files */
        }
      }
    }
  };

  for (const root of roots) walk(root, 0);
  files.sort((a, b) => b.sizeBytes - a.sizeBytes);

  const groups = new Map();
  for (const file of files) {
    const key = `${file.sizeBytes}|${file.name.toLowerCase()}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(file.path);
  }

  const duplicates = [];
  for (const [key, paths] of groups) {
    if (paths.length < 2) continue;
    const sizeBytes = Number(key.split("|")[0]);
    duplicates.push({
      name: path.basename(paths[0]),
      sizeBytes,
      paths: paths.slice(0, 6),
    });
    if (duplicates.length >= 12) break;
  }

  return {
    at: Date.now(),
    visited,
    largeFiles: files.slice(0, 25),
    duplicates,
  };
}

ipcMain.handle("wincare:storageIntel", async () => {
  if (process.platform !== "win32") {
    return { at: Date.now(), visited: 0, largeFiles: [], duplicates: [] };
  }
  try {
    return collectStorageIntel();
  } catch (error) {
    logger.error("disk", "storageIntel falhou", error instanceof Error ? error.message : error);
    return { at: Date.now(), visited: 0, largeFiles: [], duplicates: [] };
  }
});

/** Tipo do arquivo pela extensão do nome sugerido (relatório em .txt, histórico em .csv/.json). */
const SAVE_FILTERS = {
  txt: {
    get name() {
      return t("Texto");
    },
    extensions: ["txt"],
  },
  csv: {
    get name() {
      return t("Planilha CSV");
    },
    extensions: ["csv"],
  },
  json: { name: "JSON", extensions: ["json"] },
};

ipcMain.handle("wincare:saveTextFile", async (_e, { content, defaultName, title }) => {
  const win = BrowserWindow.getFocusedWindow() || mainWindow;
  const name = String(
    defaultName || `WinCare-relatorio-${new Date().toISOString().slice(0, 10)}.txt`,
  );
  const ext = path.extname(name).slice(1).toLowerCase();
  const result = await dialog.showSaveDialog(win || undefined, {
    title: typeof title === "string" && title ? title.slice(0, 120) : t("Salvar relatório WinCare"),
    defaultPath: name,
    filters: [SAVE_FILTERS[ext] || SAVE_FILTERS.txt, { name: t("Todos"), extensions: ["*"] }],
  });
  if (result.canceled || !result.filePath) return { ok: false, reason: "cancelled" };
  try {
    fs.writeFileSync(result.filePath, String(content ?? ""), "utf8");
    return { ok: true, path: result.filePath };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : t("Falha ao salvar arquivo."),
    };
  }
});
