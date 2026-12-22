import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  AppWindow,
  Bluetooth,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cpu,
  Gauge,
  HardDrive,
  Loader2,
  Maximize2,
  MemoryStick,
  Minimize2,
  Network,
  PlugZap,
  Power,
  Settings,
  ShieldCheck,
  ShieldAlert,
  Sparkles,
  Thermometer,
  Wifi,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { getBackgroundState, onBackgroundChanged } from "@/lib/wincare/bridge";
import { formatDecimal, formatRate } from "@/lib/wincare/format";
import { formatBytes } from "@/lib/wincare/report";
import {
  bluetoothState,
  canQuitApp,
  canResizePanel,
  cpuBreakdown,
  networkStatus,
  onPanelVisibility,
  PANEL_COMPACT,
  PANEL_DEFAULT,
  PANEL_MIN,
  panelExpand,
  panelOpenApp,
  panelResize,
  quitApp,
  speedTest,
  type PanelSize,
  type BluetoothState,
  type CpuBreakdown,
  type NetworkStatus,
  type SpeedTestResult,
} from "@/lib/wincare/systemTools";
import type { BackgroundState } from "@/lib/wincare/types";
import { useHistory, usePolling } from "@/lib/wincare/useLive";
import { useDiskList, useSystemInfo } from "@/lib/wincare/useSystem";
import { useHealth } from "@/lib/wincare/health";
import { HealthPublisher } from "./HealthCollector";
import { uptimeText } from "@/lib/wincare/systemText";
import { AreaChart } from "./AreaChart";
import { ConfirmModal } from "./ConfirmModal";
import { ProcessList } from "./ProcessList";

import { t, tn } from "@/lib/i18n";
type Detail = "cpu" | "network" | "disk" | "memory" | "bluetooth" | "monitor" | null;

/* ------------------------------ Dados ao vivo ------------------------------ */

interface BatteryInfo {
  level: number;
  charging: boolean;
}

/** Bateria pelo próprio Chromium (sem processo externo); desktop = sem bateria. */
function useBattery() {
  const [battery, setBattery] = useState<BatteryInfo | null>(null);
  useEffect(() => {
    const nav = navigator as Navigator & {
      getBattery?: () => Promise<{
        level: number;
        charging: boolean;
        chargingTime: number;
        dischargingTime: number;
        addEventListener: (t: string, h: () => void) => void;
        removeEventListener: (t: string, h: () => void) => void;
      }>;
    };
    if (!nav.getBattery) return;
    let cleanup = () => undefined as void;
    void nav.getBattery().then((b) => {
      const update = () => {
        // Desktop sem bateria: Chromium informa 100% carregando e tempo infinito.
        const desktop =
          b.charging && b.level === 1 && b.chargingTime === 0 && b.dischargingTime === Infinity;
        setBattery(desktop ? null : { level: b.level, charging: b.charging });
      };
      update();
      b.addEventListener("levelchange", update);
      b.addEventListener("chargingchange", update);
      cleanup = () => {
        b.removeEventListener("levelchange", update);
        b.removeEventListener("chargingchange", update);
      };
    });
    return () => cleanup();
  }, []);
  return battery;
}

/* ------------------------------ Peças visuais ------------------------------ */

function Tile({
  icon: Icon,
  label,
  title,
  subtitle,
  active,
  onOpen,
  children,
  className,
}: {
  icon: ComponentType<{ className?: string }>;
  /** Nome para o leitor de tela (o título pode ter ícones). */
  label: string;
  title: ReactNode;
  subtitle?: ReactNode;
  active?: boolean;
  onOpen?: () => void;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "relative flex min-h-[7.5rem] flex-col rounded-2xl border bg-card/80 p-3.5 shadow-sm transition-colors group-data-[narrow]/panel:p-2.5 group-data-[short]/panel:min-h-0",
        active ? "border-primary/70 ring-2 ring-primary/25" : "border-border/60",
        className,
      )}
    >
      <button
        type="button"
        onClick={onOpen}
        className="absolute inset-0 rounded-2xl focus-visible:outline-2 focus-visible:outline-ring"
        aria-label={t("Detalhes: {label}", { label })}
      />
      <div className="pointer-events-none flex items-start gap-2.5 group-data-[narrow]/panel:gap-1.5">
        <Icon className="mt-0.5 size-4.5 shrink-0 text-muted-foreground group-data-[narrow]/panel:size-4" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{title}</p>
          {subtitle && <p className="truncate text-xs text-muted-foreground">{subtitle}</p>}
        </div>
        {/* Estreito: a seta sai (o cartão inteiro já abre o detalhe) e sobra espaço para o texto. */}
        <ChevronRight className="size-4 shrink-0 text-muted-foreground/70 group-data-[narrow]/panel:hidden" />
      </div>
      <div className="relative mt-auto pt-2">{children}</div>
    </div>
  );
}

