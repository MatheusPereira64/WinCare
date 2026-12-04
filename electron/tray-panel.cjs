/*
 * Painel da bandeja: janela pequena ao lado do relógio, aberta com um clique
 * no ícone do WinCare. Mostra saúde, disco, memória, energia, CPU, rede e
 * Bluetooth; um segundo cartão (à esquerda) abre o detalhe de cada item.
 *
 * É a mesma interface (rota #/painel) numa janela sem moldura e transparente;
 * os dados vêm das mesmas chamadas do app. Some ao perder o foco.
 *
 * Memória: o painel é um processo de interface (~70 MB medidos). Antes ele era
 * criado 4 s depois de abrir o app e ficava o dia todo, mesmo sem ninguém
 * clicar. Agora é criado quando o mouse passa sobre o ícone (o clique já o
 * encontra carregado) e sai da memória depois de 10 min escondido.
 */
const path = require("path");
const { BrowserWindow, ipcMain, screen } = require("electron");

const logger = require("./logger.cjs");
const { getLocale } = require("./i18n.cjs");
const { createIdleRelease, releaseDelayMs } = require("./idle-release.cjs");

const CARD_WIDTH = 392;
const GAP = 14;
const MARGIN = 12;
const MAX_HEIGHT = 720;

let panel = null;
let expanded = false;
let anchor = null;
let hiddenAt = 0;
let deps = null;
/** A página do painel já desenhou (mostrar antes disso pisca um quadro vazio). */
let ready = false;
let showWhenReady = false;

const release = createIdleRelease({
  delayMs: releaseDelayMs(),
  canRelease: () => !!panel && !panel.isDestroyed() && !panel.isVisible(),
  release: () => {
    logger.log("panel", "Painel escondido liberado da memória");
    panel.destroy();
  },
});

function computeBounds() {
  const point = anchor ? { x: anchor.x, y: anchor.y } : screen.getCursorScreenPoint();
  const { workArea } = screen.getDisplayNearestPoint(point);
  const width = expanded ? CARD_WIDTH * 2 + GAP : CARD_WIDTH;
  const height = Math.min(MAX_HEIGHT, workArea.height - MARGIN * 2);
  // Barra de tarefas embaixo/à direita (padrão): canto inferior direito da área útil.
  const x = Math.round(workArea.x + workArea.width - width - MARGIN);
  const y = Math.round(workArea.y + workArea.height - height - MARGIN);
  return { x, y, width, height };
}

function createPanel() {
  ready = false;
  panel = new BrowserWindow({
    ...computeBounds(),
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    title: "WinCare",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: true,
      additionalArguments: [`--wincare-locale=${getLocale()}`],
    },
  });
  panel.setAlwaysOnTop(true, "pop-up-menu");
  panel.on("blur", () => {
    if (process.env.WINCARE_DEVTOOLS === "1") return;
    hidePanel();
  });
  panel.on("closed", () => {
    panel = null;
    ready = false;
    showWhenReady = false;
    release.dispose();
  });
  panel.once("ready-to-show", () => {
    ready = true;
    if (showWhenReady) {
      showWhenReady = false;
      revealPanel();
    }
  });
  panel.webContents.on("before-input-event", (event, input) => {
    if (input.type === "keyDown" && input.key === "Escape") {
      event.preventDefault();
      if (expanded) setExpanded(false);
      else hidePanel();
    }
  });
  panel.loadURL("app://wincare/index.html#/painel");
}

function hidePanel() {
  showWhenReady = false;
  if (!panel || panel.isDestroyed() || !panel.isVisible()) return;
  hiddenAt = Date.now();
  panel.hide();
  panel.webContents.send("wincare:panelVisibility", false);
  release.onHidden();
}

function revealPanel() {
  if (!panel || panel.isDestroyed()) return;
  panel.setBounds(computeBounds());
  panel.show();
  panel.focus();
  panel.webContents.send("wincare:panelVisibility", true);
}

function showPanel(trayBounds) {
  anchor = trayBounds && trayBounds.width ? trayBounds : null;
  if (!panel || panel.isDestroyed()) createPanel();
  release.onShown();
  expanded = false;
  if (ready) revealPanel();
  else showWhenReady = true;
}

/** Mouse sobre o ícone da bandeja: cria o painel escondido para o clique abrir na hora. */
function preparePanel() {
  if (panel && !panel.isDestroyed()) return;
  try {
    createPanel();
    // Criado e nunca aberto também sai da memória depois do tempo.
    release.onHidden();
  } catch (error) {
    logger.warn("panel", "Preparar painel", error instanceof Error ? error.message : error);
  }
}

/** Clique no ícone: abre ou fecha (o clique que tirou o foco já escondeu). */
function togglePanel(trayBounds) {
  if (panel && !panel.isDestroyed() && (panel.isVisible() || showWhenReady)) {
    hidePanel();
    return;
  }
  // O próprio clique no ícone tira o foco do painel: não reabrir no mesmo clique.
  if (Date.now() - hiddenAt < 250) return;
  showPanel(trayBounds);
}

function setExpanded(value) {
  expanded = !!value;
  if (panel && !panel.isDestroyed()) panel.setBounds(computeBounds());
  return { ok: true, expanded };
}

function initTrayPanel(options) {
  deps = options;
  ipcMain.handle("wincare:panelExpand", (_e, payload) => setExpanded(payload?.expanded));
  ipcMain.handle("wincare:panelClose", () => {
    hidePanel();
    return { ok: true };
  });
  ipcMain.handle("wincare:panelOpenApp", (_e, payload) => {
    hidePanel();
    deps.openApp({ to: payload?.to });
    return { ok: true };
  });
}

function disposeTrayPanel() {
  release.dispose();
  if (panel && !panel.isDestroyed()) panel.destroy();
  panel = null;
}

module.exports = { disposeTrayPanel, hidePanel, initTrayPanel, preparePanel, togglePanel };
