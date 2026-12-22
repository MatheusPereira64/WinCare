import { useEffect, useState } from "react";
import { BellOff, Gauge, MemoryStick, X, Zap } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { intlLocale, t } from "@/lib/i18n";
import { formatDecimal } from "@/lib/wincare/format";
import { heavyApps, setGameMode, setGamerSettings, type GamerState } from "@/lib/wincare/gamer";
import { endProcess, listProcesses, type ProcessInfo } from "@/lib/wincare/systemTools";
import { ConfirmModal } from "../ConfirmModal";
import { Panel, PanelHeader } from "../Panel";
import { SettingSwitch } from "../Preferences";
import { StatusBadge } from "../StatusBadge";

/** Modo Jogo: um clique liga o alto desempenho e pausa o WinCare; desligar devolve tudo. */
export function GameModeCard({
  state,
  onState,
}: {
  state: GamerState | null;
  onState: (s: GamerState) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [apps, setApps] = useState<ProcessInfo[]>([]);
  const [closing, setClosing] = useState<ProcessInfo | null>(null);
  const active = !!state?.gameMode.active;
  const gameExe = state?.game?.exe ?? null;

  useEffect(() => {
    let alive = true;
    void listProcesses()
      .then((list) => alive && setApps(heavyApps(list, gameExe)))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [active, gameExe]);

  const toggle = async () => {
    setBusy(true);
    try {
      const out = await setGameMode(!active);
      if (!out.ok) {
        toast.error(out.reason || t("Não foi possível mudar o Modo Jogo."));
        return;
      }
      if (out.state) onState(out.state);
      if (!active) {
        toast.success(
          out.power === false
            ? t("Modo Jogo ligado. O Windows não trocou o plano de energia.")
            : t("Modo Jogo ligado: alto desempenho e alertas do WinCare em pausa."),
        );
      } else {
        toast.success(t("Modo Jogo desligado: plano de energia e alertas de volta."));
      }
    } finally {
      setBusy(false);
    }
  };

  const confirmClose = async () => {
    const target = closing;
    setClosing(null);
    if (!target) return;
    const out = await endProcess(target.pid);
    if (out.ok) {
      toast.success(t("{name} foi fechado.", { name: target.name }));
      setApps((list) => list.filter((p) => p.pid !== target.pid));
    } else {
      toast.error(out.reason || t("Não foi possível fechar {name}.", { name: target.name }));
    }
  };

  return (
    <Panel data-wincare-game-mode>
      <PanelHeader
        icon={Zap}
        tone={active ? "success" : "primary"}
        title={t("Modo Jogo")}
        badges={
          active ? (
            <StatusBadge tone="success" dot>
              {t("Ligado")}
            </StatusBadge>
          ) : (
            <StatusBadge>{t("Desligado")}</StatusBadge>
          )
        }
        description={t("Mais desempenho na partida. Ao desligar, tudo volta como estava.")}
        actions={
          <Button
            onClick={() => void toggle()}
            disabled={busy || !state}
            variant={active ? "outline" : "default"}
          >
            {active ? t("Desligar Modo Jogo") : t("Ligar Modo Jogo")}
          </Button>
        }
      />
      <details>
        <summary className="cursor-pointer text-sm text-muted-foreground select-none">
          {t("O que ele muda")}
        </summary>
        <ul className="mt-3 space-y-2 text-sm">
          <li className="flex gap-2">
            <Gauge className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
            {t("Plano de energia de alto desempenho (o anterior volta ao desligar).")}
          </li>
          <li className="flex gap-2">
            <MemoryStick className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
            {t("Libera memória de programas parados antes de começar.")}
          </li>
          <li className="flex gap-2">
            <BellOff className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
            {t("Alertas e rotinas do WinCare esperam a partida acabar.")}
          </li>
        </ul>
      </details>
      {state && (
        <SettingSwitch
          icon={Zap}
          label={t("Ligar sozinho quando um jogo abrir")}
          description={t("E desligar quando ele fechar.")}
          checked={state.settings.autoGameMode}
          onCheckedChange={(autoGameMode) =>
            void setGamerSettings({ autoGameMode }).then((next) => next && onState(next))
          }
        />
      )}
      {apps.length > 0 && (
        <div>
          <h3 className="text-sm font-medium">{t("Programas pesados abertos")}</h3>
          <p className="text-xs text-muted-foreground">
            {t("Feche os que não está usando: sobra mais para o jogo.")}
          </p>
          <ul
            className="mt-2 divide-y divide-border/60 rounded-xl border border-border/60"
            aria-label={t("Programas pesados abertos")}
          >
            {apps.map((p) => (
              <li key={p.pid} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <span className="min-w-0 truncate">
                  <span className="font-medium">{p.name}</span>{" "}
                  <span className="text-muted-foreground">
                    {t("{mb} MB · {cpu}% CPU", {
                      mb: p.memMb.toLocaleString(intlLocale()),
                      cpu: formatDecimal(p.cpuPct ?? 0, 1),
                    })}
                  </span>
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setClosing(p)}
                  aria-label={t("Fechar {name}", { name: p.name })}
                >
                  <X className="size-4" aria-hidden />
                  {t("Fechar")}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <ConfirmModal
        open={!!closing}
        title={t("Fechar {name}?", { name: closing?.name ?? "" })}
        confirmLabel={t("Fechar")}
        destructive
        onConfirm={() => void confirmClose()}
        onCancel={() => setClosing(null)}
      >
        {t("O que não foi salvo nesse programa pode ser perdido.")}
      </ConfirmModal>
    </Panel>
  );
}
