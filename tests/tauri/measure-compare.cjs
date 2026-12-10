/**
 * Compara Electron × Tauri medindo a árvore inteira de processos de cada app
 * (o principal + filhos: GPU, renderer, msedgewebview2, PowerShell…).
 *
 *   node tests/tauri/measure-compare.cjs --exe <app.exe> --label electron [--tray-minutes 5] [--electron]
 *
 * Fases:
 *   abertura  tempo até a janela principal existir (MainWindowHandle).
 *   janela    memória privada média entre 30 s e 60 s com a janela aberta.
 *   bandeja   fecha a janela como o X (CloseMainWindow) e mede a média dos
 *             minutos seguintes, sem o 1º minuto.
 * Memória privada = a coluna "Memória" do Gerenciador de Tarefas.
 *
 * Os dois abrem com perfil limpo e "Manter na bandeja ao fechar" ligado.
 * --electron: --user-data-dir e conta os processos que o app abre
 * (WINCARE_TRACE_SPAWNS). Tauri: WINCARE_DATA_DIR; ele não abre processos (as
 * leituras são chamadas diretas ao Windows), o que a contagem de processos da
 * árvore confirma.
 */
const { execFileSync, spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MB = 1024 * 1024;
const r1 = (n) => Math.round(n * 10) / 10;
const avg = (l) => (l.length ? l.reduce((a, b) => a + b, 0) / l.length : 0);

function opts(argv) {
  const o = { exe: null, label: "app", trayMinutes: 5, electron: false, out: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--exe") o.exe = argv[++i];
    else if (argv[i] === "--label") o.label = argv[++i];
    else if (argv[i] === "--tray-minutes") o.trayMinutes = Number(argv[++i]);
    else if (argv[i] === "--electron") o.electron = true;
    else if (argv[i] === "--out") o.out = argv[++i];
  }
  return o;
}

function ps(script) {
  return execFileSync("powershell.exe", ["-NoProfile", "-Command", script], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 60_000,
  }).trim();
}

/** { totalMb, processes, byName } da árvore de processos a partir de rootPid. */
function sampleTree(rootPid) {
  const out = ps(`
$ErrorActionPreference = 'SilentlyContinue'
$all = @(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name)
$ws = @{}
Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | ForEach-Object { if ($_.IDProcess) { $ws[[string]$_.IDProcess] = [double]$_.WorkingSetPrivate } }
$tree = @{ ${Number(rootPid)} = $true }
do { $grew = $false
  foreach ($p in $all) { if (-not $tree.ContainsKey([int]$p.ProcessId) -and $tree.ContainsKey([int]$p.ParentProcessId)) { $tree[[int]$p.ProcessId] = $true; $grew = $true } }
} while ($grew)
@($all | Where-Object { $tree.ContainsKey([int]$_.ProcessId) } | ForEach-Object { [pscustomobject]@{ name = $_.Name; mb = $ws[[string]$_.ProcessId] / 1MB } }) | ConvertTo-Json -Compress`);
  const rows = out ? [].concat(JSON.parse(out)) : [];
  const byName = {};
  for (const r of rows) byName[r.name] = r1((byName[r.name] || 0) + (r.mb || 0));
  return { totalMb: r1(rows.reduce((n, r) => n + (r.mb || 0), 0)), processes: rows.length, byName };
}

(async () => {
  const o = opts(process.argv.slice(2));
  const exe = path.resolve(o.exe);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), `wincare-compare-${o.label}-`));
  const env = { ...process.env };
  const args = [];
  const trace = path.join(work, "processos.jsonl");
  const profile = path.join(work, "perfil");
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, "background.json"), JSON.stringify({ closeToTray: true }));
  if (o.electron) {
    args.push(`--user-data-dir=${profile}`);
    env.WINCARE_TRACE_SPAWNS = trace;
  } else {
    env.WINCARE_DATA_DIR = profile;
  }
  console.log(`[${o.label}] abrindo ${exe}`);
  const started = Date.now();
  const child = spawn(exe, args, { env, stdio: "ignore" });
  const result = { label: o.label, exe, exeMb: r1(fs.statSync(exe).size / MB) };
  try {
    let windowMs = null;
    while (Date.now() - started < 60_000) {
      const h = ps(`(Get-Process -Id ${child.pid} -ErrorAction SilentlyContinue).MainWindowHandle`);
      if (h && h !== "0") {
        windowMs = Date.now() - started;
        break;
      }
      await sleep(200);
    }
    result.windowMs = windowMs;
    while (Date.now() - started < 30_000) await sleep(500);
    const open = [];
    while (Date.now() - started < 60_000) {
      open.push(sampleTree(child.pid));
      await sleep(5_000);
    }
    result.window = {
      avgMb: r1(avg(open.map((s) => s.totalMb))),
      processes: Math.max(...open.map((s) => s.processes)),
      byName: open.at(-1).byName,
    };
    const closed = ps(`(Get-Process -Id ${child.pid}).CloseMainWindow()`);
    const closedAt = Date.now();
    console.log(`[${o.label}] janela fechada para a bandeja (CloseMainWindow: ${closed})`);
    result.closeAccepted = closed === "True";
    const tray = [];
    while (Date.now() - closedAt < o.trayMinutes * 60_000) {
      const s = sampleTree(child.pid);
      if (Date.now() - closedAt >= 60_000) tray.push(s);
      await sleep(10_000);
    }
    result.tray = {
      minutes: o.trayMinutes,
      avgMb: r1(avg(tray.map((s) => s.totalMb))),
      maxMb: r1(Math.max(...tray.map((s) => s.totalMb))),
      processes: Math.max(...tray.map((s) => s.processes)),
      byName: tray.at(-1).byName,
    };
    if (o.electron && fs.existsSync(trace)) {
      const spawns = fs
        .readFileSync(trace, "utf8")
        .split(/\r?\n/)
        .filter(Boolean)
        .map((l) => JSON.parse(l))
        .filter((s) => s.at >= closedAt + 60_000);
      result.tray.spawnsPerHour = r1(spawns.length / ((o.trayMinutes - 1) / 60));
    } else if (!o.electron) {
      result.tray.spawnsPerHour = 0;
    }
  } finally {
    try {
      execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      /* já fechou */
    }
  }
  console.log(JSON.stringify(result, null, 2));
  if (o.out) fs.writeFileSync(o.out, JSON.stringify(result, null, 2));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
