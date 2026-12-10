/**
 * Confere as traduções (npm run i18n:check).
 *
 *  1. Toda frase em t()/tn() — na interface (src/) e no processo principal
 *     (electron/) — precisa existir em electron/locales/en.json e es.json, com
 *     as mesmas variáveis ({n}, {drive}…). Falta = erro (sai com 1).
 *  2. Traduções que ninguém usa mais = aviso (limpe com --prune).
 *  3. Texto em português fora de t() (esqueceu de envolver) = erro. Trecho
 *     que é de propósito em português (saída simulada do console, nomes de
 *     pasta) fica entre comentários i18n-ignore-start / i18n-ignore-end.
 *  4. Frase com cara de comando ou código dentro de t() = erro (traduzir
 *     quebraria o comando).
 *
 * Opções: --prune (apaga traduções sem uso), --export-missing (grava
 * i18n-missing.json com o que falta traduzir), --strict (lista todos os
 * textos fora de t()), --broad (heurística mais larga, para revisão manual).
 *
 * O texto em português é a chave; ver src/lib/i18n.ts.
 */
const fs = require("fs");
const path = require("path");
const ts = require("typescript");

const ROOT = path.resolve(__dirname, "..");
const LOCALES_DIR = path.join(ROOT, "electron", "locales");
const LANGS = ["en", "es"];

function listFiles() {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (["node_modules", "tests", "locales", "renderer"].includes(entry.name)) continue;
        walk(full);
      } else if (
        /\.(tsx?|cjs)$/.test(entry.name) &&
        !/\.test\.|routeTree\.gen|\.d\.ts$/.test(entry.name)
      ) {
        out.push(full);
      }
    }
  };
  walk(path.join(ROOT, "src"));
  walk(path.join(ROOT, "electron"));
  return out.filter(
    (f) => !f.endsWith(`${path.sep}lib${path.sep}i18n.ts`) && !f.endsWith(`${path.sep}i18n.cjs`),
  );
}

/** Textos que parecem português escrito para gente (heurística dos avisos). */
const BROAD = process.argv.includes("--broad");
const PT_HINT =
  /[áàâãéêíóôõúçÁÀÂÃÉÊÍÓÔÕÚÇ]|\b(não|você|para|com|sem|seu|sua|está|são|uma|dos|das|pelo|pela|nenhum|nenhuma|arquivo|arquivos|programa|programas|disco|memória|janela|atualizar|atualização|abrir|fechar|limpar|verificar|usar|tela|agora|depois|antes|aqui|mais|menos|liberados?|encontrados?|ligado|limpa|limpo|lidos|executando|resultado|comando|abert[oa]|abrindo|agendad[oa]|desativad[oa]|ativad[oa]|instalado|desinstalado|dias|alertas?|unidade|problemas?|pastas?|livres?|usados?|hoje|ontem)\b/i;

const JSX_OK = new Set(
  "GB MB KB TB CPU GPU RAM IP WinCare CSV JSON TXT PDF SMART Wi Fi Ctrl Alt Shift Esc Tab Enter Windows ms".split(
    " ",
  ),
);
const PT_WORDS =
  /^(hoje|ontem|amanhã|ativo|ativos|ativa|livre|livres|usado|usados|liberados|de|em|ou|e|há)$/i;

