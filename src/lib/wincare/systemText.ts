/**
 * Textos da leitura do sistema no idioma atual. O processo principal manda
 * valores (segundos, sim/não, data) e também um texto pronto em português
 * (versões anteriores e demonstração); aqui a tela prefere os valores.
 */
import { intlLocale, t, tn } from "@/lib/i18n";
import type { SystemInfo } from "./types";

type Info = Pick<
  SystemInfo,
  "uptime" | "defenderStatus" | "lastUpdate" | "uptimeSeconds" | "defenderOn" | "lastUpdateAt"
>;

/** "dd/mm/aaaa" (texto antigo do processo principal). */
function parseBrDate(value: string) {
  const m = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  return m ? new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1])) : null;
}

/** Dias ligado (regra "reinicie o PC"). */
export function uptimeDays(info: Info): number {
  if (typeof info.uptimeSeconds === "number") return Math.floor(info.uptimeSeconds / 86400);
  return Number(info.uptime?.match(/^(\d+) dias?/)?.[1] ?? 0);
}

/** "2 dias, 06:14" / "2 days, 06:14". */
export function uptimeText(info: Info): string {
  if (typeof info.uptimeSeconds !== "number") return info.uptime;
  const s = info.uptimeSeconds;
  const days = Math.floor(s / 86400);
  const time = `${String(Math.floor((s % 86400) / 3600)).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`;
  return tn(days, "{n} dia, {time}", "{n} dias, {time}", { time });
}

/** Data da última atualização do Windows (null = desconhecida). */
export function lastUpdateDate(info: Info): Date | null {
  if (info.lastUpdateAt && /^\d{4}-\d{2}-\d{2}$/.test(info.lastUpdateAt)) {
    const [y, m, d] = info.lastUpdateAt.split("-").map(Number);
    return new Date(y, m - 1, d);
  }
  return parseBrDate(info.lastUpdate ?? "");
}

export function lastUpdateText(info: Info): string {
  const date = lastUpdateDate(info);
  if (date) return date.toLocaleDateString(intlLocale());
  if (!info.lastUpdate || info.lastUpdate === "Desconhecida") return t("Desconhecida");
  return info.lastUpdate;
}

/** Proteção em tempo real: true = ligada, false = desligada, null = não se sabe. */
export function defenderOn(info: Info): boolean | null {
  if (typeof info.defenderOn === "boolean") return info.defenderOn;
  const text = (info.defenderStatus || "").toLowerCase();
  if (text.includes("desativ") || text.includes("off") || text === "false") return false;
  if (text.startsWith("ativo")) return true;
  return null;
}

export function defenderText(info: Info): string {
  if (info.defenderStatus === "—") return "—";
  const on = defenderOn(info);
  return on === true ? t("Ativo e atualizado") : on === false ? t("Desativado") : t("Desconhecido");
}
