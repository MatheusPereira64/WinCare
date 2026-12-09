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
 *
 * Tamanho: o usuário pode diminuir o painel (arrastando a borda de cima ou da
 * esquerda, pelo botão "compacto" ou pelas setas do teclado). Vai do mínimo
 * até o tamanho padrão e fica guardado em panel.json, na pasta de dados.
 */
const fs = require("fs");
const path = require("path");
const { BrowserWindow, ipcMain, screen } = require("electron");

const logger = require("./logger.cjs");
const { getLocale } = require("./i18n.cjs");
const { createIdleRelease, releaseDelayMs } = require("./idle-release.cjs");

const CARD_WIDTH = 392;
const GAP = 14;
const MARGIN = 12;
const MAX_HEIGHT = 720;
const MIN_WIDTH = 300;
const MIN_HEIGHT = 320;

let panel = null;
let expanded = false;
let anchor = null;
let hiddenAt = 0;
let deps = null;
/** Tamanho escolhido pelo usuário (largura do cartão e altura), ou null = padrão. */
let size = null;
let sizeFile = null;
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

/** Pedido da tela → tamanho válido (do mínimo ao padrão); qualquer outra coisa = padrão. */
function clampPanelSize(request) {
  const width = Number(request?.width);
  const height = Number(request?.height);
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  return {
    width: Math.round(Math.min(CARD_WIDTH, Math.max(MIN_WIDTH, width))),
    height: Math.round(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, height))),
  };
}

function loadSize() {
  if (!sizeFile) return;
  try {
    size = clampPanelSize(JSON.parse(fs.readFileSync(sizeFile, "utf8")));
  } catch {
    size = null;
  }
}

function saveSize() {
  if (!sizeFile) return;
  try {
    if (size) fs.writeFileSync(sizeFile, JSON.stringify(size));
    else fs.rmSync(sizeFile, { force: true });
  } catch (error) {
    logger.warn("panel", "Salvar tamanho", error instanceof Error ? error.message : error);
  }
}

function computeBounds() {
  const point = anchor ? { x: anchor.x, y: anchor.y } : screen.getCursorScreenPoint();
  const { workArea } = screen.getDisplayNearestPoint(point);
  const card = size?.width ?? CARD_WIDTH;
  const width = expanded ? card * 2 + GAP : card;
  const height = Math.min(size?.height ?? MAX_HEIGHT, workArea.height - MARGIN * 2);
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

/** Novo tamanho (null volta ao padrão); devolve o que valeu. */
function setSize(request) {
  size = clampPanelSize(request);
  saveSize();
  const bounds = computeBounds();
  if (panel && !panel.isDestroyed()) panel.setBounds(bounds);
  return { ok: true, width: size?.width ?? CARD_WIDTH, height: bounds.height };
}

function initTrayPanel(options) {
  deps = options;
  sizeFile = options?.dataDir ? path.join(options.dataDir, "panel.json") : null;
  loadSize();
  ipcMain.handle("wincare:panelResize", (_e, payload) => setSize(payload));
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

module.exports = {
  clampPanelSize,
  disposeTrayPanel,
  hidePanel,
  initTrayPanel,
  preparePanel,
  togglePanel,
};
