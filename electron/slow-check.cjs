/*
 * "Por que meu PC está lento agora?" — mede o sistema por ~15 segundos e
 * devolve as causas em ordem de impacto, cada uma com uma ação sugerida.
 *
 * Medição (um único PowerShell, sem administrador):
 *   - processos (Win32_Process) no começo e no fim: % do processador e
 *     leitura/gravação de cada um no período; memória privada de cada um
 *     (Win32_PerfFormattedData_PerfProc_Process.WorkingSetPrivate, a mesma
 *     coluna "Memória" do Gerenciador de Tarefas);
 *   - a cada 2,5 s: ocupação de cada disco físico, paginação e memória
 *     comprometida, e a velocidade do processador em relação ao máximo. A 1ª
 *     amostra dos contadores "formatados" do Windows sai zerada e é descartada;
 *   - processador total pelo Node (os.cpus) e temperatura de CPU/GPU.
 * A própria medição (PowerShell filho do WinCare e o WmiPrvSE das consultas)
 * sai da lista e do total do processador.
 *
 * aggregateMeasurement e analyzeSlowness são puras e testadas em
 * electron/tests/slow-check.test.cjs. "Encerrar tarefa" só aceita um app da
 * última medição e confere o nome de cada PID antes de encerrar.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const logger = require("./logger.cjs");
const { psFileJson } = require("./powershell.cjs");
const { collectCpuTempC, collectGpuMetrics } = require("./system-metrics.cjs");
const { isProtectedProcess } = require("./system-tools.cjs");

const { intlLocale, t } = require("./i18n.cjs");
const SAMPLES = 5;
const INTERVAL_MS = 2500;
const MB = 1024 ** 2;
const GB = 1024 ** 3;

/* i18n-ignore-start: script do Windows, não é texto da tela */
const MEASURE_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
function Snap {
  @(Get-CimInstance Win32_Process | ForEach-Object {
    [pscustomobject]@{
      p = [int]$_.ProcessId
      pp = [int]$_.ParentProcessId
      n = [string]$_.Name
      t = [double]$_.KernelModeTime + [double]$_.UserModeTime
      io = [double]$_.ReadTransferCount + [double]$_.WriteTransferCount
      m = [double]$_.PrivatePageCount
    }
  })
}
$s0 = Snap
$t0 = [DateTime]::UtcNow.Ticks
$disks = @(); $mem = @(); $cpu = @()
for ($i = 0; $i -lt ${SAMPLES}; $i++) {
  Start-Sleep -Milliseconds ${INTERVAL_MS}
  $disks += ,@(Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk | Where-Object { $_.Name -ne '_Total' } | ForEach-Object {
    [pscustomobject]@{ name = [string]$_.Name; idle = [double]$_.PercentIdleTime; queue = [double]$_.CurrentDiskQueueLength; bytes = [double]$_.DiskBytesPersec }
  })
  $m = Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory
  $mem += [pscustomobject]@{ pageReads = [double]$m.PageReadsPersec; commitPct = [double]$m.PercentCommittedBytesInUse }
  $c = Get-CimInstance Win32_PerfFormattedData_Counters_ProcessorInformation -Filter "Name='_Total'"
  if ($c) { $cpu += [pscustomobject]@{ perf = [double]$c.PercentProcessorPerformance; maxFreq = [double]$c.PercentofMaximumFrequency } }
}
$s1 = Snap
$t1 = [DateTime]::UtcNow.Ticks
$ws = @{}
Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | ForEach-Object {
  if ($_.IDProcess) { $ws[[string]$_.IDProcess] = [double]$_.WorkingSetPrivate }
}
# Nome amigável ("Google Chrome") só dos que podem virar causa.
$prev = @{}; foreach ($x in $s0) { $prev[$x.p] = $x }
$cand = @{}
foreach ($x in $s1) {
  $b = $prev[$x.p]
  $dt = if ($b) { $x.t - $b.t } else { 0 }
  $dio = if ($b) { $x.io - $b.io } else { 0 }
  if ($dt -ge 5000000 -or $dio -ge 20MB -or $ws[[string]$x.p] -ge 150MB) { $cand[$x.p] = $true }
}
$desc = @{}
if ($cand.Count) {
  Get-Process -Id @($cand.Keys) | ForEach-Object {
    $n = $_.ProcessName.ToLower()
    if (-not $desc.ContainsKey($n)) { $d = $_.Description; if ($d) { $desc[$n] = [string]$d } }
  }
}
[pscustomobject]@{ t0 = $t0; t1 = $t1; s0 = $s0; s1 = $s1; ws = $ws; desc = $desc; disks = $disks; mem = $mem; cpu = $cpu } | ConvertTo-Json -Compress -Depth 5
`;
/* i18n-ignore-end */

/* ------------------------------ Nomes ------------------------------ */

/** Apps comuns: nome amigável quando o Windows não dá a descrição do arquivo. */
const KNOWN_APPS = {
  chrome: "Google Chrome",
  msedge: "Microsoft Edge",
  firefox: "Firefox",
  brave: "Brave",
  opera: "Opera",
  vivaldi: "Vivaldi",
  discord: "Discord",
  spotify: "Spotify",
  teams: "Microsoft Teams",
  "ms-teams": "Microsoft Teams",
  code: "Visual Studio Code",
  steam: "Steam",
  steamwebhelper: "Steam",
  onedrive: "OneDrive",
  zoom: "Zoom",
  whatsapp: "WhatsApp",
  slack: "Slack",
  outlook: "Outlook",
  winword: "Word",
  excel: "Excel",
  powerpnt: "PowerPoint",
};

/** Processos do Windows que viram causa própria (sem "Encerrar"). */
const SYSTEM_GROUPS = {
  update: ["tiworker", "trustedinstaller", "mousocoreworker", "wuauclt", "usoclient"],
  antivirus: ["msmpeng", "mpdefendercoreservice", "nissrv", "mssense"],
  indexer: ["searchindexer", "searchprotocolhost", "searchfilterhost"],
};

/** O que é cada processo do Windows que pode aparecer pesado (texto da causa). */
const SYSTEM_HINTS = {
  get svchost() {
    return t("Serviços do Windows (svchost)");
  },
  get system() {
    return t("Núcleo do Windows e drivers (System)");
  },
  get "system interrupts"() {
    return t("Interrupções de hardware (drivers)");
  },
  get dwm() {
    return t("Desenho das janelas (dwm)");
  },
  get memcompression() {
    return t("Compressão de memória do Windows");
  },
  get "memory compression"() {
    return t("Compressão de memória do Windows");
  },
  get explorer() {
    return t("Explorador de Arquivos e barra de tarefas");
  },
  get audiodg() {
    return t("Áudio do Windows");
  },
  get csrss() {
    return t("Subsistema do Windows (csrss)");
  },
};

const baseName = (name) =>
  String(name || "")
    .replace(/\.exe$/i, "")
    .trim();
const keyOf = (name) => baseName(name).toLowerCase();

/* ------------------------------ Agregação ------------------------------ */

const avg = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
const asList = (v) => (Array.isArray(v) ? v : v ? [v] : []);
const round = (n, d = 0) => Math.round(n * 10 ** d) / 10 ** d;

/**
 * Saída do PowerShell + leituras do Node → medida pronta para a análise.
 * ctx: { cores, selfPid, selfName, cpuTotalPct, totalMem, availMem,
 *        uptimeSec, systemDrive: { drive, freeBytes, totalBytes } | null,
 *        temps: { cpu, gpu } }
 */
function aggregateMeasurement(raw, ctx) {
  const elapsedSec = Math.max(1, (Number(raw.t1) - Number(raw.t0)) / 1e7 || 1);
  const cores = Math.max(1, ctx.cores || 1);
  const s0 = new Map(asList(raw.s0).map((p) => [Number(p.p), p]));
  const s1 = asList(raw.s1).filter((p) => p && Number.isFinite(Number(p.p)));
  const ws = raw.ws && typeof raw.ws === "object" ? raw.ws : {};
  const desc = raw.desc && typeof raw.desc === "object" ? raw.desc : {};

  // A própria medição: PowerShell filho do WinCare (e os filhos dele) e o WMI.
  const measuring = new Set();
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of s1) {
      const pid = Number(p.p);
      if (measuring.has(pid)) continue;
      if (Number(p.pp) === ctx.selfPid || measuring.has(Number(p.pp))) {
        if (keyOf(p.n) === keyOf(ctx.selfName)) continue; // janelas do próprio app
        measuring.add(pid);
        grew = true;
      }
    }
  }

  let overheadPct = 0;
  const processes = [];
  for (const p of s1) {
    const pid = Number(p.p);
    const before = s0.get(pid);
    if (!pid || !before || keyOf(before.n) !== keyOf(p.n)) continue; // abriu no meio ou PID reusado
    const key = keyOf(p.n);
    if (key === "system idle process" || key === "idle") continue;
    const cpuPct = Math.max(0, (Number(p.t) - Number(before.t)) / 1e7 / elapsedSec / cores) * 100;
    if (measuring.has(pid) || key === "wmiprvse") {
      overheadPct += cpuPct;
      continue;
    }
    if (pid === ctx.selfPid || key === keyOf(ctx.selfName)) continue;
    processes.push({
      pid,
      key,
      name: baseName(p.n),
      cpuPct,
      ioBps: Math.max(0, Number(p.io) - Number(before.io)) / elapsedSec,
      memBytes: Number(ws[String(pid)]) || Number(p.m) || 0,
      description: typeof desc[key] === "string" ? desc[key].trim() : "",
    });
  }

  // Perf "formatado": a 1ª amostra vem zerada (sem base) e é descartada.
  const diskSamples = asList(raw.disks).slice(1);
  const byDisk = new Map();
  for (const sample of diskSamples) {
    for (const d of asList(sample)) {
      if (!d || !d.name) continue;
      const acc = byDisk.get(d.name) || { busy: [], queue: [], bytes: [] };
      acc.busy.push(Math.min(100, Math.max(0, 100 - Number(d.idle))));
      acc.queue.push(Number(d.queue) || 0);
      acc.bytes.push(Number(d.bytes) || 0);
      byDisk.set(d.name, acc);
    }
  }
  const disks = [...byDisk].map(([name, acc]) => ({
    name,
    letters: String(name).match(/[A-Z]:/gi) || [],
    busyPct: round(avg(acc.busy)),
    queue: round(avg(acc.queue), 1),
    bytesPerSec: avg(acc.bytes),
  }));
  const mem = asList(raw.mem).slice(1);
  const cpuPerf = asList(raw.cpu)
    .slice(1)
    .filter((c) => Number(c.perf) > 0 || Number(c.maxFreq) > 0);

  return {
    durationSec: round(elapsedSec),
    cores,
    cpuPct: round(Math.max(0, (ctx.cpuTotalPct ?? 0) - overheadPct)),
    memPct: ctx.totalMem ? round(((ctx.totalMem - ctx.availMem) / ctx.totalMem) * 100) : null,
    totalMem: ctx.totalMem,
    pageReadsPerSec: mem.length ? round(avg(mem.map((m) => Number(m.pageReads) || 0))) : null,
    commitPct: mem.length ? round(avg(mem.map((m) => Number(m.commitPct) || 0))) : null,
    cpuSpeedPct: cpuPerf.length
      ? round(avg(cpuPerf.map((c) => Number(c.perf) || Number(c.maxFreq))))
      : null,
    processes,
    disks,
    temps: ctx.temps || { cpu: null, gpu: null },
    uptimeSec: ctx.uptimeSec ?? null,
    systemDrive: ctx.systemDrive || null,
  };
}

/* ------------------------------ Análise ------------------------------ */

const pctText = (n) => `${Math.round(n)}%`;
const gbText = (bytes) =>
  bytes >= GB
    ? `${(bytes / GB).toLocaleString(intlLocale(), { maximumFractionDigits: 1, minimumFractionDigits: bytes >= 10 * GB ? 0 : 1 })} GB`
    : `${Math.round(bytes / MB).toLocaleString(intlLocale())} MB`;
const mbpsText = (bps) =>
  t("{toLocaleString} MB/s", {
    toLocaleString: (bps / MB).toLocaleString(intlLocale(), {
      maximumFractionDigits: bps >= 10 * MB ? 0 : 1,
    }),
  });

function levelOf(score) {
  return score >= 50 ? "high" : score >= 25 ? "medium" : "low";
}

/** Junta os processos do mesmo programa (o Chrome abre dezenas). */
function groupApps(processes) {
  const groups = new Map();
  for (const p of processes) {
    const g = groups.get(p.key) || {
      key: p.key,
      name: "",
      pids: [],
      cpuPct: 0,
      ioBps: 0,
      memBytes: 0,
    };
    g.pids.push(p.pid);
    g.cpuPct += p.cpuPct;
    g.ioBps += p.ioBps;
    g.memBytes += p.memBytes;
    if (!g.name) g.name = p.description || KNOWN_APPS[p.key] || "";
    g.fallback = g.fallback || p.name;
    groups.set(p.key, g);
  }
  return [...groups.values()].map((g) => ({
    ...g,
    name: g.name || KNOWN_APPS[g.key] || g.fallback,
    count: g.pids.length,
    system: Object.values(SYSTEM_GROUPS).some((list) => list.includes(g.key)),
    endable: !isProtectedProcess(g.key),
  }));
}

function endAction(app) {
  return {
    type: "end-app",
    key: app.key,
    label: t("Encerrar tarefa"),
    appName: app.name,
    count: app.count,
  };
}

/**
 * Causas da lentidão em ordem de impacto. Cada uma:
 * { id, kind, score (0–100), impact: high|medium|low, title, detail, action }
 * action: end-app (encerrar um app da medição), route (página do WinCare),
 * open (página do Windows), optimize-memory, ou null.
 */
function analyzeSlowness(m) {
  const causes = [];
  const add = (cause) => causes.push({ ...cause, impact: levelOf(cause.score) });
  const apps = groupApps(m.processes || []);
  const userApps = apps.filter((a) => a.endable && !a.system);
  const cpu = m.cpuPct ?? 0;
  const mem = m.memPct ?? 0;
  const ram = m.totalMem || 0;

  /* Processador: programas que mais usam. */
  const cpuBusy = cpu >= 70 ? 1.3 : cpu >= 40 ? 1 : 0.6;
  for (const app of userApps) {
    if (app.cpuPct < 10 || (app.cpuPct < 15 && cpu < 60)) continue;
    add({
      id: `cpu:${app.key}`,
      kind: "cpu",
      score: Math.min(100, app.cpuPct * cpuBusy),
      title: t("{name} está usando {pctText} do processador", {
        name: app.name,
        pctText: pctText(app.cpuPct),
      }),
      detail: [
        app.count > 1 ? t("Soma de {count} processos.", { count: app.count }) : "",
        cpu >= 70
          ? t("O processador está {pctText} ocupado: o resto do PC fica esperando.", {
              pctText: pctText(cpu),
            })
          : t("Se você não está usando esse programa agora, fechá-lo deixa o PC mais leve."),
      ]
        .filter(Boolean)
        .join(" "),
      action: endAction(app),
    });
  }

  /* Memória: pouca memória livre faz o Windows usar o disco no lugar dela. */
  const pressure =
    mem >= 85 || (m.commitPct ?? 0) >= 90 || ((m.pageReadsPerSec ?? 0) >= 50 && mem >= 70);
  const memApps = [];
  if (ram > 0) {
    for (const app of userApps) {
      const share = (app.memBytes / ram) * 100;
      const big = app.memBytes >= 1.5 * GB || share >= 10;
      if (!big || (!pressure && share < 35)) continue;
      memApps.push(app);
      add({
        id: `mem:${app.key}`,
        kind: "memory",
        score: Math.min(100, share * (pressure ? 1.6 : 0.8) + (pressure ? 15 : 0)),
        title: t("{name} está usando {gbText} de memória", {
          name: app.name,
          gbText: gbText(app.memBytes),
        }),
        detail: [
          app.count > 1
            ? t("Soma de {count} processos; é {pctText} da memória do PC.", {
                count: app.count,
                pctText: pctText(share),
              })
            : t("É {pctText} da memória do PC.", { pctText: pctText(share) }),
          pressure
            ? t(
                "A memória está {pctText} ocupada: o Windows passa a usar o disco no lugar dela e tudo fica lento.",
                { pctText: pctText(mem) },
              )
            : "",
        ]
          .filter(Boolean)
          .join(" "),
        action: endAction(app),
      });
    }
  }
  if (pressure) {
    const explained = memApps.reduce((n, a) => n + a.memBytes, 0) / Math.max(1, ram);
    add({
      id: "memory",
      kind: "memory",
      score: Math.min(100, Math.max(20, (mem - 70) * 2.5) * (explained >= 0.3 ? 0.6 : 1)),
      title: t("Memória quase cheia: {pctText} em uso", { pctText: pctText(mem) }),
      detail:
        (m.pageReadsPerSec ?? 0) >= 50
          ? t(
              "O Windows está buscando no disco o que não coube na memória, e isso deixa tudo lento. Feche programas que não está usando.",
            )
          : t(
              "Com pouca memória livre, abrir e alternar programas fica lento. Feche programas que não está usando.",
            ),
      action: { type: "optimize-memory", label: t("Otimizar memória") },
    });
  }

  /* Disco: ocupado quase o tempo todo (e quem mais lê e grava). */
  const busiest = [...(m.disks || [])]
    .filter((d) => d.bytesPerSec >= MB || d.queue >= 1) // 100% sem dado nenhum é leitura falha
    .sort((a, b) => b.busyPct - a.busyPct)[0];
  if (busiest && busiest.busyPct >= 70) {
    const label = busiest.letters.length
      ? t("Disco {letters}", { letters: busiest.letters.join(" ") })
      : t("Um disco");
    const topIo = [...apps].sort((a, b) => b.ioBps - a.ioBps)[0];
    const who = topIo && topIo.ioBps >= 5 * MB ? topIo : null;
    add({
      id: "disk",
      kind: "disk",
      score: Math.min(100, busiest.busyPct * 0.8 + Math.min(20, busiest.queue * 5)),
      title: t("{label} ocupado {pctText} do tempo", { label, pctText: pctText(busiest.busyPct) }),
      detail: [
        t("Com o disco sempre ocupado, abrir programas e arquivos demora."),
        who
          ? t("Quem mais lê e grava agora: {name} ({mbpsText}).", {
              name: who.name,
              mbpsText: mbpsText(who.ioBps),
            })
          : "",
      ]
        .filter(Boolean)
        .join(" "),
      action:
        who && who.endable && !who.system
          ? endAction(who)
          : who && SYSTEM_GROUPS.update.includes(who.key)
            ? {
                type: "open",
                target: "start ms-settings:windowsupdate",
                label: t("Ver Windows Update"),
              }
            : null,
    });
  }

  /* Windows Update, antivírus e indexação: trabalho do Windows que passa sozinho. */
  const sys = (group) => {
    const list = apps.filter((a) => SYSTEM_GROUPS[group].includes(a.key));
    return {
      cpuPct: list.reduce((n, a) => n + a.cpuPct, 0),
      ioBps: list.reduce((n, a) => n + a.ioBps, 0),
    };
  };
  const update = sys("update");
  if (update.cpuPct >= 5 || update.ioBps >= 2 * MB) {
    add({
      id: "windows-update",
      kind: "update",
      score: Math.min(90, Math.max(20, update.cpuPct * 1.5 + (update.ioBps / MB) * 2)),
      title: t("O Windows Update está instalando atualizações"),
      detail: t(
        "Usa {pctText} do processador{v}. É passageiro: deixe terminar e reinicie quando ele pedir.",
        {
          pctText: pctText(update.cpuPct),
          v:
            update.ioBps >= MB
              ? t(" e {mbpsText} do disco", { mbpsText: mbpsText(update.ioBps) })
              : "",
        },
      ),
      action: {
        type: "open",
        target: "start ms-settings:windowsupdate",
        label: t("Ver Windows Update"),
      },
    });
  }
  const antivirus = sys("antivirus");
  if (antivirus.cpuPct >= 10) {
    add({
      id: "antivirus",
      kind: "antivirus",
      score: Math.min(80, antivirus.cpuPct * 1.2),
      title: t("O antivírus do Windows está verificando arquivos"),
      detail: t(
        "Usa {pctText} do processador. Costuma terminar sozinho em alguns minutos; não desligue a proteção por isso.",
        { pctText: pctText(antivirus.cpuPct) },
      ),
      action: null,
    });
  }
  const indexer = sys("indexer");
  if (indexer.cpuPct >= 10 || indexer.ioBps >= 5 * MB) {
    add({
      id: "indexer",
      kind: "indexer",
      score: Math.min(60, Math.max(15, indexer.cpuPct)),
      title: t("A busca do Windows está indexando arquivos"),
      detail: t(
        "Usa {pctText} do processador. Acontece depois de copiar muitos arquivos e passa sozinho.",
        { pctText: pctText(indexer.cpuPct) },
      ),
      action: null,
    });
  }
  for (const app of apps) {
    if (app.endable || app.system || app.cpuPct < 20) continue;
    add({
      id: `system:${app.key}`,
      kind: "cpu",
      score: Math.min(70, app.cpuPct),
      title: t("{SYSTEM_HINTS} está usando {pctText} do processador", {
        SYSTEM_HINTS: SYSTEM_HINTS[app.key] || app.name,
        pctText: pctText(app.cpuPct),
      }),
      detail: t(
        "É um processo do Windows e não deve ser encerrado. Costuma passar sozinho; se continuar, reiniciar o PC resolve.",
      ),
      action: null,
    });
  }

  /* Temperatura e velocidade do processador. */
  const hot = [
    [t("Processador"), m.temps?.cpu],
    [t("Placa de vídeo"), m.temps?.gpu],
  ].filter(([, t]) => typeof t === "number" && t >= 85);
  if (hot.length) {
    const [part, temp] = hot.sort((a, b) => b[1] - a[1])[0];
    add({
      id: "temperature",
      kind: "temperature",
      score: temp >= 95 ? 80 : temp >= 90 ? 60 : 35,
      title: t("{part} a {temp} °C", { part, temp: Math.round(temp) }),
      detail: t(
        "Quente demais, ele reduz a velocidade para se proteger. Deixe as saídas de ar livres e limpe a poeira.",
      ),
      action: { type: "route", to: "/monitoramento", label: t("Ver temperatura") },
    });
  }
  if (typeof m.cpuSpeedPct === "number" && m.cpuSpeedPct < 60 && cpu >= 30) {
    add({
      id: "cpu-speed",
      kind: "throttle",
      score: Math.min(70, (60 - m.cpuSpeedPct) * 1.5 + 20),
      title: t("O processador está rodando a {pctText} da velocidade", {
        pctText: pctText(m.cpuSpeedPct),
      }),
      detail: t(
        "Mesmo com trabalho a fazer. Costuma ser o modo de economia de energia, a bateria no fim ou calor.",
      ),
      action: {
        type: "open",
        target: "start ms-settings:powersleep",
        label: t("Opções de energia"),
      },
    });
  }

  /* Fatores de fundo: disco do sistema cheio e PC sem reiniciar há dias. */
  const sd = m.systemDrive;
  if (sd && sd.totalBytes > 0) {
    const freePct = (sd.freeBytes / sd.totalBytes) * 100;
    if (sd.freeBytes < 10 * GB || freePct < 8) {
      add({
        id: "disk-full",
        kind: "storage",
        score: sd.freeBytes < 5 * GB ? 45 : 30,
        title: t("Disco {drive} quase cheio: {gbText} livres", {
          drive: sd.drive,
          gbText: gbText(sd.freeBytes),
        }),
        detail: t(
          "Sem espaço, o Windows não tem onde pôr o que não cabe na memória e as atualizações falham.",
        ),
        action: { type: "route", to: "/limpeza", label: t("Liberar espaço") },
      });
    }
  }
  const days = m.uptimeSec ? Math.floor(m.uptimeSec / 86400) : 0;
  if (days >= 7) {
    add({
      id: "uptime",
      kind: "uptime",
      score: Math.min(20, 8 + days / 2),
      title: t("PC ligado há {days} dias sem reiniciar", { days }),
      detail: t(
        "Programas que vazam memória e atualizações pela metade se acumulam. Reiniciar (não só desligar a tela) limpa isso.",
      ),
      action: null,
    });
  }

  causes.sort((a, b) => b.score - a.score);
  const topDisk = busiest || [...(m.disks || [])].sort((a, b) => b.busyPct - a.busyPct)[0];
  return {
    causes: causes.slice(0, 8),
    summary: {
      cpuPct: m.cpuPct,
      memPct: m.memPct,
      diskBusyPct: topDisk ? topDisk.busyPct : null,
      diskLabel: topDisk?.letters?.length ? topDisk.letters.join(" ") : null,
      cpuTemp: m.temps?.cpu ?? null,
      gpuTemp: m.temps?.gpu ?? null,
      durationSec: m.durationSec,
    },
  };
}

/* ------------------------------ Execução ------------------------------ */

function cpuTimes() {
  return os.cpus().reduce(
    (acc, c) => {
      acc.idle += c.times.idle;
      acc.total += c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq;
      return acc;
    },
    { idle: 0, total: 0 },
  );
}

function systemDrive() {
  try {
    const drive = (process.env.SystemDrive || "C:").toUpperCase();
    const s = fs.statfsSync(`${drive}\\`);
    return {
      drive,
      totalBytes: Number(s.blocks) * Number(s.bsize),
      freeBytes: Number(s.bavail ?? s.bfree) * Number(s.bsize),
    };
  } catch {
    return null;
  }
}

/** Apps da última medição que a tela pode pedir para encerrar: key → { name, pids }. */
let lastApps = new Map();
let running = null;

async function runSlowCheck() {
  if (process.platform !== "win32") return { ok: false, reason: "not-windows", causes: [] };
  if (running) return running;
  running = (async () => {
    const started = Date.now();
    const c0 = cpuTimes();
    let raw;
    try {
      raw = await psFileJson(MEASURE_SCRIPT, 60_000);
    } catch (error) {
      logger.warn("slow-check", "Medição falhou", error instanceof Error ? error.message : error);
      return { ok: false, reason: "read-failed", causes: [] };
    }
    const c1 = cpuTimes();
    if (!raw || typeof raw !== "object") return { ok: false, reason: "read-failed", causes: [] };
    const [cpuTemp, gpu] = await Promise.all([
      collectCpuTempC().catch(() => null),
      collectGpuMetrics().catch(() => null),
    ]);
    const total = c1.total - c0.total;
    const measure = aggregateMeasurement(raw, {
      cores: os.cpus().length,
      selfPid: process.pid,
      selfName: path.basename(process.execPath),
      cpuTotalPct: total > 0 ? (1 - (c1.idle - c0.idle) / total) * 100 : 0,
      totalMem: os.totalmem(),
      availMem: os.freemem(),
      uptimeSec: os.uptime(),
      systemDrive: systemDrive(),
      temps: { cpu: cpuTemp ?? null, gpu: gpu?.temperature ?? null },
    });
    const result = analyzeSlowness(measure);
    lastApps = new Map(
      groupApps(measure.processes)
        .filter((a) => a.endable && !a.system)
        .map((a) => [a.key, { name: a.name, pids: a.pids }]),
    );
    logger.log("slow-check", "Medição", {
      ms: Date.now() - started,
      causes: result.causes.map((c) => c.id),
      summary: result.summary,
    });
    return { ok: true, at: Date.now(), ...result };
  })().finally(() => {
    running = null;
  });
  return running;
}

/**
 * "Encerrar tarefa" de uma causa: todos os processos do app na medição, como
 * no Gerenciador de Tarefas. Confere o nome de cada PID na hora (o Windows
 * reaproveita números) e nunca encerra processos do Windows.
 */
async function endSlowApp({ key } = {}) {
  if (process.platform !== "win32") return { ok: false, reason: t("Disponível só no Windows.") };
  const app = lastApps.get(String(key || ""));
  if (!app || isProtectedProcess(key)) {
    return { ok: false, reason: t("Esse programa não está na última medição. Meça de novo.") };
  }
  const pids = app.pids.filter((p) => Number.isInteger(p) && p > 4 && p !== process.pid);
  let alive = [];
  try {
    const rows = await psFileJson(
      `@(Get-Process -Id ${pids.join(",")} -ErrorAction SilentlyContinue | ForEach-Object { @{ p = $_.Id; n = $_.ProcessName } }) | ConvertTo-Json -Compress`,
      20_000,
    );
    alive = asList(rows)
      .filter((r) => keyOf(r.n) === key)
      .map((r) => Number(r.p));
  } catch {
    return { ok: false, reason: t("Não foi possível conferir os processos. Tente de novo.") };
  }
  if (!alive.length) {
    lastApps.delete(key);
    return { ok: true, name: app.name, ended: 0, alreadyClosed: true };
  }
  let ended = 0;
  let denied = 0;
  for (const pid of alive) {
    try {
      process.kill(pid);
      ended++;
    } catch (error) {
      if (error?.code === "EPERM") denied++;
      else if (error?.code === "ESRCH") ended++; // fechou junto com o processo principal
    }
  }
  logger.log("slow-check", "Encerrado", { key, ended, denied });
  lastApps.delete(key);
  if (!ended && denied) {
    return {
      ok: false,
      name: app.name,
      reason: t(
        "{name} roda como administrador. Reabra o WinCare como administrador para encerrá-lo.",
        { name: app.name },
      ),
    };
  }
  return { ok: true, name: app.name, ended, denied };
}

module.exports = {
  aggregateMeasurement,
  analyzeSlowness,
  endSlowApp,
  runSlowCheck,
};
