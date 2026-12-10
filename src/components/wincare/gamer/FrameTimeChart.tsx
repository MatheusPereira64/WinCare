import { t } from "@/lib/i18n";
import { formatDecimal } from "@/lib/wincare/format";

/**
 * Tempo de cada quadro (ms), do mais antigo ao mais novo. Linha reta = jogo
 * liso; picos = engasgos. A linha tracejada é o tempo de um quadro na taxa do
 * monitor (abaixo dela, a tela já mostra tudo o que o jogo desenha).
 */
export function FrameTimeChart({
  values,
  refreshHz,
  className = "",
}: {
  values: number[];
  refreshHz?: number | null;
  className?: string;
}) {
  if (values.length < 2) {
    return <div className={`h-28 ${className}`} aria-hidden />;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const p99 = sorted[Math.max(0, Math.ceil(sorted.length * 0.99) - 1)];
  const worst = sorted[sorted.length - 1];
  const target = refreshHz ? 1000 / refreshHz : null;
  // Escala: cabe o pior quadro sem achatar o resto (picos enormes ficam cortados).
  const top = Math.max(Math.min(worst, p99 * 3), (target ?? 0) * 1.4, 8);
  const y = (ms: number) => 100 - (Math.min(ms, top) / top) * 100;
  const step = 100 / (values.length - 1);
  const line = values.map((ms, i) => `${(i * step).toFixed(2)},${y(ms).toFixed(2)}`).join(" ");
  const avg = values.reduce((a, b) => a + b, 0) / values.length;
  const label = t(
    "Tempo de quadro dos últimos {n} quadros: média de {avg} ms, 99% abaixo de {p99} ms, pior de {worst} ms",
    {
      n: values.length,
      avg: formatDecimal(avg, 1),
      p99: formatDecimal(p99, 1),
      worst: formatDecimal(worst, 1),
    },
  );
  return (
    <figure className={className}>
      <svg
        role="img"
        aria-label={label}
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className="h-28 w-full overflow-visible"
      >
        {target && target < top && (
          <line
            x1="0"
            x2="100"
            y1={y(target)}
            y2={y(target)}
            className="stroke-muted-foreground/50"
            strokeDasharray="2 2"
            vectorEffect="non-scaling-stroke"
          />
        )}
        <polyline points={`0,100 ${line} 100,100`} className="fill-primary/10 stroke-none" />
        <polyline
          points={line}
          fill="none"
          className="stroke-primary"
          strokeWidth="1.5"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <figcaption className="mt-1 flex flex-wrap justify-between gap-x-4 text-xs text-muted-foreground">
        <span>{t("Tempo de quadro (ms): mais baixo e mais reto é melhor")}</span>
        {target && (
          <span>
            {t("Tracejado: {ms} ms ({hz} Hz)", {
              ms: formatDecimal(target, 1),
              hz: refreshHz ?? 0,
            })}
          </span>
        )}
      </figcaption>
    </figure>
  );
}
