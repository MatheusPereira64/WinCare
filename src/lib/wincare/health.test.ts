import { describe, expect, it } from "vitest";

import { computeHealth, healthyAreas, HEALTHY_FROM } from "./health";
import type { Recommendation, RecommendationSeverity } from "./recommendations";

const rec = (id: string, severity: RecommendationSeverity): Recommendation => ({
  id,
  severity,
  title: id,
  detail: "",
  action: { label: "" },
});

describe("computeHealth", () => {
  it("sem problema é 100", () => {
    expect(computeHealth([])).toEqual({ score: 100, factors: [], unread: [] });
  });

  it("uso momentâneo não tira pontos", () => {
    const busy = [
      rec("cpu-load", "warning"),
      rec("ram-high", "critical"),
      rec("thermals", "critical"),
      rec("health-drop", "warning"),
      rec("uptime", "tip"),
    ];
    expect(computeHealth(busy).score).toBe(100);
  });

  it("um problema crítico sozinho já impede o verde", () => {
    for (const id of ["defender", "smart", "disk-health:x", "disk-C:", "boot-heavy"])
      expect(computeHealth([rec(id, "critical")]).score, id).toBeLessThan(HEALTHY_FROM);
  });

  it("não conta o mesmo disco com defeito duas vezes", () => {
    const h = computeHealth([rec("disk-health:x", "warning"), rec("smart", "critical")]);
    expect(h.factors.map((f) => f.id)).toEqual(["smart"]);
    expect(h.score).toBe(50);
  });

  it("limita os pontos por espaço e não passa de zero", () => {
    const full = ["C:", "D:", "E:"].map((d) => rec(`disk-${d}`, "critical"));
    expect(computeHealth(full).score).toBe(65);
    expect(
      computeHealth([...full, rec("smart", "critical"), rec("defender", "critical")]).score,
    ).toBe(0);
  });

  it("os pontos listados explicam a nota", () => {
    const h = computeHealth([
      rec("temp-files", "warning"),
      rec("boot-heavy", "critical"),
      rec("windows-update", "warning"),
    ]);
    expect(h.factors.map((f) => f.points)).toEqual([21, 10, 4]);
    expect(h.score).toBe(65);
  });

  it("diz para quanto a nota vai ao resolver cada problema", () => {
    const h = computeHealth([rec("boot-heavy", "critical"), rec("disk-E:", "warning")]);
    expect(h.score).toBe(71);
    expect(h.factors.map((f) => f.after)).toEqual([92, 79]);
    // Dois discos cheios batem no limite: resolver um devolve só parte.
    const full = computeHealth([rec("disk-C:", "critical"), rec("disk-D:", "critical")]);
    expect(full.score).toBe(65);
    expect(full.factors.map((f) => f.after)).toEqual([75, 75]);
  });

  it("separa o que está bem do que tirou pontos e do que não foi lido", () => {
    const h = computeHealth(
      [rec("boot-heavy", "critical"), rec("disk-E:", "warning"), rec("disk-health:x", "warning")],
      ["antivirus"],
    );
    expect(healthyAreas(h)).toEqual(["windowsUpdate", "tempFiles"]);
  });
});
