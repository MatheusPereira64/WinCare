import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  Bell,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  Download,
  Grip,
  House,
  Lightbulb,
  LifeBuoy,
  SquareTerminal,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { openTarget } from "@/lib/wincare/appSearch";
import { CONSOLE_ITEM } from "@/lib/wincare/navigation";
import { markNoticesSeen, noticeIds, useNotices } from "@/lib/wincare/notices";
import { useWorkspace, type Workspace } from "@/lib/wincare/workspace";

import { t, tn } from "@/lib/i18n";

/** Botão do topo com um painel logo abaixo. Esc e clique fora fecham. */
function TopBarPopover({
  label,
  button,
  children,
  onOpen,
}: {
  label: string;
  button: ReactNode;
  children: (close: () => void) => ReactNode;
  onOpen?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative shrink-0">
      <Button
        ref={buttonRef}
        type="button"
        variant="ghost"
        size="icon"
        className="relative rounded-md"
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => {
          if (!open) onOpen?.();
          setOpen(!open);
        }}
      >
        {button}
      </Button>
      {open && (
        <div
          id={panelId}
          role="region"
          data-tauri-drag-region="false"
          aria-label={label}
          className="animate-fade-in absolute top-full right-0 mt-2 max-h-[70svh] w-88 max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-xl border border-border bg-popover p-2 text-popover-foreground shadow-2xl"
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

const ROW =
  "flex w-full items-start gap-3 rounded-md p-3 text-left transition-colors hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden";

/** Sino: o que o app descobriu e ainda não foi resolvido. */
export function NoticesMenu() {
  const notices = useNotices();
  const navigate = useNavigate();
  const { recommendations, update, seen } = notices;
  const fresh = noticeIds(notices).filter((id) => !seen.includes(id)).length;
  const total = noticeIds(notices).length;

  return (
    <TopBarPopover
      label={
        fresh > 0
          ? t("Notificações: {plural}", {
              plural: tn(fresh, "{n} nova", "{n} novas"),
            })
          : t("Notificações")
      }
      onOpen={markNoticesSeen}
      button={
        <>
          <Bell />
          {fresh > 0 && (
            <span
              aria-hidden
              className="absolute -top-0.5 -right-0.5 flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-destructive px-1 text-[11px] font-semibold text-destructive-foreground tabular-nums"
            >
              {fresh}
            </span>
          )}
        </>
      }
    >
      {(close) => (
        <>
          <p className="px-3 pt-2 pb-1 font-semibold">{t("Notificações")}</p>
          {total === 0 ? (
            <p className="flex items-center gap-2.5 px-3 py-4 text-sm text-muted-foreground">
              {recommendations && (
                <CheckCircle2 aria-hidden className="size-4.5 shrink-0 text-success" />
              )}
              {recommendations ? t("Nenhum aviso agora.") : t("Analisando o computador…")}
            </p>
          ) : (
            <ul>
              {update && (
                <li>
                  <button
                    type="button"
                    className={ROW}
                    onClick={() => {
                      close();
                      openTarget({ settings: "updates" });
                      void navigate({ to: "/configuracoes" });
                    }}
                  >
                    <Download aria-hidden className="mt-0.5 size-4.5 shrink-0 text-primary" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">
                        {t("Nova versão {latestVersion}", { latestVersion: update })}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {t("Atualize o WinCare em Configurações.")}
                      </span>
                    </span>
                  </button>
                </li>
              )}
              {recommendations?.map((rec) => {
                const Icon = rec.severity === "tip" ? Lightbulb : CircleAlert;
                return (
                  <li key={rec.id}>
                    <Link to={rec.action.to ?? "/"} className={ROW} onClick={close}>
                      <Icon
                        aria-hidden
                        className={cn(
                          "mt-0.5 size-4.5 shrink-0",
                          rec.severity === "critical"
                            ? "text-destructive"
                            : rec.severity === "warning"
                              ? "text-warning"
                              : "text-primary",
                        )}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium">{rec.title}</span>
                        <span className="line-clamp-2 text-xs text-muted-foreground">
                          {rec.detail}
                        </span>
                      </span>
                      <ChevronRight
                        aria-hidden
                        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                      />
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </TopBarPopover>
  );
}

/** Leva a "O que está acontecendo?" na tela Ferramentas. */
export function TroubleshootButton() {
  return (
    <Button
      asChild
      variant="ghost"
      size="icon"
      className="shrink-0 rounded-md"
      title={t("Resolver um problema")}
    >
      <Link to="/ferramentas" aria-label={t("Resolver um problema")}>
        <LifeBuoy />
      </Link>
    </Button>
  );
}

const WORKSPACES: { id: Workspace; name: string; to: string; icon: typeof House }[] = [
  { id: "home", name: "WinCare Home", to: "/", icon: House },
  { id: "admin", name: "WinCare Admin Console", to: CONSOLE_ITEM.url, icon: SquareTerminal },
];

/** Troca entre o app simples e o console para quem entende do assunto. */
export function WorkspaceMenu() {
  const workspace = useWorkspace();
  return (
    <TopBarPopover label={t("Trocar de modo")} button={<Grip />}>
      {(close) => (
        <ul>
          {WORKSPACES.map((item) => {
            const active = item.id === workspace;
            return (
              <li key={item.id}>
                <Link
                  to={item.to}
                  aria-current={active ? "true" : undefined}
                  className={cn(ROW, active && "bg-primary/15")}
                  onClick={close}
                >
                  <item.icon aria-hidden className="mt-0.5 size-5 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold">{item.name}</span>
                    <span className="block text-xs text-muted-foreground">
                      {item.id === "home"
                        ? t("O essencial para cuidar do PC, em palavras simples.")
                        : t("Para quem entende do assunto: comandos, processos e registros.")}
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </TopBarPopover>
  );
}
