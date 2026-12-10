/**
 * Ponte de processos, proteção, extensões de navegador, rede, Bluetooth e
 * painel da bandeja. No navegador (demonstração) devolve dados simulados.
 */
import { getNative } from "./bridge";

import { t } from "@/lib/i18n";
export interface ProcessInfo {
  name: string;
  pid: number;
  /** Segundos de CPU acumulados desde que o processo abriu. */
  cpu: number;
  /** % do processador agora (null na primeira leitura). */
  cpuPct: number | null;
  memMb: number;
  hasWindow: boolean;
  canEnd: boolean;
}

export interface SecurityStatus {
  ok: boolean;
  reason?: string;
  at?: number;
  defender: {
    realtime: boolean;
    antivirus: boolean;
    tamper: boolean;
    signatureAgeDays: number;
    quickScanAgeDays: number | null;
  } | null;
  firewall: { id: string; name: string; enabled: boolean }[];
  otherAntivirus: { name: string; enabled: boolean }[];
  uacEnabled: boolean | null;
  smartScreen: string | null;
}

/** Dispositivo com erro no Gerenciador de Dispositivos (src-tauri/src/system.rs). */
export interface ProblemDevice {
  id: string;
  name: string;
  /** Categoria em português ("Placa de vídeo", "Bluetooth"…). */
  category: string;
  manufacturer: string | null;
  /** Código do Windows (ConfigManagerErrorCode): o mesmo do Gerenciador de Dispositivos. */
  code: number;
  /** error: não funciona · warning: resolve reiniciando · info: desativado por escolha. */
  level: "error" | "warning" | "info";
  reason: string;
  fix: "driver" | "reinstall" | "restart" | "reconnect" | "firmware" | "resources" | "enable";
  advice: string;
}

export interface ProblemDevicesResult {
  ok: boolean;
  reason?: string;
  at?: number;
  items: ProblemDevice[];
}

export interface BrowserExtension {
  id: string;
  browser: string;
  profile: string;
  name: string;
  version: string;
  enabled: boolean | null;
  level: "high" | "medium" | "low";
  allSites: boolean;
  reasons: string[];
}

export interface NetworkStatus {
  ok: boolean;
  at: number;
  adapter: {
    connected: boolean;
    kind: "wifi" | "ethernet" | "none";
    name: string | null;
    description: string;
    ssid: string | null;
    ip: string | null;
    linkSpeed: string | null;
  };
  downBps: number | null;
  upBps: number | null;
  totalReceived: number | null;
  totalSent: number | null;
}

export interface SpeedTestResult {
  ok: boolean;
  reason?: string;
  at?: number;
  latencyMs?: number;
  downloadMbps?: number;
  uploadMbps?: number;
  server?: string;
}

export interface BluetoothState {
  ok: boolean;
  available: boolean;
  devices: { name: string; connected: boolean }[];
}

export interface CpuBreakdown {
  ok: boolean;
  userPct?: number;
  systemPct?: number;
  idlePct?: number;
  /** Nome do processador ("13th Gen Intel(R) Core(TM) i7-13700K"). */
  model?: string;
  cores?: number;
  uptimeSeconds?: number;
}

interface SystemToolsBridge {
  processes?: () => Promise<{ ok: boolean; items: ProcessInfo[] }>;
  endProcess?: (pid: number) => Promise<{ ok: boolean; reason?: string; name?: string }>;
  securityStatus?: () => Promise<SecurityStatus>;
  problemDevices?: () => Promise<ProblemDevicesResult>;
  browserExtensions?: () => Promise<{ ok: boolean; items: BrowserExtension[] }>;
  networkStatus?: () => Promise<NetworkStatus>;
  speedTest?: () => Promise<SpeedTestResult>;
  bluetooth?: () => Promise<BluetoothState>;
  cpuBreakdown?: () => Promise<CpuBreakdown>;
  panelExpand?: (expanded: boolean) => Promise<{ ok: boolean }>;
  panelClose?: () => Promise<{ ok: boolean }>;
  panelResize?: (size: PanelSize | null) => Promise<{ ok: boolean } & PanelSize>;
  panelOpenApp?: (to?: string) => Promise<{ ok: boolean }>;
  /** Fecha o WinCare de vez (sai da bandeja). Só no app Tauri. */
  quitApp?: () => Promise<void>;
  onPanelVisibility?: (handler: (visible: boolean) => void) => () => void;
}

