import { getNative } from "./bridge";

import { t } from "@/lib/i18n";
export interface ProgramUpdate {
  /** Id do winget ("Git.Git"); é tudo o que o renderer manda de volta. */
  id: string;
  name: string;
  version: string | null;
  available: string;
  source: string | null;
}

/** Atualização que o usuário escolheu não ver (só uma versão ou todas). */
export interface IgnoredProgramUpdate {
  id: string;
  name: string;
  mode: "version" | "all";
  /** Versão ignorada (modo "version"). */
  version: string | null;
  /** Versão oferecida agora pelo winget (null se não apareceu na última busca). */
  available: string | null;
}

export interface ProgramUpdateList {
  ok: boolean;
  reason?: string;
  items: ProgramUpdate[];
  at?: number;
  /** Linhas que o winget cortou ou que não deu para ler: nunca são atualizadas por aqui. */
  skipped?: number;
  skippedNames?: string[];
  ignored?: IgnoredProgramUpdate[];
}

export interface ProgramUpdateQueueItem {
  id: string;
  name: string;
  available: string;
}

export interface ProgramUpdateQueueResult extends ProgramUpdateQueueItem {
  status: "updated" | "failed" | "cancelled";
  /** Motivo da falha (ou aviso de reiniciar numa atualização que deu certo). */
  message: string | null;
  restartRequired: boolean;
}

export interface ProgramUpdateSummary {
  updated: number;
  failed: number;
  cancelled: number;
  restartRequired: boolean;
  /** "5 atualizados, 1 falhou" */
  title: string;
  text: string;
  failures: { id: string; name: string; message: string }[];
}

/** Fila do processo principal (electron/program-updates.cjs): continua ao trocar de tela. */
export interface ProgramUpdateQueueState {
  running: boolean;
  current: ProgramUpdateQueueItem | null;
  pending: ProgramUpdateQueueItem[];
  results: ProgramUpdateQueueResult[];
  total: number;
  startedAt: number | null;
  /** Preenchido quando o lote termina (até fechar o resumo). */
  finishedAt: number | null;
  summary: ProgramUpdateSummary | null;
}

interface UpdatesBridge {
  programUpdates?: () => Promise<ProgramUpdateList>;
  programUpdateEnqueue?: (
    ids: string[],
  ) => Promise<ProgramUpdateQueueState & { rejected?: string[]; message?: string }>;
  programUpdateCancel?: () => Promise<ProgramUpdateQueueState>;
  programUpdateState?: () => Promise<ProgramUpdateQueueState>;
  programUpdateDismiss?: () => Promise<ProgramUpdateQueueState>;
  onProgramUpdateQueue?: (handler: (state: ProgramUpdateQueueState) => void) => () => void;
  programUpdateIgnore?: (
    id: string,
    mode: "version" | "all",
  ) => Promise<ProgramUpdateList & { reason?: string }>;
  programUpdateRestore?: (id: string) => Promise<ProgramUpdateList & { reason?: string }>;
}

const native = () => getNative() as (ReturnType<typeof getNative> & UpdatesBridge) | null;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

let demo: ProgramUpdate[] = [
  { id: "Git.Git", name: "Git", version: "2.56.0", available: "2.56.1", source: "winget" },
  {
    id: "Mozilla.Firefox",
    name: "Mozilla Firefox",
    version: "144.0",
    available: "145.0.1",
    source: "winget",
  },
  {
    id: "Zoom.Zoom",
    name: "Zoom Workplace",
    version: "7.1.9",
    available: "7.2.5",
    source: "winget",
  },
  {
    id: "VideoLAN.VLC",
    name: "VLC media player",
    version: "3.0.20",
    available: "3.0.22",
    source: "winget",
  },
];

/** A lista do winget demora (10–30 s): guarda por 30 min entre as telas. */
const CACHE_MS = 30 * 60 * 1000;
let cache: ProgramUpdateList | null = null;

export function cachedProgramUpdates() {
  return cache && cache.at && Date.now() - cache.at < CACHE_MS ? cache : null;
}

export async function listProgramUpdates(force = false): Promise<ProgramUpdateList> {
  const hit = !force && cachedProgramUpdates();
  if (hit) return hit;
  const bridge = native();
  let out: ProgramUpdateList;
  if (bridge?.programUpdates) {
    out = await bridge.programUpdates();
  } else if (bridge) {
    out = { ok: false, reason: "unsupported", items: [] };
  } else {
    await wait(600);
    out = { ok: true, ...demoList(), at: Date.now() };
  }
  if (out.ok) cache = { ...out, at: out.at ?? Date.now() };
  return out;
}

