import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ListChecks, ShieldCheck } from "lucide-react";

import { Button } from "@/components/ui/button";
import { mergeProblems, usePcCheck } from "@/lib/wincare/pcCheck";
import type { SystemInfo } from "@/lib/wincare/types";
import type { SlowCause } from "@/lib/wincare/slowCheck";
import { useRecommendations } from "@/lib/wincare/useRecommendations";
import { focusHeading, HiddenRecommendations, RecommendationItem } from "./Recommendations";
import { Panel, PanelHeader } from "./Panel";
import { SlowCauseItem, slowSummaryText, useSlowCauseActions } from "./SlowCauses";
import { EmptyState, LoadingState } from "./States";

import { t } from "@/lib/i18n";
const FIRST = 3;
const NO_CAUSES: SlowCause[] = [];

/**
 * Início: o que resolver, do mais grave para o menos grave. Junta o que dura
 * (recomendações) com o que pesa agora (última verificação). Mostra 3 e o
 * resto a pedido.
 */
export function ProblemsPanel({ info }: { info: SystemInfo }) {
  const { active, hidden, loading } = useRecommendations(info);
  const check = usePcCheck();
  const causes = check.slow?.ok ? check.slow.causes : NO_CAUSES;
  const problems = useMemo(() => mergeProblems(active, causes), [active, causes]);
  const { done, renderAction, modal } = useSlowCauseActions(causes);
  const [all, setAll] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const shown = all ? problems : problems.slice(0, FIRST);

  // Pedido de foco (fim da introdução, bandeja): leva o teclado/Narrador à lista.
  useEffect(() => {
    if (!check.focusRequest) return;
    const timer = window.setTimeout(() => {
      panelRef.current?.scrollIntoView({ block: "nearest" });
      focusHeading(headingId);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [check.focusRequest, headingId]);

  return (
    <Panel ref={panelRef} aria-labelledby={headingId} role="region" data-wincare-problems>
      <PanelHeader
        icon={ListChecks}
        size="sm"
        titleId={headingId}
        title={t("O que resolver")}
        description={t("Do mais importante para o menos importante.")}
      />

      {loading ? (
        <LoadingState label={t("Analisando o computador…")} rows={2} />
      ) : shown.length === 0 ? (
        <EmptyState
          size="sm"
          tone="success"
          icon={ShieldCheck}
          title={t("Nada pendente")}
          description={t(
            "Nas medições atuais, espaço, proteção, memória e inicialização estão dentro do esperado.",
          )}
        />
      ) : (
        <ul className="divide-y divide-border/60" aria-labelledby={headingId}>
          {shown.map((p) =>
            p.kind === "recommendation" ? (
              <RecommendationItem
                key={p.id}
                rec={p.rec}
                onGone={(next) => (next ? next.focus() : focusHeading(headingId))}
              />
            ) : (
              <SlowCauseItem
                key={p.id}
                cause={p.cause}
                done={done.has(p.cause.id)}
                action={renderAction(p.cause)}
              />
            ),
          )}
        </ul>
      )}

      {problems.length > FIRST && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="w-fit rounded-full"
          aria-expanded={all}
          onClick={() => setAll((v) => !v)}
        >
          {all ? t("Mostrar menos") : t("Ver todos ({n})", { n: problems.length })}
        </Button>
      )}

      {check.slow?.ok && check.slow.summary && (
        <div className="space-y-1 text-sm text-muted-foreground">
          {causes.length === 0 && <p>{t("Nada deixando o PC lento agora.")}</p>}
          <details>
            <summary className="w-fit cursor-pointer select-none">
              {t("Números da verificação")}
            </summary>
            <p className="mt-1 text-xs">
              {t("Medido por {durationSec} s: {summaryText}.", {
                durationSec: Math.round(check.slow.summary.durationSec),
                summaryText: slowSummaryText(check.slow.summary),
              })}
            </p>
          </details>
        </div>
      )}

      {hidden.length > 0 && <HiddenRecommendations items={hidden} />}
      {modal}
    </Panel>
  );
}
