/*
 * Bandeja e alertas no modo demonstração (navegador): sem processo principal,
 * as opções ficam só nesta sessão e as leituras vêm dos dados simulados.
 * Textos dos alertas iguais aos de src-tauri/src/alerts.rs.
 */
import type { ActiveAlert, AlertType, BackgroundSettingsPatch, BackgroundState } from "./types";

import { t, tn } from "@/lib/i18n";
const DAY = 86_400_000;
const UPDATE_STALE_DAYS = 45;

const demo = {
  closeToTray: false,
  weeklyReport: true,
  openAtLogin: false,
  monitorEnabled: true,
  types: {
    diskHealth: true,
    disk: true,
    temperature: true,
    defender: true,
    windowsUpdate: true,
    diskGrowth: true,
    newProgram: true,
    windowsUpdateBusy: true,
  } as Record<AlertType, boolean>,
  snoozeUntil: 0,
  lastCheckAt: 0,
};

const listeners = new Set<(state: BackgroundState) => void>();

function parseBrDate(value: string) {
  const m = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  return m ? new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1])).getTime() : null;
}

export function demoBackgroundState(lastUpdate: string, now = Date.now()): BackgroundState {
  const at = demo.lastCheckAt || now;
  const last = parseBrDate(lastUpdate);
  const days = last ? Math.floor((now - last) / DAY) : null;
  const active: ActiveAlert[] = [];
  if (
    demo.monitorEnabled &&
    demo.types.windowsUpdate &&
    days !== null &&
    days >= UPDATE_STALE_DAYS
  ) {
    active.push({
      type: "windowsUpdate",
      title: t("Windows sem atualizar há {days} dias", { days }),
      body: t(
        "Atualizações corrigem falhas de segurança. Abra o Windows Update para ficar em dia.",
      ),
      short: t("Windows sem atualizar há {days} dias", { days }),
      since: at,
      route: "/",
    });
  }
  const check = (summary: string) => ({ at, summary, ok: true });
  return {
    ok: true,
    supported: { tray: false, notifications: false, openAtLogin: false },
    closeToTray: demo.closeToTray,
    weeklyReport: demo.weeklyReport,
    openAtLogin: { supported: false, enabled: demo.openAtLogin },
    launchedHidden: false,
    monitor: {
      enabled: demo.monitorEnabled,
      types: { ...demo.types },
      snoozeUntil: demo.snoozeUntil > now ? demo.snoozeUntil : 0,
      lastCheckAt: at,
      checks: {
        diskHealth: check(t("2 discos sem problema no Windows")),
        disk: check(t("C: 133 GB livres (72% usado)")),
        temperature: check("CPU 48 °C · GPU 52 °C"),
        defender: check(t("Proteção em tempo real ligada")),
        windowsUpdate: check(
          days === null
            ? t("Não foi possível ler o Windows Update")
            : tn(days, "Última atualização há {n} dia", "Última atualização há {n} dias"),
        ),
        diskGrowth: check(t("2 unidades vigiadas (aviso com +1 GB em 30 min)")),
        newProgram: check(t("142 programas conhecidos")),
        windowsUpdateBusy: check(t("TiWorker: 17% do processador agora")),
      },
      active,
    },
  };
}

export function demoUpdateBackground(patch: BackgroundSettingsPatch, lastUpdate: string) {
  if (typeof patch.closeToTray === "boolean") demo.closeToTray = patch.closeToTray;
  if (typeof patch.weeklyReport === "boolean") demo.weeklyReport = patch.weeklyReport;
  if (typeof patch.openAtLogin === "boolean") demo.openAtLogin = patch.openAtLogin;
  if (typeof patch.monitorEnabled === "boolean") demo.monitorEnabled = patch.monitorEnabled;
  for (const [type, value] of Object.entries(patch.types ?? {})) {
    if (typeof value === "boolean") demo.types[type as AlertType] = value;
  }
  return emit(lastUpdate);
}

export function demoCheckNow(lastUpdate: string) {
  demo.lastCheckAt = Date.now();
  return emit(lastUpdate);
}

export function demoSnooze(hours: number, lastUpdate: string) {
  demo.snoozeUntil = hours > 0 ? Date.now() + hours * 3_600_000 : 0;
  return emit(lastUpdate);
}

function emit(lastUpdate: string) {
  const state = demoBackgroundState(lastUpdate);
  listeners.forEach((listener) => listener(state));
  return state;
}

export function onDemoBackgroundChanged(listener: (state: BackgroundState) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
