/**
 * Idiomas do WinCare: português (original), inglês e espanhol.
 *
 * O texto em português É a chave: `t("Atualizar todos")`. Os catálogos em
 * electron/locales/{en,es}.json traduzem a frase inteira (o processo principal
 * usa os mesmos arquivos para a bandeja e as notificações). Frase sem
 * tradução aparece em português — `npm run i18n:check` lista o que falta.
 *
 * Variáveis entre chaves: t("Disco {drive} quase cheio", { drive: "C:" }).
 * Plural: tn(n, "{n} programa", "{n} programas").
 *
 * O idioma é detectado na primeira vez (idioma do Windows no app; do
 * navegador na demonstração) e pode ser trocado na introdução e em
 * Configurações. Trocar redesenha a interface inteira (ver __root.tsx).
 */
import { useSyncExternalStore } from "react";

import en from "../../electron/locales/en.json";
import es from "../../electron/locales/es.json";

export type Locale = "pt-BR" | "en" | "es";

export const LOCALES: { id: Locale; label: string }[] = [
  { id: "pt-BR", label: "Português (Brasil)" },
  { id: "en", label: "English" },
  { id: "es", label: "Español" },
];

const CATALOGS: Record<Locale, Record<string, string> | null> = {
  "pt-BR": null,
  en: en as Record<string, string>,
  es: es as Record<string, string>,
};

const INTL: Record<Locale, string> = { "pt-BR": "pt-BR", en: "en-US", es: "es-ES" };
const STORAGE_KEY = "wincare-locale";

let current: Locale = "pt-BR";
const listeners = new Set<() => void>();

const isLocale = (value: unknown): value is Locale =>
  value === "pt-BR" || value === "en" || value === "es";

/** Idioma suportado para as preferências do sistema ("pt-PT" → pt-BR; francês → en). */
export function matchLocale(tags: readonly string[] | undefined | null): Locale {
  for (const tag of tags ?? []) {
    const lang = String(tag).toLowerCase().split(/[-_]/)[0];
    if (lang === "pt") return "pt-BR";
    if (lang === "es") return "es";
    if (lang === "en") return "en";
  }
  return "en";
}

/** Valores das variáveis: o mesmo que `${valor}` faria (null vira "null"). */
type Vars = Record<string, unknown>;

const fill = (text: string, vars?: Vars) =>
  vars ? text.replace(/\{(\w+)\}/g, (m, key) => (key in vars ? String(vars[key]) : m)) : text;

/** Traduz uma frase em português (a chave) para o idioma atual. */
export function t(source: string, vars?: Vars): string {
  const table = CATALOGS[current];
  return fill(table?.[source] || source, vars);
}

/** Plural: `tn(3, "{n} programa", "{n} programas")` → "3 programs". */
export function tn(n: number, one: string, many: string, vars?: Vars): string {
  return t(n === 1 ? one : many, { n: n.toLocaleString(INTL[current]), ...vars });
}

/** Locale para datas e números (toLocaleString, Intl). */
export const intlLocale = () => INTL[current];

export const getLocale = () => current;

function apply(locale: Locale) {
  current = locale;
  if (typeof document !== "undefined") document.documentElement.lang = INTL[locale];
  listeners.forEach((listener) => listener());
}

type LocaleBridge = {
  locale?: string;
  setLocale?: (locale: Locale) => Promise<unknown>;
};
const bridge = () =>
  typeof window === "undefined"
    ? null
    : ((window as unknown as { wincare?: LocaleBridge }).wincare ?? null);

/**
 * Idioma na abertura: o escolhido antes; senão o detectado. No app, o
 * processo principal já decidiu (idioma do Windows na primeira vez) e manda
 * pelo preload; no navegador, as preferências do navegador.
 */
export function initLocale() {
  if (typeof window === "undefined") return;
  const fromApp = bridge()?.locale;
  let saved: string | null = null;
  try {
    saved = window.localStorage.getItem(STORAGE_KEY);
  } catch {
    /* sem armazenamento */
  }
  const locale = isLocale(fromApp)
    ? fromApp
    : isLocale(saved)
      ? saved
      : matchLocale(navigator.languages?.length ? navigator.languages : [navigator.language]);
  try {
    window.localStorage.setItem(STORAGE_KEY, locale);
  } catch {
    /* sem armazenamento: vale nesta sessão */
  }
  apply(locale);
  // Outra janela (painel da bandeja) trocou o idioma.
  window.addEventListener("storage", (event) => {
    if (event.key === STORAGE_KEY && isLocale(event.newValue) && event.newValue !== current) {
      apply(event.newValue);
    }
  });
}

/** Troca o idioma (introdução e Configurações). */
export function setLocale(locale: Locale) {
  if (!isLocale(locale)) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, locale);
  } catch {
    /* ignore */
  }
  void bridge()?.setLocale?.(locale);
  apply(locale);
}

export function useLocale() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => current,
  );
}
