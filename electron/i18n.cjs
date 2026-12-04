/*
 * Idioma do processo principal (bandeja, notificações, mensagens que a tela
 * mostra): os mesmos catálogos da interface (electron/locales), com o texto
 * em português como chave. Ver src/lib/i18n.ts.
 *
 * Na primeira vez o idioma vem do Windows (app.getPreferredSystemLanguages) e
 * fica salvo em userData/locale.json; a tela troca por wincare:setLocale.
 */
const fs = require("fs");
const path = require("path");

const CATALOGS = {
  "pt-BR": null,
  en: require("./locales/en.json"),
  es: require("./locales/es.json"),
};
const INTL = { "pt-BR": "pt-BR", en: "en-US", es: "es-ES" };

let current = "pt-BR";
let file = null;
const listeners = new Set();

const isLocale = (value) => value === "pt-BR" || value === "en" || value === "es";

/** Idioma suportado para as preferências do sistema ("pt-PT" → pt-BR; francês → en). */
function matchLocale(tags) {
  for (const tag of tags || []) {
    const lang = String(tag).toLowerCase().split(/[-_]/)[0];
    if (lang === "pt") return "pt-BR";
    if (lang === "es") return "es";
    if (lang === "en") return "en";
  }
  return "en";
}

const fill = (text, vars) =>
  vars ? text.replace(/\{(\w+)\}/g, (m, key) => (key in vars ? String(vars[key]) : m)) : text;

function t(source, vars) {
  const table = CATALOGS[current];
  return fill((table && table[source]) || source, vars);
}

function tn(n, one, many, vars) {
  return t(n === 1 ? one : many, { n: n.toLocaleString(INTL[current]), ...vars });
}

/**
 * Marca uma frase para tradução sem traduzir agora (tabelas montadas ao
 * carregar o módulo): guarde o texto e chame t(texto) na hora de mostrar.
 * O npm run i18n:check encontra as frases marcadas assim.
 */
const tk = (source) => source;

const intlLocale = () => INTL[current];
const getLocale = () => current;

/**
 * Lê o idioma salvo; sem escolha salva, detecta pelo Windows e salva
 * (`detected: true`). `app`: o app do Electron.
 */
function initLocale(app) {
  file = path.join(app.getPath("userData"), "locale.json");
  try {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    if (isLocale(saved?.locale)) {
      current = saved.locale;
      return { locale: current, detected: !!saved.detected };
    }
  } catch {
    /* primeira vez */
  }
  let tags = [];
  try {
    tags = app.getPreferredSystemLanguages?.() || [];
  } catch {
    tags = [];
  }
  if (!tags.length) tags = [app.getLocale?.() || ""];
  current = matchLocale(tags);
  save({ locale: current, detected: true, from: tags.slice(0, 3) });
  return { locale: current, detected: true };
}

function save(data) {
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data));
  } catch {
    /* sem gravar, vale até fechar */
  }
}

/** A tela trocou o idioma: salva e avisa quem desenha texto aqui (bandeja). */
function setLocale(locale) {
  if (!isLocale(locale)) return false;
  current = locale;
  save({ locale, detected: false });
  listeners.forEach((listener) => listener(locale));
  return true;
}

const onLocaleChange = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

module.exports = {
  getLocale,
  initLocale,
  intlLocale,
  matchLocale,
  onLocaleChange,
  setLocale,
  t,
  tk,
  tn,
};
