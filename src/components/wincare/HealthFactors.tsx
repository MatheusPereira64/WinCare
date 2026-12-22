import type { Health } from "@/lib/wincare/health";

import { t } from "@/lib/i18n";

/** Por que a nota é essa: cada problema com os pontos que tirou. */
export function HealthFactors({ health }: { health: Health }) {
  return (
    <div className="space-y-1.5">
      <p className="text-xs text-muted-foreground">
        {health.factors.length
          ? t("O que tirou pontos")
          : t("Nenhum problema encontrado no que foi verificado.")}
      </p>
      {health.factors.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {health.factors.map((f) => (
            <li
              key={f.id}
              className="rounded-full border border-border/70 bg-background/50 px-3 py-1 text-xs"
            >
              {f.title} <strong className="tabular-nums">−{f.points}</strong>
            </li>
          ))}
        </ul>
      )}
      {health.unread.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {t("Não deu para verificar: {items}.", { items: health.unread.join(", ") })}
        </p>
      )}
    </div>
  );
}
