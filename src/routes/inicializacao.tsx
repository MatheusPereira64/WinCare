import { createFileRoute } from "@tanstack/react-router";
import { StartupManager } from "@/components/wincare/StartupManager";

import { t } from "@/lib/i18n";
export const Route = createFileRoute("/inicializacao")({
  head: () => ({
    meta: [
      { title: t("Gerenciador de inicialização | WinCare") },
      {
        name: "description",
        content: t(
          "Veja o consumo de RAM dos programas que abrem com o Windows e receba recomendações do que desativar para o PC ligar mais rápido.",
        ),
      },
      { property: "og:title", content: t("Gerenciador de inicialização | WinCare") },
      {
        property: "og:description",
        content: t("Controle a inicialização do Windows e ligue o PC mais rápido."),
      },
    ],
  }),
  component: StartupPage,
});

function StartupPage() {
  return <StartupManager />;
}
