import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Circle, Loader2, ScanSearch } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { pcCheckList, pcCheckProgress, runPcCheck, usePcCheck } from "@/lib/wincare/pcCheck";
import { useStore } from "@/lib/wincare/store";
import { cn } from "@/lib/utils";

import { intlLocale, t } from "@/lib/i18n";
function formatWhen(ts: number) {
  const date = new Date(ts);
  const time = date.toLocaleTimeString(intlLocale(), { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === new Date().toDateString()) return t("hoje às {time}", { time });
  const day = date.toLocaleDateString(intlLocale(), { day: "2-digit", month: "2-digit" });
  return t("{day} às {time}", { day, time });
}

/**
 * A ação principal do Início: só lê, nunca altera o PC. Com a tela carregando
 * (`loading`) ou a verificação rodando, o título já diz isso: o botão some.
 */
export function PcCheckButton({ loading = false }: { loading?: boolean }) {
  const statusRef = useRef<HTMLParagraphElement>(null);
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
    <div className="space-y-3" data-wincare-pc-check>
      {running && (
        <ul
          aria-label={t("O que está sendo verificado")}
          className="grid max-w-xl gap-x-6 gap-y-2 @sm/hero:grid-cols-2"
        >
          {pcCheckList(check, now).map((item) => (
            <li
              key={item.label}
              className={cn(
                "flex items-center gap-2 text-sm",
                item.state === "waiting" && "text-muted-foreground",
              )}
            >
              {item.state === "done" ? (
                <CheckCircle2 aria-hidden className="animate-content-in size-4.5 text-success" />
              ) : item.state === "active" ? (
                <Loader2 aria-hidden className="size-4.5 animate-spin text-primary" />
              ) : (
                <Circle aria-hidden className="size-4.5 opacity-50" />
              )}
              {item.label}
              {item.state === "done" && <span className="sr-only">{t("Verificado")}</span>}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {!running && !loading && (
          <Button
            type="button"
            size="lg"
            onClick={() => {
              // O botão some: o foco do teclado vai para o andamento.
              statusRef.current?.focus();
              void runPcCheck();
            }}
          >
            <ScanSearch />
            {t("Verificar meu PC")}
          </Button>
        )}
        <p
          ref={statusRef}
          tabIndex={-1}
          role="status"
          className="min-w-0 flex-1 basis-48 text-sm text-muted-foreground outline-none"
        >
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
