import { describe, expect, it } from "vitest";

import { DRIVE_FULL_PCT, DRIVE_WARN_PCT, driveUsage, formatCapacity } from "./drives";
import type { DiskDrive } from "./types";

const disk = (over: Partial<DiskDrive>): DiskDrive => ({
  letter: "C:",
  model: "SSD de teste",
  type: "SSD",
  smart: "OK",
  totalGb: 100,
  freeGb: 50,
  ...over,
});

describe("driveUsage", () => {
  it("calcula usado/livre com uma casa decimal", () => {
    const u = driveUsage(disk({ totalGb: 476.9, freeGb: 120.4 }));
    expect(u.usedGb).toBeCloseTo(356.5);
    expect(u.usedPct).toBe(74.8);
    expect(u.level).toBe("ok");
  });

  it("alerta a partir de 80% e vermelho a partir de 90%", () => {
    expect(driveUsage(disk({ freeGb: 100 - DRIVE_WARN_PCT })).level).toBe("warn");
    expect(driveUsage(disk({ freeGb: 100 - DRIVE_FULL_PCT })).level).toBe("full");
    expect(driveUsage(disk({ freeGb: 20.5 })).level).toBe("ok");
  });

  it("nunca dá negativo nem passa de 100% com leituras estranhas", () => {
    expect(driveUsage(disk({ freeGb: 130 }))).toMatchObject({ usedPct: 0, freeGb: 100 });
    expect(driveUsage(disk({ freeGb: -5 }))).toMatchObject({ usedPct: 100, level: "full" });
    // Leitor de cartão vazio / unidade sem tamanho: 0%, sem dividir por zero.
    expect(driveUsage(disk({ totalGb: 0, freeGb: 0 }))).toMatchObject({ usedPct: 0, level: "ok" });
  });
});

describe("formatCapacity", () => {
  it("usa MB, GB ou TB conforme o tamanho", () => {
    expect(formatCapacity(0.5)).toBe("512 MB");
    expect(formatCapacity(0.0001)).toBe("1 MB");
    expect(formatCapacity(0)).toBe("0 GB");
    expect(formatCapacity(Number.NaN)).toBe("0 GB");
    expect(formatCapacity(476.9)).toBe("477 GB");
    expect(formatCapacity(2048)).toMatch(/^2[,.]00 TB$/);
    expect(formatCapacity(58.4)).toMatch(/^58[,.]4 GB$/);
  });
});
