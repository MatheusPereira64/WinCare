/**
 * "Por que meu PC está lento agora?" (electron/slow-check.cjs): o processo
 * principal mede ~15 s e devolve as causas já em ordem de impacto. No
 * navegador (demonstração) devolve um resultado simulado com o mesmo formato.
 */
import { getNative, type MemoryOptimizeResult } from "./bridge";

import { t } from "@/lib/i18n";
export type SlowCauseAction =
  | { type: "end-app"; key: string; label: string; appName: string; count: number }
  | { type: "route"; to: string; label: string }
  | { type: "open"; target: string; label: string }
  | { type: "optimize-memory"; label: string };

export interface SlowCause {
  id: string;
  kind:
    | "cpu"
    | "memory"
    | "disk"
    | "update"
    | "antivirus"
    | "indexer"
    | "temperature"
    | "throttle"
    | "storage"
    | "uptime";
  /** 0–100: a lista vem ordenada por ele. */
  score: number;
  impact: "high" | "medium" | "low";
  title: string;
  detail: string;
  action: SlowCauseAction | null;
}

export interface SlowCheckResult {
  ok: boolean;
  reason?: string;
  at?: number;
  causes: SlowCause[];
  summary?: {
    cpuPct: number | null;
    memPct: number | null;
    diskBusyPct: number | null;
    diskLabel: string | null;
    cpuTemp: number | null;
    gpuTemp: number | null;
    durationSec: number;
  };
}

export interface EndAppResult {
  ok: boolean;
  name?: string;
  ended?: number;
  alreadyClosed?: boolean;
  reason?: string;
}

/** Duração aproximada da medição (a tela mostra o progresso por ela). */
export const SLOW_CHECK_SECONDS = 15;

interface SlowCheckBridge {
  slowCheck?: () => Promise<SlowCheckResult>;
  slowCheckEndApp?: (key: string) => Promise<EndAppResult>;
  optimizeMemory?: () => Promise<MemoryOptimizeResult>;
}

const native = () => getNative() as (ReturnType<typeof getNative> & SlowCheckBridge) | null;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Demonstração: textos iguais aos que electron/slow-check.cjs gera. */
const DEMO_RESULT: SlowCheckResult = {
  ok: true,
  causes: [
    {
      id: "mem:chrome",
      kind: "memory",
      score: 76,
      impact: "high",
      get title() {
        return t("Google Chrome está usando 6,1 GB de memória");
      },
      get detail() {
        return t(
          "Soma de 34 processos; é 38% da memória do PC. A memória está 91% ocupada: o Windows passa a usar o disco no lugar dela e tudo fica lento.",
        );
      },
      action: {
        type: "end-app",
        key: "chrome",
        get label() {
          return t("Encerrar tarefa");
        },
        appName: "Google Chrome",
        count: 34,
      },
    },
    {
      id: "windows-update",
      kind: "update",
      score: 41,
      impact: "medium",
      get title() {
        return t("O Windows Update está instalando atualizações");
      },
      get detail() {
        return t(
          "Usa 14% do processador e 6,2 MB/s do disco. É passageiro: deixe terminar e reinicie quando ele pedir.",
        );
      },
      action: {
        type: "open",
        target: "start ms-settings:windowsupdate",
        get label() {
          return t("Ver Windows Update");
        },
      },
    },
    {
      id: "memory",
      kind: "memory",
      score: 31,
      impact: "medium",
      get title() {
        return t("Memória quase cheia: 91% em uso");
      },
      get detail() {
        return t(
          "O Windows está buscando no disco o que não coube na memória, e isso deixa tudo lento. Feche programas que não está usando.",
        );
      },
      action: {
        type: "optimize-memory",
        get label() {
          return t("Otimizar memória");
        },
      },
    },
    {
      id: "cpu:teams",
      kind: "cpu",
      score: 18,
      impact: "low",
      get title() {
        return t("Microsoft Teams está usando 14% do processador");
      },
      get detail() {
        return t(
          "Soma de 6 processos. Se você não está usando esse programa agora, fechá-lo deixa o PC mais leve.",
        );
      },
      action: {
        type: "end-app",
        key: "ms-teams",
        get label() {
          return t("Encerrar tarefa");
        },
        appName: "Microsoft Teams",
        count: 6,
      },
    },
  ],
  summary: {
    cpuPct: 64,
    memPct: 91,
    diskBusyPct: 48,
    diskLabel: "C:",
    cpuTemp: 71,
    gpuTemp: null,
    durationSec: 14,
  },
};

export async function runSlowCheck(): Promise<SlowCheckResult> {
  const bridge = native();
  if (bridge?.slowCheck) return bridge.slowCheck();
  if (bridge) return { ok: false, reason: "unsupported", causes: [] };
  await wait(SLOW_CHECK_SECONDS * 1000);
  return { ...DEMO_RESULT, at: Date.now() };
}

export async function endSlowApp(key: string, appName: string): Promise<EndAppResult> {
  const bridge = native();
  if (bridge?.slowCheckEndApp) return bridge.slowCheckEndApp(key);
  await wait(600);
  return { ok: true, name: appName, ended: 1 };
}

export async function optimizeMemoryNow(): Promise<{ ok: boolean; message?: string }> {
  const bridge = native();
  if (bridge?.optimizeMemory) {
    const out = await bridge.optimizeMemory();
    return { ok: out.ok, message: out.message ?? out.reason };
  }
  await wait(900);
  return { ok: true, message: t("Liberou cerca de 1,2 GB de memória.") };
}
