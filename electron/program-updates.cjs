/*
 * Atualizar programas pelo winget (Gerenciador de Pacotes do Windows).
 * - listProgramUpdates: roda `winget upgrade` e lê a tabela (cabeçalho
 *   traduzido, então as colunas saem da posição, não do nome);
 * - fila (enqueueUpdates): só aceita ids da última lista (o renderer manda só
 *   o id) e chama o winget sem shell, em modo silencioso, um por vez.
 * A leitura da tabela é testada em electron/tests/features.test.cjs.
 */
const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");

const { t, tk, tn } = require("./i18n.cjs");
const LIST_TIMEOUT_MS = 2 * 60 * 1000;
const UPGRADE_TIMEOUT_MS = 20 * 60 * 1000;
const ID_RE = /^[A-Za-z0-9][\w.+-]{0,127}$/;

/** Último resultado: { id → item } — só esses ids podem ser atualizados. */
let known = new Map();
let listedAt = 0;
let busy = false;
/** Lista completa da última leitura (inclusive ignorados) e quantas linhas não deu para ler. */
let lastParsed = [];
let lastSkipped = [];

/* ------------------------------ Ignorados ------------------------------ */

/*
 * Atualizações ignoradas, salvas em userData (valem depois de reiniciar):
 *   { [id]: { name, mode: "version" | "all", version, at } }
 * "version": some só enquanto a versão oferecida for aquela; versão mais nova
 * aparece de novo. "all": nunca mais aparece até o usuário restaurar.
 */
let dataDir = null;
let ignored = {};
const ignoredFile = () => (dataDir ? path.join(dataDir, "program-updates-ignored.json") : null);

function initProgramUpdates(options = {}) {
  dataDir = options.dataDir || null;
  ignored = {};
  try {
    const raw = JSON.parse(fs.readFileSync(ignoredFile(), "utf8"));
    for (const [id, entry] of Object.entries(raw?.items || {})) {
      if (!ID_RE.test(id) || !entry || !["version", "all"].includes(entry.mode)) continue;
      ignored[id] = {
        name: String(entry.name || id).slice(0, 200),
        mode: entry.mode,
        version: entry.mode === "version" ? String(entry.version || "").slice(0, 80) : null,
        at: Number(entry.at) || 0,
      };
    }
  } catch {
    /* primeira vez ou arquivo inválido: nada ignorado */
  }
}

function saveIgnored() {
  const file = ignoredFile();
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 1, items: ignored }, null, 1));
  } catch {
    /* sem gravar, vale só até fechar */
  }
}

const isIgnored = (item) => {
  const rule = ignored[item.id];
  return !!rule && (rule.mode === "all" || rule.version === item.available);
};

