/**
 * Teste de ponta a ponta do atualizador do WinCare em Tauri (src/updater.rs),
 * sem GitHub: um servidor local faz o papel da lista de releases
 * (WINCARE_UPDATE_FEED, só aceito em 127.0.0.1) e serve o exe novo.
 *
 *   node tests/tauri/test-update.cjs --old <exe 1.3.0> --new <exe 1.3.1>
 *
 * Cenários (cada um numa pasta de instalação e perfil limpos):
 *   atualiza    1.3.0 → 1.3.1: o exe é trocado, a versão nova abre e a cópia
 *               de segurança (.old) some.
 *   volta       a versão nova "não abre" (WINCARE_UPDATE_SIMULATE_BROKEN): em
 *               poucos segundos o exe antigo volta e abre de novo.
 *   adulterado  o SHA-256 publicado não confere: nada é trocado e o app segue.
 *
 * A tela é acessada pelo WebView2 (porta de depuração 9223) com o Playwright.
 */
const { chromium } = require("@playwright/test");
const { execFileSync, spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { killExe } = require("./kill-exe.cjs");

const ASSET = "WinCare-Windows-x64.exe";
const EXE_NAME = "WinCare.exe";
const PORT = 9223;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

function opts(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--old") o.old = path.resolve(argv[++i]);
    else if (argv[i] === "--new") o.new = path.resolve(argv[++i]);
  }
  if (!o.old || !o.new) throw new Error("Use --old <exe> --new <exe>");
  return o;
}

function killAll() {
  try {
    // O teste e o atualizador usam pastas temporárias "wincare-tauri-update-…".
    killExe(path.join(os.tmpdir(), "wincare-tauri-update-"), { prefix: true });
  } catch {
    /* nada rodando */
  }
}

/** Lista de releases no formato do GitHub + o exe novo. */
function startFeed(newExe, { badDigest = false } = {}) {
  const bytes = fs.readFileSync(newExe);
  const digest = badDigest ? "0".repeat(64) : sha(newExe);
  const server = http.createServer((req, res) => {
    const base = `http://127.0.0.1:${server.address().port}`;
    if (req.url.startsWith("/releases")) {
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify([
          {
            tag_name: "v1.3.1",
            name: "WinCare 1.3.1 (teste)",
            body: "Teste local do atualizador.",
            html_url: "https://github.com/MatheusPereira64/WinCare/releases/tag/v1.3.1",
            assets: [
              {
                name: ASSET,
                size: bytes.length,
                digest: `sha256:${digest}`,
                browser_download_url: `${base}/asset`,
              },
            ],
          },
        ]),
      );
    } else if (req.url === "/asset") {
      res.setHeader("Content-Length", bytes.length);
      res.end(bytes);
    } else {
      res.statusCode = 404;
      res.end();
    }
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

async function connect(timeoutMs = 30_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
      const page = browser.contexts()[0]?.pages()[0];
      if (page) {
        await page.waitForFunction(() => !!window.wincare, null, { timeout: 15_000 });
        return { browser, page };
      }
      await browser.close();
    } catch {
      /* ainda abrindo */
    }
    await sleep(500);
  }
  throw new Error("A janela do WinCare não abriu");
}

async function scenario(name, o, { broken = false, badDigest = false } = {}) {
  killAll();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `wincare-tauri-update-${name}-`));
  const install = path.join(root, "app", EXE_NAME);
  fs.mkdirSync(path.dirname(install), { recursive: true });
  fs.copyFileSync(o.old, install);
  const feed = await startFeed(o.new, { badDigest });
  const env = {
    ...process.env,
    WINCARE_DATA_DIR: path.join(root, "dados"),
    WINCARE_UPDATE_FEED: `http://127.0.0.1:${feed.address().port}/releases`,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`,
  };
  if (broken) {
    env.WINCARE_UPDATE_SIMULATE_BROKEN = "1";
    env.WINCARE_UPDATE_OK_WAIT_MS = "8000";
  }
  const result = { name, ok: false };
  try {
    spawn(install, [], { env, detached: true, stdio: "ignore" }).unref();
    let { browser, page } = await connect();
    const info = await page.evaluate(() => window.wincare.checkForUpdate());
    result.check = {
      current: info.currentVersion,
      latest: info.latestVersion,
      updateAvailable: info.updateAvailable,
      canAutoUpdate: info.canAutoUpdate,
    };
    const phases = await page.evaluate(async () => {
      const seen = [];
      window.wincare.onUpdateProgress((p) => seen.push(p.phase));
      const r = await window.wincare.applyUpdate();
      return { r, seen: [...new Set(seen)] };
    });
    result.apply = { ok: phases.r.ok, reason: phases.r.reason, phases: phases.seen };
    await browser.close().catch(() => {});

    if (badDigest) {
      result.message = phases.r.message;
      result.installUnchanged = sha(install) === sha(o.old);
      ({ browser, page } = await connect(5000));
      result.stillRunning = (await page.evaluate(() => window.wincare.getAppVersion())) === "1.3.0";
      await browser.close().catch(() => {});
      result.ok = !phases.r.ok && result.installUnchanged && result.stillRunning;
      return result;
    }

    // Espera a troca terminar (o log do aplicador diz o fim).
    const logFile = phases.r.logFile;
    const done = broken ? /restaurada/ : /concluída/;
    const started = Date.now();
    while (Date.now() - started < 90_000) {
      const text = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8") : "";
      if (done.test(text) || /Falha|cancelada/.test(text)) break;
      await sleep(500);
    }
    result.log = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").split(/\r?\n/) : [];
    ({ browser, page } = await connect());
    result.runningVersion = await page.evaluate(() => window.wincare.getAppVersion());
    await browser.close().catch(() => {});
    result.installIs =
      sha(install) === sha(o.new) ? "nova" : sha(install) === sha(o.old) ? "antiga" : "?";
    result.backupLeft = fs.existsSync(`${install}.old`);
    result.ok = broken
      ? result.installIs === "antiga" && result.runningVersion === "1.3.0" && !result.backupLeft
      : result.installIs === "nova" && result.runningVersion === "1.3.1" && !result.backupLeft;
    return result;
  } catch (error) {
    result.error = error.message;
    return result;
  } finally {
    feed.close();
    killAll();
  }
}

(async () => {
  const o = opts(process.argv.slice(2));
  const results = [];
  results.push(await scenario("atualiza", o));
  results.push(await scenario("volta", o, { broken: true }));
  results.push(await scenario("adulterado", o, { badDigest: true }));
  for (const r of results) console.log(JSON.stringify(r, null, 2));
  const failed = results.filter((r) => !r.ok).map((r) => r.name);
  console.log(failed.length ? `FALHOU: ${failed.join(", ")}` : "OK: os 3 cenários passaram");
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error(e);
  killAll();
  process.exit(1);
});
