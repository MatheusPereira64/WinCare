import { useSyncExternalStore } from "react";

import { getNative } from "./bridge";
import {
  runSlowCheck,
  SLOW_CHECK_SECONDS,
  type SlowCause,
  type SlowCheckResult,
} from "./slowCheck";
import { actions } from "./store";
import {
  invalidateSystemData,
  loadDisks,
  loadDiskUsageFolders,
  loadSchedules,
  loadStartupItems,
} from "./systemData";
import type { Recommendation } from "./recommendations";

import { t } from "@/lib/i18n";
/*
 * "Verificar meu PC": mede a lentidão de agora (~15 s) e depois lê de novo o
 * que as recomendações usam. NÃO altera nada no computador. A medição vem
 * antes das leituras para elas não pesarem no resultado.
 */

/** O que a tela diz enquanto mede (pelo tempo decorrido). */
const MEASURE_STEPS = [
  { from: 0, label: () => t("Medindo o processador…") },
  { from: 4, label: () => t("Vendo quem está usando a memória…") },
  { from: 8, label: () => t("Medindo o disco…") },
  { from: 11, label: () => t("Conferindo temperatura e Windows Update…") },
];

const READ_STEPS: { label: () => string; run: () => Promise<unknown> }[] = [
  { label: () => t("Lendo o estado do sistema"), run: async () => getNative()?.systemInfo() },
  { label: () => t("Conferindo os discos"), run: loadDisks },
  { label: () => t("Verificando a inicialização"), run: loadStartupItems },
  { label: () => t("Medindo as pastas que enchem o disco"), run: loadDiskUsageFolders },
  { label: () => t("Consultando as rotinas agendadas"), run: loadSchedules },
];

export interface PcCheckState {
  phase: "idle" | "measuring" | "reading";
  startedAt: number;
  /** Leitura em andamento (0-based), na fase "reading". */
  step: number;
  /** Fim da última verificação desta sessão (ms). */
  finishedAt: number | null;
  /** Leituras que falharam (o resto continua). */
  failed: string[];
  slow: SlowCheckResult | null;
  /** Pedido para levar o foco ao resultado (ex.: ao concluir a introdução). */
  focusRequest: number;
}

let state: PcCheckState = {
  phase: "idle",
  startedAt: 0,
  step: 0,
  finishedAt: null,
  failed: [],
  slow: null,
  focusRequest: 0,
};
const listeners = new Set<() => void>();

function set(next: Partial<PcCheckState>) {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}

const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
};

export function usePcCheck() {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => state,
  );
}

/** Progresso (0–100) e frase da etapa: a medição vale 75% da barra. */
export function pcCheckProgress(s: PcCheckState, now: number) {
  if (s.phase === "reading") {
    return {
      percent: 75 + Math.round((s.step / READ_STEPS.length) * 25),
      label: `${READ_STEPS[Math.min(s.step, READ_STEPS.length - 1)].label()}…`,
    };
  }
  const elapsed = Math.max(0, (now - s.startedAt) / 1000);
  const step = [...MEASURE_STEPS].reverse().find((m) => elapsed >= m.from) ?? MEASURE_STEPS[0];
  return {
    percent: Math.min(75, Math.round((elapsed / SLOW_CHECK_SECONDS) * 75)),
    label: step.label(),
  };
}

/** A lista que a tela vai marcando. `from`: segundo da medição; `step`: leitura. */
const CHECKLIST: { label: () => string; from?: number; step?: number }[] = [
  { label: () => t("Processador"), from: 0 },
  { label: () => t("Memória"), from: 4 },
  { label: () => t("Discos"), from: 8 },
  { label: () => t("Temperatura e atualizações"), from: 11 },
  { label: () => t("Inicialização"), step: 0 },
  { label: () => t("Espaço e arquivos temporários"), step: 3 },
];

/** Cada item da verificação: feito, em andamento ou esperando. */
export function pcCheckList(s: PcCheckState, now: number) {
  const elapsed = Math.max(0, (now - s.startedAt) / 1000);
  const active = CHECKLIST.reduce((last, item, i) => {
    const reached =
      s.phase === "reading"
        ? item.step === undefined || s.step >= item.step
        : item.from !== undefined && elapsed >= item.from;
    return reached ? i : last;
  }, 0);
  return CHECKLIST.map((item, i) => ({
    label: item.label(),
    state:
      i < active ? ("done" as const) : i === active ? ("active" as const) : ("waiting" as const),
  }));
}

/** Roda a verificação (ignora o pedido se já houver uma em andamento). */
export async function runPcCheck({ focusResults = false } = {}) {
  if (focusResults) set({ focusRequest: Date.now() });
  if (state.phase !== "idle") return;
  set({ phase: "measuring", startedAt: Date.now(), step: 0, failed: [], slow: null });
  const slow = await runSlowCheck().catch((): SlowCheckResult => ({
    ok: false,
    reason: "read-failed",
    causes: [],
  }));
  set({ phase: "reading", slow });
  // Descarta leituras em cache: a verificação mostra o estado de agora.
  invalidateSystemData();
  const failed: string[] = [];
  for (let i = 0; i < READ_STEPS.length; i++) {
    set({ step: i });
    try {
      await READ_STEPS[i].run();
    } catch {
      failed.push(READ_STEPS[i].label());
    }
  }
  const finishedAt = Date.now();
  actions.setLastCheckupAt(finishedAt);
  set({ phase: "idle", finishedAt, failed });
}

export type Problem =
  | { kind: "cause"; id: string; rank: number; cause: SlowCause }
  | { kind: "recommendation"; id: string; rank: number; rec: Recommendation };

const CAUSE_RANK = { high: 0, medium: 1, low: 2 } as const;
const REC_RANK = { critical: 0, warning: 1, tip: 2 } as const;

/** Mesmo assunto nos dois lados: a medição de agora substitui a leitura avulsa… */
const MEASURED: Record<string, SlowCause["kind"][]> = {
  "ram-high": ["memory"],
  "cpu-load": ["cpu"],
  thermals: ["temperature", "throttle"],
};
/** …e o problema que dura substitui a causa medida. */
const LASTING: Partial<Record<SlowCause["kind"], string[]>> = {
  update: ["windows-update"],
  uptime: ["uptime"],
};

/** Uma lista só, do mais grave para o menos grave, sem repetir o assunto. */
export function mergeProblems(recs: Recommendation[], causes: SlowCause[]): Problem[] {
  const kinds = new Set(causes.map((c) => c.kind));
  const recIds = new Set(recs.map((r) => r.id));
  const list: Problem[] = [
    ...recs
      .filter((r) => !MEASURED[r.id]?.some((kind) => kinds.has(kind)))
      .map((rec) => ({
        kind: "recommendation" as const,
        id: `rec:${rec.id}`,
        rank: REC_RANK[rec.severity],
        rec,
      })),
    ...causes
      .filter((c) => !LASTING[c.kind]?.some((id) => recIds.has(id)))
      .filter((c) => c.kind !== "storage" || !recs.some((r) => r.id.startsWith("disk-")))
      .map((cause) => ({
        kind: "cause" as const,
        id: `cause:${cause.id}`,
        rank: CAUSE_RANK[cause.impact],
        cause,
      })),
  ];
  // sort é estável: no empate, o que dura vem antes do que é de agora.
  return list.sort((a, b) => a.rank - b.rank);
}