const native = () => getNative() as (ReturnType<typeof getNative> & SystemToolsBridge) | null;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const jitter = (base: number, spread: number) =>
  Math.max(0, Math.round((base + (Math.random() - 0.5) * spread) * 10) / 10);

/* ------------------------------ Processos ------------------------------ */

let demoProcesses: ProcessInfo[] = [
  { name: "chrome", pid: 1204, cpu: 812, cpuPct: 6.2, memMb: 1890, hasWindow: true, canEnd: true },
  { name: "Code", pid: 3301, cpu: 402, cpuPct: 3.1, memMb: 1120, hasWindow: true, canEnd: true },
  { name: "Discord", pid: 5520, cpu: 120, cpuPct: 1.4, memMb: 640, hasWindow: true, canEnd: true },
  { name: "Spotify", pid: 6120, cpu: 88, cpuPct: 0.9, memMb: 410, hasWindow: true, canEnd: true },
  { name: "explorer", pid: 980, cpu: 64, cpuPct: 0.6, memMb: 210, hasWindow: true, canEnd: false },
  {
    name: "MsMpEng",
    pid: 2820,
    cpu: 340,
    cpuPct: 0.5,
    memMb: 280,
    hasWindow: false,
    canEnd: false,
  },
  { name: "WinCare", pid: 4412, cpu: 22, cpuPct: 0.4, memMb: 168, hasWindow: true, canEnd: false },
  { name: "OneDrive", pid: 7004, cpu: 30, cpuPct: 0.2, memMb: 150, hasWindow: false, canEnd: true },
  {
    name: "TiWorker",
    pid: 8120,
    cpu: 640,
    cpuPct: 17.5,
    memMb: 310,
    hasWindow: false,
    canEnd: false,
  },
];

export async function listProcesses(): Promise<ProcessInfo[]> {
  const bridge = native();
  if (bridge?.processes) return (await bridge.processes()).items ?? [];
  await wait(150);
  return demoProcesses.map((p) => ({
    ...p,
    cpuPct: jitter(p.cpuPct ?? 0, 1.2),
    memMb: Math.round(p.memMb * (0.97 + Math.random() * 0.06)),
  }));
}

export async function endProcess(pid: number) {
  const bridge = native();
  if (bridge?.endProcess) return bridge.endProcess(pid);
  const target = demoProcesses.find((p) => p.pid === pid);
  demoProcesses = demoProcesses.filter((p) => p.pid !== pid);
  return { ok: true, name: target?.name };
}

/* ------------------------------ Proteção ------------------------------ */

/* ------------------------------ Dispositivos ------------------------------ */

