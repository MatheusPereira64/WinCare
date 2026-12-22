import { useEffect, useState } from "react";
import { Cpu, Gamepad2, Gauge, MemoryStick, ShieldAlert, Thermometer, Zap } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { intlLocale, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { formatAge, formatDecimal } from "@/lib/wincare/format";
import {
  bottleneckText,
  gamerSessions,
  markGame,
  storeLabel,
  type GameSession,
  type GamerState,
} from "@/lib/wincare/gamer";
import { AreaChart } from "../AreaChart";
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

const FEEL = {
  smooth: { tint: "bg-tint-success", title: () => t("Rodando liso") },
  fair: { tint: "bg-tint-warning", title: () => t("Dá para jogar") },
  slow: { tint: "bg-tint-danger", title: () => t("Está travando") },
} as const;

/** 60 quadros por segundo é liso; abaixo de 30 a imagem engasga. */
const fpsFeel = (fps: number | null): keyof typeof FEEL | null =>
  fps === null ? null : fps >= 58 ? "smooth" : fps >= 30 ? "fair" : "slow";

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
      <Panel className="bg-tint-data-2 bg-none @2xl/main:p-8" data-wincare-gamer-live>
        <div className="grid items-center gap-x-12 gap-y-6 @3xl/main:grid-cols-[auto_1fr]">
          <LastMatch />
          <div className="min-w-0 space-y-4">
            <div>
              <h2 className="text-2xl font-semibold tracking-tight text-balance @xl/main:text-3xl">
                {t("Nenhum jogo aberto")}
              </h2>
              <p className="mt-1.5 text-base text-muted-foreground">
                {focus
                  ? t(
                      "{name} está desenhando {fps} quadros por segundo, mas não parece um jogo. Se for, marque abaixo.",
                      { name: focus.name, fps: num(focus.fps) },
                    )
                  : t("Abra um jogo: o FPS e as temperaturas aparecem aqui sozinhos.")}
              </p>
            </div>
            {focus && (
              <Button onClick={() => void mark()} disabled={marking}>
                {t("Tratar {name} como jogo", { name: focus.name })}
              </Button>
            )}
          </div>
        </div>
      </Panel>
    );
  }

  const neck = bottleneckText(game.bottleneck, game.refreshHz);
  const vram =
    state.gpu.memoryUsedMb !== null && state.gpu.memoryTotalMb
      ? Math.round((state.gpu.memoryUsedMb / state.gpu.memoryTotalMb) * 100)
      : null;
  const gpuTemp = state.gpu.temperature;
  const cpuTemp = state.cpu.temperature;
  const feel = game.idle ? null : fpsFeel(game.sessionAvgFps ?? game.fps);
  return (
    <Panel
      className={cn(
        "bg-none transition-colors duration-500 @2xl/main:p-8",
        feel ? FEEL[feel].tint : "bg-tint-data-2",
      )}
      data-wincare-gamer-live
      aria-live="off"
    >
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
      />

      <div className="grid items-center gap-x-12 gap-y-5 @3xl/main:grid-cols-[auto_1fr]">
        <div>
          <p
            className="text-7xl leading-none font-semibold tracking-tight tabular-nums"
            data-testid="gamer-fps"
          >
            {num(game.fps)}
          </p>
          <p className="mt-2 text-sm text-muted-foreground">{t("quadros por segundo (FPS)")}</p>
        </div>
        <div className="min-w-0 space-y-3">
          {feel && (
            <p className="text-2xl font-semibold tracking-tight @xl/main:text-3xl">
              {FEEL[feel].title()}
            </p>
          )}
          <AreaChart
            grid={false}
            className="h-20"
            max={60}
            series={[{ values: game.fpsHistory, className: "text-data-2" }]}
          />
          <p className="text-sm text-muted-foreground">
            {t("Média da partida: {fps}", { fps: num(game.sessionAvgFps, " FPS") })}
          </p>
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-3 @2xl/main:grid-cols-4">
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
      </dl>

      {neck && (
        <div className="rounded-xl border border-border/60 bg-card/60 p-3 text-sm">
          <p className="font-medium">{neck.title}</p>
          <p className="mt-0.5 text-muted-foreground">{neck.detail}</p>
        </div>
      )}

      <details>
        <summary className="cursor-pointer text-sm text-muted-foreground select-none">
          {t("Detalhes técnicos")}
        </summary>
        <div className="mt-4 space-y-4">
          <dl className="grid grid-cols-2 gap-3 @2xl/main:grid-cols-4">
            <Metric
              icon={Gauge}
              label={t("1% low")}
              value={num(game.sessionLow1Fps, " FPS")}
              hint={t("nos piores momentos")}
            />
            <Metric
              icon={Gauge}
              label={t("Tempo de quadro")}
              value={game.avgMs === null ? "—" : `${formatDecimal(game.avgMs, 1)} ms`}
            />
            <Metric icon={Gauge} label={t("Engasgos")} value={num(game.stutters)} />
            <Metric
              icon={Thermometer}
              label={t("Temperatura da CPU")}
              value={num(cpuTemp, " °C")}
              hint={cpuTemp === null ? t("Abra o LibreHardwareMonitor para ver") : undefined}
              tone={cpuTemp !== null && cpuTemp >= 90 ? "danger" : undefined}
            />
          </dl>
          <FrameTimeChart values={game.frameTimes} refreshHz={game.refreshHz} />
          <p className="text-xs break-all text-muted-foreground">{game.exe}</p>
        </div>
      </details>
    </Panel>
  );
}

/** Número grande sem jogo aberto: o da última partida registrada. */
function LastMatch() {
  const [last, setLast] = useState<GameSession | null>(null);
  useEffect(() => {
    let alive = true;
    void gamerSessions()
      .then((list) => alive && setLast(list[0] ?? null))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  if (!last)
    return (
      <span
        aria-hidden
        className="flex size-24 items-center justify-center rounded-full bg-data-2/15 text-data-2"
      >
        <Gamepad2 className="size-12" />
      </span>
    );
  return (
    <div className="max-w-64">
      <p className="text-sm text-muted-foreground">{t("Na última partida")}</p>
      <p className="mt-1 text-6xl leading-none font-semibold tracking-tight tabular-nums">
        {num(last.avgFps)}
        <span className="ml-2 text-2xl">{"FPS"}</span>
      </p>
      <p className="mt-2 text-sm text-muted-foreground">
        {last.name} · {formatAge(last.startedAt)}
      </p>
    </div>
  );
}
