import { useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Cable,
  CheckCircle2,
  CircleAlert,
  CircleX,
  Clapperboard,
  Gamepad2,
  Gauge as GaugeIcon,
  RefreshCw,
  Upload,
  Video,
  Wifi,
  WifiOff,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useRevealOnArrival } from "@/lib/wincare/useRevealOnArrival";
import { formatAge, formatDecimal, formatRate } from "@/lib/wincare/format";
import { internetFit, speedHeadline, type Fit, type Speed } from "@/lib/wincare/internetFit";
import { formatBytes } from "@/lib/wincare/report";
import {
  networkStatus,
  speedTest,
  type NetworkStatus,
  type SpeedTestResult,
} from "@/lib/wincare/systemTools";
import { useHistory, usePollingStatus } from "@/lib/wincare/useLive";
import { AreaChart } from "./AreaChart";
import { Gauge } from "./Gauge";
import { IconChip } from "./IconChip";
import { Panel } from "./Panel";
import { ChartSkeleton } from "./States";

import { t, intlLocale } from "@/lib/i18n";
const HISTORY_KEY = "wincare:speed-tests";
const MAX_HISTORY = 8;

interface SavedTest {
  at: number;
  latencyMs: number;
  downloadMbps: number;
  uploadMbps: number;
}

function loadHistory(): SavedTest[] {
  try {
    const raw = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
    return Array.isArray(raw)
      ? raw.filter((t) => typeof t?.downloadMbps === "number").slice(-MAX_HISTORY)
      : [];
  } catch {
    return [];
  }
}

function saveHistory(list: SavedTest[]) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(-MAX_HISTORY)));
  } catch {
    /* armazenamento indisponível: o histórico só não persiste */
  }
}

/** "186,7" (vírgula no português); acima de 100 sem casa decimal. */
const formatMbps = (mbps: number | undefined) =>
  mbps === undefined ? "—" : formatDecimal(mbps, mbps >= 100 ? 0 : 1);

const LEVEL = {
  good: {
    tint: "bg-tint-success",
    text: "text-success",
    icon: CheckCircle2,
    word: () => t("Dá conta"),
  },
  limited: {
    tint: "bg-tint-warning",
    text: "text-warning",
    icon: CircleAlert,
    word: () => t("Mais ou menos"),
  },
  poor: {
    tint: "bg-tint-danger",
    text: "text-destructive",
    icon: CircleX,
    word: () => t("Difícil"),
  },
} as const;

const FIT_ICON = { movies: Clapperboard, games: Gamepad2, calls: Video, upload: Upload } as const;
const FIT_COLOR: Record<Fit["id"], string> = {
  movies: "text-data-1",
  games: "text-data-2",
  calls: "text-data-3",
  upload: "text-data-4",
};

/** Arco do velocímetro: escala logarítmica (10 Mbps a 1 Gbps ocupam o anel todo). */
const ringFraction = (mbps: number) =>
  Math.max(0.02, Math.min(1, Math.log10(Math.max(1, mbps)) / 3));

