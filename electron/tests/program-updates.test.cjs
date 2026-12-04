const test = require("node:test");
const assert = require("node:assert/strict");
const cp = require("node:child_process");

/* winget falso: cada chamada fica pendente até o teste responder. */
const calls = [];
cp.execFile = (file, args, _opts, cb) => {
  const call = { file, args, cb };
  calls.push(call);
  return { on() {} };
};
const finishCall = (call, code = 0) =>
  call.cb(code ? Object.assign(new Error("falhou"), { code }) : null, "", "");
const flush = () => new Promise((r) => setImmediate(r));

const realPlatform = process.platform;
Object.defineProperty(process, "platform", { value: "win32" });
const {
  cancelQueue,
  dismissSummary,
  enqueueUpdates,
  isUpdating,
  listProgramUpdates,
  queueState,
  setKnownForTest,
  setQueueHooks,
  summarizeQueue,
} = require("../program-updates.cjs");
test.after(() => Object.defineProperty(process, "platform", { value: realPlatform }));

const IN_USE = 0x8a150101; // o Node entrega sem sinal

test("fila: só ids da última lista, um por vez, cancelar os que faltam e resumo no fim", async () => {
  setKnownForTest([
    { id: "Git.Git", name: "Git", version: "2.56.0", available: "2.56.1" },
    { id: "Zoom.Zoom", name: "Zoom", version: "6.0", available: "6.1" },
    { id: "VideoLAN.VLC", name: "VLC", version: "3.0.20", available: "3.0.21" },
  ]);
  const changes = [];
  const done = [];
  const finished = [];
  setQueueHooks({
    onChange: (s) => changes.push(s),
    onItemDone: (out) => done.push(out),
    onFinished: (s) => finished.push(s),
  });

  const out = enqueueUpdates({
    ids: ["Git.Git", "Zoom.Zoom", "Git.Git --override /quiet", "Nope.App", 42, "Git.Git"],
  });
  assert.deepEqual(out.rejected, ["Git.Git --override /quiet", "Nope.App", "42"]);
  assert.equal(out.total, 2, "repetido entra uma vez só");
  await flush();

  // Um winget por vez, com argumentos fixos e o id da lista do próprio processo principal.
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, "winget");
  assert.deepEqual(calls[0].args, [
    "upgrade",
    "--id",
    "Git.Git",
    "--exact",
    "--silent",
    "--accept-package-agreements",
    "--accept-source-agreements",
    "--disable-interactivity",
  ]);
  assert.equal(queueState().current.id, "Git.Git");
  assert.equal(isUpdating(), true);

  // Listar de novo no meio da fila não roda outro winget.
  const list = await listProgramUpdates();
  assert.equal(list.busy, true);
  assert.equal(calls.length, 1);

  finishCall(calls[0]);
  await flush();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].args[2], "Zoom.Zoom");

  // Entra mais um com a fila andando; depois o usuário cancela os que faltam.
  enqueueUpdates({ ids: ["VideoLAN.VLC"] });
  assert.deepEqual(
    queueState().pending.map((p) => p.id),
    ["VideoLAN.VLC"],
  );
  const cancel = cancelQueue();
  assert.equal(cancel.cancelled, 1);
  assert.equal(cancel.running, true, "o instalador do Zoom continua até o fim");
  assert.equal(finished.length, 0);

  finishCall(calls[1], IN_USE);
  await flush();
  assert.equal(calls.length, 2, "VLC cancelado não roda");
  const state = queueState();
  assert.equal(state.running, false);
  assert.deepEqual(
    state.results.map((r) => [r.name, r.status]),
    [
      ["Git", "updated"],
      ["VLC", "cancelled"],
      ["Zoom", "failed"],
    ],
  );
  assert.equal(state.summary.title, "1 atualizado, 1 falhou, 1 cancelado");
  assert.deepEqual(state.summary.failures, [
    { id: "Zoom.Zoom", name: "Zoom", message: "O programa está aberto. Feche-o e tente de novo." },
  ]);
  assert.equal(finished.length, 1);
  // Histórico: um registro por programa que rodou (o cancelado não rodou).
  assert.deepEqual(
    done.map((d) => [d.name, d.ok]),
    [
      ["Git", true],
      ["Zoom", false],
    ],
  );
  assert.ok(changes.length >= 4, "a tela é avisada a cada passo");

  // Atualizado sai da lista conhecida: pedir de novo é recusado.
  assert.deepEqual(enqueueUpdates({ ids: ["Git.Git"] }).rejected, ["Git.Git"]);
  // Fechar o resumo limpa o lote.
  assert.equal(dismissSummary().summary, null);
});

test("resumo: plural, motivo de cada falha e aviso de reiniciar", () => {
  const ok = (name, extra) => ({ id: name, name, status: "updated", ...extra });
  const { title, text } = summarizeQueue([
    ok("Git"),
    ok("VLC"),
    ok("7-Zip"),
    ok("Firefox", { restartRequired: true }),
    ok("Notepad++"),
    {
      id: "Zoom",
      name: "Zoom",
      status: "failed",
      message: "O programa está aberto. Feche-o e tente de novo.",
    },
  ]);
  assert.equal(title, "5 atualizados, 1 falhou");
  assert.equal(
    text,
    "5 atualizados, 1 falhou\nZoom: O programa está aberto. Feche-o e tente de novo.\nReinicie o PC para concluir algumas atualizações.",
  );
  assert.equal(summarizeQueue([]).title, "Nada foi atualizado");
});

/* ------------------------------ Tabela e ignorados ------------------------------ */

