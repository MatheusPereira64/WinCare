import { createFileRoute } from "@tanstack/react-router";
import { SquareTerminal } from "lucide-react";
import { useState } from "react";

import { ChoiceChips } from "@/components/wincare/ChoiceChips";
import { DiagnosticReportCard } from "@/components/wincare/DiagnosticReport";
import { PageHeader } from "@/components/wincare/PageHeader";
import { Panel } from "@/components/wincare/Panel";
import { EmptyState } from "@/components/wincare/States";
import { StatusBadge } from "@/components/wincare/StatusBadge";
import { ToolCard } from "@/components/wincare/ToolCard";
import { cn } from "@/lib/utils";
import { openTarget, useTarget } from "@/lib/wincare/appSearch";
import { getCommandPreview, RISK_LABEL, TOOLS } from "@/lib/wincare/tools";
import type { Tone } from "@/lib/wincare/tone";
import type { Tool, ToolCategory } from "@/lib/wincare/types";
import { useAdmin } from "@/lib/wincare/useAdmin";
import { useDisks, useLatestSystemInfo } from "@/lib/wincare/useSystem";

import { t, tn } from "@/lib/i18n";
export const Route = createFileRoute("/console")({
  head: () => ({
    meta: [
      { title: "WinCare Admin Console" },
      {
        name: "description",
        content: t("Todos os comandos do WinCare, com a linha exata que cada um executa."),
      },
    ],
  }),
  component: ConsolePage,
});

const RISK_TONE: Record<Tool["risk"], Tone> = {
  safe: "success",
  warning: "warning",
  advanced: "danger",
};

type Filter = ToolCategory | "all";

const FILTERS: { value: Filter; label: () => string }[] = [
  { value: "all", label: () => t("Todos") },
  { value: "repair", label: () => t("Reparo") },
  { value: "cleanup", label: () => t("Limpeza") },
  { value: "disk", label: () => t("Disco") },
  { value: "network", label: () => t("Internet") },
  { value: "system", label: () => t("Sistema") },
];

/** Todos os comandos numa lista à esquerda e o escolhido à direita. */
function ConsolePage() {
  const { native, elevated } = useAdmin();
  const info = useLatestSystemInfo();
  const disks = useDisks();
  const [filter, setFilter] = useState<Filter>("all");
  const { tool: chosen } = useTarget();
  const setChosen = (id: string) => openTarget({ tool: id });
  const tools = TOOLS.filter((tool) => filter === "all" || tool.category === filter);
  // A busca pode pedir um comando de outra categoria.
  const tool = TOOLS.find((item) => item.id === chosen);

  return (
    <div className="space-y-6">
      <PageHeader
        icon={SquareTerminal}
        title={t("Comandos")}
        subtitle={t("Tudo o que o WinCare sabe executar, com a linha exata de cada comando.")}
        actions={
          native && elevated ? (
            <StatusBadge tone="success">{t("Executando como administrador")}</StatusBadge>
          ) : undefined
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <ChoiceChips
          label={t("Categoria")}
          value={filter}
          options={FILTERS.map((f) => ({ value: f.value, label: f.label() }))}
          onChange={setFilter}
        />
        <p className="text-sm text-muted-foreground tabular-nums">
          {tn(tools.length, "{n} comando", "{n} comandos")}
        </p>
      </div>

      <div className="grid items-start gap-4 @4xl/main:grid-cols-[1fr_24rem]">
        <Panel className="overflow-hidden p-0 @max-4xl/main:order-2">
          <ul aria-label={t("Comandos")} className="divide-y divide-border/60">
            {tools.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  aria-pressed={item.id === chosen}
                  onClick={() => setChosen(item.id)}
                  className={cn(
                    "flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                    item.id === chosen && "bg-primary/15 hover:bg-primary/15",
                  )}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{item.name}</span>
                    <code className="block truncate text-xs text-muted-foreground">
                      {getCommandPreview(item)}
                    </code>
                  </span>
                  {item.requiresAdmin && (
                    <span className="hidden shrink-0 text-xs text-muted-foreground @2xl/main:inline">
                      {t("Administrador")}
                    </span>
                  )}
                  <StatusBadge tone={RISK_TONE[item.risk]} className="shrink-0">
                    {RISK_LABEL[item.risk]}
                  </StatusBadge>
                </button>
              </li>
            ))}
          </ul>
        </Panel>

        <div
          aria-live="polite"
          className={cn("@4xl/main:sticky @4xl/main:top-0", !tool && "@max-4xl/main:hidden")}
        >
          {tool ? (
            <div className="space-y-3">
              <ToolCard key={tool.id} tool={tool} />
              <Panel padding="sm" className="gap-1.5">
                <p className="text-xs text-muted-foreground">{t("Comando completo")}</p>
                <code className="text-xs break-all whitespace-pre-wrap select-text">
                  {tool.command}
                </code>
              </Panel>
            </div>
          ) : (
            <Panel>
              <EmptyState
                size="sm"
                icon={SquareTerminal}
                title={t("Escolha um comando")}
                description={t("Os detalhes e o botão para executar aparecem aqui.")}
              />
            </Panel>
          )}
        </div>
      </div>

      <DiagnosticReportCard system={info} disks={disks} />
    </div>
  );
}
