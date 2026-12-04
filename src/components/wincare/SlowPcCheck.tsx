import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { CheckCircle2, ExternalLink, Loader2, RefreshCw, Snail, XCircle } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { openWindowsTarget } from "@/lib/wincare/bridge";
import {
  endSlowApp,
  optimizeMemoryNow,
  runSlowCheck,
  SLOW_CHECK_SECONDS,
  type SlowCause,
  type SlowCheckResult,
} from "@/lib/wincare/slowCheck";
import type { Tone } from "@/lib/wincare/tone";
import { ConfirmModal } from "./ConfirmModal";
import { Panel, PanelHeader } from "./Panel";
import { EmptyState } from "./States";
import { StatusBadge } from "./StatusBadge";

import { t } from "@/lib/i18n";
const IMPACT: Record<SlowCause["impact"], { label: string; tone: Tone }> = {
  high: {
    get label() {
      return t("Impacto alto");
    },
    tone: "danger",
  },
  medium: {
    get label() {
      return t("Impacto médio");
    },
    tone: "warning",
  },
  low: {
    get label() {
      return t("Impacto baixo");
    },
    tone: "neutral",
  },
};

/** O que a tela diz enquanto mede (pelo tempo decorrido). */
const STEPS = [
  {
    from: 0,
    get label() {
      return t("Medindo o processador…");
    },
  },
  {
    from: 4,
    get label() {
      return t("Vendo quem está usando a memória…");
    },
  },
  {
    from: 8,
    get label() {
      return t("Medindo o disco…");
    },
  },
  {
    from: 11,
    get label() {
      return t("Conferindo temperatura e Windows Update…");
    },
  },
];

type EndTarget = Extract<SlowCause["action"], { type: "end-app" }>;

