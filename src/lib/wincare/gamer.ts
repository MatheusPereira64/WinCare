/**
 * Aba Gamer: ponte com o monitor de jogos (src-tauri/src/gamer.rs).
 * No navegador (demonstração) simula um jogo aberto, sessões e a checagem.
 */
import { getNative } from "./bridge";
import type { ProcessInfo } from "./systemTools";

import { intlLocale, t } from "@/lib/i18n";

export type Bottleneck = "cap" | "gpu" | "cpu";
export type GamerPermission = "ok" | "denied" | "off" | "error";

export interface LiveGame {
  pid: number;
  name: string;
  store: string | null;
  exe: string;
  /** Ícone do exe (PNG data URL), quando o app desktop conseguiu ler. */
  icon?: string | null;
  startedAt: number;
  seconds: number;
  fps: number | null;
  avgMs: number | null;
  low1Fps: number | null;
  maxMs: number | null;
  sessionAvgFps: number | null;
  sessionLow1Fps: number | null;
  frameTimes: number[];
  fpsHistory: number[];
  stutters: number;
  bottleneck: Bottleneck | null;
  refreshHz: number | null;
  /** Sem quadros há alguns segundos (jogo minimizado ou no menu parado). */
  idle: boolean;
  cpuGame: number | null;
  ramGameMb: number | null;
}

export interface GamerSettings {
  autoSessions: boolean;
  overlay: boolean;
  alerts: boolean;
  autoGameMode: boolean;
  customGames: string[];
}

export interface GamerState {
  ok: boolean;
  reason?: string;
  permission: GamerPermission;
  measuring: boolean;
  game: LiveGame | null;
  /** App em primeiro plano desenhando, que não foi reconhecido como jogo. */
  focus: { pid: number; exe: string; name: string; fps: number | null; isGame: boolean } | null;
  gpu: {
    usage: number | null;
    temperature: number | null;
    memoryUsedMb: number | null;
    memoryTotalMb: number | null;
  };
  cpu: { usage: number | null; temperature: number | null };
  gameMode: { active: boolean; since: number; bySession: boolean };
  settings: GamerSettings;
}

export type SessionAlert = "gpu-hot" | "cpu-hot" | "stutters" | "vram-full";

export interface GameSession {
  id: string;
  gameId: string | null;
  name: string;
  store: string | null;
  exe: string;
  /** Ícone do exe (PNG data URL), quando o app desktop conseguiu ler. */
  icon?: string | null;
  startedAt: number;
  endedAt: number;
  minutes: number;
  avgFps: number;
  low1Fps: number;
  stutters: number;
  gpuTempMax: number | null;
  gpuUsageAvg: number | null;
  vramMaxPct: number | null;
  cpuTempMax: number | null;
  gameMode: boolean;
  bottleneck: Bottleneck | null;
  alerts: SessionAlert[];
}

export interface ReadinessItem {
  id: string;
  status: "ok" | "warn" | "info";
  title: string;
  detail: string;
  fix:
    | "refresh"
    | "game-mode"
    | "background-recording"
    | "power"
    | "open-graphics"
    | "open-cleanup"
    | "driver-update"
    | "driver-check"
    | null;
}

export interface LibraryGame {
  id: string;
  name: string;
  store: string;
  installDir: string;
  sizeBytes: number | null;
}

export interface PingResult {
  ok: boolean;
  at?: number;
  items: { id: string; region: string; ms: number | null }[];
}

interface GamerBridge {
  gamerState?: () => Promise<unknown>;
  gamerOverlayState?: () => Promise<unknown>;
  gamerSessions?: () => Promise<{ ok: boolean; items: GameSession[] }>;
  gamerClearSessions?: () => Promise<{ ok: boolean }>;
  gamerSetGameMode?: (
    enabled: boolean,
  ) => Promise<{ ok: boolean; reason?: string; power?: boolean; state?: unknown }>;
  gamerSetSettings?: (patch: Partial<GamerSettings>) => Promise<unknown>;
  gamerMarkGame?: (mark: boolean, exe?: string) => Promise<{ ok?: boolean; reason?: string }>;
  gamerLibrary?: () => Promise<{ ok: boolean; items: LibraryGame[] }>;
  gamerChecks?: (online?: boolean) => Promise<{ ok: boolean; items: ReadinessItem[] }>;
  gamerFix?: (
    id: string,
  ) => Promise<{ ok: boolean; reason?: string; undo?: boolean; message?: string }>;
  gamerPing?: () => Promise<PingResult>;
}

