const { intlLocale, t } = require("./i18n.cjs"); /*
 * Alertas em segundo plano — regras puras (sem Electron), testadas em
 * electron/tests/alerts.test.cjs. Quem lê o sistema, mostra a notificação e
 * monta a bandeja é electron/background.cjs.
 *
 * "Sem ser chato":
 * - limites mais altos que os das recomendações (a notificação interrompe; a
 *   recomendação só aparece quando você abre o app);
 * - histerese: um valor oscilando perto do limite não liga e desliga o alerta;
 * - um aviso por problema; lembrete só depois de um bom tempo (REMIND_MS);
 * - no máximo uma notificação a cada 10 minutos (várias viram uma só);
 * - nada nos primeiros minutos depois de ligar o PC, nem com alertas silenciados,
 *   nem com a janela do WinCare em foco (o painel de recomendações já mostra).
 *
 * Exceção de propósito: disco falhando (diskHealth) avisa de novo na hora se
 * piorar (Atenção → Risco de falha) ou se outro disco entrar na lista — é o
 * aviso que pode salvar os arquivos de alguém.
 */

const GB = 1024 ** 3;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const ALERT_TYPES = [
  "diskHealth",
  "disk",
  "temperature",
  "defender",
  "windowsUpdate",
  "diskGrowth",
  "newProgram",
  "windowsUpdateBusy",
];

const THRESHOLDS = Object.freeze({
  /** Disco do sistema: liga com menos de 10 GB livres ou 95% usados… */
  diskFreeBytes: 10 * GB,
  diskUsedPct: 95,
  /** …e só desliga com folga (12 GB e abaixo de 93%). */
  diskClearFreeBytes: 12 * GB,
  diskClearUsedPct: 93,
  /** CPU ou GPU a 90 °C em duas leituras seguidas (alguns minutos). */
  tempHotC: 90,
  tempHotReadings: 2,
  tempClearC: 80,
  /** Última atualização instalada há 45 dias ou mais (mesmo limite da recomendação). */
  updateStaleDays: 45,
  /** Disco que ganhou 1 GB ou mais em até 30 minutos (download, instalação, log fora de controle). */
  diskGrowthBytes: GB,
  diskGrowthWindowMs: 30 * MINUTE,
  /** Windows Update (TiWorker) acima de 15% do processador por ~20 min (6 leituras de 3 min)… */
  wuBusyPct: 15,
  wuBusyReadings: 6,
  /** …e só desliga abaixo de 5%. */
  wuClearPct: 5,
  /** Avisos de "evento" (salto no disco, programa novo) ficam visíveis por 30 min. */
  eventHoldMs: 30 * MINUTE,
  /**
   * Disco marcado pelo Windows ("Atenção"/"Risco de falha"): o aviso só some
   * depois de 3 leituras seguidas sem problema (~1h30) — um status oscilando
   * não liga e desliga o alerta.
   */
  diskHealthClearReadings: 3,
});

/** De quanto em quanto tempo cada verificação roda (leve: quase tudo é raro). */
const CHECK_EVERY_MS = Object.freeze({
  diskHealth: 30 * MINUTE,
  disk: 5 * MINUTE,
  temperature: 3 * MINUTE,
  defender: 30 * MINUTE,
  windowsUpdate: 6 * HOUR,
  diskGrowth: 5 * MINUTE,
  newProgram: 15 * MINUTE,
  windowsUpdateBusy: 3 * MINUTE,
});

/** Com o problema ainda ativo, lembra depois de… */
const REMIND_MS = Object.freeze({
  diskHealth: DAY,
  disk: DAY,
  temperature: 2 * HOUR,
  defender: DAY,
  windowsUpdate: 7 * DAY,
  diskGrowth: DAY,
  newProgram: DAY,
  windowsUpdateBusy: DAY,
});

/** Problema que some e volta: novo aviso só depois de… (evita pisca-pisca). */
const REARM_MS = Object.freeze({
  // Episódio novo só quando piora ou depois de ~1h30 sem problema (histerese acima).
  diskHealth: 0,
  disk: 6 * HOUR,
  temperature: HOUR,
  defender: HOUR,
  windowsUpdate: 7 * DAY,
  diskGrowth: 0,
  newProgram: 0,
  windowsUpdateBusy: 6 * HOUR,
});

