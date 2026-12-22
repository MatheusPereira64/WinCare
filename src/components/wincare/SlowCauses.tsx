import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { CheckCircle2, ExternalLink, Gauge, Loader2, XCircle } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { openWindowsTarget } from "@/lib/wincare/bridge";
import {
  endSlowApp,
  optimizeMemoryNow,
  type SlowCause,
  type SlowCheckResult,
} from "@/lib/wincare/slowCheck";
import type { Tone } from "@/lib/wincare/tone";
import { ConfirmModal } from "./ConfirmModal";
import { IconChip } from "./IconChip";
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

type EndTarget = Extract<SlowCause["action"], { type: "end-app" }>;

/** "Processador 64% · Memória 91% · Disco C: 48% ocupado · CPU 71 °C" */
export function slowSummaryText(s: NonNullable<SlowCheckResult["summary"]>) {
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
 * Botão de cada causa de lentidão. Só "Encerrar tarefa" fecha algo, e sempre
 * com confirmação (o `modal` precisa estar na tela).
 */
export function useSlowCauseActions(causes: SlowCause[]) {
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

  // Medição nova: nada foi resolvido ainda.
  useEffect(() => setDone(new Set()), [causes]);

  /** Causas resolvidas por uma ação (encerrar o Chrome resolve CPU e memória dele). */
  const markDone = (predicate: (c: SlowCause) => boolean) =>
    setDone((prev) => {
      const next = new Set(prev);
      causes.filter(predicate).forEach((c) => next.add(c.id));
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

  const modal = (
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
  );

  return { done, renderAction, modal };
}

export function SlowCauseItem({
  cause,
  done,
  action,
}: {
  cause: SlowCause;
  done: boolean;
  action: ReactNode;
}) {
  return (
    <li
      className={cn(
        "flex flex-wrap items-start gap-3 py-3 first:pt-0 last:pb-0",
        done && "opacity-70",
      )}
    >
      <IconChip icon={Gauge} tone={IMPACT[cause.impact].tone} size="sm" />
      <div className="min-w-0 flex-1 basis-56 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm font-medium">{cause.title}</p>
          <StatusBadge tone={IMPACT[cause.impact].tone}>{IMPACT[cause.impact].label}</StatusBadge>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">{cause.detail}</p>
      </div>
      <div className="ml-auto shrink-0">{action}</div>
    </li>
  );
}
