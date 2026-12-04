/*
 * Orçamento do monitor em segundo plano (bandeja, janela fechada): quantos
 * processos externos ele abre por hora. Medido antes da otimização: 88/h em PC
 * sem sensor de GPU e 68/h com NVIDIA (20 deles compilando C# com Add-Type).
 * Roda o background.cjs de verdade com Electron e child_process falsos e um
 * relógio simulado.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const cp = require("node:child_process");

const realPlatform = process.platform;
Object.defineProperty(process, "platform", { value: "win32" });
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "wincare-budget-"));

let scenario = { gpu: "none", cpuTemp: null, wuCpuSeconds: null };
let spawns = [];

function kindOf(text) {
  if (/nvidia-smi/.test(text)) return "nvidia-smi";
  if (/reg(\.exe)? /.test(text)) return "reg";
  const file = text.match(/-File "?([^"\s]+\.ps1)/);
  const body = file && fs.existsSync(file[1]) ? fs.readFileSync(file[1], "utf8") : "";
  if (/Get-Process -Name TiWorker/.test(body))
    return /collect-gpu/.test(body) ? "sensors+gpu" : "sensors";
  if (/EncodedCommand|collect-gpu/.test(text)) return "old-sensors";
  if (/Get-Process \| Where-Object/.test(body)) return "old-processes";
  return "powershell";
}

function output(kind) {
  if (kind === "nvidia-smi")
    return scenario.gpu === "nvidia" ? "NVIDIA RTX 4060, 10, 55, 900, 8192" : null;
  if (kind.startsWith("sensors")) {
    const gpu =
      kind === "sensors+gpu"
        ? JSON.stringify({ name: "GPU", temperature: scenario.gpu === "amd" ? 50 : null })
        : null;
    const wu =
      scenario.wuCpuSeconds === null ? [] : [{ p: 900, n: "TiWorker", c: scenario.wuCpuSeconds }];
    return JSON.stringify({ wu, cpuTemp: scenario.cpuTemp, gpu });
  }
  return "null";
}

function record(text, cb) {
  const kind = kindOf(text);
  spawns.push({ at: Date.now(), kind });
  const out = output(kind);
  process.nextTick(() =>
    cb?.(
      out === null ? Object.assign(new Error("ENOENT"), { code: "ENOENT" }) : null,
      out ?? "",
      "",
    ),
  );
  return { on() {}, pid: 1 };
}
cp.exec = (cmd, opts, cb) => record(cmd, typeof opts === "function" ? opts : cb);
cp.execFile = (file, args, opts, cb) =>
  record(`${file} ${(args || []).join(" ")}`, typeof opts === "function" ? opts : cb);

const noop = () => {};
const image = { resize: () => image, toBitmap: () => Buffer.alloc(32 * 32 * 4) };
const notifications = [];
const electron = {
  app: {
    getPath: () => userData,
    getName: () => "WinCare",
    getVersion: () => "1.2.5",
    getLoginItemSettings: () => ({}),
  },
  ipcMain: { handle: noop, on: noop },
  Menu: { buildFromTemplate: () => ({}) },
  nativeImage: { createFromPath: () => image, createFromBitmap: () => image },
  Notification: Object.assign(
    function Notification(opts) {
      return { on: noop, show: () => notifications.push(opts.title) };
    },
    { isSupported: () => true },
  ),
  Tray: function Tray() {
    return {
      on: noop,
      setContextMenu: noop,
      setToolTip: noop,
      setImage: noop,
      destroy: noop,
      isDestroyed: () => false,
    };
  },
};
const originalLoad = Module._load;
Module._load = function load(request, ...rest) {
  return request === "electron" ? electron : originalLoad.call(this, request, ...rest);
};

test.after(() => {
  Module._load = originalLoad;
  Object.defineProperty(process, "platform", { value: realPlatform });
  fs.rmSync(userData, { recursive: true, force: true });
});

const HOUR = 3_600_000;
const flush = async () => {
  for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r));
};

/** Uma sessão nova do monitor por cenário; devolve os processos da 2ª hora, por tipo. */
async function runTray(t, next, hours = 2, onMinute) {
  scenario = { gpu: "none", cpuTemp: null, wuCpuSeconds: null, ...next };
  spawns = [];
  notifications.length = 0;
  fs.rmSync(path.join(userData, "background.json"), { force: true });
  for (const key of Object.keys(require.cache))
    if (key.includes(`${path.sep}electron${path.sep}`) && !key.includes("tests"))
      delete require.cache[key];
  t.mock.timers.enable({
    apis: ["setTimeout", "setInterval", "Date"],
    now: Date.parse("2026-11-18T12:00:00Z"),
  });
  const start = Date.now();
  const background = require("../background.cjs");
  background.initBackground({
    getWindow: () => null,
    openApp: noop,
    quit: noop,
    iconPath: "icon.png",
    launchedHidden: true,
    appId: "com.wincare.desktop",
    getRecentSystemInfo: () => null,
    checkForUpdate: async () => ({ ok: true, updateAvailable: false }),
    promptUpdate: noop,
  });
  await flush();
  for (let minute = 1; minute <= hours * 60; minute++) {
    onMinute?.(minute);
    t.mock.timers.tick(60_000);
    await flush();
  }
  background.disposeBackground();
  t.mock.timers.reset();
  const lastHour = spawns.filter((s) => s.at - start >= (hours - 1) * HOUR);
  const byKind = {};
  for (const s of lastHour) byKind[s.kind] = (byKind[s.kind] || 0) + 1;
  return { total: lastHour.length, byKind, all: spawns };
}

