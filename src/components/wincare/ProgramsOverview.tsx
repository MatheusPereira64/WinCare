import { Skeleton } from "@/components/ui/skeleton";
import { formatBytes } from "@/lib/wincare/report";
import type { InstalledProgram } from "@/lib/wincare/types";
import { Panel } from "./Panel";
import { DATA_FILL, DATA_REST, SegmentBar, type Segment } from "./SegmentBar";

import { t, tn } from "@/lib/i18n";
const TOP = 5;

/** Os maiores, um por cor, e o resto junto. */
function toSegments(programs: InstalledProgram[]): Segment[] {
  const sized = programs.filter((p) => p.sizeBytes > 0).sort((a, b) => b.sizeBytes - a.sizeBytes);
  const rest = sized.slice(TOP).reduce((n, p) => n + p.sizeBytes, 0);
  const top = sized.slice(0, TOP).map((p, i) => ({
    id: p.id,
    label: p.name,
    value: p.sizeBytes,
    text: formatBytes(p.sizeBytes),
    className: DATA_FILL[i] as string,
  }));
  return rest > 0
    ? [
        ...top,
        {
          id: "other",
          label: t("Outros"),
          value: rest,
          text: formatBytes(rest),
          className: DATA_REST,
        },
      ]
    : top;
}

/** Três números e os programas que mais ocupam espaço. */
export function ProgramsOverview({
  programs,
  idle,
}: {
  /** null: ainda lendo. */
  programs: InstalledProgram[] | null;
  idle: InstalledProgram[];
}) {
  const total = programs?.reduce((n, p) => n + p.sizeBytes, 0) ?? 0;
  const idleBytes = idle.reduce((n, p) => n + p.sizeBytes, 0);
  const segments = programs ? toSegments(programs) : [];
  return (
    <Panel className="gap-6 bg-tint-data-2 bg-none @2xl/main:p-8">
      <dl className="grid gap-6 @lg/main:grid-cols-3">
        <Stat
          label={t("Programas instalados")}
          value={programs && String(programs.length)}
          detail={t("sem contar os da Microsoft Store")}
        />
        <Stat
          label={t("Ocupam no disco")}
          value={programs && formatBytes(total)}
          detail={t("pelo tamanho que eles informam")}
        />
        <Stat
          label={t("Sem uso há 3 meses")}
          value={programs && String(idle.length)}
          detail={
            idleBytes > 0
              ? t("{size} para ganhar", { size: formatBytes(idleBytes) })
              : tn(idle.length, "programa parado", "programas parados")
          }
        />
      </dl>
      {segments.length > 1 && <SegmentBar label={t("Os que mais ocupam")} segments={segments} />}
    </Panel>
  );
}

function Stat({ label, value, detail }: { label: string; value: string | null; detail: string }) {
  return (
    <div>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      {value === null ? (
        <dd>
          <Skeleton className="mt-2 h-10 w-24 rounded-xl" />
        </dd>
      ) : (
        <>
          <dd className="mt-1 text-4xl font-semibold tracking-tight tabular-nums @3xl/main:text-5xl">
            {value}
          </dd>
          <dd className="mt-1 text-sm text-muted-foreground">{detail}</dd>
        </>
      )}
    </div>
  );
}
