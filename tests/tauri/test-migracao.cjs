/**
 * Teste da troca do WinCare em Electron pelo WinCare em Tauri.
 *
 * 1. Atualização: o atualizador do Electron baixa o WinCare-Windows-x64.zip,
 *    extrai e abre o WinCare.exe novo com os argumentos de
 *    update-apply.cjs do Electron (buildApplyArgs, copiado abaixo). Aqui o exe do Tauri recebe
 *    esses mesmos argumentos numa pasta que imita a instalação do Electron:
 *    ele entra no lugar do WinCare.exe, abre, e só então apaga os arquivos do
 *    Electron (os do usuário ficam).
 * 2. Configurações da tela: se este PC tem o armazenamento do WinCare em
 *    Electron, uma cópia dele vai para a pasta de dados do teste e precisa
 *    aparecer na tela do Tauri (tudo fica no PC, numa pasta temporária).
 * 3. Abrir com o Windows e rotinas: com nomes de teste ("WinCare-Dev"…), uma
 *    entrada e uma rotina apontando para outro exe passam a abrir este exe.
 *
 *   node tests/tauri/test-migracao.cjs --exe <wincare.exe>
 */
const { chromium } = require("@playwright/test");
const { execFileSync, spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { exePids, killExe } = require("./kill-exe.cjs");

const PORT = 9223;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const exeArg = process.argv.indexOf("--exe");
if (exeArg < 0) throw new Error("Use --exe <wincare.exe>");
const EXE = fs.realpathSync.native(path.resolve(process.argv[exeArg + 1]));
// O prefixo é o mesmo do atualizador: killExe fecha o que sobrar dali.
const ROOT = fs.realpathSync.native(
  fs.mkdtempSync(path.join(os.tmpdir(), "wincare-tauri-update-migra-")),
);
const PREFIX = path.join(path.dirname(ROOT), "wincare-tauri-update-");
const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const TEST_LOGIN = "WinCare-Dev";
const TEST_TASK = "WinCare-Dev-Limpeza";
/**
 * Argumentos que o WinCare em Electron passa ao exe novo (buildApplyArgs de
 * electron/update-apply.cjs, já instalado nos PCs; o código saiu do repositório).
 */
function buildApplyArgs({ installDir, pid, logFile }) {
  return [
    "--apply-update",
    `--install-dir=${installDir}`,
    `--old-pid=${pid}`,
    `--log-file=${logFile}`,
  ];
}

const ELECTRON_STORAGE = path.join(
  process.env.APPDATA || "",
  "WinCare",
  "Local Storage",
  "leveldb",
);

const results = [];
const check = (name, ok, detail) => {
  results.push({ ok: !!ok });
  console.log(`${ok ? "ok  " : "FALHOU"} ${name}${detail ? ` — ${detail}` : ""}`);
};

function killAll() {
  killExe(EXE);
  killExe(PREFIX, { prefix: true });
}

async function mainPage(timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`, { timeout: 2000 });
      const page = browser
        .contexts()[0]
        ?.pages()
        .find((p) => !p.url().includes("painel"));
      if (page) {
        await page.waitForFunction(() => !!window.wincare, null, { timeout: 15_000 });
        return { browser, page };
      }
      await browser.close();
    } catch {
      /* ainda sem janela */
    }
    await sleep(500);
  }
  return null;
}

async function waitFor(fn, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = fn();
    if (value) return value;
    await sleep(500);
  }
  return fn();
}

function regValue(name) {
  try {
    const out = execFileSync("reg", ["query", RUN_KEY, "/v", name], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const line = out.split(/\r?\n/).find((l) => l.includes("REG_SZ"));
    return line ? line.split("REG_SZ")[1].trim() : null;
  } catch {
    return null;
  }
}

function taskCommand(name) {
  try {
    const xml = execFileSync("schtasks", ["/Query", "/TN", name, "/XML"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const m = xml.match(/<Command>([^<]*)<\/Command>/);
    return m ? m[1].replace(/&amp;/g, "&").replace(/^"|"$/g, "") : null;
  } catch {
    return null;
  }
}

const ELECTRON_FILES = [
  ["resources", "app.asar"],
  ["locales", "pt-BR.pak"],
  ["ffmpeg.dll"],
  ["icudtl.dat"],
  ["v8_context_snapshot.bin"],
  ["chrome_100_percent.pak"],
];

async function migration() {
  console.log("\n— Atualização do Electron para o Tauri");
  const install = path.join(ROOT, "app");
  const source = path.join(ROOT, "novo");
  const data = path.join(ROOT, "dados");
  fs.mkdirSync(install, { recursive: true });
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(install, "WinCare.exe"), "WinCare em Electron (de mentira)");
  for (const parts of ELECTRON_FILES) {
    const file = path.join(install, ...parts);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "electron");
  }
  fs.writeFileSync(path.join(install, "minhas-notas.txt"), "do usuário");
  fs.copyFileSync(EXE, path.join(source, "WinCare.exe"));

  const hasElectronStorage = fs.existsSync(ELECTRON_STORAGE);
  if (hasElectronStorage) {
    fs.cpSync(ELECTRON_STORAGE, path.join(data, "Local Storage", "leveldb"), { recursive: true });
  }

  // "Electron antigo" ainda aberto por um instante: o exe novo espera ele fechar.
  const old = spawn(process.execPath, ["-e", "setTimeout(() => {}, 2500)"], { stdio: "ignore" });
  const logFile = path.join(ROOT, "apply.log");
  const args = buildApplyArgs({ installDir: install, pid: old.pid, logFile });
  spawn(path.join(source, "WinCare.exe"), args, {
    cwd: source,
    env: {
      ...process.env,
      WINCARE_DATA_DIR: data,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`,
    },
    detached: true,
    stdio: "ignore",
  }).unref();

  const log = await waitFor(() => {
    const text = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8") : "";
    return /Atualização concluída|voltando|cancelada/.test(text) &&
      text.includes("Arquivos do Electron")
      ? text
      : /voltando|cancelada/.test(text)
        ? text
        : null;
  }, 90_000);
  const exe = path.join(install, "WinCare.exe");
  check(
    "Troca concluída",
    /Atualização concluída/.test(log || ""),
    (log || "sem log").split(/\r?\n/).pop(),
  );
  check("WinCare.exe agora é o do Tauri", fs.existsSync(exe) && sha(exe) === sha(EXE));
  check(
    "Arquivos do Electron apagados",
    ELECTRON_FILES.every((parts) => !fs.existsSync(path.join(install, parts[0]))),
  );
  check(
    "Arquivo do usuário e sem cópia .old",
    fs.existsSync(path.join(install, "minhas-notas.txt")) &&
      !fs.existsSync(path.join(install, "WinCare.exe.old")),
  );
  check(
    "WinCare novo aberto da pasta do app",
    exePids(exe).length === 1,
    `${exePids(exe).length} processo(s)`,
  );

  const opened = await mainPage(30_000);
  check("Janela do WinCare novo", !!opened);
  if (opened) {
    const info = await opened.page.evaluate(() => ({
      title: document.title,
      state: localStorage.getItem("wincare-state"),
      imported: localStorage.getItem("wincare-electron-imported"),
    }));
    const marker = path.join(data, "electron-storage-imported.txt");
    if (hasElectronStorage) {
      check(
        "Configurações da tela do Electron importadas",
        info.imported === "1" && !!info.state && fs.readFileSync(marker, "utf8") === "1",
        `wincare-state com ${info.state ? info.state.length : 0} caracteres`,
      );
    } else {
      console.log("     (este PC não tem dados do Electron: importação não conferida)");
    }
    await opened.browser.close().catch(() => {});
  }
  killExe(exe);
  await sleep(1500);
}

