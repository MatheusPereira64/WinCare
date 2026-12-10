import { useState, type ComponentType, type ReactNode } from "react";
import { ChevronDown, Clock, Cpu, Thermometer } from "lucide-react";

import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useRevealOnArrival } from "@/lib/wincare/useRevealOnArrival";

import { cleanCpuName, cpuBreakdown, type CpuBreakdown } from "@/lib/wincare/systemTools";
import { useHistory, usePollingStatus } from "@/lib/wincare/useLive";
import { isSystemInfoLoading, useSystemInfo } from "@/lib/wincare/useSystem";
import { AreaChart } from "./AreaChart";
import { ChartSkeleton, Reveal } from "./States";
import { Panel } from "./Panel";
import { ProcessList } from "./ProcessList";
import { StatusBadge } from "./StatusBadge";

import { t, tn } from "@/lib/i18n";
function uptimeText(seconds?: number) {
  if (!seconds)
    return {
      value: "—",
      detail: t("Não foi possível ler há quanto tempo o PC está ligado."),
      tone: "neutral" as const,
    };
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  const value = days ? `${days} d ${hours} h` : `${hours || 1} h`;
  if (days >= 7) {
    return {
      value,
      tone: "warning" as const,
      detail: t(
        "Ligado há {plural} sem reiniciar. Reinicie para aplicar atualizações e liberar memória.",
        { plural: tn(days, "{n} dia", "{n} dias") },
      ),
    };
  }
  if (days >= 1) {
    return {
      value,
      tone: "neutral" as const,
      detail: t("Ligado há {plural}. Tudo certo.", { plural: tn(days, "{n} dia", "{n} dias") }),
    };
  }
  return { value, tone: "success" as const, detail: t("Você iniciou o sistema há pouco tempo.") };
}

function temperatureText(celsius: number | null | undefined) {
  if (typeof celsius !== "number") {
    return {
      value: "—",
      tone: "neutral" as const,
      detail: t("Este PC não informa a temperatura do processador ao Windows."),
    };
  }
  const value = `${Math.round(celsius)} °C`;
  if (celsius >= 85) {
    return {
      value,
      tone: "danger" as const,
      detail: t("Temperatura alta. Verifique a ventilação e a poeira."),
    };
  }
  if (celsius >= 70) {
    return {
      value,
      tone: "warning" as const,
      detail: t("Morna: comum em jogos e tarefas pesadas."),
    };
  }
  return { value, tone: "success" as const, detail: t("A temperatura está no intervalo normal.") };
}

/**
 * Comparativo do processador: quanto está livre e quanto vai para seus apps
 * (usuário) e para o Windows (sistema), com histórico, tempo ligado,
 * temperatura e quem mais consome agora.
 */
