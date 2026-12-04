/**
 * Quanto o WinCare gasta na bandeja, com a janela fechada (Windows).
 *
 *   npm run wincare:package
 *   node scripts/measure-tray.cjs --scenario closed --minutes 20 --out antes.json
 *   (troque o código / versão e empacote de novo)
 *   node scripts/measure-tray.cjs --scenario closed --minutes 20 --out depois.json
 *   node scripts/measure-tray.cjs --compare antes.json depois.json
 *
 * Cenários:
 *   hidden  abre como no "Abrir com o Windows" (--hidden): só o ícone, sem janela.
 *   closed  abre a janela, espera carregar e fecha para a bandeja ("Manter na
 *           bandeja ao fechar" ligado num perfil limpo).
 *
 * Mede, a cada 15 s, todos os processos do WinCare (o principal e os filhos:
 * GPU, janelas, utilitários): memória privada (a coluna "Memória" do
 * Gerenciador de Tarefas) e tempo de CPU. Os processos que o WinCare abre
 * (PowerShell, nvidia-smi…) são contados pelo próprio app
 * (WINCARE_TRACE_SPAWNS, electron/trace-spawns.cjs). Os primeiros 2 minutos
 * (abertura) ficam fora das médias.
 *
 * Opções: --exe <WinCare.exe> (padrão: electron-release/WinCare-win32-x64),
 *         --release-after <s> (encurta os 10 min para liberar janelas escondidas).
 */
const { execFileSync, spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const SAMPLE_MS = 15_000;
const WARMUP_MS = 2 * 60_000;
const MB = 1024 * 1024;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function args(argv) {
  const out = {
    scenario: "closed",
    minutes: 20,
    out: null,
    exe: null,
    compare: null,
    releaseAfter: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--compare") out.compare = [argv[++i], argv[++i]];
    else if (a === "--scenario") out.scenario = argv[++i];
    else if (a === "--minutes") out.minutes = Number(argv[++i]);
    else if (a === "--out") out.out = argv[++i];
    else if (a === "--exe") out.exe = argv[++i];
    else if (a === "--release-after") out.releaseAfter = Number(argv[++i]);
  }
  return out;
}

/* ------------------------------ Coleta ------------------------------ */

/** Processos da árvore do WinCare: { pid, type, privateMb, cpuSec }. */
function sampleTree(rootPid) {
  const script = `
$ErrorActionPreference = 'SilentlyContinue'
$all = @(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CommandLine, KernelModeTime, UserModeTime, PrivatePageCount)
$ws = @{}
Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | ForEach-Object { if ($_.IDProcess) { $ws[[string]$_.IDProcess] = [double]$_.WorkingSetPrivate } }
$tree = @{ ${Number(rootPid)} = $true }
do {
  $grew = $false
  foreach ($p in $all) { if (-not $tree.ContainsKey([int]$p.ProcessId) -and $tree.ContainsKey([int]$p.ParentProcessId)) { $tree[[int]$p.ProcessId] = $true; $grew = $true } }
} while ($grew)
@($all | Where-Object { $tree.ContainsKey([int]$_.ProcessId) } | ForEach-Object {
  $type = 'main'
  if ($_.CommandLine -match '--type=([a-z-]+)') { $type = $Matches[1] }
  if ($_.Name -notmatch '^WinCare\\.exe$') { $type = 'child:' + $_.Name }
  [pscustomobject]@{
    pid = [int]$_.ProcessId
    type = $type
    privateWs = [double]$ws[[string]$_.ProcessId]
    privateBytes = [double]$_.PrivatePageCount
    cpu = ([double]$_.KernelModeTime + [double]$_.UserModeTime) / 1e7
  }
}) | ConvertTo-Json -Compress`;
  const text = execFileSync("powershell.exe", ["-NoProfile", "-Command", script], {
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 16 * MB,
  }).trim();
  const rows = text ? JSON.parse(text) : [];
  return (Array.isArray(rows) ? rows : [rows]).map((r) => ({
    pid: r.pid,
    type: r.type,
    privateMb: Math.round(((r.privateWs || r.privateBytes || 0) / MB) * 10) / 10,
    cpuSec: Math.round(r.cpu * 100) / 100,
  }));
}

/** Categoria de cada processo aberto pelo WinCare (linha do trace). */
function spawnKind(cmd) {
  const rules = [
    [/nvidia-smi/i, "nvidia-smi"],
    [/Get-Process -Name TiWorker/, "PowerShell: sensores (temperatura + Windows Update)"],
    [/Get-Process \| Where-Object/, "PowerShell: lista de processos"],
    [/-EncodedCommand/, "PowerShell: temperatura da CPU"],
    [/collect-gpu\.ps1/, "PowerShell: GPU (collect-gpu.ps1)"],
    [/Get-MpComputerStatus/, "PowerShell: Defender"],
    [/Get-HotFix/, "PowerShell: Windows Update (histórico)"],
    [/Uninstall/, "PowerShell: programas instalados"],
    [/Get-Partition|Get-PhysicalDisk/, "PowerShell: discos"],
    [/reg(\.exe)? /i, "reg.exe"],
    [/powershell/i, "PowerShell: outro"],
  ];
  return (rules.find(([re]) => re.test(cmd)) || [null, "outro"])[1];
}

/* ------------------------------ Resumo ------------------------------ */

const avg = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);
const r1 = (n) => Math.round(n * 10) / 10;

