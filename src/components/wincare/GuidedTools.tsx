import { useMemo, useState } from "react";
import { LifeBuoy } from "lucide-react";

import { cn } from "@/lib/utils";
import { handleRovingKeyDown } from "@/lib/wincare/roving";
import { SHOWN_ELSEWHERE, TOOLS } from "@/lib/wincare/tools";
import type { ToolCategory } from "@/lib/wincare/types";
import { Panel, PanelHeader } from "./Panel";
import { ToolCard } from "./ToolCard";
import { groupTools, ToolGrid } from "./ToolSection";

/**
 * As ferramentas pelo problema: a pessoa escolhe o que está acontecendo e vê
 * os passos em ordem. Nada vem escolhido.
 */
export function GuidedTools({
  category,
  title,
  description,
}: {
  category: ToolCategory;
  title: string;
  description: string;
}) {
  const groups = useMemo(
    () =>
      groupTools(
        TOOLS.filter((tool) => tool.category === category && !SHOWN_ELSEWHERE.has(tool.id)),
        [category],
      ),
    [category],
  );
  const problems = groups.filter((g) => !g.advanced);
  const [chosen, setChosen] = useState<string | null>(null);
  const group = problems.find((g) => g.label === chosen);

  return (
    <div className="space-y-4" data-wincare-guided={category}>
      <Panel>
        <PanelHeader icon={LifeBuoy} title={title} description={description} />
        <div
          role="radiogroup"
          aria-label={title}
          className="grid gap-3 @xl/main:grid-cols-2 @4xl/main:grid-cols-3"
          onKeyDown={(e) => handleRovingKeyDown(e)}
        >
          {problems.map((g, i) => {
            const active = g.label === chosen;
            return (
              <button
                key={g.label}
                type="button"
                role="radio"
                aria-checked={active}
                tabIndex={active || (!group && i === 0) ? 0 : -1}
                onClick={() => setChosen(g.label ?? null)}
                className={cn(
                  "rounded-2xl border p-4 text-left font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active
                    ? "border-primary bg-primary/15"
                    : "border-border/60 bg-card/60 hover:border-primary/50 hover:bg-primary/5",
                )}
              >
                {g.label}
              </button>
            );
          })}
        </div>
      </Panel>

      {group && (
        <section aria-label={group.label} className="animate-content-in space-y-3">
          {group.hint && <p className="text-sm text-muted-foreground">{group.hint}</p>}
          <ol className="space-y-3">
            {group.tools.map((tool, i) => (
              <li key={tool.id} className="flex items-start gap-3">
                <span
                  aria-hidden
                  className="mt-5 flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/15 text-sm font-semibold text-primary"
                >
                  {i + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <ToolCard tool={tool} />
                </div>
              </li>
            ))}
          </ol>
        </section>
      )}

      {groups
        .filter((g) => g.advanced)
        .map((g) => (
          <details key={g.label} className="surface-inset px-4 py-3">
            <summary className="cursor-pointer text-sm font-medium select-none">{g.label}</summary>
            {g.hint && <p className="mt-1 text-sm text-muted-foreground">{g.hint}</p>}
            <div className="mt-3">
              <ToolGrid group={g} />
            </div>
          </details>
        ))}
    </div>
  );
}
