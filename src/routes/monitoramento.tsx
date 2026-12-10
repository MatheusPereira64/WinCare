import { createFileRoute } from "@tanstack/react-router";
import { Activity, Cpu, HardDrive, MemoryStick } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import Chart from "react-apexcharts";
import type { ApexOptions } from "apexcharts";

import { AppScrollArea } from "@/components/wincare/AppScrollArea";
import { CpuDashboard } from "@/components/wincare/CpuDashboard";
import { WindowsUpdateHelper } from "@/components/wincare/WindowsUpdateHelper";
import { PageHeader } from "@/components/wincare/PageHeader";
import { ProcessList } from "@/components/wincare/ProcessList";
import { MemoryOptimizerCard } from "@/components/wincare/MemoryOptimizerCard";
import { Panel } from "@/components/wincare/Panel";
import { Skeleton } from "@/components/ui/skeleton";
import { ChartSkeleton, EmptyState, Reveal } from "@/components/wincare/States";
import { StatCard } from "@/components/wincare/StatCard";
import { formatGb } from "@/lib/wincare/format";
import { useRevealOnArrival } from "@/lib/wincare/useRevealOnArrival";
import { useStore } from "@/lib/wincare/store";
import { useChartColors } from "@/lib/wincare/useChartColors";
import { isSystemInfoLoading, useDiskList, useSystemInfo } from "@/lib/wincare/useSystem";
import { uptimeText } from "@/lib/wincare/systemText";

import { intlLocale, t } from "@/lib/i18n";
export const Route = createFileRoute("/monitoramento")({
  head: () => ({
    meta: [
      { title: t("Monitoramento de CPU e memória | WinCare") },
      {
        name: "description",
        content: t("Dashboards em tempo real de CPU, memória, disco e processos no Windows."),
      },
      { property: "og:title", content: t("Monitoramento de CPU e memória | WinCare") },
      {
        property: "og:description",
        content: t("Acompanhe o desempenho do computador em tempo real."),
      },
    ],
  }),
  component: MonitorPage,
});

interface Point {
  t: string;
  cpu: number;
  mem: number;
}

type ChartMode = "dark" | "light";

/** Resumo em texto de uma série (o gráfico em si fica oculto para o leitor de tela). */
function describeSeries(label: string, values: number[]) {
  if (values.length === 0) return t("{label}: sem dados ainda.", { label });
  const now = values[values.length - 1];
  const min = Math.min(...values);
  const max = Math.max(...values);
  return t(
    "{label} agora em {now}%. Nas últimas {length} leituras: mínimo {min}%, máximo {max}%.",
    { label, now, length: values.length, min, max },
  );
}

function chartTheme(
  mode: ChartMode,
  palette: { grid: string; muted: string; animate: boolean },
  overrides: ApexOptions = {},
): ApexOptions {
  // Defaults por último nas chaves aninhadas — evita que `...overrides` no fim
  // apague toolbar:false e outros defaults (bug que deixava o zoom do ApexCharts aparecer).
  return {
    ...overrides,
    chart: {
      background: "transparent",
      // Trocar de tema só recolore: sem reanimar os gráficos do zero.
      animations: { enabled: palette.animate, speed: 400 },
      fontFamily: "inherit",
      // A camada acessível do Apex é em inglês e deixa o SVG/legenda no Tab;
      // os gráficos ficam ocultos e cada um tem um resumo em texto em português.
      accessibility: { enabled: false },
      ...overrides.chart,
      toolbar: { show: false, ...overrides.chart?.toolbar },
      zoom: { enabled: false, ...overrides.chart?.zoom },
    },
    theme: { mode, ...overrides.theme },
    grid: {
      borderColor: palette.grid,
      strokeDashArray: 4,
      ...overrides.grid,
    },
    dataLabels: { enabled: false, ...overrides.dataLabels },
    stroke: { curve: "smooth", width: 2, ...overrides.stroke },
    tooltip: {
      theme: mode,
      ...overrides.tooltip,
    },
    legend: {
      labels: { colors: palette.muted },
      ...overrides.legend,
    },
  };
}

