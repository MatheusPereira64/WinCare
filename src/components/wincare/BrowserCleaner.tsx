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
  ShieldCheck,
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
import { IconChip } from "./IconChip";
import { Panel } from "./Panel";
import { DATA_FILL, DATA_REST, SegmentBar, type Segment } from "./SegmentBar";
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
  /** O que o clique no cartão marca (sem cookies nem histórico). */
  safeBytes: number;
  icon?: string | null;
  items: CleanerItem[];
}

/* Com o app aberto, cookies e histórico ficam bloqueados: são bancos em uso. */
const isLocked = (item: CleanerItem) => item.running && CATEGORY[item.category].risky;

/* Dá para marcar em grupo sem perder nada: caches e temporários voltam sozinhos. */
const isSafe = (item: CleanerItem) => !CATEGORY[item.category].risky;

function groupByApp(items: CleanerItem[]): AppGroup[] {
  const groups = new Map<string, AppGroup>();
  for (const item of items) {
    const group = groups.get(item.appId) ?? {
      appId: item.appId,
      appName: item.appName,
      appKind: item.appKind,
      running: item.running,
      sizeBytes: 0,
      safeBytes: 0,
      icon: item.icon,
      items: [],
    };
    group.sizeBytes += item.sizeBytes;
    if (isSafe(item)) group.safeBytes += item.sizeBytes;
    group.items.push(item);
    groups.set(item.appId, group);
  }
  return [...groups.values()].sort((a, b) => b.safeBytes - a.safeBytes);
}

/** Uma cor por app (os maiores); o resto junta em "Outros". */
const COLORED = 5;

function toSegments(groups: AppGroup[]): Segment[] {
  const sized = groups.filter((g) => g.safeBytes > 0);
  const top = sized.length > COLORED + 1 ? sized.slice(0, COLORED) : sized;
  const rest = sized.slice(top.length).reduce((sum, g) => sum + g.safeBytes, 0);
  const segments = top.map((g, i) => ({
    id: g.appId,
    label: g.appName,
    value: g.safeBytes,
    text: formatBytes(g.safeBytes),
    className: DATA_FILL[i],
  }));
  if (!rest) return segments;
  return [
    ...segments,
    {
      id: "rest",
      label: t("Outros"),
      value: rest,
      text: formatBytes(rest),
      className: DATA_REST,
    },
  ];
}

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
  const segments = useMemo(() => toSegments(groups), [groups]);
  const selectedItems = useMemo(
    () => items.filter((i) => selected.has(i.id) && !isLocked(i)),
    [items, selected],
  );
  const selectedBytes = selectedItems.reduce((sum, i) => sum + i.sizeBytes, 0);
  const safeItems = items.filter(isSafe);
  const safeBytes = safeItems.reduce((sum, i) => sum + i.sizeBytes, 0);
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
    <div className="space-y-4" data-wincare-cleaner>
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
            <div className="space-y-4">
              <Panel className="bg-tint-data-1 bg-none @2xl/main:p-8">
                <div className="flex flex-col gap-x-12 gap-y-6 @3xl/main:flex-row @3xl/main:items-center">
                  <div className="shrink-0">
                    <h2 className="text-base font-normal text-muted-foreground">
                      {t("Dá para liberar até")}
                    </h2>
                    <p className="text-5xl leading-tight font-semibold tracking-tight whitespace-nowrap tabular-nums @xl/main:text-6xl">
                      {formatBytes(safeBytes)}
                    </p>
                  </div>
                  <SegmentBar
                    label={t("De onde vem esse espaço")}
                    segments={segments}
                    className="min-w-0 flex-1"
                  />
                </div>
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <ShieldCheck aria-hidden className="size-4.5 shrink-0 text-success" />
                  {t("Senhas, favoritos e extensões nunca são tocados.")}
                </p>
              </Panel>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold tracking-tight">
                  {t("Escolha o que limpar")}
                </h2>
                <div className="flex flex-wrap items-center gap-2">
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
                    variant="secondary"
                    size="sm"
                    className="rounded-full"
                    disabled={busy || safeItems.length === 0}
                    title={t("Cookies e histórico não entram: marque dentro de cada navegador.")}
                    onClick={() => toggleMany(safeItems, !allSafe)}
                  >
                    {allSafe ? t("Desmarcar todos") : t("Selecionar todos")}
                  </Button>
                </div>
              </div>

              <div className="grid items-start gap-3 @lg/main:grid-cols-2 @4xl/main:grid-cols-3">
                {groups.map((group) => (
                  <AppCard
                    key={group.appId}
                    group={group}
                    selected={selected}
                    open={expanded === group.appId}
                    busy={busy}
                    onOpen={(open) => setExpanded(open ? group.appId : null)}
                    onToggleMany={toggleMany}
                    onToggle={toggle}
                  />
                ))}
              </div>

              {/* Fica à vista enquanto a lista rola. */}
              <div className="sticky bottom-4 z-20 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-popover px-5 py-3 shadow-lg">
                <p className="text-sm" aria-live="polite">
                  {selectedItems.length === 0
                    ? t("Nada selecionado")
                    : t("{size} selecionados", { size: formatBytes(selectedBytes) })}
                </p>
                <Button
                  type="button"
                  size="lg"
                  disabled={busy || selectedItems.length === 0}
                  onClick={() => setConfirming(true)}
                >
                  {cleaning ? <Loader2 className="animate-spin" /> : <Trash2 />}
                  {cleaning
                    ? t("Limpando…")
                    : selectedItems.length === 0
                      ? t("Limpar selecionados")
                      : t("Limpar {selectedBytes}", { selectedBytes: formatBytes(selectedBytes) })}
                </Button>
              </div>
            </div>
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
    </div>
  );
}