const {
  parseWingetTable,
  ignoreUpdate,
  restoreUpdate,
  initProgramUpdates,
} = require("../program-updates.cjs");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/** Preenche até `cols` colunas da tela (como o winget faz). */
function padColumns(text, cols) {
  let width = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (/\p{Mn}/u.test(ch)) continue;
    width +=
      (cp >= 0x1100 && cp <= 0x115f) ||
      (cp >= 0x2e80 && cp <= 0xa4cf) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0x1f300 && cp <= 0x1f64f)
        ? 2
        : 1;
  }
  return text + " ".repeat(Math.max(0, cols - width));
}
const wideRow = (name, id, version, available, source) =>
  `${padColumns(name, 30)}${padColumns(id, 28)}${padColumns(version, 16)}${padColumns(available, 16)}${source}`;

test("tabela do winget pela largura na tela: chinês, japonês, coreano, emoji e acento combinado", () => {
  const text = [
    wideRow("名称", "ID", "版本", "可用", "源"), // cabeçalho em chinês também é largo
    "-".repeat(96),
    wideRow("微信 WeChat", "Tencent.WeChat", "3.9.12", "4.0.0", "winget"),
    wideRow("カカオトーク", "Kakao.KakaoTalk", "3.5.1", "4.1.0", "winget"),
    wideRow("한글 2024", "Hancom.Hangul", "12.0", "12.1", "winget"),
    wideRow("🎮 Game Launcher", "Game.Launcher", "1.0", "1.2", "winget"),
    wideRow("Cafe\u0301 Player", "Cafe.Player", "2.0", "2.1", "winget"),
    wideRow("Git", "Git.Git", "2.56.0", "2.56.1", "winget"),
    wideRow("Programa com nome lo…", "Fabricante.ProgramaCom…", "1.0", "2.0", "winget"),
    wideRow("网易云音乐", "网易.云音乐", "2.10", "3.0", "winget"),
    "8 个升级可用。",
  ].join("\r\n");
  const { items, skipped } = parseWingetTable(text);
  assert.deepEqual(
    items.map((i) => [i.name, i.id, i.version, i.available, i.source]),
    [
      ["微信 WeChat", "Tencent.WeChat", "3.9.12", "4.0.0", "winget"],
      ["カカオトーク", "Kakao.KakaoTalk", "3.5.1", "4.1.0", "winget"],
      ["한글 2024", "Hancom.Hangul", "12.0", "12.1", "winget"],
      ["🎮 Game Launcher", "Game.Launcher", "1.0", "1.2", "winget"],
      ["Cafe\u0301 Player", "Cafe.Player", "2.0", "2.1", "winget"],
      ["Git", "Git.Git", "2.56.0", "2.56.1", "winget"],
    ],
  );
  // Cortados ou ilegíveis: contados e nunca atualizáveis; o rodapé não conta.
  assert.deepEqual(skipped, [
    { name: "Programa com nome lo", reason: "truncated" },
    { name: "网易云音乐", reason: "unreadable" },
  ]);
});

test("ignorar uma versão ou todas: some da lista e de 'Atualizar todos', vale depois de reiniciar e dá para restaurar", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wincare-ignorados-"));
  try {
    initProgramUpdates({ dataDir: dir });
    const list = [
      { id: "Zoom.Zoom", name: "Zoom", version: "6.0", available: "6.1", source: "winget" },
      { id: "Git.Git", name: "Git", version: "2.55", available: "2.56", source: "winget" },
      {
        id: "Discord.Discord",
        name: "Discord",
        version: "1.0",
        available: "1.1",
        source: "winget",
      },
    ];
    setKnownForTest(list);

    // Texto qualquer no lugar da escolha não vale; id fora da lista também não.
    assert.equal(ignoreUpdate({ id: "Zoom.Zoom", mode: "forever; rm -rf" }).ok, false);
    assert.equal(ignoreUpdate({ id: "Nope.App", mode: "all" }).ok, false);

    let out = ignoreUpdate({ id: "Zoom.Zoom", mode: "version" });
    out = ignoreUpdate({ id: "Discord.Discord", mode: "all" });
    assert.deepEqual(
      out.items.map((i) => i.id),
      ["Git.Git"],
    );
    assert.deepEqual(
      out.ignored.map((i) => [i.name, i.mode, i.version]),
      [
        ["Discord", "all", null],
        ["Zoom", "version", "6.1"],
      ],
    );
    // "Atualizar todos" não pega ignorados.
    const queued = enqueueUpdates({ ids: ["Zoom.Zoom", "Discord.Discord"] });
    assert.deepEqual(queued.rejected, ["Zoom.Zoom", "Discord.Discord"]);

    // Depois de reiniciar: as escolhas continuam.
    initProgramUpdates({ dataDir: dir });
    setKnownForTest(list);
    const reloaded = ignoreUpdate({ id: "Nope.App", mode: "all" }); // só para ler o estado
    assert.deepEqual(
      reloaded.items.map((i) => i.id),
      ["Git.Git"],
    );

    // Versão nova do Zoom: a regra "só esta versão" deixa de valer; Discord continua escondido.
    setKnownForTest([{ ...list[0], available: "6.2" }, list[1], { ...list[2], available: "1.5" }]);
    const newer = ignoreUpdate({ id: "Nope.App", mode: "all" });
    assert.deepEqual(
      newer.items.map((i) => i.id),
      ["Zoom.Zoom", "Git.Git"],
    );
    assert.deepEqual(
      newer.ignored.map((i) => [i.name, i.available]),
      [["Discord", "1.5"]],
    );

    // Restaurar volta a mostrar.
    const restored = restoreUpdate({ id: "Discord.Discord" });
    assert.equal(restored.ok, true);
    assert.ok(restored.items.some((i) => i.id === "Discord.Discord"));
    assert.equal(restoreUpdate({ id: "Discord.Discord" }).ok, false);
  } finally {
    initProgramUpdates({});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
