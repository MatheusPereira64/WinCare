import { useEffect, useLayoutEffect, useRef, useState, type ComponentType } from "react";
import { createPortal } from "react-dom";

import { cn } from "@/lib/utils";

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: ComponentType<{ className?: string }>;
  /** Linha menor abaixo do texto (ex.: por que está desativado). */
  hint?: string;
  disabled?: boolean;
  destructive?: boolean;
  onSelect?: () => void;
}

/**
 * Menu do botão direito (ou do botão "Mais opções"): abre no ponto do clique,
 * sem sair da tela. Setas navegam, Enter escolhe, Esc ou clique fora fecham e o
 * foco volta para onde estava.
 */
export function ContextMenu({
  at,
  label,
  items,
  onClose,
}: {
  /** Ponto na tela (clientX/clientY); null = fechado. */
  at: { x: number; y: number } | null;
  label: string;
  items: ContextMenuItem[];
  onClose: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const open = at !== null;
  const x = at?.x;
  const y = at?.y;
  // Fechou com clique fora: o foco fica onde a pessoa clicou (não volta ao botão antigo).
  const keepFocusWhereItIs = useRef(false);

  // Guarda quem tinha o foco e devolve ao fechar (sem rolar a tela até ele).
  useEffect(() => {
    if (!open) return;
    returnFocus.current = document.activeElement as HTMLElement | null;
    keepFocusWhereItIs.current = false;
    return () => {
      if (!keepFocusWhereItIs.current) returnFocus.current?.focus?.({ preventScroll: true });
    };
  }, [open]);

  // Posição dentro da janela (abre para cima/esquerda quando não cabe).
  useLayoutEffect(() => {
    if (x === undefined || y === undefined || !menuRef.current) {
      setPos(null);
      return;
    }
    const { width, height } = menuRef.current.getBoundingClientRect();
    const margin = 8;
    setPos({
      left: Math.max(margin, Math.min(x, window.innerWidth - width - margin)),
      top: Math.max(margin, Math.min(y, window.innerHeight - height - margin)),
    });
  }, [x, y]);

  // Foco no primeiro item que dá para escolher (também quando os itens terminam de
  // carregar); sem nenhum, no próprio menu, para as teclas continuarem nele.
  const firstEnabled = items.findIndex((item) => !item.disabled);
  const placed = pos !== null;
  useEffect(() => {
    const menu = menuRef.current;
    if (!placed || !menu) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && menu.contains(active) && active !== menu) return;
    const target =
      menu.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])') ?? menu;
    target.focus({ preventScroll: true });
  }, [placed, firstEnabled]);

  useEffect(() => {
    if (!open) return;
    const openedAt = performance.now();
    const outside = (e: Event) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        keepFocusWhereItIs.current = true;
        onCloseRef.current();
      }
    };
    const close = () => onCloseRef.current();
    // Rolar a página fecha (o menu não acompanha a linha); a rolagem que já vinha
    // acontecendo no instante do clique não conta.
    const scrolled = (e: Event) => {
      if (performance.now() - openedAt < 250) return;
      if (menuRef.current?.contains(e.target as Node)) return;
      keepFocusWhereItIs.current = true;
      onCloseRef.current();
    };
    // Esc fecha mesmo se o foco estiver fora do menu.
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onCloseRef.current();
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", escape, true);
    document.addEventListener("scroll", scrolled, true);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", escape, true);
      document.removeEventListener("scroll", scrolled, true);
    };
  }, [open]);

  if (!open || typeof document === "undefined") return null;

  const onKeyDown = (e: React.KeyboardEvent) => {
    const list = [
      ...(menuRef.current?.querySelectorAll<HTMLElement>(
        '[role="menuitem"]:not([aria-disabled="true"])',
      ) ?? []),
    ];
    const index = list.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!list.length) return;
      const step = e.key === "ArrowDown" ? 1 : -1;
      list[(index + step + list.length) % list.length].focus();
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      list[e.key === "Home" ? 0 : list.length - 1]?.focus();
    }
  };

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={label}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
      style={{
        left: pos?.left ?? at.x,
        top: pos?.top ?? at.y,
        visibility: pos ? "visible" : "hidden",
      }}
      className="surface-panel fixed z-[70] outline-none min-w-56 max-w-80 rounded-xl border border-border/70 p-1 shadow-xl animate-in fade-in-0 zoom-in-95"
    >
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <div
            key={item.id}
            role="menuitem"
            tabIndex={-1}
            aria-disabled={item.disabled || undefined}
            onClick={() => {
              if (item.disabled) return;
              onClose();
              item.onSelect?.();
            }}
            onKeyDown={(e) => {
              if ((e.key === "Enter" || e.key === " ") && !item.disabled) {
                e.preventDefault();
                onClose();
                item.onSelect?.();
              }
            }}
            className={cn(
              "flex cursor-default items-start gap-2.5 rounded-lg px-2.5 py-2 text-sm outline-none select-none",
              item.disabled
                ? "text-muted-foreground opacity-70"
                : "hover:bg-accent focus-visible:bg-accent focus:bg-accent",
              item.destructive && !item.disabled && "text-destructive",
            )}
          >
            {Icon && <Icon className="mt-0.5 size-4 shrink-0" />}
            <span className="min-w-0">
              <span className="block truncate">{item.label}</span>
              {item.hint && (
                <span className="block text-xs text-muted-foreground">{item.hint}</span>
              )}
            </span>
          </div>
        );
      })}
    </div>,
    document.body,
  );
}
