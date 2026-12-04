/**
 * Teste de atualização de verdade (npm run test:update), com o app empacotado:
 *
 *   1) "versão nova abre": o app instalado chama o mesmo código do botão
 *      Atualizar (updater.launchApply); o aplicador troca os arquivos e a
 *      versão nova confirma que abriu.
 *   2) "versão nova quebrada": o app.asar da versão nova é corrompido; o
 *      aplicador precisa restaurar a anterior e reabri-la avisando.
 *   3) "atualização pequena": o app instalado confere o manifesto do pacote,
 *      descomprime o app.asar.gz e monta a versão nova com os próprios
 *      arquivos (electron/update-delta.cjs) — só o download fica de fora.
 *
 * A instalação fica na pasta do projeto e a versão nova em %TEMP%: no CI do
 * GitHub (D: × C:) e aqui (F: × C:) a cópia atravessa unidades, o caso que
 * já quebrou a atualização (fs.cpSync).
 *
 * Trava de instância única: a versão nova que o aplicador abre usa o perfil
 * padrão (%APPDATA%\WinCare). Se outro WinCare estiver aberto com esse perfil
 * (o seu, na bandeja, ou um que sobrou do cenário anterior), ela fecha sozinha
 * sem avisar que abriu e o aplicador volta para a versão anterior. Por isso o
 * teste recusa começar com outro WinCare aberto e, entre cenários, só segue
 * quando os processos do cenário anterior sumiram de verdade.
 *
 * Requer `npm run wincare:package` antes (usa electron-release/WinCare-win32-x64).
 */
const { _electron: electron } = require("@playwright/test");
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const PACKAGE = path.join(ROOT, "electron-release", "WinCare-win32-x64");
const WORK_INSTALL = path.join(ROOT, ".update-test");
/** Caminho longo: no CI o %TEMP% vem curto (RUNNER~1) e não bateria com o do processo. */
const longPath = (p) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
};
const WORK_TEMP = path.join(longPath(os.tmpdir()), "wincare-update-test");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Tempo para a versão nova abrir. A quebrada nunca abre: espera curta. */
const OK_WAIT_MS = { normal: 45_000, broken: 15_000 };
const APP_LOG = path.join(process.env.APPDATA || "", "WinCare", "logs", "wincare.log");

function fail(message) {
  console.error(`FALHOU: ${message}`);
  process.exitCode = 1;
}

function copyDir(src, dst) {
  fs.rmSync(dst, { recursive: true, force: true });
  fs.cpSync(src, dst, { recursive: true });
}

/** WinCare.exe abertos ({ pid, path }); null se não deu para listar. */
function listWinCare() {
  const script =
    "@(Get-CimInstance Win32_Process -Filter \"Name='WinCare.exe'\" | ForEach-Object { [pscustomobject]@{ pid = [int]$_.ProcessId; path = [string]$_.ExecutablePath } }) | ConvertTo-Json -Compress";
  try {
    const out = execFileSync("powershell.exe", ["-NoProfile", "-Command", script], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 30_000,
    }).trim();
    if (!out) return [];
    const data = JSON.parse(out);
    return Array.isArray(data) ? data : [data];
  } catch {
    return null;
  }
}

const isUnder = (file, dir) =>
  !!file &&
  longPath(file)
    .toLowerCase()
    .startsWith(`${longPath(dir).toLowerCase()}${path.sep}`);

/**
 * Fecha todo WinCare.exe que roda a partir de uma pasta e só volta quando
 * nenhum sobrou (antes o erro do PowerShell era engolido e o teste seguia
 * sem conferir). `graceMs`: espera fechar sozinho antes de forçar.
 */
async function killFrom(dir, { graceMs = 0, timeoutMs = 20_000 } = {}) {
  const started = Date.now();
  for (;;) {
    const all = listWinCare();
    const mine = (all || []).filter((p) => isUnder(p.path, dir));
    if (all && !mine.length) return true;
    if (Date.now() - started >= graceMs) {
      for (const p of mine) {
        try {
          process.kill(p.pid);
        } catch {
          /* já fechou */
        }
      }
    }
    if (Date.now() - started > timeoutMs) {
      const left = all ? mine.map((p) => `${p.pid} ${p.path}`).join("; ") : "não deu para listar";
      console.warn(`Aviso: WinCare ainda aberto em ${dir} (${left}).`);
      return false;
    }
    await sleep(500);
  }
}

