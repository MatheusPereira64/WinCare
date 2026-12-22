import { createFileRoute } from "@tanstack/react-router";
import { House } from "lucide-react";

import { HealthFactors } from "@/components/wincare/HealthFactors";
import { HealthRing, healthTone } from "@/components/wincare/HealthRing";
import { LiveTiles } from "@/components/wincare/LiveTiles";
import { PageHeader } from "@/components/wincare/PageHeader";
import { Panel } from "@/components/wincare/Panel";
import { PcCheckButton } from "@/components/wincare/PcCheckButton";
import { ProblemsPanel } from "@/components/wincare/ProblemsPanel";
import { ResultsBand } from "@/components/wincare/ResultsBand";
import { useHealth, type Health } from "@/lib/wincare/health";
import { usePcCheck } from "@/lib/wincare/pcCheck";
import { cn } from "@/lib/utils";
import { isSystemInfoLoading, useSystemInfo } from "@/lib/wincare/useSystem";

import { t, tn } from "@/lib/i18n";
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

/** O painel ganha a cor do estado do PC (classes por extenso para o Tailwind). */
const HERO_TINT = {
  neutral: "bg-card",
  primary: "bg-tint-primary",
  success: "bg-tint-success",
  warning: "bg-tint-warning",
  danger: "bg-tint-danger",
} as const;

function headline(health: Health) {
  switch (healthTone(health.score)) {
    case "success":
      return t("Seu PC está saudável");
    case "warning":
      return t("Seu PC precisa de atenção");
    default:
      return t("Seu PC tem um problema grave");
  }
}

function Dashboard() {
  const info = useSystemInfo();
  const loading = isSystemInfoLoading(info);
  const health = useHealth();
  const checking = usePcCheck().phase !== "idle";
  const ready = !loading && health ? health : null;

  return (
    <div className="space-y-6">
      <PageHeader
        icon={House}
        title={t("Início")}
        subtitle={t("Como está o seu PC e o que vale a pena resolver.")}
      />

      <Panel
        className={cn(
          "bg-none transition-colors duration-500 @2xl/main:p-8",
          HERO_TINT[checking ? "primary" : ready ? healthTone(ready.score) : "neutral"],
        )}
      >
        {/* Estreito: anel em cima, centralizado; com espaço, lado a lado. */}
        <div className="flex flex-col items-center gap-6 @xl/main:flex-row @xl/main:gap-10">
          <HealthRing value={ready?.score ?? 0} loading={!ready} busy={checking} />
          <div className="@container/hero w-full min-w-0 flex-1 space-y-5">
            <div>
              <h2 className="text-2xl font-semibold tracking-tight text-balance @xl/main:text-3xl">
                {checking || !ready ? t("Verificando seu PC…") : headline(ready)}
              </h2>
              {!checking && ready && (
                <p className="mt-1.5 text-base text-muted-foreground">
                  {ready.factors.length
                    ? tn(
                        ready.factors.length,
                        "Resolva {n} item para chegar a 100.",
                        "Resolva {n} itens para chegar a 100.",
                      )
                    : t("Nada para resolver agora.")}
                </p>
              )}
            </div>
            <PcCheckButton loading={!ready} />
            {!checking && ready && <HealthFactors health={ready} />}
          </div>
        </div>
      </Panel>

      <LiveTiles info={info} loading={loading} />

      <ProblemsPanel info={info} />

      <ResultsBand />
    </div>
  );
}
