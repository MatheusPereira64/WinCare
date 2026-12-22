import { useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";

import { getNative } from "@/lib/wincare/bridge";
import { PAGE_URLS } from "@/lib/wincare/navigation";
import { runPcCheck } from "@/lib/wincare/pcCheck";
import type { TrayCommand } from "@/lib/wincare/types";

/**
 * Pedidos da bandeja e das notificações (app desktop): abrir uma página ou
 * fazer o checkup rápido. O pedido feito com o app só na bandeja chega antes
 * da janela existir — ela busca ao montar (takeTrayCommand).
 */
export function TrayBridge() {
  const navigate = useNavigate();

  useEffect(() => {
    const native = getNative();
    if (!native) return;
    const handle = (command: TrayCommand | null) => {
      if (!command) return;
      if (command.type === "navigate" && PAGE_URLS.has(command.to)) {
        void navigate({ to: command.to as "/" });
      } else if (command.type === "quick-checkup") {
        void navigate({ to: "/" });
        void runPcCheck({ focusResults: true });
      }
    };
    void native.takeTrayCommand?.().then(handle);
    return native.onTrayCommand?.(handle);
  }, [navigate]);

  return null;
}
