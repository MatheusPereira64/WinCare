const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const {
  ASSET_NAME,
  ZIP_NAME,
  EXE_NAME,
  readCargoVersion,
  versionProblems,
} = require("../../scripts/package-tauri.cjs");

const root = path.join(__dirname, "..", "..");

test("lê a versão só da seção [package] do Cargo.toml", () => {
  const toml = [
    "[package]",
    'name = "x"',
    'version = "1.4.2"',
    "",
    "[dependencies]",
    'serde = { version = "1.0.1" }',
    'other = "9.9.9"',
  ].join("\n");
  assert.equal(readCargoVersion(toml), "1.4.2");
  assert.equal(readCargoVersion('[dependencies]\nversion = "1.0.0"\n'), null);
});

test("Cargo.toml, package.json e tag precisam bater", () => {
  assert.deepEqual(versionProblems({ cargo: "1.3.0", packageJson: "1.3.0", expected: "" }), []);
  assert.deepEqual(
    versionProblems({ cargo: "1.3.0", packageJson: "1.3.0", expected: "1.3.0" }),
    [],
  );
  assert.equal(versionProblems({ cargo: "1.3.0", packageJson: "1.3.1", expected: "" }).length, 1);
  assert.match(
    versionProblems({ cargo: "1.3.0", packageJson: "1.3.0", expected: "1.4.0" })[0],
    /tag pede 1\.4\.0/,
  );
  assert.equal(versionProblems({ cargo: null, packageJson: "1.3.0", expected: "" }).length, 1);
});

test("o repositório está com as versões alinhadas", () => {
  const crate = path.join(root, "src-tauri");
  const cargo = readCargoVersion(fs.readFileSync(path.join(crate, "Cargo.toml"), "utf8"));
  const packageJson = require(path.join(root, "package.json")).version;
  assert.deepEqual(versionProblems({ cargo, packageJson, expected: "" }), []);
});

test("o nome do arquivo é o que o atualizador do Tauri procura no release", () => {
  const updater = fs.readFileSync(path.join(root, "src-tauri", "src", "updater.rs"), "utf8");
  assert.ok(updater.includes(`pub const ASSET_NAME: &str = "${ASSET_NAME}";`));
});

// O WinCare antigo, em Electron (já instalado nos PCs), baixa este ZIP e abre o
// WinCare.exe de dentro dele: os dois nomes não podem mudar.
test("o ZIP é o que o atualizador do Electron baixa, com o WinCare.exe dentro", () => {
  assert.equal(ZIP_NAME, "WinCare-Windows-x64.zip");
  assert.equal(EXE_NAME, "WinCare.exe");
});