/** Aplica os ignorados à última lista: o que pode ser atualizado e o que está escondido. */
function currentList() {
  // Versão ignorada que já tem uma mais nova: a regra não vale mais.
  let cleaned = false;
  for (const item of lastParsed) {
    const rule = ignored[item.id];
    if (rule?.mode === "version" && rule.version !== item.available) {
      delete ignored[item.id];
      cleaned = true;
    }
  }
  if (cleaned) saveIgnored();
  const items = lastParsed.filter((item) => !isIgnored(item));
  known = new Map(items.map((i) => [i.id, i]));
  const offered = new Map(lastParsed.map((i) => [i.id, i]));
  return {
    items,
    ignored: Object.entries(ignored)
      .map(([id, rule]) => ({
        id,
        name: rule.name,
        mode: rule.mode,
        version: rule.version,
        available: offered.get(id)?.available ?? null,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    skipped: lastSkipped.length,
    skippedNames: lastSkipped.map((s) => s.name).slice(0, 20),
  };
}

/**
 * Ignora a atualização de um programa da lista atual: só a versão oferecida
 * agora ("version") ou todas ("all"). O id tem que estar na última lista; a
 * versão vem dela, não da tela.
 */
function ignoreUpdate({ id, mode } = {}) {
  const item = lastParsed.find((i) => i.id === id);
  if (!item || !["version", "all"].includes(mode)) {
    return { ok: false, reason: "unknown-id", ...currentList(), at: listedAt };
  }
  if (queue.current?.id === item.id) {
    return { ok: false, reason: "updating", ...currentList(), at: listedAt };
  }
  ignored[item.id] = {
    name: item.name,
    mode,
    version: mode === "version" ? item.available : null,
    at: Date.now(),
  };
  saveIgnored();
  // Se estava na fila, sai dela ("Atualizar todos" respeita os ignorados).
  const before = queue.pending.length;
  queue.pending = queue.pending.filter((p) => p.id !== item.id);
  if (queue.pending.length !== before) changed();
  return { ok: true, ...currentList(), at: listedAt };
}

/** Volta a mostrar um programa ignorado. */
function restoreUpdate({ id } = {}) {
  if (typeof id !== "string" || !ignored[id]) {
    return { ok: false, reason: "unknown-id", ...currentList(), at: listedAt };
  }
  delete ignored[id];
  saveIgnored();
  return { ok: true, ...currentList(), at: listedAt };
}

/*
 * Largura na tela: o winget alinha a tabela pelo que o console desenha, e
 * chinês, japonês, coreano e emojis ocupam 2 colunas (acentos combinados, 0).
 * Ler pela posição do caractere desalinhava a linha inteira depois de um nome
 * desses. Faixas "Wide"/"Fullwidth" do Unicode (as mesmas que o winget usa).
 */
const WIDE_RANGES = [
  [0x1100, 0x115f],
  [0x231a, 0x231b],
  [0x2329, 0x232a],
  [0x23e9, 0x23ec],
  [0x23f0, 0x23f0],
  [0x23f3, 0x23f3],
  [0x25fd, 0x25fe],
  [0x2614, 0x2615],
  [0x2648, 0x2653],
  [0x267f, 0x267f],
  [0x2693, 0x2693],
  [0x26a1, 0x26a1],
  [0x26aa, 0x26ab],
  [0x26bd, 0x26be],
  [0x26c4, 0x26c5],
  [0x26ce, 0x26ce],
  [0x26d4, 0x26d4],
  [0x26ea, 0x26ea],
  [0x26f2, 0x26f3],
  [0x26f5, 0x26f5],
  [0x26fa, 0x26fa],
  [0x26fd, 0x26fd],
  [0x2705, 0x2705],
  [0x270a, 0x270b],
  [0x2728, 0x2728],
  [0x274c, 0x274c],
  [0x274e, 0x274e],
  [0x2753, 0x2755],
  [0x2757, 0x2757],
  [0x2795, 0x2797],
  [0x27b0, 0x27b0],
  [0x27bf, 0x27bf],
  [0x2b1b, 0x2b1c],
  [0x2b50, 0x2b50],
  [0x2b55, 0x2b55],
  [0x2e80, 0x303e],
  [0x3041, 0x33ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xa000, 0xa4cf],
  [0xa960, 0xa97f],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe10, 0xfe19],
  [0xfe30, 0xfe6f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x1f004, 0x1f004],
  [0x1f0cf, 0x1f0cf],
  [0x1f18e, 0x1f18e],
  [0x1f191, 0x1f19a],
  [0x1f200, 0x1f251],
  [0x1f300, 0x1f64f],
  [0x1f680, 0x1f6ff],
  [0x1f7e0, 0x1f7eb],
  [0x1f90c, 0x1f9ff],
  [0x1fa70, 0x1faff],
  [0x20000, 0x3fffd],
];

/** Colunas que um caractere (code point) ocupa no console: 0, 1 ou 2. */
function charWidth(cp) {
  if (cp === 0x200b || cp === 0x200c || cp === 0x200d || cp === 0x2060 || cp === 0xfeff) return 0;
  if ((cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0xe0100 && cp <= 0xe01ef)) return 0; // seletores de variação
  if (/\p{Mn}|\p{Me}/u.test(String.fromCodePoint(cp))) return 0; // acentos combinados
  let lo = 0;
  let hi = WIDE_RANGES.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cp < WIDE_RANGES[mid][0]) hi = mid - 1;
    else if (cp > WIDE_RANGES[mid][1]) lo = mid + 1;
    else return 2;
  }
  return 1;
}

