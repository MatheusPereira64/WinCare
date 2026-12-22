import { useSyncExternalStore } from "react";

import type { Recommendation } from "./recommendations";

/** Avisos do sino: o que o app já descobriu, sem leitura nova. */
interface Notices {
  /** null: ainda analisando. */
  recommendations: Recommendation[] | null;
  /** Versão nova do WinCare. */
  update: string | null;
  seen: string[];
}

const KEY = "wincare:notices-seen";

function readSeen(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

const EMPTY: Notices = { recommendations: null, update: null, seen: [] };
let state: Notices = typeof window === "undefined" ? EMPTY : { ...EMPTY, seen: readSeen() };
const listeners = new Set<() => void>();

function set(patch: Partial<Notices>) {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

export function publishRecommendations(recommendations: Recommendation[]) {
  if (JSON.stringify(recommendations) === JSON.stringify(state.recommendations)) return;
  set({ recommendations });
}

export function publishAppUpdate(update: string | null) {
  if (update !== state.update) set({ update });
}

export const noticeIds = (s: Pick<Notices, "recommendations" | "update">) => [
  ...(s.update ? [`update:${s.update}`] : []),
  ...(s.recommendations ?? []).map((r) => r.id),
];

/** Marca como vistos só os atuais: um problema que voltar conta de novo. */
export function markNoticesSeen() {
  const seen = noticeIds(state);
  try {
    localStorage.setItem(KEY, JSON.stringify(seen));
  } catch {
    // Sem armazenamento: vale até fechar.
  }
  set({ seen });
}

export const useNotices = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => state,
    () => EMPTY,
  );
