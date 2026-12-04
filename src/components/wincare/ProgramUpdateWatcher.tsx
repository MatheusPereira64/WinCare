import { useEffect, useRef } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { toast } from "sonner";

import { useProgramUpdateQueue } from "@/lib/wincare/useProgramUpdateQueue";

import { t } from "@/lib/i18n";
/**
 * A fila de atualizações roda mesmo fora de Programas: quando ela termina e
 * você está em outra tela, um aviso traz o resumo (em Programas o resumo já
 * aparece no card). Com a janela fechada, quem avisa é o processo principal.
 */
export function ProgramUpdateWatcher() {
  const queue = useProgramUpdateQueue();
  const path = useRouterState({ select: (r) => r.location.pathname });
  const navigate = useNavigate();
  const wasRunning = useRef(queue.running);

  useEffect(() => {
    const finished = wasRunning.current && !queue.running;
    wasRunning.current = queue.running;
    if (!finished || !queue.summary || path === "/programas") return;
    const { summary } = queue;
    const show = summary.failed ? toast.warning : toast.success;
    show(t("Atualizações de programas: {title}", { title: summary.title }), {
      description: summary.failures.map((f) => `${f.name}: ${f.message}`).join("\n") || undefined,
      duration: 12_000,
      action: { label: t("Ver"), onClick: () => void navigate({ to: "/programas" }) },
    });
  }, [queue, path, navigate]);

  return null;
}
