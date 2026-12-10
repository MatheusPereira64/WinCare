import { useEffect, useState } from "react";
import { Library } from "lucide-react";

import { t, tn } from "@/lib/i18n";
import { formatGb } from "@/lib/wincare/format";
import { gamerLibrary, storeLabel, type LibraryGame } from "@/lib/wincare/gamer";
import { Panel, PanelHeader } from "../Panel";
import { EmptyState, ErrorState, LoadingState } from "../States";
import { StatusBadge } from "../StatusBadge";

const GB = 1024 ** 3;

/** Jogos instalados (Steam, Epic, GOG, Xbox, Battle.net, EA, Ubisoft e Riot). */
export function GameLibrary() {
  const [games, setGames] = useState<LibraryGame[] | null>(null);
  const [error, setError] = useState(false);

  const load = async () => {
    setError(false);
    try {
      setGames(await gamerLibrary());
    } catch {
      setError(true);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  return (
    <Panel data-wincare-game-library>
      <PanelHeader
        icon={Library}
        title={t("Jogos instalados")}
        badges={games && <StatusBadge>{tn(games.length, "{n} jogo", "{n} jogos")}</StatusBadge>}
        description={t(
          "Lidos das pastas da Steam, Epic, GOG, Xbox, Battle.net, EA, Ubisoft e Riot. É assim que o WinCare reconhece o jogo aberto.",
        )}
      />
      {error ? (
        <ErrorState onRetry={() => void load()} size="sm" />
      ) : !games ? (
        <LoadingState label={t("Procurando jogos instalados…")} rows={4} />
      ) : games.length === 0 ? (
        <EmptyState
          icon={Library}
          title={t("Nenhum jogo encontrado")}
          description={t(
            "Jogos fora dessas lojas também são reconhecidos em tela cheia, ou quando você marca na aba.",
          )}
          size="sm"
        />
      ) : (
        <ul
          className="max-h-80 divide-y divide-border/60 overflow-y-auto"
          aria-label={t("Jogos instalados")}
        >
          {games.map((g) => (
            <li key={g.id} className="flex items-center justify-between gap-3 py-2 text-sm">
              <span className="min-w-0">
                <span className="block truncate font-medium">{g.name}</span>
                <span className="block truncate text-xs text-muted-foreground">{g.installDir}</span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                {g.sizeBytes ? (
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {formatGb(g.sizeBytes / GB)} GB
                  </span>
                ) : null}
                <StatusBadge>{storeLabel(g.store) ?? g.store}</StatusBadge>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
