/**
 * Teste da etapa 5 no app Tauri (resto da tela Limpeza) sem mexer em nada do
 * usuário além de um arquivo de teste criado aqui:
 *
 *   node tests/tauri/test-etapa5.cjs --exe <wincare.exe>
 *
 * 1. Ferramentas pela tela (`window.wincare.run`): linha que não é do catálogo
 *    é recusada; Prefetch sem administrador responde "permissão negada" (sem
 *    apagar nada); "Otimizar memória" roda de verdade.
 * 2. Arquivos esquecidos: um instalador de teste com data antiga em Downloads
 *    aparece na lista e vai para a Lixeira pelo id; id inventado é recusado.
 * 3. Ferramentas no modo administrador (`--elevated-tool`), sem UAC e com
 *    TEMP/WINDIR apontando para pastas de teste: temporários e Prefetch são
 *    apagados; ferramenta fora da lista é recusada.
 *
 * "Recriar cache de ícones" não roda aqui: ele reinicia o Explorer do usuário.
 */
const { chromium } = require("@playwright/test");
const { execFileSync, spawn, spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { killExe } = require("./kill-exe.cjs");

const PORT = 9223;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const exeArg = process.argv.indexOf("--exe");
if (exeArg < 0) throw new Error("Use --exe <wincare.exe>");
const EXE = path.resolve(process.argv[exeArg + 1]);

/** Linha de comando da ferramenta no catálogo da interface (mesma que a tela manda). */
function catalogCommand(id) {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "..", "src", "lib", "wincare", "tools.ts"),
    "utf8",
  );
  const start = source.indexOf(`id: "${id}",`);
  const block = source.slice(start, source.indexOf('\n    id: "', start + 1));
  const match = /command:\s*("(?:[^"\\]|\\.)*")/.exec(block);
  return JSON.parse(match[1]);
}

function killAll() {
  try {
    killExe(EXE);
  } catch {
    /* nada rodando */
  }
}

