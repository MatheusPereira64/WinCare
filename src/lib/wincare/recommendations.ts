import { summarizeBattery } from "./battery";
import type { AppPath, HealthSample, StartupWatchItem } from "./intelligence";
import { diagnoseStartup } from "./startupAdvice";
import { defenderOn, lastUpdateDate, uptimeDays } from "./systemText";
import type {
  BatteryReport,
  DiskDrive,
  DiskUsageFolder,
  PhysicalDiskHealth,
  ScheduleEntry,
  StartupItem,
  SystemInfo,
} from "./types";

import { t, tn } from "@/lib/i18n";
/*
 * Motor único de recomendações (Dashboard e Inteligência).
 *
 * Regras: só afirma o que foi medido — nunca inventa problema nem "tudo certo".
 * Cada regra tem um id estável: é ele que o usuário adia ou ignora, então não
 * mude ids existentes sem migrar `dismissedRecommendations` no store.
 */

export type RecommendationSeverity = "critical" | "warning" | "tip";

export interface RecommendationAction {
  label: string;
  /** Página do app que resolve… */
  to?: AppPath;
  /** …ou console/configuração do Windows (`start ms-settings:…`). */
  command?: string;
}

export interface Recommendation {
  id: string;
  severity: RecommendationSeverity;
  title: string;
  detail: string;
  action: RecommendationAction;
}

export interface RecommendationInput {
  info: SystemInfo;
  /** Unidades; vazio/ausente usa o uso do C: informado em `info`. */
  disks?: DiskDrive[];
  /** Rotinas agendadas; null/ausente = ainda não consultado (regra não roda). */
  schedules?: ScheduleEntry[] | null;
  /** Itens de inicialização; ausente = não avaliado. */
  startup?: StartupItem[];
  folders?: DiskUsageFolder[];
  /** Programas que apareceram no boot desde a última conferência. */
  newcomers?: StartupWatchItem[];
  /** Amostras de saúde (mais antigas primeiro). */
  trend?: HealthSample[];
  /** Relatório de bateria; ausente/sem bateria = regra não roda (desktop). */
  battery?: BatteryReport | null;
  /** Discos físicos com a avaliação da tela Disco; null/ausente = não lido. */
  diskHealth?: PhysicalDiskHealth[] | null;
  now?: Date;
}

const SEVERITY_ORDER: Record<RecommendationSeverity, number> = {
  critical: 0,
  warning: 1,
  tip: 2,
};

export const SEVERITY_LABEL: Record<RecommendationSeverity, string> = {
  get critical() {
    return t("Crítico");
  },
  get warning() {
    return t("Atenção");
  },
  get tip() {
    return t("Dica");
  },
};

const DISK_CRITICAL_PCT = 90;
const DISK_WARNING_PCT = 80;
const UPDATE_STALE_DAYS = 45;
const UPTIME_STALE_DAYS = 7;
const TEMP_BYTES = 1_500_000_000;
const DAY_MS = 86_400_000;