const MIN_GAP_MS = 10 * MINUTE;
const STARTUP_GRACE_MS = 2 * MINUTE;
const LOGIN_GRACE_MS = 5 * MINUTE;

/** Página do WinCare que resolve cada alerta (clique na notificação / no menu). */
const ALERT_ROUTE = Object.freeze({
  diskHealth: "/disco",
  disk: "/limpeza",
  temperature: "/monitoramento",
  defender: "/",
  windowsUpdate: "/",
  diskGrowth: "/disco",
  newProgram: "/programas",
  windowsUpdateBusy: "/monitoramento",
});

const pct = (n) => `${Math.round(n)}%`;
const gbText = (bytes) =>
  `${(Math.round((bytes / GB) * 10) / 10).toLocaleString(intlLocale(), { maximumFractionDigits: 1 })} GB`;

/* ------------------------------ Avaliação ------------------------------ */

/**
 * Cada regra recebe a leitura e o estado anterior do alerta e devolve
 * { active, detail } — `null` quando não dá para saber (leitura falhou):
 * aí o estado anterior continua valendo.
 */
function evaluateDisk(reading, wasActive) {
  if (!reading || !(reading.totalBytes > 0) || !(reading.freeBytes >= 0)) return null;
  const usedPct = ((reading.totalBytes - reading.freeBytes) / reading.totalBytes) * 100;
  const trigger = reading.freeBytes < THRESHOLDS.diskFreeBytes || usedPct >= THRESHOLDS.diskUsedPct;
  const clear =
    reading.freeBytes >= THRESHOLDS.diskClearFreeBytes && usedPct < THRESHOLDS.diskClearUsedPct;
  const active = wasActive ? !clear : trigger;
  return {
    active,
    detail: { drive: reading.drive || "C:", freeBytes: reading.freeBytes, usedPct },
  };
}

function evaluateTemperature(reading, prev = {}) {
  if (!reading) return null;
  const values = [reading.cpu, reading.gpu].filter((v) => typeof v === "number" && v > 0);
  if (!values.length) return null;
  const max = Math.max(...values);
  const source = reading.gpu === max && reading.cpu !== max ? "GPU" : "CPU";
  const hot = max >= THRESHOLDS.tempHotC;
  const streak = hot ? (prev.streak || 0) + 1 : 0;
  let active = !!prev.active;
  if (!active && streak >= THRESHOLDS.tempHotReadings) active = true;
  if (active && max < THRESHOLDS.tempClearC) active = false;
  return { active, streak, detail: { max, source } };
}

/** Defender desligado só é problema se nenhum outro antivírus estiver ligado. */
function evaluateDefender(reading) {
  if (!reading || typeof reading.realtime !== "boolean") return null;
  const others = Array.isArray(reading.otherAntivirus) ? reading.otherAntivirus : [];
  return { active: reading.realtime === false && others.length === 0, detail: {} };
}

function evaluateWindowsUpdate(reading, now) {
  const last = reading && Date.parse(reading.lastInstalled);
  if (!Number.isFinite(last)) return null;
  const days = Math.floor((now - last) / DAY);
  return { active: days >= THRESHOLDS.updateStaleDays, detail: { days, lastInstalled: last } };
}

/**
 * Windows Update pesando: `reading` = { cpuPct, name } do TiWorker e afins
 * (soma). Precisa de várias leituras seguidas acima do limite (instalações
 * curtas não incomodam); desliga só quando cai bem abaixo.
 */
function evaluateWindowsUpdateBusy(reading, prev = {}) {
  if (!reading || typeof reading.cpuPct !== "number") return null;
  const busy = reading.cpuPct >= THRESHOLDS.wuBusyPct;
  const streak = busy ? (prev.streak || 0) + 1 : 0;
  let active = !!prev.active;
  if (!active && streak >= THRESHOLDS.wuBusyReadings) active = true;
  if (active && reading.cpuPct < THRESHOLDS.wuClearPct) active = false;
  return {
    active,
    streak,
    detail: { cpuPct: Math.round(reading.cpuPct), name: reading.name || "TiWorker" },
  };
}

