import { createFileRoute } from "@tanstack/react-router";
import { Network } from "lucide-react";
import { NetworkDashboard } from "@/components/wincare/NetworkDashboard";
import { ToolSection } from "@/components/wincare/ToolSection";

import { t } from "@/lib/i18n";
/**
 * Só ToolSection + tools fixos — sem card de probe com campo de texto.
 * (No Electron, o leading com input travava a UI ao abrir a aba.)
 */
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
  component: () => (
    <ToolSection
      title={t("Redes")}
      icon={Network}
      subtitle={t(
        "Teste conectividade, consulte DNS e execute reparos da pilha de rede do Windows.",
      )}
      categories={["network"]}
      leading={<NetworkDashboard />}
    />
  ),
});
