import { useEffect } from "react";
import { ScanSearch } from "lucide-react";

import { Skeleton } from "@/components/ui/skeleton";
import { useCountUp } from "@/lib/wincare/useCountUp";

import { t } from "@/lib/i18n";

/** Última nota mostrada: voltar ao Início não repete a animação. */
let lastShown = 0;

/** A cor da nota é a mesma do painel do Início. */
export function healthTone(score: number) {
  return score >= 80 ? "success" : score >= 55 ? "warning" : "danger";
}

const STROKE_COLOR = {
  success: "var(--success)",
  warning: "var(--warning)",
  danger: "var(--destructive)",
} as const;

export function HealthRing({
  value,
  size = 184,
  loading,
  busy,
}: {
  value: number;
  size?: number;
  loading?: boolean;
  /** Verificando o PC: o anel gira e a nota some até o resultado. */
  busy?: boolean;
}) {
  const stroke = 14;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const clamped = Math.min(100, Math.max(0, value));
  const hidden = loading || busy;
  const shown = useCountUp(hidden ? 0 : clamped, hidden ? 0 : lastShown);
  const inner = ((r - stroke / 2) / (size / 2)) * 100;

  useEffect(() => {
    lastShown = hidden ? 0 : clamped;
  }, [hidden, clamped]);

  return (
    <div
      className="relative shrink-0"
      style={{ width: size, height: size }}
      role="img"
      aria-label={
        busy
          ? t("Saúde geral: verificando")
          : loading
            ? t("Saúde geral: carregando")
            : t("Saúde geral: {clamped}%", { clamped: Math.round(clamped) })
      }
    >
      <svg
        width={size}
        height={size}
        className={busy ? "animate-ring-spin" : undefined}
        aria-hidden
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--foreground)"
          strokeOpacity={0.1}
          strokeWidth={stroke}
        />
        {!loading && (busy || shown > 0) && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={busy ? "var(--primary)" : STROKE_COLOR[healthTone(clamped)]}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={c}
            strokeDashoffset={c * (1 - (busy ? 28 : shown) / 100)}
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
          />
        )}
      </svg>
      {loading && !busy && (
        // Brilho no próprio anel enquanto a 1ª leitura não chega.
        <Skeleton
          aria-hidden
          className="absolute inset-0 rounded-full"
          style={{
            mask: `radial-gradient(circle closest-side, transparent ${inner}%, #000 ${inner + 0.5}%)`,
          }}
        />
      )}
      <div className="absolute inset-0 flex flex-col items-center justify-center" aria-hidden>
        {busy ? (
          <ScanSearch className="size-10 text-primary" />
        ) : loading ? (
          <span className="flex h-14 items-center">
            <Skeleton className="h-10 w-20 rounded-lg" />
          </span>
        ) : (
          <span className="text-6xl leading-none font-semibold tracking-tight tabular-nums">
            {Math.round(shown)}
          </span>
        )}
        <span className="mt-1.5 text-sm text-muted-foreground">
          {busy ? t("Verificando…") : t("Saúde do PC")}
        </span>
      </div>
    </div>
  );
}