/** Internet: velocidade medida, para que ela serve e o que passa pela rede agora. */
export function NetworkDashboard() {
  const { data: net, settled } = usePollingStatus<NetworkStatus>(networkStatus, 2000);
  // Até a 1ª leitura: esqueleto no cartão da conexão e no tráfego.
  const loading = !net && !settled;
  const reveal = useRevealOnArrival(loading);
  const down = useHistory(net?.downBps ?? null, 40);
  const up = useHistory(net?.upBps ?? null, 40);
  const [running, setRunning] = useState(false);
  const [last, setLast] = useState<SpeedTestResult | null>(null);
  const [history, setHistory] = useState<SavedTest[]>([]);

  useEffect(() => setHistory(loadHistory()), []);

  const run = async () => {
    setRunning(true);
    try {
      const out = await speedTest();
      setLast(out);
      if (out.ok && out.downloadMbps !== undefined) {
        const next = [
          ...history,
          {
            at: out.at ?? Date.now(),
            latencyMs: out.latencyMs ?? 0,
            downloadMbps: out.downloadMbps,
            uploadMbps: out.uploadMbps ?? 0,
          },
        ].slice(-MAX_HISTORY);
        setHistory(next);
        saveHistory(next);
      }
    } finally {
      setRunning(false);
    }
  };

  const shown = last?.ok
    ? last
    : history.length
      ? { ok: true, ...history[history.length - 1] }
      : null;
  const adapter = net?.adapter;
  const offline = !!adapter && !adapter.connected;
  const ConnIcon = offline ? WifiOff : adapter?.kind === "wifi" ? Wifi : Cable;
  const peak = useMemo(() => Math.max(64 * 1024, ...down, ...up), [down, up]);
  const maxTest = Math.max(1, ...history.map((t) => t.downloadMbps));
  const speed: Speed | null = shown && {
    latencyMs: shown.latencyMs ?? 0,
    downloadMbps: shown.downloadMbps ?? 0,
    uploadMbps: shown.uploadMbps ?? 0,
  };
  const verdict = speed && speedHeadline(speed.downloadMbps);
  const tint = running
    ? "bg-tint-primary"
    : offline
      ? "bg-tint-danger"
      : verdict
        ? LEVEL[verdict.level].tint
        : "bg-card";

  return (
    <div className="space-y-4">
      <Panel className={cn("bg-none transition-colors duration-500 @2xl/main:p-8", tint)}>
        <div className="flex flex-col items-center gap-x-12 gap-y-6 @2xl/main:flex-row">
          <div className={cn(running && "animate-pulse")}>
            <Gauge
              value={speed && !running ? ringFraction(speed.downloadMbps) * 100 : 0}
              color="var(--data-5)"
              main={running ? "…" : speed ? formatMbps(speed.downloadMbps) : "—"}
              detail={t("Mbps para baixar")}
              label={
                running
                  ? t("Medindo a velocidade da internet")
                  : speed
                    ? t("{n} Mbps para baixar", { n: formatMbps(speed.downloadMbps) })
                    : t("Velocidade ainda não medida")
              }
            />
          </div>
          <div className="w-full min-w-0 flex-1 space-y-4">
            <div>
              <h2 className="text-2xl font-semibold tracking-tight text-balance @xl/main:text-3xl">
                {running
                  ? t("Medindo a sua internet…")
                  : offline
                    ? t("Este PC está sem internet")
                    : verdict
                      ? verdict.title
                      : t("Qual é a velocidade da sua internet?")}
              </h2>
              <p className="mt-1.5 text-base text-muted-foreground" aria-live="polite">
                {running
                  ? t("Leva alguns segundos. Baixa e envia cerca de 33 MB.")
                  : offline
                    ? t("Veja abaixo o que tentar.")
                    : speed
                      ? t("{up} Mbps para enviar · resposta em {ms} ms · medida {when}", {
                          up: formatMbps(speed.uploadMbps),
                          ms: speed.latencyMs,
                          when: formatAge(shown?.at ?? Date.now()),
                        })
                      : t("Faça um teste para saber para que ela serve. Usa cerca de 33 MB.")}
              </p>
            </div>
            {last && !last.ok && !running && (
              <p className="text-sm text-destructive">{last.reason}</p>
            )}
            {!running && !offline && (
              <Button type="button" size="lg" onClick={() => void run()}>
                {speed ? <RefreshCw /> : <GaugeIcon />}
                {speed ? t("Testar de novo") : t("Iniciar teste")}
              </Button>
            )}
          </div>
        </div>
      </Panel>

      {speed && !running && !offline && (
        <ul
          aria-label={t("Para que a sua internet serve")}
          className="grid gap-4 @xl/main:grid-cols-2 @4xl/main:grid-cols-4"
        >
          {internetFit(speed).map((fit) => {
            const Icon = FIT_ICON[fit.id];
            const { icon: Mark, text, word } = LEVEL[fit.level];
            return (
              <li key={fit.id}>
                <Panel padding="sm" className="h-full gap-3">
                  <div className="flex items-start justify-between gap-2">
                    <Icon aria-hidden className={cn("size-6", FIT_COLOR[fit.id])} />
                    <span className={cn("flex items-center gap-1.5 text-sm font-medium", text)}>
                      <Mark aria-hidden className="size-4.5" /> {word()}
                    </span>
                  </div>
                  <div>
                    <p className="font-semibold">{fit.title}</p>
                    <p className="mt-0.5 text-sm text-muted-foreground">{fit.detail}</p>
                  </div>
                </Panel>
              </li>
            );
          })}
        </ul>
      )}

      <Panel>
        <div className="flex flex-wrap items-center gap-3">
          {loading ? (
            <div role="status" className="flex items-center gap-3">
              <span className="sr-only">{t("Lendo a conexão…")}</span>
              <Skeleton aria-hidden className="size-10 rounded-xl" />
              <Skeleton aria-hidden className="h-4 w-48 rounded-full" />
            </div>
          ) : (
            <>
              <IconChip icon={ConnIcon} tone={offline ? "danger" : "primary"} />
              <div className={cn("min-w-0", reveal && "animate-content-in")}>
                <h2 className="text-lg font-semibold tracking-tight">
                  {offline || !adapter
                    ? t("Sem conexão")
                    : adapter.kind === "wifi"
                      ? t("Conectado por Wi-Fi{v}", { v: adapter.ssid ? `: ${adapter.ssid}` : "" })
                      : t("Conectado por cabo")}
                </h2>
                <p className="text-sm text-muted-foreground">
                  {adapter?.kind === "wifi" && adapter.connected
                    ? t("Paredes e distância do roteador diminuem a velocidade.")
                    : adapter?.connected
                      ? t("O jeito mais estável de usar a internet.")
                      : t("Confira o cabo, o Wi-Fi e o roteador.")}
                </p>
              </div>
            </>
          )}
        </div>
        <div className="grid gap-4 @xl/main:grid-cols-2">
          <TrafficCard
            label={t("Baixando agora")}
            icon={ArrowDown}
            total={net?.totalReceived ?? null}
            rate={net?.downBps ?? null}
            values={down}
            peak={peak}
            tone="text-data-1"
            loading={loading}
            reveal={reveal}
          />
          <TrafficCard
            label={t("Enviando agora")}
            icon={ArrowUp}
            total={net?.totalSent ?? null}
            rate={net?.upBps ?? null}
            values={up}
            peak={peak}
            tone="text-data-2"
            loading={loading}
            reveal={reveal}
          />
        </div>
        {adapter && (
          <details className="text-sm text-muted-foreground">
            <summary className="w-fit cursor-pointer select-none hover:text-foreground">
              {t("Detalhes técnicos")}
            </summary>
            <p className="mt-2">
              {[
                adapter.name,
                adapter.ip && `IP ${adapter.ip}`,
                adapter.linkSpeed && t("link de {linkSpeed}", { linkSpeed: adapter.linkSpeed }),
                adapter.description,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <p className="mt-1">{t("O teste de velocidade usa um servidor da Cloudflare.")}</p>
          </details>
        )}
      </Panel>

      {history.length > 1 && (
        <Panel>
          <div>
            <h2 className="text-lg font-semibold tracking-tight">{t("Seus últimos testes")}</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {t("Velocidade para baixar, em Mbps.")}
            </p>
          </div>
          <ul
            className="flex h-36 items-end gap-2"
            aria-label={t("Velocidade de download dos últimos testes")}
          >
            {history.map((entry) => (
              <li key={entry.at} className="flex min-w-0 flex-1 flex-col items-center gap-1">
                <span aria-hidden className="text-xs font-medium tabular-nums">
                  {Math.round(entry.downloadMbps)}
                </span>
                <span
                  className="w-full max-w-14 rounded-t-md bg-data-5"
                  style={{ height: `${Math.max(6, (entry.downloadMbps / maxTest) * 96)}px` }}
                  aria-hidden
                />
                <span className="sr-only">
                  {t("{downloadMbps} Mbps de download, {uploadMbps} de upload, {at}", {
                    downloadMbps: Math.round(entry.downloadMbps),
                    uploadMbps: Math.round(entry.uploadMbps),
                    at: formatAge(entry.at),
                  })}
                </span>
                <span
                  aria-hidden
                  className="w-full truncate text-center text-[11px] text-muted-foreground"
                >
                  {new Date(entry.at).toLocaleDateString(intlLocale(), {
                    day: "2-digit",
                    month: "2-digit",
                  })}
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}

function TrafficCard({
  label,
  icon: Icon,
  total,
  rate,
  values,
  peak,
  tone,
  loading,
  reveal,
}: {
  label: string;
  icon: typeof ArrowDown;
  total: number | null;
  rate: number | null;
  values: number[];
  peak: number;
  tone: string;
  loading?: boolean;
  /** Entra suave (chegou depois do esqueleto). */
  reveal?: boolean;
}) {
  return (
    <div className="rounded-2xl border border-border/60 bg-card/60 p-4">
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Icon aria-hidden className={cn("size-4.5", tone)} /> {label}
      </p>
      {loading ? (
        <>
          <div aria-hidden className="mt-0.5 flex h-4 items-center justify-between">
            <Skeleton className="h-2.5 w-14 rounded-full" />
            <Skeleton className="h-2.5 w-12 rounded-full" />
          </div>
          <ChartSkeleton height={80} className="mt-3 px-0 pb-0" />
        </>
      ) : (
        <div className={cn(reveal && "animate-content-in")}>
          <p className="mt-1 flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="text-2xl font-semibold tracking-tight tabular-nums">
              {formatRate(rate)}
            </span>
            {total !== null && (
              <span className="text-xs text-muted-foreground tabular-nums">
                {t("{size} desde que o PC ligou", { size: formatBytes(total) })}
              </span>
            )}
          </p>
          <AreaChart
            series={[{ values, className: tone }]}
            max={peak}
            grid={false}
            className="mt-3 h-20"
          />
        </div>
      )}
    </div>
  );
}
