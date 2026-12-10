import { useState } from "react";
import { Radio } from "lucide-react";

import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { gamerPing, pingTone, type PingResult } from "@/lib/wincare/gamer";
import { TONE_TEXT } from "@/lib/wincare/tone";
import { Panel, PanelHeader } from "../Panel";
import { LoadingState } from "../States";

/** Ping até as regiões onde muitos jogos hospedam as partidas. */
export function GamePing() {
  const [result, setResult] = useState<PingResult | null>(null);
  const [busy, setBusy] = useState(false);

  const measure = async () => {
    setBusy(true);
    try {
      setResult(await gamerPing());
    } catch {
      setResult({ ok: false, items: [] });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel data-wincare-game-ping>
      <PanelHeader
        icon={Radio}
        title={t("Ping dos servidores")}
        description={t(
          "Tempo de ida e volta até as regiões onde muitos jogos hospedam partidas. Até 50 ms é ótimo; acima de 120 ms dá para sentir.",
        )}
        actions={
          <Button onClick={() => void measure()} disabled={busy} variant="outline">
            {result ? t("Medir de novo") : t("Medir ping")}
          </Button>
        }
      />
      {busy && !result ? (
        <LoadingState label={t("Medindo o ping…")} rows={3} />
      ) : result && !result.ok ? (
        <p className="text-sm text-muted-foreground">
          {t("Sem resposta dos servidores. Confira a conexão com a internet.")}
        </p>
      ) : result ? (
        <ul
          className={cn("grid gap-2 @xl/main:grid-cols-2", busy && "opacity-60")}
          aria-label={t("Ping dos servidores")}
        >
          {result.items.map((r) => (
            <li
              key={r.id}
              className="flex items-center justify-between rounded-lg border border-border/60 px-3 py-2 text-sm"
            >
              <span>{r.region}</span>
              <span className={cn("font-semibold tabular-nums", TONE_TEXT[pingTone(r.ms)])}>
                {r.ms === null ? t("sem resposta") : `${r.ms} ms`}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </Panel>
  );
}
