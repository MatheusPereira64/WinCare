import { useEffect, useState } from "react";

import type { SystemInfo } from "./types";

export interface LiveSample {
  cpu: number;
  memory: number;
  temperature: number | null;
}

const MAX = 40;
/** Guardadas fora da tela: o gráfico não recomeça ao voltar ao Início. */
let samples: LiveSample[] = [];
let lastInfo: SystemInfo | null = null;

/** Últimas leituras (cerca de 2 minutos) para os gráficos ao vivo. */
export function useLiveSamples(info: SystemInfo, loading: boolean) {
  const [list, setList] = useState(samples);

  useEffect(() => {
    if (loading || info === lastInfo) return;
    lastInfo = info;
    samples = [
      ...samples,
      {
        cpu: info.cpuUsage,
        memory: info.memoryUsage,
        temperature: typeof info.cpuTemperature === "number" ? info.cpuTemperature : null,
      },
    ].slice(-MAX);
    setList(samples);
  }, [info, loading]);

  return list;
}
