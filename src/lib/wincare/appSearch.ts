import { useSyncExternalStore } from "react";
import {
  BellRing,
  Download,
  Keyboard,
  Palette,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";

import { CONSOLE_ITEM, NAV_ITEMS, SETTINGS_ITEM, TOOL_PAGES, type NavItem } from "./navigation";
import { TOOLS } from "./tools";
import type { ToolCategory } from "./types";

import { t } from "@/lib/i18n";

export type SettingsTab =
  "general" | "appearance" | "background" | "updates" | "keyboard" | "advanced";

export const SETTINGS_TABS: {
  id: SettingsTab;
  icon: NavItem["icon"];
  label: string;
  /** O que tem dentro, para a busca. */
  keywords: string;
}[] = [
  {
    id: "general",
    icon: SlidersHorizontal,
    get label() {
      return t("Geral");
    },
    get keywords() {
      return t("Idioma, segurança, avisos e introdução");
    },
  },
  {
    id: "appearance",
    icon: Palette,
    get label() {
      return t("Aparência");
    },
    get keywords() {
      return t("Tema claro ou escuro, cores e tamanho");
    },
  },
  {
    id: "background",
    icon: BellRing,
    get label() {
      return t("Segundo plano");
    },
    get keywords() {
      return t("Bandeja, alertas e abrir com o Windows");
    },
  },
  {
    id: "updates",
    icon: Download,
    get label() {
      return t("Atualizações");
    },
    get keywords() {
      return t("Versão do WinCare");
    },
  },
  {
    id: "keyboard",
    icon: Keyboard,
    get label() {
      return t("Teclado");
    },
    get keywords() {
      return t("Atalhos de teclado");
    },
  },
  {
    id: "advanced",
    icon: ShieldCheck,
    get label() {
      return t("Avançado");
    },
    get keywords() {
      return t("Permissão de administrador e dados salvos");
    },
  },
];

/* O que a busca (ou um aviso) pediu para abrir dentro de uma tela. */
interface Target {
  tool: string | null;
  settings: SettingsTab;
}
let target: Target = { tool: null, settings: "general" };
const listeners = new Set<() => void>();

export function openTarget(next: Partial<Target>) {
  target = { ...target, ...next };
  listeners.forEach((listener) => listener());
}

/** Ao sair da tela, o pedido não fica guardado para a próxima visita. */
export function clearTargetsOutside(pathname: string) {
  const tool = ["/ferramentas", CONSOLE_ITEM.url].includes(pathname) ? target.tool : null;
  const settings = pathname === SETTINGS_ITEM.url ? target.settings : "general";
  if (tool !== target.tool || settings !== target.settings) openTarget({ tool, settings });
}

export const useTarget = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => target,
    () => target,
  );

export interface SearchResult {
  id: string;
  title: string;
  detail: string;
  kind: "page" | "tool" | "settings";
  icon?: NavItem["icon"];
  category?: ToolCategory;
  to: string;
  tool?: string;
  settings?: SettingsTab;
}

/** Já têm lugar próprio numa tela: a busca leva direto para lá. */
const TOOL_HOME: Record<string, string> = { temp: "/limpeza", speedtest: "/redes" };

const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

function allResults(): SearchResult[] {
  const page = (item: NavItem & { hint?: string }): SearchResult => ({
    id: `page:${item.url}`,
    title: item.title,
    detail: item.hint ?? "",
    kind: "page",
    icon: item.icon,
    to: item.url,
  });
  return [
    ...[...NAV_ITEMS, ...TOOL_PAGES, SETTINGS_ITEM, CONSOLE_ITEM].map(page),
    ...SETTINGS_TABS.map((tab): SearchResult => ({
      id: `settings:${tab.id}`,
      title: tab.label,
      detail: tab.keywords,
      kind: "settings",
      icon: tab.icon,
      to: SETTINGS_ITEM.url,
      settings: tab.id,
    })),
    ...TOOLS.map((tool): SearchResult => ({
      id: `tool:${tool.id}`,
      title: tool.name,
      detail: tool.description,
      kind: "tool",
      category: tool.category,
      to: TOOL_HOME[tool.id] ?? "/ferramentas",
      tool: TOOL_HOME[tool.id] ? undefined : tool.id,
    })),
  ];
}

/** Todas as palavras precisam aparecer; quem casa no nome vem primeiro. */
export function searchApp(query: string, limit = 8): SearchResult[] {
  const words = plain(query).split(/\s+/).filter(Boolean);
  const all = allResults();
  if (words.length === 0) return all.filter((r) => r.kind === "page").slice(0, limit);
  return all
    .map((result) => {
      const title = plain(result.title);
      const text = `${title} ${plain(result.detail)}`;
      if (!words.every((word) => text.includes(word))) return null;
      const score = title.startsWith(words[0])
        ? 0
        : words.every((word) => title.includes(word))
          ? 1
          : 2;
      return { result, score };
    })
    .filter((r) => r !== null)
    .sort((a, b) => a.score - b.score)
    .slice(0, limit)
    .map((r) => r.result);
}