/* ------------------------------ Ignorados ------------------------------ */

const DEMO_IGNORED_KEY = "wincare-demo-ignored-updates";
/** Um programa da demonstração que o winget "cortou" (mostra o aviso de linhas ilegíveis). */
const DEMO_SKIPPED = ["Microsoft Visual C++ 2015-2022 Redistributable"];

function demoIgnored(): Record<
  string,
  { name: string; mode: "version" | "all"; version: string | null }
> {
  try {
    return JSON.parse(localStorage.getItem(DEMO_IGNORED_KEY) || "{}");
  } catch {
    return {};
  }
}

function demoList() {
  const rules = demoIgnored();
  const hidden = (p: ProgramUpdate) =>
    !!rules[p.id] && (rules[p.id].mode === "all" || rules[p.id].version === p.available);
  return {
    items: demo.filter((p) => !hidden(p)),
    ignored: Object.entries(rules).map(([id, rule]) => ({
      id,
      ...rule,
      available: demo.find((p) => p.id === id)?.available ?? null,
    })),
    skipped: DEMO_SKIPPED.length,
    skippedNames: DEMO_SKIPPED,
  };
}

function keepList(out: ProgramUpdateList) {
  if (out.ok !== false || out.items.length) cache = { ...out, ok: true, at: out.at ?? Date.now() };
  return cache ?? out;
}

/**
 * Ignora a atualização de um programa da lista: só a versão oferecida agora
 * ou todas as versões. Vale depois de reiniciar e também para "Atualizar todos".
 */
export async function ignoreProgramUpdate(id: string, mode: "version" | "all") {
  const bridge = native();
  if (bridge?.programUpdateIgnore) return keepList(await bridge.programUpdateIgnore(id, mode));
  const item = demo.find((p) => p.id === id);
  if (item) {
    const rules = demoIgnored();
    rules[id] = { name: item.name, mode, version: mode === "version" ? item.available : null };
    localStorage.setItem(DEMO_IGNORED_KEY, JSON.stringify(rules));
  }
  return keepList({ ok: true, ...demoList(), at: Date.now() });
}

/** Volta a mostrar a atualização de um programa ignorado. */
export async function restoreProgramUpdate(id: string) {
  const bridge = native();
  if (bridge?.programUpdateRestore) return keepList(await bridge.programUpdateRestore(id));
  const rules = demoIgnored();
  delete rules[id];
  localStorage.setItem(DEMO_IGNORED_KEY, JSON.stringify(rules));
  return keepList({ ok: true, ...demoList(), at: Date.now() });
}

/* ------------------------------ Fila ------------------------------ */

const EMPTY_QUEUE: ProgramUpdateQueueState = {
  running: false,
  current: null,
  pending: [],
  results: [],
  total: 0,
  startedAt: null,
  finishedAt: null,
  summary: null,
};

let queueState: ProgramUpdateQueueState = EMPTY_QUEUE;
const queueListeners = new Set<() => void>();
let subscribed = false;

function setQueueState(next: ProgramUpdateQueueState) {
  queueState = next;
  // Atualizado sai da lista guardada (ao voltar para a tela ele não reaparece).
  const updated = new Set(next.results.filter((r) => r.status === "updated").map((r) => r.id));
  if (cache && updated.size) {
    cache = { ...cache, items: cache.items.filter((p) => !updated.has(p.id)) };
  }
  queueListeners.forEach((listener) => listener());
}

/** Assina os avisos da fila uma vez por sessão da janela. */
function ensureSubscribed() {
  if (subscribed) return;
  subscribed = true;
  const bridge = native();
  if (bridge?.onProgramUpdateQueue) {
    bridge.onProgramUpdateQueue(setQueueState);
    void bridge.programUpdateState?.().then(setQueueState, () => {});
  }
}

export function subscribeProgramUpdateQueue(listener: () => void) {
  ensureSubscribed();
  queueListeners.add(listener);
  return () => {
    queueListeners.delete(listener);
  };
}

export const getProgramUpdateQueue = () => queueState;

/* Demonstração: a mesma fila, simulada aqui (continua ao trocar de tela). */
const DEMO_FAIL: Record<string, string> = {
  get "Zoom.Zoom"() {
    return t("O programa está aberto. Feche-o e tente de novo.");
  },
};
let demoQueue: ProgramUpdate[] = [];
let demoCurrent: ProgramUpdate | null = null;
let demoResults: ProgramUpdateQueueResult[] = [];
let demoStartedAt: number | null = null;

