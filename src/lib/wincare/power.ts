import { getNative, isNative } from "./bridge";

import { intlLocale, t } from "@/lib/i18n";

/** Igual ao power.rs: de 1 minuto a 24 horas. */
const MIN_SHUTDOWN_MIN = 1;
export const MAX_SHUTDOWN_MIN = 24 * 60;

export interface PowerState {
  ok: boolean;
  /** Quando o PC desliga (ms desde 1970); null = nada agendado. */
  deadline: number | null;
  reason?: string;
}

interface PowerBridge {
  powerState?: () => Promise<PowerState>;
  scheduleShutdown?: (seconds: number) => Promise<PowerState>;
  cancelShutdown?: () => Promise<{ ok: boolean; reason?: string }>;
}

const bridge = () => getNative() as (ReturnType<typeof getNative> & PowerBridge) | null;

// Demonstração no navegador: só guarda o horário, não desliga nada.
let demoDeadline: number | null = null;

export function validShutdownMinutes(minutes: number) {
  return Number.isInteger(minutes) && minutes >= MIN_SHUTDOWN_MIN && minutes <= MAX_SHUTDOWN_MIN;
}

export async function powerState(): Promise<PowerState> {
  const native = bridge();
  if (native?.powerState) return native.powerState();
  if (isNative()) return { ok: false, deadline: null };
  if (demoDeadline !== null && demoDeadline <= Date.now()) demoDeadline = null;
  return { ok: true, deadline: demoDeadline };
}

export async function scheduleShutdown(minutes: number): Promise<PowerState> {
  if (!validShutdownMinutes(minutes)) {
    return {
      ok: false,
      deadline: null,
      reason: t("Escolha um tempo entre 1 minuto e 24 horas."),
    };
  }
  const native = bridge();
  if (native?.scheduleShutdown) return native.scheduleShutdown(minutes * 60);
  demoDeadline = Date.now() + minutes * 60_000;
  return { ok: true, deadline: demoDeadline };
}

export async function cancelShutdown(): Promise<{ ok: boolean; reason?: string }> {
  const native = bridge();
  if (native?.cancelShutdown) return native.cancelShutdown();
  demoDeadline = null;
  return { ok: true };
}

/** "2 h 30 min", "45 min", "1 h". */
export function formatDurationMinutes(minutes: number) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `${m} min`;
  return m ? `${h} h ${String(m).padStart(2, "0")} min` : `${h} h`;
}

/** "1:12:05" ou "04:59" até o desligamento. */
export function formatCountdown(ms: number) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(s)}` : `${two(m)}:${two(s)}`;
}

/** "às 21:30 de hoje", "às 01:15 de amanhã". */
export function describeShutdownTime(at: number, now = Date.now()) {
  const time = new Date(at).toLocaleTimeString(intlLocale(), {
    hour: "2-digit",
    minute: "2-digit",
  });
  const day = (ts: number) => {
    const d = new Date(ts);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  const diff = Math.round((day(at) - day(now)) / 86_400_000);
  if (diff <= 0) return t("às {time} de hoje", { time });
  if (diff === 1) return t("às {time} de amanhã", { time });
  return t("às {time} de {date}", {
    time,
    date: new Date(at).toLocaleDateString(intlLocale(), { day: "numeric", month: "short" }),
  });
}