/** Outro WinCare aberto (fora das pastas do teste) segura a trava de instância única. */
function othersRunning() {
  const all = listWinCare();
  if (!all) return null;
  return all.filter((p) => !isUnder(p.path, WORK_INSTALL) && !isUnder(p.path, WORK_TEMP));
}

/**
 * O que ajuda a entender uma falha: processos abertos e os logs do app no
 * período — o da versão antiga (perfil do teste) e o da versão nova (perfil padrão).
 */
function printDiagnostics(name, since) {
  console.log(`  -- diagnóstico de ${name}`);
  const all = listWinCare();
  const procs = all
    ? all.map((p) => `${p.pid} ${p.path || "(sem caminho)"}`).join("; ") || "nenhum"
    : "não deu para listar";
  console.log(`  WinCare abertos agora: ${procs}`);
  const sinceIso = new Date(since).toISOString();
  const logs = [path.join(WORK_TEMP, `${name}-dados`, "logs", "wincare.log"), APP_LOG];
  for (const file of logs) {
    try {
      const lines = fs
        .readFileSync(file, "utf8")
        .split(/\r?\n/)
        .filter((l) => l.slice(1, 25) >= sinceIso)
        .slice(-40);
      console.log(`  ${file} (desde o início do cenário):`);
      console.log(lines.length ? lines.join("\n").replace(/^/gm, "    ") : "    (vazio)");
    } catch {
      console.log(`  (sem ${file})`);
    }
  }
}

async function waitForLog(file, pattern, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (fs.existsSync(file) && pattern.test(fs.readFileSync(file, "utf8"))) return true;
    await sleep(500);
  }
  return false;
}

