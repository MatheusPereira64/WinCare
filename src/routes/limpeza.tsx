import { createFileRoute } from "@tanstack/react-router";
import { Brush } from "lucide-react";
import { BrowserCleaner } from "@/components/wincare/BrowserCleaner";
import { ForgottenFiles } from "@/components/wincare/ForgottenFiles";
import { MemoryOptimizerCard } from "@/components/wincare/MemoryOptimizerCard";
import { ToolSection } from "@/components/wincare/ToolSection";
import type { ToolCategory } from "@/lib/wincare/types";

import { t } from "@/lib/i18n";
const CLEANUP_CATEGORIES: ToolCategory[] = ["cleanup"];

function LimpezaPage() {
  return (
    <ToolSection
      title={t("Limpeza")}
      icon={Brush}
      subtitle={t("Libere espaço revisando o que será apagado em navegadores, apps e no sistema.")}
      categories={CLEANUP_CATEGORIES}
      leading={
        <>
          <MemoryOptimizerCard />
          <BrowserCleaner />
          <ForgottenFiles />
        </>
      }
    />
  );
}

export const Route = createFileRoute("/limpeza")({
  head: () => ({
    meta: [
      { title: t("Limpeza de arquivos temporários | WinCare") },
      {
        name: "description",
        content: t(
          "Limpe navegadores e apps com prévia dos arquivos, pastas Temp, Prefetch e o cache do Windows.",
        ),
      },
      { property: "og:title", content: t("Limpeza de arquivos temporários | WinCare") },
      {
        property: "og:description",
        content: t("Libere espaço removendo temporários, Prefetch e caches do Windows."),
      },
    ],
  }),
  component: LimpezaPage,
});
