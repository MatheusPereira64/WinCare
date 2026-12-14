import { afterEach, describe, expect, it, vi } from "vitest";

import {
  cancelShutdown,
  describeShutdownTime,
  formatCountdown,
  formatDurationMinutes,
  powerState,
  scheduleShutdown,
  validShutdownMinutes,
} from "./power";

afterEach(() => {
  delete (window as unknown as { wincare?: unknown }).wincare;
  vi.useRealTimers();
});

describe("validação do tempo", () => {
  it("aceita de 1 minuto a 24 horas, só inteiros", () => {
    expect(validShutdownMinutes(1)).toBe(true);
    expect(validShutdownMinutes(1440)).toBe(true);
    expect(validShutdownMinutes(0)).toBe(false);
    expect(validShutdownMinutes(1441)).toBe(false);
    expect(validShutdownMinutes(2.5)).toBe(false);
    expect(validShutdownMinutes(Number.NaN)).toBe(false);
  });

  it("tempo inválido não chama o Windows", async () => {
    const native = { scheduleShutdown: vi.fn() };
    (window as unknown as { wincare: unknown }).wincare = native;
    const out = await scheduleShutdown(0);
    expect(out.ok).toBe(false);
    expect(native.scheduleShutdown).not.toHaveBeenCalled();
  });

  it("no app, manda os segundos para o Windows", async () => {
    const native = {
      scheduleShutdown: vi.fn(async (s: number) => ({ ok: true, deadline: 1000 + s * 1000 })),
    };
    (window as unknown as { wincare: unknown }).wincare = native;
    await scheduleShutdown(90);
    expect(native.scheduleShutdown).toHaveBeenCalledWith(5400);
  });
});

describe("demonstração no navegador", () => {
  it("agenda, mostra e cancela sem desligar nada", async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 5, 1, 12) });
    const out = await scheduleShutdown(30);
    expect(out.deadline).toBe(Date.now() + 30 * 60_000);
    expect((await powerState()).deadline).toBe(out.deadline);
    await cancelShutdown();
    expect((await powerState()).deadline).toBeNull();
  });

  it("horário vencido some sozinho", async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 5, 1, 12) });
    await scheduleShutdown(1);
    vi.setSystemTime(Date.now() + 61_000);
    expect((await powerState()).deadline).toBeNull();
  });
});

describe("textos", () => {
  it("duração e contagem regressiva", () => {
    expect(formatDurationMinutes(45)).toBe("45 min");
    expect(formatDurationMinutes(60)).toBe("1 h");
    expect(formatDurationMinutes(150)).toBe("2 h 30 min");
    expect(formatDurationMinutes(65)).toBe("1 h 05 min");
    expect(formatCountdown(4 * 60_000 + 59_000)).toBe("04:59");
    expect(formatCountdown(3_600_000 + 12 * 60_000 + 5_000)).toBe("1:12:05");
    expect(formatCountdown(-1)).toBe("00:00");
  });

  it("hoje, amanhã ou a data", () => {
    const now = new Date(2026, 5, 1, 22, 0).getTime();
    expect(describeShutdownTime(new Date(2026, 5, 1, 23, 30).getTime(), now)).toMatch(/hoje$/);
    expect(describeShutdownTime(new Date(2026, 5, 2, 0, 30).getTime(), now)).toMatch(/amanhã$/);
    expect(describeShutdownTime(new Date(2026, 5, 3, 9, 0).getTime(), now)).not.toMatch(
      /hoje|amanhã/,
    );
  });
});