/** Largura de um texto na tela (em colunas do console). */
function displayWidth(text) {
  let width = 0;
  for (const ch of String(text)) width += charWidth(ch.codePointAt(0));
  return width;
}

/**
 * Pedaço da linha entre duas colunas da tela (não entre posições de
 * caractere). Cada caractere fica na célula em que começa; acentos
 * combinados (largura 0) acompanham o caractere anterior.
 */
function sliceColumns(line, from, to = Infinity) {
  let col = 0;
  let out = "";
  let inside = false;
  for (const ch of line) {
    const w = charWidth(ch.codePointAt(0));
    if (w === 0) {
      if (inside) out += ch;
      continue;
    }
    if (col >= to) break;
    inside = col >= from;
    if (inside) out += ch;
    col += w;
  }
  return out;
}

/** Colunas pelo cabeçalho (em colunas da tela): palavras separadas por 2+ espaços. */
function columnStarts(header) {
  const starts = [];
  const re = /\S+(?: \S+)*/g;
  let m;
  while ((m = re.exec(header))) starts.push(displayWidth(header.slice(0, m.index)));
  return starts;
}

/** Tira o "spinner" do winget (\r, -, \, |, /) antes do texto da linha. */
const cleanLine = (line) => {
  const text = line.replace(/\s+$/, "");
  return text.slice(text.lastIndexOf("\r") + 1);
};

/**
 * Lê a primeira tabela de `winget upgrade`: { items, skipped }.
 * `skipped`: linhas de programa que não dá para atualizar com segurança (id
 * cortado pelo winget com "…" ou ilegível) — a tela conta quantas foram e
 * elas nunca entram na lista que pode ser atualizada.
 */
function parseWingetTable(text) {
  const lines = String(text || "")
    .split("\n")
    .map(cleanLine);
  const dashes = lines.findIndex((l) => /^-{20,}$/.test(l.trim()));
  if (dashes < 1) return { items: [], skipped: [] };
  const header = lines[dashes - 1].replace(/^[\s\\|/-]+(?=\S)/, (s) => " ".repeat(s.length));
  const starts = columnStarts(header);
  if (starts.length < 4) return { items: [], skipped: [] };
  const cell = (line, i) =>
    sliceColumns(line, starts[i], i + 1 < starts.length ? starts[i + 1] : Infinity).trim();
  const items = [];
  const skipped = [];
  for (const line of lines.slice(dashes + 1)) {
    if (!line.trim()) break;
    const name = cell(line, 0);
    const id = cell(line, 1);
    const available = cell(line, 3);
    // Rodapé ("42 atualizações disponíveis.") não chega às colunas de versão.
    if (!name || !available) continue;
    if (!id || id.includes("…") || !ID_RE.test(id)) {
      skipped.push({
        name: name.replace(/…$/, "").trim(),
        reason: id.includes("…") ? "truncated" : "unreadable",
      });
      continue;
    }
    const version = cell(line, 2);
    items.push({
      id,
      name: name.replace(/…$/, "").trim(),
      version: version || null,
      available,
      source: starts.length > 4 ? cell(line, 4) || null : null,
    });
  }
  return { items, skipped };
}

/** Só os programas legíveis (a forma antiga, usada pelos testes). */
function parseWingetUpgrade(text) {
  return parseWingetTable(text).items;
}

function runWinget(args, timeout) {
  return new Promise((resolve) => {
    execFile(
      "winget",
      args,
      { encoding: "utf8", windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) => {
        resolve({
          code: error ? (typeof error.code === "number" ? error.code : -1) : 0,
          missing: error?.code === "ENOENT",
          timedOut: !!error?.killed,
          stdout: stdout || "",
        });
      },
    );
  });
}

async function listProgramUpdates() {
  if (process.platform !== "win32") return { ok: false, reason: "not-windows", items: [] };
  // Com a fila rodando, não roda outro winget ao mesmo tempo: devolve a última lista.
  if (busy) return { ok: true, ...currentList(), at: listedAt, busy: true };
  const out = await runWinget(
    ["upgrade", "--accept-source-agreements", "--disable-interactivity"],
    LIST_TIMEOUT_MS,
  );
  if (out.missing) return { ok: false, reason: "no-winget", items: [] };
  const { items, skipped } = parseWingetTable(out.stdout);
  if (!items.length && !skipped.length && out.code !== 0) {
    return { ok: false, reason: "winget-failed", items: [] };
  }
  lastParsed = items;
  lastSkipped = skipped;
  listedAt = Date.now();
  return { ok: true, ...currentList(), at: listedAt };
}

