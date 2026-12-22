import { useMemo, useState, type ReactNode } from "react";
import { Loader2, RefreshCw, Rocket } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { BootTimesPanel, useBootTimes } from "@/components/wincare/BootTimesPanel";
import { Switch } from "@/components/ui/switch";
import { ConfirmModal } from "@/components/wincare/ConfirmModal";
import { StartupAppIcon } from "@/components/wincare/StartupAppIcon";
import { StartupChangeBanner } from "@/components/wincare/StartupChangeBanner";
import { StartupHero } from "@/components/wincare/StartupHero";
import { getNative, isNative, SIMULATED_STARTUP } from "@/lib/wincare/bridge";

import { impactText, diagnoseStartup, enrichStartupItems } from "@/lib/wincare/startupAdvice";
import { formatBytes } from "@/lib/wincare/report";
import { invalidateSystemData } from "@/lib/wincare/systemData";
import type { StartupItem } from "@/lib/wincare/types";
import { useResource } from "@/lib/wincare/useResource";
import { PageHeader } from "./PageHeader";
import { Panel } from "./Panel";
import { EmptyState, LoadingState, ResourceView } from "./States";
import { StatusBadge } from "./StatusBadge";

import { t, tn } from "@/lib/i18n";
function sortStartup(items: StartupItem[]) {
  const adviceRank: Record<string, number> = { disable: 0, consider: 1, keep: 2 };
  const impactRank: Record<string, number> = { high: 0, medium: 1, low: 2, unknown: 3 };
  return [...items].sort((a, b) => {
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    const ar = adviceRank[a.recommendation ?? "keep"] ?? 2;
    const br = adviceRank[b.recommendation ?? "keep"] ?? 2;
    if (ar !== br) return ar - br;
    const ai = impactRank[a.impact ?? "unknown"] ?? 3;
    const bi = impactRank[b.impact ?? "unknown"] ?? 3;
    if (ai !== bi) return ai - bi;
    return (b.memMb ?? 0) - (a.memMb ?? 0);
  });
}

const isSystemItem = (item: StartupItem) => item.location === "hklm-run" || !!item.requiresAdmin;

/** As partes da lista: cada programa aparece uma vez só. */
function groupStartup(items: StartupItem[], suggested: Set<string>) {
  const on = items.filter((i) => i.enabled);
  const keep = (i: StartupItem) => (i.recommendation ?? "keep") === "keep";
  return {
    suggested: on.filter((i) => suggested.has(i.id)),
    optional: on.filter((i) => !suggested.has(i.id) && !keep(i)),
    keep: on.filter((i) => !suggested.has(i.id) && keep(i)),
    off: items.filter((i) => !i.enabled),
  };
}

async function loadStartup() {
  const native = getNative();
  if (!native?.listStartup) return enrichStartupItems(isNative() ? [] : SIMULATED_STARTUP);
  const list = await native.listStartup();
  return enrichStartupItems(Array.isArray(list) ? list : []);
}

