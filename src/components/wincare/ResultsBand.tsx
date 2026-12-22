import { Link } from "@tanstack/react-router";
import { ArrowRight, Sparkles } from "lucide-react";

import { Button } from "@/components/ui/button";
import { healthInPeriod, summarizePeriod } from "@/lib/wincare/history";
import { formatBytes } from "@/lib/wincare/report";
import { useMaintenanceHistory } from "@/lib/wincare/useMaintenanceHistory";
import { AreaChart } from "./AreaChart";
import { IconChip } from "./IconChip";
import { Panel } from "./Panel";

import { t, tn } from "@/lib/i18n";

const DAYS = 30;

/** Início: o que o WinCare já fez pela pessoa nos últimos 30 dias. */
export function ResultsBand() {
  const { data } = useMaintenanceHistory();
  if (!data) return null;
  const summary = summarizePeriod(data, DAYS, data.loadedAt);
  const removed = summary.programsRemoved.length;
  const health = healthInPeriod(data.health, DAYS, data.loadedAt).map((d) => Math.round(d.avg));
  const nothing = !summary.freedBytes && !removed && !summary.repairs;

  return (
    <Panel aria-label={t("Resultados")} role="region" className="animate-content-in">
      <div className="flex flex-wrap items-center gap-x-10 gap-y-5">
        <div className="flex min-w-0 items-center gap-4">
          <IconChip icon={Sparkles} size="lg" className="bg-data-1/15 text-data-1" />
          {nothing ? (
            <p className="max-w-md text-sm text-muted-foreground">
              {t("Quando você limpar ou reparar algo, o resultado aparece aqui.")}
            </p>
          ) : (
            <div>
              <p className="text-sm text-muted-foreground">{t("Em 30 dias, o WinCare liberou")}</p>
              <p className="text-3xl leading-tight font-semibold tracking-tight tabular-nums">
                {summary.estimatedBytes > 0 && "≈ "}
                {formatBytes(summary.freedBytes)}
              </p>
            </div>
          )}
        </div>
        {!nothing && (
          <dl className="flex gap-8">
            <Count n={removed} label={tn(removed, "programa removido", "programas removidos")} />
            <Count
              n={summary.repairs}
              label={tn(summary.repairs, "reparo feito", "reparos feitos")}
            />
          </dl>
        )}
        {health.length > 1 && (
          <div className="min-w-40 flex-1">
            <AreaChart
              grid={false}
              className="h-12"
              series={[{ values: health, className: "text-data-1" }]}
            />
            <p className="mt-1.5 text-sm text-muted-foreground">
              {t("Saúde do PC: de {from} para {to}", {
                from: health[0],
                to: health[health.length - 1],
              })}
            </p>
          </div>
        )}
        <Button asChild variant="ghost" size="sm" className="ml-auto rounded-full">
          <Link to="/historico">
            {t("Ver histórico")} <ArrowRight />
          </Link>
        </Button>
      </div>
    </Panel>
  );
}

function Count({ n, label }: { n: number; label: string }) {
  return (
    <div className="flex flex-col-reverse">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-2xl leading-tight font-semibold tabular-nums">{n}</dd>
    </div>
  );
}