test("bandeja sem sensor de GPU: ≤ 30 processos por hora e nenhum C# compilado depois de descobrir", async (t) => {
  const { total, byKind, all } = await runTray(t, { gpu: "none" });
  assert.ok(total <= 30, `${total}/h: ${JSON.stringify(byKind)}`);
  assert.equal(byKind.sensors, 20, "um PowerShell por leitura de 3 min");
  assert.equal(byKind["sensors+gpu"] ?? 0, 0);
  assert.equal(all.filter((s) => s.kind === "sensors+gpu").length, 1, "só a descoberta");
  assert.equal(byKind["nvidia-smi"] ?? 0, 0);
  assert.equal((byKind["old-sensors"] ?? 0) + (byKind["old-processes"] ?? 0), 0);
});

test("bandeja com NVIDIA: ≤ 50 por hora (PowerShell + nvidia-smi a cada 3 min)", async (t) => {
  const { total, byKind } = await runTray(t, { gpu: "nvidia" });
  assert.ok(total <= 50, `${total}/h: ${JSON.stringify(byKind)}`);
  assert.equal(byKind["nvidia-smi"], 20);
  assert.equal(byKind["sensors+gpu"] ?? 0, 0);
});

test("bandeja com AMD: a temperatura da GPU continua vindo do collect-gpu, no mesmo PowerShell", async (t) => {
  const { total, byKind } = await runTray(t, { gpu: "amd" });
  assert.ok(total <= 30, `${total}/h: ${JSON.stringify(byKind)}`);
  assert.equal(byKind["sensors+gpu"], 20);
});

test("os alertas continuam: temperatura alta e Windows Update pesando, lidos do PowerShell compartilhado", async (t) => {
  let cpuSeconds = 0;
  await runTray(t, { gpu: "none", cpuTemp: 95, wuCpuSeconds: 0 }, 1, () => {
    // TiWorker usando ~40% do processador (40% × núcleos × 60 s por minuto).
    cpuSeconds += 0.4 * os.cpus().length * 60;
    scenario.wuCpuSeconds = cpuSeconds;
  });
  const state = JSON.parse(fs.readFileSync(path.join(userData, "background.json"), "utf8"));
  assert.equal(state.alerts.temperature.active, true);
  assert.equal(state.alerts.windowsUpdateBusy.active, true);
  assert.ok(notifications.length >= 1);
});
