import { useSyncExternalStore } from "react";

import { t } from "@/lib/i18n";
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

/** O problema, com o conselho e a ação dele, e quanto pesou na nota. */
export interface HealthFactor extends Recommendation {
  points: number;
  /** A nota sem este problema. */
  after: number;
}

/** O que é lido para dar a nota. */
const HEALTH_AREAS = [
  "antivirus",
  "windowsUpdate",
  "diskState",
  "diskSpace",
  "startup",
  "tempFiles",
] as const;
export type HealthArea = (typeof HEALTH_AREAS)[number];

export function healthAreaLabel(area: HealthArea) {
  switch (area) {
    case "antivirus":
      return t("antivírus");
    case "windowsUpdate":
      return t("Windows Update");
    case "diskState":
      return t("estado dos discos");
    case "diskSpace":
      return t("espaço em disco");
    case "startup":
      return t("inicialização");
    case "tempFiles":
      return t("arquivos temporários");
  }
}

function areaOf(id: string): HealthArea | null {
  if (id === "smart" || id.startsWith("disk-health:")) return "diskState";
  if (id.startsWith("disk-")) return "diskSpace";
  if (id.startsWith("boot-")) return "startup";
  if (id === "defender") return "antivirus";
  if (id === "windows-update") return "windowsUpdate";
  if (id === "temp-files") return "tempFiles";
  return null;
}

export interface Health {
  score: number;
  /** O que tirou pontos, do maior para o menor. */
  factors: HealthFactor[];
  /** O que não deu para ler (não tira pontos, mas a tela avisa). */
  unread: HealthArea[];
}

/** O que foi lido e não tirou pontos. */
export function healthyAreas({ factors, unread }: Health): HealthArea[] {
  const lost = new Set(factors.map((f) => areaOf(f.id)));
  return HEALTH_AREAS.filter((area) => !lost.has(area) && !unread.includes(area));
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

type Loss = { rec: Recommendation; points: number };

function measure(recs: Recommendation[]) {
  const losses: Loss[] = [];
  let failing: Loss | null = null;
  let space = 0;
  for (const rec of recs) {
    const weight = weigh(rec);
    if (!weight) continue;
    const loss = { rec, points: weight.points };
    if (weight.group === "failing") {
      if (!failing || loss.points > failing.points) failing = loss;
      continue;
    }
    if (weight.group === "space") {
      loss.points = Math.min(loss.points, SPACE_CAP - space);
      space += loss.points;
      if (loss.points <= 0) continue;
    }
    losses.push(loss);
  }
  if (failing) losses.push(failing);
  losses.sort((a, b) => b.points - a.points);
  const lost = losses.reduce((sum, l) => sum + l.points, 0);
  return { score: Math.max(0, 100 - lost), losses };
}

/** Recebe todas as recomendações: adiar uma esconde o aviso, não o problema. */
export function computeHealth(recs: Recommendation[], unread: HealthArea[] = []): Health {
  const { score, losses } = measure(recs);
  // Refaz a conta sem o problema: com limite por espaço, resolver um disco nem
  // sempre devolve os pontos que ele tirou.
  const factors = losses.map(({ rec, points }) => ({
    ...rec,
    points,
    after: measure(recs.filter((r) => r !== rec)).score,
  }));
  return { score, factors, unread };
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