/** Demonstração: textos iguais aos de src-tauri/src/system.rs para os mesmos códigos. */
const DEMO_DEVICES: ProblemDevice[] = [
  {
    id: "USB\\VID_0BDA&PID_8771\\00E04C239987",
    name: "Realtek Bluetooth Adapter",
    category: "Bluetooth",
    manufacturer: "Realtek",
    code: 43,
    level: "error",
    get reason() {
      return t("O Windows parou o dispositivo porque ele informou problemas.");
    },
    fix: "reconnect",
    get advice() {
      return t(
        "Se for um aparelho externo (USB, Bluetooth), desconecte e conecte de novo. Se continuar, atualize o driver.",
      );
    },
  },
  {
    id: "PCI\\VEN_10EC&DEV_5229",
    get name() {
      return t("Dispositivo desconhecido");
    },
    get category() {
      return t("Sem categoria");
    },
    manufacturer: null,
    code: 28,
    level: "error",
    get reason() {
      return t("Os drivers do dispositivo não estão instalados.");
    },
    fix: "driver",
    get advice() {
      return t(
        "Procure um driver novo em Windows Update → Opções avançadas → Atualizações opcionais ou no site do fabricante.",
      );
    },
  },
  {
    id: "USB\\VID_046D&PID_0825\\A1B2C3",
    name: "Logitech HD Webcam C270",
    get category() {
      return t("Câmera");
    },
    manufacturer: "Logitech",
    code: 22,
    level: "info",
    get reason() {
      return t("O dispositivo está desativado.");
    },
    fix: "enable",
    get advice() {
      return t(
        "Se quiser usar, clique com o botão direito no Gerenciador de Dispositivos → Habilitar dispositivo.",
      );
    },
  },
];

export async function problemDevices(): Promise<ProblemDevicesResult> {
  const bridge = native();
  if (bridge?.problemDevices) return bridge.problemDevices();
  if (bridge) return { ok: false, reason: "unsupported", items: [] };
  await wait(400);
  return { ok: true, at: Date.now(), items: DEMO_DEVICES };
}

export async function securityStatus(): Promise<SecurityStatus> {
  const bridge = native();
  if (bridge?.securityStatus) return bridge.securityStatus();
  await wait(500);
  return {
    ok: true,
    at: Date.now(),
    defender: {
      realtime: true,
      antivirus: true,
      tamper: true,
      signatureAgeDays: 0,
      quickScanAgeDays: 2,
    },
    firewall: [
      { id: "domain", name: t("Rede de domínio"), enabled: true },
      { id: "private", name: t("Rede privada"), enabled: true },
      { id: "public", name: t("Rede pública"), enabled: true },
    ],
    otherAntivirus: [],
    uacEnabled: true,
    smartScreen: "Warn",
  };
}

export async function browserExtensions(): Promise<BrowserExtension[]> {
  const bridge = native();
  if (bridge?.browserExtensions) return (await bridge.browserExtensions()).items ?? [];
  await wait(300);
  return [
    {
      id: "chrome:Default:a",
      browser: "Google Chrome",
      profile: t("Padrão"),
      name: t("Cupom Fácil — descontos automáticos"),
      version: "4.2.1",
      enabled: true,
      level: "high",
      allSites: true,
      reasons: [
        t("ler e alterar dados em todos os sites"),
        t("ler e alterar cookies (sessões logadas)"),
        t("ver as abas e endereços abertos"),
      ],
    },
    {
      id: "edge:Default:b",
      browser: "Microsoft Edge",
      profile: t("Padrão"),
      name: t("Tradutor de páginas"),
      version: "2.0.3",
      enabled: true,
      level: "medium",
      allSites: true,
      reasons: [t("ler e alterar dados em todos os sites")],
    },
    {
      id: "chrome:Default:c",
      browser: "Google Chrome",
      profile: t("Padrão"),
      name: "uBlock Origin",
      version: "1.58.0",
      enabled: true,
      level: "medium",
      allSites: true,
      reasons: [t("ler e alterar dados em todos os sites")],
    },
    {
      id: "chrome:Default:d",
      browser: "Google Chrome",
      profile: t("Padrão"),
      name: "Google Docs Offline",
      version: "1.79.1",
      enabled: true,
      level: "low",
      allSites: false,
      reasons: [],
    },
  ];
}

/* ------------------------------ Rede ------------------------------ */

let demoTotals = { received: 3.8 * 1024 ** 3, sent: 2.7 * 1024 ** 3 };

