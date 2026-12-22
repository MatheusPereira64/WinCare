import { describe, expect, it } from "vitest";

import { computeHealth, HEALTHY_FROM } from "./health";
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
});