function MonitorPage() {
  const mode: ChartMode = useStore((s) => s.theme);
  // Cores do tema atual (claro/escuro, destaque e fundo da Aparência).
  const colors = useChartColors();
  // Na troca de tema/aparência os gráficos recolorem sem reanimar do zero.
  const lastColors = useRef(colors);
  const themeJustChanged = lastColors.current !== colors;
  useEffect(() => {
    lastColors.current = colors;
  });
  const palette = useMemo(
    () => ({ ...colors, animate: !themeJustChanged }),
    [colors, themeJustChanged],
  );
  const text = palette;
  const info = useSystemInfo(2000);
  const loading = isSystemInfoLoading(info);
  const { disks, loading: disksLoading } = useDiskList();
  // Conteúdo que estava em esqueleto entra suave quando a 1ª leitura chega.
  const revealInfo = useRevealOnArrival(loading);
  const revealDisks = useRevealOnArrival(disksLoading);
  const [data, setData] = useState<Point[]>([]);

  useEffect(() => {
    // O marcador "ainda lendo" tem 0% em tudo: não entra no histórico.
    if (isSystemInfoLoading(info)) return;
    setData((prev) =>
      [
        ...prev,
        {
          t: new Date().toLocaleTimeString(intlLocale(), { minute: "2-digit", second: "2-digit" }),
          cpu: info.cpuUsage,
          mem: info.memoryUsage,
        },
      ].slice(-40),
    );
  }, [info]);

  const categories = useMemo(() => data.map((d) => d.t), [data]);
  const cpuSeries = useMemo(() => [{ name: "CPU %", data: data.map((d) => d.cpu) }], [data]);
  const memSeries = useMemo(() => [{ name: t("Memória %"), data: data.map((d) => d.mem) }], [data]);

  const radialOptions = useMemo(
    () =>
      chartTheme(mode, palette, {
        chart: { type: "radialBar" },
        plotOptions: {
          radialBar: {
            hollow: { size: "42%" },
            track: { background: palette.track, margin: 6 },
            dataLabels: {
              name: { show: true, color: text.muted, fontSize: "12px", offsetY: -8 },
              value: {
                show: true,
                color: text.strong,
                fontSize: "20px",
                fontWeight: 600,
                offsetY: 2,
                formatter: (val) => `${Math.round(Number(val))}%`,
              },
              total: {
                show: true,
                label: t("Saúde"),
                color: text.muted,
                fontSize: "12px",
                formatter: () => `${Math.round(info.health)}`,
              },
            },
          },
        },
        labels: ["CPU", "RAM", t("Disco")],
        colors: palette.series.slice(0, 3),
        legend: { show: false },
      }),
    [info.health, mode, text, palette],
  );

  const areaCpuOptions = useMemo(
    () =>
      chartTheme(mode, palette, {
        chart: { type: "area", sparkline: { enabled: false } },
        colors: [palette.series[0]],
        fill: {
          type: "gradient",
          gradient: { shadeIntensity: 1, opacityFrom: 0.45, opacityTo: 0.05 },
        },
        xaxis: {
          categories,
          labels: {
            style: { colors: text.muted, fontSize: "10px" },
            rotate: 0,
            hideOverlappingLabels: true,
          },
          axisBorder: { show: false },
          axisTicks: { show: false },
        },
        yaxis: {
          min: 0,
          max: 100,
          labels: { style: { colors: text.muted, fontSize: "11px" }, formatter: (v) => `${v}%` },
        },
      }),
    [categories, mode, text, palette],
  );

  const areaMemOptions = useMemo(
    () =>
      chartTheme(mode, palette, {
        chart: { type: "area" },
        colors: [palette.series[1]],
        fill: {
          type: "gradient",
          gradient: { shadeIntensity: 1, opacityFrom: 0.4, opacityTo: 0.05 },
        },
        xaxis: {
          categories,
          labels: {
            style: { colors: text.muted, fontSize: "10px" },
            rotate: 0,
            hideOverlappingLabels: true,
          },
          axisBorder: { show: false },
          axisTicks: { show: false },
        },
        yaxis: {
          min: 0,
          max: 100,
          labels: { style: { colors: text.muted, fontSize: "11px" }, formatter: (v) => `${v}%` },
        },
      }),
    [categories, mode, text, palette],
  );

  const diskBarOptions = useMemo(
    () =>
      chartTheme(mode, palette, {
        chart: { type: "bar", stacked: false },
        plotOptions: { bar: { borderRadius: 6, horizontal: true, barHeight: "55%" } },
        colors: [palette.series[3], palette.track],
        xaxis: {
          categories: disks.map((d) => d.letter),
          max: 100,
          labels: { style: { colors: text.muted }, formatter: (v) => `${v}%` },
        },
        yaxis: { labels: { style: { colors: text.muted } } },
        legend: { show: true },
      }),
    [disks, mode, text, palette],
  );

  const diskBarSeries = useMemo(() => {
    const used = disks.map((d) =>
      d.totalGb > 0 ? Math.round(((d.totalGb - d.freeGb) / d.totalGb) * 100) : 0,
    );
    const free = used.map((u) => Math.max(0, 100 - u));
    return [
      { name: t("Usado %"), data: used },
      { name: t("Livre %"), data: free },
    ];
  }, [disks]);

  return (
    <div className="space-y-6">
      <PageHeader
        icon={Activity}
        title={t("Monitoramento")}
        subtitle={t("Painéis em tempo real: CPU, memória, discos e processos.")}
        actions={<LiveBadge />}
      />

      <WindowsUpdateHelper />

      <CpuDashboard />

      <MemoryOptimizerCard />

      <div className="grid gap-4 @sm/main:grid-cols-2 @4xl/main:grid-cols-4">
        <StatCard
          icon={<Cpu className="size-4" />}
          label="CPU"
          value={`${info.cpuUsage}%`}
          loading={loading}
          hint={info.osName || t("Processador")}
        />
        <StatCard
          icon={<MemoryStick className="size-4" />}
          label={t("Memória")}
          value={`${info.memoryUsage}%`}
          loading={loading}
          hint={t("{memoryTotalGb} GB no total", { memoryTotalGb: info.memoryTotalGb })}
        />
        <StatCard
          icon={<HardDrive className="size-4" />}
          label={t("Disco C:")}
          value={`${info.diskUsage}%`}
          loading={loading}
          hint={t("{diskTotalGb} GB no total", { diskTotalGb: info.diskTotalGb })}
        />
        <StatCard
          icon={<Activity className="size-4" />}
          label={t("Saúde")}
          value={`${info.health}`}
          loading={loading}
          hint={t("Ligado há {uptime}", { uptime: uptimeText(info) })}
        />
      </div>

      <div className="grid gap-4 @5xl/main:grid-cols-[340px_1fr]">
        <Panel padding="sm" className="@container/overview gap-0">
          <h2 className="mb-1 text-sm font-medium">{t("Visão geral")}</h2>
          <p className="mb-2 text-xs text-muted-foreground">
            {t("Uso atual dos principais recursos")}
          </p>
          {/* Na coluna estreita a legenda vira uma linha de 3 abaixo do gráfico. */}
          <div className="flex flex-col items-stretch gap-3 @md/overview:flex-row @md/overview:items-center">
            {/* Os mesmos números estão na legenda ao lado (lida pelo Narrador). */}
            <div className="min-w-0 flex-1" aria-hidden>
              {loading ? (
                <ChartSkeleton height={230} shape="ring" />
              ) : (
                <Reveal active={revealInfo}>
                  <Chart
                    type="radialBar"
                    height={230}
                    options={radialOptions}
                    series={[info.cpuUsage, info.memoryUsage, info.diskUsage]}
                  />
                </Reveal>
              )}
            </div>
            <ul
              aria-label={t("Uso atual")}
              className="grid w-full shrink-0 grid-cols-3 gap-2 @md/overview:flex @md/overview:w-[132px] @md/overview:flex-col @md/overview:gap-2.5"
            >
              <OverviewLegend
                color={palette.series[0]}
                label="CPU"
                value={`${info.cpuUsage}%`}
                loading={loading}
                hint={
                  typeof info.cpuTemperature === "number"
                    ? t("{cpuTemperature} °C", { cpuTemperature: info.cpuTemperature })
                    : t("Processador")
                }
              />
              <OverviewLegend
                color={palette.series[1]}
                label={t("Memória")}
                value={`${info.memoryUsage}%`}
                loading={loading}
                hint={
                  typeof info.memoryUsedGb === "number"
                    ? t("{memoryUsedGb} de {memoryTotalGb} GB", {
                        memoryUsedGb: formatGb(info.memoryUsedGb),
                        memoryTotalGb: info.memoryTotalGb,
                      })
                    : `${info.memoryTotalGb} GB`
                }
              />
              <OverviewLegend
                color={palette.series[2]}
                label={t("Disco C:")}
                value={`${info.diskUsage}%`}
                loading={loading}
                hint={`${info.diskTotalGb} GB`}
              />
            </ul>
          </div>
        </Panel>

        <div className="grid gap-4 @xl/main:grid-cols-2">
          <Panel padding="sm" className="min-w-0 gap-0">
            <h2 className="mb-2 text-sm font-medium">{t("CPU ao longo do tempo")}</h2>
            <p className="sr-only">{describeSeries("CPU", cpuSeries[0].data)}</p>
            <div aria-hidden>
              {data.length === 0 ? (
                <ChartSkeleton height={240} />
              ) : (
                <Reveal active={revealInfo}>
                  <Chart type="area" height={240} options={areaCpuOptions} series={cpuSeries} />
                </Reveal>
              )}
            </div>
          </Panel>
          <Panel padding="sm" className="min-w-0 gap-0">
            <h2 className="mb-2 text-sm font-medium">{t("Memória ao longo do tempo")}</h2>
            <p className="sr-only">{describeSeries(t("Memória"), memSeries[0].data)}</p>
            <div aria-hidden>
              {data.length === 0 ? (
                <ChartSkeleton height={240} />
              ) : (
                <Reveal active={revealInfo}>
                  <Chart type="area" height={240} options={areaMemOptions} series={memSeries} />
                </Reveal>
              )}
            </div>
          </Panel>
        </div>
      </div>

      <div className="grid gap-4 @4xl/main:grid-cols-2">
        <Panel padding="sm" className="min-w-0 gap-0">
          <h2 className="mb-2 text-sm font-medium">{t("Uso das unidades")}</h2>
          {disksLoading && disks.length === 0 ? (
            <div role="status" aria-live="polite">
              <span className="sr-only">{t("Lendo as unidades de disco…")}</span>
              <ChartSkeleton height={260} />
            </div>
          ) : disks.length === 0 ? (
            <EmptyState
              size="sm"
              icon={HardDrive}
              title={t("Nenhuma unidade detectada")}
              description={t("O Windows não informou unidades de disco.")}
            />
          ) : (
            <>
              <ul className="sr-only">
                {disks.map((d, i) => (
                  <li key={d.letter}>
                    {t("Unidade {letter}: {data}% usado, {freeGb} GB livres de {totalGb} GB", {
                      letter: d.letter,
                      data: diskBarSeries[0].data[i],
                      freeGb: d.freeGb,
                      totalGb: d.totalGb,
                    })}
                  </li>
                ))}
              </ul>
              <Reveal active={revealDisks}>
                <div aria-hidden>
                  <Chart type="bar" height={260} options={diskBarOptions} series={diskBarSeries} />
                </div>
              </Reveal>
            </>
          )}
        </Panel>

        <Panel padding="sm" className="min-h-0 min-w-0 gap-3">
          <div className="min-w-0">
            <h2 className="text-sm font-medium">{t("Quem está usando o PC")}</h2>
            <p className="text-xs text-muted-foreground">
              {t("Processos por CPU ou memória. Encerre um app travado.")}
            </p>
          </div>
          <AppScrollArea
            viewportLabel={t("Processos")}
            className="h-[min(22rem,52vh)] w-full lg:h-[min(26rem,58vh)]"
          >
            <ProcessList className="pr-3" />
          </AppScrollArea>
        </Panel>
      </div>
    </div>
  );
}

