import { useMemo, useState } from "react";
import { FolderOpen, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { getNative, isNative, SIMULATED_DISK_USAGE } from "@/lib/wincare/bridge";
import { formatBytes } from "@/lib/wincare/report";
import type { DiskUsageFolder } from "@/lib/wincare/types";
import { invalidateSystemData } from "@/lib/wincare/systemData";
import { useResource } from "@/lib/wincare/useResource";
import { ConfirmModal } from "./ConfirmModal";
import { Panel } from "./Panel";
import { EmptyState, LoadingState, ResourceView } from "./States";
import { StatusBadge } from "./StatusBadge";

import { t } from "@/lib/i18n";
async function loadFolders() {
  const native = getNative();
  if (!native?.diskUsage) return SIMULATED_DISK_USAGE;
  const list = await native.diskUsage();
  return Array.isArray(list) ? list : [];
}

export function DiskSpaceAnalyzer() {
  const resource = useResource(loadFolders, {
    errorMessage: t("Não foi possível medir as pastas."),
  });
  const { reload, setData, refreshing, status } = resource;
  const folders = useMemo(() => resource.data ?? [], [resource.data]);
  const [clearingId, setClearingId] = useState<string | null>(null);
  const [pending, setPending] = useState<DiskUsageFolder | null>(null);
  const nativeMode = isNative();
  const busy = status === "loading" || refreshing;

  const refresh = async () => {
    invalidateSystemData("folders");
    await reload();
  };

  const total = useMemo(() => folders.reduce((s, f) => s + (f.sizeBytes || 0), 0), [folders]);
  const sorted = useMemo(
    () => [...folders].sort((a, b) => (b.sizeBytes || 0) - (a.sizeBytes || 0)),
    [folders],
  );

  const clearFolder = async (folder: DiskUsageFolder) => {
    setPending(null);
    const native = getNative();
    if (!native?.clearDiskFolder) {
      setData((prev) => (prev ?? []).map((f) => (f.id === folder.id ? { ...f, sizeBytes: 0 } : f)));
      toast.success(t("{label} limpa (demonstração)", { label: folder.label }));
      return;
    }

    setClearingId(folder.id);
    try {
      const out = await native.clearDiskFolder(folder.id);
      if (!out.ok) {
        toast.error(t("Não foi possível limpar {label}.", { label: folder.label }), {
          description: out.reason,
        });
        return;
      }
      const freed =
        typeof out.freedBytes === "number" && out.freedBytes > 1
          ? formatBytes(out.freedBytes)
          : undefined;
      toast.success(
        freed
          ? t("{label}: ~{freed} liberados", { label: folder.label, freed })
          : t("{label} limpa", { label: folder.label }),
      );
      await refresh();
    } catch (err) {
      toast.error(t("Não foi possível limpar {label}.", { label: folder.label }), {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setClearingId(null);
    }
  };

  return (
    <section className="space-y-4" data-wincare-disk-usage aria-labelledby="disk-usage-title">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 id="disk-usage-title" className="text-lg font-semibold">
            {t("Análise de espaço")}
          </h2>
          <p className="text-sm text-muted-foreground">
            {t("Pastas que costumam encher o disco. Limpe com um clique o que for seguro.")}
          </p>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => void refresh()}
          disabled={busy}
        >
          {busy ? <Loader2 className="animate-spin" /> : <RefreshCw />}
          {t("Analisar de novo")}
        </Button>
      </div>

      <ResourceView
        resource={resource}
        errorTitle={t("Não foi possível medir as pastas")}
        loading={
          <LoadingState label={t("Medindo as pastas (pode levar alguns segundos)…")} rows={4} />
        }
        isEmpty={(list) => list.length === 0}
        empty={
          <EmptyState
            icon={FolderOpen}
            title={t("Nenhuma pasta medida")}
            description={t("As pastas analisadas não existem neste computador ou estão vazias.")}
          />
        }
      >
        {() => (
          <>
            <p className="text-xs text-muted-foreground">
              {t("Total medido nestas pastas:")} <strong>{formatBytes(total)}</strong>
              {!nativeMode && t(" (dados de demonstração)")}
            </p>
            <ul className="grid gap-3" aria-label={t("Pastas analisadas")}>
              {sorted.map((folder) => {
                const pct = total > 0 ? Math.round((folder.sizeBytes / total) * 100) : 0;
                return (
                  <li key={folder.id}>
                    <Panel padding="sm" className="gap-3">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <FolderOpen className="size-4 shrink-0 text-primary" aria-hidden />
                            <h3 className="min-w-0 font-semibold break-words">{folder.label}</h3>
                            <StatusBadge>{formatBytes(folder.sizeBytes)}</StatusBadge>
                            {folder.clearable ? (
                              <StatusBadge tone="success">{t("Pode limpar")}</StatusBadge>
                            ) : (
                              <StatusBadge>{t("Só leitura")}</StatusBadge>
                            )}
                          </div>
                          <p
                            className="mt-1 truncate font-mono text-xs text-muted-foreground"
                            title={folder.path}
                          >
                            {folder.path}
                          </p>
                          {folder.hint && (
                            <p className="mt-1 text-xs text-muted-foreground">{folder.hint}</p>
                          )}
                        </div>
                        {folder.clearable && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="shrink-0"
                            aria-label={t("Limpar {label}", { label: folder.label })}
                            disabled={clearingId === folder.id || folder.sizeBytes <= 0}
                            onClick={() => setPending(folder)}
                          >
                            {clearingId === folder.id ? (
                              <Loader2 className="animate-spin" />
                            ) : (
                              <Trash2 />
                            )}
                            {t("Limpar")}
                          </Button>
                        )}
                      </div>
                      <Progress
                        value={pct}
                        className="h-1.5"
                        aria-label={t("{label}: parte do total medido", { label: folder.label })}
                        aria-valuetext={t("{pct}% do total ({sizeBytes})", {
                          pct,
                          sizeBytes: formatBytes(folder.sizeBytes),
                        })}
                      />
                    </Panel>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </ResourceView>

      <ConfirmModal
        open={!!pending}
        title={t("Limpar pasta")}
        confirmLabel={t("Limpar agora")}
        destructive
        onCancel={() => setPending(null)}
        onConfirm={() => {
          if (pending) void clearFolder(pending);
        }}
      >
        {pending && (
          <>
            <p>
              {t("Remover o conteúdo de")} <strong>{pending.label}</strong> (
              {formatBytes(pending.sizeBytes)})?
            </p>
            <p className="font-mono text-xs break-all">{pending.path}</p>
            <p>
              {t(
                "Esta ação não envia arquivos para a Lixeira (exceto limpeza da própria Lixeira).",
              )}
            </p>
          </>
        )}
      </ConfirmModal>
    </section>
  );
}
