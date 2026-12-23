import { useId, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

import {
  healthAreaLabel,
  healthyAreas,
  type Health,
  type HealthFactor,
} from "@/lib/wincare/health";
import { TONE_FILL } from "@/lib/wincare/tone";
import { cn } from "@/lib/utils";
import { healthTone } from "./HealthRing";
import { RecommendationActionButton, RecommendationIcon } from "./Recommendations";

import { t, tn } from "@/lib/i18n";

const LOST_FILL = {
  critical: "bg-destructive/45 hover:bg-destructive/70",
  warning: "bg-warning/45 hover:bg-warning/70",
  tip: "bg-primary/45 hover:bg-primary/70",
} as const;

/**
 * Por que a nota é essa (abre a pedido): os 100 pontos numa barra e cada
 * problema clicável, com o conselho, a nota que volta e o botão que resolve.
 */
export function HealthFactors({ health }: { health: Health }) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const panelId = useId();
  const { factors, score, unread } = health;
  if (!factors.length && !unread.length) return null;

  const lost = 100 - score;
  const fine = healthyAreas(health);
  const toggle = (id: string) => setSelected((now) => (now === id ? null : id));

  return (
    <div className="space-y-4 border-t border-foreground/10 pt-4">
      {factors.length > 0 && (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={() => setOpen((v) => !v)}
          className="flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-foreground/5"
        >
          <span className="font-medium">{t("Por que {score}?", { score })}</span>
          <span className="text-sm text-muted-foreground">
            {tn(lost, "{n} ponto perdido", "{n} pontos perdidos")}
          </span>
          <ChevronDown
            aria-hidden
            className={cn(
              "ml-auto size-4 text-muted-foreground transition-transform",
              open && "rotate-180",
            )}
          />
        </button>
      )}

      {open && factors.length > 0 && (
        <div id={panelId} className="animate-content-in space-y-4">
          {/* Atalho do mouse: teclado e Narrador usam a lista logo abaixo. */}
          <div aria-hidden className="flex h-7 gap-0.5 overflow-hidden rounded-lg">
            <div
              className={cn(
                "flex min-w-0 items-center overflow-hidden px-3 text-sm font-semibold text-background tabular-nums",
                score === 0 && "hidden",
                TONE_FILL[healthTone(score)],
              )}
              style={{ flex: `${score} 1 0` }}
            >
              {score >= 10 && score}
            </div>
            {factors.map((f) => (
              <div
                key={f.id}
                data-factor={f.id}
                title={`${f.title}: −${f.points}`}
                onClick={() => toggle(f.id)}
                className={cn(
                  "min-w-2 cursor-pointer transition-colors",
                  selected === f.id ? "bg-success" : LOST_FILL[f.severity],
                )}
                style={{ flex: `${f.points} 1 0` }}
              />
            ))}
          </div>

          <ul aria-label={t("O que tirou pontos")} className="space-y-2">
            {factors.map((f) => (
              <FactorRow
                key={f.id}
                factor={f}
                score={score}
                open={selected === f.id}
                onToggle={() => toggle(f.id)}
              />
            ))}
          </ul>

          {fine.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-2 text-sm text-muted-foreground">
              <span>{t("Sem pontos perdidos:")}</span>
              {fine.map((area) => (
                <span key={area} className="flex items-center gap-1.5">
                  <Check aria-hidden className="size-4 text-success" />
                  {healthAreaLabel(area)}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {unread.length > 0 && (
        <p className="px-2 text-sm text-muted-foreground">
          {t("Não deu para verificar: {items}.", {
            items: unread.map(healthAreaLabel).join(", "),
          })}
        </p>
      )}
    </div>
  );
}

function FactorRow({
  factor,
  score,
  open,
  onToggle,
}: {
  factor: HealthFactor;
  score: number;
  open: boolean;
  onToggle: () => void;
}) {
  const id = useId();
  return (
    <li className="overflow-hidden rounded-xl border border-border/70 bg-background/50">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={onToggle}
        className="flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-foreground/5 focus-visible:-outline-offset-2"
      >
        <RecommendationIcon rec={factor} size="sm" />
        <span className="min-w-0 flex-1 text-sm font-medium">{factor.title}</span>
        <span className="text-sm font-semibold tabular-nums">−{factor.points}</span>
        <ChevronDown
          aria-hidden
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-180",
          )}
        />
      </button>
      {open && (
        <div
          id={id}
          className="animate-content-in flex flex-wrap items-end justify-between gap-3 px-3 pt-2 pb-3 @md/main:pl-14"
        >
          <div className="min-w-0 flex-1 basis-64 space-y-1 text-sm">
            <p className="text-muted-foreground">{factor.detail}</p>
            {factor.after > score && (
              <p className="font-medium text-success">
                {t("Resolvendo isto, a nota pode ir de {score} para {after}.", {
                  score,
                  after: factor.after,
                })}
              </p>
            )}
          </div>
          <RecommendationActionButton rec={factor} />
        </div>
      )}
    </li>
  );
}
