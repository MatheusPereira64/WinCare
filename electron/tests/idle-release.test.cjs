const test = require("node:test");
const assert = require("node:assert/strict");

const { createIdleRelease, trackInflight } = require("../idle-release.cjs");

function fakeTimers() {
  let now = 0;
  let seq = 0;
  const queue = new Map();
  return {
    setTimeout: (fn, ms) => {
      const id = ++seq;
      queue.set(id, { fn, at: now + ms });
      return id;
    },
    clearTimeout: (id) => queue.delete(id),
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...queue].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        queue.delete(next[0]);
        now = next[1].at;
        next[1].fn();
      }
      now = end;
    },
  };
}

test("janela escondida: libera depois do tempo; mostrar de novo cancela", () => {
  const timers = fakeTimers();
  let released = 0;
  const r = createIdleRelease({
    delayMs: 600_000,
    canRelease: () => true,
    release: () => released++,
    timers,
  });
  r.onHidden();
  timers.advance(599_000);
  assert.equal(released, 0);
  r.onShown(); // abriu antes dos 10 min
  timers.advance(60 * 60_000);
  assert.equal(released, 0);
  r.onHidden();
  timers.advance(600_000);
  assert.equal(released, 1);
  assert.equal(r.pending(), false);
});

test("com algo rodando, espera terminar e tenta de novo a cada minuto", () => {
  const timers = fakeTimers();
  let busy = true;
  let released = 0;
  const r = createIdleRelease({
    delayMs: 600_000,
    retryMs: 60_000,
    canRelease: () => !busy,
    release: () => released++,
    timers,
  });
  r.onHidden();
  timers.advance(20 * 60_000);
  assert.equal(released, 0, "SFC ainda rodando");
  assert.equal(r.pending(), true);
  busy = false;
  timers.advance(60_000);
  assert.equal(released, 1);
});

test("conta as chamadas do renderer em andamento", async () => {
  const handlers = new Map();
  const ipcMain = { handle: (channel, fn) => handlers.set(channel, fn) };
  const inflight = trackInflight(ipcMain);
  let finish;
  ipcMain.handle("wincare:run", () => new Promise((r) => (finish = r)));
  ipcMain.handle("wincare:falha", async () => {
    throw new Error("x");
  });
  const running = handlers.get("wincare:run")();
  assert.equal(inflight(), 1);
  await assert.rejects(handlers.get("wincare:falha")());
  assert.equal(inflight(), 1, "erro não deixa contagem presa");
  finish("ok");
  assert.equal(await running, "ok");
  assert.equal(inflight(), 0);
});
