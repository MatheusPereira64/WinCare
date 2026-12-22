import { createFileRoute } from "@tanstack/react-router";
import { Wrench } from "lucide-react";
import { FullCheckCard } from "@/components/wincare/FullCheckCard";
import { AdvancedTools, GuidedTools } from "@/components/wincare/GuidedTools";
import { PageHeader } from "@/components/wincare/PageHeader";

import { t } from "@/lib/i18n";
export const Route = createFileRoute("/reparo")({
  head: () => ({
    meta: [
      { title: t("Ferramentas de reparo do Windows | WinCare") },
      {
        name: "description",
        content: t(
          "Execute SFC, DISM, chkdsk e a limpeza do cache do Windows Update com log em tempo real e confirmação de risco.",
        ),
      },
      { property: "og:title", content: t("Ferramentas de reparo do Windows | WinCare") },
      {
        property: "og:description",
        content: t("Conserte o Windows e o disco sem digitar comandos."),
      },
    ],
  }),
  component: RepairPage,
});

function RepairPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        icon={Wrench}
        title={t("Reparo")}
        subtitle={t("Conserte o Windows sem digitar comandos.")}
      />
      <GuidedTools
        hero
        category="repair"
        title={t("O que está acontecendo?")}
        description={t("Escolha o problema e siga os passos.")}
      />
      <FullCheckCard />
      <AdvancedTools category="repair" />
    </div>
  );
}
