import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  CircleAlert,
  Download,
  EyeOff,
  Loader2,
  RefreshCw,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import {
  cachedProgramUpdates,
  cancelProgramUpdates,
  dismissProgramUpdateSummary,
  enqueueProgramUpdates,
  ignoreProgramUpdate,
  listProgramUpdates,
  restoreProgramUpdate,
  type ProgramUpdate,
  type ProgramUpdateList,
  type ProgramUpdateQueueResult,
  type ProgramUpdateQueueState,
} from "@/lib/wincare/programUpdates";
import { useProgramUpdateQueue } from "@/lib/wincare/useProgramUpdateQueue";
import { ConfirmModal, ModalShell } from "./ConfirmModal";
import { Panel, PanelHeader } from "./Panel";
import { StatusBadge } from "./StatusBadge";

import { t, tn } from "@/lib/i18n";
const PREVIEW = 5;

const REASON_TEXT: Record<string, string> = {
  get "no-winget"() {
    return t(
      "O winget (Gerenciador de Pacotes do Windows) não está instalado. Instale o “Instalador de Aplicativo” pela Microsoft Store.",
    );
  },
  get "winget-failed"() {
    return t("O winget não respondeu. Tente de novo em alguns minutos.");
  },
};

type ItemStatus = "idle" | "queued" | "running" | ProgramUpdateQueueResult["status"];

function statusByProgram(queue: ProgramUpdateQueueState) {
  const map = new Map<string, { status: ItemStatus; message: string | null }>();
  for (const r of queue.results) map.set(r.id, { status: r.status, message: r.message });
  for (const p of queue.pending) map.set(p.id, { status: "queued", message: null });
  if (queue.current) map.set(queue.current.id, { status: "running", message: null });
  return map;
}

/**
 * Programas com versão nova (winget). A fila roda no processo principal: um
 * por vez, em modo silencioso, e continua se você sair desta tela. Dá para
 * cancelar os que ainda esperam; o que está instalando sempre termina.
 */
