import { cn } from "@/lib/utils";

export interface Segment {
  id: string;
  label: string;
  value: number;
  /** Já formatado: "1,2 GB". */
  text: string;
  /** Classe de fundo (bg-data-1…). A cor segue a parte, não a posição. */
  className: string;
}

/** Cores em ordem fixa: vizinhas se distinguem também para daltônicos. */
export const DATA_FILL = [
  "bg-data-1",
  "bg-data-2",
  "bg-data-3",
  "bg-data-4",
  "bg-data-5",
  "bg-data-6",
] as const;
export const DATA_REST = "bg-muted-foreground/60";

/** Uma barra só, dividida em partes coloridas, com a legenda e os valores. */
export function SegmentBar({
  label,
  segments,
  total,
  className,
}: {
  label: string;
  segments: Segment[];
  /** Tamanho inteiro da barra (o que faltar fica vazio). Sem ele, as partes a preenchem. */
  total?: number;
  className?: string;
}) {
  const sum = segments.reduce((n, s) => n + s.value, 0);
  const whole = Math.max(total ?? sum, sum, 1);
  return (
    <div className={cn("space-y-3", className)}>
      <div
        aria-hidden
        className="flex h-6 w-full gap-0.5 overflow-hidden rounded-lg bg-foreground/10"
      >
        {segments.map((s) => (
          <div
            key={s.id}
            title={`${s.label}: ${s.text}`}
            className={cn(
              "h-full min-w-1 transition-[width] duration-500 hover:brightness-110",
              s.className,
            )}
            style={{ width: `${(s.value / whole) * 100}%` }}
          />
        ))}
      </div>
      <ul aria-label={label} className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
        {segments.map((s) => (
          <li key={s.id} className="flex items-center gap-2">
            <span aria-hidden className={cn("size-2.5 shrink-0 rounded-[3px]", s.className)} />
            <span className="text-muted-foreground">{s.label}</span>
            <span className="font-medium tabular-nums">{s.text}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
