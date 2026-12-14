import logo from "@/assets/wincare-icon.png?inline";

import {
  formatDuration,
  formatHealthDelta,
  formatTime,
  groupByDay,
  KIND_META,
  matchesFilter,
  summarizePeriod,
  weeklyBuckets,
  weeksForPeriod,
  dayKey,
  type TimelineFilter,
} from "./history";
import { formatBytes } from "./report";
import type { MaintenanceEvent, MaintenanceHistory } from "./types";

import { intlLocale, t, tn } from "@/lib/i18n";

/*
 * Relatório de manutenção em PDF (tela Histórico). É uma página HTML própria,
 * com a identidade do WinCare, impressa em PDF pelo WebView2 (export.rs):
 * cabeçalho e rodapé em todas as páginas (@page), "Página X de Y", tabelas que
 * repetem o cabeçalho quando continuam na página seguinte e linhas que não se
 * partem ao meio. Respeita o período e o filtro de tipo escolhidos na tela.
 */

const esc = (value: unknown) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/** Texto para o `content:` do CSS (cabeçalho e rodapé das páginas). */
const cssText = (value: string) =>
  `"${value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/[\r\n]+/g, " ")}"`;

export const FILTER_LABEL: Record<TimelineFilter, () => string> = {
  all: () => t("Tudo"),
  cleanup: () => t("Limpezas"),
  uninstall: () => t("Programas removidos"),
  repair: () => t("Reparos e verificações"),
  other: () => t("Otimização e segurança"),
};

export interface HistoryReportInput {
  history: Pick<MaintenanceHistory, "events" | "health">;
  days: number;
  filter: TimelineFilter;
  now: number;
  /** "1.5.2" — aparece no rodapé. */
  version?: string;
}