export function StartupManager() {
  const resource = useResource(loadStartup, {
    errorMessage: t("Não foi possível ler a inicialização do Windows."),
  });
  const { reload, setData, refreshing, status } = resource;
  const items = useMemo(() => resource.data ?? [], [resource.data]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmBulk, setConfirmBulk] = useState(false);

  const diagnosis = useMemo(() => diagnoseStartup(items), [items]);
  const sorted = useMemo(() => sortStartup(items), [items]);
  const suggestedIds = useMemo(
    () =>
      diagnosis.recommendations
        .filter((r) => r.advice === "disable" && !r.requiresAdmin)
        .map((r) => r.id),
    [diagnosis.recommendations],
  );

  /** Recarrega e avisa o cache do Dashboard/Inteligência. */
  const refresh = async () => {
    invalidateSystemData("startup");
    await reload();
  };

  const setLocal = (ids: Set<string>, enabled: boolean) =>
    setData((prev) =>
      enrichStartupItems((prev ?? []).map((i) => (ids.has(i.id) ? { ...i, enabled } : i))),
    );

  const toggle = async (item: StartupItem, enabled: boolean) => {
    if (isSystemItem(item)) {
      toast.info(t("Este item vale para todos os usuários"), {
        description: t("Reinicie o WinCare como administrador para alterá-lo."),
      });
      return;
    }

    const native = getNative();
    if (!native?.setStartupEnabled) {
      setLocal(new Set([item.id]), enabled);
      toast.success(enabled ? t("Ativado (demonstração)") : t("Desativado (demonstração)"));
      return;
    }

    setBusyId(item.id);
    try {
      const out = await native.setStartupEnabled(item.id, enabled);
      if (!out.ok) {
        toast.error(t("Não foi possível alterar {name}.", { name: item.name }), {
          description: out.reason,
        });
        return;
      }
      toast.success(
        enabled
          ? t("{name} volta a abrir com o Windows", { name: item.name })
          : t("{name} não abre mais com o Windows", { name: item.name }),
      );
      await refresh();
    } catch (err) {
      toast.error(t("Não foi possível alterar {name}.", { name: item.name }), {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusyId(null);
    }
  };

  const disableSuggested = async () => {
    setConfirmBulk(false);
    const targets = items.filter((i) => suggestedIds.includes(i.id) && i.enabled);
    if (targets.length === 0) return;

    const native = getNative();
    if (!native?.setStartupEnabled) {
      setLocal(new Set(targets.map((t) => t.id)), false);
      toast.success(
        t("{plural} (demonstração)", {
          plural: tn(targets.length, "{n} programa desativado", "{n} programas desativados"),
        }),
      );
      return;
    }

    let ok = 0;
    try {
      for (const item of targets) {
        setBusyId(item.id);
        const out = await native.setStartupEnabled(item.id, false);
        if (out.ok) ok += 1;
      }
      toast.success(
        ok === targets.length
          ? t("{plural} na inicialização", {
              plural: tn(ok, "{n} programa desativado", "{n} programas desativados"),
            })
          : t("{ok} de {length} desativados", { ok, length: targets.length }),
      );
      await refresh();
    } catch (err) {
      toast.error(t("Não foi possível desativar os programas."), {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusyId(null);
    }
  };

  const ready = status === "ready";
  const boots = useBootTimes();
  const groups = useMemo(() => groupStartup(sorted, new Set(suggestedIds)), [sorted, suggestedIds]);
  const maxMem = Math.max(1, ...items.filter((i) => i.enabled).map((i) => i.memMb ?? 0));
  const row = (item: StartupItem, suggested = false) => (
    <StartupRow
      key={item.id}
      item={item}
      maxMem={maxMem}
      suggested={suggested}
      busy={busyId === item.id}
      locked={!!busyId}
      onToggle={(v) => void toggle(item, v)}
    />
  );

  return (
    <div className="space-y-6" data-wincare-startup>
      <PageHeader
        icon={Rocket}
        title={t("Inicialização")}
        subtitle={t("Quanto o PC demora para ligar e quais programas abrem sozinhos.")}
        actions={
          status !== "loading" && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="rounded-full"
              onClick={() => void refresh()}
              disabled={refreshing}
            >
              {refreshing ? <Loader2 className="animate-spin" /> : <RefreshCw />}
              {t("Atualizar")}
            </Button>
          )
        }
      />

      <StartupChangeBanner />

      {status !== "error" && (
        <StartupHero
          diagnosis={ready ? diagnosis : null}
          boots={boots}
          action={
            ready &&
            suggestedIds.length > 1 && (
              <Button
                type="button"
                size="lg"
                disabled={!!busyId}
                onClick={() => setConfirmBulk(true)}
              >
                {t("Não abrir mais os {length} sugeridos", { length: suggestedIds.length })}
              </Button>
            )
          }
        />
      )}

      <ResourceView
        resource={resource}
        errorTitle={t("Não foi possível ler a inicialização")}
        loading={<LoadingState label={t("Vendo quais programas abrem sozinhos…")} rows={5} />}
        isEmpty={(list) => list.length === 0}
        empty={
          <EmptyState
            icon={Rocket}
            title={t("Nenhum programa abre com o Windows")}
            description={t("O PC liga só com o Windows. Não há o que tirar daqui.")}
          />
        }
      >
        {() => (
          <div className="space-y-6">
            {groups.suggested.length > 0 && (
              <StartupGroup
                title={t("Podem parar de abrir sozinhos")}
                hint={t("Continuam instalados: você abre quando quiser usar.")}
              >
                {groups.suggested.map((item) => row(item, true))}
              </StartupGroup>
            )}
            {groups.optional.length > 0 && (
              <StartupGroup
                title={t("Você decide")}
                hint={t("Deixe ligados só os que usa logo que o PC liga.")}
              >
                {groups.optional.map((item) => row(item))}
              </StartupGroup>
            )}
            {groups.keep.length > 0 && (
              <StartupGroup
                title={t("Melhor deixar como está")}
                hint={t("Fazem parte do Windows, do hardware ou valem para todos os usuários.")}
              >
                {groups.keep.map((item) => row(item))}
              </StartupGroup>
            )}
            {groups.off.length > 0 && (
              <StartupGroup title={t("Não abrem mais sozinhos")}>
                {groups.off.map((item) => row(item))}
              </StartupGroup>
            )}
          </div>
        )}
      </ResourceView>

      {boots && <BootTimesPanel data={boots} />}

      <ConfirmModal
        open={confirmBulk}
        title={t("Parar de abrir estes programas?")}
        confirmLabel={t("Não abrir mais")}
        onConfirm={() => void disableSuggested()}
        onCancel={() => setConfirmBulk(false)}
      >
        <p>
          {t(
            "{list} deixam de abrir com o Windows. Continuam instalados, e dá para voltar atrás.",
            {
              list: groups.suggested.map((i) => i.name).join(", "),
            },
          )}
        </p>
      </ConfirmModal>
    </div>
  );
}

function StartupGroup({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <Panel>
      <div>
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        {hint && <p className="mt-0.5 text-sm text-muted-foreground">{hint}</p>}
      </div>
      <ul aria-label={title} className="divide-y divide-border/60">
        {children}
      </ul>
    </Panel>
  );
}

function StartupRow({
  item,
  maxMem,
  suggested,
  busy,
  locked,
  onToggle,
}: {
  item: StartupItem;
  /** O que mais usa memória na lista: o tamanho cheio da barra. */
  maxMem: number;
  suggested: boolean;
  busy: boolean;
  locked: boolean;
  onToggle: (enabled: boolean) => void;
}) {
  const name = item.name || t("Programa sem nome");
  const system = isSystemItem(item);
  const mem = item.enabled && item.running ? (item.memMb ?? 0) : 0;
  return (
    <li className="flex items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0">
      <StartupAppIcon src={item.iconDataUrl} name={name} size={36} />
      <div className="min-w-0 flex-1">
        <h3 className="truncate font-medium">{name}</h3>
        {item.enabled && item.recommendationReason && (
          <p className="text-sm text-muted-foreground">{item.recommendationReason}</p>
        )}
      </div>
      {mem > 0 ? (
        <div
          className="hidden w-36 shrink-0 @2xl/main:block"
          title={t("Memória que o programa usa agora neste PC")}
        >
          <p className="text-right text-sm tabular-nums">
            {t("{size} de memória", {
              size: mem < 1024 ? `${Math.round(mem)} MB` : formatBytes(mem * 1024 ** 2),
            })}
          </p>
          <div aria-hidden className="mt-1.5 h-2 overflow-hidden rounded-full bg-foreground/10">
            <div
              className="h-full rounded-full bg-data-2"
              style={{ width: `${Math.max(3, (mem / maxMem) * 100)}%` }}
            />
          </div>
        </div>
      ) : (
        item.enabled &&
        impactText(item) && (
          <StatusBadge
            tone="neutral"
            className="hidden shrink-0 @2xl/main:inline-flex"
            title={t("Fama do programa: não foi medido neste PC")}
          >
            {impactText(item)}
          </StatusBadge>
        )
      )}
      {busy ? (
        <Loader2 aria-hidden className="size-5 shrink-0 animate-spin text-muted-foreground" />
      ) : suggested ? (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="shrink-0 rounded-full"
          disabled={locked}
          aria-label={t("Não abrir mais {name}", { name })}
          onClick={() => onToggle(false)}
        >
          {t("Não abrir mais")}
        </Button>
      ) : system ? (
        <span className="shrink-0 text-xs text-muted-foreground">
          {t("Precisa de administrador")}
        </span>
      ) : (
        <Switch
          checked={item.enabled}
          disabled={locked}
          onCheckedChange={onToggle}
          aria-label={t("{name} abre com o Windows", { name })}
        />
      )}
    </li>
  );
}