function LiveBadge() {
  return (
    <div className="inline-flex items-center gap-2.5 rounded-full border border-primary/25 bg-primary/10 px-3 py-1.5 text-primary shadow-[0_0_0_1px_color-mix(in_oklab,var(--primary)_12%,transparent)]">
      <span className="relative flex size-2.5 shrink-0" aria-hidden>
        <span className="absolute inset-0 animate-ping rounded-full bg-primary/50" />
        <span className="relative m-auto size-2 rounded-full bg-primary" />
      </span>
      <span className="text-xs font-semibold tracking-tight">{t("Ao vivo")}</span>
      <span className="h-3 w-px bg-primary/25" aria-hidden />
      <span className="text-[11px] font-medium text-primary">{t("atualiza a cada 2s")}</span>
    </div>
  );
}

function OverviewLegend({
  color,
  label,
  value,
  hint,
  loading,
}: {
  color: string;
  label: string;
  value: string;
  hint: string;
  loading?: boolean;
}) {
  if (loading) {
    return (
      <li className="surface-inset px-3 py-2" aria-hidden>
        <div className="flex items-center gap-2">
          <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
          <span className="text-xs font-medium text-muted-foreground">{label}</span>
        </div>
        <div className="mt-1 flex h-7 items-center">
          <Skeleton className="h-5 w-12 rounded-md" />
        </div>
        <div className="flex h-4 items-center">
          <Skeleton delay={90} className="h-2 w-16 rounded-full" />
        </div>
      </li>
    );
  }
  return (
    <li className="surface-inset px-3 py-2">
      <div className="flex items-center gap-2">
        <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
      </div>
      <p className="mt-1 text-lg font-semibold tracking-tight tabular-nums">{value}</p>
      <p className="truncate text-[11px] text-muted-foreground">{hint}</p>
    </li>
  );
}