function dateLong(ts: number) {
  return new Date(ts).toLocaleDateString(intlLocale(), {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

function dateTime(ts: number) {
  return new Date(ts).toLocaleString(intlLocale(), {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function eventRow(e: MaintenanceEvent) {
  const freed =
    e.ok && e.freedBytes ? `${e.estimated ? "≈ " : ""}${formatBytes(e.freedBytes)}` : "—";
  return `<tr class="rec${e.ok ? "" : " rec-fail"}">
    <td class="num">${esc(formatTime(e.ts))}</td>
    <td><span class="kind kind-${esc(e.kind)}">${esc(KIND_META[e.kind].label)}</span></td>
    <td class="action"><strong>${esc(e.title)}</strong>${e.detail ? `<span class="detail">${esc(e.detail)}</span>` : ""}</td>
    <td>${e.ok ? `<span class="ok">${esc(t("Concluído"))}</span>` : `<span class="fail">${esc(t("Falhou"))}</span>`}</td>
    <td>${esc(e.source === "scheduled" ? t("Agendada") : t("Manual"))}</td>
    <td class="num">${esc(freed)}</td>
    <td class="num">${esc(formatDuration(e.durationMs) ?? "—")}</td>
  </tr>`;
}

/** "Página X de Y" no rodapé, traduzido, com os contadores do CSS. */
function pageCounter() {
  const PAGE = "%%PAGE%%";
  const PAGES = "%%PAGES%%";
  return t("Página {page} de {pages}", { page: PAGE, pages: PAGES })
    .split(/(%%PAGE%%|%%PAGES%%)/)
    .filter(Boolean)
    .map((part) =>
      part === PAGE ? "counter(page)" : part === PAGES ? "counter(pages)" : cssText(part),
    )
    .join(" ");
}

export function historyReportHtml({ history, days, filter, now, version }: HistoryReportInput) {
  const scoped = {
    events: history.events.filter((e) => matchesFilter(e, filter)),
    health: history.health,
  };
  const summary = summarizePeriod(scoped, days, now);
  const weeks = weeklyBuckets(scoped, weeksForPeriod(days), now);
  const groups = groupByDay(summary.events, now);
  const generated = dateTime(now);
  const periodText = t("{from} a {to}", { from: dateLong(summary.since), to: dateLong(now) });
  const title = t("Relatório de manutenção");
  const filterText = filter === "all" ? null : FILTER_LABEL[filter]();

  const kpis: { label: string; value: string; note?: string; tone?: string }[] = [
    {
      label: t("Espaço liberado"),
      value: formatBytes(summary.freedBytes),
      note: summary.estimatedBytes
        ? t("{size} estimados", { size: formatBytes(summary.estimatedBytes) })
        : undefined,
      tone: "accent",
    },
    { label: t("Limpezas"), value: String(summary.cleanups) },
    { label: t("Programas removidos"), value: String(summary.programsRemoved.length) },
    { label: t("Reparos"), value: String(summary.repairs) },
    { label: t("Verificações"), value: String(summary.checks) },
    {
      label: t("Falhas"),
      value: String(summary.failed),
      tone: summary.failed ? "warn" : undefined,
    },
  ];
  if (summary.health) {
    kpis.push({
      label: t("Saúde do PC"),
      value: String(summary.health.current),
      note:
        summary.health.delta !== null
          ? t("{delta} no período", { delta: formatHealthDelta(summary.health.delta) })
          : undefined,
      tone: "accent",
    });
  }

  const maxFreed = Math.max(1, ...weeks.map((w) => w.freedBytes));
  const weekRows = weeks
    .map(
      (w) => `<tr${w.current ? ' class="current"' : ""}>
      <td>${esc(t("Semana de {date}", { date: w.label }))}${w.current ? ` <span class="tag">${esc(t("atual"))}</span>` : ""}</td>
      <td class="num">${w.actions}</td>
      <td class="bar-cell"><span class="bar"><span style="width:${Math.round((w.freedBytes / maxFreed) * 100)}%"></span></span><span class="num">${esc(w.freedBytes ? formatBytes(w.freedBytes) : "—")}</span></td>
      <td class="num">${w.health ?? "—"}</td>
    </tr>`,
    )
    .join("");

  const records = groups.length
    ? groups
        .map(
          (g) => `<section class="day">
        <h3><span class="day-name">${esc(g.label)}</span> <span>${esc(tn(g.events.length, "{n} registro", "{n} registros"))}</span></h3>
        <table class="records">
          <colgroup><col class="c-time" /><col class="c-kind" /><col class="c-action" /><col class="c-result" /><col class="c-source" /><col class="c-size" /><col class="c-dur" /></colgroup>
          <thead><tr>
            <th class="num">${esc(t("Hora"))}</th><th>${esc(t("Tipo"))}</th><th>${esc(t("Ação"))}</th>
            <th>${esc(t("Resultado"))}</th><th>${esc(t("Origem"))}</th>
            <th class="num">${esc(t("Espaço"))}</th><th class="num">${esc(t("Duração"))}</th>
          </tr></thead>
          <tbody>${g.events.map(eventRow).join("")}</tbody>
        </table>
      </section>`,
        )
        .join("")
    : `<p class="empty">${esc(t("Nenhum registro no período escolhido."))}</p>`;

  const programs = summary.programsRemoved.length
    ? `<h2>${esc(t("Programas removidos"))}</h2>
       <ul class="programs">${summary.programsRemoved.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>`
    : "";

  const footerLeft = t("Gerado pelo WinCare{version} em {date}", {
    version: version ? ` ${version}` : "",
    date: generated,
  });
  return `<!DOCTYPE html>
<html lang="${esc(intlLocale())}">
<head>
<meta charset="utf-8">
<title>${esc(`WinCare — ${title}`)}</title>
<style>
  @page {
    size: A4;
    margin: 22mm 16mm 20mm;
    @top-left { content: ${cssText(`WinCare · ${title}`)}; font: 600 8.5pt "Segoe UI", sans-serif; color: #2563eb; }
    @top-right { content: ${cssText(periodText)}; font: 8.5pt "Segoe UI", sans-serif; color: #64748b; }
    @bottom-left { content: ${cssText(footerLeft)}; font: 8pt "Segoe UI", sans-serif; color: #64748b; }
    @bottom-right { content: ${pageCounter()}; font: 600 8pt "Segoe UI", sans-serif; color: #334155; }
  }
  @page :first { @top-left { content: none; } @top-right { content: none; } }
  * { box-sizing: border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin: 0; font: 9.5pt/1.45 "Segoe UI", system-ui, sans-serif; color: #0f172a; }
  .cover { display: flex; align-items: center; gap: 14px; padding: 16px 18px; border-radius: 14px;
    background: linear-gradient(120deg, #0b1220 0%, #12264a 60%, #1d4ed8 140%); color: #fff; }
  .cover img { width: 46px; height: 46px; border-radius: 12px; }
  .cover .brand { font-size: 9pt; letter-spacing: .12em; text-transform: uppercase; color: #93c5fd; font-weight: 600; }
  .cover h1 { margin: 2px 0 0; font-size: 19pt; line-height: 1.15; font-weight: 700; }
  .cover .meta { margin-left: auto; text-align: right; font-size: 8.5pt; color: #cbd5e1; }
  .cover .meta strong { display: block; color: #fff; font-size: 10pt; }
  .chips { margin: 10px 0 0; display: flex; gap: 6px; flex-wrap: wrap; }
  .chip { padding: 2px 9px; border-radius: 999px; background: #eff6ff; color: #1d4ed8; font-size: 8pt; font-weight: 600; border: 1px solid #bfdbfe; }
  h2 { margin: 20px 0 8px; font-size: 12pt; color: #0f172a; border-left: 4px solid #2563eb; padding-left: 8px; break-after: avoid; }
  .lead { margin: 10px 0 0; color: #334155; }
  .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-top: 12px; }
  .kpi { border: 1px solid #e2e8f0; border-radius: 10px; padding: 8px 10px; break-inside: avoid; background: #f8fafc; }
  .kpi .label { font-size: 7.5pt; text-transform: uppercase; letter-spacing: .06em; color: #64748b; font-weight: 600; }
  .kpi .value { font-size: 16pt; font-weight: 700; line-height: 1.2; }
  .kpi .note { font-size: 7.5pt; color: #64748b; }
  .kpi.accent { background: #eff6ff; border-color: #bfdbfe; } .kpi.accent .value { color: #1d4ed8; }
  .kpi.warn { background: #fff7ed; border-color: #fed7aa; } .kpi.warn .value { color: #c2410c; }
  table { width: 100%; border-collapse: collapse; }
  thead { display: table-header-group; }
  tr { break-inside: avoid; }
  th { text-align: left; font-size: 7.5pt; text-transform: uppercase; letter-spacing: .05em; color: #475569;
    background: #f1f5f9; padding: 5px 7px; border-bottom: 1px solid #cbd5e1; }
  td { padding: 5px 7px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
  .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .weeks tr.current td { background: #f8fbff; font-weight: 600; }
  .tag { font-size: 7pt; color: #1d4ed8; background: #dbeafe; border-radius: 999px; padding: 0 6px; font-weight: 600; }
  .bar-cell { display: flex; align-items: center; gap: 8px; justify-content: flex-end; }
  .bar { flex: 1; height: 6px; background: #e2e8f0; border-radius: 999px; overflow: hidden; max-width: 180px; }
  .bar span { display: block; height: 100%; background: linear-gradient(90deg, #3b82f6, #1d4ed8); border-radius: 999px; }
  .day { margin-top: 12px; }
  .day h3 { margin: 0 0 5px; font-size: 10pt; break-after: avoid; }
  .day h3 .day-name { display: inline-block; } .day h3 .day-name::first-letter { text-transform: uppercase; }
  /* Mesmas colunas em todas as tabelas de dias (não mudam de largura entre um dia e outro). */
  .records { table-layout: fixed; }
  .records col.c-time { width: 8%; } .records col.c-kind { width: 17%; } .records col.c-action { width: 31%; }
  .records col.c-result { width: 11%; } .records col.c-source { width: 11%; } .records col.c-size { width: 11%; } .records col.c-dur { width: 11%; }
  .day h3 span:not(.day-name) { font-weight: 400; color: #64748b; font-size: 8.5pt; text-transform: none; margin-left: 6px; }
  .records td.action strong { font-weight: 600; display: block; }
  .records .detail { display: block; color: #64748b; font-size: 8pt; }
  .kind { display: inline-block; padding: 0 7px; border-radius: 999px; font-size: 7.5pt; font-weight: 600; background: #f1f5f9; color: #334155; white-space: nowrap; }
  .kind-cleanup { background: #dcfce7; color: #166534; }
  .kind-uninstall, .kind-repair, .kind-optimize { background: #dbeafe; color: #1e40af; }
  .ok { color: #15803d; font-weight: 600; } .fail { color: #b91c1c; font-weight: 600; }
  .programs { columns: 2; margin: 0; padding-left: 18px; } .programs li { break-inside: avoid; }
  .empty { color: #64748b; font-style: italic; }
  .note { break-before: avoid; margin-top: 18px; font-size: 8pt; color: #64748b; border-top: 1px solid #e2e8f0; padding-top: 8px; }
</style>
</head>
<body>
  <header class="cover">
    <img src="${logo}" alt="">
    <div>
      <div class="brand">WinCare</div>
      <h1>${esc(title)}</h1>
    </div>
    <div class="meta"><strong>${esc(t("Últimos {days} dias", { days }))}</strong>${esc(periodText)}<br>${esc(t("Gerado em {date}", { date: generated }))}</div>
  </header>
  <div class="chips">
    <span class="chip">${esc(tn(summary.events.length, "{n} registro", "{n} registros"))}</span>
    ${filterText ? `<span class="chip">${esc(t("Filtro: {filter}", { filter: filterText }))}</span>` : ""}
    <span class="chip">${esc(t("Período: {days} dias", { days }))}</span>
  </div>

  <h2>${esc(t("Resumo do período"))}</h2>
  <div class="kpis">
    ${kpis
      .map(
        (k) =>
          `<div class="kpi${k.tone ? ` ${k.tone}` : ""}"><div class="label">${esc(k.label)}</div><div class="value">${esc(k.value)}</div>${k.note ? `<div class="note">${esc(k.note)}</div>` : ""}</div>`,
      )
      .join("")}
  </div>

  <h2>${esc(t("Semana a semana"))}</h2>
  <table class="weeks">
    <thead><tr><th>${esc(t("Semana"))}</th><th class="num">${esc(t("Manutenções"))}</th><th class="num">${esc(t("Espaço liberado"))}</th><th class="num">${esc(t("Saúde média"))}</th></tr></thead>
    <tbody>${weekRows}</tbody>
  </table>

  ${programs}

  <h2>${esc(t("Registros"))}</h2>
  ${records}

  <p class="note">${esc(
    t(
      "Registros guardados neste PC pelo WinCare. Espaço com “≈” é estimado (tamanho informado pelo programa removido). Saúde: nota de 0 a 100 calculada pelo WinCare.",
    ),
  )}</p>
</body>
</html>`;
}

export function reportFileName(days: number, now: number) {
  return t("WinCare-relatorio-{days}-dias-{date}.pdf", { days, date: dayKey(now) });
}
