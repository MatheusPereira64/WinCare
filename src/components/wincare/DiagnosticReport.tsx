import { useState } from "react";
import { Download, FileText, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { getNative, SIMULATED_DISK_USAGE, SIMULATED_STARTUP } from "@/lib/wincare/bridge";
import { useHealth } from "@/lib/wincare/health";
import { buildDiagnosticReport, downloadOrSaveReport } from "@/lib/wincare/report";
import { useStore } from "@/lib/wincare/store";
import type { DiskDrive, SystemInfo } from "@/lib/wincare/types";
import { Panel, PanelHeader } from "./Panel";

import { t } from "@/lib/i18n";
interface Props {
  system: SystemInfo;
  disks: DiskDrive[];
}

export function DiagnosticReportCard({ system, disks }: Props) {
  const runs = useStore((s) => s.runs);
  const health = useHealth();
  const [busy, setBusy] = useState(false);

  const exportReport = async () => {
    setBusy(true);
    try {
      const native = getNative();
      const [startup, diskUsage] = await Promise.all([
        native?.listStartup?.().catch(() => SIMULATED_STARTUP) ??
          Promise.resolve(SIMULATED_STARTUP),
        native?.diskUsage?.().catch(() => SIMULATED_DISK_USAGE) ??
          Promise.resolve(SIMULATED_DISK_USAGE),
      ]);

      const content = buildDiagnosticReport({
        system,
        health,
        disks,
        startup: Array.isArray(startup) ? startup : SIMULATED_STARTUP,
        diskUsage: Array.isArray(diskUsage) ? diskUsage : SIMULATED_DISK_USAGE,
        runs,
      });

      const name = `WinCare-relatorio-${system.hostname}-${new Date().toISOString().slice(0, 10)}.txt`;
      const out = await downloadOrSaveReport(content, name);
      if (!out.ok && out.reason === "cancelled") return;
      if (!out.ok) {
        toast.error(t("Não foi possível salvar o relatório."), { description: out.reason });
        return;
      }
      toast.success(t("Relatório exportado"), {
        description: out.path ?? name,
      });
    } catch (err) {
      toast.error(t("Não foi possível gerar o relatório."), {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel>
      <PanelHeader
        icon={FileText}
        title={t("Relatório de diagnóstico")}
        description={t(
          "Exporta um .txt com a saúde do PC, discos, pastas grandes, programas na inicialização e histórico recente — ideal para o suporte técnico.",
        )}
        actions={
          <Button
            type="button"
            onClick={() => void exportReport()}
            disabled={busy}
            className="rounded-full"
          >
            {busy ? <Loader2 className="animate-spin" /> : <Download />}
            {busy ? t("Gerando…") : t("Exportar relatório")}
          </Button>
        }
      />
    </Panel>
  );
}