/**
 * Salto no uso das unidades: compara cada unidade com a base guardada; base
 * velha (mais de 30 min) é trocada pela leitura atual. `reading.drives`:
 * [{ drive, usedBytes }]. `fresh` marca um salto novo (vira aviso na hora).
 */
function evaluateDiskGrowth(reading, prev = {}, now) {
  if (!reading || !Array.isArray(reading.drives) || !reading.drives.length) return null;
  const old = prev.detail || {};
  const baselines = { ...(old.baselines || {}) };
  const grown = [];
  for (const { drive, usedBytes } of reading.drives) {
    if (!drive || !(usedBytes >= 0)) continue;
    const base = baselines[drive];
    if (base && now - base.at <= THRESHOLDS.diskGrowthWindowMs) {
      const delta = usedBytes - base.bytes;
      if (delta >= THRESHOLDS.diskGrowthBytes) {
        grown.push({ drive, bytes: delta });
        baselines[drive] = { bytes: usedBytes, at: now };
      } else if (delta < 0) {
        // Espaço liberado: a nova base é a leitura menor.
        baselines[drive] = { bytes: usedBytes, at: now };
      }
      continue;
    }
    baselines[drive] = { bytes: usedBytes, at: now };
  }
  const fresh = grown.length > 0;
  const holding = !fresh && prev.active && now - (old.triggeredAt || 0) < THRESHOLDS.eventHoldMs;
  return {
    active: fresh || !!holding,
    fresh,
    detail: {
      baselines,
      grown: fresh ? grown : old.grown || [],
      triggeredAt: fresh ? now : old.triggeredAt || 0,
    },
  };
}

/**
 * Programa instalado desde a última leitura. `reading.programs`: [{ key, name }].
 * A primeira leitura só aprende a lista (nada é "novo" no primeiro uso).
 */
function evaluateNewProgram(reading, prev = {}, now) {
  if (!reading || !Array.isArray(reading.programs) || !reading.programs.length) return null;
  const old = prev.detail || {};
  const keys = reading.programs.map((p) => String(p.key).toLowerCase());
  if (!Array.isArray(old.known)) {
    return { active: false, detail: { known: keys, names: [], triggeredAt: 0 } };
  }
  const known = new Set(old.known);
  const added = reading.programs.filter((p) => !known.has(String(p.key).toLowerCase()));
  const fresh = added.length > 0;
  const holding = !fresh && prev.active && now - (old.triggeredAt || 0) < THRESHOLDS.eventHoldMs;
  return {
    active: fresh || !!holding,
    fresh,
    detail: {
      known: keys,
      names: fresh ? added.map((p) => String(p.name)).slice(0, 5) : old.names || [],
      triggeredAt: fresh ? now : old.triggeredAt || 0,
    },
  };
}

const DISK_LEVEL_RANK = { good: 0, unknown: 0, warn: 1, bad: 2 };

/**
 * Saúde dos discos pelo status do próprio Windows (sem administrador).
 * `reading.disks`: [{ id, model, letters, level }] com level da mesma avaliação
 * da tela Disco (disk-health.cjs: "warn" = Atenção, "bad" = Risco de falha).
 * - liga com qualquer disco em "warn" ou "bad";
 * - `fresh` (avisa de novo na hora) quando, com o alerta já ligado, um disco
 *   piora ou outro disco entra — `worst` guarda o pior nível já avisado;
 * - desliga só depois de `diskHealthClearReadings` leituras seguidas sem problema.
 */