/** Hash curto e estável (djb2) para ids que dependem de uma lista. */
function shortHash(value: string) {
  let h = 5381;
  for (let i = 0; i < value.length; i++) h = ((h << 5) + h + value.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

function diskRule(letter: string, usedPct: number, freeGb?: number): Recommendation | null {
  const free = typeof freeGb === "number" ? t("{freeGb} GB livres", { freeGb }) : null;
  if (usedPct >= DISK_CRITICAL_PCT) {
    return {
      id: `disk-${letter}`,
      severity: "critical",
      title: t("Unidade {letter} quase cheia", { letter }),
      detail: t(
        "{usedPct}% usados{v}. Com pouco espaço o Windows fica lento e as atualizações podem falhar.",
        { usedPct, v: free ? `, ${free}` : "" },
      ),
      action: { label: t("Liberar espaço"), to: "/limpeza" },
    };
  }
  if (usedPct >= DISK_WARNING_PCT) {
    return {
      id: `disk-${letter}`,
      severity: "warning",
      title: t("Pouco espaço livre em {letter}", { letter }),
      detail: t("{usedPct}% usados{v}. Vale limpar temporários e revisar arquivos grandes.", {
        usedPct,
        v: free ? `, ${free}` : "",
      }),
      action: { label: t("Ver o que ocupa espaço"), to: "/disco" },
    };
  }
  return null;
}

export function buildRecommendations(input: RecommendationInput): Recommendation[] {
  const {
    info,
    disks = [],
    schedules,
    startup,
    folders = [],
    newcomers = [],
    trend = [],
    battery,
    diskHealth,
  } = input;
  const now = input.now ?? new Date();
  const list: Recommendation[] = [];
  const push = (rec: Recommendation | null) => {
    if (rec) list.push(rec);
  };

  // Espaço: por unidade quando a lista existe; senão, o C: da leitura do sistema.
  const measured = disks.filter((d) => d.totalGb > 0);
  if (measured.length > 0) {
    for (const disk of measured) {
      const used = Math.round(((disk.totalGb - disk.freeGb) / disk.totalGb) * 100);
      push(diskRule(disk.letter, used, disk.freeGb));
    }
  } else if (info.diskUsage > 0) {
    push(diskRule("C:", Math.round(info.diskUsage)));
  }

  // Disco que o Windows marcou (a mesma avaliação da tela Disco e do alerta em
  // segundo plano): um aviso por disco, para adiar um não esconder outro.
  for (const d of diskHealth ?? []) {
    const level = d.assessment?.level;
    if (level !== "warn" && level !== "bad") continue;
    const name = `${d.model}${d.letters.length ? ` (${d.letters.join(" ")})` : ""}`;
    // O motivo mais grave (a tela Disco lista todos).
    const note = d.assessment.notes.find((n) => n.level === level) ?? d.assessment.notes[0];
    const fallback =
      level === "bad"
        ? t("o Windows indica risco de falha. Copie seus arquivos importantes agora.")
        : t("o Windows encontrou problemas. Faça backup e acompanhe.");
    push({
      id: `disk-health:${shortHash(`${d.id}|${d.model}`)}`,
      severity: level === "bad" ? "critical" : "warning",
      title: level === "bad" ? t("Um disco pode estar falhando") : t("Um disco precisa de atenção"),
      detail: `${name}: ${note?.text ?? fallback}`,
      action: { label: t("Ver discos"), to: "/disco" },
    });
  }

  if (disks.some((d) => d.smart && d.smart !== "OK")) {
    push({
      id: "smart",
      severity: "critical",
      title: t("Um disco relatou problema"),
      detail: t(
        "O autodiagnóstico SMART não está OK. Faça backup dos seus arquivos o quanto antes.",
      ),
      action: { label: t("Ver discos"), to: "/disco" },
    });
  }

  // Com outro antivírus ligado, o Windows desativa o Defender de propósito.
  if (defenderOn(info) === false && !info.otherAntivirus) {
    push({
      id: "defender",
      severity: "critical",
      title: t("Proteção em tempo real desativada"),
      detail: t("O Windows Defender está desligado e nenhum outro antivírus ativo foi encontrado."),
      action: {
        label: t("Abrir Segurança do Windows"),
        command: "start ms-settings:windowsdefender",
      },
    });
  }

  if ((info.cpuTemperature ?? 0) >= 85 || (info.gpuTemperature ?? 0) >= 85) {
    push({
      id: "thermals",
      severity: "critical",
      title: t("Temperatura elevada"),
      detail: t(
        "CPU ou GPU acima de 85 °C. Verifique a ventilação, a poeira e se o notebook está sobre uma superfície macia.",
      ),
      action: { label: t("Ver sensores"), to: "/monitoramento" },
    });
  }

  if (info.memoryUsage >= 85) {
    push({
      id: "ram-high",
      severity: "critical",
      title: t("Memória quase no limite"),
      detail: t(
        "{memoryUsage}% da memória em uso. Veja qual programa usa mais e feche o que não precisa.",
        {
          memoryUsage: info.memoryUsage,
        },
      ),
      action: { label: t("Ver o que está usando"), to: "/monitoramento" },
    });
  }

  if (startup) {
    const diagnosis = diagnoseStartup(startup);
    const toDisable = diagnosis.recommendations.filter((r) => r.advice === "disable").length;
    if (diagnosis.load === "heavy") {
      push({
        id: "boot-heavy",
        severity: "critical",
        title: t("Inicialização pesada"),
        detail: diagnosis.summary,
        action: { label: t("Revisar inicialização"), to: "/inicializacao" },
      });
    } else if (toDisable > 0) {
      push({
        id: "boot-apps",
        severity: "warning",
        title: t("Há programas que podem sair da inicialização"),
        detail: tn(
          toDisable,
          "{n} programa sugerido para desativar.",
          "{n} programas sugeridos para desativar.",
        ),
        action: { label: t("Revisar inicialização"), to: "/inicializacao" },
      });
    }
  }

  const lastUpdate = lastUpdateDate(info);
  if (lastUpdate) {
    const days = Math.floor((now.getTime() - lastUpdate.getTime()) / DAY_MS);
    if (days >= UPDATE_STALE_DAYS) {
      push({
        id: "windows-update",
        severity: "warning",
        title: t("Windows sem atualizar há tempo"),
        detail: t("A última atualização instalada foi há {days} dias.", { days }),
        action: { label: t("Abrir Windows Update"), command: "start ms-settings:windowsupdate" },
      });
    }
  }

  const temp = folders
    .filter((f) => f.id === "temp-user" || f.id === "temp-win")
    .reduce((sum, f) => sum + (f.cleanableBytes ?? f.sizeBytes ?? 0), 0);
  if (temp >= TEMP_BYTES) {
    push({
      id: "temp-files",
      severity: "warning",
      title: t("Arquivos temporários ocupando espaço"),
      detail: t("Há mais de 1,5 GB nas pastas Temp. A limpeza é segura e rápida."),
      action: { label: t("Limpar agora"), to: "/limpeza" },
    });
  }

  if (info.cpuUsage >= 88) {
    push({
      id: "cpu-load",
      severity: "warning",
      title: t("Processador muito ocupado"),
      detail: t("{cpuUsage}% de uso. Veja quais processos estão pesando.", {
        cpuUsage: info.cpuUsage,
      }),
      action: { label: t("Ver processos"), to: "/monitoramento" },
    });
  }

  if (newcomers.length > 0) {
    // O id inclui quais programas são: adiar/ignorar vale para este grupo, e um
    // programa novo depois disso volta a avisar.
    const signature = shortHash(
      newcomers
        .map((n) => n.id)
        .sort()
        .join("|"),
    );
    push({
      id: `startup-new:${signature}`,
      severity: "warning",
      title: tn(
        newcomers.length,
        "{n} programa novo na inicialização",
        "{n} programas novos na inicialização",
      ),
      detail: newcomers.map((n) => n.name).join(", "),
      action: { label: t("Revisar inicialização"), to: "/inicializacao" },
    });
  }

  if (trend.length >= 9) {
    const recent = trend.slice(-6);
    const older = trend.slice(0, Math.min(6, trend.length - 6));
    const avg = (rows: HealthSample[]) => rows.reduce((s, r) => s + r.health, 0) / rows.length;
    if (avg(recent) <= avg(older) - 8) {
      push({
        id: "health-drop",
        severity: "warning",
        title: t("Saúde em queda"),
        detail: t(
          "O índice de saúde caiu em relação às medições anteriores. Veja o que mudou na linha do tempo.",
        ),
        action: { label: t("Ver histórico"), to: "/inteligencia" },
      });
    }
  }

  // Bateria muito desgastada (abaixo de 60%): aviso honesto, sem alarme — é desgaste normal de uso.
  const batterySummary = battery ? summarizeBattery(battery) : null;
  if (batterySummary?.level === "weak") {
    push({
      id: "battery-worn",
      severity: "warning",
      title: t("Bateria muito desgastada"),
      detail: t(
        "Ela segura {healthPct}% da carga original, então a autonomia longe da tomada é bem menor. É desgaste normal de uso; na tomada o notebook funciona igual.",
        { healthPct: batterySummary.healthPct },
      ),
      action: { label: t("Ver bateria"), to: "/sistema" },
    });
  }

  if (uptimeDays(info) >= UPTIME_STALE_DAYS) {
    push({
      id: "uptime",
      severity: "tip",
      title: t("Reinicie o computador"),
      detail: t(
        "Ligado há {uptimeDays} dias sem reiniciar. Reiniciar conclui atualizações e libera memória.",
        { uptimeDays },
      ),
      action: { label: t("Ver opções de energia"), to: "/sistema" },
    });
  }

  if (schedules && !schedules.some((s) => s.enabled)) {
    push({
      id: "schedule",
      severity: "tip",
      title: t("Automatize a manutenção"),
      detail: t("Agende a limpeza para rodar sozinha toda semana, mesmo com o WinCare fechado."),
      action: { label: t("Agendar"), to: "/agendamento" },
    });
  }

  // Ordem estável: severidade, depois a ordem das regras acima.
  return list
    .map((rec, index) => ({ rec, index }))
    .sort(
      (a, b) =>
        SEVERITY_ORDER[a.rec.severity] - SEVERITY_ORDER[b.rec.severity] || a.index - b.index,
    )
    .map(({ rec }) => rec);
}

/* ---------- Adiar / ignorar ---------- */

/** `until` null = ignorada até o usuário restaurar. */
export interface RecommendationDismissal {
  until: number | null;
  at: number;
}

function isDismissed(dismissal: RecommendationDismissal | undefined, now = Date.now()) {
  return !!dismissal && (dismissal.until === null || dismissal.until > now);
}

/** Separa o que aparece do que foi adiado/ignorado pelo usuário. */
export function partitionRecommendations(
  items: Recommendation[],
  dismissed: Record<string, RecommendationDismissal>,
  now = Date.now(),
) {
  const active: Recommendation[] = [];
  const hidden: (Recommendation & { dismissal: RecommendationDismissal })[] = [];
  for (const item of items) {
    const dismissal = dismissed[item.id];
    if (isDismissed(dismissal, now)) hidden.push({ ...item, dismissal: dismissal! });
    else active.push(item);
  }
  return { active, hidden };
}