function scanFile(file) {
  const src = fs.readFileSync(file, "utf8");
  const kind = file.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : file.endsWith(".ts")
      ? ts.ScriptKind.TS
      : ts.ScriptKind.JS;
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, kind);
  const keys = [];
  const leftovers = [];
  const rel = path.relative(ROOT, file);
  // Trechos marcados não são interface (ex.: saída simulada do console do Windows).
  const ignored = [];
  const re = /i18n-ignore-start[\s\S]*?i18n-ignore-end/g;
  let m;
  while ((m = re.exec(src))) ignored.push([m.index, m.index + m[0].length]);
  const isIgnored = (node) => {
    const pos = node.getStart(sf);
    return ignored.some(([a, b]) => pos >= a && pos <= b);
  };
  const lineOf = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const isTCall = (n) =>
    ts.isCallExpression(n) &&
    ts.isIdentifier(n.expression) &&
    ["t", "tn", "tk"].includes(n.expression.text);
  const skipCall = (n) => {
    if (!ts.isCallExpression(n)) return false;
    const c = n.expression.getText(sf);
    // Logs, erros internos e expressões regulares não aparecem para o usuário.
    return (
      /^(console\.\w+|logger\.\w+|log|warn|require|describe|it|test|expect|assert\.\w+)$/.test(c) ||
      /\.(test|match|replace|split|includes|startsWith|endsWith|indexOf)$/.test(c)
    );
  };
  const visit = (node, insideT) => {
    if (isTCall(node)) {
      const args = node.arguments;
      const fn = node.expression.text;
      const literalArgs = fn === "tn" ? [args[1], args[2]] : [args[0]];
      for (const a of literalArgs) {
        if (a && (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a))) {
          keys.push({ key: a.text, where: `${rel}:${lineOf(a)}` });
        }
        // t(variável): texto que veio de uma tabela marcada com tk() — conferido lá.
      }
      node.arguments.slice(fn === "tn" ? 3 : 1).forEach((a) => visit(a, true));
      return;
    }
    if (skipCall(node)) return;
    if (ts.isRegularExpressionLiteral(node)) return;
    if (!insideT) {
      const text =
        ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
          ? node.text
          : ts.isJsxText(node)
            ? node.text.trim()
            : ts.isTemplateExpression(node)
              ? node.head.text + node.templateSpans.map((s) => s.literal.text).join(" ")
              : null;
      const technical =
        !text ||
        /^\//.test(text) || // rota
        (/^[\w.\-]+$/.test(text) && !ts.isJsxText(node) && !PT_WORDS.test(text)) || // nome de arquivo / id
        /\\/.test(text) || // caminho do Windows
        /^(powershell|cmd|nslookup|tracert|ping|ipconfig|netsh|https?:)/i.test(text) || // comando / endereço
        /\$ErrorActionPreference|<\?xml|<!doctype|Get-CimInstance|^\s*#|\$\w+\s*=/i.test(text); // script ou XML
      // Texto solto no JSX: qualquer palavra conta ("de", "em"), menos unidades e siglas.
      const jsxWords =
        !!text &&
        ts.isJsxText(node) &&
        text.split(/[^A-Za-zÀ-ÿ]+/).some((w) => w.length >= 2 && !JSX_OK.has(w));
      // --broad: qualquer frase com 2+ palavras (revisão manual; mais falsos positivos).
      const looksText =
        !!text &&
        (jsxWords ||
          (/[A-Za-zÀ-ÿ]{3}/.test(text) &&
            (BROAD
              ? /[A-Za-zÀ-ÿ]{2,}\s+[A-Za-zÀ-ÿ]{2,}/.test(text) &&
                !/[{};=<>]|\bclass|\w+-\w+\s+\w+-\w+/.test(text)
              : PT_HINT.test(text))) ||
          PT_WORDS.test(text.trim()));
      if (!technical && looksText && !isIgnored(node)) {
        const parent = node.parent;
        const isKey = parent && ts.isPropertyAssignment(parent) && parent.name === node;
        const isImport =
          parent && (ts.isImportDeclaration(parent) || ts.isExternalModuleReference(parent));
        if (!isKey && !isImport)
          leftovers.push({
            where: `${rel}:${lineOf(node)}`,
            text: text.replace(/\s+/g, " ").slice(0, 90),
          });
      }
    }
    ts.forEachChild(node, (child) => visit(child, insideT));
  };
  visit(sf, false);
  return { keys, leftovers };
}

/** Frases de t()/tf() nos arquivos .rs do app Tauri (fora dos testes). */
function scanRust() {
  const dir = path.join(ROOT, "tauri-poc", "src-tauri", "src");
  if (!fs.existsSync(dir)) return [];
  const out = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".rs")) {
        // Os testes (mod tests) não aparecem para o usuário.
        const src = fs.readFileSync(full, "utf8").split(/#\[cfg\(test\)\]/)[0];
        const re = /\b(?:i18n::)?tf?\(\s*"((?:[^"\\]|\\.)*)"/g;
        let m;
        while ((m = re.exec(src))) {
          const key = m[1]
            .replace(/\\\r?\n\s*/g, "")
            .replace(/\\n/g, "\n")
            .replace(/\\(["\\])/g, "$1");
          const line = src.slice(0, m.index).split("\n").length;
          out.push({ key, where: `${path.relative(ROOT, full)}:${line}` });
        }
      }
    }
  };
  walk(dir);
  return out;
}

const placeholders = (s) =>
  [...String(s).matchAll(/\{(\w+)\}/g)]
    .map((m) => m[1])
    .sort()
    .join(",");

