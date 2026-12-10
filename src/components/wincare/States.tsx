import type { ComponentType, ReactNode } from "react";
import { CircleAlert, Loader2, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { Resource } from "@/lib/wincare/useResource";
import { useRevealOnArrival } from "@/lib/wincare/useRevealOnArrival";
import type { Tone } from "@/lib/wincare/tone";
import { IconChip } from "./IconChip";

import { t } from "@/lib/i18n";
/*
 * Estados padrão de conteúdo (docs/design-system.md → "Estados"):
 *   carregando → LoadingState (esqueleto com brilho no formato do conteúdo + frase curta)
 *   chegou     → Reveal / ResourceView (entrada suave, só se estava carregando)
 *   erro       → ErrorState  (o que falhou + "Tentar novamente")
 *   vazio      → EmptyState  (o que não há + o que fazer)
 * ResourceView aplica a regra a partir de um useResource.
 */

/** Linha de lista: ícone, título + detalhe e um selo à direita. */
function SkeletonRow({ index }: { index: number }) {
  const delay = index * 90;
  return (
    <div className="flex h-14 items-center gap-3 rounded-xl border border-border/40 bg-card/40 px-3">
      <Skeleton delay={delay} className="size-8 shrink-0 rounded-lg" />
      <div className="min-w-0 flex-1 space-y-1.5">
        <Skeleton
          delay={delay}
          className="h-3 rounded-full"
          style={{ width: `${62 - (index % 3) * 12}%` }}
        />
        <Skeleton
          delay={delay}
          className="h-2.5 rounded-full"
          style={{ width: `${38 - (index % 2) * 10}%` }}
        />
      </div>
      <Skeleton delay={delay} className="h-6 w-16 shrink-0 rounded-full" />
    </div>
  );
}

/** Card: título, duas linhas de texto e uma faixa de conteúdo embaixo. */
function SkeletonCard({ index, className }: { index: number; className?: string }) {
  const delay = index * 120;
  return (
    <div
      className={cn(
        "flex flex-col gap-3 rounded-2xl border border-border/40 bg-card/40 p-4",
        className,
      )}
    >
      <div className="flex items-center gap-3">
        <Skeleton delay={delay} className="size-9 shrink-0 rounded-xl" />
        <Skeleton delay={delay} className="h-3.5 w-2/5 rounded-full" />
      </div>
      <Skeleton delay={delay} className="h-2.5 w-4/5 rounded-full" />
      <Skeleton delay={delay} className="h-2.5 w-3/5 rounded-full" />
      <Skeleton delay={delay} className="mt-auto h-8 w-full rounded-lg" />
    </div>
  );
}

/** Alturas fixas das barras do esqueleto de gráfico (sem aleatório: nada muda a cada render). */
const CHART_BARS = [38, 52, 44, 66, 58, 74, 49, 63, 81, 57, 69, 46];

/**
 * Esqueleto de gráfico com a mesma altura do gráfico final (sem pulo ao chegar).
 * `bars`: colunas; `ring`: anel (rosca/radial).
 */
export function ChartSkeleton({
  height,
  shape = "bars",
  className,
}: {
  height: number;
  shape?: "bars" | "ring";
  className?: string;
}) {
  if (shape === "ring") {
    const size = Math.round(height * 0.78);
    return (
      <div
        aria-hidden
        className={cn("flex items-center justify-center", className)}
        style={{ height }}
      >
        <div className="relative" style={{ width: size, height: size }}>
          {/* Máscara recorta o meio: vira anel sem depender da cor do fundo. */}
          <Skeleton
            className="absolute inset-0 rounded-full"
            style={{ mask: "radial-gradient(circle closest-side, transparent 62%, #000 63%)" }}
          />
        </div>
      </div>
    );
  }
  return (
    <div
      aria-hidden
      className={cn("flex items-end gap-2 rounded-xl px-2 pb-2", className)}
      style={{ height }}
    >
      {CHART_BARS.map((h, i) => (
        <Skeleton
          key={i}
          delay={i * 60}
          className="min-w-0 flex-1 rounded-t-md rounded-b-sm"
          style={{ height: `${h}%` }}
        />
      ))}
    </div>
  );
}

const SKELETON = {
  list: (rows: number) => (
    <div className="space-y-2">
      {Array.from({ length: rows }, (_, i) => (
        <SkeletonRow key={i} index={i} />
      ))}
    </div>
  ),
  cards: (rows: number) => (
    <div className="grid gap-4 @4xl/main:grid-cols-2">
      {Array.from({ length: rows }, (_, i) => (
        <SkeletonCard key={i} index={i} className="h-48" />
      ))}
    </div>
  ),
  block: () => (
    <div className="flex h-28 w-full flex-col justify-center gap-2.5 rounded-2xl border border-border/40 bg-card/40 px-5">
      <Skeleton className="h-3.5 w-1/3 rounded-full" />
      <Skeleton delay={90} className="h-2.5 w-3/4 rounded-full" />
      <Skeleton delay={180} className="h-2.5 w-1/2 rounded-full" />
    </div>
  ),
  chart: () => <ChartSkeleton height={176} />,
};

/**
 * Conteúdo ainda sem dados. Mostra o formato do que vem (sem "pulo" ao chegar)
 * e diz o que está acontecendo; o Narrador anuncia a frase uma vez.
 * Aparece com um atraso curto (animate-loading-in): leitura rápida não pisca.
 */
export function LoadingState({
  label,
  variant = "list",
  rows = 3,
  className,
}: {
  /** O que está sendo feito, terminando em "…" ("Lendo programas instalados…"). */
  label: string;
  variant?: keyof typeof SKELETON;
  rows?: number;
  className?: string;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className={cn("animate-loading-in space-y-2", className)}
    >
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 aria-hidden className="size-3.5 shrink-0 animate-spin" />
        {label}
      </p>
      <div aria-hidden>{SKELETON[variant](rows)}</div>
    </div>
  );
}

/** Envolve o conteúdo que chegou: esmaece e sobe 6px (sem animação se "reduzir animações"). */
export function Reveal({
  children,
  active = true,
  className,
}: {
  children: ReactNode;
  /** false: só a div, sem animação (ex.: dados já estavam na tela). */
  active?: boolean;
  className?: string;
}) {
  return <div className={cn(active && "animate-content-in", className)}>{children}</div>;
}

/** Falha ao carregar algo que ainda não tinha dados na tela. */
export function ErrorState({
  title = t("Não foi possível carregar"),
  description,
  onRetry,
  retrying,
  secondaryAction,
  size = "md",
  className,
}: {
  title?: string;
  description?: ReactNode;
  onRetry?: () => void;
  retrying?: boolean;
  /** Outra saída além de tentar de novo (ex.: "Ir para o início"). */
  secondaryAction?: ReactNode;
  size?: "sm" | "md";
  className?: string;
}) {
  return (
    <div
      role="alert"
      className={cn(
        "flex flex-col items-center gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 text-center",
        size === "sm" ? "px-4 py-5" : "px-6 py-10",
        className,
      )}
    >
      <IconChip icon={CircleAlert} tone="danger" size={size === "sm" ? "sm" : "md"} />
      <div>
        <p className="font-medium">{title}</p>
        {description && (
          <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">{description}</p>
        )}
      </div>
      {(onRetry || secondaryAction) && (
        <div className="flex flex-wrap justify-center gap-2">
          {onRetry && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={onRetry}
              disabled={retrying}
            >
              {retrying ? <Loader2 className="animate-spin" /> : <RefreshCw />}
              {t("Tentar novamente")}
            </Button>
          )}
          {secondaryAction}
        </div>
      )}
    </div>
  );
}

