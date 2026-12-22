import { useEffect } from "react";

import { getNative, SIMULATED_STARTUP } from "@/lib/wincare/bridge";
import {
  detectStartupChanges,
  mergeStartupWatch,
  sampleFromSystem,
} from "@/lib/wincare/intelligence";
import { useHealth } from "@/lib/wincare/health";
import { getIntelState, hydrateIntelligence, intelActions } from "@/lib/wincare/intelligenceStore";
import { pageHidden } from "@/lib/wincare/pageVisibility";
import { useSystemInfo } from "@/lib/wincare/useSystem";

/**
 * Roda no layout raiz: grava a saúde e detecta programa novo na
 * inicialização, em qualquer tela.
 */
export function IntelligenceCollector() {
  const info = useSystemInfo(8000);
  const score = useHealth()?.score ?? null;

  useEffect(() => {
    hydrateIntelligence();
  }, []);

  useEffect(() => {
    if (!info.hostname || info.hostname === "…" || score === null) return;
    intelActions.recordSample(sampleFromSystem(info, score));
  }, [info.hostname, score, info.cpuUsage, info.memoryUsage, info.diskUsage]);

  useEffect(() => {
    let cancelled = false;
    const bootWatch = async () => {
      try {
        const native = getNative();
        const list = native?.listStartup ? await native.listStartup() : SIMULATED_STARTUP;
        if (cancelled || !Array.isArray(list)) return;
        const known = getIntelState().startupKnown;
        const { added } = detectStartupChanges(list, known);
        const merged = mergeStartupWatch(list, known);
        const newIds = known.length === 0 ? [] : added.map((a) => a.id);
        intelActions.setStartupWatch(merged, newIds);
      } catch {
        /* ignore */
      }
    };
    const t = window.setTimeout(() => void bootWatch(), 2500);
    const id = window.setInterval(
      () => {
        if (!pageHidden()) void bootWatch();
      },
      3 * 60 * 1000,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(t);
      window.clearInterval(id);
    };
  }, []);

  return null;
}
