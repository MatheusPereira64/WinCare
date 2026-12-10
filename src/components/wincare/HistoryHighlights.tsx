import { Link } from "@tanstack/react-router";
import { ArrowRight, History, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { describeSummary, formatHealthDelta, summarizePeriod } from "@/lib/wincare/history";
import { TONE_TEXT } from "@/lib/wincare/tone";
import { useMaintenanceHistory } from "@/lib/wincare/useMaintenanceHistory";
import { Panel, PanelHeader } from "./Panel";

import { t } from "@/lib/i18n";
const DAYS = 30;

/** Dashboard: o que o WinCare fez nos últimos 30 dias, com atalho para o Histórico. */
export function HistoryHighlights() {
  const resource = useMaintenanceHistory();
  const data = resource.data;
  const summary = data ? summarizePeriod(data, DAYS, data.loadedAt) : null;
  const sentence = summary ? describeSummary(summary) : null;
  const health = summary?.health;

  let description: string;
  if (resource.status === "loading") description = t("Lendo o histórico de manutenção…");
  else if (resource.status === "error") description = t("Não foi possível ler o histórico agora.");
  else if (sentence) description = t("Nos últimos {DAYS} dias: {sentence}.", { DAYS, sentence });
  else description = t("Nenhuma limpeza, remoção ou reparo nos últimos {DAYS} dias.", { DAYS });

  return (
    <Panel className="@container" role="region" aria-labelledby="history-highlights-title">
      <PanelHeader
        icon={History}
        size="sm"
        title={t("O que o WinCare já fez")}
        titleId="history-highlights-title"
        description={
          <>
            {resource.status === "loading" && (
              <Loader2 aria-hidden className="mr-1.5 inline size-3.5 animate-spin align-[-2px]" />
            )}
            {description}
            {health?.delta != null && health.start != null && (
              <>
                {" "}
                {t("Saúde: {start}% → {current}%", {
                  start: health.start,
                  current: health.current,
                })}{" "}
                <span
                  className={cn(
                    "font-medium",
                    TONE_TEXT[
                      health.delta > 0 ? "success" : health.delta < 0 ? "danger" : "neutral"
                    ],
                  )}
                >
                  ({formatHealthDelta(health.delta)})
                </span>
                .
              </>
            )}
          </>
        }
        actions={
          <Button asChild variant="secondary" size="sm">
            <Link to="/historico">
              {t("Ver histórico")} <ArrowRight />
            </Link>
          </Button>
        }
      />
    </Panel>
  );
}