/** Nada para mostrar: diz o que não há e, se fizer sentido, o que fazer. */
export function EmptyState({
  icon,
  title,
  description,
  action,
  tone = "neutral",
  size = "md",
  className,
}: {
  icon: ComponentType<{ className?: string }>;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  /** "success" para estados positivos ("Nada pendente"). */
  tone?: Tone;
  /** sm: dentro de cards, sem borda tracejada. */
  size?: "sm" | "md";
  className?: string;
}) {
  if (size === "sm") {
    return (
      <div className={cn("flex items-center gap-3 py-2", className)}>
        <IconChip icon={icon} tone={tone} />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{title}</p>
          {description && <p className="text-xs text-muted-foreground">{description}</p>}
        </div>
        {action}
      </div>
    );
  }
  return (
    <div
      className={cn(
        "flex flex-col items-center gap-3 rounded-2xl border border-dashed border-border px-6 py-10 text-center",
        className,
      )}
    >
      <IconChip icon={icon} tone={tone} size="lg" />
      <div>
        <p className="font-medium">{title}</p>
        {description && (
          <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">{description}</p>
        )}
      </div>
      {action}
    </div>
  );
}

/**
 * Aplica a regra de estados a um recurso carregado com useResource:
 * sem dados → LoadingState; falhou sem dados → ErrorState com "Tentar novamente";
 * dados vazios → `empty`; senão o conteúdo. Atualizando com dados na tela, o
 * conteúdo continua visível (marcado com aria-busy) e só o botão gira.
 */
export function ResourceView<T>({
  resource,
  loading,
  errorTitle,
  isEmpty,
  empty,
  children,
}: {
  resource: Resource<T>;
  loading: ReactNode;
  errorTitle: string;
  isEmpty?: (data: T) => boolean;
  empty?: ReactNode;
  children: (data: T) => ReactNode;
}) {
  const { status, data, error, reload, refreshing } = resource;
  const reveal = useRevealOnArrival(data === undefined);
  if (status === "loading" || (data === undefined && status !== "error")) return <>{loading}</>;
  if (status === "error" || data === undefined) {
    return (
      <ErrorState
        title={errorTitle}
        description={error ?? undefined}
        onRetry={() => void reload()}
        retrying={refreshing}
      />
    );
  }
  if (isEmpty?.(data) && empty) return <>{empty}</>;
  return (
    <div aria-busy={refreshing || undefined} className={reveal ? "animate-content-in" : undefined}>
      {children(data)}
    </div>
  );
}
