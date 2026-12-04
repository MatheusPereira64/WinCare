/**
 * Quais vulnerabilidades do `npm audit` chegam de verdade em quem usa o WinCare.
 *
 *   npm run audit:app                 # roda o npm audit e classifica
 *   npm run audit:app -- audit.json   # usa um `npm audit --json` salvo
 *
 * O que vai para o usuário é pouco e dá para medir:
 *   - o WinCare.exe é o Electron (a versão do pacote "electron");
 *   - o app.asar leva electron/*.cjs (só módulos do Node e do Electron) e a
 *     interface compilada em dist/. O empacotamento ignora node_modules.
 *   - então, de node_modules, só chega ao usuário o que o Vite põe no bundle da
 *     interface. Este script compila a interface em memória e lista exatamente
 *     quais pastas de node_modules entraram.
 * Todo o resto (Vite, Vitest, ESLint, Playwright, TanStack Start/nitro da
 * prévia web…) roda só na máquina de quem desenvolve e no CI.
 *
 * Sai com erro quando algum pacote vulnerável vai no app ou quando o audit
 * aponta malware em qualquer pacote (esse roda na instalação, inclusive no CI
 * que gera o ZIP do release).
 */
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const SEVERITY_ORDER = ["critical", "high", "moderate", "low", "info"];

/** Pasta do pacote ("node_modules/a/node_modules/b") a partir do id de um módulo. */
function packageDirOf(id) {
  const file = id.replace(/\\/g, "/").replace(/^\0/, "");
  const at = file.indexOf("node_modules/");
  if (at < 0) return null;
  const rest = file.slice(at).split("/");
  const parts = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] !== "node_modules") break;
    const name = rest[i + 1]?.startsWith("@") ? `${rest[i + 1]}/${rest[i + 2]}` : rest[i + 1];
    if (!name) break;
    parts.push(`node_modules/${name}`);
    i += name.split("/").length;
  }
  return parts.length ? parts.join("/") : null;
}

/** Pastas de node_modules que entram no bundle da interface (build do Electron). */
async function bundledPackageDirs() {
  const { build } = await import("vite");
  const dirs = new Set();
  await build({
    root: path.join(ROOT, "electron", "renderer"),
    configFile: path.join(ROOT, "vite.electron.config.ts"),
    logLevel: "silent",
    build: { write: false },
    plugins: [
      {
        name: "wincare-audit-collect",
        generateBundle(_options, bundle) {
          for (const chunk of Object.values(bundle)) {
            if (chunk.type !== "chunk") continue;
            for (const [id, mod] of Object.entries(chunk.modules)) {
              const dir = mod.renderedLength > 0 ? packageDirOf(id) : null;
              if (dir) dirs.add(dir);
            }
          }
        },
      },
    ],
  });
  return dirs;
}

function readAudit(file) {
  if (file) return JSON.parse(fs.readFileSync(path.resolve(file), "utf8"));
  try {
    return JSON.parse(
      execFileSync("npm", ["audit", "--json"], {
        cwd: ROOT,
        encoding: "utf8",
        shell: true,
        maxBuffer: 64 * 1024 * 1024,
      }),
    );
  } catch (error) {
    // npm audit sai com 1 quando encontra algo; o JSON vem no stdout mesmo assim.
    if (error.stdout) return JSON.parse(error.stdout);
    throw error;
  }
}

/**
 * Caminho mais curto da raiz do projeto até cada pacote do lockfile
 * (["@lovable.dev/vite-tanstack-config", "nitro", "h3"]).
 */
function dependencyChains(lock, pkgJson) {
  const packages = lock.packages || {};
  const resolve = (from, name) => {
    let base = from;
    for (;;) {
      const candidate = base ? `${base}/node_modules/${name}` : `node_modules/${name}`;
      if (packages[candidate]) return candidate;
      if (!base) return null;
      const cut = base.lastIndexOf("/node_modules/");
      base = cut >= 0 ? base.slice(0, cut) : "";
    }
  };
  const chains = new Map();
  const queue = [];
  const direct = [
    ...Object.keys(pkgJson.dependencies || {}),
    ...Object.keys(pkgJson.devDependencies || {}),
  ];
  for (const name of direct) {
    const at = resolve("", name);
    if (at && !chains.has(at)) {
      chains.set(at, [name]);
      queue.push(at);
    }
  }
  const depsOf = (at) => {
    const entry = packages[at] || {};
    return Object.keys({
      ...entry.dependencies,
      ...entry.optionalDependencies,
      ...entry.peerDependencies,
    });
  };
  while (queue.length) {
    const at = queue.shift();
    for (const name of depsOf(at)) {
      const child = resolve(at, name);
      if (!child || chains.has(child)) continue;
      chains.set(child, [...chains.get(at), name]);
      queue.push(child);
    }
  }
  return chains;
}

