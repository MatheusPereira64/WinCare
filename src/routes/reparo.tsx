import { createFileRoute } from "@tanstack/react-router";
import { Wrench } from "lucide-react";
import { FullCheckCard } from "@/components/wincare/FullCheckCard";
import { ToolSection } from "@/components/wincare/ToolSection";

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
  component: () => (
    <ToolSection
      title={t("Reparo")}
      icon={Wrench}
      subtitle={t("Escolha o que está acontecendo com o seu PC.")}
      categories={["repair"]}
      leading={<FullCheckCard />}
    />
  ),
});
