import { Bell, Gamepad2, MonitorPlay, Settings2, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import {
  markGame,
  setGamerSettings,
  type GamerSettings,
  type GamerState,
} from "@/lib/wincare/gamer";
import { Panel, PanelHeader } from "../Panel";
import { SettingSwitch } from "../Preferences";

/** Opções da aba Gamer. */
export function GamerSettingsCard({
  state,
  onState,
}: {
  state: GamerState | null;
  onState: (s: GamerState) => void;
}) {
  if (!state) return null;
  const set = (patch: Partial<GamerSettings>) =>
    void setGamerSettings(patch).then((next) => next && onState(next));
  const s = state.settings;
  return (
    <Panel data-wincare-gamer-settings>
      <PanelHeader icon={Settings2} title={t("Opções")} size="sm" />
      <div className="space-y-4">
        <SettingSwitch
          icon={Gamepad2}
          label={t("Registrar as partidas sozinho")}
          description={t(
            "Mede o FPS de qualquer jogo aberto, mesmo com o WinCare na bandeja. Desligado, mede só com esta aba aberta.",
          )}
          checked={s.autoSessions}
          onCheckedChange={(autoSessions) => set({ autoSessions })}
        />
        <SettingSwitch
          icon={MonitorPlay}
          label={t("Mostrar o FPS sobre o jogo")}
          description={t(
            "Uma faixa pequena no canto da tela, que não recebe cliques. Aparece em jogos em janela ou tela cheia sem borda; em tela cheia exclusiva o Windows não deixa nada por cima.",
          )}
          checked={s.overlay}
          onCheckedChange={(overlay) => set({ overlay })}
        />
        <SettingSwitch
          icon={Bell}
          label={t("Avisar no fim da partida")}
          description={t(
            "Uma notificação com o resumo depois que o jogo fecha (nunca durante a partida).",
          )}
          checked={s.alerts}
          onCheckedChange={(alerts) => set({ alerts })}
        />
      </div>
      {s.customGames.length > 0 && (
        <div>
          <h3 className="text-sm font-medium">{t("Marcados como jogo")}</h3>
          <ul className="mt-2 flex flex-wrap gap-2" aria-label={t("Marcados como jogo")}>
            {s.customGames.map((exe) => (
              <li key={exe}>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void markGame(false, exe).then((r) => r.state && onState(r.state))}
                  aria-label={t("Desmarcar {name}", { name: exe })}
                >
                  {exe}
                  <X className="size-3.5" aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  );
}
