import { useState } from "react";
import { Cpu, Gamepad2, Gauge, MemoryStick, ShieldAlert, Thermometer, Zap } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { intlLocale, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { formatDecimal } from "@/lib/wincare/format";
import { bottleneckText, markGame, storeLabel, type GamerState } from "@/lib/wincare/gamer";
import { TONE_CALLOUT } from "@/lib/wincare/tone";
import { Sparkline } from "../Sparkline";
import { Panel, PanelHeader } from "../Panel";
import { EmptyState, LoadingState } from "../States";
import { StatusBadge } from "../StatusBadge";
import { GameIcon } from "./GameIcon";
import { FrameTimeChart } from "./FrameTimeChart";

const duration = (seconds: number) => {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return h > 0 ? t("{h} h {m} min", { h, m }) : t("{m} min", { m: Math.max(m, 0) });
};

const num = (v: number | null | undefined, suffix = "") =>
  v === null || v === undefined ? "—" : `${Math.round(v).toLocaleString(intlLocale())}${suffix}`;

function Metric({
  icon: Icon,
  label,
  value,
  hint,
  tone,
}: {
  icon: typeof Cpu;
  label: string;
  value: string;
  hint?: string;
  tone?: "warning" | "danger" | "primary";
}) {
  return (
    <div className="rounded-xl border border-border/60 bg-card/60 p-3">
      <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon className="size-3.5" aria-hidden />
        {label}
      </dt>
      <dd
        className={cn(
          "mt-1 text-lg font-semibold tabular-nums",
          tone === "danger" && "text-destructive",
          tone === "warning" && "text-warning",
        )}
      >
        {value}
      </dd>
      {hint && <dd className="text-xs text-muted-foreground">{hint}</dd>}
    </div>
  );
}

/** Painel ao vivo do jogo aberto: FPS, tempo de quadro, placa de vídeo e processador. */
export function LiveGamePanel({
  state,
  onState,
}: {
  state: GamerState | null;
  onState: (s: GamerState) => void;
}) {
  const [marking, setMarking] = useState(false);

  if (!state) {
    return (
      <Panel padding="lg">
        <LoadingState label={t("Procurando um jogo aberto…")} variant="chart" />
      </Panel>
    );
  }

  if (state.permission === "denied") {
    return (
      <Panel padding="lg">
        <EmptyState
          icon={ShieldAlert}
          tone="warning"
          title={t("O Windows não deixou medir o FPS")}
          description={t(
            "Para ler os quadros dos jogos, sua conta precisa estar no grupo “Usuários de log de desempenho” do Windows (ou o WinCare precisa abrir como administrador). Depois de entrar no grupo, saia e entre de novo no Windows.",
          )}
        />
      </Panel>
    );
  }

  const game = state.game;
  if (!game) {
    const focus = state.focus;
    const mark = async () => {
      setMarking(true);
      try {
        const next = await markGame(true);
        if (!next.state) toast.error(next.reason || t("O Windows não aceitou a mudança."));
        else {
          onState(next.state);
          toast.success(t("{name} agora conta como jogo.", { name: focus?.name ?? "" }));
        }
      } finally {
        setMarking(false);
      }
    };
    return (
      <Panel padding="lg" data-wincare-gamer-live>
        <EmptyState
          icon={Gamepad2}
          tone="primary"
          title={t("Nenhum jogo aberto")}
          description={
            focus
              ? t(
                  "{name} está desenhando {fps} quadros por segundo, mas não parece um jogo (não está em tela cheia nem numa pasta de jogos). Se for um jogo, marque abaixo.",
                  { name: focus.name, fps: num(focus.fps) },
                )
              : t(
                  "Abra um jogo: o WinCare reconhece sozinho e mostra aqui o FPS, o tempo de quadro e as temperaturas. A partida fica registrada quando você fechar.",
                )
          }
          action={
            focus ? (
              <Button onClick={() => void mark()} disabled={marking}>
                {t("Tratar {name} como jogo", { name: focus.name })}
              </Button>
            ) : undefined
          }
        />
      </Panel>
    );
  }

  const neck = bottleneckText(game.bottleneck, game.refreshHz);
  const vram =
    state.gpu.memoryUsedMb !== null && state.gpu.memoryTotalMb
      ? Math.round((state.gpu.memoryUsedMb / state.gpu.memoryTotalMb) * 100)
      : null;
  const gpuTemp = state.gpu.temperature;
  return (
    <Panel padding="lg" variant="hero" data-wincare-gamer-live aria-live="off">
      <PanelHeader
        icon={Gamepad2}
        media={<GameIcon src={game.icon} size="lg" />}
        title={game.name}
        badges={
          <>
            {storeLabel(game.store) && <StatusBadge>{storeLabel(game.store)}</StatusBadge>}
            <StatusBadge tone={game.idle ? "neutral" : "success"} dot>
              {game.idle ? t("Pausado") : t("Jogando há {time}", { time: duration(game.seconds) })}
            </StatusBadge>
            {state.gameMode.active && (
              <StatusBadge tone="primary">
                <Zap className="size-3" aria-hidden /> {t("Modo Jogo")}
              </StatusBadge>
            )}
          </>
        }
        description={game.exe}
      />

      <div className="grid gap-5 @3xl/main:grid-cols-[minmax(0,15rem)_1fr]">
        <div>
          <p className="text-sm text-muted-foreground">{t("FPS agora")}</p>
          <p className="text-6xl font-bold tabular-nums tracking-tight" data-testid="gamer-fps">
            {num(game.fps)}
          </p>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
            <div>
              <dt className="text-muted-foreground">{t("Média da partida")}</dt>
              <dd className="font-semibold tabular-nums">{num(game.sessionAvgFps, " FPS")}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t("1% low")}</dt>
              <dd className="font-semibold tabular-nums">{num(game.sessionLow1Fps, " FPS")}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t("Tempo de quadro")}</dt>
              <dd className="font-semibold tabular-nums">
                {game.avgMs === null ? "—" : `${formatDecimal(game.avgMs, 1)} ms`}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t("Engasgos")}</dt>
              <dd className="font-semibold tabular-nums">{game.stutters}</dd>
            </div>
          </dl>
        </div>
        <div className="min-w-0 space-y-3">
          <FrameTimeChart values={game.frameTimes} refreshHz={game.refreshHz} />
          <Sparkline
            values={game.fpsHistory}
            label={t("FPS nos últimos minutos")}
            suffix=" FPS"
            className="h-10"
          />
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-3 @2xl/main:grid-cols-5">
        <Metric icon={Gauge} label={t("Uso da GPU")} value={num(state.gpu.usage, "%")} />
        <Metric
          icon={Thermometer}
          label={t("Temperatura da GPU")}
          value={num(gpuTemp, " °C")}
          tone={
            gpuTemp !== null && gpuTemp >= 85
              ? "danger"
              : gpuTemp !== null && gpuTemp >= 80
                ? "warning"
                : undefined
          }
        />
        <Metric
          icon={MemoryStick}
          label={t("Memória de vídeo")}
          value={num(vram, "%")}
          hint={
            state.gpu.memoryUsedMb !== null && state.gpu.memoryTotalMb
              ? t("{used} de {total} GB", {
                  used: formatDecimal(state.gpu.memoryUsedMb / 1024, 1),
                  total: formatDecimal(state.gpu.memoryTotalMb / 1024, 1),
                })
              : undefined
          }
          tone={vram !== null && vram >= 95 ? "warning" : undefined}
        />
        <Metric
          icon={Cpu}
          label={t("Processador")}
          value={num(state.cpu.usage, "%")}
          hint={
            game.cpuGame !== null
              ? t("O jogo usa {n}%", { n: formatDecimal(game.cpuGame, 1) })
              : undefined
          }
        />
        <Metric
          icon={Thermometer}
          label={t("Temperatura da CPU")}
          value={num(state.cpu.temperature, " °C")}
          hint={
            state.cpu.temperature === null ? t("Abra o LibreHardwareMonitor para ver") : undefined
          }
          tone={
            state.cpu.temperature !== null && state.cpu.temperature >= 90 ? "danger" : undefined
          }
        />
      </dl>

      {neck && (
        <div className={cn("rounded-xl border p-3 text-sm", TONE_CALLOUT.neutral)}>
          <p className="font-medium text-foreground">{neck.title}</p>
          <p className="mt-0.5">{neck.detail}</p>
        </div>
      )}
    </Panel>
  );
}