function check() {
  const files = listFiles();
  const keys = new Map();
  const leftovers = [];
  for (const file of files) {
    const r = scanFile(file);
    for (const k of r.keys) if (!keys.has(k.key)) keys.set(k.key, k.where);
    leftovers.push(...r.leftovers);
  }
  // Processo principal em Rust (bandeja, notificações, aba Gamer): t("…") e tf("…", …).
  for (const k of scanRust()) if (!keys.has(k.key)) keys.set(k.key, k.where);
  const catalogs = Object.fromEntries(
    LANGS.map((lang) => [
      lang,
      JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, `${lang}.json`), "utf8")),
    ]),
  );
  const missing = {};
  const badVars = {};
  const unused = {};
  for (const lang of LANGS) {
    const cat = catalogs[lang];
    missing[lang] = [...keys.keys()].filter((k) => typeof cat[k] !== "string" || !cat[k].trim());
    badVars[lang] = [...keys.keys()].filter(
      (k) => typeof cat[k] === "string" && cat[k] && placeholders(cat[k]) !== placeholders(k),
    );
    unused[lang] = Object.keys(cat).filter((k) => !keys.has(k));
  }
  // Chave que parece comando, script ou marcação: traduzir quebraria o app.
  const technical = [...keys.keys()].filter((k) =>
    /^(sfc|dism|chkdsk|powershell|cmd|reg|netsh|ipconfig|nslookup|tracert|ping|start|winget|shutdown|defrag|rundll32)(\s+[\/-]|\s+\w+\.\w+|$)|<\?xml|<\w+[\s>]|\$\w+|Get-\w+|var\(--|\b(bg|text|border)-[a-z]/i.test(
      k,
    ),
  );
  return { keys, leftovers, missing, badVars, unused, catalogs, technical };
}

if (require.main === module) {
  const strict = process.argv.includes("--strict");
  const prune = process.argv.includes("--prune");
  const exportMissing = process.argv.includes("--export-missing");
  const r = check();
  console.log(`Frases traduzíveis: ${r.keys.size}`);
  let failed = false;
  if (r.technical.length) {
    failed = true;
    console.log(`Frases que parecem comando/código dentro de t() (${r.technical.length}):`);
    for (const k of r.technical) console.log(`  ${r.keys.get(k)}  ${k.slice(0, 80)}`);
  }
  for (const lang of LANGS) {
    const done = r.keys.size - r.missing[lang].length;
    console.log(
      `  ${lang}: ${done}/${r.keys.size} traduzidas (${Math.floor((done / Math.max(1, r.keys.size)) * 100)}%)`,
    );
    if (r.missing[lang].length) failed = true;
    if (r.badVars[lang].length) {
      failed = true;
      console.log(`  ${lang}: variáveis diferentes em ${r.badVars[lang].length}:`);
      for (const k of r.badVars[lang].slice(0, 20))
        console.log(`    "${k}" → "${r.catalogs[lang][k]}"`);
    }
    if (r.unused[lang].length) {
      console.log(
        `  ${lang}: ${r.unused[lang].length} traduções sem uso${prune ? " (removidas)" : " (--prune remove)"}`,
      );
      if (prune) {
        const cat = r.catalogs[lang];
        for (const k of r.unused[lang]) delete cat[k];
        fs.writeFileSync(
          path.join(LOCALES_DIR, `${lang}.json`),
          `${JSON.stringify(sortKeys(cat), null, 2)}\n`,
        );
      }
    }
  }
  if (exportMissing) {
    // Para traduzir: { "frase": "onde aparece" } das que faltam em algum idioma.
    const all = [...new Set(LANGS.flatMap((l) => r.missing[l]))];
    fs.writeFileSync(
      path.join(ROOT, "i18n-missing.json"),
      JSON.stringify(Object.fromEntries(all.map((k) => [k, r.keys.get(k)])), null, 1),
    );
    console.log(`${all.length} frases em i18n-missing.json`);
  }
  if (r.leftovers.length) {
    console.log(`\nTexto em português fora de t() (${r.leftovers.length}):`);
    for (const l of r.leftovers.slice(0, strict ? Infinity : 40))
      console.log(`  ${l.where}  ${l.text}`);
    if (!strict && r.leftovers.length > 40)
      console.log(`  … e mais ${r.leftovers.length - 40} (--strict lista todos)`);
    failed = true;
  }
  process.exit(failed ? 1 : 0);
}

function sortKeys(obj) {
  return Object.fromEntries(Object.entries(obj).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

module.exports = { check };
