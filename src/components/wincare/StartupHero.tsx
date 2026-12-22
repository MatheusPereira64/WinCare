import type { ReactNode } from "react";
import { TrendingDown, TrendingUp } from "lucide-react";

import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { StartupDiagnosis } from "@/lib/wincare/startupAdvice";
import { bootChangeMs, bootTotalMs, formatDuration, type BootTimes } from "./BootTimesPanel";
import { Panel } from "./Panel";

import { t, tn } from "@/lib/i18n";
const LOAD = {
  light: { tint: "bg-tint-success", title: () => t("Poucos programas abrem sozinhos") },
  moderate: { tint: "bg-tint-warning", title: () => t("Dá para ligar mais rápido") },
  heavy: { tint: "bg-tint-danger", title: () => t("Programas demais abrem sozinhos") },
} as const;

/** Quanto o PC levou para ligar e se há o que melhorar. */
export function StartupHero({
  diagnosis,
  boots,
  action,
}: {
  /** null: ainda lendo a lista de programas. */
  diagnosis: StartupDiagnosis | null;
  /** undefined: ainda lendo; null: o Windows não informou. */
  boots: BootTimes | null | undefined;
  action?: ReactNode;
}) {
  const latest = boots?.boots[0];
  const change = boots ? bootChangeMs(boots) : null;
  const Trend = (change ?? 0) < 0 ? TrendingDown : TrendingUp;

  return (
    <Panel
      className={cn(
        "bg-none transition-colors duration-500 @2xl/main:p-8",
        diagnosis ? LOAD[diagnosis.load].tint : "bg-card",
      )}
    >
      <div className="grid items-center gap-x-12 gap-y-6 @3xl/main:grid-cols-[auto_1fr]">
        {boots === undefined ? (
          <Skeleton aria-hidden className="h-24 w-56 rounded-2xl" />
        ) : latest ? (
          <div>
            <p className="text-sm text-muted-foreground">{t("Da última vez, o PC levou")}</p>
            <p className="mt-1 text-6xl leading-none font-semibold tracking-tight tabular-nums">
              {formatDuration(bootTotalMs(latest))}
            </p>
            <p className="mt-2 text-sm text-muted-foreground">
              {latest.readyMs === null ? t("até a tela de entrada") : t("para ficar pronto")}
            </p>
          </div>
        ) : diagnosis ? (
          <div>
            <p className="text-6xl leading-none font-semibold tracking-tight tabular-nums">
              {diagnosis.enabledCount}
            </p>
            <p className="mt-2 text-sm text-muted-foreground">
              {tn(diagnosis.enabledCount, "programa abre sozinho", "programas abrem sozinhos")}
            </p>
          </div>
        ) : null}

        <div className="min-w-0 space-y-4">
          <div>
            <h2 className="text-2xl font-semibold tracking-tight text-balance @xl/main:text-3xl">
              {diagnosis ? LOAD[diagnosis.load].title() : t("Lendo o que abre com o Windows…")}
            </h2>
            {diagnosis && (
              <p className="mt-1.5 text-base text-muted-foreground">
                {tn(
                  diagnosis.enabledCount,
                  "{n} programa abre junto com o Windows.",
                  "{n} programas abrem junto com o Windows.",
                )}{" "}
                {diagnosis.highImpactEnabled > 0 &&
                  tn(
                    diagnosis.highImpactEnabled,
                    "{n} pesa ou costuma pesar.",
                    "{n} pesam ou costumam pesar.",
                  )}
              </p>
            )}
          </div>
          {change !== null && Math.abs(change) >= 1000 && (
            <p
              className={cn(
                "flex items-center gap-2 text-sm font-medium",
                change < 0 ? "text-success" : "text-warning",
              )}
            >
              <Trend aria-hidden className="size-4.5 shrink-0" />
              {change < 0
                ? t("{time} mais rápido desde a sua última mudança", {
                    time: formatDuration(-change),
                  })
                : t("{time} mais lento desde a sua última mudança", {
                    time: formatDuration(change),
                  })}
            </p>
          )}
          {action}
        </div>
      </div>
    </Panel>
  );
}