function Bar({ value, tone = "bg-primary" }: { value: number; tone?: string }) {
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
      <div
        className={cn("h-full rounded-full", tone)}
        style={{ width: `${Math.min(100, Math.max(2, value))}%` }}
      />
    </div>
  );
}

/** Anel compacto da saúde (o HealthRing grande não cabe no cabeçalho do painel). */
function MiniRing({ value }: { value: number | null }) {
  const r = 20;
  const c = 2 * Math.PI * r;
  const v = Math.min(100, Math.max(0, value ?? 0));
  const tone = v >= 80 ? "var(--success)" : v >= 55 ? "var(--warning)" : "var(--destructive)";
  return (
    <div
      className="relative size-14 shrink-0"
      role="img"
      aria-label={
        value === null ? t("Saúde geral: carregando") : t("Saúde geral: {v}%", { v: Math.round(v) })
      }
    >
      <svg viewBox="0 0 48 48" className="size-14 -rotate-90" aria-hidden>
        <circle cx="24" cy="24" r={r} fill="none" stroke="var(--muted)" strokeWidth="5" />
        <circle
          cx="24"
          cy="24"
          r={r}
          fill="none"
          stroke={tone}
          strokeWidth="5"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c - (v / 100) * c}
          className="transition-[stroke-dashoffset] duration-700"
        />
      </svg>
      <span className="absolute inset-0 flex items-center justify-center text-sm font-semibold tabular-nums">
        {value === null ? "—" : Math.round(v)}
      </span>
    </div>
  );
}

const healthLabel = (h: number | null) =>
  h === null ? "…" : h >= 80 ? t("Boa") : h >= 55 ? t("Regular") : t("Precisa de atenção");

/* ------------------------------ Tamanho ------------------------------ */

const GAP = 14;
/** Abaixo disto o painel esconde os gráficos e a recomendação (cabe mais coisa). */
const SHORT_HEIGHT = 560;
/** Abaixo disto os cartões ficam mais enxutos. */
const NARROW_WIDTH = 350;

/** Tamanho da janela do painel (muda quando o usuário arrasta a borda). */
function useWindowSize(): PanelSize {
  const read = () =>
    typeof window === "undefined"
      ? PANEL_DEFAULT
      : { width: window.innerWidth, height: window.innerHeight };
  const [size, setSize] = useState<PanelSize>(read);
  useEffect(() => {
    const onResize = () => setSize(read());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return size;
}

const clampSize = ({ width, height }: PanelSize): PanelSize => ({
  width: Math.round(Math.min(PANEL_DEFAULT.width, Math.max(PANEL_MIN.width, width))),
  height: Math.round(Math.min(PANEL_DEFAULT.height, Math.max(PANEL_MIN.height, height))),
});

/** Um pedido por quadro: arrastar manda dezenas de movimentos por segundo. */
function useResizeRequest() {
  const pending = useRef<PanelSize | null>(null);
  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  return (size: PanelSize) => {
    pending.current = clampSize(size);
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      if (pending.current) void panelResize(pending.current);
      pending.current = null;
    });
  };
}

/**
 * Alças para diminuir (ou voltar a aumentar) o painel: borda de cima (altura),
 * borda da esquerda (largura) e o canto (as duas). O painel fica preso ao canto
 * inferior direito, então arrastar para baixo ou para a direita diminui. O canto
 * também responde às setas do teclado; duplo clique volta ao tamanho padrão.
 */
