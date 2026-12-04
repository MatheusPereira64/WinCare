import { useSyncExternalStore } from "react";

import { getProgramUpdateQueue, subscribeProgramUpdateQueue } from "./programUpdates";

/** Estado da fila de atualizações (atualiza sozinho a cada passo). */
export function useProgramUpdateQueue() {
  return useSyncExternalStore(
    subscribeProgramUpdateQueue,
    getProgramUpdateQueue,
    getProgramUpdateQueue,
  );
}
