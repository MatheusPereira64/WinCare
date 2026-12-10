import { createFileRoute } from "@tanstack/react-router";

import { GameOverlay } from "@/components/wincare/gamer/GameOverlay";
import { t } from "@/lib/i18n";

/** FPS sobre o jogo (janela transparente própria). Sem barra lateral nem cabeçalho. */
export const Route = createFileRoute("/overlay-jogo")({
  head: () => ({ meta: [{ title: t("WinCare — FPS") }] }),
  component: GameOverlay,
});
