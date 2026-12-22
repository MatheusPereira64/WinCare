import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { Braces, Brush, FileSpreadsheet, FileText, History, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { ChoiceChips } from "@/components/wincare/ChoiceChips";
import { ConfirmModal } from "@/components/wincare/ConfirmModal";
import { HealthTimelineCard, SnapshotCompareCard } from "@/components/wincare/HealthTimelineCard";
import {
  HistoryHero,
  HistoryTimeline,
  LifetimeLine,
  WeeklyChart,
} from "@/components/wincare/MaintenanceHistory";
import { PageHeader } from "@/components/wincare/PageHeader";
import { WeeklyReport } from "@/components/wincare/WeeklyReport";
import { EmptyState, LoadingState, ResourceView } from "@/components/wincare/States";
import {
  clearMaintenanceHistory,
  getNative,
  isNative,
  saveGeneratedFile,
} from "@/lib/wincare/bridge";
import {
  exportFileName,
  historyToCsv,
  historyToJson,
  lifetimeSummary,
  PERIODS,
  summarizePeriod,
  weeklyBuckets,
  weeksForPeriod,
  type PeriodDays,
  type TimelineFilter,
} from "@/lib/wincare/history";
import { FILTER_LABEL, historyReportHtml, reportFileName } from "@/lib/wincare/historyReport";
import { useIntel } from "@/lib/wincare/intelligenceStore";
import { useSystemInfo } from "@/lib/wincare/useSystem";
import { useMaintenanceHistory, type LoadedHistory } from "@/lib/wincare/useMaintenanceHistory";

import { t, intlLocale } from "@/lib/i18n";
export const Route = createFileRoute("/historico")({
  head: () => ({
    meta: [
      { title: t("Histórico de manutenção | WinCare") },
      {
        name: "description",
        content: t(
          "Quanto o WinCare já ajudou o PC: espaço liberado, programas removidos, reparos e saúde ao longo do tempo.",
        ),
      },
      { property: "og:title", content: t("Histórico de manutenção | WinCare") },
      {
        property: "og:description",
        content: t(
          "Antes e depois da manutenção: totais de 7, 30 ou 90 dias, semanas e linha do tempo.",
        ),
      },
    ],
  }),
  component: HistoryPage,
});

const PERIOD_OPTIONS = PERIODS.map((days) => ({
  value: days,
  get label() {
    return t("{days} dias", { days });
  },
}));

type ExportFormat = "csv" | "json" | "pdf";

interface PdfBridge {
  saveReportPdf?: (
    html: string,
    defaultName: string,
    title: string,
  ) => Promise<{ ok: boolean; path?: string; reason?: string }>;
  getAppVersion?: () => Promise<string>;
}

function HistoryPage() {
  const resource = useMaintenanceHistory();
  const [days, setDays] = useState<PeriodDays>(30);
  const [filter, setFilter] = useState<TimelineFilter>("all");
  const [exporting, setExporting] = useState<ExportFormat | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const data = resource.data;
  const info = useSystemInfo(8000);
  const samples = useIntel((s) => s.samples);

  const periodEvents = useMemo(
    () => (data ? summarizePeriod(data, days, data.loadedAt).events : []),
    [data, days],
  );
  const hasAnything = !!data && (data.events.length > 0 || data.health.length > 0);

  const exportHistory = async (format: Exclude<ExportFormat, "pdf">) => {
    if (!data) return;
    setExporting(format);
    try {
      const now = Date.now();
      const content =
        format === "csv" ? historyToCsv(periodEvents) : historyToJson(data, days, now);
      const out = await saveGeneratedFile(content, exportFileName(days, format, now), {
        title: t("Exportar histórico de manutenção"),
        mime: format === "csv" ? "text/csv;charset=utf-8" : "application/json",
      });
      if (out.ok) {
        toast.success(t("Histórico exportado"), {
          description:
            out.path ??
            t("Últimos {days} dias em {format}.", { days, format: format.toUpperCase() }),
        });
      } else if (!out.cancelled) {
        toast.error(t("Não foi possível exportar o histórico."), { description: out.reason });
      }
    } catch (error) {
      toast.error(t("Não foi possível exportar o histórico."), {
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setExporting(null);
    }
  };

  /** Relatório em PDF com a identidade do WinCare (mesmo período e filtro da tela). */
  const exportPdf = async () => {
    if (!data) return;
    const native = getNative() as (ReturnType<typeof getNative> & PdfBridge) | null;
    setExporting("pdf");
    try {
      const now = Date.now();
      const version = await native?.getAppVersion?.().catch(() => undefined);
      const html = historyReportHtml({ history: data, days, filter, now, version });
      const name = reportFileName(days, now);
      if (native?.saveReportPdf) {
        const out = await native.saveReportPdf(html, name, t("Salvar relatório em PDF"));
        if (out.ok) toast.success(t("Relatório em PDF salvo"), { description: out.path });
        else if (out.reason !== "cancelled") {
          toast.error(t("Não foi possível criar o PDF."), { description: out.reason });
        }
        return;
      }
      // Demonstração no navegador: abre o relatório para imprimir/salvar como PDF.
      const page = window.open("", "_blank");
      if (page) {
        page.document.write(html);
        page.document.close();
        page.focus();
        page.print();
      }
    } catch (error) {
      toast.error(t("Não foi possível criar o PDF."), {
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setExporting(null);
    }
  };

  const clearAll = async () => {
    setConfirmClear(false);
    const out = await clearMaintenanceHistory();
    if (out.ok) {
      toast.success(t("Histórico de manutenção apagado"));
      await resource.reload();
    } else {
      toast.error(t("Não foi possível apagar o histórico."), { description: out.reason });
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        icon={History}
        title={t("Histórico")}
        subtitle={t("O que o WinCare já fez por este PC.")}
        actions={
          <>
            <Button
              size="sm"
              disabled={!periodEvents.length || exporting !== null}
              onClick={() => void exportPdf()}
              aria-label={t("Exportar relatório em PDF dos últimos {days} dias{filter}", {
                days,
                filter: filter === "all" ? "" : ` (${FILTER_LABEL[filter]()})`,
              })}
              title={
                isNative()
                  ? t("Relatório para imprimir ou enviar, com o período e o filtro escolhidos")
                  : t("Abre o relatório para imprimir ou salvar como PDF")
              }
            >
              {exporting === "pdf" ? <Loader2 className="animate-spin" /> : <FileText />}
              {t("Salvar em PDF")}
            </Button>
          </>
        }
      />

      <ResourceView
        resource={resource}
        errorTitle={t("Não foi possível ler o histórico de manutenção")}
        loading={
          <LoadingState label={t("Lendo o histórico de manutenção…")} variant="cards" rows={2} />
        }
        isEmpty={(d) => d.events.length === 0 && d.health.length === 0}
        empty={
          <EmptyState
            icon={History}
            title={t("Nada registrado ainda")}
            description={t(
              "Limpe o PC, tire um programa ou faça um reparo e o resultado aparece aqui.",
            )}
            action={
              <Button asChild size="sm">
                <Link to="/limpeza">
                  <Brush /> {t("Ir para a Limpeza")}
                </Link>
              </Button>
            }
          />
        }
      >
        {(history) => (
          <HistoryContent
            history={history}
            days={days}
            onDaysChange={setDays}
            filter={filter}
            onFilterChange={setFilter}
          />
        )}
      </ResourceView>

      <SnapshotCompareCard info={info} />

      <details className="surface-inset px-4 py-3">
        <summary className="cursor-pointer text-sm font-medium select-none">
          {t("Detalhes técnicos e dados")}
        </summary>
        <div className="mt-4 space-y-4">
          <HealthTimelineCard samples={samples} />
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={!periodEvents.length || exporting !== null}
              onClick={() => void exportHistory("csv")}
              aria-label={t("Exportar os últimos {days} dias em CSV (planilha)", { days })}
              title={t("Planilha para Excel ou LibreOffice")}
            >
              {exporting === "csv" ? <Loader2 className="animate-spin" /> : <FileSpreadsheet />}
              {t("Planilha (CSV)")}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={!periodEvents.length || exporting !== null}
              onClick={() => void exportHistory("json")}
              aria-label={t("Exportar os últimos {days} dias em JSON (com totais e saúde)", {
                days,
              })}
              title={t("Dados completos do período, com totais e saúde diária")}
            >
              {exporting === "json" ? <Loader2 className="animate-spin" /> : <Braces />}
              {t("Dados completos (JSON)")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={!hasAnything}
              onClick={() => setConfirmClear(true)}
            >
              <Trash2 /> {t("Apagar histórico")}
            </Button>
          </div>
        </div>
      </details>

      <ConfirmModal
        open={confirmClear}
        title={t("Apagar o histórico de manutenção?")}
        confirmLabel={t("Apagar histórico")}
        destructive
        onCancel={() => setConfirmClear(false)}
        onConfirm={() => void clearAll()}
      >
        <p>
          {t(
            "Apaga todos os registros de limpezas, programas removidos, reparos e a saúde diária deste PC. Não dá para desfazer — se quiser guardar, exporte antes.",
          )}
        </p>
        <p>{t("Os logs de execução e as rotinas agendadas continuam como estão.")}</p>
      </ConfirmModal>
    </div>
  );
}

function HistoryContent({
  history,
  days,
  onDaysChange,
  filter,
  onFilterChange,
}: {
  history: LoadedHistory;
  days: PeriodDays;
  onDaysChange: (days: PeriodDays) => void;
  filter: TimelineFilter;
  onFilterChange: (filter: TimelineFilter) => void;
}) {
  const now = history.loadedAt;
  const summary = useMemo(() => summarizePeriod(history, days, now), [history, days, now]);
  const weeks = useMemo(
    () => weeklyBuckets(history, weeksForPeriod(days), now),
    [history, days, now],
  );
  const lifetime = useMemo(() => lifetimeSummary(history), [history]);
  const olderExists = history.events.some((e) => e.ts < summary.since);
  const limits = history.limits;

  return (
    <div className="space-y-6">
      <HistoryHero
        summary={summary}
        lifetime={lifetime && <LifetimeLine {...lifetime} />}
        controls={
          <ChoiceChips
            label={t("Período")}
            value={days}
            options={PERIOD_OPTIONS}
            onChange={onDaysChange}
          />
        }
      />

      <WeeklyReport history={history} now={now} />

      <WeeklyChart weeks={weeks} />

      {summary.events.length > 0 ? (
        <HistoryTimeline
          key={days}
          events={summary.events}
          days={days}
          now={now}
          filter={filter}
          onFilterChange={onFilterChange}
          limitNote={
            limits
              ? t("Fica só neste PC: até {maxEvents} registros e {maxHealthDays} dias de saúde.", {
                  maxEvents: limits.maxEvents.toLocaleString(intlLocale()),
                  maxHealthDays: limits.maxHealthDays,
                })
              : undefined
          }
        />
      ) : (
        <EmptyState
          icon={History}
          title={t("Nada registrado nos últimos {days} dias", { days })}
          description={
            olderExists
              ? t("Há registros mais antigos: escolha um período maior.")
              : t("Limpezas, remoções e reparos feitos a partir de agora aparecem aqui.")
          }
          action={
            olderExists && days < 90 ? (
              <Button type="button" variant="secondary" size="sm" onClick={() => onDaysChange(90)}>
                {t("Ver 90 dias")}
              </Button>
            ) : undefined
          }
        />
      )}
    </div>
  );
}
