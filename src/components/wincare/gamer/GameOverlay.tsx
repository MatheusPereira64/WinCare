import { useEffect } from "react";

import { t } from "@/lib/i18n";
import { gamerOverlayState } from "@/lib/wincare/gamer";
import { usePolling } from "@/lib/wincare/useLive";

/**
 * Faixa de FPS sobre o jogo (janela transparente "game-overlay", sem foco e
 * sem clique). Só texto e uma leitura por segundo: quase nada de GPU.
 */
export function GameOverlay() {
  const state = usePolling(gamerOverlayState, 1000);

  useEffect(() => {
    const root = document.documentElement;
    root.style.background = "transparent";
    document.body.style.background = "transparent";
    root.dataset.motion = "reduced";
  }, []);

  const game = state?.game;
  if (!game) return null;
  const parts = [
    t("{n} FPS", { n: game.fps ?? "—" }),
    game.low1Fps !== null ? t("1% {n}", { n: game.low1Fps }) : null,
    state.gpu.temperature !== null
      ? t("GPU {temp} °C · {usage}%", {
          temp: state.gpu.temperature,
          usage: state.gpu.usage ?? "—",
        })
      : null,
    state.cpu.usage !== null ? t("CPU {n}%", { n: state.cpu.usage }) : null,
  ].filter(Boolean);
  return (
    <div className="inline-flex items-center rounded-lg bg-black/70 px-3 py-1.5 font-mono text-sm font-semibold text-white tabular-nums">
      {parts.join("  ·  ")}
    </div>
  );
}
