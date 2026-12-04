import { createFileRoute } from "@tanstack/react-router";
import { SchedulePanel } from "@/components/wincare/SchedulePanel";

import { t } from "@/lib/i18n";
export const Route = createFileRoute("/agendamento")({
  head: () => ({
    meta: [
      { title: t("Agendar manutenção automática | WinCare") },
      {
        name: "description",
        content: t(
          "Agende limpeza e verificação completa em horário fixo pelo Agendador de Tarefas do Windows.",
        ),
      },
      { property: "og:title", content: t("Agendar manutenção automática | WinCare") },
      {
        property: "og:description",
        content: t("Limpeza e verificação do Windows rodando sozinhas em horário fixo."),
      },
    ],
  }),
  component: SchedulePanel,
});
