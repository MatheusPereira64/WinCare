import { t } from "@/lib/i18n";

export interface Speed {
  latencyMs: number;
  downloadMbps: number;
  uploadMbps: number;
}

export type FitLevel = "good" | "limited" | "poor";

export interface Fit {
  id: "movies" | "games" | "calls" | "upload";
  level: FitLevel;
  title: string;
  detail: string;
}

const level = (good: boolean, limited: boolean): FitLevel =>
  good ? "good" : limited ? "limited" : "poor";

/** "1 GB em cerca de 3 min" com a velocidade de envio medida. */
function uploadTime(mbps: number) {
  if (mbps <= 0) return t("O envio não funcionou no teste");
  const seconds = (1024 ** 3 * 8) / (mbps * 1_000_000);
  if (seconds < 60) return t("1 GB em menos de 1 minuto");
  const minutes = Math.round(seconds / 60);
  return minutes < 90
    ? t("1 GB em cerca de {n} min", { n: minutes })
    : t("1 GB em cerca de {n} horas", { n: Math.round(minutes / 60) });
}

/** Para que a velocidade medida serve, em usos do dia a dia. */
export function internetFit({ latencyMs, downloadMbps: down, uploadMbps: up }: Speed): Fit[] {
  const movies = level(down >= 25, down >= 5);
  const games = level(latencyMs <= 50 && down >= 5, latencyMs <= 100 && down >= 3);
  const calls = level(down >= 4 && up >= 4, down >= 1.5 && up >= 1.5);
  return [
    {
      id: "movies",
      level: movies,
      title: t("Filmes e séries"),
      detail: {
        good: t("Em 4K, sem travar"),
        limited: t("Em HD; 4K pode travar"),
        poor: t("Podem travar"),
      }[movies],
    },
    {
      id: "games",
      level: games,
      title: t("Jogos online"),
      detail: {
        good: t("Resposta rápida"),
        limited: t("Pode haver atraso"),
        poor: t("Atraso que atrapalha"),
      }[games],
    },
    {
      id: "calls",
      level: calls,
      title: t("Chamadas de vídeo"),
      detail: {
        good: t("Imagem boa"),
        limited: t("Imagem simples"),
        poor: t("Podem cair ou travar"),
      }[calls],
    },
    {
      id: "upload",
      level: level(up >= 20, up >= 5),
      title: t("Enviar arquivos"),
      detail: uploadTime(up),
    },
  ];
}

/** A frase do topo e se ela é boa notícia. */
export function speedHeadline(down: number): { title: string; level: FitLevel } {
  if (down >= 100) return { title: t("Sua internet está rápida"), level: "good" };
  if (down >= 25) return { title: t("Sua internet está boa"), level: "good" };
  if (down >= 10) return { title: t("Sua internet dá para o básico"), level: "limited" };
  return { title: t("Sua internet está lenta"), level: "poor" };
}