/** "Processador 64% · Memória 91% · Disco C: 48% ocupado · CPU 71 °C" */
function summaryText(s: NonNullable<SlowCheckResult["summary"]>) {
  return [
    typeof s.cpuPct === "number"
      ? t("Processador {cpuPct}%", { cpuPct: Math.round(s.cpuPct) })
      : null,
    typeof s.memPct === "number" ? t("Memória {memPct}%", { memPct: Math.round(s.memPct) }) : null,
    typeof s.diskBusyPct === "number"
      ? t("Disco{v} {diskBusyPct}% ocupado", {
          v: s.diskLabel ? ` ${s.diskLabel}` : "",
          diskBusyPct: Math.round(s.diskBusyPct),
        })
      : null,
    typeof s.cpuTemp === "number" ? `CPU ${s.cpuTemp} °C` : null,
    typeof s.gpuTemp === "number" ? `GPU ${s.gpuTemp} °C` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * "Por que meu PC está lento agora?": mede por ~15 s e lista as causas do
 * maior para o menor impacto, cada uma com a ação sugerida. Só "Encerrar
 * tarefa" muda algo, e sempre com confirmação.
 */
export function SlowPcCheck() {
  const [result, setResult] = useState<SlowCheckResult | null>(null);
  const [running, setRunning] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [done, setDone] = useState<Set<string>>(new Set());
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [endTarget, setEndTarget] = useState<EndTarget | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (!running) return;
    const started = Date.now();
    const id = window.setInterval(() => setElapsed((Date.now() - started) / 1000), 250);
    return () => window.clearInterval(id);
  }, [running]);

  const start = async () => {
    setRunning(true);
    setElapsed(0);
    setDone(new Set());
    const out = await runSlowCheck().catch(() => null);
    if (!alive.current) return;
    setRunning(false);
    setResult(out ?? { ok: false, reason: "read-failed", causes: [] });
  };

  /** Causas resolvidas por uma ação (encerrar o Chrome resolve CPU e memória dele). */
  const markDone = (predicate: (c: SlowCause) => boolean) =>
    setDone((prev) => {
      const next = new Set(prev);
      result?.causes.filter(predicate).forEach((c) => next.add(c.id));
      return next;
    });

  const confirmEnd = async () => {
    const target = endTarget;
    if (!target) return;
    setEndTarget(null);
    setBusyAction(target.key);
    try {
      const out = await endSlowApp(target.key, target.appName);
      if (out.ok) {
        toast.success(
          out.alreadyClosed
            ? t("{appName} já tinha sido fechado.", { appName: target.appName })
            : t("{appName} foi encerrado.", { appName: target.appName }),
        );
        markDone((c) => c.action?.type === "end-app" && c.action.key === target.key);
      } else {
        toast.error(t("Não foi possível encerrar {appName}.", { appName: target.appName }), {
          description: out.reason,
        });
      }
    } finally {
      if (alive.current) setBusyAction(null);
    }
  };

  const optimize = async (cause: SlowCause) => {
    setBusyAction(cause.id);
    try {
      const out = await optimizeMemoryNow();
      if (out.ok) {
        toast.success(t("Memória otimizada."), { description: out.message });
        markDone((c) => c.id === cause.id);
      } else {
        toast.error(t("Não foi possível otimizar a memória."), { description: out.message });
      }
    } finally {
      if (alive.current) setBusyAction(null);
    }
  };

  const renderAction = (cause: SlowCause) => {
    const action = cause.action;
    if (done.has(cause.id)) {
      return (
        <span className="flex items-center gap-1 text-xs font-medium text-success">
          <CheckCircle2 aria-hidden className="size-4" /> {t("Feito")}
        </span>
      );
    }
    if (!action) return null;
    const busy =
      busyAction === cause.id || (action.type === "end-app" && busyAction === action.key);
    switch (action.type) {
      case "end-app":
        return (
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={!!busyAction}
            onClick={() => setEndTarget(action)}
            aria-label={t("Encerrar tarefa: {appName}", { appName: action.appName })}
          >
            {busy ? <Loader2 className="animate-spin" /> : <XCircle />}
            {action.label}
          </Button>
        );
      case "optimize-memory":
        return (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={!!busyAction}
            onClick={() => void optimize(cause)}
          >
            {busy && <Loader2 className="animate-spin" />}
            {action.label}
          </Button>
        );
      case "open":
        return (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => void openWindowsTarget(action.target)}
          >
            <ExternalLink /> {action.label}
          </Button>
        );
      case "route":
        return (
          <Button asChild size="sm" variant="secondary">
            <Link to={action.to as "/"}>{action.label}</Link>
          </Button>
        );
    }
  };

  const progress = Math.min(95, (elapsed / SLOW_CHECK_SECONDS) * 100);
  const step = [...STEPS].reverse().find((s) => elapsed >= s.from) ?? STEPS[0];
  const causes = result?.ok ? result.causes : [];

  return (
    <Panel data-wincare-slow-check aria-labelledby="slow-check-title" role="region">
      <PanelHeader
        icon={Snail}
        titleId="slow-check-title"
        title={t("Por que meu PC está lento agora?")}
        description={t(
          "Em cerca de {SLOW_CHECK_SECONDS} segundos o WinCare mede processador, memória, disco, temperatura e o Windows Update e mostra o que está pesando, do maior para o menor impacto.",
          { SLOW_CHECK_SECONDS },
        )}
        actions={
          <Button type="button" disabled={running} onClick={() => void start()}>
            {running ? <Loader2 className="animate-spin" /> : result ? <RefreshCw /> : <Snail />}
            {running ? t("Medindo…") : result ? t("Medir de novo") : t("Descobrir o motivo")}
          </Button>
        }
      />

      {running && (
        <div className="space-y-2" role="status" aria-live="polite">
          <div className="flex items-center justify-between gap-3 text-sm">
            <span>{step.label}</span>
            <span className="text-xs text-muted-foreground tabular-nums">
              {t("{SLOW_CHECK_SECONDS} de ~{SLOW_CHECK_SECONDS2} s", {
                SLOW_CHECK_SECONDS: Math.min(SLOW_CHECK_SECONDS, Math.round(elapsed)),
                SLOW_CHECK_SECONDS2: SLOW_CHECK_SECONDS,
              })}
            </span>
          </div>
          <div
            role="progressbar"
            aria-label={t("Medindo o PC")}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress)}
            className="h-2 overflow-hidden rounded-full bg-muted/60"
          >
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-300"
              style={{ width: `${progress}%` }}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {t("Continue usando o PC normalmente: a ideia é medir a lentidão como ela está agora.")}
          </p>
        </div>
      )}

      {!running && result && (
        <div className="space-y-3" aria-live="polite">
          {!result.ok ? (
            <EmptyState
              size="sm"
              icon={Snail}
              title={t("Não foi possível medir agora")}
              description={
                result.reason === "unsupported" || result.reason === "not-windows"
                  ? t("Esta medição só funciona no app para Windows.")
                  : t("O Windows não respondeu às leituras. Tente de novo em instantes.")
              }
            />
          ) : causes.length === 0 ? (
            <EmptyState
              size="sm"
              tone="success"
              icon={CheckCircle2}
              title={t("Nada pesando agora")}
              description={t(
                "Processador, memória e disco ficaram folgados durante a medição. Se a lentidão vem e vai, meça de novo na hora em que ela acontecer.",
              )}
            />
          ) : (
            <ol aria-label={t("Causas da lentidão, da maior para a menor")} className="space-y-2">
              {causes.map((cause, index) => (
                <li
                  key={cause.id}
                  className={cn(
                    "flex flex-wrap items-start justify-between gap-3 rounded-2xl border px-4 py-3",
                    cause.impact === "high" && !done.has(cause.id)
                      ? "border-destructive/40 bg-destructive/5"
                      : "border-border/60 bg-card/60",
                    done.has(cause.id) && "opacity-70",
                  )}
                >
                  <div className="min-w-0 flex-1 basis-72 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-muted-foreground tabular-nums">
                        {index + 1}.
                      </span>
                      <p className="text-sm font-semibold">{cause.title}</p>
                      <StatusBadge tone={IMPACT[cause.impact].tone}>
                        {IMPACT[cause.impact].label}
                      </StatusBadge>
                    </div>
                    <p className="text-sm text-muted-foreground">{cause.detail}</p>
                  </div>
                  <div className="shrink-0 self-center">{renderAction(cause)}</div>
                </li>
              ))}
            </ol>
          )}
          {result.ok && result.summary && (
            <p className="text-xs text-muted-foreground">
              {t("Medido por {durationSec} s: {summaryText}.", {
                durationSec: Math.round(result.summary.durationSec),
                summaryText: summaryText(result.summary),
              })}
            </p>
          )}
        </div>
      )}

      <ConfirmModal
        open={!!endTarget}
        title={t("Encerrar {appName}?", { appName: endTarget?.appName ?? "programa" })}
        confirmLabel={t("Encerrar tarefa")}
        destructive
        onConfirm={() => void confirmEnd()}
        onCancel={() => setEndTarget(null)}
      >
        <p className="flex gap-2 text-sm text-muted-foreground">
          <XCircle aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
          <span>
            {endTarget && endTarget.count > 1
              ? t(
                  "Fecha {name} por inteiro ({count} processos), como “Finalizar tarefa” no Gerenciador de Tarefas. O que não foi salvo nele se perde.",
                  { name: endTarget.appName, count: endTarget.count },
                )
              : t(
                  "Fecha {name} por inteiro, como “Finalizar tarefa” no Gerenciador de Tarefas. O que não foi salvo nele se perde.",
                  { name: endTarget?.appName ?? t("o programa") },
                )}
          </span>
        </p>
      </ConfirmModal>
    </Panel>
  );
}
