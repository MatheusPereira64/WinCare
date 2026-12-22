import { useEffect, useState, type ReactNode } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Gamepad2 } from "lucide-react";

import { GameLibrary } from "@/components/wincare/gamer/GameLibrary";
import { GameModeCard } from "@/components/wincare/gamer/GameModeCard";
import { GamePing } from "@/components/wincare/gamer/GamePing";
import { GameReadiness } from "@/components/wincare/gamer/GameReadiness";
import { GameSessions } from "@/components/wincare/gamer/GameSessions";
import { GamerSettingsCard } from "@/components/wincare/gamer/GamerSettingsCard";
import { LiveGamePanel } from "@/components/wincare/gamer/LiveGamePanel";
import { PageHeader } from "@/components/wincare/PageHeader";
import { Panel } from "@/components/wincare/Panel";
import { EmptyState } from "@/components/wincare/States";
import { t } from "@/lib/i18n";
import { gamerState, gamerSupported, type GamerState } from "@/lib/wincare/gamer";
import { usePolling } from "@/lib/wincare/useLive";

export const Route = createFileRoute("/gamer")({
  head: () => ({
    meta: [
      { title: t("Gamer: FPS, temperatura e Modo Jogo | WinCare") },
      {
        name: "description",
        content: t(
          "FPS ao vivo, tempo de quadro, temperatura da GPU, partidas registradas, Modo Jogo e checagem do Windows para jogar.",
        ),
      },
    ],
  }),
  component: GamerPage,
});

function GamerPage() {
  const header = (
    <PageHeader
      icon={Gamepad2}
      title={t("Jogos")}
      subtitle={t(
        "FPS e temperaturas enquanto você joga, o histórico das partidas e o Windows pronto para jogar.",
      )}
    />
  );
  if (!gamerSupported()) {
    return (
      <div className="space-y-6">
        {header}
        <Panel padding="lg">
          <EmptyState
            icon={Gamepad2}
            title={t("Esta versão do WinCare não mede jogos")}
            description={t(
              "A tela Jogos precisa da versão mais nova do WinCare. Atualize em Configurações para ver o FPS, as partidas e o Modo Jogo.",
            )}
          />
        </Panel>
      </div>
    );
  }
  return <GamerLive header={header} />;
}

function GamerLive({ header }: { header: ReactNode }) {
  // Uma leitura por segundo enquanto a aba está aberta (o painel ao vivo).
  const polled = usePolling(gamerState, 1000);
  const [state, setState] = useState<GamerState | null>(null);
  useEffect(() => {
    if (polled) setState(polled);
  }, [polled]);
  // Quando a partida acaba, a lista de partidas recarrega.
  const [lastGame, setLastGame] = useState<string | null>(null);
  const gameKey = state?.game ? `${state.game.pid}-${state.game.startedAt}` : null;
  useEffect(() => {
    if (gameKey) setLastGame(gameKey);
  }, [gameKey]);
  const sessionsKey = gameKey ? null : lastGame;

  return (
    <div className="space-y-6">
      {header}
      <LiveGamePanel state={state} onState={setState} />
      <div className="grid gap-6 @4xl/main:grid-cols-2">
        <GameModeCard state={state} onState={setState} />
        <GameReadiness />
      </div>
      <GameSessions refreshKey={sessionsKey} />
      <div className="grid gap-6 @4xl/main:grid-cols-2">
        <GameLibrary />
        <div className="space-y-6">
          <GamePing />
          <GamerSettingsCard state={state} onState={setState} />
        </div>
      </div>
    </div>
  );
}
