import { useEffect, useMemo, type ComponentType, type ReactNode } from "react";
import { SHOWN_ELSEWHERE, TOOL_GROUPS, TOOLS } from "@/lib/wincare/tools";
import { unlockUi } from "@/lib/wincare/unlockUi";
import type { Tool, ToolCategory } from "@/lib/wincare/types";
import { StatusBadge } from "./StatusBadge";
import { PageHeader } from "./PageHeader";
import { ToolCard, ToolTile } from "./ToolCard";

import { t, tn } from "@/lib/i18n";
interface Props {
  title: string;
  subtitle: string;
  categories: ToolCategory[];
  icon?: ComponentType<{ className?: string }>;
  developmentBadge?: string;
  /** Conteúdo opcional acima do grid de ferramentas. */
  leading?: ReactNode;
  /** Título de seção dentro de outra página, em vez de cabeçalho de página. */
  embedded?: boolean;
}

interface ToolGroup {
  label?: string;
  hint?: string;
  compact?: boolean;
  /** Pouco usado: fica recolhido no fim da página. */
  advanced?: boolean;
  tools: Tool[];
}

export function groupTools(tools: Tool[], categories: ToolCategory[]): ToolGroup[] {
  const groups: ToolGroup[] = [];
  const placed = new Set<string>();
  for (const category of categories) {
    for (const group of TOOL_GROUPS[category] ?? []) {
      const members = group.ids
        .map((id) => tools.find((t) => t.id === id))
        .filter((t): t is Tool => !!t);
      members.forEach((t) => placed.add(t.id));
      if (members.length) groups.push({ ...group, tools: members });
    }
  }
  const rest = tools.filter((t) => !placed.has(t.id));
  if (rest.length) groups.push({ label: groups.length ? t("Outras") : undefined, tools: rest });
  return groups;
}

export function ToolSection({
  title,
  subtitle,
  categories,
  icon,
  developmentBadge,
  leading,
  embedded,
}: Props) {
  useEffect(() => {
    unlockUi();
    const t = window.setTimeout(unlockUi, 200);
    return () => window.clearTimeout(t);
  }, []);

  const tools = useMemo(() => {
    const allowed = new Set(categories);
    // O que já tem card próprio na página (ex.: desligamento) não aparece de novo.
    return TOOLS.filter((t) => allowed.has(t.category) && !SHOWN_ELSEWHERE.has(t.id));
  }, [categories]);

  const groups = useMemo(() => groupTools(tools, categories), [tools, categories]);

  const countBadge = (
    <StatusBadge>{tn(tools.length, "{n} ferramenta", "{n} ferramentas")}</StatusBadge>
  );

  return (
    <div className="space-y-6">
      {embedded ? (
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold">{title}</h2>
            <p className="text-sm text-muted-foreground">{subtitle}</p>
          </div>
        </div>
      ) : (
        <PageHeader
          icon={icon}
          title={title}
          subtitle={subtitle}
          badges={
            <>
              {countBadge}
              {developmentBadge && (
                <StatusBadge
                  tone="warning"
                  title={t("Funcionalidade instável — correções em andamento")}
                >
                  {developmentBadge}
                </StatusBadge>
              )}
            </>
          }
        />
      )}

      {leading}

      {groups
        .filter((group) => !group.advanced)
        .map((group) => (
          <section key={group.label ?? "tools"} className="space-y-3">
            {group.label && (
              <div>
                <h2 className="text-sm font-semibold tracking-tight">{group.label}</h2>
                {group.hint && <p className="text-xs text-muted-foreground">{group.hint}</p>}
              </div>
            )}
            <ToolGrid group={group} />
          </section>
        ))}

      {groups
        .filter((group) => group.advanced)
        .map((group) => (
          <details key={group.label} className="surface-inset px-4 py-3">
            <summary className="cursor-pointer text-sm font-medium select-none">
              {group.label}
            </summary>
            {group.hint && <p className="mt-1 text-xs text-muted-foreground">{group.hint}</p>}
            <div className="mt-3">
              <ToolGrid group={group} />
            </div>
          </details>
        ))}
    </div>
  );
}

export function ToolGrid({ group }: { group: ToolGroup }) {
  return group.compact ? (
    <div className="grid gap-3 @lg/main:grid-cols-2 @4xl/main:grid-cols-3 @6xl/main:grid-cols-4">
      {group.tools.map((tool) => (
        <ToolTile key={tool.id} tool={tool} />
      ))}
    </div>
  ) : (
    <div className="grid gap-4 @4xl/main:grid-cols-2 @7xl/main:grid-cols-3">
      {group.tools.map((tool) => (
        <ToolCard key={tool.id} tool={tool} />
      ))}
    </div>
  );
}
