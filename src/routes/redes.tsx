import { createFileRoute } from "@tanstack/react-router";
import { Globe } from "lucide-react";
import { AdvancedTools, GuidedTools } from "@/components/wincare/GuidedTools";
import { NetworkDashboard } from "@/components/wincare/NetworkDashboard";
import { PageHeader } from "@/components/wincare/PageHeader";

import { t } from "@/lib/i18n";
export const Route = createFileRoute("/redes")({
  head: () => ({
    meta: [
      { title: t("Testes e reparo de rede | WinCare") },
      {
        name: "description",
        content: t(
          "Ping, DNS, tracert, ipconfig, flush DNS, reset Winsock/TCP-IP, velocidade e Wi‑Fi.",
        ),
      },
      { property: "og:title", content: t("Testes e reparo de rede | WinCare") },
      {
        property: "og:description",
        content: t("Diagnóstico e reparo de conectividade do Windows em um só lugar."),
      },
    ],
  }),
  component: InternetPage,
});

function InternetPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        icon={Globe}
        title={t("Internet")}
        subtitle={t("Veja se a sua internet dá conta do que você faz e resolva problemas.")}
      />
      <NetworkDashboard />
      <GuidedTools
        category="network"
        title={t("Está com problema?")}
        description={t("Escolha o que está acontecendo e siga os passos.")}
      />
      <AdvancedTools category="network" />
    </div>
  );
}