const native = () => getNative() as (ReturnType<typeof getNative> & GamerBridge) | null;

/**
 * Resposta com o estado completo. Enquanto o monitor abre, o app responde só
 * {ok:false, reason}: a tela fica com o estado anterior em vez de quebrar.
 */
export const asGamerState = (x: unknown): GamerState | null =>
  x && typeof x === "object" && "settings" in x && "gameMode" in x && "gpu" in x
    ? (x as GamerState)
    : null;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------ Demonstração ------------------------------ */

const demo = {
  settings: {
    autoSessions: true,
    overlay: false,
    alerts: true,
    autoGameMode: false,
    customGames: [] as string[],
  } as GamerSettings,
  gameMode: { active: false, since: 0, bySession: false },
  startedAt: Date.now() - 23 * 60_000,
  frameTimes: [] as number[],
  fpsHistory: [] as number[],
  stutters: 3,
  sessionsCleared: false,
  checks: null as ReadinessItem[] | null,
};

/** Tempo de quadro de um jogo a ~165 FPS com um engasgo de vez em quando. */
function demoFrame(i: number) {
  const base = 6.1 + Math.sin(i / 9) * 0.5 + (Math.random() - 0.5) * 0.8;
  return Math.round((i % 97 === 50 ? 31 : base) * 10) / 10;
}

function demoState(): GamerState {
  const n = demo.frameTimes.length;
  for (let i = 0; i < 40; i++) {
    demo.frameTimes.push(demoFrame(n + i));
    if (demo.frameTimes.length > 240) demo.frameTimes.shift();
  }
  const recent = demo.frameTimes.slice(-40);
  const avg = recent.reduce((a, b) => a + b, 0) / recent.length;
  const sorted = [...recent].sort((a, b) => a - b);
  const p99 = sorted[Math.ceil(sorted.length * 0.99) - 1];
  const fps = Math.round(1000 / avg);
  demo.fpsHistory.push(fps);
  if (demo.fpsHistory.length > 120) demo.fpsHistory.shift();
  return {
    ok: true,
    permission: "ok",
    measuring: true,
    game: {
      pid: 4120,
      name: "Counter-Strike 2",
      store: "steam",
      exe: "cs2.exe",
      startedAt: demo.startedAt,
      seconds: Math.round((Date.now() - demo.startedAt) / 1000),
      fps,
      avgMs: Math.round(avg * 10) / 10,
      low1Fps: Math.round(1000 / p99),
      maxMs: Math.max(...recent),
      sessionAvgFps: 162,
      sessionLow1Fps: 104,
      frameTimes: [...demo.frameTimes],
      fpsHistory: [...demo.fpsHistory],
      stutters: demo.stutters,
      bottleneck: "gpu",
      refreshHz: 165,
      idle: false,
      cpuGame: 21.4,
      ramGameMb: 3480,
    },
    focus: null,
    gpu: { usage: 98, temperature: 71, memoryUsedMb: 6900, memoryTotalMb: 8192 },
    cpu: { usage: 34, temperature: null },
    gameMode: { ...demo.gameMode },
    settings: { ...demo.settings, customGames: [...demo.settings.customGames] },
  };
}

const DAY = 86_400_000;

