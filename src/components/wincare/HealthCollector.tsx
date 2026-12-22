import { useEffect, useState } from "react";

import { recordHealth } from "@/lib/wincare/bridge";
import { computeHealth, publishHealth } from "@/lib/wincare/health";
import { publishRecommendations } from "@/lib/wincare/notices";
import { onPageVisible, pageHidden } from "@/lib/wincare/pageVisibility";
import { invalidateSystemData } from "@/lib/wincare/systemData";
import type { SystemInfo } from "@/lib/wincare/types";
import { useRecommendations } from "@/lib/wincare/useRecommendations";
import { useSystemInfo } from "@/lib/wincare/useSystem";

const REREAD_MS = 30 * 60_000;
const RECORD_MS = 5 * 60_000;

/**
 * Calcula a nota de saúde e a publica para as telas, a bandeja e o histórico.
 * Aberto direto na bandeja, espera a janela aparecer: nada de varrer o disco
 * escondido.
 */
export function HealthCollector() {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!pageHidden()) setSeen(true);
    return onPageVisible(() => setSeen(true));
  }, []);
  return seen ? <Collector /> : null;
}

function Collector() {
  return <HealthPublisher info={useSystemInfo(8000)} />;
}

/** `paused`: janela que some sem o navegador avisar (painel da bandeja). */
export function HealthPublisher({ info, paused }: { info: SystemInfo; paused?: boolean }) {
  const { all, active, ready, unread } = useRecommendations(info);
  const health = ready ? computeHealth(all, unread) : null;
  const score = health?.score ?? null;

  useEffect(() => {
    if (!health) return;
    publishHealth(health);
    publishRecommendations(active);
  });

  useEffect(() => {
    if (score === null) return;
    const send = () => {
      if (!pageHidden() && !paused) recordHealth(score);
    };
    send();
    const timer = window.setInterval(send, RECORD_MS);
    return () => window.clearInterval(timer);
  }, [score, paused]);

  // Aberto por horas: lê de novo de tempos em tempos, só com a janela à vista.
  useEffect(() => {
    if (paused) return;
    const timer = window.setInterval(() => {
      if (!pageHidden()) invalidateSystemData();
    }, REREAD_MS);
    return () => window.clearInterval(timer);
  }, [paused]);

  return null;
}
