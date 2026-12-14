import { cn } from "@/lib/utils";
import { driveUsage, formatCapacity } from "@/lib/wincare/drives";
import type { DiskDrive } from "@/lib/wincare/types";

import { t } from "@/lib/i18n";

const FILL = {
  ok: "bg-primary",
  warn: "bg-warning",
  full: "bg-destructive",
} as const;

const TEXT = {
  ok: "text-foreground",
  warn: "text-warning",
  full: "text-destructive",
} as const;

/**
 * Uso das unidades: uma linha por unidade com barra de ocupação (cor muda perto
 * de encher), espaço livre e capacidade. Total geral no topo para comparar.
 */
export function DriveUsageList({ disks }: { disks: DiskDrive[] }) {
  const rows = disks.map(driveUsage);
  const total = rows.reduce((n, r) => n + r.totalGb, 0);
  const free = rows.reduce((n, r) => n + r.freeGb, 0);
  const attention = rows.filter((r) => r.level !== "ok").length;

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground" data-testid="drive-usage-total">
        {t("{free} livres de {total} em {count}", {
          free: formatCapacity(free),
          total: formatCapacity(total),
          count: rows.length === 1 ? t("1 unidade") : t("{n} unidades", { n: rows.length }),
        })}
        {attention > 0 && (
          <span className="font-medium text-warning">
            {" · "}
            {attention === 1 ? t("1 quase cheia") : t("{n} quase cheias", { n: attention })}
          </span>
        )}
      </p>
      <ul aria-label={t("Uso das unidades")} className="space-y-2">
        {rows.map((r) => (
          <li
            key={r.letter}
            className="surface-inset grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 px-3 py-2.5"
          >
            <span
              aria-hidden
              className={cn(
                "flex size-9 items-center justify-center rounded-lg bg-muted/60 text-sm font-semibold tabular-nums",
                r.level === "full" && "bg-destructive/15 text-destructive",
                r.level === "warn" && "bg-warning/15 text-warning",
              )}
            >
              {r.letter}
            </span>
            <div className="min-w-0">
              <p className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
                <span className="truncate" title={r.model}>
                  {r.model}
                </span>
                {r.type && (
                  <span className="shrink-0 rounded-full border border-border/70 px-1.5 text-[10px] font-semibold text-muted-foreground">
                    {r.type}
                  </span>
                )}
              </p>
              <p className="text-xs text-muted-foreground tabular-nums">
                {t("{free} livres de {total}", {
                  free: formatCapacity(r.freeGb),
                  total: formatCapacity(r.totalGb),
                })}
              </p>
            </div>
            <span className={cn("text-right text-base font-semibold tabular-nums", TEXT[r.level])}>
              {Math.round(r.usedPct)}%<span className="sr-only"> {t("usado")}</span>
            </span>
            <div
              role="meter"
              aria-label={t("Unidade {letter} usada", { letter: r.letter })}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(r.usedPct)}
              aria-valuetext={t("{pct}% usado, {free} livres de {total}", {
                pct: Math.round(r.usedPct),
                free: formatCapacity(r.freeGb),
                total: formatCapacity(r.totalGb),
              })}
              className="col-span-3 h-2 overflow-hidden rounded-full bg-muted"
            >
              <div
                className={cn("h-full rounded-full transition-[width] duration-700", FILL[r.level])}
                style={{ width: `${Math.min(100, r.usedPct)}%` }}
              />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
