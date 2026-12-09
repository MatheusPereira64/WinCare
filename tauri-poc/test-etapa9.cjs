/**
 * Teste da etapa 9 no app Tauri (atualizar programas pelo winget). Não
 * atualiza nenhum programa de verdade; usa uma pasta de dados própria
 * (WINCARE_DATA_DIR) e apaga só o que ele mesmo cria:
 *
 *   node tauri-poc/test-etapa9.cjs --exe <wincare-tauri-poc.exe>
 *
 * 1. winget de verdade, só leitura: a lista de atualizações e a tela
 *    Programas; ignorar e voltar a mostrar (fica só na pasta de teste).
 * 2. Ids fora da lista (ou que parecem argumentos) são recusados.
 * 3. Fila com um winget falso (WINCARE_TEST_WINGET, um .cmd de teste): um
 *    programa atualiza, um falha (programa aberto), um pede reiniciar; avisos
 *    para a tela, resumo e Histórico. Depois, cancelar os que faltam.
 */
const { chromium } = require("@playwright/test");
const { execFileSync, spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const PORT = 9223;
const EXE_NAME = "wincare-tauri-poc.exe";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const exeArg = process.argv.indexOf("--exe");
if (exeArg < 0) throw new Error("Use --exe <wincare-tauri-poc.exe>");
const EXE = path.resolve(process.argv[exeArg + 1]);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "wincare-etapa9-"));
const FAKE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "wincare-fake-winget-"));

function killAll() {
  try {
    execFileSync("taskkill", ["/IM", EXE_NAME, "/T", "/F"], { stdio: "ignore" });
  } catch {
    /* nada rodando */
  }
}

