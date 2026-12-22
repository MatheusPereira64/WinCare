import { describe, expect, it } from "vitest";

import { internetFit, speedHeadline } from "./internetFit";

const levels = (latencyMs: number, downloadMbps: number, uploadMbps: number) =>
  Object.fromEntries(
    internetFit({ latencyMs, downloadMbps, uploadMbps }).map((f) => [f.id, f.level]),
  );

describe("internetFit", () => {
  it("fibra comum serve para tudo", () => {
    expect(levels(18, 411, 49)).toEqual({
      movies: "good",
      games: "good",
      calls: "good",
      upload: "good",
    });
  });

  it("download alto não esconde resposta lenta nem envio fraco", () => {
    expect(levels(140, 300, 2)).toEqual({
      movies: "good",
      games: "poor",
      calls: "limited",
      upload: "poor",
    });
  });

  it("calcula o tempo de envio pela velocidade medida", () => {
    const detail = (up: number) =>
      internetFit({ latencyMs: 10, downloadMbps: 50, uploadMbps: up })[3].detail;
    expect(detail(49)).toBe("1 GB em cerca de 3 min");
    expect(detail(500)).toBe("1 GB em menos de 1 minuto");
    expect(detail(1)).toBe("1 GB em cerca de 2 horas");
    expect(detail(0)).toBe("O envio não funcionou no teste");
  });

  it("a frase do topo segue o download", () => {
    expect(speedHeadline(411).level).toBe("good");
    expect(speedHeadline(12).level).toBe("limited");
    expect(speedHeadline(3).level).toBe("poor");
  });
});
