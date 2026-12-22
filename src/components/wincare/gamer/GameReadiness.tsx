import { useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { CheckCircle2, ClipboardCheck, Info, TriangleAlert } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { t, tn } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { gamerChecks, gamerFix, type ReadinessItem } from "@/lib/wincare/gamer";
import { TONE_CALLOUT } from "@/lib/wincare/tone";
import { ConfirmModal } from "../ConfirmModal";
import { Panel, PanelHeader } from "../Panel";
import { ErrorState, LoadingState } from "../States";
import { StatusBadge } from "../StatusBadge";

/** Segundos para confirmar a nova taxa do monitor antes de voltar sozinho (como o Windows). */
const KEEP_SECONDS = 15;

const FIX_LABEL: Record<NonNullable<ReadinessItem["fix"]>, () => string> = {
  refresh: () => t("Usar a taxa máxima"),
  "game-mode": () => t("Ligar"),
  "background-recording": () => t("Desligar a gravação"),
  power: () => t("Usar Alto desempenho"),
  "open-graphics": () => t("Abrir configurações"),
  "open-cleanup": () => t("Abrir a Limpeza"),
  "driver-update": () => t("Atualizar o driver"),
  "driver-check": () => t("Procurar driver novo"),
};

/** Só abrem uma tela ou programa: sem "Pronto." depois. */
const OPENS: ReadonlyArray<ReadinessItem["fix"]> = ["open-graphics", "driver-update"];

/** "PC pronto para jogar": o que tira FPS sem o usuário saber, com "Corrigir". */
export function GameReadiness() {
  const navigate = useNavigate();
  const [items, setItems] = useState<ReadinessItem[] | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmRefresh, setConfirmRefresh] = useState<ReadinessItem | null>(null);
  const [keep, setKeep] = useState<number | null>(null);
  const timer = useRef<number | null>(null);
  /** Taxa nova ainda sem resposta: sair da tela também volta para a anterior. */
  const pending = useRef(false);

  /** A consulta do driver ao fabricante (internet) só depois do clique. */
  const online = useRef(false);

  const load = async () => {
    setError(false);
    try {
      setItems(await gamerChecks(online.current));
    } catch {
      setError(true);
    }
  };

  useEffect(() => {
    void load();
    return () => {
      if (timer.current) window.clearInterval(timer.current);
      if (pending.current) void gamerFix("refresh-undo");
    };
  }, []);

  const undoRefresh = async () => {
    pending.current = false;
    if (timer.current) window.clearInterval(timer.current);
    timer.current = null;
    setKeep(null);
    const out = await gamerFix("refresh-undo");
    if (out.ok) toast.message(t("O monitor voltou para a taxa anterior."));
    await load();
  };

  // Contagem: sem resposta, volta para a taxa anterior (tela preta não fica).
  useEffect(() => {
    if (keep === 0) void undoRefresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keep]);

  const run = async (item: ReadinessItem) => {
    if (!item.fix) return;
    if (item.fix === "open-cleanup") {
      void navigate({ to: "/limpeza" });
      return;
    }
    if (item.fix === "driver-check") {
      setBusy(item.id);
      online.current = true;
      try {
        const next = await gamerChecks(true);
        setItems(next);
        if (next.some((i) => i.fix === "driver-check")) {
          toast.error(
            t("Não foi possível consultar o fabricante agora. Tente de novo mais tarde."),
          );
        }
      } catch {
        toast.error(t("Não foi possível consultar o fabricante agora. Tente de novo mais tarde."));
      } finally {
        setBusy(null);
      }
      return;
    }
    setBusy(item.id);
    try {
      // A taxa do monitor vai com o id do item (cada monitor tem o seu).
      const out = await gamerFix(item.fix === "refresh" ? item.id : item.fix);
      if (!out.ok) {
        toast.error(out.reason || t("O Windows não aceitou a mudança."));
        return;
      }
      if (item.fix === "refresh" && out.undo) {
        pending.current = true;
        setKeep(KEEP_SECONDS);
        timer.current = window.setInterval(() => {
          setKeep((n) => (n === null ? null : Math.max(0, n - 1)));
        }, 1000);
      } else if (!OPENS.includes(item.fix)) {
        toast.success(t("Pronto."));
      }
      if (!OPENS.includes(item.fix)) await load();
    } finally {
      setBusy(null);
    }
  };

  const keepRefresh = () => {
    pending.current = false;
    if (timer.current) window.clearInterval(timer.current);
    timer.current = null;
    setKeep(null);
    toast.success(t("Nova taxa mantida."));
  };

  const renderItem = (item: ReadinessItem) => {
    const Icon =
      item.status === "ok" ? CheckCircle2 : item.status === "warn" ? TriangleAlert : Info;
    return (
      <li key={item.id} className="flex flex-wrap items-start gap-3 py-3 first:pt-0 last:pb-0">
        <Icon
          className={cn(
            "mt-0.5 size-4 shrink-0",
            item.status === "ok" && "text-success",
            item.status === "warn" && "text-warning",
            item.status === "info" && "text-primary",
          )}
          aria-label={
            item.status === "ok" ? t("Certo") : item.status === "warn" ? t("Ajustar") : t("Dica")
          }
        />
        <div className="min-w-0 flex-1 basis-56">
          <p className="text-sm font-medium">{item.title}</p>
          <p className="text-sm text-muted-foreground">{item.detail}</p>
        </div>
        {item.fix && (
          <Button
            size="sm"
            variant={item.status === "warn" ? "default" : "outline"}
            disabled={busy !== null || keep !== null}
            onClick={() => (item.fix === "refresh" ? setConfirmRefresh(item) : void run(item))}
          >
            {FIX_LABEL[item.fix]()}
          </Button>
        )}
      </li>
    );
  };
  const todo = items?.filter((i) => i.status !== "ok") ?? [];
  const fine = items?.filter((i) => i.status === "ok") ?? [];
  const warnings = items?.filter((i) => i.status === "warn").length ?? 0;
  return (
    <Panel data-wincare-game-readiness>
      <PanelHeader
        icon={ClipboardCheck}
        tone={warnings ? "warning" : "success"}
        title={t("PC pronto para jogar")}
        badges={
          items && (
            <StatusBadge tone={warnings ? "warning" : "success"}>
              {warnings
                ? tn(warnings, "{n} ponto para ajustar", "{n} pontos para ajustar")
                : t("Tudo certo")}
            </StatusBadge>
          )
        }
        description={t("O que no Windows tira desempenho dos jogos.")}
      />
      {keep !== null && (
        <div role="alert" className={cn("rounded-xl border p-3 text-sm", TONE_CALLOUT.primary)}>
          <p className="font-medium text-foreground">{t("A imagem está boa?")}</p>
          <p>
            {t("Se não responder, o monitor volta para a taxa anterior em {n} s.", { n: keep })}
          </p>
          <div className="mt-2 flex gap-2">
            <Button size="sm" onClick={keepRefresh}>
              {t("Manter")}
            </Button>
            <Button size="sm" variant="outline" onClick={() => void undoRefresh()}>
              {t("Voltar")}
            </Button>
          </div>
        </div>
      )}
      {error ? (
        <ErrorState onRetry={() => void load()} size="sm" />
      ) : !items ? (
        <LoadingState label={t("Conferindo o Windows…")} rows={5} />
      ) : (
        <>
          {todo.length > 0 && (
            <ul className="divide-y divide-border/60" aria-label={t("PC pronto para jogar")}>
              {todo.map(renderItem)}
            </ul>
          )}
          {fine.length > 0 && (
            <details>
              <summary className="cursor-pointer text-sm text-muted-foreground select-none">
                {tn(fine.length, "{n} item em ordem", "{n} itens em ordem")}
              </summary>
              <ul className="mt-3 divide-y divide-border/60" aria-label={t("Em ordem")}>
                {fine.map(renderItem)}
              </ul>
            </details>
          )}
        </>
      )}
      <ConfirmModal
        open={!!confirmRefresh}
        title={t("Usar a taxa máxima do monitor?")}
        confirmLabel={t("Usar a taxa máxima")}
        onConfirm={() => {
          const item = confirmRefresh;
          setConfirmRefresh(null);
          if (item) void run(item);
        }}
        onCancel={() => setConfirmRefresh(null)}
      >
        {t(
          "A tela pisca uma vez. Se a imagem ficar estranha ou preta, ela volta sozinha para a taxa anterior em {n} segundos.",
          { n: KEEP_SECONDS },
        )}
      </ConfirmModal>
    </Panel>
  );
}