async function openApp(env) {
  killAll();
  spawn(EXE, [], {
    env: {
      ...process.env,
      ...env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`,
    },
    detached: true,
    stdio: "ignore",
  }).unref();
  const started = Date.now();
  while (Date.now() - started < 40_000) {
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

function downloadsDir() {
  const out = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      "(New-Object -ComObject Shell.Application).Namespace('shell:Downloads').Self.Path",
    ],
    { encoding: "utf8", windowsHide: true },
  );
  return out.stdout.trim() || path.join(os.homedir(), "Downloads");
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wincare-etapa5-"));
  const testFile = path.join(downloadsDir(), `wincare-teste-instalador-${process.pid}.exe`);
  const results = {};
  try {
    fs.writeFileSync(testFile, Buffer.alloc(123_456));
    const old = new Date(Date.now() - 60 * 24 * 3600 * 1000);
    fs.utimesSync(testFile, old, old);

    const { browser, page } = await openApp({ WINCARE_DATA_DIR: path.join(root, "dados") });
    const admin = await page.evaluate(() => window.wincare.isElevated());
    const refused = await page
      .evaluate(() =>
        window.wincare
          .run("del /s /q C:\\nada", () => {})
          .then(
            () => "rodou",
            (e) => e.code,
          ),
      )
      .catch((e) => String(e));
    const prefetch = admin
      ? "pulado (app como administrador)"
      : await page.evaluate(
          (command) => window.wincare.run(command, () => {}, { elevated: false }),
          catalogCommand("prefetch"),
        );
    const memory = await page.evaluate(() => window.wincare.optimizeMemory());
    results.tools = {
      admin,
      unknownCommand: refused,
      prefetchWithoutAdmin: prefetch,
      memory: {
        ok: memory.ok,
        freedMb: memory.freedMb,
        trimmed: memory.trimmed,
        skipped: memory.skipped,
        standbyPurged: memory.standbyPurged,
        message: memory.message,
      },
    };

    const t0 = Date.now();
    const scan = await page.evaluate(() => window.wincare.storageForgotten("180d"));
    const mine = scan.installers.find((i) => i.path.toLowerCase() === testFile.toLowerCase());
    const fake = await page.evaluate(() =>
      window.wincare.storageTrash(["g99999", "s1-f1"], "forgotten"),
    );
    const trashed = mine
      ? await page.evaluate((id) => window.wincare.storageTrash([id], "forgotten"), mine.id)
      : null;
    const reveal = await page.evaluate(() => window.wincare.storageReveal("g99999"));
    results.forgotten = {
      ms: Date.now() - t0,
      installers: scan.installers.length,
      oldDownloads: scan.oldDownloads.length,
      testFileFound: !!mine && {
        where: mine.where,
        category: mine.category,
        sizeBytes: mine.sizeBytes,
      },
      fakeIdsRefused: fake.removed === 0 && fake.failed.length === 2,
      trashed,
      testFileGone: !fs.existsSync(testFile),
      revealUnknownRefused: reveal.ok === false,
    };
    await browser.close().catch(() => {});
    killAll();

    const fakeTemp = path.join(root, "Temp");
    const fakeWin = path.join(root, "Windows");
    for (const dir of [
      path.join(fakeTemp, "sub"),
      path.join(fakeWin, "Temp"),
      path.join(fakeWin, "Prefetch"),
    ]) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(path.join(fakeTemp, "a.tmp"), Buffer.alloc(300_000));
    fs.writeFileSync(path.join(fakeTemp, "sub", "b.tmp"), Buffer.alloc(100_000));
    fs.writeFileSync(path.join(fakeWin, "Temp", "c.tmp"), Buffer.alloc(50_000));
    fs.writeFileSync(path.join(fakeWin, "Prefetch", "APP.EXE-1234.pf"), Buffer.alloc(20_000));
    // Só sai temporário com mais de 24 h; o recente (instalação aberta) fica.
    const twoDaysAgo = new Date(Date.now() - 48 * 3_600_000);
    for (const file of [
      path.join(fakeTemp, "a.tmp"),
      path.join(fakeTemp, "sub", "b.tmp"),
      path.join(fakeTemp, "sub"),
      path.join(fakeWin, "Temp", "c.tmp"),
    ]) {
      fs.utimesSync(file, twoDaysAgo, twoDaysAgo);
    }
    fs.writeFileSync(path.join(fakeTemp, "recente.tmp"), Buffer.alloc(10_000));
    const env = { ...process.env, TEMP: fakeTemp, WINDIR: fakeWin };
    const tool = (id) => {
      const out = path.join(root, `${id}.json`);
      const status = spawnSync(EXE, [`--elevated-tool=${id}`, `--result-file=${out}`], {
        env,
        windowsHide: true,
      }).status;
      return { status, out: fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, "utf8")) : null };
    };
    results.elevatedTools = {
      temp: tool("temp"),
      tempOnlyRecentLeft:
        fs.readdirSync(fakeTemp).join() === "recente.tmp" &&
        fs.readdirSync(path.join(fakeWin, "Temp")).length === 0,
      prefetch: tool("prefetch"),
      prefetchEmpty: fs.readdirSync(path.join(fakeWin, "Prefetch")).length === 0,
      unknown: tool("format-c"),
    };
  } finally {
    killAll();
    fs.rmSync(testFile, { force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }

  console.log(JSON.stringify(results, null, 2));
  const r = results;
  const checks = {
    unknownCommandRefused: r.tools.unknownCommand === "unavailable",
    prefetchNeedsAdmin: r.tools.admin || r.tools.prefetchWithoutAdmin.code === 1,
    memory: r.tools.memory.ok && r.tools.memory.trimmed > 0,
    forgotten:
      !!r.forgotten.testFileFound &&
      r.forgotten.testFileFound.category === "installer" &&
      r.forgotten.fakeIdsRefused &&
      r.forgotten.trashed?.removed === 1 &&
      r.forgotten.testFileGone &&
      r.forgotten.revealUnknownRefused,
    elevatedTools:
      r.elevatedTools.temp.status === 0 &&
      r.elevatedTools.tempOnlyRecentLeft &&
      r.elevatedTools.prefetch.status === 0 &&
      r.elevatedTools.prefetchEmpty &&
      r.elevatedTools.unknown.status === 1 &&
      r.elevatedTools.unknown.out === null,
  };
  console.log(JSON.stringify(checks, null, 2));
  const failed = Object.entries(checks)
    .filter(([, ok]) => !ok)
    .map(([name]) => name);
  console.log(failed.length ? `FALHOU: ${failed.join(", ")}` : "OK: todos os cenários passaram");
  process.exit(failed.length ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  killAll();
  process.exit(1);
});