/**
 * Códigos de saída do winget que valem mensagem própria. São HRESULTs
 * (0x8A15xxxx); o Node entrega o número sem sinal, então a busca usa `| 0`.
 * O nome é o da tabela oficial do winget-cli
 * (doc/windows/package-manager/winget/returnCodes.md), sem o prefixo
 * APPINSTALLER_CLI_ERROR_. Para conferir numa máquina com winget:
 * `node scripts/check-winget-codes.cjs` (roda `winget error` para cada um).
 */
const WINGET_CODES = [
  [
    0x8a150008,
    "DOWNLOAD_FAILED",
    tk("Não foi possível baixar o instalador. Confira a internet e tente de novo."),
  ],
  [
    0x8a150011,
    "INSTALLER_HASH_MISMATCH",
    tk(
      "O instalador baixado não confere com o que o winget esperava e foi descartado por segurança. Tente de novo mais tarde.",
    ),
  ],
  [0x8a150019, "COMMAND_REQUIRES_ADMIN", tk("Precisa de permissão de administrador.")],
  [
    0x8a15002b,
    "UPDATE_NOT_APPLICABLE",
    tk(
      "O winget não achou uma atualização que sirva para este PC. O programa pode já estar na versão mais nova.",
    ),
  ],
  [
    0x8a150056,
    "INSTALLER_PROHIBITS_ELEVATION",
    tk(
      "Este instalador não roda como administrador. Abra o WinCare sem “Executar como administrador” e tente de novo.",
    ),
  ],
  [0x8a150101, "INSTALL_PACKAGE_IN_USE", tk("O programa está aberto. Feche-o e tente de novo.")],
  [
    0x8a150102,
    "INSTALL_INSTALL_IN_PROGRESS",
    tk("Outra instalação está em andamento. Tente de novo quando ela terminar."),
  ],
  [
    0x8a150103,
    "INSTALL_FILE_IN_USE",
    tk("Um arquivo do programa está em uso. Feche o programa e tente de novo."),
  ],
  [0x8a150105, "INSTALL_DISK_FULL", tk("Falta espaço em disco para a atualização.")],
  [
    0x8a150107,
    "INSTALL_NO_NETWORK",
    tk("A atualização precisa de internet. Conecte-se e tente de novo."),
  ],
  [
    0x8a150109,
    "INSTALL_REBOOT_REQUIRED_TO_FINISH",
    tk("Reinicie o PC para concluir a atualização."),
  ],
  [0x8a15010a, "INSTALL_REBOOT_REQUIRED_FOR_INSTALL", tk("Reinicie o PC e tente de novo.")],
  [0x8a15010b, "INSTALL_REBOOT_INITIATED", tk("O PC vai reiniciar para concluir a atualização.")],
  [0x8a15010c, "INSTALL_CANCELLED_BY_USER", tk("A atualização foi cancelada.")],
  [0x8a15010e, "INSTALL_DOWNGRADE", tk("Já existe uma versão mais nova deste programa instalada.")],
  [
    0x8a15010f,
    "INSTALL_BLOCKED_BY_POLICY",
    tk("As políticas da organização bloqueiam esta instalação."),
  ],
  [
    0x8a150111,
    "INSTALL_PACKAGE_IN_USE_BY_APPLICATION",
    tk("Outro programa está usando este. Feche-o e tente de novo."),
  ],
];
const CODE_TEXT = new Map(WINGET_CODES.map(([code, , text]) => [code | 0, text]));
/** O programa foi atualizado; só falta reiniciar (o winget não sai com 0). */
const DONE_NEEDS_RESTART = new Set([0x8a150109 | 0, 0x8a15010b | 0]);

/** HRESULT como "0x8A150101" (o formato da documentação e do `winget error`). */
const hexCode = (code) => `0x${((code | 0) >>> 0).toString(16).toUpperCase().padStart(8, "0")}`;
const isHresult = (code) => (code | 0) < 0;

