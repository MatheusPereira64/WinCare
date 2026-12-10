import { useState } from "react";

/**
 * true quando o componente montou ainda carregando e os dados já chegaram:
 * aí o conteúdo entra com animação (animate-content-in / Reveal). Se os dados
 * já estavam em cache na montagem, aparece direto, sem animar a cada visita.
 */
export function useRevealOnArrival(loading: boolean) {
  const [startedLoading] = useState(loading);
  return startedLoading && !loading;
}