/** Médias do período estável: memória por tipo de processo, CPU por minuto, processos abertos por hora. */
function summarize({ samples, spawns, startedAt, endedAt }) {
  const steady = samples.filter((s) => s.at - startedAt >= WARMUP_MS);
  const types = [...new Set(steady.flatMap((s) => s.procs.map((p) => p.type)))].filter(
    (t) => !t.startsWith("child:"),
  );
  const memory = {};
  for (const type of types) {
    const totals = steady.map((s) =>
      s.procs.filter((p) => p.type === type).reduce((n, p) => n + p.privateMb, 0),
    );
    const counts = steady.map((s) => s.procs.filter((p) => p.type === type).length);
    memory[type] = {
      avgMb: r1(avg(totals)),
      maxMb: r1(Math.max(...totals)),
      processes: Math.max(...counts),
    };
  }
  const totals = steady.map((s) =>
    s.procs.filter((p) => !p.type.startsWith("child:")).reduce((n, p) => n + p.privateMb, 0),
  );
  // CPU: soma do que cada processo do WinCare gastou entre a 1ª e a última vez que apareceu.
  const seen = new Map();
  for (const s of steady) {
    for (const p of s.procs) {
      if (p.type.startsWith("child:")) continue;
      const e = seen.get(p.pid) || { first: p.cpuSec, last: p.cpuSec };
      e.last = p.cpuSec;
      seen.set(p.pid, e);
    }
  }
  const minutes = steady.length > 1 ? (steady.at(-1).at - steady[0].at) / 60_000 : 0;
  const cpuSec = [...seen.values()].reduce((n, e) => n + Math.max(0, e.last - e.first), 0);
  const steadySpawns = spawns.filter((s) => s.at - startedAt >= WARMUP_MS && s.at <= endedAt);
  const hours = Math.max(1 / 60, (endedAt - startedAt - WARMUP_MS) / 3_600_000);
  const byKind = {};
  for (const s of steadySpawns) byKind[spawnKind(s.cmd)] = (byKind[spawnKind(s.cmd)] || 0) + 1;
  return {
    totalPrivateMb: { avg: r1(avg(totals)), max: r1(Math.max(0, ...totals)) },
    memory,
    cpuSecondsPerMinute: minutes ? Math.round((cpuSec / minutes) * 100) / 100 : null,
    spawnsPerHour: r1(steadySpawns.length / hours),
    spawnsPerHourByKind: Object.fromEntries(
      Object.entries(byKind)
        .map(([k, n]) => [k, r1(n / hours)])
        .sort((a, b) => b[1] - a[1]),
    ),
  };
}

function printSummary(label, s) {
  console.log(`\n${label}`);
  console.log(
    `  Memória privada total: média ${s.totalPrivateMb.avg} MB, pico ${s.totalPrivateMb.max} MB`,
  );
  for (const [type, m] of Object.entries(s.memory)) {
    console.log(
      `    ${type.padEnd(16)} ${String(m.avgMb).padStart(7)} MB (pico ${m.maxMb}, ${m.processes} proc.)`,
    );
  }
  console.log(`  CPU do WinCare: ${s.cpuSecondsPerMinute} s por minuto`);
  console.log(`  Processos abertos: ${s.spawnsPerHour} por hora`);
  for (const [k, n] of Object.entries(s.spawnsPerHourByKind))
    console.log(`    ${String(n).padStart(5)}  ${k}`);
}

function compare(before, after) {
  const a = before.summary;
  const b = after.summary;
  const row = (label, x, y, unit) => {
    const delta = typeof x === "number" && typeof y === "number" ? y - x : null;
    const pct =
      delta !== null && x ? ` (${delta > 0 ? "+" : ""}${Math.round((delta / x) * 100)}%)` : "";
    console.log(
      `| ${label} | ${x ?? "—"} ${unit} | ${y ?? "—"} ${unit} | ${delta === null ? "—" : `${delta > 0 ? "+" : ""}${r1(delta)} ${unit}${pct}`} |`,
    );
  };
  console.log(`Antes: ${before.meta.label} · Depois: ${after.meta.label}`);
  console.log(
    `Cenário: ${before.meta.scenario} / ${after.meta.scenario} · ${before.meta.minutes} / ${after.meta.minutes} min\n`,
  );
  console.log("| Medida | Antes | Depois | Diferença |\n| --- | --- | --- | --- |");
  row("Memória privada (média)", a.totalPrivateMb.avg, b.totalPrivateMb.avg, "MB");
  row("Memória privada (pico)", a.totalPrivateMb.max, b.totalPrivateMb.max, "MB");
  for (const type of new Set([...Object.keys(a.memory), ...Object.keys(b.memory)])) {
    row(`  ${type}`, a.memory[type]?.avgMb ?? 0, b.memory[type]?.avgMb ?? 0, "MB");
  }
  row("CPU do WinCare", a.cpuSecondsPerMinute, b.cpuSecondsPerMinute, "s/min");
  row("Processos abertos", a.spawnsPerHour, b.spawnsPerHour, "/h");
  for (const kind of new Set([
    ...Object.keys(a.spawnsPerHourByKind),
    ...Object.keys(b.spawnsPerHourByKind),
  ])) {
    row(`  ${kind}`, a.spawnsPerHourByKind[kind] ?? 0, b.spawnsPerHourByKind[kind] ?? 0, "/h");
  }
}

