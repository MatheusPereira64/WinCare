import { useEffect, useMemo, useRef, useState } from "react";

import { isNative, onBackgroundChanged } from "./bridge";
import type { HealthArea } from "./health";
import { useIntel } from "./intelligenceStore";
import { buildRecommendations, partitionRecommendations } from "./recommendations";
import { useStore } from "./store";
import { defenderOn, lastUpdateDate } from "./systemText";
import {
  loadBattery,
  loadDiskHealth,
  loadDisks,
  loadDiskUsageFolders,
  loadSchedules,
  loadStartupItems,
  invalidateSystemData,
  useSystemDataVersion,
} from "./systemData";
import type {
  BatteryReport,
  DiskUsageFolder,
  PhysicalDiskHealth,
  ScheduleEntry,
  StartupItem,
  SystemInfo,
} from "./types";
import { isSystemInfoLoading, useDisks } from "./useSystem";

let lastDiskHealthRefresh = 0;

/**
 * Junta tudo o que o motor de recomendações usa e separa o que aparece do que
 * o usuário adiou/ignorou. Leituras pesadas vêm do cache compartilhado
 * (systemData); `deferMs` adia essas leituras ao abrir a tela.
 */
export function useRecommendations(info: SystemInfo, { deferMs = 0 }: { deferMs?: number } = {}) {
  const disks = useDisks();
  const trend = useIntel((s) => s.samples);
  const startupNewIds = useIntel((s) => s.startupNewIds);
  const startupKnown = useIntel((s) => s.startupKnown);
  const dismissed = useStore((s) => s.dismissedRecommendations);
  const [startup, setStartup] = useState<StartupItem[] | undefined>(undefined);
  const [folders, setFolders] = useState<DiskUsageFolder[]>([]);
  const [schedules, setSchedules] = useState<ScheduleEntry[] | null>(null);
  const [battery, setBattery] = useState<BatteryReport | null>(null);
  const [diskHealth, setDiskHealth] = useState<PhysicalDiskHealth[] | null>(null);
  // Primeira rodada de leituras completa, e o que falhou nela.
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState<HealthArea[]>([]);
  // Invalidação (checkup, mudança na inicialização, limpeza) = ler de novo na hora.
  const dataVersion = useSystemDataVersion();

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      // Cada leitura é independente: se uma falhar, as regras dela só não rodam.
      void loadStartupItems().then(
        (items) => !cancelled && setStartup(items),
        () => {},
      );
      void loadDiskUsageFolders().then(
        (items) => !cancelled && setFolders(items),
        () => {},
      );
      void loadSchedules().then(
        (items) => !cancelled && setSchedules(items),
        () => {},
      );
      void loadBattery().then(
        (report) => !cancelled && setBattery(report),
        () => {},
      );
      void loadDiskHealth().then(
        (out) => !cancelled && setDiskHealth(out?.disks ?? null),
        () => {},
      );
      const checks: [HealthArea, Promise<boolean>][] = [
        ["startup", loadStartupItems().then(() => true)],
        ["tempFiles", loadDiskUsageFolders().then(() => true)],
        ["diskSpace", loadDisks().then((rows) => rows.length > 0)],
        ["diskState", loadDiskHealth().then((out) => !!out || !isNative())],
      ];
      void Promise.allSettled([...checks.map(([, p]) => p), loadBattery()]).then((results) => {
        if (cancelled) return;
        setFailed(
          checks
            .filter((_, i) => {
              const r = results[i];
              return r.status === "rejected" || !r.value;
            })
            .map(([area]) => area),
        );
        setReady(true);
      });
    }, deferMs);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [deferMs, dataVersion]);

  // O alerta de disco com problema não notifica com a janela em foco (conta com
  // este painel): se o segundo plano achou e a leitura daqui ainda não mostra,
  // lê de novo — no máximo a cada 10 min (na histerese o alerta segue ligado).
  const diskHealthRef = useRef(diskHealth);
  diskHealthRef.current = diskHealth;
  useEffect(
    () =>
      onBackgroundChanged((state) => {
        const alert = state.monitor.active.some((a) => a.type === "diskHealth");
        const shown = (diskHealthRef.current ?? []).some((d) =>
          ["warn", "bad"].includes(d.assessment.level),
        );
        if (!alert || shown || Date.now() - lastDiskHealthRefresh < 10 * 60_000) return;
        lastDiskHealthRefresh = Date.now();
        invalidateSystemData("diskHealth");
      }),
    [],
  );

  const newcomers = useMemo(() => {
    const ids = new Set(startupNewIds);
    return startupKnown.filter((k) => ids.has(k.id));
  }, [startupNewIds, startupKnown]);

  const loading = isSystemInfoLoading(info);
  const all = useMemo(
    () =>
      loading
        ? []
        : buildRecommendations({
            info,
            disks,
            schedules,
            startup,
            folders,
            newcomers,
            trend,
            battery,
            diskHealth,
          }),
    [loading, info, disks, schedules, startup, folders, newcomers, trend, battery, diskHealth],
  );

  const { active, hidden } = useMemo(
    () => partitionRecommendations(all, dismissed),
    [all, dismissed],
  );

  const protection = info.otherAntivirus ? true : defenderOn(info);
  const updated = lastUpdateDate(info);
  const unread = useMemo(
    (): HealthArea[] => [
      ...failed,
      ...(protection === null ? (["antivirus"] as const) : []),
      ...(updated ? [] : (["windowsUpdate"] as const)),
    ],
    [failed, protection, updated],
  );

  return { all, active, hidden, loading, ready: ready && !loading, unread };
}
