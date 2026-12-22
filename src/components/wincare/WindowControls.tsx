import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Copy, Minus, Square, X } from "lucide-react";

import { cn } from "@/lib/utils";
import { getNative } from "@/lib/wincare/bridge";

import { t } from "@/lib/i18n";

/** O topo do app é a barra da janela: só na janela principal do programa. */
export const hasWindowControls = () => !!getNative()?.windowControls;

const BUTTON =
  "flex w-11.5 items-center justify-center text-foreground transition-colors hover:bg-foreground/10";

/**
 * Minimizar, maximizar e fechar. Fica fora do #root para funcionar também com um
 * diálogo aberto. Fora do Tab, como na barra do Windows (Alt+Espaço e Alt+F4 valem).
 */
export function WindowControls() {
  const controls = getNative()?.windowControls;
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!controls) return;
    const read = () => {
      controls
        .isMaximized()
        .then(setMaximized)
        .catch(() => {});
    };
    read();
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, [controls]);

  if (!controls) return null;
  const maximizeLabel = maximized ? t("Restaurar janela") : t("Maximizar");
  const buttons = [
    { label: t("Minimizar"), icon: Minus, onClick: controls.minimize },
    { label: maximizeLabel, icon: maximized ? Copy : Square, onClick: controls.toggleMaximize },
    { label: t("Fechar"), icon: X, onClick: controls.close, close: true },
  ];

  return createPortal(
    <div
      data-wincare-window-controls
      className="pointer-events-auto fixed top-0 right-0 z-[300] flex h-14 short:h-12"
      // O clique não tira o foco de onde ele está.
      onMouseDown={(event) => event.preventDefault()}
    >
      {buttons.map(({ label, icon: Icon, onClick, close }) => (
        <button
          key={label}
          type="button"
          tabIndex={-1}
          aria-label={label}
          title={label}
          className={cn(BUTTON, close && "hover:bg-[#c42b1c] hover:text-white")}
          onClick={onClick}
        >
          <Icon aria-hidden className={close || Icon === Minus ? "size-4" : "size-3.5"} />
        </button>
      ))}
    </div>,
    document.body,
  );
}
