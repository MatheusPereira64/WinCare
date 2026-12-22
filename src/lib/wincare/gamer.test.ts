import { describe, expect, it } from "vitest";

import {
  asGamerState,
  bottleneckText,
  gamerState,
  gamerSupported,
  heavyApps,
  markGame,
  pingTone,
  sessionAlertText,
  setGamerSettings,
  storeLabel,
  summarizeGames,
  type GameSession,
} from "./gamer";
import type { ProcessInfo } from "./systemTools";

const HOUR = 3_600_000;

function session(over: Partial<GameSession>): GameSession {
  return {
    id: "s",
    gameId: "steam:730",
    name: "Counter-Strike 2",
    store: "steam",
    exe: "cs2.exe",
    startedAt: 0,
    endedAt: 0,
    minutes: 30,
    avgFps: 100,
    low1Fps: 70,
    stutters: 0,
    gpuTempMax: 70,
    gpuUsageAvg: 90,
    vramMaxPct: 60,
    cpuTempMax: null,
    gameMode: false,
    bottleneck: "gpu",
    alerts: [],
    ...over,
  };
}

describe("summarizeGames", () => {
  it("agrupa por jogo, pesa pela duração e mostra a última partida contra as anteriores", () => {
    const games = summarizeGames([
      session({ id: "a", endedAt: 3 * HOUR, avgFps: 171, minutes: 48, gameMode: true }),
      session({ id: "b", endedAt: 2 * HOUR, avgFps: 152, minutes: 37 }),
      session({ id: "c", endedAt: 1 * HOUR, avgFps: 149, minutes: 55 }),
      session({
        id: "d",
        gameId: "epic:Fortnite",
        name: "Fortnite",
        store: "epic",
        exe: "FortniteClient.exe",
        endedAt: 4 * HOUR,
        avgFps: 118,
        minutes: 62,
      }),
    ]);
    expect(games.map((g) => g.name)).toEqual(["Fortnite", "Counter-Strike 2"]);

    const fortnite = games[0];
    expect(fortnite.sessions).toBe(1);
    expect(fortnite.trendPct).toBeNull();
    expect(fortnite.gameMode).toBeNull();

    const cs = games[1];
    expect(cs.sessions).toBe(3);
    expect(cs.minutes).toBe(140);
    // (171·48 + 152·37 + 149·55) / 140 = 157,3
    expect(cs.avgFps).toBe(157);
    // Última (171) contra as anteriores (150,2 ponderado): +14%.
    expect(cs.trendPct).toBe(14);
    expect(cs.gameMode).toEqual({
      withFps: 171,
      withoutFps: 150,
      diffPct: null, // 1 partida contra 2 é pouco para concluir
      withN: 1,
      withoutN: 2,
    });
  });

  it("compara o Modo Jogo só com partidas suficientes dos dois jeitos", () => {
    const list = [0, 1, 2, 3, 4, 5].map((n) =>
      session({ id: `${n}`, endedAt: (n + 1) * HOUR, avgFps: n < 3 ? 110 : 100, gameMode: n < 3 }),
    );
    expect(summarizeGames(list)[0].gameMode?.diffPct).toBe(10);
    expect(summarizeGames(list.slice(1))[0].gameMode?.diffPct).toBeNull();
  });

  it("queda de FPS aparece negativa e sem comparação quando só há um jeito", () => {
    const [g] = summarizeGames([
      session({ id: "a", endedAt: 2 * HOUR, avgFps: 60 }),
      session({ id: "b", endedAt: 1 * HOUR, avgFps: 80 }),
    ]);
    expect(g.trendPct).toBe(-25);
    expect(g.gameMode).toBeNull();
  });

  it("sem id de loja, agrupa pelo exe", () => {
    const games = summarizeGames([
      session({ id: "a", gameId: null, exe: "jogo.exe", name: "jogo" }),
      session({ id: "b", gameId: null, exe: "jogo.exe", name: "jogo" }),
    ]);
    expect(games).toHaveLength(1);
    expect(games[0].key).toBe("jogo.exe");
  });
});

describe("textos", () => {
  it("explica o gargalo", () => {
    expect(bottleneckText("gpu")?.title).toBe("Limitado pela placa de vídeo");
    expect(bottleneckText("cpu")?.title).toBe("Limitado pelo processador");
    expect(bottleneckText("cap", 144)?.detail).toContain("travado em 144");
    expect(bottleneckText("cap")?.detail).toContain("limite do monitor");
    expect(bottleneckText(null)).toBeNull();
  });

  it("avisos do fim da partida trazem o número", () => {
    const s = session({ gpuTempMax: 86.4, cpuTempMax: 91, stutters: 41 });
    expect(sessionAlertText("gpu-hot", s)).toContain("86 °C");
    expect(sessionAlertText("cpu-hot", s)).toContain("91 °C");
    expect(sessionAlertText("stutters", s)).toContain("(41)");
    expect(sessionAlertText("vram-full", s)).toContain("texturas");
  });

  it("cor do ping e nome da loja", () => {
    expect(pingTone(null)).toBe("neutral");
    expect(pingTone(14)).toBe("success");
    expect(pingTone(120)).toBe("warning");
    expect(pingTone(214)).toBe("danger");
    expect(storeLabel("battlenet")).toBe("Battle.net");
    expect(storeLabel("outra")).toBeNull();
  });
});

describe("heavyApps", () => {
  const proc = (name: string, memMb: number, cpuPct = 0, canEnd = true) =>
    ({ pid: memMb, name, memMb, cpuPct, canEnd }) as unknown as ProcessInfo;

  it("lista os pesados, sem o jogo, o WinCare e o que não pode fechar", () => {
    const list = heavyApps(
      [
        proc("chrome", 1800),
        proc("cs2", 3400),
        proc("WinCare", 900),
        proc("explorer", 700, 0, false),
        proc("Discord", 420, 7),
        proc("notepad", 40),
      ],
      "cs2.exe",
    );
    expect(list.map((p) => p.name)).toEqual(["chrome", "Discord"]);
  });
});

describe("respostas do app", () => {
  it("app sem o monitor de jogos (Electron antigo) não mostra a demonstração", () => {
    expect(gamerSupported()).toBe(true);
    (window as unknown as { wincare: unknown }).wincare = { run: async () => ({}) };
    expect(gamerSupported()).toBe(false);
    (window as unknown as { wincare: unknown }).wincare = { gamerState: async () => ({}) };
    expect(gamerSupported()).toBe(true);
  });

  it("resposta incompleta (monitor ainda abrindo) não vira estado", async () => {
    expect(
      asGamerState({ ok: false, reason: "O monitor de jogos ainda está abrindo." }),
    ).toBeNull();
    (window as unknown as { wincare: unknown }).wincare = {
      gamerState: async () => ({ ok: false, reason: "abrindo" }),
      gamerSetSettings: async () => ({ ok: false, reason: "abrindo" }),
      gamerMarkGame: async () => ({ ok: false, reason: "Abra o jogo antes de marcar." }),
    };
    expect(await gamerState()).toBeNull();
    expect(await setGamerSettings({ overlay: true })).toBeNull();
    expect(await markGame(true)).toEqual({ state: null, reason: "Abra o jogo antes de marcar." });
  });

  it("demonstração: jogo aberto com quadros e opções que mudam", async () => {
    const s = await gamerState();
    expect(s?.game?.name).toBe("Counter-Strike 2");
    expect(s?.game?.frameTimes.length).toBeGreaterThan(10);
    const next = await setGamerSettings({ overlay: true });
    expect(next?.settings.overlay).toBe(true);
    await setGamerSettings({ overlay: false });
  });
});