function demoSessions(): GameSession[] {
  if (demo.sessionsCleared) return [];
  const base = Date.now();
  const session = (
    i: number,
    name: string,
    store: string,
    avgFps: number,
    low1Fps: number,
    minutes: number,
    gameMode: boolean,
    extra: Partial<GameSession> = {},
  ): GameSession => ({
    id: `demo-${i}`,
    gameId: `${store}:${name}`,
    name,
    store,
    exe: `${name.toLowerCase().replace(/\W+/g, "")}.exe`,
    startedAt: base - i * DAY * 0.7 - minutes * 60_000,
    endedAt: base - i * DAY * 0.7,
    minutes,
    avgFps,
    low1Fps,
    stutters: Math.round(minutes / 8),
    gpuTempMax: 72,
    gpuUsageAvg: 93,
    vramMaxPct: 81,
    cpuTempMax: null,
    gameMode,
    bottleneck: "gpu",
    alerts: [],
    ...extra,
  });
  return [
    session(1, "Counter-Strike 2", "steam", 171, 112, 48, true),
    session(2, "Cyberpunk 2077", "gog", 64, 41, 95, false, {
      gpuTempMax: 86,
      vramMaxPct: 97,
      stutters: 41,
      alerts: ["gpu-hot", "stutters", "vram-full"],
    }),
    session(3, "Counter-Strike 2", "steam", 152, 96, 37, false),
    session(4, "Fortnite", "epic", 118, 74, 62, false, { bottleneck: "cpu" }),
    session(5, "Counter-Strike 2", "steam", 149, 93, 55, false),
    session(6, "Cyberpunk 2077", "gog", 71, 49, 80, true),
  ];
}

function demoChecks(): ReadinessItem[] {
  demo.checks ??= [
    {
      id: "refresh:\\\\.\\DISPLAY1",
      status: "warn",
      title: t("{monitor} em {hz} Hz, mas aceita {max} Hz", {
        monitor: t("Monitor"),
        hz: 60,
        max: 165,
      }),
      detail: t(
        "Com a taxa máxima, os jogos podem mostrar mais quadros por segundo e a imagem fica mais fluida.",
      ),
      fix: "refresh",
    },
    {
      id: "game-mode",
      status: "ok",
      title: t("Modo de Jogo do Windows ligado"),
      detail: t("O Windows dá prioridade ao jogo aberto e segura atualizações durante a partida."),
      fix: null,
    },
    {
      id: "background-recording",
      status: "warn",
      title: t("Gravação em segundo plano ligada"),
      detail: t(
        "A Xbox Game Bar grava os últimos minutos o tempo todo, o que gasta GPU e disco. Gravar quando você quiser continua funcionando.",
      ),
      fix: "background-recording",
    },
    {
      id: "hags",
      status: "ok",
      title: t("Agendamento de GPU acelerado por hardware ligado"),
      detail: t("A placa de vídeo organiza o próprio trabalho, com um pouco menos de atraso."),
      fix: null,
    },
    {
      id: "power",
      status: "ok",
      title: t("Plano de energia: {name}", { name: t("Equilibrado") }),
      detail: t("O plano não está segurando o desempenho."),
      fix: null,
    },
    {
      id: "driver",
      status: "ok",
      title: t("Driver de vídeo atualizado"),
      detail: t("{name}: driver do último ano.", { name: "NVIDIA GeForce RTX 3060 Ti" }),
      fix: "driver-check",
    },
    {
      id: "disk",
      status: "ok",
      title: t("Espaço livre nos discos dos jogos"),
      detail: t("Há espaço para atualizações e para o Windows trabalhar."),
      fix: null,
    },
  ];
  return demo.checks;
}

/** O que a consulta à NVIDIA devolve na demonstração. */
function demoDriverFound(): ReadinessItem {
  return {
    id: "driver",
    status: "warn",
    title: t("Driver novo da {maker}: {version}", { maker: "NVIDIA", version: "621.47" }),
    detail: t(
      "{name}: você está com o {installed}; a {maker} lançou um mais novo em {date}. Drivers novos trazem correções e mais FPS.",
      {
        name: "NVIDIA GeForce RTX 3060 Ti",
        installed: "591.74",
        maker: "NVIDIA",
        date: new Date(2026, 11, 1).toLocaleDateString(intlLocale()),
      },
    ),
    fix: "driver-update",
  };
}

/* ------------------------------ Chamadas ------------------------------ */

/**
 * No navegador (sem app) a aba mostra a demonstração. Num app sem o monitor de
 * jogos (a versão Electron antiga) a aba avisa, em vez de mostrar o jogo simulado.
 */
export const gamerSupported = () => {
  const bridge = native();
  return !bridge || typeof bridge.gamerState === "function";
};

