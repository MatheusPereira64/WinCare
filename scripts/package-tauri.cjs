/**
 * Empacota o WinCare (Tauri) para o GitHub Releases:
 *
 *   tauri-release/WinCare-Windows-x64.exe  o app (um exe só); o atualizador
 *                                          do próprio WinCare baixa este
 *   tauri-release/WinCare-Windows-x64.zip  o mesmo WinCare.exe (e a LICENSE) dentro de um
 *                                          ZIP: é o que o atualizador do WinCare
 *                                          em Electron baixa, então quem ainda
 *                                          usa o Electron passa para o Tauri
 *                                          (mesma pasta, mesmos dados)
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
const { spawnSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { signPackage } = require("./sign-windows.cjs");

const root = path.join(__dirname, "..");
const ASSET_NAME = "WinCare-Windows-x64.exe";
/** Nome que o atualizador do Electron procura no release (electron/updater.cjs). */
const ZIP_NAME = "WinCare-Windows-x64.zip";
/** Nome do exe dentro do ZIP (o Electron abre este para trocar o app). */
const EXE_NAME = "WinCare.exe";
const crateDir = path.join(root, "tauri-poc", "src-tauri");
const builtExe = path.join(crateDir, "target", "release", "wincare.exe");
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
  console.error(`Pacote: ${message}`);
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
  const appDir = path.join(outDir, "app");
  fs.mkdirSync(appDir, { recursive: true });
  const appExe = path.join(appDir, EXE_NAME);
  fs.copyFileSync(builtExe, appExe);

  signPackage(appDir, env, EXE_NAME);

  const target = path.join(outDir, ASSET_NAME);
  fs.copyFileSync(appExe, target);
  // A licença (MIT) vai junto no ZIP; a troca do exe ignora outros arquivos.
  fs.copyFileSync(path.join(root, "LICENSE"), path.join(appDir, "LICENSE.txt"));
  const zipPath = path.join(outDir, ZIP_NAME);
  zipFolder(appDir, zipPath);
  fs.rmSync(appDir, { recursive: true, force: true });

  const bytes = fs.readFileSync(target);
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;
  console.log(`Pacote: ${ASSET_NAME} ${cargo}, ${mb(bytes.length)}`);
  console.log(`SHA-256: ${sha256}`);
  console.log(`Pacote: ${ZIP_NAME} (${EXE_NAME}), ${mb(fs.statSync(zipPath).size)}`);
}

/** ZIP com o conteúdo da pasta (Compress-Archive no Windows). */
function zipFolder(sourceDir, destZip) {
  const quote = (p) => `'${p.replace(/'/g, "''")}'`;
  const command = [
    "$ErrorActionPreference = 'Stop'",
    `Compress-Archive -Path ${quote(path.join(sourceDir, "*"))} -DestinationPath ${quote(destZip)} -Force`,
  ].join("; ");
  const result = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", command], {
    stdio: "inherit",
  });
  if (result.status !== 0) fail("não foi possível criar o ZIP.");
}

if (require.main === module) main();

module.exports = { ASSET_NAME, ZIP_NAME, EXE_NAME, readCargoVersion, versionProblems };