export async function networkStatus(): Promise<NetworkStatus> {
  const bridge = native();
  if (bridge?.networkStatus) return bridge.networkStatus();
  const down = jitter(1.8e6, 2.4e6);
  const up = jitter(0.25e6, 0.3e6);
  demoTotals = { received: demoTotals.received + down * 2, sent: demoTotals.sent + up * 2 };
  return {
    ok: true,
    at: Date.now(),
    adapter: {
      connected: true,
      kind: "ethernet",
      name: "Ethernet",
      description: t("Realtek PCIe 2.5GbE Family Controller"),
      ssid: null,
      ip: "192.168.0.130",
      linkSpeed: "1 Gbps",
    },
    downBps: down,
    upBps: up,
    totalReceived: demoTotals.received,
    totalSent: demoTotals.sent,
  };
}

export async function speedTest(): Promise<SpeedTestResult> {
  const bridge = native();
  if (bridge?.speedTest) return bridge.speedTest();
  await wait(2500);
  return {
    ok: true,
    at: Date.now(),
    latencyMs: 18,
    downloadMbps: 411,
    uploadMbps: 49,
    server: "Cloudflare",
  };
}

export async function bluetoothState(): Promise<BluetoothState> {
  const bridge = native();
  if (bridge?.bluetooth) return bridge.bluetooth();
  await wait(200);
  return {
    ok: true,
    available: true,
    devices: [
      { name: "Fone WH-1000XM4", connected: true },
      { name: "Mouse MX Master 3", connected: true },
      { name: "Caixa JBL Flip 5", connected: false },
    ],
  };
}

export async function cpuBreakdown(): Promise<CpuBreakdown> {
  const bridge = native();
  if (bridge?.cpuBreakdown) return bridge.cpuBreakdown();
  const user = Math.round(jitter(9, 8));
  const system = Math.round(jitter(5, 4));
  return {
    ok: true,
    userPct: user,
    systemPct: system,
    idlePct: Math.max(0, 100 - user - system),
    model: "13th Gen Intel(R) Core(TM) i7-13700K",
    cores: 24,
    uptimeSeconds: 2 * 86_400 + 6 * 3600 + 14 * 60,
  };
}

/** "13th Gen Intel(R) Core(TM) i7-13700K" → "13th Gen Intel Core i7-13700K". */
export function cleanCpuName(model?: string) {
  return (model || t("Processador"))
    .replace(/\((R|TM|C)\)/gi, "")
    .replace(/\s+CPU\b/i, "")
    .replace(/\s+@.*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/* ------------------------------ Painel da bandeja ------------------------------ */

export const panelExpand = (expanded: boolean) => native()?.panelExpand?.(expanded);

/** Largura do cartão e altura do painel, em px. */
export type PanelSize = { width: number; height: number };

/** Tamanho padrão e mínimo (o processo principal também limita). */
export const PANEL_DEFAULT: PanelSize = { width: 392, height: 720 };
export const PANEL_MIN: PanelSize = { width: 300, height: 320 };
/** Tamanho do botão "compacto". */
export const PANEL_COMPACT: PanelSize = { width: 320, height: 460 };

/** Só no app desktop o painel muda de tamanho (no navegador não há janela própria). */
export const canResizePanel = () => typeof native()?.panelResize === "function";

/** Muda o tamanho do painel; null volta ao padrão. */
export const panelResize = (size: PanelSize | null) => native()?.panelResize?.(size);

/** Abre a janela principal na página pedida (no navegador, só navega). */
export function panelOpenApp(to?: string) {
  const bridge = native();
  if (bridge?.panelOpenApp) return bridge.panelOpenApp(to);
  window.location.hash = to || "/";
  return Promise.resolve({ ok: true });
}

/** O app desktop sabe fechar a si mesmo (no navegador não há o que fechar). */
export const canQuitApp = () => typeof native()?.quitApp === "function";

/** Fecha o WinCare inteiro: janela, painel, bandeja e monitoramento. */
export const quitApp = () => native()?.quitApp?.();

export const onPanelVisibility = (handler: (visible: boolean) => void) =>
  native()?.onPanelVisibility?.(handler) ?? (() => undefined);
