/**
 * Teste da etapa 7 no app Tauri (tela Reparo). Não roda nenhum reparo que
 * mude o Windows e não pede administrador:
 *
 *   node tests/tauri/test-etapa7.cjs --exe <wincare.exe>
 *
 * 1. Tela Reparo: as ferramentas aparecem e "Verificar disco (somente
 *    leitura)" roda pelo botão, com a saída do CHKDSK na tela.
 * 2. Saída ao vivo: as linhas chegam pelo evento enquanto a ferramenta roda
 *    (antes da resposta final), em ordem, e o resultado é a última linha.
 * 3. Ferramentas da tela Disco (status SMART, espaço livre) em Rust.
 * 4. Linha de comando fora do catálogo ou alterada é recusada.
 * 5. As funções de ponto de restauração e "Reabrir como administrador"
 *    existem (não são chamadas: pediriam administrador).
 */
const { chromium } = require("@playwright/test");
const { execFileSync, spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const { killExe } = require("./kill-exe.cjs");

const PORT = 9223;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const exeArg = process.argv.indexOf("--exe");
if (exeArg < 0) throw new Error("Use --exe <wincare.exe>");
const EXE = path.resolve(process.argv[exeArg + 1]);

function killAll() {
  try {
    killExe(EXE);
  } catch {
    /* nada rodando */
  }
}

async function openApp() {
  killAll();
  spawn(EXE, [], {
    env: {
      ...process.env,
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

const TOOLS_TS = fs.readFileSync(
  path.join(__dirname, "..", "..", "src", "lib", "wincare", "tools.ts"),
  "utf8",
);

/** Linha de comando do catálogo (string JS entre aspas simples ou duplas). */
function catalogCommand(id) {
  const start = TOOLS_TS.indexOf(`id: "${id}",`);
  if (start < 0) throw new Error(`${id} fora do tools.ts`);
  const rest = TOOLS_TS.slice(start);
  const m = rest.match(/command:\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/);
  return eval(m[1]);
}

/** Roda pela ponte e anota quando cada pedaço chegou e quando a resposta veio. */
async function runLive(page, command) {
  return page.evaluate(async (cmd) => {
    const t0 = performance.now();
    const chunks = [];
    const out = await window.wincare
      .run(cmd, (chunk) => chunks.push({ at: performance.now() - t0, chunk }))
      .catch((e) => ({ error: e.code || e.message }));
    return { out, chunks, doneAt: performance.now() - t0 };
  }, command);
}

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "ok  " : "FALHOU"} ${name}${detail ? ` — ${detail}` : ""}`);
};

(async () => {
  const { browser, page } = await openApp();
  try {
    const admin = await page.evaluate(() => window.wincare.isElevated());
    console.log(`Rodando ${admin ? "como administrador" : "sem administrador"}`);

    // 1. Tela Reparo pelo botão.
    await page.click('a[href$="/ferramentas"]');
    await page.click('main a[href$="/reparo"]');
    // Um problema por vez: junta o texto dos passos de cada um.
    let text = "";
    for (const problem of [
      "O Windows trava ou mostra erros",
      "O Windows não atualiza",
      "Quero poder voltar atrás",
      "O disco pode estar com erro",
    ]) {
      await page.getByRole("radio", { name: problem }).click({ timeout: 20_000 });
      await sleep(300);
      text += await page.evaluate(() => document.body.innerText);
    }
    await page.waitForSelector('button[aria-label="Executar Procurar erros no disco"]', {
      timeout: 20_000,
    });
    const names = [
      "Consertar arquivos do Windows",
      "Criar ponto de restauração",
      "Destravar o Windows Update",
    ];
    const shown = names.filter((n) => text.includes(n));
    check("Tela Reparo lista as ferramentas", shown.length >= 2, shown.join(", "));
    check("Sem aviso de função indisponível", !/Ainda não disponível/.test(text));

    await page.click('button[aria-label="Executar Procurar erros no disco"]');
    // Sem administrador o CHKDSK responde na hora (acesso negado); com, analisa o C:.
    await page.waitForFunction(
      () => !document.querySelector('button[aria-label^="Executando"]'),
      null,
      { timeout: 30 * 60_000 },
    );
    await sleep(500);
    const card = page.getByRole("article", { name: "Procurar erros no disco" });
    await card.getByRole("button", { name: "Resposta do Windows" }).click();
    await sleep(300);
    const after = await card.innerText();
    const chkdskShown = /CHKDSK|chkdsk|Acesso negado|privil|NTFS|sistema de arquivos/i.test(after);
    check(
      "CHKDSK rodou pelo botão e a saída aparece no cartão",
      chkdskShown,
      after.split("\n").slice(-2).join(" "),
    );

    // 2. Saída ao vivo, linha a linha.
    const chk = await runLive(page, catalogCommand("chkdsk"));
    const lines = chk.chunks.map((c) => c.chunk.trim()).filter(Boolean);
    check(
      "CHKDSK manda linhas pelo evento",
      lines.length > 0 && chk.chunks.every((c) => c.chunk.endsWith("\n")),
      `${lines.length} linha(s), código ${chk.out.code}: ${chk.out.result}`,
    );
    check("Resultado é a última linha", lines.length && chk.out.result === lines[lines.length - 1]);
    check(
      "Sem caracteres quebrados (página de código)",
      !lines.some((l) => /[\uFFFD\0\u00DB\u00D2\u00DF\u00DA]/.test(l)),
      lines[0],
    );
    check(
      "Linhas chegam antes da resposta final",
      chk.chunks.length && chk.chunks[0].at <= chk.doneAt,
      `1ª linha em ${Math.round(chk.chunks[0]?.at ?? -1)} ms, fim em ${Math.round(chk.doneAt)} ms`,
    );

    // 3. Ferramentas da tela Disco.
    const smart = await runLive(page, catalogCommand("smart"));
    check(
      "Status SMART em Rust",
      smart.out.code === 0 && smart.chunks.length >= 2,
      `${smart.chunks.length - 1} disco(s): ${smart.out.result}`,
    );
    const space = await runLive(page, catalogCommand("disk-space"));
    check(
      "Espaço livre por unidade em Rust",
      space.out.code === 0 && space.chunks.some((c) => /^[A-Z]:\s/.test(c.chunk)),
      space.out.result,
    );

    // 4. Fora do catálogo não roda.
    const fake = await runLive(page, "sfc /scannow & del C:\\x");
    const changed = await runLive(page, catalogCommand("chkdsk") + " /r");
    check(
      "Linha de comando fora do catálogo é recusada",
      fake.out.error === "unavailable" &&
        changed.out.error === "unavailable" &&
        !fake.chunks.length,
      JSON.stringify([fake.out, changed.out]),
    );

    // 5. Funções novas existem na ponte.
    const fns = await page.evaluate(() => [
      typeof window.wincare.createRestorePoint,
      typeof window.wincare.restartAsAdmin,
    ]);
    check(
      "createRestorePoint e restartAsAdmin na ponte",
      fns.every((f) => f === "function"),
    );
  } finally {
    await browser.close().catch(() => {});
    killAll();
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} ok`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error(e);
  killAll();
  process.exit(1);
});
