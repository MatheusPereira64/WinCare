const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { EventEmitter } = require("node:events");

/** BrowserWindow falso: registra criação, mostrar e destruir. */
const windows = [];
class FakeWindow extends EventEmitter {
  constructor() {
    super();
    this.visible = false;
    this.destroyed = false;
    this.webContents = Object.assign(new EventEmitter(), { send() {} });
    windows.push(this);
  }
  setAlwaysOnTop() {}
  setBounds() {}
  loadURL() {}
  show() {
    this.visible = true;
  }
  hide() {
    this.visible = false;
  }
  focus() {}
  isVisible() {
    return this.visible;
  }
  isDestroyed() {
    return this.destroyed;
  }
  destroy() {
    this.destroyed = true;
    this.emit("closed");
  }
}
const handlers = new Map();
const electron = {
  BrowserWindow: FakeWindow,
  ipcMain: { handle: (c, fn) => handlers.set(c, fn) },
  screen: {
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }),
  },
};
const originalLoad = Module._load;
Module._load = function load(request, ...rest) {
  return request === "electron" ? electron : originalLoad.call(this, request, ...rest);
};
test.after(() => {
  Module._load = originalLoad;
});

test("painel da bandeja: só nasce com o mouse no ícone e sai da memória 10 min depois de esconder", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const panel = require("../tray-panel.cjs");
  panel.initTrayPanel({ openApp() {} });
  t.mock.timers.tick(60_000);
  assert.equal(windows.length, 0, "nada é pré-carregado ao abrir o app");

  panel.preparePanel(); // mouse sobre o ícone
  panel.preparePanel(); // movimentos seguintes não criam outra janela
  assert.equal(windows.length, 1);
  const win = windows[0];

  panel.togglePanel({ x: 1800, y: 1040, width: 24, height: 24 }); // clique antes de carregar
  assert.equal(win.visible, false, "espera a página desenhar");
  win.emit("ready-to-show");
  assert.equal(win.visible, true);

  win.emit("blur"); // clicou fora: esconde
  assert.equal(win.visible, false);
  t.mock.timers.tick(9 * 60_000);
  assert.equal(win.destroyed, false);
  t.mock.timers.tick(300); // passou 250 ms do clique que escondeu
  panel.togglePanel({ x: 1800, y: 1040, width: 24, height: 24 }); // reabre antes dos 10 min
  assert.equal(win.visible, true);
  assert.equal(windows.length, 1, "reaproveita a janela carregada");
  win.emit("blur");
  t.mock.timers.tick(10 * 60_000);
  assert.equal(win.destroyed, true, "10 min escondido: liberado");

  // Preparado e nunca aberto também sai.
  panel.preparePanel();
  const second = windows[1];
  t.mock.timers.tick(10 * 60_000);
  assert.equal(second.destroyed, true);

  // Clique direto (sem passar o mouse antes) ainda abre.
  panel.togglePanel({ x: 1800, y: 1040, width: 24, height: 24 });
  windows[2].emit("ready-to-show");
  assert.equal(windows[2].visible, true);
  panel.disposeTrayPanel();
  t.mock.timers.reset();
});
