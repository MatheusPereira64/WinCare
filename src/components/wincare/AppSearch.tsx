import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "@tanstack/react-router";
import { Search, Wrench } from "lucide-react";

import { cn } from "@/lib/utils";
import { openTarget, searchApp, type SearchResult } from "@/lib/wincare/appSearch";
import { CONSOLE_ITEM } from "@/lib/wincare/navigation";
import { useFocusTrap } from "@/lib/wincare/useFocusTrap";
import { useWorkspace } from "@/lib/wincare/workspace";

import { t } from "@/lib/i18n";

const KIND_LABEL: Record<SearchResult["kind"], () => string> = {
  page: () => t("Tela"),
  tool: () => t("Ferramenta"),
  settings: () => t("Configurações"),
};

const otherDialogOpen = () => !!document.querySelector("[role=dialog][aria-modal=true]");

/** Campo do topo: abre a busca (também com Ctrl+K). */
export function AppSearch() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key.toLowerCase() !== "k" || !event.ctrlKey || event.altKey || event.shiftKey)
        return;
      event.preventDefault();
      if (!otherDialogOpen()) setOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      <button
        type="button"
        aria-label={t("Buscar no WinCare")}
        aria-keyshortcuts="Control+K"
        aria-haspopup="dialog"
        title={t("Buscar no WinCare (Ctrl+K)")}
        onClick={() => setOpen(true)}
        className="flex h-9 shrink-0 items-center gap-2.5 rounded-md border border-border/60 bg-foreground/5 px-2.5 text-sm text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden @3xl/topbar:w-44 @5xl/topbar:w-64"
      >
        <Search aria-hidden className="size-4 shrink-0" />
        <span className="hidden flex-1 text-left @3xl/topbar:inline">{t("Buscar")}</span>
        <kbd
          aria-hidden
          className="hidden rounded border border-border px-1.5 py-0.5 font-sans text-[11px] @3xl/topbar:inline"
        >
          Ctrl+K
        </kbd>
      </button>
      {open && <SearchDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function SearchDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const admin = useWorkspace() === "admin";
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const results = searchApp(query);
  const active = Math.min(index, results.length - 1);

  useFocusTrap(panelRef, true, { inertApp: true, initialFocus: () => inputRef.current });

  const choose = (result: SearchResult | undefined) => {
    if (!result) return;
    onClose();
    if (result.tool) openTarget({ tool: result.tool });
    if (result.settings) openTarget({ settings: result.settings });
    // No Admin Console a ferramenta abre lá mesmo.
    void navigate({ to: result.tool && admin ? CONSOLE_ITEM.url : result.to });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (results.length === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setIndex((active + step + results.length) % results.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(results[active]);
    }
  };

  return createPortal(
    <div
      role="presentation"
      className="animate-fade-in fixed inset-0 z-[200] flex items-start justify-center bg-black/60 px-4 pt-[12svh]"
      onClick={onClose}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("Buscar no WinCare")}
        className="flex max-h-[70svh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <div className="flex items-center gap-3 border-b border-border/60 px-4">
          <Search aria-hidden className="size-5 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setIndex(0);
            }}
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={results[active] ? `${listId}-${active}` : undefined}
            aria-label={t("Buscar no WinCare")}
            placeholder={t("O que você procura?")}
            autoComplete="off"
            spellCheck={false}
            className="h-14 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
          />
        </div>
        <ul id={listId} role="listbox" aria-label={t("Resultados")} className="overflow-y-auto p-2">
          {results.map((result, i) => {
            const Icon = result.icon ?? Wrench;
            return (
              <li
                key={result.id}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                ref={(el) => {
                  if (i === active) el?.scrollIntoView({ block: "nearest" });
                }}
                className={cn(
                  "flex cursor-pointer items-center gap-3 rounded-md px-3 py-2.5",
                  i === active && "bg-primary/15",
                )}
                onMouseMove={() => i !== active && setIndex(i)}
                onClick={() => choose(result)}
              >
                <Icon aria-hidden className="size-4.5 shrink-0 text-primary" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{result.title}</span>
                  {result.detail && (
                    <span className="block truncate text-xs text-muted-foreground">
                      {result.detail}
                    </span>
                  )}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {KIND_LABEL[result.kind]()}
                </span>
              </li>
            );
          })}
        </ul>
        <p
          role="status"
          className={results.length ? "sr-only" : "px-5 pb-5 text-sm text-muted-foreground"}
        >
          {results.length
            ? t("{n} resultados", { n: results.length })
            : t("Nada encontrado. Tente outra palavra, como “internet” ou “espaço”.")}
        </p>
      </div>
    </div>,
    document.body,
  );
}
