import { useMemo, useState } from "react";
import {
  AppWindow,
  ChevronDown,
  CircleAlert,
  Globe,
  Loader2,
  PartyPopper,
  RefreshCw,
  MonitorCog,
  Sparkles,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import { cleanCleaner, scanCleaner } from "@/lib/wincare/bridge";
import { formatBytes } from "@/lib/wincare/report";
import type { CleanerCategory, CleanerItem } from "@/lib/wincare/types";

import { invalidateSystemData } from "@/lib/wincare/systemData";
import { TONE_CALLOUT } from "@/lib/wincare/tone";
import { useResource } from "@/lib/wincare/useResource";
import { ConfirmModal } from "./ConfirmModal";
import { Panel, PanelHeader } from "./Panel";
import { EmptyState, LoadingState, ResourceView } from "./States";
import { StatusBadge } from "./StatusBadge";

import { t, tn, intlLocale } from "@/lib/i18n";
const CATEGORY: Record<CleanerCategory, { label: string; hint: string; risky: boolean }> = {
  temp: {
    get label() {
      return t("Temporários do Windows e dos programas");
    },
    get hint() {
      return t("Só arquivos com mais de 24 horas. O que estiver em uso é mantido.");
    },
    risky: false,
  },
  cache: {
    get label() {
      return t("Cache");
    },
    get hint() {
      return t("Arquivos temporários. Sites podem carregar mais devagar na próxima visita.");
    },
    risky: false,
  },
  cookies: {
    get label() {
      return t("Cookies");
    },
    get hint() {
      return t("Você sairá das contas conectadas nos sites.");
    },
    risky: true,
  },
  history: {
    get label() {
      return t("Histórico");
    },
    get hint() {
      return t("Apaga o histórico de navegação. Senhas e favoritos são mantidos.");
    },
    risky: true,
  },
};

interface AppGroup {
  appId: string;
  appName: string;
  appKind: CleanerItem["appKind"];
  running: boolean;
  sizeBytes: number;
  items: CleanerItem[];
}

/* Com o app aberto, cookies e histórico ficam bloqueados: são bancos em uso. */
const isLocked = (item: CleanerItem) => item.running && CATEGORY[item.category].risky;

function groupByApp(items: CleanerItem[]): AppGroup[] {
  const groups = new Map<string, AppGroup>();
  for (const item of items) {
    const group = groups.get(item.appId) ?? {
      appId: item.appId,
      appName: item.appName,
      appKind: item.appKind,
      running: item.running,
      sizeBytes: 0,
      items: [],
    };
    group.sizeBytes += item.sizeBytes;
    group.items.push(item);
    groups.set(item.appId, group);
  }
  return [...groups.values()].sort((a, b) => b.sizeBytes - a.sizeBytes);
}

/* Dá para marcar em grupo sem perder nada: caches e temporários voltam sozinhos. */
const isSafe = (item: CleanerItem) => !CATEGORY[item.category].risky;

const GROUP_ICON = { browser: Globe, app: AppWindow, system: MonitorCog };

async function scan() {
  const out = await scanCleaner();
  if (!out.ok) throw new Error(out.reason);
  return out.items;
}

export function BrowserCleaner() {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const resource = useResource(scan, {
    errorMessage: t("Não foi possível analisar os navegadores e aplicativos."),
    // Nada vem marcado: só o que a pessoa escolher.
    onLoad: () => setSelected(new Set()),
  });
  const { reload: refresh, refreshing, status } = resource;
  const items = useMemo(() => resource.data ?? [], [resource.data]);
  const loading = status === "loading" || refreshing;
  const [cleaning, setCleaning] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);

  const groups = useMemo(() => groupByApp(items), [items]);
  const selectedItems = useMemo(
    () => items.filter((i) => selected.has(i.id) && !isLocked(i)),
    [items, selected],
  );
  const selectedBytes = selectedItems.reduce((sum, i) => sum + i.sizeBytes, 0);
  const totalBytes = items.reduce((sum, i) => sum + i.sizeBytes, 0);

  const safeItems = items.filter(isSafe);
  const allSafe = safeItems.length > 0 && safeItems.every((i) => selected.has(i.id));

  const toggleMany = (list: CleanerItem[], checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const item of list) {
        if (checked) next.add(item.id);
        else next.delete(item.id);
      }
      return next;
    });
  };

  const toggle = (id: string, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const clean = async () => {
    setConfirming(false);
    setCleaning(true);
    try {
      const out = await cleanCleaner(selectedItems.map((i) => i.id));
      if (!out.ok) throw new Error(out.reason);
      invalidateSystemData("folders");
      const kept = out.skipped
        ? ` ${tn(out.skipped, "{n} arquivo em uso foi mantido", "{n} arquivos em uso foram mantidos")}.`
        : "";
      toast.success(t("{size} liberados", { size: formatBytes(out.freedBytes ?? 0) }), {
        description: `${tn(out.removed ?? 0, "{n} arquivo removido", "{n} arquivos removidos")}.${kept}`,
      });
      if (out.blocked?.length) {
        toast.warning(t("Alguns itens não foram limpos"), {
          description: t("Feche {blocked} para limpar cookies e histórico.", {
            blocked: out.blocked.join(", "),
          }),
        });
      }
      await refresh();
    } catch (err) {
      toast.error(t("Não foi possível concluir a limpeza."), {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setCleaning(false);
    }
  };

  const busy = loading || cleaning;
  const hasRiskySelection = selectedItems.some((i) => CATEGORY[i.category].risky);

  return (
    <Panel variant="hero" padding="lg" data-wincare-cleaner>
      <PanelHeader
        icon={Sparkles}
        title={t("Arquivos que podem sair")}
        description={t(
          "Veja exatamente o que será apagado antes de limpar. Senhas, favoritos e extensões nunca são tocados.",
        )}
        actions={
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => void refresh()}
              className="rounded-full"
            >
              {loading ? <Loader2 className="animate-spin" /> : <RefreshCw />}
              {t("Analisar de novo")}
            </Button>
            <Button
              type="button"
              disabled={busy || selectedItems.length === 0}
              onClick={() => setConfirming(true)}
              className="rounded-full px-5"
            >
              {cleaning ? <Loader2 className="animate-spin" /> : <Trash2 />}
              {cleaning
                ? t("Limpando…")
                : selectedItems.length === 0
                  ? t("Limpar selecionados")
                  : t("Limpar {selectedBytes}", { selectedBytes: formatBytes(selectedBytes) })}
            </Button>
          </>
        }
      />

      <ResourceView
        resource={resource}
        errorTitle={t("Não foi possível analisar os navegadores e aplicativos")}
        loading={
          <LoadingState
            label={t("Medindo caches e dados de navegação (pode levar até um minuto)…")}
          />
        }
      >
        {() =>
          groups.length === 0 ? (
            <EmptyState
              icon={PartyPopper}
              title={t("Nada para limpar")}
              description={t(
                "Não encontramos caches ou dados de navegação nos navegadores e apps conhecidos.",
              )}
            />
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground" aria-live="polite">
                  {t("{totalBytes} encontrados · {selectedBytes} selecionados", {
                    totalBytes: formatBytes(totalBytes),
                    selectedBytes: formatBytes(selectedBytes),
                  })}
                </p>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="rounded-full"
                  disabled={busy || safeItems.length === 0}
                  title={t("Cookies e histórico não entram: marque dentro de cada navegador.")}
                  onClick={() => toggleMany(safeItems, !allSafe)}
                >
                  {allSafe
                    ? t("Desmarcar caches e temporários")
                    : t("Selecionar todos os caches e temporários")}
                </Button>
              </div>
              <div className="space-y-2">
                {groups.map((group) => {
                  const open = expanded === group.appId;
                  const Icon = GROUP_ICON[group.appKind] ?? AppWindow;
                  const safe = group.items.filter(isSafe);
                  const safeOn = safe.filter((i) => selected.has(i.id)).length;
                  const chosen = group.items.filter((i) => selected.has(i.id) && !isLocked(i));
                  return (
                    <div key={group.appId} className="surface-inset overflow-hidden">
                      <div className="flex items-center">
                        {safe.length > 0 && (
                          <Checkbox
                            checked={
                              safeOn === safe.length ? true : safeOn > 0 ? "indeterminate" : false
                            }
                            disabled={busy}
                            onCheckedChange={(v) => toggleMany(safe, v === true)}
                            aria-label={
                              group.appKind === "system"
                                ? t("Selecionar {appName}", { appName: group.appName })
                                : t("Selecionar o cache de {appName}", { appName: group.appName })
                            }
                            className="ml-3.5"
                          />
                        )}
                        <button
                          type="button"
                          aria-expanded={open}
                          aria-controls={`cleaner-group-${group.appId}`}
                          onClick={() => setExpanded(open ? null : group.appId)}
                          className="flex min-w-0 flex-1 items-center gap-3 px-3.5 py-3 text-left transition-colors hover:bg-muted/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden focus-visible:ring-inset"
                        >
                          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted/70 text-muted-foreground">
                            <Icon className="size-4" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-medium">{group.appName}</span>
                              {group.running && (
                                <StatusBadge tone="warning">{t("Aberto")}</StatusBadge>
                              )}
                            </span>
                            <span className="block text-xs text-muted-foreground">
                              {chosen.length
                                ? chosen
                                    .map((i) => CATEGORY[i.category].label)
                                    .filter(unique)
                                    .join(", ")
                                : t("Nada selecionado")}
                            </span>
                          </span>
                          <span className="shrink-0 text-sm font-semibold whitespace-nowrap tabular-nums">
                            {formatBytes(group.sizeBytes)}
                          </span>
                          <ChevronDown
                            className={cn(
                              "size-4 shrink-0 text-muted-foreground transition-transform",
                              open && "rotate-180",
                            )}
                          />
                        </button>
                      </div>
                      {open && (
                        <div
                          id={`cleaner-group-${group.appId}`}
                          role="group"
                          aria-label={t("Itens de {appName}", { appName: group.appName })}
                          className="animate-fade-in divide-y divide-border/60 border-t border-border/60"
                        >
                          {group.items.map((item) => (
                            <CleanerRow
                              key={item.id}
                              item={item}
                              checked={selected.has(item.id) && !isLocked(item)}
                              disabled={busy}
                              onToggle={toggle}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )
        }
      </ResourceView>

      <ConfirmModal
        open={confirming}
        title={t("Limpar {selectedBytes}?", { selectedBytes: formatBytes(selectedBytes) })}
        confirmLabel={t("Limpar agora")}
        destructive={hasRiskySelection}
        onCancel={() => setConfirming(false)}
        onConfirm={() => void clean()}
      >
        <ul className="space-y-1.5">
          {selectedItems.map((item) => (
            <li key={item.id} className="flex items-baseline justify-between gap-3">
              <span className="min-w-0">
                <span className="text-foreground">{item.appName}</span>
                {item.profile && ` · ${item.profile}`} · {CATEGORY[item.category].label}
              </span>
              <span className="shrink-0 whitespace-nowrap tabular-nums">
                {formatBytes(item.sizeBytes)}
              </span>
            </li>
          ))}
        </ul>
        {hasRiskySelection && (
          <p className={cn("flex items-start gap-2 rounded-xl border p-3", TONE_CALLOUT.warning)}>
            <CircleAlert className="mt-0.5 size-4 shrink-0" />
            {t("Cookies e histórico não podem ser recuperados depois de apagados.")}
          </p>
        )}
      </ConfirmModal>
    </Panel>
  );
}

const unique = <T,>(value: T, index: number, all: T[]) => all.indexOf(value) === index;

function CleanerRow({
  item,
  checked,
  disabled,
  onToggle,
}: {
  item: CleanerItem;
  checked: boolean;
  disabled: boolean;
  onToggle: (id: string, checked: boolean) => void;
}) {
  const [showFiles, setShowFiles] = useState(false);
  const meta = CATEGORY[item.category];
  const locked = isLocked(item);
  const remaining = item.fileCount - item.samples.length;

  return (
    <div className="px-3.5 py-3">
      <div className="flex items-start gap-3">
        <Checkbox
          id={`cleaner-${item.id}`}
          checked={checked}
          disabled={disabled || locked}
          onCheckedChange={(v) => onToggle(item.id, v === true)}
          className="mt-0.5"
          aria-describedby={`cleaner-${item.id}-hint`}
        />
        <div className="min-w-0 flex-1">
          <label
            htmlFor={`cleaner-${item.id}`}
            className={cn("text-sm font-medium", locked ? "opacity-60" : "cursor-pointer")}
          >
            {meta.label}
            {item.profile && (
              <span className="font-normal text-muted-foreground"> · {item.profile}</span>
            )}
          </label>
          <p id={`cleaner-${item.id}-hint`} className="text-xs text-muted-foreground">
            {locked
              ? t("Feche {appName} para limpar este item.", { appName: item.appName })
              : meta.hint}
          </p>
          {item.samples.length > 0 && (
            <button
              type="button"
              aria-expanded={showFiles}
              onClick={() => setShowFiles((v) => !v)}
              className="mt-1 text-xs font-medium text-primary hover:underline"
            >
              {showFiles
                ? t("Ocultar arquivos")
                : t("Ver arquivos ({fileCount})", {
                    fileCount: item.fileCount.toLocaleString(intlLocale()),
                  })}
            </button>
          )}
          {showFiles && (
            <ul className="animate-fade-in mt-2 space-y-1 rounded-lg bg-muted/40 p-2.5 font-mono text-[11px] text-muted-foreground">
              {item.samples.map((sample) => (
                <li key={sample.path} className="flex items-baseline gap-3">
                  <span className="min-w-0 flex-1 truncate" title={sample.path}>
                    {sample.path}
                  </span>
                  <span className="shrink-0 tabular-nums">{formatBytes(sample.sizeBytes)}</span>
                </li>
              ))}
              {remaining > 0 && (
                <li className="pt-1 font-sans italic">
                  {t("e mais")} {remaining.toLocaleString(intlLocale())} {t("arquivos menores")}
                </li>
              )}
            </ul>
          )}
        </div>
        <span className="shrink-0 text-sm whitespace-nowrap tabular-nums text-muted-foreground">
          {formatBytes(item.sizeBytes)}
        </span>
      </div>
    </div>
  );
}