function evaluateDiskHealth(reading, prev = {}) {
  if (!reading || !Array.isArray(reading.disks) || !reading.disks.length) return null;
  const old = prev.detail || {};
  const cleared = { active: false, streak: 0, detail: { disks: [], worst: {} } };
  const flagged = reading.disks
    .filter((d) => d && (d.level === "warn" || d.level === "bad"))
    .map((d) => ({
      key: `${d.id}|${d.model}`,
      model: String(d.model || t("Disco")),
      letters: Array.isArray(d.letters) ? d.letters.map(String) : [],
      level: d.level,
    }))
    .sort((a, b) => DISK_LEVEL_RANK[b.level] - DISK_LEVEL_RANK[a.level]);
  if (!flagged.length) {
    if (!prev.active) return cleared;
    const healthy = (prev.streak || 0) + 1;
    if (healthy >= THRESHOLDS.diskHealthClearReadings) return cleared;
    // Ainda dentro da histerese: continua ligado com o último texto.
    return {
      active: true,
      streak: healthy,
      detail: { disks: old.disks || [], worst: old.worst || {} },
    };
  }
  const worst = prev.active && old.worst && typeof old.worst === "object" ? { ...old.worst } : {};
  let fresh = false;
  for (const d of flagged) {
    if (DISK_LEVEL_RANK[d.level] > (DISK_LEVEL_RANK[worst[d.key]] ?? 0)) {
      if (prev.active) fresh = true;
      worst[d.key] = d.level;
    }
  }
  return { active: true, fresh, streak: 0, detail: { disks: flagged, worst } };
}

/**
 * Estado do alerta depois de uma leitura. Um problema que aparece abre um
 * "episódio" novo (ainda não avisado); leitura que falhou (null) não muda nada.
 */
function nextAlertState(prev = {}, result, now) {
  if (!result) return prev;
  const base = {
    lastNotifiedAt: prev.lastNotifiedAt || 0,
    streak: result.streak ?? 0,
    detail: result.detail,
  };
  if (result.active && (!prev.active || result.fresh)) {
    return { ...base, active: true, since: now, episodeNotified: false };
  }
  if (result.active) {
    return {
      ...base,
      active: true,
      since: prev.since || now,
      episodeNotified: !!prev.episodeNotified,
    };
  }
  return { ...base, active: false, since: 0, episodeNotified: false };
}

/* ------------------------------ Textos ------------------------------ */

/** "Samsung SSD 980 (C: D:)" */
const diskName = (d) =>
  `${d.model || t("Disco")}${Array.isArray(d.letters) && d.letters.length ? ` (${d.letters.join(" ")})` : ""}`;

