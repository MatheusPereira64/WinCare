import { createFileRoute, Link } from "@tanstack/react-router";
import { ChevronRight, Star, Wrench } from "lucide-react";

import { DiagnosticReportCard } from "@/components/wincare/DiagnosticReport";
import { PageHeader } from "@/components/wincare/PageHeader";
import { SymptomDiagnosis } from "@/components/wincare/SymptomDiagnosis";
import { ToolCard } from "@/components/wincare/ToolCard";
import { useTarget } from "@/lib/wincare/appSearch";
import { TOOL_PAGE_GROUPS } from "@/lib/wincare/navigation";
import { useStore } from "@/lib/wincare/store";
import { getTool, TOOLS } from "@/lib/wincare/tools";
import { useDisks, useSystemInfo } from "@/lib/wincare/useSystem";

import { t } from "@/lib/i18n";
export const Route = createFileRoute("/ferramentas")({
  head: () => ({
    meta: [
      { title: t("Ferramentas do Windows | WinCare") },
      {
        name: "description",
        content: t("Reparo do Windows, internet, proteção, desempenho e rotinas automáticas."),
      },
    ],
  }),
  component: ToolsPage,
});

function ToolsPage() {
  const info = useSystemInfo(8000);
  const disks = useDisks();
  const { tool: foundId } = useTarget();
  const found = foundId ? getTool(foundId) : undefined;
  const favorites = useStore((s) => s.favorites);
  const favoriteTools = TOOLS.filter((tool) => favorites.includes(tool.id));

  return (
    <div className="space-y-6">
      <PageHeader
        icon={Wrench}
        title={t("Ferramentas")}
        subtitle={t("Para quando algo específico não está funcionando.")}
      />

      {found && (
        <section aria-labelledby="found-title" className="animate-content-in space-y-2.5">
          <h2 id="found-title" className="text-sm font-medium text-muted-foreground">
            {t("Você procurou por")}
          </h2>
          <ToolCard key={found.id} tool={found} />
        </section>
      )}

      <SymptomDiagnosis info={info} />

      <nav aria-label={t("Ferramentas")} className="space-y-6">
        {TOOL_PAGE_GROUPS.map((group, i) => (
          <section key={group.label} aria-labelledby={`tool-group-${i}`} className="space-y-2.5">
            <h2 id={`tool-group-${i}`} className="text-sm font-medium text-muted-foreground">
              {group.label}
            </h2>
            <ul className="grid gap-3 @xl/main:grid-cols-2">
              {group.pages.map((page) => (
                <li key={page.url}>
                  <Link
                    to={page.url}
                    className="surface-inset flex h-full items-center gap-4 p-5 transition-colors hover:border-primary/50 hover:bg-primary/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                  >
                    <page.icon aria-hidden className="size-6 shrink-0 text-primary" />
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold">{page.title}</span>
                      <span className="block text-sm text-muted-foreground">{page.hint}</span>
                    </span>
                    <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </nav>

      {favoriteTools.length > 0 && (
        <section className="space-y-4" aria-labelledby="favorites-title">
          <h2 id="favorites-title" className="flex items-center gap-2 text-lg font-semibold">
            <Star className="size-4 text-warning" aria-hidden /> {t("Favoritos")}
          </h2>
          <div className="grid gap-4 @4xl/main:grid-cols-2">
            {favoriteTools.map((tool) => (
              <ToolCard key={tool.id} tool={tool} />
            ))}
          </div>
        </section>
      )}

      <DiagnosticReportCard system={info} disks={disks} />
    </div>
  );
}
