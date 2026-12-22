import { useEffect, useState } from "react";
import { Loader2, MemoryStick, Shield, Sparkles } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { getNative, isNative, type MemoryOptimizeResult } from "@/lib/wincare/bridge";
import { useAdmin } from "@/lib/wincare/useAdmin";
import { isSystemInfoLoading, useSystemInfo } from "@/lib/wincare/useSystem";
import { cn } from "@/lib/utils";
import { listProcesses, type ProcessInfo } from "@/lib/wincare/systemTools";
import { useRevealOnArrival } from "@/lib/wincare/useRevealOnArrival";
import { formatDecimal, formatGb } from "@/lib/wincare/format";
import { TONE_TEXT, usageTone } from "@/lib/wincare/tone";
import { Panel, PanelHeader } from "./Panel";
import { StatusBadge } from "./StatusBadge";

import { t } from "@/lib/i18n";
function formatGbFromMb(mb: number) {
  if (mb >= 1024) return `${formatDecimal(mb / 1024)} GB`;
  return `${Math.round(mb)} MB`;
}

function simulateOptimize(usedPct: number, totalGb: number): Promise<MemoryOptimizeResult> {
  const totalMb = Math.max(1024, Math.round(totalGb * 1024));
  const beforeUsed = Math.round((usedPct / 100) * totalMb);
  const freedMb = Math.min(beforeUsed - 200, 420 + Math.round(Math.random() * 980));
  const afterUsed = Math.max(200, beforeUsed - freedMb);
  return new Promise((resolve) => {
    window.setTimeout(() => {
      resolve({
        ok: true,
        freedMb,
        trimmed: 48 + Math.round(Math.random() * 40),
        skipped: 12,
        standbyPurged: true,
        before: {
          totalMb,
          usedMb: beforeUsed,
          freeMb: totalMb - beforeUsed,
          usagePct: usedPct,
        },
        after: {
          totalMb,
          usedMb: afterUsed,
          freeMb: totalMb - afterUsed,
          usagePct: Math.round((afterUsed / totalMb) * 100),
        },
        message: t("Liberou cerca de {freedMb} MB de RAM.", { freedMb }),
      });
    }, 1100);
  });
}

/** Abaixo disto o Windows administra sozinho: otimizar não deixa o PC mais rápido. */
const NEARLY_FULL = 85;

/** Processo que mais ocupa memória, lido só quando ela está quase cheia. */
function useTopMemory(enabled: boolean) {
  const [top, setTop] = useState<ProcessInfo | null>(null);
  useEffect(() => {
    if (!enabled) return setTop(null);
    let alive = true;
    listProcesses()
      .then((list) => {
        if (alive) setTop([...list].sort((a, b) => b.memMb - a.memMb)[0] ?? null);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [enabled]);
  return top;
}

export function MemoryOptimizerCard() {
  const info = useSystemInfo(2500);
  const loading = isSystemInfoLoading(info);
  const reveal = useRevealOnArrival(loading);
  const { elevated } = useAdmin();
  const native = isNative();
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<MemoryOptimizeResult | null>(null);

  const usedPct = info.memoryUsage;
  const usedGb =
    typeof info.memoryUsedGb === "number"
      ? info.memoryUsedGb
      : (info.memoryUsage / 100) * (info.memoryTotalGb || 0);

  const tone = TONE_TEXT[usageTone(usedPct)];

  const nearlyFull = !loading && usedPct >= NEARLY_FULL;
  const top = useTopMemory(nearlyFull);
  const hint = nearlyFull
    ? top
      ? t(
          "Quase cheia. Quem mais usa é {name} ({size}): fechar esse programa ajuda mais do que otimizar.",
          { name: top.name, size: formatGbFromMb(top.memMb) },
        )
      : t("Quase cheia. Feche os programas que não está usando.")
    : t("Há memória livre: não precisa otimizar. O Windows já cuida disso sozinho.");

  const run = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const api = getNative();
      const result = api?.optimizeMemory
        ? await api.optimizeMemory()
        : await simulateOptimize(info.memoryUsage, info.memoryTotalGb || 16);
      setLast(result);
      if (result.ok) {
        toast.success(result.message || t("Memória otimizada."), {
          description:
            result.freedMb && result.freedMb > 0
              ? t("{freedMb} a menos em uso", { freedMb: formatGbFromMb(result.freedMb) })
              : undefined,
        });
      } else {
        toast.error(result.message || t("Não foi possível otimizar a memória."));
      }
    } catch (error) {
      toast.error(t("Não foi possível otimizar a memória."), {
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel>
      <PanelHeader
        icon={MemoryStick}
        size="sm"
        title={t("Memória")}
        badges={
          native &&
          elevated && (
            <StatusBadge tone="success">
              <Shield aria-hidden className="size-3" /> {t("Administrador")}
            </StatusBadge>
          )
        }
        description={hint}
      />

      <div className="flex flex-wrap items-end justify-between gap-4">
        {loading ? (
          <div aria-hidden className="space-y-2 py-1">
            <Skeleton className="h-7 w-16 rounded-md" />
            <Skeleton delay={90} className="h-2.5 w-28 rounded-full" />
          </div>
        ) : (
          <div className={cn(reveal && "animate-content-in")}>
            <p className={cn("text-3xl font-semibold tracking-tight tabular-nums", tone)}>
              {Math.round(usedPct)}
              <span className="text-lg text-muted-foreground">%</span>
            </p>
            <p className="text-xs text-muted-foreground">
              {t("{used} de {total} GB em uso", {
                used: formatGb(usedGb),
                total: info.memoryTotalGb || "—",
              })}
            </p>
          </div>
        )}
        <Button
          type="button"
          variant={nearlyFull ? "default" : "secondary"}
          className="rounded-full px-5"
          disabled={busy}
          onClick={() => void run()}
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
          {busy ? t("Otimizando…") : t("Otimizar agora")}
        </Button>
      </div>

      {last?.ok && (
        <p className="text-xs text-muted-foreground">
          {last.freedMb && last.freedMb > 0 ? (
            <>
              {t("Liberou")}{" "}
              <span className="font-medium text-foreground">{formatGbFromMb(last.freedMb)}</span>
              {typeof last.trimmed === "number"
                ? t(" · {trimmed} processos", { trimmed: last.trimmed })
                : null}
              {last.standbyPurged ? t(" · lista de espera limpa") : null}
            </>
          ) : (
            last.message
          )}
        </p>
      )}
    </Panel>
  );
}
