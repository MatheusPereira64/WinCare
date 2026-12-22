import { useSyncExternalStore } from "react";

import type { Recommendation } from "./recommendations";

/*
 * Nota de saúde (0 a 100): começa em 100 e perde pontos por problema
 * encontrado pelas recomendações. Uso momentâneo (processador, memória, placa
 * de vídeo, temperatura) não entra: jogar ou abrir programas não é doença.
 *
 * Todo problema crítico que entra na conta tira mais de 20 pontos, para nunca
 * aparecer junto de "Sistema saudável" (80 ou mais).
 */

/** Muda quando a conta muda: notas de versões diferentes não se comparam. */
export const HEALTH_MODEL = 2;
export const HEALTHY_FROM = 80;
/** Várias unidades cheias somam, mas só até aqui. */
const SPACE_CAP = 35;

export interface HealthFactor {
  id: string;
  title: string;
  points: number;
}

export interface Health {
  score: number;
  /** O que tirou pontos, do maior para o menor. */
  factors: HealthFactor[];
  /** O que não deu para ler (não tira pontos, mas a tela avisa). */
  unread: string[];
}

type Group = "failing" | "space" | "other";

function weigh(rec: Recommendation): { points: number; group: Group } | null {
  const critical = rec.severity === "critical";
  // O status SMART e a avaliação do Windows falam do mesmo disco.
  if (rec.id === "smart" || rec.id.startsWith("disk-health:"))
    return { points: critical ? 50 : 15, group: "failing" };
  if (rec.id.startsWith("disk-")) return { points: critical ? 25 : 8, group: "space" };
  switch (rec.id) {
    case "defender":
      return { points: 35, group: "other" };
    case "boot-heavy":
      return { points: 21, group: "other" };
    case "windows-update":
      return { points: 10, group: "other" };
    case "battery-worn":
      return { points: 5, group: "other" };
    case "boot-apps":
    case "temp-files":
      return { points: 4, group: "other" };
    default:
      return null;
  }
}

/** Recebe todas as recomendações: adiar uma esconde o aviso, não o problema. */
export function computeHealth(recs: Recommendation[], unread: string[] = []): Health {
  const factors: HealthFactor[] = [];
  let failing: HealthFactor | null = null;
  let space = 0;
  for (const rec of recs) {
    const weight = weigh(rec);
    if (!weight) continue;
    const factor = { id: rec.id, title: rec.title, points: weight.points };
    if (weight.group === "failing") {
      if (!failing || factor.points > failing.points) failing = factor;
      continue;
    }
    if (weight.group === "space") {
      factor.points = Math.min(factor.points, SPACE_CAP - space);
      space += factor.points;
      if (factor.points <= 0) continue;
    }
    factors.push(factor);
  }
  if (failing) factors.push(failing);
  factors.sort((a, b) => b.points - a.points);
  const lost = factors.reduce((sum, f) => sum + f.points, 0);
  return { score: Math.max(0, 100 - lost), factors, unread };
}

let current: Health | null = null;
let serialized = "";
const listeners = new Set<() => void>();

/** Publica a nota para todas as telas. Devolve true quando algo mudou. */
export function publishHealth(health: Health) {
  const next = JSON.stringify(health);
  if (next === serialized) return false;
  serialized = next;
  current = health;
  listeners.forEach((listener) => listener());
  return true;
}

/** null enquanto as leituras não terminam. */
export function useHealth(): Health | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => null,
  );
}
