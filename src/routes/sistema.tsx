import { createFileRoute } from "@tanstack/react-router";
import { Gauge } from "lucide-react";
import { BatteryCard } from "@/components/wincare/BatteryCard";
import { DeviceProblems } from "@/components/wincare/DeviceProblems";
import { SecurityOverview } from "@/components/wincare/SecurityOverview";
import { ShutdownScheduler } from "@/components/wincare/ShutdownScheduler";
import { SystemProfilesCard } from "@/components/wincare/SystemProfilesCard";
import { ToolSection } from "@/components/wincare/ToolSection";

import { t } from "@/lib/i18n";
export const Route = createFileRoute("/sistema")({
  head: () => ({
    meta: [
      { title: t("Atalhos das ferramentas do Windows | WinCare") },
      {
        name: "description",
        content: t(
          "Abra Gerenciador de Dispositivos, Gerenciamento de Disco, Serviços, Regedit, Eventos e Configurações em um clique.",
        ),
      },
      { property: "og:title", content: t("Atalhos das ferramentas do Windows | WinCare") },
      {
        property: "og:description",
        content: t("Todas as consoles nativas do Windows reunidas em uma tela."),
      },
    ],
  }),
  component: () => (
    <ToolSection
      title={t("Sistema")}
      icon={Gauge}
      subtitle={t(
        "Proteção, energia do PC e acesso rápido às consoles administrativas do Windows.",
      )}
      categories={["system"]}
      leading={
        <>
          <SecurityOverview />
          <DeviceProblems />
          <BatteryCard />
          <SystemProfilesCard />
          <ShutdownScheduler />
        </>
      }
    />
  ),
});
