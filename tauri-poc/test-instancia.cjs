/**
 * Teste da cópia única e do arquivo de log no app Tauri.
 *
 * - Abre o app só na bandeja (--hidden), abre de novo: continua um processo e a
 *   janela da primeira cópia aparece (como o second-instance do Electron).
 * - Outra pasta de dados é outro app (a trava é por pasta, como no Electron).
 * - logs\wincare.log recebe a abertura e os erros da interface.
 *
 *   node tauri-poc/test-instancia.cjs --exe <wincare-tauri-poc.exe>
 */
const { chromium } = require("@playwright/test");
const { execFileSync, spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const PORT = 9223;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const exeArg = process.argv.indexOf("--exe");
if (exeArg < 0) throw new Error("Use --exe <wincare-tauri-poc.exe>");
const EXE = path.resolve(process.argv[exeArg + 1]);
const NAME = path.basename(EXE);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "wincare-instancia-"));
const OTHER = fs.mkdtempSync(path.join(os.tmpdir(), "wincare-instancia-"));
const LOG = path.join(DATA, "logs", "wincare.log");

function killAll() {
  try {
    execFileSync("taskkill", ["/IM", NAME, "/T", "/F"], { stdio: "ignore" });
  } catch {
    /* nada rodando */
  }
}

/** PIDs do exe (só o processo do app; o WebView2 é outro exe). */
function pids() {
  const out = execFileSync("tasklist", ["/FI", `IMAGENAME eq ${NAME}`, "/FO", "CSV", "/NH"], {
    encoding: "utf8",
  });
  return out
    .split(/\r?\n/)
    .filter((l) => l.includes(NAME))
    .map((l) => Number(l.split('","')[1]));
}

function launch(dir, args = [], port = PORT) {
  spawn(EXE, args, {
    env: {
      ...process.env,
      WINCARE_DATA_DIR: dir,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
    },
    detached: true,
    stdio: "ignore",
  }).unref();
}

async function mainPage(timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`, {
        timeout: 2000,
      });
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

const results = [];
const check = (name, ok, detail) => {
  results.push({ ok: !!ok });
  console.log(`${ok ? "ok  " : "FALHOU"} ${name}${detail ? ` — ${detail}` : ""}`);
};

(async () => {
  let opened;
  try {
    killAll();
    await sleep(2000);

    // 1) Só na bandeja: nenhuma janela.
    launch(DATA, ["--hidden"]);
    await sleep(6000);
    const first = pids();
    const noWindow = await mainPage(3000);
    if (noWindow) await noWindow.browser.close();
    check("Abre só na bandeja", first.length === 1 && !noWindow, `${first.length} processo`);

    // 2) Abrir de novo: a segunda cópia sai e a primeira mostra a janela.
    launch(DATA);
    opened = await mainPage(20_000);
    await sleep(2000);
    const after = pids();
    check(
      "Abrir de novo mostra a janela da que já está aberta",
      opened && after.length === 1 && after[0] === first[0],
      `${after.length} processo, o mesmo de antes: ${after[0] === first[0]}`,
    );

    // 3) Outra pasta de dados é outro app.
    launch(OTHER, ["--hidden"], PORT + 1);
    await sleep(6000);
    check(
      "Outra pasta de dados abre outra cópia",
      pids().length === 2,
      `${pids().length} processos`,
    );

    // 4) Log: abertura e erros da interface, com limite por minuto.
    if (opened) {
      await opened.page.evaluate(() => {
        console.error("teste-do-log", new Error("quebrou"));
        console.warn("aviso-do-log\ncom quebra");
        for (let i = 0; i < 40; i++) console.error(`muitos-${i}`);
        Promise.reject(new Error("promessa-do-log"));
      });
      await sleep(1500);
    }
    const log = fs.existsSync(LOG) ? fs.readFileSync(LOG, "utf8") : "";
    const lines = log.trim().split(/\r?\n/);
    const renderer = lines.filter((l) => l.includes("[renderer]"));
    check(
      "Log da abertura",
      /^\[\d{4}-\d\d-\d\dT[\d:.]+Z\] \[INFO\] \[app\] WinCare [\d.]+ aberto$/.test(lines[0]),
      lines[0],
    );
    check(
      "Erros da interface no log",
      renderer.some((l) => l.includes("[ERROR] [renderer] teste-do-log quebrou")) &&
        renderer.some((l) => l.includes("[WARN] [renderer] aviso-do-log com quebra")),
      `${renderer.length} linhas da interface`,
    );
    check(
      "No máximo 30 por minuto",
      renderer.length === 30 && lines.every((l) => l.length < 700),
      `${renderer.length} de 43 enviadas`,
    );
  } finally {
    if (opened) await opened.browser.close().catch(() => {});
    killAll();
    await sleep(2000);
    for (const dir of [DATA, OTHER]) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    }
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} ok`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  killAll();
  process.exit(1);
});