export async function gamerState(): Promise<GamerState | null> {
  const bridge = native();
  if (bridge?.gamerState) return asGamerState(await bridge.gamerState());
  await wait(120);
  return demoState();
}

export async function gamerOverlayState(): Promise<GamerState | null> {
  const bridge = native();
  if (bridge?.gamerOverlayState) return asGamerState(await bridge.gamerOverlayState());
  return demoState();
}

export async function gamerSessions(): Promise<GameSession[]> {
  const bridge = native();
  if (bridge?.gamerSessions) return (await bridge.gamerSessions()).items ?? [];
  await wait(250);
  return demoSessions();
}

export async function clearGamerSessions() {
  const bridge = native();
  if (bridge?.gamerClearSessions) return bridge.gamerClearSessions();
  demo.sessionsCleared = true;
  return { ok: true };
}

export async function setGameMode(
  enabled: boolean,
): Promise<{ ok: boolean; reason?: string; power?: boolean; state: GamerState | null }> {
  const bridge = native();
  if (bridge?.gamerSetGameMode) {
    const out = await bridge.gamerSetGameMode(enabled);
    return { ...out, state: asGamerState(out.state) };
  }
  await wait(600);
  demo.gameMode = { active: enabled, since: enabled ? Date.now() : 0, bySession: false };
  return { ok: true, power: true, state: demoState() };
}

export async function setGamerSettings(patch: Partial<GamerSettings>) {
  const bridge = native();
  if (bridge?.gamerSetSettings) return asGamerState(await bridge.gamerSetSettings(patch));
  for (const key of ["autoSessions", "overlay", "alerts", "autoGameMode"] as const) {
    if (typeof patch[key] === "boolean") demo.settings[key] = patch[key];
  }
  return demoState();
}

/** Marca o último app em foco como jogo, ou tira um exe da lista. */
export async function markGame(
  mark: boolean,
  exe?: string,
): Promise<{ state: GamerState | null; reason?: string }> {
  const bridge = native();
  if (bridge?.gamerMarkGame) {
    const out = await bridge.gamerMarkGame(mark, exe);
    return { state: asGamerState(out), reason: out.ok === false ? out.reason : undefined };
  }
  if (!mark && exe) demo.settings.customGames = demo.settings.customGames.filter((g) => g !== exe);
  return { state: demoState() };
}

export async function gamerLibrary(): Promise<LibraryGame[]> {
  const bridge = native();
  if (bridge?.gamerLibrary) return (await bridge.gamerLibrary()).items ?? [];
  await wait(300);
  return [
    {
      id: "steam:730",
      name: "Counter-Strike 2",
      store: "steam",
      installDir: "D:\\SteamLibrary\\steamapps\\common\\Counter-Strike Global Offensive",
      sizeBytes: 34_000_000_000,
    },
    {
      id: "gog:1423049311",
      name: "Cyberpunk 2077",
      store: "gog",
      installDir: "D:\\GOG Games\\Cyberpunk 2077",
      sizeBytes: null,
    },
    {
      id: "epic:Fortnite",
      name: "Fortnite",
      store: "epic",
      installDir: "C:\\Program Files\\Epic Games\\Fortnite",
      sizeBytes: 31_000_000_000,
    },
    {
      id: "xbox:forza horizon 5",
      name: "Forza Horizon 5",
      store: "xbox",
      installDir: "C:\\XboxGames\\Forza Horizon 5",
      sizeBytes: null,
    },
    {
      id: "riot:valorant",
      name: "VALORANT",
      store: "riot",
      installDir: "C:\\Riot Games\\VALORANT",
      sizeBytes: null,
    },
  ];
}

/**
 * `online`: perguntar à AMD/NVIDIA pelo driver mais novo. Só quando a pessoa
 * clica em "Procurar driver novo"; abrir a tela não acessa a internet.
 */
export async function gamerChecks(online = false): Promise<ReadinessItem[]> {
  const bridge = native();
  if (bridge?.gamerChecks) return (await bridge.gamerChecks(online)).items ?? [];
  await wait(online ? 900 : 400);
  const checks = demoChecks();
  const driver = checks.findIndex((c) => c.id === "driver" && c.fix === "driver-check");
  if (online && driver >= 0) checks[driver] = demoDriverFound();
  return checks.map((i) => ({ ...i }));
}

