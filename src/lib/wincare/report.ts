import { formatDecimal } from "./format";
import type { Health } from "./health";
import { diagnoseStartup, enrichStartupItems, IMPACT_LABEL, LOAD_LABEL } from "./startupAdvice";
import type { DiskDrive, DiskUsageFolder, RunRecord, StartupItem, SystemInfo } from "./types";

import { intlLocale, t } from "@/lib/i18n";
import { defenderText, lastUpdateText, uptimeText } from "./systemText";
const LOCATION_LABEL: Record<string, string> = {
  get "hkcu-run"() {
    return t("Usuário (Registro)");
  },
  get "hklm-run"() {
    return t("Sistema (Registro)");
  },
  get "startup-folder"() {
    return t("Pasta Inicializar");
  },
};

export function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = bytes;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${formatDecimal(n, i === 0 ? 0 : 1)} ${units[i]}`;
}

export function buildDiagnosticReport(input: {
  system: SystemInfo;
  health: Health | null;
  disks: DiskDrive[];
  startup: StartupItem[];
  diskUsage?: DiskUsageFolder[];
  runs?: RunRecord[];
}) {
  const { system, health, disks, startup, diskUsage = [], runs = [] } = input;
  const now = new Date().toLocaleString(intlLocale());
  const startupItems = enrichStartupItems(startup);
  const enabledStartup = startupItems.filter((s) => s.enabled);
  const lines: string[] = [
    "══════════════════════════════════════════",
    t("  WinCare — Relatório de diagnóstico"),
    t("  Gerado em: {now}", { now }),
    "══════════════════════════════════════════",
    "",
    t("▸ SISTEMA"),
    t("  Computador:     {hostname}", { hostname: system.hostname }),
    t("  Sistema:        {osName}", { osName: system.osName }),
    `  Build:          ${system.build}`,
    t("  Saúde geral:    {health}", { health: health ? `${health.score}%` : "—" }),
    ...(health?.factors ?? []).map((f) => `                  -${f.points}  ${f.title}`),
    `  CPU:            ${system.cpuUsage}%`,
    t("  Memória:        {memoryUsage}% de {memoryTotalGb} GB", {
      memoryUsage: system.memoryUsage,
      memoryTotalGb: system.memoryTotalGb,
    }),
    t("  Disco (C:):     {diskUsage}% usado ({diskTotalGb} GB)", {
      diskUsage: system.diskUsage,
      diskTotalGb: system.diskTotalGb,
    }),
    t("  Tempo ligado:   {uptime}", { uptime: uptimeText(system) }),
    t("  Defender:       {defender}", { defender: defenderText(system) }),
    t("  Última update:  {lastUpdate}", { lastUpdate: lastUpdateText(system) }),
    t("  Fonte:          {v}", { v: system.simulated ? t("Demonstração") : t("Nativo") }),
    "",
    t("▸ DISCOS"),
  ];

  if (disks.length === 0) {
    lines.push(t("  (nenhuma unidade listada)"));
  } else {
    for (const d of disks) {
      const used = d.totalGb > 0 ? Math.round(((d.totalGb - d.freeGb) / d.totalGb) * 100) : 0;
      lines.push(
        t(
          "  {letter} {model} [{type}] — SMART {smart}, {freeGb} GB livres / {totalGb} GB ({used}% usado)",
          {
            letter: d.letter,
            model: d.model,
            type: d.type ?? t("tipo não informado"),
            smart: d.smart ?? t("não informado"),
            freeGb: d.freeGb,
            totalGb: d.totalGb,
            used,
          },
        ),
      );
    }
  }

  lines.push("", t("▸ ESPAÇO POR PASTA"));
  if (diskUsage.length === 0) {
    lines.push(t("  (análise não executada)"));
  } else {
    const sorted = [...diskUsage].sort((a, b) => b.sizeBytes - a.sizeBytes);
    for (const f of sorted) {
      lines.push(`  ${f.label}: ${formatBytes(f.sizeBytes)}${f.clearable ? t(" [limpável]") : ""}`);
    }
  }

  const diagnosis = diagnoseStartup(startupItems);

  lines.push(
    "",
    t("▸ INICIALIZAÇÃO ({length} ativos / {length2} total)", {
      length: enabledStartup.length,
      length2: startupItems.length,
    }),
  );
  lines.push(
    t("  Carga:          {load} (score {score}%)", {
      load: LOAD_LABEL[diagnosis.load],
      score: diagnosis.score,
    }),
    t("  RAM agora:      {totalMemMb} MB (programas do boot em execução)", {
      totalMemMb: diagnosis.totalMemMb,
    }),
    t("  Impacto alto:   {highImpactEnabled}", { highImpactEnabled: diagnosis.highImpactEnabled }),
    t("  Diagnóstico:    {summary}", { summary: diagnosis.summary }),
  );
  if (startupItems.length === 0) {
    lines.push(t("  (nenhum item)"));
  } else {
    for (const s of startupItems) {
      const loc = LOCATION_LABEL[s.location] ?? s.location;
      const mem = s.memMb && s.running ? ` · ${s.memMb} MB` : "";
      const impact =
        s.impact && s.impact !== "unknown"
          ? t(" · impacto {level}", { level: IMPACT_LABEL[s.impact] })
          : "";
      lines.push(
        `  [${s.enabled ? t("ATIVO") : "OFF "}] ${s.name} — ${loc}${mem}${impact}`,
        `           ${s.command}`,
      );
    }
  }

  if (diagnosis.recommendations.length > 0) {
    lines.push("", t("▸ RECOMENDAÇÕES (desativar na inicialização)"));
    for (const rec of diagnosis.recommendations) {
      const tag = rec.advice === "disable" ? t("DESATIVAR") : t("AVALIAR");
      lines.push(`  [${tag}] ${rec.name}${rec.memMb ? ` (${rec.memMb} MB)` : ""} — ${rec.reason}`);
    }
  }

  lines.push("", t("▸ HISTÓRICO RECENTE (WinCare)"));
  const recent = runs.slice(0, 12);
  if (recent.length === 0) {
    lines.push(t("  (sem execuções registradas)"));
  } else {
    for (const r of recent) {
      const when = new Date(r.startedAt).toLocaleString(intlLocale());
      lines.push(`  ${when} — ${r.toolName}: ${r.status}${r.result ? ` (${r.result})` : ""}`);
    }
  }

  lines.push(
    "",
    t("▸ OBSERVAÇÕES"),
    t("  - Relatório gerado pelo WinCare para diagnóstico rápido."),
    t("  - Não altera o sistema; apenas documenta o estado atual."),
    t("  - Para suporte técnico, anexe este arquivo ao chamado."),
    "",
  );

  return lines.join("\n");
}

export async function downloadOrSaveReport(content: string, defaultName: string) {
  const { getNative } = await import("./bridge");
  const native = getNative();
  if (native?.saveTextFile) {
    return native.saveTextFile(content, defaultName);
  }

  // Modo demonstração (navegador): download via Blob.
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = defaultName;
  a.click();
  URL.revokeObjectURL(url);
  return { ok: true as const, path: defaultName };
}
