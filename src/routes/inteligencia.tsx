import { createFileRoute, redirect } from "@tanstack/react-router";

/** A tela saiu do menu: o conteúdo foi para Início, Histórico, Ferramentas e Sistema. */
export const Route = createFileRoute("/inteligencia")({
  beforeLoad: () => {
    throw redirect({ to: "/", replace: true });
  },
});