async function takeover() {
  console.log("\n— Abrir com o Windows e rotinas passam para este exe");
  const data = path.join(ROOT, "dados-2");
  const other = "C:\\Pasta Antiga\\WinCare.exe";
  if (regValue(TEST_LOGIN) !== null || taskCommand(TEST_TASK) !== null) {
    check("Sem sobras de teste anterior", false, `${TEST_LOGIN} / ${TEST_TASK} já existem`);
    return;
  }
  execFileSync(
    "reg",
    ["add", RUN_KEY, "/v", TEST_LOGIN, "/t", "REG_SZ", "/d", `"${other}" --hidden`, "/f"],
    {
      stdio: "ignore",
    },
  );
  execFileSync(
    "schtasks",
    [
      "/Create",
      "/TN",
      TEST_TASK,
      "/TR",
      `"${other}" --wincare-job=cleanup`,
      "/SC",
      "ONCE",
      "/ST",
      "23:59",
      "/F",
    ],
    { stdio: "ignore" },
  );
  try {
    spawn(EXE, ["--hidden"], {
      env: {
        ...process.env,
        WINCARE_DATA_DIR: data,
        WINCARE_TEST_TAKEOVER: "1",
        // Os atalhos que o app confere ficam numa pasta do teste.
        WINCARE_TEST_SHORTCUT_DIR: path.join(ROOT, "atalhos"),
      },
      detached: true,
      stdio: "ignore",
    }).unref();
    const wanted = `"${EXE}" --hidden`;
    const login = await waitFor(() => {
      const v = regValue(TEST_LOGIN);
      return v && v.toLowerCase() === wanted.toLowerCase() ? v : null;
    }, 30_000);
    check(
      "Abrir com o Windows aponta para este exe",
      !!login,
      regValue(TEST_LOGIN) === wanted ? "" : "outro caminho",
    );
    const task = await waitFor(() => {
      const c = taskCommand(TEST_TASK);
      return c && c.toLowerCase() === EXE.toLowerCase() ? c : null;
    }, 30_000);
    check("Rotina aponta para este exe", !!task);
  } finally {
    killExe(EXE);
    try {
      execFileSync("reg", ["delete", RUN_KEY, "/v", TEST_LOGIN, "/f"], { stdio: "ignore" });
    } catch {
      /* já não existe */
    }
    try {
      execFileSync("schtasks", ["/Delete", "/TN", TEST_TASK, "/F"], { stdio: "ignore" });
    } catch {
      /* já não existe */
    }
  }
}

(async () => {
  killAll();
  try {
    await migration();
    await takeover();
  } finally {
    killAll();
    await sleep(2000);
    fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} ok`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  killAll();
  process.exit(1);
});