function demoSnapshot(): ProgramUpdateQueueState {
  const running = !!demoCurrent || demoQueue.length > 0;
  const finished = !running && demoResults.length > 0;
  const item = (p: ProgramUpdate) => ({ id: p.id, name: p.name, available: p.available });
  return {
    running,
    current: demoCurrent ? item(demoCurrent) : null,
    pending: demoQueue.map(item),
    results: demoResults,
    total: demoResults.length + demoQueue.length + (demoCurrent ? 1 : 0),
    startedAt: demoStartedAt,
    finishedAt: finished ? Date.now() : null,
    summary: finished ? summarizeDemo(demoResults) : null,
  };
}

function summarizeDemo(results: ProgramUpdateQueueResult[]): ProgramUpdateSummary {
  const count = (status: ProgramUpdateQueueResult["status"]) =>
    results.filter((r) => r.status === status).length;
  const [updated, failed, cancelled] = [count("updated"), count("failed"), count("cancelled")];
  const n = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`;
  const title =
    [
      updated ? n(updated, "atualizado", "atualizados") : "",
      failed ? n(failed, "falhou", "falharam") : "",
      cancelled ? n(cancelled, "cancelado", "cancelados") : "",
    ]
      .filter(Boolean)
      .join(", ") || t("Nada foi atualizado");
  const failures = results
    .filter((r) => r.status === "failed")
    .map((r) => ({ id: r.id, name: r.name, message: r.message ?? "" }));
  return {
    updated,
    failed,
    cancelled,
    restartRequired: false,
    title,
    text: [title, ...failures.map((f) => `${f.name}: ${f.message}`)].join("\n"),
    failures,
  };
}

async function demoRun() {
  if (demoCurrent) return;
  while (demoQueue.length) {
    demoCurrent = demoQueue.shift() ?? null;
    setQueueState(demoSnapshot());
    await wait(1500);
    if (!demoCurrent) break;
    const fail = DEMO_FAIL[demoCurrent.id];
    demoResults = [
      ...demoResults,
      {
        id: demoCurrent.id,
        name: demoCurrent.name,
        available: demoCurrent.available,
        status: fail ? "failed" : "updated",
        message: fail ?? null,
        restartRequired: false,
      },
    ];
    if (!fail) demo = demo.filter((p) => p.id !== demoCurrent?.id);
    demoCurrent = null;
  }
  setQueueState(demoSnapshot());
}

/**
 * Põe programas na fila (só os ids). O processo principal aceita apenas ids
 * da última lista do winget e roda um por vez, mesmo fora desta tela.
 */
export async function enqueueProgramUpdates(
  ids: string[],
): Promise<{ ok: boolean; rejected: string[]; message?: string }> {
  ensureSubscribed();
  const bridge = native();
  if (bridge?.programUpdateEnqueue) {
    const out = await bridge.programUpdateEnqueue(ids);
    setQueueState(out);
    return { ok: !out.rejected?.length, rejected: out.rejected ?? [], message: out.message };
  }
  if (bridge) return { ok: false, rejected: ids, message: t("Atualize o WinCare.") };
  if (!demoCurrent && !demoQueue.length) {
    demoResults = [];
    demoStartedAt = Date.now();
  }
  const taken = new Set([
    ...demoQueue.map((p) => p.id),
    demoCurrent?.id,
    ...demoResults.map((r) => r.id),
  ]);
  const rejected: string[] = [];
  for (const id of ids) {
    const item = demo.find((p) => p.id === id);
    if (!item) rejected.push(id);
    else if (!taken.has(id)) demoQueue.push(item);
  }
  setQueueState(demoSnapshot());
  void demoRun();
  return { ok: !rejected.length, rejected };
}

/** Cancela os que ainda esperam; o que está instalando agora termina. */
export async function cancelProgramUpdates() {
  const bridge = native();
  if (bridge?.programUpdateCancel) {
    setQueueState(await bridge.programUpdateCancel());
    return;
  }
  demoResults = [
    ...demoResults,
    ...demoQueue.map((p) => ({
      id: p.id,
      name: p.name,
      available: p.available,
      status: "cancelled" as const,
      message: null,
      restartRequired: false,
    })),
  ];
  demoQueue = [];
  setQueueState(demoSnapshot());
}

/** Fecha o resumo do último lote. */
export async function dismissProgramUpdateSummary() {
  const bridge = native();
  if (bridge?.programUpdateDismiss) {
    setQueueState(await bridge.programUpdateDismiss());
    return;
  }
  if (!demoCurrent && !demoQueue.length) demoResults = [];
  setQueueState(demoCurrent || demoQueue.length ? demoSnapshot() : EMPTY_QUEUE);
}