function describeCode(code) {
  const known = CODE_TEXT.get(code | 0);
  return (
    (known && t(known)) ||
    t("O winget terminou com o código {v}.", { v: isHresult(code) ? hexCode(code) : code })
  );
}

/*
 * Fila de atualizações no processo principal: continua rodando ao trocar de
 * tela (ou com a janela fechada na bandeja). Um programa por vez.
 * - enqueueUpdates: só aceita ids da última lista do winget; o renderer nunca
 *   manda nome, versão ou argumento — só o id, e o item vem de `known`;
 * - cancelQueue: cancela os que ainda esperam; o instalador em andamento
 *   sempre termina (parar no meio pode deixar o programa quebrado);
 * - no fim, um resumo: quantos foram atualizados, falharam ou foram
 *   cancelados, com o motivo de cada falha.
 */
const queue = {
  pending: [],
  current: null,
  results: [],
  startedAt: 0,
  finishedAt: 0,
};
let hooks = { onChange: () => {}, onItemDone: () => {}, onFinished: () => {} };

/** Liga a fila ao app: aviso de mudança (tela), histórico e aviso do fim. */
function setQueueHooks(next = {}) {
  hooks = { ...hooks, ...next };
}

const publicItem = (item) => ({ id: item.id, name: item.name, available: item.available });

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * Resumo do lote: "5 atualizados, 1 falhou" + o motivo de cada falha.
 * Puro (testado em electron/tests/program-updates.test.cjs).
 */
function summarizeQueue(results) {
  const count = (status) => results.filter((r) => r.status === status).length;
  const updated = count("updated");
  const failed = count("failed");
  const cancelled = count("cancelled");
  const parts = [];
  if (updated) parts.push(tn(updated, "{n} atualizado", "{n} atualizados"));
  if (failed) parts.push(tn(failed, "{n} falhou", "{n} falharam"));
  if (cancelled) parts.push(tn(cancelled, "{n} cancelado", "{n} cancelados"));
  const failures = results
    .filter((r) => r.status === "failed")
    .map((r) => ({ id: r.id, name: r.name, message: r.message }));
  const restart = results.some((r) => r.status === "updated" && r.restartRequired);
  return {
    updated,
    failed,
    cancelled,
    restartRequired: restart,
    title: parts.join(", ") || t("Nada foi atualizado"),
    text: [
      parts.join(", ") || t("Nada foi atualizado"),
      ...failures.map((f) => `${f.name}: ${f.message}`),
      restart ? t("Reinicie o PC para concluir algumas atualizações.") : "",
    ]
      .filter(Boolean)
      .join("\n"),
    failures,
  };
}

function queueState() {
  const running = !!queue.current || queue.pending.length > 0;
  const finished = !running && queue.results.length > 0;
  return {
    running,
    current: queue.current ? publicItem(queue.current) : null,
    pending: queue.pending.map(publicItem),
    results: queue.results.map((r) => ({ ...r })),
    total: queue.results.length + queue.pending.length + (queue.current ? 1 : 0),
    startedAt: queue.startedAt || null,
    finishedAt: finished ? queue.finishedAt : null,
    summary: finished ? summarizeQueue(queue.results) : null,
  };
}

const changed = () => {
  try {
    hooks.onChange(queueState());
  } catch {
    /* tela fechada */
  }
};

/** Roda o winget para um programa da lista (os argumentos são fixos; o id vem de `known`). */
async function upgradeOne(item) {
  const out = await runWinget(
    [
      "upgrade",
      "--id",
      item.id,
      "--exact",
      "--silent",
      "--accept-package-agreements",
      "--accept-source-agreements",
      "--disable-interactivity",
    ],
    UPGRADE_TIMEOUT_MS,
  );
  if (out.code === 0 || DONE_NEEDS_RESTART.has(out.code | 0)) {
    known.delete(item.id);
    lastParsed = lastParsed.filter((i) => i.id !== item.id);
    return {
      ok: true,
      id: item.id,
      name: item.name,
      version: item.available,
      ...(out.code === 0 ? {} : { restartRequired: true, message: describeCode(out.code) }),
    };
  }
  return {
    ok: false,
    id: item.id,
    name: item.name,
    reason: out.timedOut ? "timeout" : "winget-failed",
    code: out.code,
    message: out.timedOut
      ? t("A atualização passou de 20 minutos e foi interrompida.")
      : describeCode(out.code),
  };
}

