/**
 * Empacota o WinCare em Tauri (PoC) para o GitHub Releases: um exe só.
 *
 *   tauri-release/WinCare-Tauri-Windows-x64.exe
 *
 * Antes rode `npm run wincare:build` (a interface vai dentro do exe) e
 * `cargo build --release --locked` em tauri-poc/src-tauri.
 *
 * O atualizador do Tauri compara a versão do exe com a tag do release: se o
 * Cargo.toml ficar para trás, o app ofereceria a mesma atualização para sempre.
 * Por isso a versão do Cargo.toml tem de ser a do package.json e, no release,
 * a da tag (WINCARE_EXPECT_VERSION).
 *
 * Assina com os mesmos secrets do Electron (sign-windows.cjs), se existirem.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { signPackage } = require("./sign-windows.cjs");

const root = path.join(__dirname, "..");
const ASSET_NAME = "WinCare-Tauri-Windows-x64.exe";
const crateDir = path.join(root, "tauri-poc", "src-tauri");
const builtExe = path.join(crateDir, "target", "release", "wincare-tauri-poc.exe");
const outDir = path.join(root, "tauri-release");

/** Versão da seção [package] do Cargo.toml. */
function readCargoVersion(text) {
  const section = text.split(/^\[/m).find((part) => part.startsWith("package]"));
  const match = section && section.match(/^version\s*=\s*"([^"]+)"/m);
  return match ? match[1] : null;
}

/** Lista o que não bate entre as versões; vazia quando está tudo certo. */
function versionProblems({ cargo, packageJson, expected }) {
  const problems = [];
  if (!cargo) problems.push("não achei a versão no Cargo.toml");
  else if (cargo !== packageJson)
    problems.push(`Cargo.toml está em ${cargo} e o package.json em ${packageJson}`);
  if (expected && cargo && cargo !== expected)
    problems.push(`a tag pede ${expected} e o Cargo.toml está em ${cargo}`);
  return problems;
}

function fail(message) {
  console.error(`Pacote Tauri: ${message}`);
  process.exit(1);
}

function main(env = process.env) {
  const cargo = readCargoVersion(fs.readFileSync(path.join(crateDir, "Cargo.toml"), "utf8"));
  const packageJson = require(path.join(root, "package.json")).version;
  const expected = (env.WINCARE_EXPECT_VERSION || "").trim();
  const problems = versionProblems({ cargo, packageJson, expected });
  if (problems.length) fail(`versões diferentes: ${problems.join("; ")}.`);

  if (!fs.existsSync(builtExe)) fail(`exe não encontrado (${builtExe}). Rode o cargo build antes.`);

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const target = path.join(outDir, ASSET_NAME);
  fs.copyFileSync(builtExe, target);

  signPackage(outDir, env, ASSET_NAME);

  const bytes = fs.readFileSync(target);
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  console.log(
    `Pacote Tauri: ${ASSET_NAME} ${cargo}, ${(bytes.length / 1024 / 1024).toFixed(1)} MB`,
  );
  console.log(`SHA-256: ${sha256}`);
}

if (require.main === module) main();

module.exports = { ASSET_NAME, readCargoVersion, versionProblems };
