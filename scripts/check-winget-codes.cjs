/**
 * Confere a tabela de códigos do winget (electron/program-updates.cjs) com o
 * próprio winget desta máquina: `winget error <código>` devolve o nome e a
 * descrição oficiais. Só roda no Windows com o winget instalado.
 *
 *   node scripts/check-winget-codes.cjs
 *
 * Sai com erro se algum código tiver outro nome no winget. Quando o winget é
 * antigo e não tem o comando `error`, mostra como conferir pela documentação.
 */
const { execFileSync } = require("child_process");
const { WINGET_CODES, hexCode } = require("../electron/program-updates.cjs");

const DOC =
  "https://github.com/microsoft/winget-cli/blob/master/doc/windows/package-manager/winget/returnCodes.md";

function winget(args) {
  try {
    return { ok: true, out: execFileSync("winget", args, { encoding: "utf8", windowsHide: true }) };
  } catch (error) {
    return { ok: false, out: `${error.stdout || ""}${error.stderr || ""}`, error };
  }
}

if (process.platform !== "win32") {
  console.log("Só roda no Windows (precisa do winget).");
  process.exit(0);
}

const version = winget(["--version"]);
if (!version.ok) {
  console.error("winget não encontrado. Instale o Instalador de Aplicativo pela Microsoft Store.");
  process.exit(1);
}
console.log(`winget ${version.out.trim()}`);

let wrong = 0;
let unknown = 0;
for (const [code, name] of WINGET_CODES) {
  const hex = hexCode(code);
  const res = winget(["error", "--input", hex]);
  const text = res.out.replace(/\s+/g, " ").trim();
  if (/APPINSTALLER_CLI_ERROR_/i.test(text)) {
    const ok = text.toUpperCase().includes(`APPINSTALLER_CLI_ERROR_${name}`);
    if (!ok) wrong++;
    console.log(`${ok ? "ok    " : "ERRADO"} ${hex} ${name}${ok ? "" : `  ← winget: ${text}`}`);
  } else {
    unknown++;
    console.log(`?      ${hex} ${name}  ← winget: ${text || "(sem saída)"}`);
  }
}

if (unknown === WINGET_CODES.length) {
  console.log(`\nEste winget não tem o comando "error". Confira os códigos em:\n${DOC}`);
}
if (wrong) {
  console.error(`\n${wrong} código(s) com outro nome no winget: corrija WINGET_CODES.`);
  process.exit(1);
}
console.log(
  unknown ? "\nSem divergências nos códigos que o winget conhece." : "\nTodos os códigos conferem.",
);