/* ------------------------------ Execução ------------------------------ */

async function measure(opt) {
  if (process.platform !== "win32") {
    console.log("A medição só roda no Windows.");
    return;
  }
  const exe = path.resolve(
    opt.exe || path.join(ROOT, "electron-release", "WinCare-win32-x64", "WinCare.exe"),
  );
  if (!fs.existsSync(exe)) {
    console.error(`Não achei ${exe}. Rode npm run wincare:package ou passe --exe.`);
    process.exit(1);
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "wincare-medicao-"));
  const userData = path.join(work, "perfil");
  const trace = path.join(work, "processos.jsonl");
  fs.mkdirSync(userData, { recursive: true });
  if (opt.scenario === "closed") {
    // Perfil limpo com "Manter na bandeja ao fechar" ligado.
    fs.writeFileSync(path.join(userData, "background.json"), JSON.stringify({ closeToTray: true }));
  }
  const env = { ...process.env, WINCARE_TRACE_SPAWNS: trace };
  if (opt.releaseAfter)
    env.WINCARE_RELEASE_HIDDEN_MS = String(Math.max(5, opt.releaseAfter) * 1000);
  const appArgs = [`--user-data-dir=${userData}`];
  if (opt.scenario === "hidden") appArgs.push("--hidden");
  console.log(`Abrindo ${exe} (${opt.scenario}) por ${opt.minutes} min…`);
  const child = spawn(exe, appArgs, { env, detached: false, stdio: "ignore" });
  const startedAt = Date.now();
  const samples = [];
  try {
    if (opt.scenario === "closed") {
      await sleep(25_000);
      // Fecha a janela como o X (vai para a bandeja).
      execFileSync(
        "powershell.exe",
        ["-NoProfile", "-Command", `(Get-Process -Id ${child.pid}).CloseMainWindow() | Out-Null`],
        { windowsHide: true },
      );
      console.log("Janela fechada para a bandeja.");
    }
    const endAt = startedAt + opt.minutes * 60_000;
    while (Date.now() < endAt) {
      try {
        samples.push({ at: Date.now(), procs: sampleTree(child.pid) });
      } catch (error) {
        console.warn(`Amostra falhou: ${error.message}`);
      }
      process.stdout.write(
        `\r${Math.round((Date.now() - startedAt) / 1000)} s, ${samples.length} amostras`,
      );
      await sleep(SAMPLE_MS);
    }
  } finally {
    try {
      execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      /* já fechou */
    }
  }
  const endedAt = Date.now();
  const spawns = fs.existsSync(trace)
    ? fs
        .readFileSync(trace, "utf8")
        .split(/\r?\n/)
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
  if (!fs.existsSync(path.join(userData, "background.json")) && opt.scenario === "hidden") {
    console.warn("\nAviso: o app não gravou no perfil de teste (--user-data-dir ignorado?).");
  }
  const version = (() => {
    try {
      return JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
    } catch {
      return "?";
    }
  })();
  const result = {
    meta: {
      label: opt.out ? path.basename(opt.out, ".json") : "medição",
      scenario: opt.scenario,
      minutes: opt.minutes,
      exe,
      version,
      when: new Date(startedAt).toISOString(),
      os: `${os.type()} ${os.release()}`,
      cpu: os.cpus()[0]?.model,
      ramGb: Math.round(os.totalmem() / 1024 ** 3),
    },
    summary: summarize({ samples, spawns, startedAt, endedAt }),
    samples,
    spawns,
  };
  console.log();
  printSummary(`Resultado (${opt.scenario}, sem os 2 primeiros minutos)`, result.summary);
  if (opt.out) {
    fs.writeFileSync(opt.out, JSON.stringify(result, null, 1));
    console.log(`\nSalvo em ${opt.out}`);
  }
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}

if (require.main === module) {
  const opt = args(process.argv.slice(2));
  if (opt.compare) {
    const [a, b] = opt.compare.map((f) => JSON.parse(fs.readFileSync(f, "utf8")));
    compare(a, b);
  } else {
    measure(opt).catch((error) => {
      console.error(error);
      process.exit(1);
    });
  }
}

module.exports = { spawnKind, summarize };
