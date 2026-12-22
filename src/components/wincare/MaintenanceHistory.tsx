import { useId, useMemo, useState, type ComponentType, type ReactNode } from "react";
import {
  BarChart3,
  Brush,
  CircleAlert,
  HeartPulse,
  ListChecks,
  PackageX,
  Rocket,
  SearchCheck,
  ShieldCheck,
  Table2,
  TrendingDown,
  TrendingUp,
  Wrench,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import {
  formatDuration,
  formatHealthDelta,
  formatShortDate,
  formatTime,
  freedLabel,
  groupByDay,
  KIND_META,
  matchesFilter,
  type PeriodSummary,
  type TimelineFilter,
  type WeekBucket,
} from "@/lib/wincare/history";
import { formatBytes } from "@/lib/wincare/report";
import { TONE_FILL, TONE_TEXT, type Tone } from "@/lib/wincare/tone";
import type { MaintenanceEvent, MaintenanceKind } from "@/lib/wincare/types";
import { ChoiceChips } from "./ChoiceChips";
import { IconChip } from "./IconChip";
import { ListPanel, Panel, PanelHeader } from "./Panel";
import { EmptyState } from "./States";
import { StatusBadge } from "./StatusBadge";

import { intlLocale, t, tn } from "@/lib/i18n";
const KIND_ICON: Record<MaintenanceKind, ComponentType<{ className?: string }>> = {
  cleanup: Brush,
  uninstall: PackageX,
  repair: Wrench,
  check: SearchCheck,
  optimize: Rocket,
  safety: ShieldCheck,
};

/** Tom da nota de saúde (mesma régua do Dashboard: 80+ saudável). */
const healthTone = (value: number): Tone =>
  value >= 80 ? "success" : value >= 60 ? "warning" : "danger";

/* ------------------------------ Resultado do período ------------------------------ */

function Count({
  icon: Icon,
  color,
  value,
  label,
  hint,
}: {
  icon: ComponentType<{ className?: string }>;
  color: string;
  value: ReactNode;
  label: string;
  hint?: ReactNode;
}) {
  return (
    <div className="rounded-2xl border border-border/60 bg-card/60 p-4">
      <dt className="flex items-center gap-2 text-sm text-muted-foreground">
        <Icon aria-hidden className={cn("size-5 shrink-0", color)} />
        {label}
      </dt>
      <dd className="mt-1.5 text-3xl font-semibold tracking-tight tabular-nums">{value}</dd>
      {hint && <dd className="mt-0.5 text-xs text-muted-foreground">{hint}</dd>}
    </div>
  );
}

/** O que o WinCare já fez por este PC no período. */
export function HistoryHero({
  summary,
  lifetime,
  controls,
}: {
  summary: PeriodSummary;
  lifetime?: ReactNode;
  controls: ReactNode;
}) {
  const h = summary.health;
  const names = summary.programsRemoved;
  const TrendIcon = (h?.delta ?? 0) < 0 ? TrendingDown : TrendingUp;

  return (
    <Panel
      className={cn(
        "gap-6 bg-none @2xl/main:p-8",
        summary.freedBytes > 0 ? "bg-tint-data-1" : "bg-tint-primary",
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-base text-muted-foreground">
            {t("Nos últimos {days} dias, o WinCare liberou", { days: summary.days })}
          </h2>
          <p className="mt-1 text-6xl leading-none font-semibold tracking-tight tabular-nums">
            {summary.estimatedBytes > 0 && "≈ "}
            {summary.freedBytes > 0 ? formatBytes(summary.freedBytes) : "0 GB"}
          </p>
          <div className="mt-3">{lifetime}</div>
        </div>
        {controls}
      </div>
      <dl className="grid gap-3 @xl/main:grid-cols-2 @4xl/main:grid-cols-4">
        <Count
          icon={Brush}
          color="text-data-1"
          value={summary.cleanups.toLocaleString(intlLocale())}
          label={t("Limpezas")}
        />
        <Count
          icon={PackageX}
          color="text-data-2"
          value={names.length.toLocaleString(intlLocale())}
          label={t("Programas removidos")}
          hint={
            names.length > 0 && (
              <span className="line-clamp-1" title={names.join(", ")}>
                {names.join(", ")}
              </span>
            )
          }
        />
        <Count
          icon={Wrench}
          color="text-data-3"
          value={summary.repairs.toLocaleString(intlLocale())}
          label={t("Reparos feitos")}
          hint={summary.failed > 0 && tn(summary.failed, "{n} ação falhou", "{n} ações falharam")}
        />
        <Count
          icon={HeartPulse}
          color={h ? TONE_TEXT[healthTone(h.current)] : "text-muted-foreground"}
          value={h ? h.current : "—"}
          label={t("Saúde do PC")}
          hint={
            h?.start != null &&
            h.startDay != null && (
              <span className="flex flex-wrap items-center gap-x-1.5">
                {t("Era {start} em {startDay}", {
                  start: h.start,
                  startDay: formatShortDate(h.startDay),
                })}
                {!!h.delta && (
                  <span
                    className={cn(
                      "inline-flex items-center gap-1 font-medium",
                      TONE_TEXT[h.delta > 0 ? "success" : "danger"],
                    )}
                  >
                    <TrendIcon aria-hidden className="size-3.5" />
                    {formatHealthDelta(h.delta)}
                  </span>
                )}
              </span>
            )
          }
        />
      </dl>
    </Panel>
  );
}

/* ------------------------------ Gráfico semanal ------------------------------ */

type ChartMetric = "freed" | "actions" | "health";

const METRICS: { value: ChartMetric; label: string }[] = [
  {
    value: "freed",
    get label() {
      return t("Espaço liberado");
    },
  },
  {
    value: "actions",
    get label() {
      return t("Manutenções");
    },
  },
  {
    value: "health",
    get label() {
      return t("Saúde");
    },
  },
];

const metricValue = (week: WeekBucket, metric: ChartMetric) =>
  metric === "freed" ? week.freedBytes : metric === "actions" ? week.actions : week.health;

function formatMetric(value: number | null, metric: ChartMetric) {
  if (value == null) return "—";
  if (metric === "freed") return value > 0 ? formatBytes(value) : "0";
  if (metric === "health") return `${value}%`;
  return value.toLocaleString(intlLocale());
}

/** Frase que o Narrador lê no lugar do gráfico. */
function describeChart(weeks: WeekBucket[], metric: ChartMetric) {
  const label = METRICS.find((m) => m.value === metric)!.label;
  const values = weeks.map((w) => metricValue(w, metric));
  const intro = t("{label} por semana, nas últimas {length} semanas.", {
    label,
    length: weeks.length,
  });
  if (metric === "health") {
    const known = weeks.filter((w) => w.health != null);
    if (!known.length) return t("{intro} Sem leituras de saúde.", { intro });
    const first = known[0];
    const last = known[known.length - 1];
    return t("{intro} Semana de {label}: {health}%. Semana de {label2}: {health2}%.", {
      intro,
      label: first.label,
      health: first.health,
      label2: last.label,
      health2: last.health,
    });
  }
  const total = values.reduce<number>((sum, v) => sum + (v ?? 0), 0);
  if (!total) return t("{intro} Nada registrado.", { intro });
  const best = weeks.reduce((a, b) =>
    (metricValue(b, metric) ?? 0) > (metricValue(a, metric) ?? 0) ? b : a,
  );
  return t("{intro} Total: {total}. Semana com mais: {label}, {metricValue}.", {
    intro,
    total: formatMetric(total, metric),
    label: best.label,
    metricValue: formatMetric(metricValue(best, metric), metric),
  });
}

export function WeeklyChart({ weeks }: { weeks: WeekBucket[] }) {
  const [metric, setMetric] = useState<ChartMetric>("freed");
  const [asTable, setAsTable] = useState(false);
  const titleId = useId();

  const values = weeks.map((w) => metricValue(w, metric));
  const max =
    metric === "health" ? 100 : Math.max(0, ...values.map((v) => (typeof v === "number" ? v : 0)));
  const empty = metric === "health" ? values.every((v) => v == null) : max === 0;
  // Muitas semanas em pouco espaço: rótulos alternados e valores só com largura.
  const dense = weeks.length > 6;

  return (
    <Panel className="@container" role="region" aria-labelledby={titleId}>
      <PanelHeader
        icon={BarChart3}
        title={t("Semana a semana")}
        titleId={titleId}
        description={t("Últimas {length} semanas.", { length: weeks.length })}
        actions={
          // Botão de alternar: o nome fica fixo e o estado vem de aria-pressed.
          <Button
            type="button"
            variant={asTable ? "secondary" : "ghost"}
            size="sm"
            aria-pressed={asTable}
            onClick={() => setAsTable((v) => !v)}
          >
            <Table2 /> {t("Ver como tabela")}
          </Button>
        }
      />

      {asTable ? (
        <WeeklyTable weeks={weeks} />
      ) : (
        <>
          <ChoiceChips
            label={t("O que mostrar no gráfico")}
            value={metric}
            options={METRICS}
            onChange={setMetric}
          />
          {empty ? (
            <EmptyState
              size="sm"
              icon={BarChart3}
              title={
                metric === "health"
                  ? t("Sem leituras de saúde nessas semanas")
                  : t("Nenhuma manutenção nessas semanas")
              }
              description={
                metric === "health"
                  ? t("A nota é registrada enquanto o WinCare fica aberto.")
                  : t("Limpezas, reparos e remoções aparecem aqui por semana.")
              }
            />
          ) : (
            <figure className="m-0">
              <div
                role="img"
                aria-label={describeChart(weeks, metric)}
                className="grid gap-1 @md:gap-2"
                style={{ gridTemplateColumns: `repeat(${weeks.length}, minmax(0, 1fr))` }}
              >
                {weeks.map((week, index) => {
                  const value = metricValue(week, metric);
                  const pct =
                    typeof value === "number" && max > 0 ? Math.round((value / max) * 100) : 0;
                  const tone: Tone =
                    metric === "health" && typeof value === "number"
                      ? healthTone(value)
                      : "primary";
                  const hideLabel = dense && index % 2 === 1 && !week.current;
                  return (
                    <div key={week.start} className="flex min-w-0 flex-col items-stretch gap-1.5">
                      <div className="flex h-40 flex-col justify-end short:h-28">
                        <span
                          className={cn(
                            "mb-1 truncate text-center text-[11px] font-medium tabular-nums text-muted-foreground",
                            dense && "hidden @3xl:block",
                            value == null || value === 0 ? "opacity-0" : "",
                          )}
                        >
                          {formatMetric(value, metric)}
                        </span>
                        {value == null ? (
                          <div className="h-1 rounded-full border border-dashed border-border" />
                        ) : (
                          <div
                            className={cn(
                              "rounded-t-md transition-[height] duration-300 forced-colors:forced-color-adjust-none forced-colors:bg-[Highlight]",
                              TONE_FILL[tone],
                              week.current ? "" : "opacity-80",
                              value === 0 && "opacity-100 bg-muted",
                            )}
                            style={{ height: value === 0 ? "2px" : `max(4px, ${pct}%)` }}
                            title={t("Semana de {label}: {value}", {
                              label: week.label,
                              value: formatMetric(value, metric),
                            })}
                          />
                        )}
                      </div>
                      <span
                        className={cn(
                          "truncate text-center text-[11px] tabular-nums",
                          week.current ? "font-semibold text-foreground" : "text-muted-foreground",
                          hideLabel && "invisible @2xl:visible",
                        )}
                      >
                        {week.current ? t("Esta") : dense ? week.shortLabel : week.label}
                      </span>
                    </div>
                  );
                })}
              </div>
              <figcaption className="mt-3 text-xs text-muted-foreground">
                {metric === "freed" &&
                  t("Maior semana: {max}. Inclui o tamanho estimado dos programas removidos.", {
                    max: formatMetric(max, metric),
                  })}
                {metric === "actions" &&
                  t(
                    "Limpezas, programas removidos, reparos, verificações e otimizações concluídos.",
                  )}
                {metric === "health" &&
                  t(
                    "Média das leituras da semana (0–100). Semanas tracejadas: o WinCare não ficou aberto.",
                  )}
              </figcaption>
            </figure>
          )}
        </>
      )}
    </Panel>
  );
}

function WeeklyTable({ weeks }: { weeks: WeekBucket[] }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-border/60">
      <table className="w-full min-w-[28rem] text-sm">
        <caption className="sr-only">{t("Manutenção por semana")}</caption>
        <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="px-3 py-2 font-medium">
              {t("Semana de")}
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              {t("Espaço liberado")}
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              {t("Manutenções")}
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              {t("Saúde média")}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border/60 tabular-nums">
          {[...weeks].reverse().map((week) => (
            <tr key={week.start}>
              <th scope="row" className="px-3 py-2 text-left font-normal">
                {week.label}
                {week.current && (
                  <span className="text-muted-foreground"> {t("(esta semana)")}</span>
                )}
              </th>
              <td className="px-3 py-2 text-right">{formatMetric(week.freedBytes, "freed")}</td>
              <td className="px-3 py-2 text-right">{formatMetric(week.actions, "actions")}</td>
              <td className="px-3 py-2 text-right">{formatMetric(week.health, "health")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ------------------------------ Linha do tempo ------------------------------ */

const PAGE_SIZE = 40;

export function HistoryTimeline({
  events,
  days,
  now,
  limitNote,
  filter: controlledFilter,
  onFilterChange,
}: {
  events: MaintenanceEvent[];
  days: number;
  now: number;
  limitNote?: string;
  /** Filtro controlado pela página (o PDF exporta o mesmo filtro). */
  filter?: TimelineFilter;
  onFilterChange?: (filter: TimelineFilter) => void;
}) {
  const [ownFilter, setOwnFilter] = useState<TimelineFilter>("all");
  const filter = controlledFilter ?? ownFilter;
  const setFilter = (next: TimelineFilter) => {
    setOwnFilter(next);
    onFilterChange?.(next);
  };
  const [visible, setVisible] = useState(PAGE_SIZE);
  const titleId = useId();

  const counts = useMemo(() => {
    const c: Record<TimelineFilter, number> = {
      all: events.length,
      cleanup: 0,
      uninstall: 0,
      repair: 0,
      other: 0,
    };
    for (const e of events) {
      for (const f of ["cleanup", "uninstall", "repair", "other"] as const) {
        if (matchesFilter(e, f)) c[f] += 1;
      }
    }
    return c;
  }, [events]);

  const filtered = useMemo(() => events.filter((e) => matchesFilter(e, filter)), [events, filter]);
  const groups = useMemo(
    () => groupByDay(filtered.slice(0, visible), now),
    [filtered, visible, now],
  );
  const remaining = filtered.length - Math.min(visible, filtered.length);

  return (
    <Panel className="@container" role="region" aria-labelledby={titleId}>
      <PanelHeader
        icon={ListChecks}
        title={t("Linha do tempo")}
        titleId={titleId}
        description={t("{plural} nos últimos {days} dias, do mais recente para o mais antigo.", {
          plural: tn(events.length, "{n} registro", "{n} registros"),
          days,
        })}
      />

      <ChoiceChips
        label={t("Filtrar a linha do tempo")}
        value={filter}
        onChange={(next) => {
          setFilter(next);
          setVisible(PAGE_SIZE);
        }}
        options={[
          { value: "all", label: t("Tudo ({all})", { all: counts.all }) },
          { value: "cleanup", label: t("Limpezas ({cleanup})", { cleanup: counts.cleanup }) },
          {
            value: "uninstall",
            label: t("Programas ({uninstall})", { uninstall: counts.uninstall }),
          },
          { value: "repair", label: t("Reparos ({repair})", { repair: counts.repair }) },
          { value: "other", label: t("Outros ({other})", { other: counts.other }) },
        ]}
      />

      {filtered.length === 0 ? (
        <EmptyState
          size="sm"
          icon={ListChecks}
          title={t("Nada deste tipo no período")}
          description={t("Escolha outro filtro ou um período maior.")}
        />
      ) : (
        <div className="space-y-4">
          {groups.map((group) => (
            <div key={group.key} className="space-y-2">
              <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase first-letter:uppercase">
                {group.label}
              </h3>
              <ListPanel label={t("Registros de {label}", { label: group.label.toLowerCase() })}>
                {group.events.map((event) => (
                  <TimelineRow key={event.id} event={event} />
                ))}
              </ListPanel>
            </div>
          ))}
          {remaining > 0 && (
            <div className="flex justify-center">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setVisible((v) => v + PAGE_SIZE)}
              >
                {t("Mostrar mais ({plural})", {
                  plural: tn(remaining, "{n} restante", "{n} restantes"),
                })}
              </Button>
            </div>
          )}
        </div>
      )}

      {limitNote && <p className="text-xs text-muted-foreground">{limitNote}</p>}
    </Panel>
  );
}

function TimelineRow({ event }: { event: MaintenanceEvent }) {
  const Icon = event.ok ? KIND_ICON[event.kind] : CircleAlert;
  const freed = freedLabel(event);
  const duration = formatDuration(event.durationMs);

  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-1 px-4 py-3">
      <IconChip
        icon={Icon}
        size="sm"
        tone={event.ok ? KIND_META[event.kind].tone : "danger"}
        className="mt-0.5"
      />
      <div className="min-w-0 flex-1 basis-48">
        {/* div, não p: o selo (Badge) é um div. */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium">
          <span className="min-w-0 break-words">{event.title}</span>
          {!event.ok && <StatusBadge tone="danger">{t("Falhou")}</StatusBadge>}
          {event.source === "scheduled" && (
            <StatusBadge tone="primary">{t("Agendada")}</StatusBadge>
          )}
        </div>
        <p className="mt-0.5 text-xs text-muted-foreground">
          <span className="sr-only">{KIND_META[event.kind].label}. </span>
          {event.detail}
        </p>
      </div>
      <div className="ml-11 flex shrink-0 flex-col items-start gap-0.5 text-xs tabular-nums @md:ml-0 @md:items-end">
        {freed && (
          <span
            className="font-semibold text-success"
            title={event.estimated ? t("Tamanho informado pelo programa (estimativa)") : undefined}
          >
            {freed}
            {event.estimated && <span className="sr-only"> {t("(estimativa)")}</span>}
          </span>
        )}
        <span className="text-muted-foreground">
          {formatTime(event.ts)}
          {duration && <> {t("· levou {duration}", { duration })}</>}
        </span>
      </div>
    </li>
  );
}

/* ------------------------------ Resumo da vida toda ------------------------------ */

export function LifetimeLine({
  since,
  freedBytes,
  count,
}: {
  since: number;
  freedBytes: number;
  count: number;
}) {
  return (
    <p className="text-sm text-muted-foreground">
      {t("Desde {since}:", { since: formatShortDate(since, true) })}{" "}
      <span className="font-medium text-foreground">
        {freedBytes > 0
          ? t("{size} liberados", { size: formatBytes(freedBytes) })
          : t("nenhum espaço liberado")}
      </span>{" "}
      {t("em {count}.", { count: tn(count, "{n} manutenção", "{n} manutenções") })}
    </p>
  );
}
