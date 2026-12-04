/*
 * Libera janelas escondidas na bandeja (cada uma mantém um processo de
 * interface vivo). Medido no build da interface: a janela principal escondida
 * segura ~100 MB de memória privada depois de usar algumas telas, e o painel
 * da bandeja pré-carregado ~70 MB, o dia todo, mesmo sem ninguém abrir.
 *
 * - trackInflight: conta as chamadas do renderer em andamento (ipcMain.handle);
 *   com alguma rodando (SFC, limpeza, atualização de programa…) nada é liberado.
 * - createIdleRelease: depois de `delayMs` escondida, libera; se não puder
 *   agora, tenta de novo a cada `retryMs`. Mostrar de novo cancela.
 * Puro (timers injetáveis): testado em electron/tests/idle-release.test.cjs.
 */

/** Envolve ipcMain.handle para saber quantas chamadas estão em andamento. */
function trackInflight(ipcMain) {
  let inflight = 0;
  const original = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, listener) =>
    original(channel, async (...args) => {
      inflight++;
      try {
        return await listener(...args);
      } finally {
        inflight--;
      }
    });
  return () => inflight;
}

/**
 * @param {{ delayMs: number, retryMs?: number, canRelease: () => boolean,
 *   release: () => void, timers?: { setTimeout: Function, clearTimeout: Function } }} options
 */
function createIdleRelease({
  delayMs,
  retryMs = 60_000,
  canRelease,
  release,
  timers = globalThis,
}) {
  let timer = null;
  const clear = () => {
    if (timer) timers.clearTimeout(timer);
    timer = null;
  };
  const attempt = () => {
    timer = null;
    if (canRelease()) release();
    else timer = timers.setTimeout(attempt, retryMs);
  };
  return {
    /** A janela sumiu (bandeja): conta o tempo a partir de agora. */
    onHidden() {
      clear();
      timer = timers.setTimeout(attempt, delayMs);
    },
    /** A janela voltou: não libera. */
    onShown: clear,
    dispose: clear,
    pending: () => timer !== null,
  };
}

/** Tempo escondida antes de liberar (WINCARE_RELEASE_HIDDEN_MS só para medição/teste). */
function releaseDelayMs(defaultMs = 10 * 60_000) {
  const env = Number(process.env.WINCARE_RELEASE_HIDDEN_MS);
  return Number.isFinite(env) && env >= 5_000 ? env : defaultMs;
}

module.exports = { createIdleRelease, releaseDelayMs, trackInflight };
