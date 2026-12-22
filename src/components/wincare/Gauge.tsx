/** Meio círculo com um número grande no centro (quanto já foi usado). */
export function Gauge({
  value,
  color,
  main,
  detail,
  label,
}: {
  /** 0 a 100. */
  value: number;
  /** Cor do arco (var(--…)). */
  color: string;
  main: string;
  detail: string;
  /** Frase completa para o leitor de tela. */
  label: string;
}) {
  const r = 86;
  const length = Math.PI * r;
  const used = Math.min(100, Math.max(0, value)) / 100;
  const arc = `M14 100 a${r} ${r} 0 0 1 ${r * 2} 0`;
  return (
    <div className="relative mx-auto w-56 shrink-0" role="img" aria-label={label}>
      <svg viewBox="0 0 200 108" className="w-full" aria-hidden>
        <path
          d={arc}
          fill="none"
          stroke="var(--foreground)"
          strokeOpacity="0.1"
          strokeWidth="15"
          strokeLinecap="round"
        />
        {used > 0 && (
          <path
            d={arc}
            fill="none"
            stroke={color}
            strokeWidth="15"
            strokeLinecap="round"
            strokeDasharray={length}
            strokeDashoffset={length * (1 - used)}
            className="transition-[stroke-dashoffset] duration-700"
          />
        )}
      </svg>
      <div aria-hidden className="absolute inset-x-0 bottom-0 text-center">
        <p className="text-4xl leading-none font-semibold tracking-tight tabular-nums">{main}</p>
        <p className="mt-1.5 text-sm text-muted-foreground">{detail}</p>
      </div>
    </div>
  );
}