export function CpuDashboard() {
  const info = useSystemInfo(2000);
  const { data: cpu, settled } = usePollingStatus<CpuBreakdown>(cpuBreakdown, 2000);
  // Até a 1ª leitura do processador: esqueleto no lugar de "—" e do gráfico vazio.
  const loading = !cpu && !settled;
  const reveal = useRevealOnArrival(loading);
  const infoLoading = isSystemInfoLoading(info);
  const userHistory = useHistory(cpu?.userPct, 40);
  const sysHistory = useHistory(cpu?.systemPct, 40);
  const uptime = uptimeText(cpu?.uptimeSeconds);
  const temp = temperatureText(info.cpuTemperature);
  const peak = Math.max(20, ...userHistory, ...sysHistory);

  return (
    <Panel variant="hero" padding="lg" className="gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <Cpu aria-hidden className="size-6 shrink-0 text-primary" />
          {loading ? (
            <>
              <h2 className="sr-only">{t("Lendo o processador…")}</h2>
              <div aria-hidden className="flex h-7 items-center">
                <Skeleton className="h-5 w-56 rounded-md" />
              </div>
            </>
          ) : (
            <h2 className="truncate text-xl font-semibold tracking-tight">
              {cleanCpuName(cpu?.model)}
            </h2>
          )}
        </div>
        {cpu?.cores ? (
          <StatusBadge>{tn(cpu.cores, "{n} núcleo lógico", "{n} núcleos lógicos")}</StatusBadge>
        ) : null}
      </div>

      <div className="grid gap-6 @5xl/main:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <div className="space-y-5">
          <div className="flex gap-5">
            {loading ? (
              <ChartSkeleton
                height={224}
                className="min-w-0 flex-1 border border-border/50 bg-card/40"
              />
            ) : (
              <Reveal active={reveal} className="flex min-w-0 flex-1">
                <AreaChart
                  series={[
                    { values: userHistory, className: "text-success" },
                    { values: sysHistory, className: "text-chart-3" },
                  ]}
                  max={peak}
                  className="h-56 min-w-0 flex-1 rounded-xl border border-border/50 bg-card/40"
                />
              </Reveal>
            )}
            <dl
              className="flex w-28 shrink-0 flex-col justify-between gap-3"
              aria-label={t("Uso do processador agora")}
            >
              <Legend
                label={t("Disponíveis")}
                value={cpu?.idlePct}
                loading={loading}
                bar="bg-muted-foreground/60"
              />
              <Legend
                label={t("Usuário")}
                value={cpu?.userPct}
                loading={loading}
                bar="bg-success"
              />
              <Legend
                label={t("Sistema")}
                value={cpu?.systemPct}
                loading={loading}
                bar="bg-chart-3"
              />
            </dl>
          </div>

          <div className="grid gap-3 @2xl/main:grid-cols-2">
            <InfoCard
              icon={Clock}
              title={t("Funcionamento")}
              value={uptime.value}
              tone={uptime.tone}
              detail={uptime.detail}
              loading={loading}
            >
              {t(
                'O Windows "fecha" de verdade só ao reiniciar: desligar com a inicialização rápida ligada mantém o mesmo tempo de funcionamento.',
              )}
            </InfoCard>
            <InfoCard
              icon={Thermometer}
              title={t("Temperatura")}
              value={temp.value}
              tone={temp.tone}
              detail={temp.detail}
              loading={infoLoading}
            >
              {t(
                "Até 70 °C é tranquilo. Entre 70 e 85 °C é comum sob carga. Acima de 85 °C por muito tempo o processador reduz a velocidade para se proteger.",
              )}
            </InfoCard>
          </div>
        </div>

        <div className="min-w-0 space-y-2">
          <h3 className="text-lg font-semibold tracking-tight">{t("Maiores consumidores")}</h3>
          <ProcessList compact limit={8} refreshMs={3000} />
        </div>
      </div>
    </Panel>
  );
}

function Legend({
  label,
  value,
  bar,
  loading,
}: {
  label: string;
  value?: number;
  bar: string;
  loading?: boolean;
}) {
  return (
    <div className="flex gap-2.5">
      <span aria-hidden className={cn("w-1 shrink-0 rounded-full", bar)} />
      <div className="flex flex-col-reverse">
        <dt className="text-xs text-muted-foreground">{label}</dt>
        <dd className="text-2xl font-semibold tabular-nums">
          {loading ? (
            <span aria-hidden className="flex h-8 items-center">
              <Skeleton className="h-6 w-14 rounded-md" />
            </span>
          ) : typeof value === "number" ? (
            `${value} %`
          ) : (
            "—"
          )}
        </dd>
      </div>
    </div>
  );
}

const TONE_VALUE = {
  neutral: "text-foreground",
  success: "text-success",
  warning: "text-warning",
  danger: "text-destructive",
} as const;

function InfoCard({
  icon: Icon,
  title,
  value,
  tone,
  detail,
  children,
  loading,
}: {
  icon: ComponentType<{ className?: string }>;
  title: string;
  value: string;
  tone: keyof typeof TONE_VALUE;
  detail: string;
  /** Explicação extra em "Saiba mais". */
  children: ReactNode;
  /** Ainda sem leitura: valor e frase viram esqueleto. */
  loading?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="overflow-hidden rounded-2xl border border-border/60 bg-card/70 shadow-sm">
      <div className="flex items-center gap-2.5 border-b border-border/50 px-4 py-3">
        <Icon aria-hidden className="size-4.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</span>
        {loading ? (
          <Skeleton aria-hidden className="h-4 w-12 rounded-md" />
        ) : (
          <span className={cn("text-sm font-semibold tabular-nums", TONE_VALUE[tone])}>
            {value}
          </span>
        )}
      </div>
      <div className="space-y-2 px-4 py-3">
        {loading ? (
          <div aria-hidden className="flex h-5 items-center">
            <Skeleton delay={90} className="h-2.5 w-4/5 rounded-full" />
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{detail}</p>
        )}
        {open && <p className="animate-fade-in text-xs text-muted-foreground">{children}</p>}
        <div className="flex justify-end">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className="flex items-center gap-1 rounded-md text-xs font-semibold text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          >
            {open ? t("Menos") : t("Saiba mais")}
            <ChevronDown
              aria-hidden
              className={cn("size-3.5 transition-transform", open && "rotate-180")}
            />
          </button>
        </div>
      </div>
    </div>
  );
}
