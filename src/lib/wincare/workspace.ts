import { useSyncExternalStore } from "react";

import { CONSOLE_ITEM, NAV_ITEMS } from "./navigation";

/** Home: o essencial em linguagem simples. Admin: tudo o que é técnico. */
export type Workspace = "home" | "admin";

/** O modo segue a tela aberta; telas que existem nos dois mantêm o atual. */
export function workspaceFor(pathname: string, current: Workspace): Workspace {
  if (pathname === CONSOLE_ITEM.url) return "admin";
  return NAV_ITEMS.some((item) => item.url === pathname) ? "home" : current;
}

let workspace: Workspace = "home";
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export function syncWorkspace(pathname: string) {
  const next = workspaceFor(pathname, workspace);
  if (next === workspace) return;
  workspace = next;
  listeners.forEach((listener) => listener());
}

export const useWorkspace = () =>
  useSyncExternalStore(
    subscribe,
    () => workspace,
    () => "home" as const,
  );
