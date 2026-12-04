/*
 * Idiomas: catálogos completos (npm run i18n:check) e o idioma do processo
 * principal (detecção na primeira vez, escolha salva, plural e variáveis).
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { check } = require("../../scripts/i18n-check.cjs");

const fresh = () => {
  delete require.cache[require.resolve("../i18n.cjs")];
  return require("../i18n.cjs");
};

const fakeApp = (dir, languages) => ({
  getPath: () => dir,
  getPreferredSystemLanguages: () => languages,
  getLocale: () => "",
});

test("catálogos: toda frase traduzida em inglês e espanhol, com as mesmas variáveis", () => {
  const r = check();
  assert.ok(r.keys.size > 2000, `poucas frases encontradas (${r.keys.size})`);
  for (const lang of ["en", "es"]) {
    assert.deepEqual(r.missing[lang], [], `${lang}: faltam traduções (npm run i18n:check)`);
    assert.deepEqual(r.badVars[lang], [], `${lang}: variáveis diferentes da frase original`);
  }
  assert.deepEqual(r.technical, [], "comando ou código dentro de t()");
  assert.deepEqual(
    r.leftovers.map((l) => `${l.where} ${l.text}`),
    [],
    "texto em português fora de t()",
  );
});

test("catálogos: tradução não fica vazia nem perde os espaços das frases montadas em pedaços", () => {
  for (const lang of ["en", "es"]) {
    const cat = require(`../locales/${lang}.json`);
    for (const [pt, translated] of Object.entries(cat)) {
      assert.equal(typeof translated, "string", `${lang}: ${pt}`);
      assert.ok(translated.trim() || !pt.trim(), `${lang}: vazia para "${pt}"`);
      // Espaço no começo/fim faz parte de frases montadas em pedaços.
      assert.equal(/^\s/.test(translated), /^\s/.test(pt), `${lang}: espaço inicial em "${pt}"`);
      assert.equal(/\s$/.test(translated), /\s$/.test(pt), `${lang}: espaço final em "${pt}"`);
    }
  }
});

test("detecção: primeira vez segue o idioma do Windows e salva a escolha", () => {
  const cases = [
    [["es-MX", "en-US"], "es"],
    [["pt-PT"], "pt-BR"],
    [["pt-BR"], "pt-BR"],
    [["en-GB"], "en"],
    [["fr-FR", "de-DE"], "en"],
    [[], "en"],
  ];
  for (const [languages, expected] of cases) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wincare-i18n-"));
    const i18n = fresh();
    const r = i18n.initLocale(fakeApp(dir, languages));
    assert.deepEqual(r, { locale: expected, detected: true }, languages.join(","));
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "locale.json"), "utf8"));
    assert.equal(saved.locale, expected);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("escolha em Configurações vale mais que o idioma do Windows", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wincare-i18n-"));
  let i18n = fresh();
  i18n.initLocale(fakeApp(dir, ["pt-BR"]));
  const seen = [];
  i18n.onLocaleChange((l) => seen.push(l));
  assert.equal(i18n.setLocale("es"), true);
  assert.equal(i18n.setLocale("fr"), false, "idioma não suportado é ignorado");
  assert.deepEqual(seen, ["es"]);

  // Reabriu o app: continua em espanhol, mesmo com o Windows em português.
  i18n = fresh();
  assert.deepEqual(i18n.initLocale(fakeApp(dir, ["pt-BR"])), { locale: "es", detected: false });
  fs.rmSync(dir, { recursive: true, force: true });
});

test("t/tn: variáveis, plural com número no formato do idioma e fallback em português", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wincare-i18n-"));
  const i18n = fresh();
  i18n.initLocale(fakeApp(dir, ["pt-BR"]));
  assert.equal(i18n.tn(1, "{n} programa", "{n} programas"), "1 programa");
  assert.equal(i18n.tn(1500, "{n} arquivo", "{n} arquivos"), "1.500 arquivos");

  i18n.setLocale("en");
  assert.equal(i18n.tn(1500, "{n} arquivo", "{n} arquivos"), "1,500 files");
  assert.equal(i18n.t("Abrir WinCare"), "Open WinCare");
  assert.equal(i18n.t("Frase que não existe {x}", { x: 1 }), "Frase que não existe 1");
  assert.equal(i18n.intlLocale(), "en-US");

  i18n.setLocale("es");
  assert.equal(i18n.t("Abrir WinCare"), "Abrir WinCare");
  assert.equal(i18n.t("Configurações"), "Configuración");
  assert.equal(i18n.tn(2, "{n} programa", "{n} programas"), "2 programas");
  fs.rmSync(dir, { recursive: true, force: true });
});
