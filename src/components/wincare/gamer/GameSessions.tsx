import { useEffect, useState } from "react";
import { History, TrendingDown, TrendingUp, Trash2, Zap } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { intlLocale, t, tn } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { formatAge } from "@/lib/wincare/format";
import {
  MIN_COMPARE,
  bottleneckText,
  clearGamerSessions,
  gamerSessions,
  sessionAlertText,
  storeLabel,
  summarizeGames,
  type GameSession,
} from "@/lib/wincare/gamer";
import { ConfirmModal } from "../ConfirmModal";
import { Panel, PanelHeader } from "../Panel";
import { EmptyState, ErrorState, LoadingState } from "../States";
import { StatusBadge } from "../StatusBadge";
import { GameIcon } from "./GameIcon";

const minutesText = (m: number) =>
  m >= 60
    ? t("{h} h {m} min", { h: Math.floor(m / 60), m: Math.round(m % 60) })
    : t("{m} min", { m: Math.max(1, Math.round(m)) });

const when = (ms: number) =>
  new Date(ms).toLocaleString(intlLocale(), {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

/** Partidas registradas: resumo por jogo (com e sem Modo Jogo) e as últimas sessões. */
export function GameSessions({ refreshKey }: { refreshKey?: string | null }) {
  const [sessions, setSessions] = useState<GameSession[] | null>(null);
  const [error, setError] = useState(false);
  const [confirm, setConfirm] = useState(false);

  const load = async () => {
    setError(false);
    try {
      setSessions(await gamerSessions());
    } catch {
      setError(true);
    }
  };

  // Recarrega quando um jogo fecha (a sessão nova aparece).
  useEffect(() => {
    // Depois de um jogo fechar, espera o resumo ser gravado.
    const id = window.setTimeout(() => void load(), refreshKey ? 1500 : 0);
    return () => window.clearTimeout(id);
  }, [refreshKey]);

  const clear = async () => {
    setConfirm(false);
    const out = await clearGamerSessions();
    if (out.ok) {
      toast.success(t("Partidas apagadas."));
      setSessions([]);
    }
  };

  const games = sessions ? summarizeGames(sessions) : [];
  return (
    <Panel data-wincare-game-sessions>
      <PanelHeader
        icon={History}
        title={t("Partidas")}
        description={t(
          "Cada vez que você joga, o WinCare guarda o FPS médio, o 1% low, os engasgos e a temperatura máxima. Fica só neste PC.",
        )}
        actions={
          sessions?.length ? (
            <Button variant="ghost" size="sm" onClick={() => setConfirm(true)}>
              <Trash2 className="size-4" aria-hidden />
              {t("Apagar partidas")}
            </Button>
          ) : undefined
        }
      />
      {error ? (
        <ErrorState onRetry={() => void load()} size="sm" />
      ) : !sessions ? (
        <LoadingState label={t("Lendo as partidas…")} variant="cards" rows={3} />
      ) : sessions.length === 0 ? (
        <EmptyState
          icon={History}
          title={t("Nenhuma partida ainda")}
          description={t(
            "Jogue por pelo menos um minuto: quando o jogo fechar, a partida aparece aqui.",
          )}
          size="sm"
        />
      ) : (
        <>
          <ul className="grid gap-3 @2xl/main:grid-cols-2" aria-label={t("Resumo por jogo")}>
            {games.map((g) => (
              <li key={g.key} className="rounded-xl border border-border/60 bg-card/60 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <GameIcon src={g.icon} size="md" />
                  <h3 className="font-semibold">{g.name}</h3>
                  {storeLabel(g.store) && <StatusBadge>{storeLabel(g.store)}</StatusBadge>}
                </div>
                <p className="mt-1 text-sm text-muted-foreground">
                  {tn(g.sessions, "{n} partida", "{n} partidas")} · {minutesText(g.minutes)} ·{" "}
                  {t("última {when}", { when: formatAge(g.lastAt) })}
                </p>
                <p className="mt-2 text-2xl font-bold tabular-nums">
                  {t("{fps} FPS", { fps: g.avgFps })}
                  <span className="ml-2 text-sm font-normal text-muted-foreground">
                    {t("em média")}
                  </span>
                </p>
                {g.trendPct !== null && Math.abs(g.trendPct) >= 5 && (
                  <p
                    className={cn(
                      "mt-1 flex items-center gap-1 text-sm",
                      g.trendPct < 0 ? "text-warning" : "text-success",
                    )}
                  >
                    {g.trendPct < 0 ? (
                      <TrendingDown className="size-4" aria-hidden />
                    ) : (
                      <TrendingUp className="size-4" aria-hidden />
                    )}
                    {g.trendPct < 0
                      ? t("A última partida teve {n}% menos FPS que as anteriores.", {
                          n: Math.abs(g.trendPct),
                        })
                      : t("A última partida teve {n}% mais FPS que as anteriores.", {
                          n: g.trendPct,
                        })}
                  </p>
                )}
                {g.gameMode && (
                  <p className="mt-1 flex items-center gap-1 text-sm text-muted-foreground">
                    <Zap className="size-4 text-primary" aria-hidden />
                    {g.gameMode.diffPct === null
                      ? t(
                          "Modo Jogo: ainda não dá para comparar. São precisas {n} partidas com e {n} sem ({withN} com, {withoutN} sem até agora).",
                          {
                            n: MIN_COMPARE,
                            withN: g.gameMode.withN,
                            withoutN: g.gameMode.withoutN,
                          },
                        )
                      : t(
                          "Com Modo Jogo: {with} FPS ({withN}) · sem: {without} FPS ({withoutN}) · {diff}",
                          {
                            with: g.gameMode.withFps,
                            withN: tn(g.gameMode.withN, "{n} partida", "{n} partidas"),
                            without: g.gameMode.withoutFps,
                            withoutN: tn(g.gameMode.withoutN, "{n} partida", "{n} partidas"),
                            diff:
                              g.gameMode.diffPct === 0
                                ? t("sem diferença")
                                : g.gameMode.diffPct > 0
                                  ? t("+{n}%", { n: g.gameMode.diffPct })
                                  : t("{n}%", { n: g.gameMode.diffPct }),
                          },
                        )}
                  </p>
                )}
              </li>
            ))}
          </ul>

          <div>
            <h3 className="text-sm font-medium">{t("Últimas partidas")}</h3>
            <ul className="mt-2 divide-y divide-border/60" aria-label={t("Últimas partidas")}>
              {sessions.slice(0, 12).map((s) => {
                const neck = bottleneckText(s.bottleneck);
                return (
                  <li key={s.id} className="py-3 first:pt-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                      <p className="flex flex-wrap items-center gap-x-1.5 text-sm">
                        <GameIcon src={s.icon} size="sm" />
                        <span className="font-medium">{s.name}</span>{" "}
                        <span className="text-muted-foreground">
                          {when(s.startedAt)} · {minutesText(s.minutes)}
                        </span>
                        {s.gameMode && (
                          <span className="ml-2 inline-flex align-middle">
                            <StatusBadge tone="primary">{t("Modo Jogo")}</StatusBadge>
                          </span>
                        )}
                      </p>
                      <p className="text-sm tabular-nums">
                        {t("{avg} FPS · 1% low {low}", {
                          avg: Math.round(s.avgFps),
                          low: Math.round(s.low1Fps),
                        })}
                        {s.gpuTempMax !== null &&
                          ` · ${t("GPU até {n} °C", { n: Math.round(s.gpuTempMax) })}`}
                      </p>
                    </div>
                    {neck && <p className="text-xs text-muted-foreground">{neck.title}</p>}
                    {s.alerts.length > 0 && (
                      <ul className="mt-1 space-y-0.5">
                        {s.alerts.map((a) => (
                          <li key={a} className="text-xs text-warning">
                            {sessionAlertText(a, s)}
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </>
      )}
      <ConfirmModal
        open={confirm}
        title={t("Apagar todas as partidas?")}
        confirmLabel={t("Apagar")}
        destructive
        onConfirm={() => void clear()}
        onCancel={() => setConfirm(false)}
      >
        {t("O resumo por jogo e a comparação com o Modo Jogo começam do zero.")}
      </ConfirmModal>
    </Panel>
  );
}