async function openApp(env = {}) {
  killAll();
  await sleep(2000); // a instância anterior termina de fechar
  spawn(EXE, [], {
    env: {
      ...process.env,
      ...env,
      WINCARE_DATA_DIR: DATA,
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

/** winget falso: lista 3 programas; "upgrade --id X" espera 2 s e sai com o código de X. */
function writeFakeWinget() {
  const pad = (s, n) => s + " ".repeat(Math.max(1, n - s.length));
  const row = (c) => pad(c[0], 24) + pad(c[1], 23) + pad(c[2], 9) + pad(c[3], 12) + c[4];
  const table = [
    row(["Nome", "ID", "Versão", "Disponível", "Origem"]),
    "-".repeat(77),
    row(["Programa Um", "Fake.One", "1.0", "1.1", "winget"]),
    row(["Programa Dois", "Fake.Two", "2.0", "2.1", "winget"]),
    row(["Programa Três", "Fake.Three", "3.0", "3.1", "winget"]),
    "3 atualizações disponíveis.",
    "",
  ].join("\r\n");
  fs.writeFileSync(path.join(FAKE_DIR, "table.txt"), table, "utf8");
  // 0x8A150101 (programa aberto) e 0x8A150109 (reiniciar para concluir), com sinal.
  const cmd = [
    "@echo off",
    'if "%2"=="--id" goto upgrade',
    'type "%~dp0table.txt"',
    "exit /b 0",
    ":upgrade",
    "ping -n 3 127.0.0.1 >nul",
    'if "%3"=="Fake.Two" exit /b -1978334975',
    'if "%3"=="Fake.Three" exit /b -1978334967',
    "exit /b 0",
    "",
  ].join("\r\n");
  const file = path.join(FAKE_DIR, "winget.cmd");
  fs.writeFileSync(file, cmd, "utf8");
  return file;
}

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "ok  " : "FALHOU"} ${name}${detail ? ` — ${detail}` : ""}`);
};

(async () => {
  let browser;
  try {
    // 1. winget de verdade (só leitura).
    let opened = await openApp();
    browser = opened.browser;
    let page = opened.page;
    const t0 = Date.now();
    const list = await page.evaluate(() => window.wincare.programUpdates());
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    const idOk = (id) => /^[A-Za-z0-9][\w.+-]{0,127}$/.test(id);
    check(
      "Lista do winget",
      list.ok && Array.isArray(list.items) && list.items.every((i) => idOk(i.id) && i.available),
      `${list.items?.length} com versão nova, ${list.skipped} pulados, ${secs} s`,
    );
    const first = list.items?.[0];
    if (first) {
      const ignored = await page.evaluate(
        (id) => window.wincare.programUpdateIgnore(id, "version"),
        first.id,
      );
      const file = JSON.parse(fs.readFileSync(path.join(DATA, "program-updates-ignored.json")));
      check(
        "Ignorar a versão oferecida",
        ignored.ok &&
          !ignored.items.some((i) => i.id === first.id) &&
          ignored.ignored.some((i) => i.id === first.id && i.version === first.available) &&
          file.items[first.id]?.mode === "version",
        first.name,
      );
      const restored = await page.evaluate(
        (id) => window.wincare.programUpdateRestore(id),
        first.id,
      );
      check(
        "Voltar a mostrar",
        restored.ok && restored.items.some((i) => i.id === first.id) && !restored.ignored.length,
      );
    }

    await page.click('a[href$="/programas"]');
    await page.waitForFunction(
      () => document.body.innerText.includes("Atualizações de programas"),
      null,
      { timeout: 30_000 },
    );
    await page.waitForFunction(
      () => !document.body.innerText.includes("Procurando versões novas"),
      null,
      { timeout: 150_000 },
    );
    const text = await page.evaluate(() => document.body.innerText);
    check(
      "Tela Programas mostra as atualizações",
      first ? text.includes(first.name) : text.includes("Tudo em dia"),
    );
    check("Sem aviso de função indisponível", !/Ainda não disponível/.test(text));

    // 2. Ids fora da lista.
    const bad = await page.evaluate(() =>
      window.wincare.programUpdateEnqueue(["--force", "x & calc", "Nao.Existe"]),
    );
    check(
      "Ids fora da lista recusados",
      !bad.ok && bad.rejected.length === 3 && !bad.running,
      bad.message,
    );
    const badIgnore = await page.evaluate(() => window.wincare.programUpdateIgnore("--all", "all"));
    check("Ignorar id fora da lista recusado", !badIgnore.ok && badIgnore.reason === "unknown-id");
    await browser.close().catch(() => {});

    // 3. Fila com winget falso.
    opened = await openApp({ WINCARE_TEST_WINGET: writeFakeWinget() });
    browser = opened.browser;
    page = opened.page;
    const fake = await page.evaluate(() => window.wincare.programUpdates());
    check(
      "Lista do winget falso",
      fake.ok && fake.items.map((i) => i.id).join() === "Fake.One,Fake.Two,Fake.Three",
    );
    const run = await page.evaluate(async () => {
      const events = [];
      const stop = window.wincare.onProgramUpdateQueue((s) => events.push(s));
      const started = await window.wincare.programUpdateEnqueue([
        "Fake.One",
        "Fake.Two",
        "Fake.Three",
        "Fake.One",
      ]);
      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline) {
        const s = await window.wincare.programUpdateState();
        if (!s.running) break;
        await new Promise((r) => setTimeout(r, 300));
      }
      stop();
      const state = await window.wincare.programUpdateState();
      const history = await window.wincare.maintenanceHistory();
      // Já atualizado: sai da lista que pode ser atualizada (sem listar de novo).
      const again = await window.wincare.programUpdateEnqueue(["Fake.One"]);
      return { started, state, events: events.length, history: history.events, again };
    });
    check(
      "Fila roda um por vez, sem repetir",
      run.started.ok && run.started.total === 3 && run.events >= 4,
      `${run.events} avisos para a tela`,
    );
    const byId = Object.fromEntries(run.state.results.map((r) => [r.id, r]));
    check(
      "Resultado de cada programa",
      byId["Fake.One"].status === "updated" &&
        byId["Fake.Two"].status === "failed" &&
        byId["Fake.Two"].message === "O programa está aberto. Feche-o e tente de novo." &&
        byId["Fake.Three"].status === "updated" &&
        byId["Fake.Three"].restartRequired,
    );
    check(
      "Resumo do lote",
      run.state.summary?.title === "2 atualizados, 1 falhou" && run.state.summary.restartRequired,
      run.state.summary?.title,
    );
    check(
      "Histórico registra cada programa",
      run.history.filter((e) => e.action === "program-update").length === 3 &&
        run.history.some((e) => e.title === "Programa Dois não foi atualizado" && !e.ok),
    );
    check("Atualizados saem da lista", !run.again.ok && run.again.rejected[0] === "Fake.One");

    const cancel = await page.evaluate(async () => {
      await window.wincare.programUpdateDismiss();
      await window.wincare.programUpdates();
      await window.wincare.programUpdateEnqueue(["Fake.Two"]);
      const list = await window.wincare.programUpdates(); // fila rodando: devolve a última lista
      const out = await window.wincare.programUpdateCancel();
      while ((await window.wincare.programUpdateState()).running) {
        await new Promise((r) => setTimeout(r, 300));
      }
      return { busy: list.busy, out, state: await window.wincare.programUpdateState() };
    });
    check("Lista não roda outro winget com a fila andando", cancel.busy === true);
    check(
      "Cancelar não interrompe o que está instalando",
      cancel.out.ok &&
        cancel.state.results.length === 1 &&
        cancel.state.results[0].status === "failed",
      cancel.state.summary?.title,
    );
  } finally {
    if (browser) await browser.close().catch(() => {});
    killAll();
    fs.rmSync(DATA, { recursive: true, force: true });
    fs.rmSync(FAKE_DIR, { recursive: true, force: true });
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} ok`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error(e);
  killAll();
  process.exit(1);
});
