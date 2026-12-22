import type { Health } from "@/lib/wincare/health";

import { t } from "@/lib/i18n";

/** Por que a nota é essa: cada problema com os pontos que tirou (abre a pedido). */
export function HealthFactors({ health }: { health: Health }) {
  if (!health.factors.length && !health.unread.length) return null;
  return (
    <div className="space-y-2 text-sm text-muted-foreground">
      {health.factors.length > 0 && (
        <details>
          <summary className="w-fit cursor-pointer select-none">
            {t("Por que {score}?", { score: health.score })}
          </summary>
          <ul className="mt-2 flex flex-wrap gap-2">
            {health.factors.map((f) => (
              <li
                key={f.id}
                className="rounded-full border border-border/70 bg-background/50 px-3 py-1 text-xs text-foreground"
              >
                {f.title} <strong className="tabular-nums">−{f.points}</strong>
              </li>
            ))}
          </ul>
        </details>
      )}
      {health.unread.length > 0 && (
        <p>{t("Não deu para verificar: {items}.", { items: health.unread.join(", ") })}</p>
      )}
    </div>
  );
}
