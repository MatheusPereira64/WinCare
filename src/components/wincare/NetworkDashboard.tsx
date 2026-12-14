import { useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Cable,
  Gauge,
  Loader2,
  Network,
  RefreshCw,
  Wifi,
  WifiOff,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useRevealOnArrival } from "@/lib/wincare/useRevealOnArrival";
import { formatAge, formatDecimal, formatRate } from "@/lib/wincare/format";
import { formatBytes } from "@/lib/wincare/report";
import {
  networkStatus,
  speedTest,
  type NetworkStatus,
  type SpeedTestResult,
} from "@/lib/wincare/systemTools";
import { useHistory, usePollingStatus } from "@/lib/wincare/useLive";
import { AreaChart } from "./AreaChart";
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

/** Anel do velocímetro: escala logarítmica (10 Mbps a 1 Gbps ocupam o anel todo). */
const ringFraction = (mbps: number) =>
  Math.max(0.02, Math.min(1, Math.log10(Math.max(1, mbps)) / 3));

/**
 * Rede em dashboard: tipo de conexão, tráfego ao vivo (download e upload com
 * total desde que o PC ligou) e teste de velocidade com comparativo dos
 * últimos testes.
 */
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
  const ConnIcon = !adapter?.connected ? WifiOff : adapter.kind === "wifi" ? Wifi : Cable;
  const peak = useMemo(() => Math.max(64 * 1024, ...down, ...up), [down, up]);
  const maxTest = Math.max(1, ...history.map((t) => t.downloadMbps));

  return (
    <Panel variant="hero" padding="lg" className="gap-5">
      <div className="flex items-center gap-3">
        <Network aria-hidden className="size-6 text-primary" />
        <h2 className="text-xl font-semibold tracking-tight">{t("Rede")}</h2>
      </div>

      <div className="grid gap-5 @5xl/main:grid-cols-2">
        <div className="space-y-4">
          {loading ? (
            <div
              role="status"
              aria-live="polite"
              className="overflow-hidden rounded-2xl border border-border/60 bg-card/70 shadow-sm"
            >
              <span className="sr-only">{t("Lendo a conexão…")}</span>
              <div
                aria-hidden
                className="flex items-center gap-3 border-b border-border/50 px-4 py-3"
              >
                <Skeleton className="size-6 shrink-0 rounded-md" />
                <div className="flex-1 space-y-1.5">
                  <Skeleton className="h-3.5 w-32 rounded-full" />
                  <Skeleton delay={90} className="h-2.5 w-24 rounded-full" />
                </div>
              </div>
              <div aria-hidden className="space-y-2.5 px-4 py-3">
                <Skeleton delay={180} className="h-3 w-11/12 rounded-full" />
                <Skeleton delay={270} className="h-2.5 w-3/5 rounded-full" />
              </div>
            </div>
          ) : (
            <div
              className={cn(
                "overflow-hidden rounded-2xl border border-border/60 bg-card/70 shadow-sm",
                reveal && "animate-content-in",
              )}
            >
              <div className="flex items-center gap-3 border-b border-border/50 px-4 py-3">
                <ConnIcon aria-hidden className="size-6 shrink-0 text-muted-foreground" />
                <div className="min-w-0">
                  <p className="text-sm font-semibold">{adapter?.name || t("Rede")}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {!adapter
                      ? t("Lendo a conexão…")
                      : !adapter.connected
                        ? t("Sem conexão")
                        : adapter.kind === "wifi"
                          ? t("Wi-Fi{v}", { v: adapter.ssid ? ` · ${adapter.ssid}` : "" })
                          : t("Conexão cabeada")}
                  </p>
                </div>
              </div>
              <div className="space-y-2 px-4 py-3 text-sm text-muted-foreground">
                <p>
                  {adapter?.kind === "ethernet"
                    ? t("Conectado por cabo: o tráfego até o roteador não passa pelo ar.")
                    : adapter?.kind === "wifi"
                      ? t("Conectado sem fio: paredes e distância do roteador afetam a velocidade.")
                      : t("Nenhum adaptador de rede ativo.")}
                </p>
                <p className="text-xs">
                  {[
                    adapter?.ip && `IP ${adapter.ip}`,
                    adapter?.linkSpeed &&
                      t("link de {linkSpeed}", { linkSpeed: adapter.linkSpeed }),
                    adapter?.description,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
            </div>
          )}

          <div className="grid gap-3 @md/main:grid-cols-2">
            <TrafficCard
              label={t("Download")}
              icon={ArrowDown}
              total={net?.totalReceived ?? null}
              rate={net?.downBps ?? null}
              values={down}
              peak={peak}
              tone="text-success"
              loading={loading}
              reveal={reveal}
            />
            <TrafficCard
              label={t("Upload")}
              icon={ArrowUp}
              total={net?.totalSent ?? null}
              rate={net?.upBps ?? null}
              values={up}
              peak={peak}
              tone="text-chart-3"
              loading={loading}
              reveal={reveal}
            />
          </div>
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {running
              ? t(
                  "O teste de conexão está baixando e enviando dados agora: o pico no gráfico é esse tráfego.",
                )
              : t(
                  "Tráfego real das placas de rede, medido a cada 2 segundos (não é o resultado do teste). Totais desde que o PC ligou.",
                )}
          </p>
        </div>

        <div className="space-y-4">
          <h3 className="text-lg font-semibold tracking-tight">{t("Teste a sua conexão")}</h3>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-4">
            <SpeedRing mbps={shown?.downloadMbps ?? 0} running={running} hasResult={!!shown} />
            <div className="min-w-0 flex-1 basis-56 space-y-4">
              <dl className="grid grid-cols-3 gap-3 text-sm">
                <Metric label={t("Latência")} value={shown ? `${shown.latencyMs} ms` : "—"} />
                <Metric
                  label={t("Download")}
                  value={shown ? `${formatMbps(shown.downloadMbps)} Mbps` : "—"}
                />
                <Metric
                  label={t("Upload")}
                  value={shown ? `${formatMbps(shown.uploadMbps)} Mbps` : "—"}
                />
              </dl>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <Button
                  type="button"
                  size="lg"
                  className="rounded-full px-6 font-semibold shadow-md shadow-primary/25 transition-[transform,box-shadow] hover:-translate-y-px hover:shadow-lg hover:shadow-primary/30 active:translate-y-0 active:scale-[0.98] active:shadow-sm disabled:shadow-none"
                  disabled={running}
                  onClick={() => void run()}
                >
                  {running ? (
                    <Loader2 className="animate-spin" />
                  ) : shown ? (
                    <RefreshCw />
                  ) : (
                    <Gauge />
                  )}
                  {running ? t("Testando…") : shown ? t("Testar de novo") : t("Iniciar teste")}
                </Button>
                {shown && "at" in shown && shown.at && !running && (
                  <span className="text-xs text-muted-foreground">
                    {t("Último teste {when}", { when: formatAge(shown.at) })}
                  </span>
                )}
              </div>
            </div>
          </div>
          {last && !last.ok && <p className="text-sm text-destructive">{last.reason}</p>}

          <div className="rounded-2xl border border-border/60 bg-card/70 p-4 shadow-sm">
            <div className="mb-3 flex items-center justify-between gap-2">
              <p className="text-sm font-semibold">{t("Comparativo dos últimos testes")}</p>
              <span className="text-xs text-muted-foreground">{t("Download (Mbps)")}</span>
            </div>
            {history.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t("Faça um teste: os próximos aparecem aqui para comparar horários e dias.")}
              </p>
            ) : (
              <ul
                className="flex h-36 items-end gap-2"
                aria-label={t("Velocidade de download dos últimos testes")}
              >
                {history.map((entry) => (
                  <li key={entry.at} className="flex min-w-0 flex-1 flex-col items-center gap-1">
                    <span className="text-[11px] font-semibold tabular-nums">
                      {Math.round(entry.downloadMbps)}
                    </span>
                    <span
                      className="w-full max-w-10 rounded-t-md bg-gradient-to-t from-primary-solid to-primary-glow"
                      style={{ height: `${Math.max(6, (entry.downloadMbps / maxTest) * 88)}px` }}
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
                      className="w-full truncate text-center text-[10px] text-muted-foreground"
                    >
                      {new Date(entry.at).toLocaleDateString(intlLocale(), {
                        day: "2-digit",
                        month: "2-digit",
                      })}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {t("Servidor Cloudflare. Cada teste usa cerca de 33 MB de dados.")}
          </p>
        </div>
      </div>
    </Panel>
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
    <div className="rounded-2xl border border-border/60 bg-card/70 p-4 shadow-sm">
      <p className="flex items-center gap-1.5 text-sm font-semibold">
        <Icon aria-hidden className={cn("size-4", tone)} /> {label}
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
          <p className="mt-0.5 flex justify-between text-xs text-muted-foreground tabular-nums">
            <span>{total === null ? "—" : formatBytes(total)}</span>
            <span className="font-semibold text-foreground">{formatRate(rate)}</span>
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

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-lg font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

/** Anel do último resultado (o número fica ao lado, nas métricas). */
function SpeedRing({
  mbps,
  running,
  hasResult,
}: {
  mbps: number;
  running: boolean;
  hasResult: boolean;
}) {
  const r = 52;
  const c = 2 * Math.PI * r;
  const fraction = hasResult ? ringFraction(mbps) : 0;
  return (
    <div className="relative size-32 shrink-0" aria-hidden>
      <svg viewBox="0 0 120 120" className={cn("size-32 -rotate-90", running && "animate-pulse")}>
        <circle cx="60" cy="60" r={r} fill="none" stroke="var(--muted)" strokeWidth="10" />
        <circle
          cx="60"
          cy="60"
          r={r}
          fill="none"
          stroke="var(--primary)"
          strokeWidth="10"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c - fraction * c}
          className="transition-[stroke-dashoffset] duration-1000"
        />
      </svg>
      <span className="absolute inset-0 flex items-center justify-center">
        {running ? (
          <Loader2 className="size-8 animate-spin text-primary" />
        ) : (
          <Gauge className={cn("size-9", hasResult ? "text-primary" : "text-muted-foreground")} />
        )}
      </span>
    </div>
  );
}
