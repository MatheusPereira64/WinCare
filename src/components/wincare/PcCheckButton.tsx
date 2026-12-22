import { useEffect, useState } from "react";
import { Loader2, ScanSearch } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { pcCheckProgress, runPcCheck, usePcCheck } from "@/lib/wincare/pcCheck";
import { useStore } from "@/lib/wincare/store";

import { intlLocale, t } from "@/lib/i18n";
function formatWhen(ts: number) {
  const date = new Date(ts);
  const time = date.toLocaleTimeString(intlLocale(), { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === new Date().toDateString()) return t("hoje às {time}", { time });
  const day = date.toLocaleDateString(intlLocale(), { day: "2-digit", month: "2-digit" });
  return t("{day} às {time}", { day, time });
}

/** A ação principal do Início: só lê, nunca altera o PC. */
export function PcCheckButton() {
  const check = usePcCheck();
  const lastCheckupAt = useStore((s) => s.lastCheckupAt);
  const running = check.phase !== "idle";
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [running]);

  const progress = pcCheckProgress(check, now);
  const failed =
    !running && check.finishedAt
      ? [
          ...check.failed.map((label) => label.toLowerCase()),
          ...(check.slow?.ok ? [] : [t("a medição de lentidão")]),
        ]
      : [];

  return (
    <div className="space-y-2" data-wincare-pc-check>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button type="button" size="lg" disabled={running} onClick={() => void runPcCheck()}>
          {running ? <Loader2 className="animate-spin" /> : <ScanSearch />}
          {running ? t("Verificando…") : t("Verificar meu PC")}
        </Button>
        <p role="status" className="min-w-0 flex-1 basis-48 text-xs text-muted-foreground">
          {running
            ? progress.label
            : check.finishedAt
              ? t("Verificação concluída. Veja abaixo o que resolver.")
              : lastCheckupAt
                ? t("Última verificação: {when}.", { when: formatWhen(lastCheckupAt) })
                : t("Leva uns 20 segundos e não altera nada.")}
        </p>
      </div>
      {running && (
        <Progress value={progress.percent} className="h-1.5" aria-label={t("Verificando o PC")} />
      )}
      {failed.length > 0 && (
        <p className="text-xs text-warning">
          {t("Não deu para verificar: {items}.", { items: failed.join(", ") })}
        </p>
      )}
    </div>
  );
}
