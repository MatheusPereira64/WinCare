import { createFileRoute } from "@tanstack/react-router";
import { HardDrive, Thermometer } from "lucide-react";

import { Progress } from "@/components/ui/progress";
import { DiskDashboard } from "@/components/wincare/DiskDashboard";
import { DiskHealthPanel } from "@/components/wincare/DiskHealthPanel";
import { DiskSpaceAnalyzer } from "@/components/wincare/DiskSpaceAnalyzer";
import { IconChip } from "@/components/wincare/IconChip";
import { Panel } from "@/components/wincare/Panel";
import { EmptyState, LoadingState } from "@/components/wincare/States";
import { StatusBadge } from "@/components/wincare/StatusBadge";
import { PageHeader } from "@/components/wincare/PageHeader";
import { StorageExplorer } from "@/components/wincare/StorageExplorer";
import { ToolSection } from "@/components/wincare/ToolSection";
import { cn } from "@/lib/utils";
import { useRevealOnArrival } from "@/lib/wincare/useRevealOnArrival";
import { useDiskList } from "@/lib/wincare/useSystem";

import { t } from "@/lib/i18n";
export const Route = createFileRoute("/disco")({
  head: () => ({
    meta: [
      { title: t("Integridade e saúde dos discos | WinCare") },
      {
        name: "description",
        content: t(
          "Status SMART, mapa do disco, busca de arquivos grandes, duplicados e comparação ao longo do tempo.",
        ),
      },
      { property: "og:title", content: t("Integridade e saúde dos discos | WinCare") },
      {
        property: "og:description",
        content: t("Acompanhe SMART, espaço livre e limpe pastas que ocupam disco."),
      },
    ],
  }),
  component: DiskPage,
});

function DiskPage() {
  const { disks, loading } = useDiskList();
  const reveal = useRevealOnArrival(loading);

  return (
    <div className="space-y-8">
      <section className="space-y-4">
        <PageHeader
          icon={HardDrive}
          title={t("Disco")}
          subtitle={t("Quanto espaço resta, o que está ocupando e se os discos estão saudáveis.")}
        />

        <DiskDashboard />

        <DiskHealthPanel />

        {loading ? (
          <LoadingState label={t("Lendo as unidades de disco…")} variant="block" />
        ) : disks.length === 0 ? (
          <EmptyState
            icon={HardDrive}
            title={t("Nenhuma unidade informada")}
            description={t(
              "O Windows não respondeu com as unidades de disco. Tente abrir esta página de novo em instantes.",
            )}
          />
        ) : (
          <details className={cn(reveal && "animate-content-in")}>
            <summary className="w-fit cursor-pointer text-sm text-muted-foreground select-none hover:text-foreground">
              {t("Detalhes técnicos")}
            </summary>
            <div className="mt-3 grid gap-4 @3xl/main:grid-cols-2">
              {disks.map((disk) => {
                const used = Math.round(((disk.totalGb - disk.freeGb) / disk.totalGb) * 100);
                return (
                  <Panel key={disk.letter}>
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <IconChip icon={HardDrive} />
                        <div className="min-w-0">
                          <p
                            className="truncate font-semibold"
                            title={`${disk.letter} — ${disk.model}`}
                          >
                            {disk.letter} — {disk.model}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {disk.type ?? t("Tipo não informado")}
                          </p>
                        </div>
                      </div>
                      <StatusBadge
                        tone={!disk.smart ? "neutral" : disk.smart === "OK" ? "success" : "danger"}
                        className="shrink-0"
                        title={t("Autodiagnóstico do disco (SMART)")}
                      >
                        {!disk.smart
                          ? t("Sem informação")
                          : disk.smart === "OK"
                            ? t("Saudável")
                            : t("Atenção")}
                      </StatusBadge>
                    </div>

                    <Progress
                      value={used}
                      className="h-2.5"
                      aria-label={t("Uso da unidade {letter}", { letter: disk.letter })}
                      aria-valuetext={t("{used}% usado, {freeGb} GB livres de {totalGb} GB", {
                        used,
                        freeGb: disk.freeGb,
                        totalGb: disk.totalGb,
                      })}
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
                      <span>
                        {t("{freeGb} GB livres de {totalGb} GB ({used}% usado)", {
                          freeGb: disk.freeGb,
                          totalGb: disk.totalGb,
                          used,
                        })}
                      </span>
                      {typeof disk.temperature === "number" && (
                        <span className="flex items-center gap-1">
                          <Thermometer aria-hidden className="size-4" />{" "}
                          {t("{temperature} °C", { temperature: disk.temperature })}
                        </span>
                      )}
                    </div>
                  </Panel>
                );
              })}
            </div>
          </details>
        )}
      </section>

      <StorageExplorer />

      <DiskSpaceAnalyzer />

      <ToolSection
        embedded
        title={t("Diagnóstico de armazenamento")}
        subtitle={t("Confere os discos direto no Windows.")}
        categories={["disk"]}
      />
    </div>
  );
}