export function ProgramUpdates() {
  const initial = cachedProgramUpdates();
  const [items, setItems] = useState<ProgramUpdate[]>(initial?.items ?? []);
  const [state, setState] = useState<"idle" | "loading" | "ready" | "error" | "hidden">(
    initial ? "ready" : "idle",
  );
  const [reason, setReason] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);
  const [extra, setExtra] = useState<
    Pick<ProgramUpdateList, "ignored" | "skipped" | "skippedNames">
  >(initial ?? {});
  const [ignoreTarget, setIgnoreTarget] = useState<ProgramUpdate | null>(null);
  const [showIgnored, setShowIgnored] = useState(false);
  const queue = useProgramUpdateQueue();
  const alive = useRef(true);

  const applyList = useCallback((out: ProgramUpdateList) => {
    setItems(out.items);
    setExtra({ ignored: out.ignored, skipped: out.skipped, skippedNames: out.skippedNames });
  }, []);

  const load = useCallback(
    async (force: boolean) => {
      setState("loading");
      const out = await listProgramUpdates(force).catch(() => null);
      if (!alive.current) return;
      if (!out || (!out.ok && out.reason === "unsupported") || out.reason === "not-windows") {
        setState("hidden");
        return;
      }
      applyList(out);
      setReason(out.ok ? null : (out.reason ?? "winget-failed"));
      setState(out.ok ? "ready" : "error");
    },
    [applyList],
  );

  const ignore = async (item: ProgramUpdate, mode: "version" | "all") => {
    setIgnoreTarget(null);
    const out = await ignoreProgramUpdate(item.id, mode).catch(() => null);
    if (!out || !alive.current) return;
    applyList(out);
    toast.success(
      mode === "all"
        ? t("{name} não vai mais aparecer nas atualizações.", { name: item.name })
        : t("A versão {available} de {name} não vai mais aparecer.", {
            available: item.available,
            name: item.name,
          }),
      { description: t("Dá para voltar a mostrar em “Ignoradas”.") },
    );
  };

  const restore = async (id: string) => {
    const out = await restoreProgramUpdate(id).catch(() => null);
    if (out && alive.current) applyList(out);
  };

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /** Situação de cada programa na fila (o resultado mais recente vale). */
  const statusMap = useMemo(() => statusByProgram(queue), [queue]);
  const statusOf = (id: string) => statusMap.get(id) ?? { status: "idle" as const, message: null };

  // Atualizados saem da lista; os outros continuam com a situação ao lado.
  const visible = items.filter((p) => statusOf(p.id).status !== "updated");
  const shown = expanded ? visible : visible.slice(0, PREVIEW);
  const waiting = visible.filter((p) =>
    ["idle", "cancelled", "failed"].includes(statusOf(p.id).status),
  );
  const done = queue.results.length;

  const enqueue = async (ids: string[]) => {
    const out = await enqueueProgramUpdates(ids).catch(() => null);
    if (!out) {
      toast.error(t("Não foi possível começar a atualização."));
    } else if (out.rejected.length) {
      toast.error(t("A lista de atualizações mudou."), {
        description: t("Clique em Procurar e tente de novo."),
      });
    }
  };

  if (state === "hidden") return null;

  return (
    <Panel data-wincare-program-updates>
      <PanelHeader
        icon={Download}
        size="sm"
        title={t("Atualizações de programas")}
        description={
          state === "idle"
            ? queue.running
              ? t("Continua mesmo se você sair desta tela ou fechar a janela.")
              : t("Consulta o catálogo da Microsoft (winget) só quando você clicar em Procurar.")
            : state === "loading"
              ? t("Procurando versões novas com o winget…")
              : state === "error"
                ? (REASON_TEXT[reason ?? ""] ?? REASON_TEXT["winget-failed"])
                : queue.running
                  ? t("Continua mesmo se você sair desta tela ou fechar a janela.")
                  : visible.length
                    ? t("{plural} versão nova. Atualizar corrige falhas de segurança.", {
                        plural: tn(visible.length, "{n} programa tem", "{n} programas têm"),
                      })
                    : t("Todos os programas que o winget conhece estão na versão mais nova.")
        }
        actions={
          <div className="flex flex-wrap gap-2">
            {queue.running && queue.pending.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void cancelProgramUpdates()}
              >
                <X /> {t("Cancelar os que faltam ({length})", { length: queue.pending.length })}
              </Button>
            )}
            {!queue.running && state === "ready" && waiting.length > 1 && (
              <Button type="button" size="sm" onClick={() => setConfirmAll(true)}>
                <Download /> {t("Atualizar todos")}
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={state === "loading" || queue.running}
              onClick={() => void load(true)}
            >
              {state === "loading" ? <Loader2 className="animate-spin" /> : <RefreshCw />}
              {t("Procurar")}
            </Button>
          </div>
        }
      />

      {queue.running && (
        <div className="space-y-1.5" role="status" aria-live="polite">
          <p className="text-sm">
            {queue.current
              ? t("Atualizando {name} ({done} de {total})…", {
                  name: queue.current.name,
                  done: done + 1,
                  total: queue.total,
                })
              : t("Terminando…")}
          </p>
          <div
            role="progressbar"
            aria-label={t("Atualizações de programas")}
            aria-valuemin={0}
            aria-valuemax={queue.total}
            aria-valuenow={done}
            className="h-1.5 overflow-hidden rounded-full bg-muted/60"
          >
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-500"
              style={{ width: `${(done / Math.max(1, queue.total)) * 100}%` }}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              "O instalador em andamento sempre termina: parar no meio pode deixar o programa quebrado.",
            )}
          </p>
        </div>
      )}

      {queue.summary && <QueueSummary />}

      {state === "ready" && visible.length === 0 && !queue.running && !queue.summary && (
        <p className="flex items-center gap-2 text-sm text-success">
          <CheckCircle2 aria-hidden className="size-4" /> {t("Tudo em dia")}
        </p>
      )}

      {state === "ready" && visible.length > 0 && (
        <>
          <ul className="divide-y divide-border/60" aria-label={t("Atualizações disponíveis")}>
            {shown.map((item) => {
              const { status, message } = statusOf(item.id);
              return (
                <li key={item.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{item.name}</p>
                    <p className="flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
                      {item.version ?? t("versão desconhecida")}
                      <ArrowRight aria-hidden className="size-3" />
                      <span className="font-medium text-foreground">{item.available}</span>
                    </p>
                    {status === "failed" && message && (
                      <p className="mt-0.5 text-xs text-destructive">{message}</p>
                    )}
                  </div>
                  {status === "running" ? (
                    <StatusBadge tone="primary">
                      <Loader2 aria-hidden className="size-3 animate-spin" /> {t("Atualizando…")}
                    </StatusBadge>
                  ) : status === "queued" ? (
                    <StatusBadge>{t("Na fila")}</StatusBadge>
                  ) : (
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setIgnoreTarget(item)}
                        aria-label={t("Ignorar {name}", { name: item.name })}
                        title={t("Não mostrar esta atualização")}
                      >
                        <EyeOff /> {t("Ignorar")}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void enqueue([item.id])}
                        aria-label={`${status === "failed" ? t("Tentar de novo") : t("Atualizar")} ${item.name}`}
                      >
                        {status === "failed" ? t("Tentar de novo") : t("Atualizar")}
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {visible.length > PREVIEW && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="self-start"
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded
                ? t("Mostrar menos")
                : t("Ver todos ({length})", { length: visible.length })}
            </Button>
          )}
          <p className="text-xs text-muted-foreground">
            {t(
              "Feche o programa antes de atualizar. Alguns instaladores pedem permissão de administrador.",
            )}
          </p>
        </>
      )}

      {state === "ready" && !!extra.skipped && (
        <details className="text-xs text-muted-foreground" data-wincare-skipped-updates>
          <summary className="cursor-pointer">
            {extra.skipped === 1
              ? t("1 programa não pôde ser lido e não será atualizado por aqui.")
              : t("{skipped} programas não puderam ser lidos e não serão atualizados por aqui.", {
                  skipped: extra.skipped,
                })}
          </summary>
          <p className="mt-1">
            {t(
              "O winget cortou o nome ou o identificador. Atualize esses pelo próprio programa: {join}.",
              { join: (extra.skippedNames ?? []).join(", ") },
            )}
          </p>
        </details>
      )}

      {state === "ready" && !!extra.ignored?.length && (
        <div className="space-y-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="self-start"
            aria-expanded={showIgnored}
            onClick={() => setShowIgnored((v) => !v)}
          >
            <EyeOff /> {t("Ignoradas ({length})", { length: extra.ignored.length })}
          </Button>
          {showIgnored && (
            <ul className="divide-y divide-border/60" aria-label={t("Atualizações ignoradas")}>
              {extra.ignored.map((rule) => (
                <li key={rule.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{rule.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {rule.mode === "all"
                        ? t("Todas as versões{v}", {
                            v: rule.available
                              ? t(" (oferecida agora: {available})", { available: rule.available })
                              : "",
                          })
                        : t("Só a versão {version}", { version: rule.version })}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void restore(rule.id)}
                    aria-label={t("Voltar a mostrar {name}", { name: rule.name })}
                  >
                    {t("Voltar a mostrar")}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <ModalShell
        open={!!ignoreTarget}
        title={t("Ignorar a atualização de {name}?", { name: ignoreTarget?.name ?? "programa" })}
        icon={<EyeOff className="size-5 shrink-0 text-muted-foreground" />}
        onClose={() => setIgnoreTarget(null)}
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setIgnoreTarget(null)}>
              {t("Cancelar")}
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => ignoreTarget && void ignore(ignoreTarget, "version")}
            >
              {t("Só a versão {available}", { available: ignoreTarget?.available })}
            </Button>
            <Button type="button" onClick={() => ignoreTarget && void ignore(ignoreTarget, "all")}>
              {t("Todas as versões")}
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted-foreground">
          {t(
            "“Só a versão” esconde esta atualização até sair uma mais nova. “Todas as versões” esconde o programa das atualizações de vez. Em qualquer caso ele também fica fora de “Atualizar todos”, e dá para voltar a mostrar em “Ignoradas”.",
          )}
        </p>
      </ModalShell>

      <ConfirmModal
        open={confirmAll}
        title={t("Atualizar {plural}?", {
          plural: tn(waiting.length, "{n} programa", "{n} programas"),
        })}
        confirmLabel={t("Atualizar todos")}
        onConfirm={() => {
          setConfirmAll(false);
          void enqueue(waiting.map((p) => p.id));
        }}
        onCancel={() => setConfirmAll(false)}
      >
        <p>
          {t(
            "O WinCare atualiza um por vez, sem abrir os instaladores, e continua mesmo se você sair desta tela. Pode levar vários minutos e o Windows pode pedir permissão de administrador para alguns. Salve o que estiver aberto nesses programas antes; dá para cancelar os que ainda não começaram.",
          )}
        </p>
      </ConfirmModal>
    </Panel>
  );
}

/** Resumo do lote que terminou: quantos foram atualizados, falharam ou foram cancelados. */
function QueueSummary() {
  const { summary } = useProgramUpdateQueue();
  if (!summary) return null;
  const ok = summary.failed === 0;
  return (
    <div
      role="status"
      aria-label={t("Resumo das atualizações")}
      className={cn(
        "space-y-2 rounded-2xl border p-3",
        ok ? "border-success/40 bg-success/5" : "border-warning/40 bg-warning/5",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <p className="flex items-center gap-2 text-sm font-semibold">
          {ok ? (
            <CheckCircle2 aria-hidden className="size-4 text-success" />
          ) : (
            <CircleAlert aria-hidden className="size-4 text-warning" />
          )}
          {summary.title}
        </p>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-8 rounded-full"
          onClick={() => void dismissProgramUpdateSummary()}
        >
          {t("Fechar")}
        </Button>
      </div>
      {summary.failures.length > 0 && (
        <ul className="space-y-1 text-sm" aria-label={t("Por que falharam")}>
          {summary.failures.map((f) => (
            <li key={f.id}>
              <span className="font-medium">{f.name}:</span>{" "}
              <span className="text-muted-foreground">{f.message}</span>
            </li>
          ))}
        </ul>
      )}
      {summary.restartRequired && (
        <p className="text-xs text-muted-foreground">
          {t("Reinicie o PC para concluir algumas atualizações.")}
        </p>
      )}
    </div>
  );
}