/** Classifica cada pacote vulnerável do `npm audit --json` (formato do npm 7+). */
function classify(audit, { bundled, chains, lock }) {
  const vulns = Object.values(audit.vulnerabilities || {});
  return vulns
    .map((v) => {
      const nodes = (v.nodes || []).filter(Boolean);
      const advisories = (v.via || []).filter((x) => x && typeof x === "object");
      const viaNames = (v.via || []).filter((x) => typeof x === "string");
      const malware = advisories.some((a) => /malware|malicious|compromised/i.test(a.title || ""));
      let where;
      if (v.name === "electron") where = "runtime";
      else if (nodes.some((n) => bundled.has(n))) where = "app";
      else where = "dev";
      const chain = nodes
        .map((n) => chains.get(n))
        .filter(Boolean)
        .sort((a, b) => a.length - b.length)[0];
      const versions = [...new Set(nodes.map((n) => lock.packages?.[n]?.version).filter(Boolean))];
      return {
        name: v.name,
        severity: v.severity,
        versions,
        where,
        malware,
        chain: chain ? chain.join(" > ") : nodes[0] || "",
        titles: advisories.map((a) => `${a.title}${a.url ? ` (${a.url})` : ""}`),
        onlyVia: advisories.length ? [] : viaNames,
        fix:
          v.fixAvailable === true
            ? "npm audit fix"
            : v.fixAvailable && typeof v.fixAvailable === "object"
              ? `${v.fixAvailable.name}@${v.fixAvailable.version}${v.fixAvailable.isSemVerMajor ? " (versão maior)" : ""}`
              : "sem correção publicada",
      };
    })
    .sort(
      (a, b) =>
        (a.where === "dev" ? 1 : 0) - (b.where === "dev" ? 1 : 0) ||
        SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) ||
        a.name.localeCompare(b.name),
    );
}

function report(rows, bundledCount) {
  const label = {
    runtime: "VAI NO APP (é o WinCare.exe)",
    app: "VAI NO APP (bundle da interface)",
    dev: "só desenvolvimento/CI",
  };
  console.log(
    `Bundle da interface: ${bundledCount} pacotes de node_modules. Executável: Electron. O resto do lockfile não vai para o usuário.\n`,
  );
  if (!rows.length) {
    console.log("O npm audit não encontrou vulnerabilidades.");
    return;
  }
  for (const r of rows) {
    const flags = r.malware ? "MALWARE" : "";
    console.log(
      `[${r.severity}] ${r.name}@${r.versions.join(", ") || "?"} — ${label[r.where]}${flags ? ` (${flags})` : ""}`,
    );
    if (r.chain) console.log(`    caminho: ${r.chain}`);
    for (const t of r.titles) console.log(`    ${t}`);
    if (r.onlyVia.length) console.log(`    vulnerável por causa de: ${r.onlyVia.join(", ")}`);
    console.log(`    correção: ${r.fix}`);
  }
  const inApp = rows.filter((r) => r.where !== "dev").length;
  console.log(
    `\nResumo: ${rows.length} pacotes; ${inApp} vão no app, ${rows.length - inApp} só em desenvolvimento/CI.`,
  );
}

async function main() {
  const file = process.argv[2];
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, "package-lock.json"), "utf8"));
  const pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const audit = readAudit(file);
  if (!audit.vulnerabilities) {
    throw new Error("Saída do npm audit sem 'vulnerabilities' (use npm 7 ou mais novo).");
  }
  const bundled = await bundledPackageDirs();
  const rows = classify(audit, { bundled, chains: dependencyChains(lock, pkgJson), lock });
  report(rows, bundled.size);
  if (rows.some((r) => r.where !== "dev" || r.malware)) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(2);
  });
}

module.exports = { classify, dependencyChains, packageDirOf };
