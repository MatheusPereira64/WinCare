import { describe, expect, it } from "vitest";

import { historyReportHtml, reportFileName } from "./historyReport";
import type { MaintenanceEvent } from "./types";

const NOW = new Date(2026, 5, 30, 18, 0).getTime();
const DAY = 86_400_000;

function events(n: number): MaintenanceEvent[] {
  const kinds = ["cleanup", "uninstall", "repair", "check", "optimize"] as const;
  return Array.from({ length: n }, (_, i) => ({
    id: `e${i}`,
    ts: NOW - (i % 29) * DAY - 60_000,
    kind: kinds[i % kinds.length],
    action: "teste",
    title: `Registro ${i}`,
    subject: kinds[i % kinds.length] === "uninstall" ? `Programa ${i}` : undefined,
    ok: i % 7 !== 3,
    source: "manual",
    freedBytes: i % 2 ? 200 * 1024 ** 2 : undefined,
  }));
}

const rows = (html: string) => (html.match(/<tr class="rec/g) ?? []).length;

describe("historyReportHtml", () => {
  it("tem cabeçalho, rodapé e numeração de páginas", () => {
    const html = historyReportHtml({
      history: { events: events(3), health: [] },
      days: 30,
      filter: "all",
      now: NOW,
      version: "1.5.2",
    });
    expect(html).toContain("@page");
    expect(html).toContain("counter(page)");
    expect(html).toContain("counter(pages)");
    expect(html).toContain("WinCare 1.5.2");
    expect(html).toContain("data:image/png;base64,");
    expect(html).not.toMatch(/<script/i);
  });

  it("respeita o filtro e o período", () => {
    const all = events(40);
    const old: MaintenanceEvent = { ...all[0], id: "velho", ts: NOW - 120 * DAY, title: "Velho" };
    const html = (filter: "all" | "cleanup", days: number) =>
      historyReportHtml({ history: { events: [...all, old], health: [] }, days, filter, now: NOW });
    expect(rows(html("all", 30))).toBe(40);
    expect(rows(html("cleanup", 30))).toBe(8);
    expect(html("all", 30)).not.toContain("Velho");
    expect(html("all", 365)).toContain("Velho");
  });

  it("sem registros mostra o aviso em vez de tabela vazia", () => {
    const html = historyReportHtml({
      history: { events: [], health: [] },
      days: 7,
      filter: "all",
      now: NOW,
    });
    expect(html).toContain("Nenhum registro no período escolhido.");
    expect(rows(html)).toBe(0);
  });

  it("escapa nomes vindos do sistema", () => {
    const evil: MaintenanceEvent = {
      ...events(1)[0],
      title: '<img src=x onerror="alert(1)">',
      subject: "</style><b>",
    };
    const html = historyReportHtml({
      history: { events: [evil], health: [] },
      days: 30,
      filter: "all",
      now: NOW,
    });
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("</style><b>");
    expect(html).toContain("&lt;img src=x");
  });

  it("muitos registros: todas as linhas entram, tabelas repetem o cabeçalho", () => {
    const html = historyReportHtml({
      history: { events: events(1500), health: [] },
      days: 30,
      filter: "all",
      now: NOW,
    });
    expect(rows(html)).toBe(1500);
    expect(html).toContain("display: table-header-group");
  });
});

describe("reportFileName", () => {
  it("leva período e data", () => {
    expect(reportFileName(30, NOW)).toBe("WinCare-relatorio-30-dias-2026-06-30.pdf");
  });
});
