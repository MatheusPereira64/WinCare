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
  component: () => (
    <ToolSection
      title={t("Sistema")}
      icon={Gauge}
      subtitle={t("Proteção, drivers, bateria e desligamento programado.")}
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
