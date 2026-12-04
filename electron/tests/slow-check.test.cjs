const test = require("node:test");
const assert = require("node:assert/strict");

const { aggregateMeasurement, analyzeSlowness } = require("../slow-check.cjs");

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const TICKS_PER_SEC = 1e7;
const ELAPSED = 12.5; // s entre as duas fotos dos processos
const CORES = 8;
const SELF = 42;

/** Segundos de CPU que dão `pct`% da máquina inteira no período. */
const cpuTicks = (pct) => (pct / 100) * CORES * ELAPSED * TICKS_PER_SEC;

/** Foto dos processos: [pid, pai, nome, % CPU no período, bytes lidos+gravados no período]. */
function snapshots(rows) {
  const s0 = rows.map(([p, pp, n]) => ({ p, pp, n, t: 1e9, io: 5e8, m: 50 * MB }));
  const s1 = rows.map(([p, pp, n, cpu = 0, io = 0]) => ({
    p,
    pp,
    n,
    t: 1e9 + cpuTicks(cpu),
    io: 5e8 + io,
    m: 50 * MB,
  }));
  return { s0, s1 };
}

/** Contadores do Windows: a 1ª amostra vem zerada (idle 0 = "100% ocupado"). */
const perf = (busy, bytes = 30 * MB, queue = 2) => [
  [{ name: "0 C:", idle: 0, queue: 0, bytes: 0 }],
  ...Array.from({ length: 4 }, () => [{ name: "0 C:", idle: 100 - busy, queue, bytes }]),
];

function measure({ rows, ws = {}, desc = {}, disks = perf(5, MB / 2, 0), ctx = {} }) {
  const { s0, s1 } = snapshots(rows);
  return aggregateMeasurement(
    {
      t0: 0,
      t1: ELAPSED * TICKS_PER_SEC,
      s0,
      s1,
      ws,
      desc,
      disks,
      mem: [{ pageReads: 0, commitPct: 0 }, ...Array(4).fill({ pageReads: 2, commitPct: 40 })],
      cpu: [{ perf: 0, maxFreq: 0 }, ...Array(4).fill({ perf: 98, maxFreq: 100 })],
    },
    {
      cores: CORES,
      selfPid: SELF,
      selfName: "WinCare.exe",
      cpuTotalPct: 12,
      totalMem: 16 * GB,
      availMem: 9 * GB,
      uptimeSec: 2 * 86400,
      systemDrive: { drive: "C:", freeBytes: 200 * GB, totalBytes: 500 * GB },
      temps: { cpu: 55, gpu: null },
      ...ctx,
    },
  );
}

test("PC lento: Chrome com 6 GB, disco ocupado pelo Windows Update — na ordem do impacto", () => {
  const m = measure({
    rows: [
      [0, 0, "System Idle Process", 700],
      [SELF, 1, "WinCare.exe", 3],
      [43, SELF, "WinCare.exe", 2], // janela do próprio app
      [499, SELF, "cmd.exe", 0.5], // a medição: cmd → powershell
      [500, 499, "powershell.exe", 6],
      [600, 700, "WmiPrvSE.exe", 4],
      [100, 1, "chrome.exe", 12],
      [101, 100, "chrome.exe", 5],
      [102, 100, "chrome.exe", 3],
      [200, 1, "Code.exe", 2],
      [300, 1, "MsMpEng.exe", 12],
      [400, 1, "TiWorker.exe", 8, 100 * MB],
      [800, 1, "svchost.exe", 25],
    ],
    ws: {
      100: 3.5 * GB,
      101: 2 * GB,
      102: 0.6 * GB,
      200: 0.9 * GB,
    },
    desc: { chrome: "Google Chrome" },
    disks: perf(90),
    ctx: {
      cpuTotalPct: 85,
      availMem: 1.3 * GB,
      uptimeSec: 9 * 86400,
      temps: { cpu: 72, gpu: null },
    },
  });
  m.pageReadsPerSec = 120;

  // A medição (cmd, PowerShell, WMI: 10,5%) sai do total e da lista.
  assert.equal(m.cpuPct, 75);
  assert.ok(!m.processes.some((p) => ["powershell", "wmiprvse", "cmd", "wincare"].includes(p.key)));
  assert.ok(!m.processes.some((p) => p.pid === 0));
  assert.equal(m.disks[0].busyPct, 90, "a 1ª amostra zerada foi descartada");

  const { causes, summary } = analyzeSlowness(m);
  assert.deepEqual(
    causes.map((c) => c.id),
    [
      "disk",
      "mem:chrome",
      "memory",
      "windows-update",
      "cpu:chrome",
      "system:svchost",
      "antivirus",
      "uptime",
    ],
  );
  const chrome = causes.find((c) => c.id === "mem:chrome");
  assert.equal(chrome.title, "Google Chrome está usando 6,1 GB de memória");
  assert.equal(chrome.impact, "high");
  assert.match(chrome.detail, /Soma de 3 processos; é 38% da memória do PC/);
  assert.deepEqual(chrome.action, {
    type: "end-app",
    key: "chrome",
    label: "Encerrar tarefa",
    appName: "Google Chrome",
    count: 3,
  });

  const disk = causes[0];
  assert.equal(disk.title, "Disco C: ocupado 90% do tempo");
  assert.match(disk.detail, /TiWorker \(8 MB\/s\)/);
  assert.equal(disk.action.target, "start ms-settings:windowsupdate");

  assert.equal(
    causes.find((c) => c.id === "cpu:chrome").title,
    "Google Chrome está usando 20% do processador",
  );
  // Processo do Windows: explica, mas sem "Encerrar".
  const svchost = causes.find((c) => c.id === "system:svchost");
  assert.match(svchost.title, /^Serviços do Windows \(svchost\)/);
  assert.equal(svchost.action, null);
  assert.equal(causes.find((c) => c.id === "memory").action.type, "optimize-memory");
  assert.deepEqual(
    { cpu: summary.cpuPct, mem: summary.memPct, disk: summary.diskBusyPct, at: summary.diskLabel },
    { cpu: 75, mem: 92, disk: 90, at: "C:" },
  );
});