async function runQueue() {
  if (busy) return;
  busy = true;
  try {
    while (queue.pending.length) {
      queue.current = queue.pending.shift();
      changed();
      let out;
      try {
        out = await upgradeOne(queue.current);
      } catch (error) {
        out = {
          ok: false,
          id: queue.current.id,
          name: queue.current.name,
          reason: "error",
          message: error instanceof Error ? error.message : t("Falha inesperada."),
        };
      }
      queue.results.push({
        ...publicItem(queue.current),
        status: out.ok ? "updated" : "failed",
        message: out.message || null,
        restartRequired: !!out.restartRequired,
      });
      try {
        hooks.onItemDone(out);
      } catch {
        /* histórico não para a fila */
      }
      queue.current = null;
    }
  } finally {
    busy = false;
    queue.current = null;
    queue.finishedAt = Date.now();
  }
  changed();
  try {
    hooks.onFinished(queueState());
  } catch {
    /* aviso do fim é opcional */
  }
}

/**
 * Põe programas na fila. Aceita só ids (texto) que estão na última lista do
 * winget; os outros voltam em `rejected`. Repetidos são ignorados.
 */
function enqueueUpdates({ ids } = {}) {
  if (process.platform !== "win32") return { ok: false, reason: "not-windows", ...queueState() };
  const list = Array.isArray(ids) ? ids : [];
  const rejected = [];
  const idle = !queue.current && !queue.pending.length;
  if (idle) {
    // Lote novo: o resumo anterior sai.
    queue.results = [];
    queue.startedAt = Date.now();
    queue.finishedAt = 0;
  }
  const taken = new Set([
    ...queue.pending.map((p) => p.id),
    ...(queue.current ? [queue.current.id] : []),
    ...queue.results.filter((r) => r.status !== "cancelled").map((r) => r.id),
  ]);
  for (const raw of list) {
    const id = typeof raw === "string" ? raw : "";
    const item = known.get(id);
    if (!item) {
      rejected.push(String(raw).slice(0, 140));
      continue;
    }
    if (taken.has(id)) continue;
    taken.add(id);
    queue.pending.push(item);
  }
  changed();
  void runQueue();
  return {
    ok: rejected.length === 0,
    rejected,
    ...(rejected.length ? { message: t("Atualize a lista e tente de novo.") } : {}),
    ...queueState(),
  };
}

/** Cancela os que ainda esperam; o que está instalando agora termina. */
function cancelQueue() {
  const cancelled = queue.pending.splice(0);
  for (const item of cancelled) {
    queue.results.push({
      ...publicItem(item),
      status: "cancelled",
      message: null,
      restartRequired: false,
    });
  }
  if (!queue.current) queue.finishedAt = Date.now();
  changed();
  return { ok: true, cancelled: cancelled.length, ...queueState() };
}

/** A tela fechou o resumo do último lote. */
function dismissSummary() {
  if (!queue.current && !queue.pending.length) {
    queue.results = [];
    queue.startedAt = 0;
    queue.finishedAt = 0;
  }
  changed();
  return queueState();
}

/** Atualização em andamento ou na fila (a janela escondida não é liberada). */
const isUpdating = () => !!queue.current || queue.pending.length > 0;

/** Só para testes: lista conhecida sem rodar o winget. */
function setKnownForTest(items) {
  lastParsed = items;
  lastSkipped = [];
  known = new Map(items.map((i) => [i.id, i]));
}

module.exports = {
  WINGET_CODES,
  cancelQueue,
  describeCode,
  dismissSummary,
  enqueueUpdates,
  hexCode,
  ignoreUpdate,
  initProgramUpdates,
  isUpdating,
  listProgramUpdates,
  parseWingetUpgrade,
  parseWingetTable,
  queueState,
  restoreUpdate,
  setKnownForTest,
  setQueueHooks,
  summarizeQueue,
};