export async function gamerFix(id: string) {
  const bridge = native();
  if (bridge?.gamerFix) return bridge.gamerFix(id);
  await wait(500);
  const checks = demoChecks();
  const refresh = id === "refresh" || id.startsWith("refresh:");
  const target = refresh
    ? checks.find((c) => c.fix === "refresh" && (id === "refresh" || c.id === id))
    : checks.find((c) => c.id === id);
  if (target) {
    target.status = "ok";
    target.fix = null;
    if (refresh) {
      target.title = t("{monitor} na taxa máxima ({hz} Hz)", { monitor: t("Monitor"), hz: 165 });
      target.detail = t("A tela já mostra o máximo de quadros que consegue.");
      return { ok: true, undo: true, message: t("Monitor em {hz} Hz.", { hz: 165 }) };
    }
  }
  return { ok: true };
}

export async function gamerPing(): Promise<PingResult> {
  const bridge = native();
  if (bridge?.gamerPing) return bridge.gamerPing();
  await wait(900);
  const ms = {
    "sa-east-1": 14,
    "us-east-1": 128,
    "us-west-1": 182,
    "eu-central-1": 214,
    "ap-northeast-1": 291,
    "ap-southeast-2": 318,
  };
  return {
    ok: true,
    at: Date.now(),
    items: [
      { id: "sa-east-1", region: t("São Paulo"), ms: ms["sa-east-1"] },
      { id: "us-east-1", region: t("EUA (Virgínia)"), ms: ms["us-east-1"] },
      { id: "us-west-1", region: t("EUA (Califórnia)"), ms: ms["us-west-1"] },
      { id: "eu-central-1", region: t("Europa (Frankfurt)"), ms: ms["eu-central-1"] },
      { id: "ap-northeast-1", region: t("Japão (Tóquio)"), ms: ms["ap-northeast-1"] },
      { id: "ap-southeast-2", region: t("Austrália (Sydney)"), ms: ms["ap-southeast-2"] },
    ],
  };
}

/* ------------------------------ Contas para a tela ------------------------------ */

/** Nome da loja para mostrar. */
export function storeLabel(store: string | null | undefined): string | null {
  switch (store) {
    case "steam":
      return "Steam";
    case "epic":
      return "Epic Games";
    case "gog":
      return "GOG";
    case "xbox":
      return "Xbox";
    case "battlenet":
      return "Battle.net";
    case "ea":
      return "EA";
    case "ubisoft":
      return "Ubisoft";
    case "riot":
      return "Riot";
    default:
      return null;
  }
}

export interface GameSummary {
  key: string;
  name: string;
  store: string | null;
  icon: string | null;
  sessions: number;
  minutes: number;
  avgFps: number;
  lastAt: number;
  /** FPS médio da última sessão contra a média das anteriores (%), com 2+ sessões. */
  trendPct: number | null;
  /** Com Modo Jogo × sem (FPS médio); `diffPct` só com partidas suficientes dos dois jeitos. */
  gameMode: {
    withFps: number;
    withoutFps: number;
    diffPct: number | null;
    withN: number;
    withoutN: number;
  } | null;
}

/** Partidas de cada jeito para a comparação do Modo Jogo valer alguma coisa. */
export const MIN_COMPARE = 3;

const weightedFps = (list: GameSession[]) => {
  const minutes = list.reduce((a, s) => a + Math.max(s.minutes, 0.1), 0);
  return list.reduce((a, s) => a + s.avgFps * Math.max(s.minutes, 0.1), 0) / minutes;
};

