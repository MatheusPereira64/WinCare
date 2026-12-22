import { createFileRoute, Link } from "@tanstack/react-router";
import { ChevronRight, Star, Wrench } from "lucide-react";

import { DiagnosticReportCard } from "@/components/wincare/DiagnosticReport";
import { IconChip } from "@/components/wincare/IconChip";
import { PageHeader } from "@/components/wincare/PageHeader";
import { SymptomDiagnosis } from "@/components/wincare/SymptomDiagnosis";
import { ToolCard } from "@/components/wincare/ToolCard";
import { TOOL_PAGES } from "@/lib/wincare/navigation";
import { useStore } from "@/lib/wincare/store";
import { TOOLS } from "@/lib/wincare/tools";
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
  const favorites = useStore((s) => s.favorites);
  const favoriteTools = TOOLS.filter((tool) => favorites.includes(tool.id));

  return (
    <div className="space-y-6">
      <PageHeader
        icon={Wrench}
        title={t("Ferramentas")}
        subtitle={t("Para quando algo específico não está funcionando.")}
      />

      <nav aria-label={t("Ferramentas")}>
        <ul className="grid gap-3 @xl/main:grid-cols-2 @5xl/main:grid-cols-3">
          {TOOL_PAGES.map((page) => (
            <li key={page.url}>
              <Link
                to={page.url}
                className="surface-inset flex h-full items-center gap-3 p-4 transition-colors hover:border-primary/40 hover:bg-primary/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
              >
                <IconChip icon={page.icon} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{page.title}</span>
                  <span className="block text-xs text-muted-foreground">{page.hint}</span>
                </span>
                <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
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

      <SymptomDiagnosis info={info} />

      <DiagnosticReportCard system={info} disks={disks} />
    </div>
  );
}
