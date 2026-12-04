/*
 * Só para medição (scripts/measure-tray.cjs): com WINCARE_TRACE_SPAWNS=<arquivo>,
 * grava uma linha por processo externo que o WinCare abrir (hora, programa e o
 * que ele faz). Precisa ser carregado antes de qualquer módulo que use
 * child_process. Sem a variável, não faz nada.
 */
const file = process.env.WINCARE_TRACE_SPAWNS;
if (file) {
  const cp = require("child_process");
  const fs = require("fs");
  let depth = 0;
  const describe = (args) => {
    const text = args
      .filter((a) => typeof a === "string" || Array.isArray(a))
      .flat()
      .join(" ");
    // Scripts .ps1 temporários: grava a 1ª linha útil para saber qual leitura foi.
    const ps1 = text.match(/-File "?([^"\s]+\.ps1)"?/);
    let hint = "";
    if (ps1) {
      try {
        hint = fs
          .readFileSync(ps1[1], "utf8")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(
            (l) =>
              l && !/^\uFEFF|^\[Console\]|^\$OutputEncoding|^\$ErrorActionPreference|^#/.test(l),
          )
          .slice(0, 3)
          .join(" ; ");
      } catch {
        /* já apagado */
      }
    }
    return `${text.slice(0, 160)}${hint ? ` :: ${hint.slice(0, 240)}` : ""}`;
  };
  for (const name of ["exec", "execFile", "spawn"]) {
    const original = cp[name];
    cp[name] = function traced(...args) {
      if (depth === 0) {
        try {
          fs.appendFileSync(
            file,
            `${JSON.stringify({ at: Date.now(), via: name, cmd: describe(args) })}\n`,
          );
        } catch {
          /* medição não pode derrubar o app */
        }
      }
      depth++;
      try {
        return original.apply(this, args);
      } finally {
        depth--;
      }
    };
  }
}