/** Sessões agrupadas por jogo (mais recente primeiro). */
export function summarizeGames(sessions: GameSession[]): GameSummary[] {
  const groups = new Map<string, GameSession[]>();
  for (const s of sessions) {
    const key = s.gameId || s.exe || s.name;
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  const out: GameSummary[] = [];
  for (const [key, list] of groups) {
    const sorted = [...list].sort((a, b) => b.endedAt - a.endedAt);
    const [last, ...older] = sorted;
    const olderFps = older.length ? weightedFps(older) : 0;
    const withMode = list.filter((s) => s.gameMode);
    const withoutMode = list.filter((s) => !s.gameMode);
    const withFps = withMode.length ? weightedFps(withMode) : 0;
    const withoutFps = withoutMode.length ? weightedFps(withoutMode) : 0;
    out.push({
      key,
      name: last.name,
      store: last.store,
      icon: sorted.find((s) => s.icon)?.icon ?? null,
      sessions: list.length,
      minutes: list.reduce((a, s) => a + s.minutes, 0),
      avgFps: Math.round(weightedFps(list)),
      lastAt: last.endedAt,
      trendPct:
        older.length && olderFps > 0
          ? Math.round(((last.avgFps - olderFps) / olderFps) * 100)
          : null,
      gameMode:
        withMode.length && withoutMode.length && withoutFps > 0
          ? {
              withFps: Math.round(withFps),
              withoutFps: Math.round(withoutFps),
              diffPct:
                Math.min(withMode.length, withoutMode.length) >= MIN_COMPARE
                  ? Math.round(((withFps - withoutFps) / withoutFps) * 100)
                  : null,
              withN: withMode.length,
              withoutN: withoutMode.length,
            }
          : null,
    });
  }
  return out.sort((a, b) => b.lastAt - a.lastAt);
}

/** Explicação curta do gargalo. */
export function bottleneckText(b: Bottleneck | null, refreshHz?: number | null) {
  switch (b) {
    case "gpu":
      return {
        title: t("Limitado pela placa de vídeo"),
        detail: t(
          "A GPU está no máximo: para mais FPS, baixe a resolução ou a qualidade gráfica (sombras e efeitos pesam mais).",
        ),
      };
    case "cpu":
      return {
        title: t("Limitado pelo processador"),
        detail: t(
          "A placa de vídeo tem folga, mas um núcleo do processador está no talo. Feche programas em segundo plano; gráficos mais altos quase não custam FPS aqui.",
        ),
      };
    case "cap":
      return {
        title: t("No limite da tela"),
        detail: refreshHz
          ? t(
              "O FPS está travado em {hz}, a taxa do monitor (V-Sync ou limite do jogo). É o esperado: a imagem fica estável.",
              { hz: refreshHz },
            )
          : t("O FPS está travado no limite do monitor (V-Sync ou limite do jogo)."),
      };
    default:
      return null;
  }
}

/** Texto do aviso do fim da partida. */
export function sessionAlertText(alert: SessionAlert, s: GameSession) {
  switch (alert) {
    case "gpu-hot":
      return t(
        "A placa de vídeo chegou a {n} °C. Limpe a poeira dos ventiladores e confira se o gabinete respira.",
        { n: Math.round(s.gpuTempMax ?? 0) },
      );
    case "cpu-hot":
      return t("O processador chegou a {n} °C. Confira o cooler e a pasta térmica.", {
        n: Math.round(s.cpuTempMax ?? 0),
      });
    case "stutters":
      return t(
        "Muitos engasgos ({n}). Costuma ser shader compilando, disco cheio ou programa pesado em segundo plano.",
        { n: s.stutters },
      );
    case "vram-full":
      return t(
        "A memória da placa de vídeo encheu. Baixe a qualidade das texturas para evitar travadas.",
      );
  }
}

/** Cor do ping (ms). */
export function pingTone(ms: number | null) {
  if (ms === null) return "neutral" as const;
  if (ms <= 50) return "success" as const;
  if (ms <= 120) return "warning" as const;
  return "danger" as const;
}

/** Programas em segundo plano que pesam (o jogo e o próprio WinCare ficam de fora). */
export function heavyApps(list: ProcessInfo[], gameExe?: string | null) {
  const game = gameExe?.toLowerCase().replace(/\.exe$/, "");
  return list
    .filter(
      (p) =>
        p.canEnd &&
        p.name.toLowerCase() !== game &&
        !/^wincare$/i.test(p.name) &&
        (p.memMb >= 500 || (p.cpuPct ?? 0) >= 5),
    )
    .sort((a, b) => b.memMb - a.memMb)
    .slice(0, 5);
}