function describeAlert(type, detail = {}) {
  switch (type) {
    case "diskHealth": {
      const disks = Array.isArray(detail.disks) ? detail.disks : [];
      const bad = disks.some((d) => d.level === "bad");
      const advice = bad
        ? t("Copie seus arquivos importantes para outro lugar agora.")
        : t("Faça backup dos seus arquivos e veja os detalhes em Disco.");
      if (disks.length > 1) {
        const list = disks
          .map((d) => `${diskName(d)}: ${d.level === "bad" ? t("risco de falha") : t("atenção")}`)
          .join("; ");
        return {
          title: bad
            ? t("{length} discos com problema, um pode estar falhando", { length: disks.length })
            : t("{length} discos precisam de atenção", { length: disks.length }),
          body: t("O Windows encontrou problemas em {list}. {advice}", { list, advice }),
          short: t("{length} discos com problema", { length: disks.length }),
        };
      }
      const d = disks[0] || {};
      const label = d.letters?.length
        ? t("Disco {letters}", { letters: d.letters.join(" ") })
        : d.model || t("Disco");
      return bad
        ? {
            title: t("Um disco pode estar falhando"),
            body: t("O Windows marcou {diskName} como com defeito. {advice}", {
              diskName: diskName(d),
              advice,
            }),
            short: t("{label} com risco de falha", { label }),
          }
        : {
            title: t("Um disco precisa de atenção"),
            body: t("O Windows encontrou problemas em {diskName}. {advice}", {
              diskName: diskName(d),
              advice,
            }),
            short: t("{label} precisa de atenção", { label }),
          };
    }
    case "disk":
      return {
        title: t("Disco {drive} quase cheio", { drive: detail.drive || "C:" }),
        body: t(
          "Restam {gbText} livres ({pct} usado). Com pouco espaço o Windows fica lento e as atualizações falham.",
          { gbText: gbText(detail.freeBytes || 0), pct: pct(detail.usedPct || 0) },
        ),
        short: t("Disco {drive} quase cheio ({gbText} livres)", {
          drive: detail.drive || "C:",
          gbText: gbText(detail.freeBytes || 0),
        }),
      };
    case "temperature":
      return {
        title: t("Temperatura alta: {source} a {max} °C", {
          source: detail.source || "CPU",
          max: Math.round(detail.max || 0),
        }),
        body: t(
          "Acima de {tempHotC} °C há alguns minutos. Verifique a ventilação e a poeira e feche programas pesados.",
          { tempHotC: THRESHOLDS.tempHotC },
        ),
        short: t("{source} a {max} °C", {
          source: detail.source || "CPU",
          max: Math.round(detail.max || 0),
        }),
      };
    case "defender":
      return {
        title: t("Proteção em tempo real desligada"),
        body: t("O Windows Defender está desligado e nenhum outro antivírus está ativo."),
        short: t("Antivírus desligado"),
      };
    case "windowsUpdate":
      return {
        title: t("Windows sem atualizar há {days} dias", { days: detail.days }),
        body: t(
          "Atualizações corrigem falhas de segurança. Abra o Windows Update para ficar em dia.",
        ),
        short: t("Windows sem atualizar há {days} dias", { days: detail.days }),
      };
    case "diskGrowth": {
      const grown = Array.isArray(detail.grown) ? detail.grown : [];
      const first = grown[0] || { drive: "C:", bytes: 0 };
      const where = grown.map((g) => g.drive).join(", ") || first.drive;
      return {
        title: t("Disco {where} cresceu {gbText} em pouco tempo", {
          where,
          gbText: gbText(first.bytes),
        }),
        body: t(
          "Pode ser um download ou uma instalação grande, ou algo enchendo o disco. Veja no mapa do disco o que cresceu.",
        ),
        short: t("Disco {where} cresceu {gbText}", { where, gbText: gbText(first.bytes) }),
      };
    }
    case "windowsUpdateBusy":
      return {
        title: t("O Windows Update está pesando o PC"),
        body: t(
          "{name} usa {cpuPct}% do processador há uns 20 minutos. É normal ao instalar atualizações; se passar de 1 hora, o WinCare mostra como destravar.",
          { name: detail.name || t("TiWorker"), cpuPct: detail.cpuPct || 0 },
        ),
        short: t("Windows Update usando {cpuPct}% da CPU", { cpuPct: detail.cpuPct || 0 }),
      };
    case "newProgram": {
      const names = Array.isArray(detail.names) ? detail.names : [];
      const label =
        names.length > 1
          ? t("{names} e mais {length}", { names: names[0], length: names.length - 1 })
          : names[0] || t("Um programa");
      return {
        title: names.length > 1 ? t("Programas novos instalados") : t("Programa novo instalado"),
        body: t("{label} foi instalado neste PC. Se não foi você, revise em Programas.", { label }),
        short: t("{label} instalado", { label }),
      };
    }
    default:
      return { title: "WinCare", body: "", short: "" };
  }
}

/* ------------------------------ Quando avisar ------------------------------ */

/**
 * Decide quais alertas ativos viram notificação agora.
 * `alerts`: { [tipo]: { active, since, lastNotifiedAt, episodeNotified } }
 * Devolve { due: tipos, reason } — reason explica por que nada sai (testes/log).
 */
function dueNotifications(alerts, ctx) {
  const { now, enabledTypes, snoozeUntil = 0, startedAt = 0, graceMs = STARTUP_GRACE_MS } = ctx;
  if (now - startedAt < graceMs) return { due: [], reason: "grace" };
  if (snoozeUntil > now) return { due: [], reason: "snoozed" };
  if (ctx.lastNotificationAt && now - ctx.lastNotificationAt < MIN_GAP_MS) {
    return { due: [], reason: "gap" };
  }
  const due = [];
  for (const type of ALERT_TYPES) {
    const a = alerts[type];
    if (!a || !a.active || !enabledTypes.includes(type)) continue;
    const last = a.lastNotifiedAt || 0;
    // Episódio novo (problema voltou) ou lembrete de um que continua.
    const wait = a.episodeNotified ? REMIND_MS[type] : REARM_MS[type];
    if (!last || now - last >= wait) due.push(type);
  }
  return { due, reason: due.length ? "due" : "nothing" };
}

/** Uma notificação para um ou vários alertas. */
function composeNotification(types, details) {
  if (types.length === 1) {
    const [type] = types;
    return { ...describeAlert(type, details[type]), route: ALERT_ROUTE[type], types };
  }
  const lines = types.map((t) => `• ${describeAlert(t, details[t]).short}`);
  return {
    title: t("{length} problemas precisam de atenção", { length: types.length }),
    body: lines.join("\n"),
    route: "/",
    types,
  };
}

