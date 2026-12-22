import { createFileRoute } from "@tanstack/react-router";
import { House, Monitor } from "lucide-react";

import { HealthFactors } from "@/components/wincare/HealthFactors";
import { HealthRing } from "@/components/wincare/HealthRing";
import { PageHeader } from "@/components/wincare/PageHeader";
import { Panel } from "@/components/wincare/Panel";
import { PcCheckButton } from "@/components/wincare/PcCheckButton";
import { ProblemsPanel } from "@/components/wincare/ProblemsPanel";
import { StatusBadge } from "@/components/wincare/StatusBadge";
import { HEALTHY_FROM, useHealth } from "@/lib/wincare/health";
import { TONE_FILL, usageTone } from "@/lib/wincare/tone";
import { formatGb } from "@/lib/wincare/format";
import { lastUpdateText, uptimeText } from "@/lib/wincare/systemText";
import { isSystemInfoLoading, useSystemInfo } from "@/lib/wincare/useSystem";

import { t } from "@/lib/i18n";
export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: t("Início | WinCare") },
      {
        name: "description",
        content: t(
          "Veja CPU, memória, disco, tempo ligado, Windows Defender e a saúde geral do computador em tempo real.",
        ),
      },
      { property: "og:title", content: t("Início | WinCare") },
      {
        property: "og:description",
        content: t("Diagnóstico do Windows em tempo real com saúde geral de 0 a 100%."),
      },
    ],
  }),
  component: Dashboard,
});

function Dashboard() {
  const info = useSystemInfo();
  const loading = isSystemInfoLoading(info);
  const health = useHealth();
  const healthy = !!health && health.score >= HEALTHY_FROM;

  return (
    <div className="space-y-6">
      <PageHeader
        icon={House}
        title={t("Início")}
        subtitle={
          loading
            ? t("Lendo informações do sistema…")
            : t("Como está o seu PC e o que vale a pena resolver.")
        }
      />

      <Panel variant="hero" className="@2xl/main:p-8">
        {/* Estreito: anel em cima, centralizado; com espaço, lado a lado. */}
        <div className="flex flex-col items-center gap-6 @xl/main:flex-row @xl/main:gap-8">
          <HealthRing value={health?.score ?? 0} loading={loading || !health} />
          <div className="@container/hero w-full min-w-0 flex-1 space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge
                dot={!!health}
                tone={!health ? "neutral" : healthy ? "success" : "warning"}
              >
                {!health
                  ? t("Verificando…")
                  : healthy
                    ? t("Sistema saudável")
                    : t("Requer atenção")}
              </StatusBadge>
              <StatusBadge>
                <Monitor className="size-3" aria-hidden /> {info.hostname}
              </StatusBadge>
            </div>
            <p className="max-w-2xl text-sm text-muted-foreground">
              {t(
                "{osName} — build {build}. Ligado há {uptime}. Última atualização do Windows: {lastUpdate}.",
                {
                  osName: info.osName,
                  build: info.build,
                  uptime: uptimeText(info),
                  lastUpdate: lastUpdateText(info),
                },
              )}
            </p>
            <div className="grid max-w-2xl gap-x-6 gap-y-3 @sm/hero:grid-cols-3 @lg/hero:gap-x-8">
              <HeroMeter
                label="CPU"
                value={info.cpuUsage}
                hint={
                  typeof info.cpuTemperature === "number"
                    ? t("{cpuTemperature} °C", { cpuTemperature: info.cpuTemperature })
                    : undefined
                }
              />
              <HeroMeter
                label={t("Memória")}
                value={info.memoryUsage}
                hint={
                  typeof info.memoryUsedGb === "number"
                    ? t("{memoryUsedGb} de {memoryTotalGb} GB", {
                        memoryUsedGb: formatGb(info.memoryUsedGb),
                        memoryTotalGb: info.memoryTotalGb,
                      })
                    : t("{memoryTotalGb} GB instalados", { memoryTotalGb: info.memoryTotalGb })
                }
              />
              <HeroMeter
                label={t("Disco C:")}
                value={info.diskUsage}
                hint={t("{diskTotalGb} GB no total", { diskTotalGb: info.diskTotalGb })}
              />
            </div>
            {health && <HealthFactors health={health} />}
            <PcCheckButton />
          </div>
        </div>
      </Panel>

      <ProblemsPanel info={info} />
    </div>
  );
}

/** Medidor compacto usado dentro do painel hero. */
function HeroMeter({ label, value, hint }: { label: string; value: number; hint?: string }) {
  const clamped = Math.min(100, Math.max(0, value));
  const tone = TONE_FILL[usageTone(clamped)];

  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
        <span className="text-sm font-semibold tabular-nums">{clamped}%</span>
      </div>
      <div
        role="progressbar"
        aria-label={t("Uso de {label}", { label })}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={clamped}
        aria-valuetext={`${clamped}%${hint ? `, ${hint}` : ""}`}
        className="h-1.5 w-full overflow-hidden rounded-full bg-muted/60 forced-colors:border forced-colors:border-[CanvasText]"
      >
        <div
          className={`h-full rounded-full transition-all duration-500 forced-colors:forced-color-adjust-none forced-colors:bg-[Highlight] ${tone}`}
          style={{ width: `${clamped}%` }}
        />
      </div>
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}