function ResizeHandles({ size }: { size: PanelSize }) {
  const request = useResizeRequest();
  // Teclas seguidas (segurar a seta) contam a partir do último pedido, não do
  // tamanho que a janela ainda não teve tempo de aplicar.
  const target = useRef(size);
  const start = (mode: "x" | "y" | "xy") => (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const origin = { x: event.screenX, y: event.screenY, ...size };
    const move = (e: PointerEvent) =>
      request({
        width: mode === "y" ? origin.width : origin.width + origin.x - e.screenX,
        height: mode === "x" ? origin.height : origin.height + origin.y - e.screenY,
      });
    const end = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", end);
      target.removeEventListener("pointercancel", end);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", end);
    target.addEventListener("pointercancel", end);
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const step = event.shiftKey ? 64 : 24;
    const change: Record<string, [number, number]> = {
      ArrowUp: [0, step],
      ArrowDown: [0, -step],
      ArrowLeft: [step, 0],
      ArrowRight: [-step, 0],
    };
    if (event.key === "Home") {
      event.preventDefault();
      target.current = PANEL_DEFAULT;
      void panelResize(null);
      return;
    }
    const delta = change[event.key];
    if (!delta) return;
    event.preventDefault();
    target.current = clampSize({
      width: target.current.width + delta[0],
      height: target.current.height + delta[1],
    });
    request(target.current);
  };
  const hint = t(
    "Arraste para mudar o tamanho do painel. Setas do teclado também mudam; duplo clique ou Home volta ao padrão.",
  );
  return (
    <>
      <div
        aria-hidden
        title={hint}
        onPointerDown={start("y")}
        onDoubleClick={() => void panelResize(null)}
        className="group/top absolute inset-x-8 top-0 z-20 flex h-3 cursor-ns-resize justify-center pt-1"
      >
        <span className="h-1 w-10 rounded-full bg-muted-foreground/40 transition-colors group-hover/top:bg-muted-foreground/70" />
      </div>
      <div
        aria-hidden
        title={hint}
        onPointerDown={start("x")}
        onDoubleClick={() => void panelResize(null)}
        className="absolute inset-y-8 left-0 z-20 w-2 cursor-ew-resize"
      />
      <button
        type="button"
        aria-label={t("Mudar o tamanho do painel")}
        title={hint}
        onPointerDown={start("xy")}
        onDoubleClick={() => void panelResize(null)}
        onFocus={() => (target.current = size)}
        onKeyDown={onKeyDown}
        className="absolute top-0 left-0 z-30 size-5 cursor-nwse-resize rounded-tl-3xl focus-visible:outline-2 focus-visible:outline-ring"
      />
    </>
  );
}

/* ------------------------------ Painel ------------------------------ */

/**
 * Painel da bandeja: resumo ao vivo à direita e o detalhe do item escolhido
 * num segundo cartão à esquerda (a janela cresce para o lado).
 */
