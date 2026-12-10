import { Skeleton } from "@/components/ui/skeleton";
import { t } from "@/lib/i18n";
export function HealthRing({
  value,
  size = 160,
  loading,
}: {
  value: number;
  size?: number;
  loading?: boolean;
}) {
  const stroke = 11;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const clamped = Math.min(100, Math.max(0, value));
  const offset = loading ? c : c - (clamped / 100) * c;
  const tone =
    clamped >= 80 ? "var(--success)" : clamped >= 55 ? "var(--warning)" : "var(--destructive)";
  const gradientId = "wincare-health-gradient";

  return (
    <div
      className="relative"
      style={{ width: size, height: size }}
      role="img"
      aria-label={
        loading
          ? t("Saúde geral: carregando")
          : t("Saúde geral: {clamped}%", { clamped: Math.round(clamped) })
      }
    >
      <svg width={size} height={size} className="-rotate-90 overflow-visible" aria-hidden>
        <defs>
          <linearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={tone} />
            <stop offset="100%" stopColor="var(--primary-glow)" />
          </linearGradient>
        </defs>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--muted)"
          strokeOpacity={0.55}
          strokeWidth={stroke}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={`url(#${gradientId})`}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={offset}
          style={{
            transition: "stroke-dashoffset 700ms cubic-bezier(0.22,1,0.36,1)",
            filter: `drop-shadow(0 0 10px color-mix(in oklab, ${tone} 55%, transparent))`,
          }}
        />
      </svg>
      {loading && (
        // Brilho no próprio anel enquanto a 1ª leitura não chega.
        <Skeleton
          aria-hidden
          className="absolute inset-0 rounded-full"
          style={{
            mask: `radial-gradient(circle closest-side, transparent ${((r - stroke / 2) / (size / 2)) * 100}%, #000 ${((r - stroke / 2) / (size / 2)) * 100 + 0.5}%)`,
          }}
        />
      )}
      <div className="absolute inset-0 flex flex-col items-center justify-center" aria-hidden>
        {loading ? (
          <span className="flex h-10 items-center">
            <Skeleton className="h-8 w-16 rounded-lg" />
          </span>
        ) : (
          <span className="animate-content-in text-4xl font-semibold tracking-tight tabular-nums">
            {Math.round(clamped)}
            <span className="text-xl text-muted-foreground">%</span>
          </span>
        )}
        <span className="text-xs text-muted-foreground">{t("Saúde geral")}</span>
      </div>
    </div>
  );
}