function AppIcon({ group }: { group: AppGroup }) {
  const Icon = GROUP_ICON[group.appKind] ?? AppWindow;
  if (group.icon)
    return (
      <img src={group.icon} alt="" className="size-10 shrink-0 rounded-lg" draggable={false} />
    );
  return <IconChip icon={Icon} tone={group.appKind === "system" ? "primary" : "neutral"} />;
}

/** Um app: clicar no cartão marca o que é seguro; "Ver detalhes" abre o resto. */
function AppCard({
  group,
  selected,
  open,
  busy,
  onOpen,
  onToggleMany,
  onToggle,
}: {
  group: AppGroup;
  selected: Set<string>;
  open: boolean;
  busy: boolean;
  onOpen: (open: boolean) => void;
  onToggleMany: (list: CleanerItem[], checked: boolean) => void;
  onToggle: (id: string, checked: boolean) => void;
}) {
  const safe = group.items.filter(isSafe);
  const safeOn = safe.filter((i) => selected.has(i.id)).length;
  const chosen = group.items.some((i) => selected.has(i.id) && !isLocked(i));
  return (
    <div
      className={cn(
        "overflow-hidden rounded-2xl border bg-card transition-colors",
        chosen ? "border-primary bg-primary/10" : "border-border/60",
        open && "col-span-full",
      )}
    >
      <div
        className={cn(
          "relative flex items-center gap-3.5 p-4 transition-colors",
          safe.length > 0 && !busy && "hover:bg-muted/30",
        )}
      >
        <AppIcon group={group} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
            {group.appName}
            {group.running && <StatusBadge tone="warning">{t("Aberto")}</StatusBadge>}
          </div>
          <p className="text-xl leading-snug font-semibold whitespace-nowrap tabular-nums">
            {formatBytes(group.safeBytes || group.sizeBytes)}
          </p>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={`cleaner-group-${group.appId}`}
            aria-label={
              open
                ? t("Ocultar detalhes de {appName}", { appName: group.appName })
                : t("Ver detalhes de {appName}", { appName: group.appName })
            }
            onClick={() => onOpen(!open)}
            className="relative z-10 -mx-2 mt-0.5 flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
          >
            {open ? t("Ocultar detalhes") : t("Ver detalhes")}
            <ChevronDown
              aria-hidden
              className={cn("size-3.5 transition-transform", open && "rotate-180")}
            />
          </button>
        </div>
        {safe.length > 0 && (
          // static + after:inset-0: o cartão inteiro é a área de clique da caixa.
          <Checkbox
            checked={safeOn === safe.length ? true : safeOn > 0 ? "indeterminate" : false}
            disabled={busy}
            onCheckedChange={(v) => onToggleMany(safe, v === true)}
            aria-label={
              group.appKind === "system"
                ? t("Selecionar {appName}", { appName: group.appName })
                : t("Selecionar o cache de {appName}", { appName: group.appName })
            }
            className="static size-5 self-start after:inset-0"
          />
        )}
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
              onToggle={onToggle}
            />
          ))}
        </div>
      )}
    </div>
  );
}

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