export function TrayPanel() {
  const [visible, setVisible] = useState(true);
  const [detail, setDetail] = useState<Detail>(null);
  const info = useSystemInfo(visible ? 2000 : 60_000);
  const health = useHealth()?.score ?? info.health;
  const { disks } = useDiskList();
  const battery = useBattery();
  const net = usePolling<NetworkStatus>(networkStatus, 2000, visible);
  const bt = usePolling<BluetoothState>(bluetoothState, 30_000, visible);
  const cpu = usePolling<CpuBreakdown>(cpuBreakdown, 2000, visible && detail === "cpu");
  const [bg, setBg] = useState<BackgroundState | null>(null);

  const windowSize = useWindowSize();
  // Com o detalhe aberto a janela tem os dois cartões lado a lado.
  const size = {
    width: detail ? Math.round((windowSize.width - GAP) / 2) : windowSize.width,
    height: windowSize.height,
  };
  const short = size.height < SHORT_HEIGHT;
  const narrow = size.width < NARROW_WIDTH;
  const resizable = canResizePanel();
  const canQuit = canQuitApp();
  const [confirmQuit, setConfirmQuit] = useState(false);
  // O tamanho padrão pode ser menor numa tela baixa.
  const fullHeight =
    typeof window === "undefined"
      ? PANEL_DEFAULT.height
      : Math.min(PANEL_DEFAULT.height, window.screen.availHeight - 24);
  const isSmaller = size.width < PANEL_DEFAULT.width - 4 || size.height < fullHeight - 8;

  const cpuHistory = useHistory(info.cpuUsage);
  const downHistory = useHistory(net?.downBps ?? null);
  const upHistory = useHistory(net?.upBps ?? null);
  const userHistory = useHistory(cpu?.userPct);
  const sysHistory = useHistory(cpu?.systemPct);

  useEffect(() => onPanelVisibility(setVisible), []);
  useEffect(() => {
    void getBackgroundState().then(setBg);
    return onBackgroundChanged(setBg);
  }, []);

  // Fundo transparente: só os cartões aparecem sobre a área de trabalho.
  useEffect(() => {
    const root = document.documentElement;
    const prev = [root.style.background, document.body.style.background];
    root.style.background = "transparent";
    document.body.style.background = "transparent";
    return () => {
      root.style.background = prev[0];
      document.body.style.background = prev[1];
    };
  }, []);

  useEffect(() => {
    void panelExpand(detail !== null);
  }, [detail]);
  useEffect(() => {
    if (!visible) setDetail(null);
  }, [visible]);

  const toggle = (d: Exclude<Detail, null>) => setDetail((cur) => (cur === d ? null : d));
  const systemDisk = disks.find((d) => d.letter.startsWith("C")) ?? disks[0];
  const diskUsed = systemDisk
    ? ((systemDisk.totalGb - systemDisk.freeGb) / Math.max(1, systemDisk.totalGb)) * 100
    : 0;
  const alerts = bg?.monitor.active ?? [];
  const connected = bt?.devices.filter((d) => d.connected) ?? [];

  return (
    <div
      data-short={short || undefined}
      data-narrow={narrow || undefined}
      className="group/panel flex h-svh w-full items-stretch justify-end gap-3.5 p-0 text-foreground select-none"
    >
      <HealthPublisher info={info} paused={!visible} />
      {detail && (
        <section
          aria-label={t("Detalhes")}
          className="animate-fade-in flex min-w-0 flex-1 basis-0 flex-col overflow-hidden rounded-3xl border border-border/70 bg-background/95 shadow-2xl backdrop-blur-xl"
        >
          <div className="flex items-center gap-2 bg-gradient-to-b from-primary/15 to-transparent px-5 pt-5 pb-3">
            <button
              type="button"
              aria-label={t("Fechar detalhes")}
              onClick={() => setDetail(null)}
              className="rounded-full p-1 text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
            >
              <ChevronLeft className="size-4" />
            </button>
            <h2 className="text-lg font-semibold tracking-tight">
              {
                {
                  cpu: t("Processador"),
                  network: t("Rede"),
                  disk: t("Armazenamento"),
                  memory: t("Memória"),
                  bluetooth: t("Dispositivos conectados"),
                  monitor: t("Monitoramento"),
                }[detail]
              }
            </h2>
          </div>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 pb-5">
            {detail === "cpu" && (
              <CpuDetail
                cpu={cpu}
                userHistory={userHistory}
                sysHistory={sysHistory}
                uptime={uptimeText(info)}
                temperature={info.cpuTemperature ?? null}
              />
            )}
            {detail === "network" && (
              <NetworkDetail net={net} downHistory={downHistory} upHistory={upHistory} />
            )}
            {detail === "disk" && (
              <div className="space-y-2.5">
                {disks.map((d) => {
                  const used = ((d.totalGb - d.freeGb) / Math.max(1, d.totalGb)) * 100;
                  return (
                    <div
                      key={d.letter}
                      className="rounded-2xl border border-border/60 bg-card/80 p-3.5"
                    >
                      <div className="flex justify-between text-sm">
                        <span className="font-semibold">{d.letter}</span>
                        <span className="text-muted-foreground">
                          {[d.type, d.smart ? `SMART ${d.smart}` : null]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      </div>
                      <p className="mb-2 text-xs text-muted-foreground">
                        {t("{freeGb} GB livres de {totalGb} GB", {
                          freeGb: d.freeGb,
                          totalGb: d.totalGb,
                        })}
                      </p>
                      <Bar
                        value={used}
                        tone={
                          used >= 90 ? "bg-destructive" : used >= 75 ? "bg-warning" : "bg-primary"
                        }
                      />
                    </div>
                  );
                })}
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    className="flex-1"
                    onClick={() => void panelOpenApp("/limpeza")}
                  >
                    {t("Liberar espaço")}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="flex-1"
                    onClick={() => void panelOpenApp("/disco")}
                  >
                    {t("Mapa do disco")}
                  </Button>
                </div>
              </div>
            )}
            {detail === "memory" && (
              <>
                <div className="rounded-2xl border border-border/60 bg-card/80 p-3.5">
                  <p className="text-3xl font-semibold tabular-nums">
                    {Math.round(info.memoryUsage)}%
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {info.memoryUsedGb
                      ? t("{memoryUsedGb} GB de ", {
                          memoryUsedGb: formatDecimal(info.memoryUsedGb, 1),
                        })
                      : ""}
                    {t("{memoryTotalGb} GB em uso", {
                      memoryTotalGb: formatDecimal(info.memoryTotalGb, 0),
                    })}
                  </p>
                </div>
                <h3 className="text-sm font-semibold">{t("Maiores consumidores")}</h3>
                <ProcessList compact limit={8} refreshMs={4000} />
              </>
            )}
            {detail === "bluetooth" && (
              <ul className="space-y-2">
                {!bt?.available && (
                  <p className="text-sm text-muted-foreground">
                    {t("Este PC não tem Bluetooth ligado.")}
                  </p>
                )}
                {bt?.devices.map((d) => (
                  <li
                    key={d.name}
                    className="flex items-center justify-between rounded-xl border border-border/60 bg-card/80 px-3 py-2.5 text-sm"
                  >
                    <span className="truncate">{d.name}</span>
                    <span
                      className={cn(
                        "text-xs",
                        d.connected ? "text-success" : "text-muted-foreground",
                      )}
                    >
                      {d.connected ? t("Conectado") : t("Pareado")}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {detail === "monitor" && (
              <div className="space-y-2.5">
                {alerts.length === 0 ? (
                  <p className="rounded-2xl border border-success/30 bg-success/10 px-3 py-2.5 text-sm text-success">
                    {t("Nenhum problema agora.")}
                  </p>
                ) : (
                  alerts.map((a) => (
                    <button
                      key={a.type}
                      type="button"
                      onClick={() => void panelOpenApp(a.route)}
                      className="block w-full rounded-2xl border border-warning/40 bg-warning/10 px-3 py-2.5 text-left"
                    >
                      <p className="text-sm font-semibold">{a.title}</p>
                      <p className="text-xs text-muted-foreground">{a.body}</p>
                    </button>
                  ))
                )}
                {bg &&
                  Object.entries(bg.monitor.checks).map(([type, check]) =>
                    check ? (
                      <p key={type} className="text-xs text-muted-foreground">
                        • {check.summary}
                      </p>
                    ) : null,
                  )}
                <Button
                  size="sm"
                  variant="outline"
                  className="w-full"
                  onClick={() => void panelOpenApp("/configuracoes")}
                >
                  {t("Configurar alertas")}
                </Button>
              </div>
            )}
          </div>
        </section>
      )}

      <section
        aria-label={t("Resumo do PC")}
        className="relative flex min-w-0 flex-1 basis-0 flex-col overflow-hidden rounded-3xl border border-border/70 bg-background/95 shadow-2xl backdrop-blur-xl"
      >
        {resizable && !detail && <ResizeHandles size={size} />}
        <header className="flex items-start justify-between gap-3 bg-gradient-to-b from-primary/20 via-primary/5 to-transparent px-5 pt-5 pb-3 group-data-[narrow]/panel:px-4 group-data-[short]/panel:pt-4 group-data-[short]/panel:pb-2">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold tracking-tight group-data-[narrow]/panel:text-lg">
              {t("Saúde do PC:")} <span className="text-primary">{healthLabel(health)}</span>
            </h1>
            <p className="truncate text-sm text-muted-foreground">{info.hostname}</p>
          </div>
          <MiniRing value={health} />
        </header>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 pb-3">
          <button
            type="button"
            onClick={() => toggle("monitor")}
            className={cn(
              "flex w-full items-center gap-3 rounded-2xl border bg-card/80 px-3.5 py-3 text-left shadow-sm focus-visible:outline-2 focus-visible:outline-ring",
              detail === "monitor" ? "border-primary/70" : "border-border/60",
            )}
          >
            {alerts.length ? (
              <ShieldAlert className="size-5 shrink-0 text-warning" />
            ) : (
              <ShieldCheck className="size-5 shrink-0 text-primary" />
            )}
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold">
                {bg?.monitor.enabled === false
                  ? t("Monitoramento desligado")
                  : alerts.length
                    ? tn(alerts.length, "{n} alerta ativo", "{n} alertas ativos")
                    : t("Monitoramento ativo")}
              </span>
              <span className="block truncate text-xs text-muted-foreground">
                {alerts[0]?.short ??
                  t("Avisa quando um disco crescer mais de 1 GB ou um programa novo for instalado")}
              </span>
            </span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground/70" />
          </button>

          <div className="grid grid-cols-2 gap-3">
            <Tile
              icon={HardDrive}
              label={t("Disco")}
              title={systemDisk ? `${systemDisk.letter.replace(/:?$/, ":")}\\` : t("Disco")}
              subtitle={
                systemDisk ? t("Livres: {freeGb} GB", { freeGb: systemDisk.freeGb }) : t("Lendo…")
              }
              active={detail === "disk"}
              onOpen={() => toggle("disk")}
            >
              <Bar
                value={diskUsed}
                tone={
                  diskUsed >= 90 ? "bg-destructive" : diskUsed >= 75 ? "bg-warning" : "bg-primary"
                }
              />
              <div className="mt-2 flex justify-end">
                <button
                  type="button"
                  className="relative z-10 text-xs font-semibold text-primary hover:underline"
                  onClick={() => void panelOpenApp("/limpeza")}
                >
                  {t("Liberar")}
                </button>
              </div>
            </Tile>
            <Tile
              icon={MemoryStick}
              label={t("Memória")}
              title={t("Memória")}
              subtitle={t("Pressão: {memoryUsage}%", { memoryUsage: Math.round(info.memoryUsage) })}
              active={detail === "memory"}
              onOpen={() => toggle("memory")}
            >
              <Bar
                value={info.memoryUsage}
                tone={info.memoryUsage >= 90 ? "bg-destructive" : "bg-chart-3"}
              />
              <p className="mt-2 text-right text-xs text-muted-foreground">
                {info.memoryUsedGb
                  ? t("{used} de {total} GB", {
                      used: formatDecimal(info.memoryUsedGb, 1),
                      total: formatDecimal(info.memoryTotalGb, 0),
                    })
                  : `${formatDecimal(info.memoryTotalGb, 0)} GB`}
              </p>
            </Tile>
            <Tile
              icon={PlugZap}
              label={t("Energia")}
              title={t("Energia")}
              subtitle={
                battery
                  ? `${Math.round(battery.level * 100)}% · ${battery.charging ? "carregando" : t("na bateria")}`
                  : t("Na tomada")
              }
              onOpen={() => void panelOpenApp("/sistema")}
            >
              {battery && (
                <Bar
                  value={battery.level * 100}
                  tone={battery.level < 0.2 ? "bg-destructive" : "bg-success"}
                />
              )}
            </Tile>
            <Tile
              icon={Cpu}
              label={t("Processador")}
              title={
                <span className="flex items-center justify-between gap-1">
                  CPU
                  {typeof info.cpuTemperature === "number" && (
                    <span className="flex items-center text-xs font-semibold text-primary">
                      <Thermometer className="size-3" />
                      {t("{cpuTemperature}°C", { cpuTemperature: Math.round(info.cpuTemperature) })}
                    </span>
                  )}
                </span>
              }
              subtitle={t("Carga: {cpuUsage}%", { cpuUsage: Math.round(info.cpuUsage) })}
              active={detail === "cpu"}
              onOpen={() => toggle("cpu")}
            >
              <AreaChart
                series={[{ values: cpuHistory, className: "text-primary" }]}
                className="h-9 group-data-[short]/panel:hidden"
              />
            </Tile>
            <Tile
              icon={net?.adapter.kind === "wifi" ? Wifi : Network}
              label={t("Rede")}
              title={t("Rede")}
              subtitle={net?.adapter.kind === "wifi" ? (net.adapter.ssid ?? t("Wi-Fi")) : t("Cabo")}
              active={detail === "network"}
              onOpen={() => toggle("network")}
            >
              <p className="text-xs tabular-nums">
                <span className="text-success">↓ {formatRate(net?.downBps)}</span>
                <span className="ml-2 text-primary">↑ {formatRate(net?.upBps)}</span>
              </p>
              <AreaChart
                series={[
                  { values: downHistory, className: "text-success" },
                  { values: upHistory, className: "text-primary" },
                ]}
                max={1}
                className="mt-1 h-8 group-data-[short]/panel:hidden"
              />
            </Tile>
            <Tile
              icon={Bluetooth}
              label={t("Dispositivos Bluetooth")}
              title={t("Dispositivos")}
              subtitle={
                !bt
                  ? t("Lendo…")
                  : connected.length
                    ? tn(connected.length, "{n} conectado", "{n} conectados")
                    : t("Nenhum dispositivo Bluetooth")
              }
              active={detail === "bluetooth"}
              onOpen={() => toggle("bluetooth")}
            >
              {connected.length > 0 && (
                <p className="truncate text-xs text-muted-foreground">
                  {connected.map((d) => d.name).join(", ")}
                </p>
              )}
            </Tile>
          </div>

          <div className="group-data-[short]/panel:hidden">
            <Recommendation diskUsed={diskUsed} memory={info.memoryUsage} alerts={alerts.length} />
          </div>
        </div>

        <footer className="flex items-center justify-between gap-2 border-t border-border/60 px-4 py-3">
          <Button
            size="icon"
            variant="ghost"
            className="rounded-xl"
            aria-label={t("Monitoramento")}
            title={t("Monitoramento")}
            onClick={() => void panelOpenApp("/monitoramento")}
          >
            <Gauge />
          </Button>
          <Button
            variant="ghost"
            className="min-w-0 flex-1 rounded-xl font-semibold"
            onClick={() => void panelOpenApp("/")}
          >
            <AppWindow /> <span className="truncate">{t("Abrir WinCare")}</span>
          </Button>
          {resizable && (
            <Button
              size="icon"
              variant="ghost"
              className="rounded-xl"
              aria-label={isSmaller ? t("Tamanho padrão") : t("Painel compacto")}
              title={isSmaller ? t("Tamanho padrão") : t("Painel compacto")}
              onClick={() => void panelResize(isSmaller ? null : PANEL_COMPACT)}
            >
              {isSmaller ? <Maximize2 /> : <Minimize2 />}
            </Button>
          )}
          <Button
            size="icon"
            variant="ghost"
            className="rounded-xl"
            aria-label={t("Configurações")}
            title={t("Configurações")}
            onClick={() => void panelOpenApp("/configuracoes")}
          >
            <Settings />
          </Button>
          {canQuit && (
            <Button
              size="icon"
              variant="ghost"
              className="rounded-xl text-muted-foreground hover:text-destructive"
              aria-label={t("Fechar o WinCare")}
              title={t("Fechar o WinCare")}
              onClick={() => setConfirmQuit(true)}
            >
              <Power />
            </Button>
          )}
        </footer>
        <ConfirmModal
          open={confirmQuit}
          title={t("Fechar o WinCare?")}
          confirmLabel={t("Fechar")}
          onConfirm={() => {
            setConfirmQuit(false);
            void quitApp();
          }}
          onCancel={() => setConfirmQuit(false)}
        >
          <p className="text-sm text-muted-foreground">
            {t(
              "O WinCare sai da bandeja: o monitoramento e os alertas param até você abrir o app de novo.",
            )}
          </p>
        </ConfirmModal>
      </section>
    </div>
  );
}

/* ------------------------------ Detalhes ------------------------------ */

function CpuDetail({
  cpu,
  userHistory,
  sysHistory,
  uptime,
  temperature,
}: {
  cpu: CpuBreakdown | null;
  userHistory: number[];
  sysHistory: number[];
  uptime: string;
  temperature: number | null;
}) {
  return (
    <>
      <div className="grid grid-cols-[1fr_auto] gap-4">
        <AreaChart
          series={[
            { values: userHistory, className: "text-success" },
            { values: sysHistory, className: "text-primary" },
          ]}
          max={40}
          className="h-36 rounded-xl border border-border/60 bg-card/60"
        />
        <dl className="space-y-2 text-sm">
          <div className="border-l-2 border-muted-foreground/40 pl-2">
            <dt className="text-xs text-muted-foreground">{t("Livre")}</dt>
            <dd className="text-lg font-semibold tabular-nums">{cpu?.idlePct ?? "—"}%</dd>
          </div>
          <div className="border-l-2 border-success pl-2">
            <dt className="text-xs text-muted-foreground">{t("Usuário")}</dt>
            <dd className="text-lg font-semibold tabular-nums">{cpu?.userPct ?? "—"}%</dd>
          </div>
          <div className="border-l-2 border-primary pl-2">
            <dt className="text-xs text-muted-foreground">{t("Sistema")}</dt>
            <dd className="text-lg font-semibold tabular-nums">{cpu?.systemPct ?? "—"}%</dd>
          </div>
        </dl>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-2xl border border-border/60 bg-card/80 p-3">
          <p className="flex items-center gap-1.5 text-sm font-semibold">
            <Clock className="size-4 text-muted-foreground" /> {t("Ligado há")}
          </p>
          <p className="mt-1 text-sm">{uptime || "—"}</p>
        </div>
        <div className="rounded-2xl border border-border/60 bg-card/80 p-3">
          <p className="flex items-center gap-1.5 text-sm font-semibold">
            <Thermometer className="size-4 text-muted-foreground" /> {t("Temperatura")}
          </p>
          <p className="mt-1 text-sm">
            {temperature === null
              ? t("Sem sensor")
              : t("{temperature} °C · {v}", {
                  temperature: Math.round(temperature),
                  v: temperature >= 85 ? t("alta") : t("normal"),
                })}
          </p>
        </div>
      </div>
      <h3 className="text-sm font-semibold">{t("Maiores consumidores")}</h3>
      <ProcessList compact limit={6} refreshMs={3000} />
    </>
  );
}

function NetworkDetail({
  net,
  downHistory,
  upHistory,
}: {
  net: NetworkStatus | null;
  downHistory: number[];
  upHistory: number[];
}) {
  const [test, setTest] = useState<SpeedTestResult | null>(null);
  const [running, setRunning] = useState(false);
  const run = async () => {
    setRunning(true);
    try {
      setTest(await speedTest());
    } finally {
      setRunning(false);
    }
  };
  const adapter = net?.adapter;
  const max = useMemo(() => Math.max(1, ...downHistory, ...upHistory), [downHistory, upHistory]);
  return (
    <>
      <div className="rounded-2xl border border-border/60 bg-card/80 p-3.5">
        <p className="flex items-center gap-2 text-sm font-semibold">
          {adapter?.kind === "wifi" ? <Wifi className="size-4" /> : <Network className="size-4" />}
          {adapter?.kind === "wifi"
            ? t("Wi-Fi{v}", { v: adapter.ssid ? ` · ${adapter.ssid}` : "" })
            : adapter?.connected
              ? t("Conexão cabeada")
              : t("Sem conexão")}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          {adapter?.kind === "ethernet"
            ? t("Conectado por cabo: o tráfego até o roteador não passa pelo ar.")
            : adapter?.kind === "wifi"
              ? t("Conectado sem fio. Paredes e distância do roteador afetam a velocidade.")
              : t("Nenhum adaptador de rede ativo.")}
        </p>
        {adapter?.ip && (
          <p className="mt-2 text-xs text-muted-foreground">
            IP {adapter.ip}
            {adapter.linkSpeed ? t(" · link {linkSpeed}", { linkSpeed: adapter.linkSpeed }) : ""}
          </p>
        )}
      </div>
      <div className="grid grid-cols-2 gap-3">
        {[
          {
            label: t("Download"),
            total: net?.totalReceived,
            rate: net?.downBps,
            values: downHistory,
            cls: "text-success",
          },
          {
            label: t("Upload"),
            total: net?.totalSent,
            rate: net?.upBps,
            values: upHistory,
            cls: "text-primary",
          },
        ].map((s) => (
          <div key={s.label} className="rounded-2xl border border-border/60 bg-card/80 p-3">
            <p className="text-sm font-semibold">{s.label}</p>
            <p className="flex justify-between text-xs text-muted-foreground">
              <span>{s.total ? formatBytes(s.total) : "—"}</span>
              <span>{formatRate(s.rate)}</span>
            </p>
            <AreaChart
              series={[{ values: s.values, className: s.cls }]}
              max={max}
              className="mt-2 h-12"
            />
          </div>
        ))}
      </div>
      <h3 className="text-sm font-semibold">{t("Teste a sua conexão")}</h3>
      <div className="flex items-center gap-5">
        <button
          type="button"
          onClick={() => void run()}
          disabled={running}
          className="relative flex size-32 shrink-0 flex-col items-center justify-center rounded-full border-[10px] border-primary/20 bg-card text-center focus-visible:outline-2 focus-visible:outline-ring"
        >
          {running ? (
            <Loader2 className="size-7 animate-spin text-primary" />
          ) : test?.ok ? (
            <>
              <span className="text-3xl font-semibold tabular-nums">
                {Math.round(test.downloadMbps ?? 0)}
              </span>
              <span className="text-[11px] text-muted-foreground">
                {t("Mbps · testar de novo")}
              </span>
            </>
          ) : (
            <span className="text-sm font-semibold text-primary">{t("Iniciar teste")}</span>
          )}
        </button>
        <dl className="space-y-2 text-sm">
          <div>
            <dt className="text-xs text-muted-foreground">{t("Latência")}</dt>
            <dd className="font-semibold">{test?.ok ? `${test.latencyMs} ms` : "—"}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{t("Download")}</dt>
            <dd className="font-semibold">
              {test?.ok ? t("{downloadMbps} Mbps", { downloadMbps: test.downloadMbps }) : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{t("Upload")}</dt>
            <dd className="font-semibold">
              {test?.ok ? t("{uploadMbps} Mbps", { uploadMbps: test.uploadMbps }) : "—"}
            </dd>
          </div>
        </dl>
      </div>
      {test && !test.ok && <p className="text-xs text-destructive">{test.reason}</p>}
      <p className="text-[11px] text-muted-foreground">
        {t("Servidor Cloudflare. Usa cerca de 33 MB de dados.")}
      </p>
    </>
  );
}

/** Uma sugestão por vez, escolhida pelo que está acontecendo agora. */
function Recommendation({
  diskUsed,
  memory,
  alerts,
}: {
  diskUsed: number;
  memory: number;
  alerts: number;
}) {
  const rec =
    alerts > 0
      ? {
          title: t("Há alertas ativos"),
          text: t("Veja o que precisa de atenção agora."),
          action: t("Ver alertas"),
          to: "/",
        }
      : diskUsed >= 80
        ? {
            title: t("Disco ficando cheio"),
            text: t("Veja no mapa do disco o que mais ocupa espaço."),
            action: t("Abrir mapa"),
            to: "/disco",
          }
        : memory >= 85
          ? {
              title: t("Memória no limite"),
              text: t("Feche ou encerre apps que estão pesando."),
              action: t("Ver processos"),
              to: "/monitoramento",
            }
          : {
              title: t("Apps esquecidos"),
              text: t("Descubra programas que você não abre há meses e quanto espaço liberam."),
              action: t("Ver apps"),
              to: "/programas",
            };
  return (
    <div className="space-y-2">
      <h2 className="px-1 text-sm font-semibold text-muted-foreground">
        {t("Recomendação de agora")}
      </h2>
      <div className="flex items-start gap-3 rounded-2xl border border-border/60 bg-card/80 p-3.5 shadow-sm">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary-solid text-primary-foreground">
          <Sparkles className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">{rec.title}</p>
          <p className="text-xs text-muted-foreground">{rec.text}</p>
          <div className="mt-2 flex justify-end">
            <Button size="sm" variant="secondary" onClick={() => void panelOpenApp(rec.to)}>
              {rec.action}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