/* ------------------------------ Bandeja ------------------------------ */

/**
 * Menu da bandeja como dados (o background.cjs liga cada `command` a uma ação).
 */
function trayMenuModel({ active = [], monitorEnabled, snoozeUntil = 0, now, lastCheckAt }) {
  const items = [{ label: t("Abrir o WinCare"), command: { type: "open" }, bold: true }];
  items.push({ type: "separator" });
  if (!monitorEnabled) {
    items.push({ label: t("Alertas desligados"), enabled: false });
  } else if (active.length) {
    for (const alert of active) {
      items.push({
        label: `⚠ ${alert.short}`,
        command: { type: "open", to: ALERT_ROUTE[alert.type] },
      });
    }
  } else {
    items.push({
      label: lastCheckAt ? t("Nenhum problema encontrado") : t("Verificando em segundo plano…"),
      enabled: false,
    });
  }
  items.push({ type: "separator" });
  items.push({ label: t("Checkup rápido"), command: { type: "quick-checkup" } });
  items.push({ label: t("Liberar espaço"), command: { type: "open", to: "/limpeza" } });
  items.push({ label: t("Histórico"), command: { type: "open", to: "/historico" } });
  items.push({ label: t("Configurações"), command: { type: "open", to: "/configuracoes" } });
  items.push({ type: "separator" });
  items.push({
    label: t("Avisar sobre problemas"),
    type: "checkbox",
    checked: !!monitorEnabled,
    command: { type: "toggle-monitor" },
  });
  if (monitorEnabled) {
    if (snoozeUntil > now) {
      const until = new Date(snoozeUntil).toLocaleString(intlLocale(), {
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
      });
      items.push({
        label: t("Silenciado até {until} — reativar", { until }),
        command: { type: "unsnooze" },
      });
    } else {
      items.push({ label: t("Silenciar por 24 horas"), command: { type: "snooze" } });
    }
  }
  items.push({ type: "separator" });
  items.push({ label: t("Sair do WinCare"), command: { type: "quit" } });
  return items;
}

function trayTooltip(active) {
  if (!active.length) return "WinCare";
  if (active.length === 1) return `WinCare — ${active[0].short}`;
  return t("WinCare — {n} alertas", { n: active.length });
}

/**
 * Desenha um ponto de aviso no canto do ícone (bitmap BGRA/RGBA quadrado).
 * `order`: "bgra" no Windows (formato nativo do nativeImage), "rgba" nos testes.
 */
function paintAlertDot(bitmap, size, color = { r: 245, g: 158, b: 11 }, order = "bgra") {
  const out = Buffer.from(bitmap);
  const radius = size * 0.23;
  const ring = Math.max(1, size * 0.06);
  const cx = size - radius - ring;
  const cy = size - radius - ring;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      if (d > radius + ring) continue;
      const i = (y * size + x) * 4;
      // Anel escuro separa o ponto do desenho do ícone em qualquer fundo.
      const [r, g, b] = d > radius ? [17, 24, 39] : [color.r, color.g, color.b];
      if (order === "bgra") {
        out[i] = b;
        out[i + 1] = g;
        out[i + 2] = r;
      } else {
        out[i] = r;
        out[i + 1] = g;
        out[i + 2] = b;
      }
      out[i + 3] = 255;
    }
  }
  return out;
}

module.exports = {
  ALERT_ROUTE,
  ALERT_TYPES,
  CHECK_EVERY_MS,
  LOGIN_GRACE_MS,
  MIN_GAP_MS,
  REARM_MS,
  REMIND_MS,
  STARTUP_GRACE_MS,
  THRESHOLDS,
  composeNotification,
  describeAlert,
  dueNotifications,
  evaluateDefender,
  evaluateDisk,
  evaluateDiskGrowth,
  evaluateDiskHealth,
  evaluateNewProgram,
  evaluateWindowsUpdateBusy,
  evaluateTemperature,
  evaluateWindowsUpdate,
  nextAlertState,
  paintAlertDot,
  trayMenuModel,
  trayTooltip,
};