async function scenario(name, { breakNewVersion = false, delta = false } = {}) {
  console.log(`\n== ${name}`);
  const startedAt = Date.now();
  const failedBefore = process.exitCode;
  process.exitCode = undefined;
  // Nada do cenário anterior pode continuar aberto (trava de instância única).
  await killFrom(WORK_TEMP, { graceMs: 20_000 });
  if (!(await killFrom(WORK_INSTALL))) {
    fail(`${name}: um WinCare do cenário anterior não fechou.`);
    return;
  }
  const install = path.join(WORK_INSTALL, name);
  const source = path.join(WORK_TEMP, name);
  copyDir(PACKAGE, install);
  if (delta) fs.rmSync(source, { recursive: true, force: true });
  else copyDir(PACKAGE, source);
  if (breakNewVersion) {
    // A versão nova roda (o aplicador é ela mesma), mas não abre a janela.
    fs.writeFileSync(path.join(source, "resources", "versao-quebrada-teste.txt"), "1");
  }
  const originalAsar = fs.statSync(path.join(install, "resources", "app.asar")).size;

  const app = await electron.launch({
    executablePath: path.join(install, "WinCare.exe"),
    args: [`--user-data-dir=${path.join(WORK_TEMP, `${name}-dados`)}`],
    env: {
      ...process.env,
      WINCARE_UPDATE_OK_WAIT_MS: String(breakNewVersion ? OK_WAIT_MS.broken : OK_WAIT_MS.normal),
      WINCARE_TEST_BROKEN_MARKER: "versao-quebrada-teste.txt",
    },
  });
  await (await app.firstWindow()).waitForTimeout(3000);
  if (delta) {
    // Mesmo caminho do updater.tryDeltaUpdate, com os arquivos do pacote no lugar do download.
    const plan = await app
      .evaluate(
        async (_electron, { manifestFile, gzFile, sourceDir }) => {
          const nodePath = process.mainModule.require("path");
          const nodeFs = process.mainModule.require("fs");
          const delta = process.mainModule.require("./update-delta.cjs");
          const installDir = nodePath.dirname(process.execPath);
          const manifest = JSON.parse(nodeFs.readFileSync(manifestFile, "utf8"));
          const local = await delta.readLocalFiles(installDir, manifest);
          const result = delta.planDelta(manifest, local, process.versions.electron);
          if (!result.ok) return result;
          nodeFs.mkdirSync(sourceDir, { recursive: true });
          const newAsar = nodePath.join(nodePath.dirname(sourceDir), "app.asar.new");
          await delta.unpackAsar(gzFile, newAsar, result.asar.sha256);
          delta.buildStaging(installDir, sourceDir, newAsar, manifest);
          return { ok: true };
        },
        {
          manifestFile: path.join(ROOT, "electron-release", "WinCare-manifest.json"),
          gzFile: path.join(ROOT, "electron-release", "WinCare-app.asar.gz"),
          sourceDir: source,
        },
      )
      .catch((error) => ({ ok: false, reason: error instanceof Error ? error.message : error }));
    if (!plan.ok) {
      fail(`${name}: a atualização pequena foi recusada (${JSON.stringify(plan)}).`);
      await app.close().catch(() => {});
      return;
    }
    if (!fs.existsSync(path.join(source, "WinCare.exe"))) {
      fail(`${name}: a versão nova montada não tem WinCare.exe.`);
    }
  }
  fs.writeFileSync(path.join(source, "resources", "marcador-versao-nova.txt"), "nova");
  // O mesmo código do botão Atualizar (só sem o download do GitHub).
  const { logFile } = await app.evaluate((_electron, sourceDir) => {
    const updater = process.mainModule.require("./updater.cjs");
    return updater.launchApply(sourceDir);
  }, source);
  console.log(`log do aplicador: ${logFile}`);

  const expected = breakNewVersion
    ? /Versão anterior restaurada|Falha ao restaurar/
    : /Atualização concluída/;
  const finished = await waitForLog(logFile, expected, 120_000);
  await sleep(2000);
  const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8") : "(sem log)";
  console.log(log.trim().replace(/^/gm, "  "));
  await killFrom(install);

  const marker = fs.existsSync(path.join(install, "resources", "marcador-versao-nova.txt"));
  const asar = fs.statSync(path.join(install, "resources", "app.asar")).size;
  if (!finished) fail(`${name}: o aplicador não terminou em 2 min.`);
  if (breakNewVersion) {
    if (marker) fail(`${name}: arquivo da versão quebrada ficou na instalação.`);
    if (fs.existsSync(path.join(install, "resources", "versao-quebrada-teste.txt"))) {
      fail(`${name}: o marcador da versão quebrada ficou na instalação.`);
    }
    if (asar !== originalAsar) fail(`${name}: app.asar não voltou ao original.`);
    if (!/Versão anterior restaurada/.test(log))
      fail(`${name}: a versão anterior não foi restaurada.`);
  } else {
    if (!marker) fail(`${name}: os arquivos da versão nova não chegaram na instalação.`);
    if (!/Atualização concluída/.test(log)) fail(`${name}: a versão nova não confirmou que abriu.`);
  }
  if (process.exitCode) printDiagnostics(name, startedAt);
  else console.log(`OK: ${name}`);
  process.exitCode = process.exitCode || failedBefore;
}

(async () => {
  if (process.platform !== "win32") {
    console.log("Teste de atualização só roda no Windows.");
    return;
  }
  if (!fs.existsSync(path.join(PACKAGE, "WinCare.exe"))) {
    console.error("Rode `npm run wincare:package` antes.");
    process.exit(1);
  }
  const others = othersRunning();
  if (others?.length) {
    console.error(
      `Feche o WinCare antes do teste (inclusive na bandeja): ${others.map((p) => `${p.pid} ${p.path || "(sem caminho, talvez como administrador)"}`).join("; ")}.\n` +
        "Com ele aberto, a versão nova que o teste abre fecha sozinha (instância única) e a atualização volta.",
    );
    process.exit(1);
  }
  console.log(`instalação: ${WORK_INSTALL}  |  versão nova: ${WORK_TEMP}`);
  try {
    await scenario("versao-nova-abre", { breakNewVersion: false });
    await scenario("versao-nova-quebrada", { breakNewVersion: true });
    await scenario("atualizacao-pequena", { delta: true });
  } finally {
    await killFrom(WORK_INSTALL);
    await killFrom(WORK_TEMP);
    for (const dir of [WORK_INSTALL, WORK_TEMP]) {
      try {
        // Os apps reabertos pelo teste podem levar alguns segundos para soltar os arquivos.
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
      } catch (error) {
        console.warn(`Aviso: não foi possível apagar ${dir} (${error.code}).`);
      }
    }
  }
  if (process.exitCode) console.error("\nTeste de atualização FALHOU.");
  else console.log("\nTeste de atualização OK.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
