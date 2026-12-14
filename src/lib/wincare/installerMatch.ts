import type { InstalledProgram } from "./types";

/*
 * Qual programa instalado veio deste instalador? Compara o nome do arquivo
 * ("MSIAfterburnerSetup (1).zip") com o nome do programa ("MSI Afterburner
 * 4.6.5") sem versão, arquitetura nem palavras como "setup". Só devolve um
 * programa quando a semelhança é alta: na dúvida, nenhum (nunca o errado).
 */

/** Palavras que não identificam o programa (instalador, arquitetura, edição…). */
const NOISE = new Set([
  "setup",
  "installer",
  "install",
  "instalador",
  "instalar",
  "x64",
  "x86",
  "amd64",
  "arm64",
  "win",
  "win32",
  "win64",
  "windows",
  "bit",
  "full",
  "offline",
  "online",
  "web",
  "portable",
  "latest",
  "final",
  "release",
  "stable",
  "build",
  "edition",
  "version",
  "versao",
  "update",
  "en",
  "us",
  "pt",
  "br",
  "msi",
  "exe",
  "zip",
  "rar",
  "the",
  "for",
  "and",
]);

/** Marcas que estão no nome e não devem ser cortadas mesmo parecendo "ruído". */
const KEEP_WHEN_ALONE = new Set(["msi"]);

const ARCHIVE_EXT = /\.(exe|msi|msix|msixbundle|appx|appxbundle|zip|rar|7z|iso|img)$/i;

/** Pedaços com significado: separa CamelCase, letras e números; tira acentos. */
export function nameTokens(text: string): string[] {
  const spaced = text
    .replace(ARCHIVE_EXT, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([A-Za-z])(\d)/g, "$1 $2")
    .replace(/(\d)([A-Za-z])/g, "$1 $2");
  const raw = spaced
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const words = raw.filter((w) => !/^\d+$/.test(w) && !/^v\d/.test(w) && w.length > 1);
  const meaningful = words.filter((w) => !NOISE.has(w));
  // "MSI Afterburner": a marca fica quando há outra palavra junto.
  if (meaningful.length) {
    return words.filter((w) => !NOISE.has(w) || (KEEP_WHEN_ALONE.has(w) && words.length > 1));
  }
  return words.filter((w) => KEEP_WHEN_ALONE.has(w));
}

const nameKey = (text: string) => nameTokens(text).join("");

function commonPrefix(a: string, b: string) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

/** 0 a 1: quanto o nome do arquivo e o do programa são o mesmo programa. */
export function matchScore(fileName: string, programName: string) {
  const file = nameKey(fileName);
  const program = nameKey(programName);
  if (file.length < 4 || program.length < 4) return 0;
  if (file === program) return 1;
  const [short, long] = file.length <= program.length ? [file, program] : [program, file];
  // Um contém o outro ("msiafterburner" em "msiafterburnerbeta").
  if (short.length >= 5 && long.includes(short)) return 0.6 + 0.4 * (short.length / long.length);
  // Mesmo começo longo ("crystaldiskmarkshizuku" × "...shizukuedition").
  const prefix = commonPrefix(file, program);
  if (prefix >= 6 && prefix >= short.length * 0.85) return 0.5 + 0.4 * (prefix / long.length);
  return 0;
}

const MIN_SCORE = 0.7;

/** O programa instalado mais parecido com o arquivo, ou null (sem chute). */
export function programForInstaller(
  fileName: string,
  programs: InstalledProgram[],
): InstalledProgram | null {
  let best: InstalledProgram | null = null;
  let bestScore = 0;
  let tie = false;
  for (const program of programs) {
    const score = matchScore(fileName, program.name);
    if (score > bestScore) {
      best = program;
      bestScore = score;
      tie = false;
    } else if (score === bestScore && score > 0 && best && program.name !== best.name) {
      tie = true;
    }
  }
  // Empate entre dois programas diferentes: não dá para saber qual é.
  return bestScore >= MIN_SCORE && !tie ? best : null;
}
