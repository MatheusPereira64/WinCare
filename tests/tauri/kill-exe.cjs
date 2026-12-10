/**
 * Fecha só as cópias do exe de teste (pelo caminho do arquivo), nunca um
 * WinCare instalado de verdade com o mesmo nome de arquivo.
 *
 *   killExe("C:\...\target\release\wincare.exe")  // esse exe
 *   killExe("C:\Temp\wincare-update-x", { folder: true })  // qualquer exe ali dentro
 *   killExe("C:\Temp\wincare-update-", { prefix: true })   // pastas que começam assim
 */
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

/** Caminho longo (o Windows mostra o exe assim, não com MATHEU~1). */
function longPath(p) {
  const full = path.resolve(p);
  try {
    return fs.realpathSync.native(full);
  } catch {
    try {
      return path.join(fs.realpathSync.native(path.dirname(full)), path.basename(full));
    } catch {
      return full;
    }
  }
}

/** PIDs dos processos deste exe (pelo caminho do arquivo). */
function exePids(target, { folder = false, prefix = false } = {}) {
  const full = longPath(target).replace(/'/g, "''");
  const starts = (text) =>
    `$_.ExecutablePath -and $_.ExecutablePath.StartsWith('${text}', [StringComparison]::OrdinalIgnoreCase)`;
  const match = prefix
    ? starts(full)
    : folder
      ? starts(`${full}\\`)
      : `$_.ExecutablePath -and $_.ExecutablePath -ieq '${full}'`;
  const script = `Get-CimInstance Win32_Process | Where-Object { ${match} } | ForEach-Object { $_.ProcessId }`;
  try {
    return execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8",
    })
      .split(/\s+/)
      .filter((p) => /^\d+$/.test(p))
      .map(Number);
  } catch {
    return [];
  }
}

function killExe(target, options = {}) {
  for (const pid of exePids(target, options)) {
    try {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      /* já saiu */
    }
  }
}

module.exports = { killExe, exePids };