test("PC tranquilo: nenhuma causa inventada", () => {
  const m = measure({
    rows: [
      [100, 1, "chrome.exe", 1],
      [200, 1, "Code.exe", 2],
      [800, 1, "svchost.exe", 1],
    ],
    ws: { 100: 1.2 * GB, 200: 0.5 * GB },
  });
  assert.deepEqual(analyzeSlowness(m).causes, []);
});

test("leituras estranhas não viram causa; PID reaproveitado não conta", () => {
  const { s0, s1 } = snapshots([[100, 1, "chrome.exe", 50]]);
  s1[0].n = "game.exe"; // outro programa ganhou o mesmo PID
  const m = aggregateMeasurement(
    {
      t0: 0,
      t1: ELAPSED * TICKS_PER_SEC,
      s0,
      s1,
      // Disco "100% ocupado" sem ler nem gravar nada: contador com defeito.
      disks: perf(100, 0, 0),
      mem: [],
      cpu: [],
    },
    {
      cores: CORES,
      selfPid: SELF,
      selfName: "WinCare.exe",
      cpuTotalPct: 10,
      totalMem: 16 * GB,
      availMem: 8 * GB,
    },
  );
  assert.equal(m.processes.length, 0);
  assert.equal(m.cpuSpeedPct, null);
  assert.deepEqual(analyzeSlowness(m).causes, []);
});

test("processador lento e quente, disco do sistema cheio e app com muita memória sem falta de memória", () => {
  const m = measure({
    rows: [[100, 1, "Photoshop.exe", 45]],
    ws: { 100: 7 * GB },
    desc: { photoshop: "Adobe Photoshop 2026" },
    ctx: {
      cpuTotalPct: 60,
      temps: { cpu: 96, gpu: 70 },
      systemDrive: { drive: "C:", freeBytes: 4 * GB, totalBytes: 250 * GB },
    },
  });
  m.cpuSpeedPct = 38;
  const { causes } = analyzeSlowness(m);
  const ids = causes.map((c) => c.id);
  assert.ok(ids.includes("cpu:photoshop"));
  // 7 GB de 16 (44%) aparece mesmo com memória sobrando.
  assert.ok(ids.includes("mem:photoshop"));
  assert.ok(!ids.includes("memory"), "memória não está cheia");
  const temp = causes.find((c) => c.id === "temperature");
  assert.equal(temp.title, "Processador a 96 °C");
  assert.equal(temp.impact, "high");
  assert.equal(
    causes.find((c) => c.id === "cpu-speed").action.target,
    "start ms-settings:powersleep",
  );
  const full = causes.find((c) => c.id === "disk-full");
  assert.equal(full.title, "Disco C: quase cheio: 4,0 GB livres");
  assert.equal(full.action.to, "/limpeza");
  // Ordem sempre pelo impacto.
  const scores = causes.map((c) => c.score);
  assert.deepEqual(
    scores,
    [...scores].sort((a, b) => b - a),
  );
});
