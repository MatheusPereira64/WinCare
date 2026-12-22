import { createFileRoute } from "@tanstack/react-router";
import { Gauge } from "lucide-react";
import { BatteryCard } from "@/components/wincare/BatteryCard";
import { DeviceProblems } from "@/components/wincare/DeviceProblems";
import { ExtensionsCard, ProtectionHero } from "@/components/wincare/SecurityOverview";
import { ShutdownScheduler } from "@/components/wincare/ShutdownScheduler";
import { SystemProfilesCard } from "@/components/wincare/SystemProfilesCard";
import { AdvancedTools } from "@/components/wincare/GuidedTools";
import { PageHeader } from "@/components/wincare/PageHeader";

import { t } from "@/lib/i18n";
export const Route = createFileRoute("/sistema")({
  head: () => ({
    meta: [
      { title: t("Proteção e energia do PC | WinCare") },
      {
        name: "description",
        content: t(
          "Abra Gerenciador de Dispositivos, Gerenciamento de Disco, Serviços, Regedit, Eventos e Configurações em um clique.",
        ),
      },
      { property: "og:title", content: t("Proteção e energia do PC | WinCare") },
      {
        property: "og:description",
        content: t("Proteção, bateria e energia do PC em uma tela."),
      },
    ],
  }),
  component: SystemPage,
});

function SystemPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        icon={Gauge}
        title={t("Sistema")}
        subtitle={t("Proteção, aparelhos e energia do seu PC.")}
      />
      <ProtectionHero />
      <div className="grid items-start gap-6 @5xl/main:grid-cols-2">
        <DeviceProblems />
        <ExtensionsCard />
      </div>
      <BatteryCard />
      <div className="grid items-start gap-6 @5xl/main:grid-cols-2">
        <SystemProfilesCard />
        <ShutdownScheduler />
      </div>
      <AdvancedTools category="system" />
    </div>
  );
}
