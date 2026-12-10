/*
 * Idiomas: catálogos completos (npm run i18n:check). Detecção, escolha salva,
 * plural e números do app desktop ficam nos testes do Rust (src-tauri/src/i18n.rs).
 */
const test = require("node:test");
const assert = require("node:assert/strict");

const { check } = require("../../scripts/i18n-check.cjs");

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
    const cat = require(`../../locales/${lang}.json`);
    for (const [pt, translated] of Object.entries(cat)) {
      assert.equal(typeof translated, "string", `${lang}: ${pt}`);
      assert.ok(translated.trim() || !pt.trim(), `${lang}: vazia para "${pt}"`);
      // Espaço no começo/fim faz parte de frases montadas em pedaços.
      assert.equal(/^\s/.test(translated), /^\s/.test(pt), `${lang}: espaço inicial em "${pt}"`);
      assert.equal(/\s$/.test(translated), /\s$/.test(pt), `${lang}: espaço final em "${pt}"`);
    }
  }
});
