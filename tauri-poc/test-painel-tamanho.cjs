/**
 * Teste do tamanho do mini painel no app Tauri: botão compacto, arrastar a
 * borda de cima e a da esquerda, setas do teclado, limites, conteúdo enxuto
 * quando baixo e o tamanho guardado depois de reabrir o app.
 *
 * O painel abre sozinho (WINCARE_TEST_OPEN_PANEL); a pasta de dados é
 * temporária e apagada no fim.
 *
 *   node tauri-poc/test-painel-tamanho.cjs --exe <wincare-tauri-poc.exe>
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
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "wincare-painel-"));
const SHOT = process.argv.includes("--shot")
  ? path.resolve(process.argv[process.argv.indexOf("--shot") + 1])
  : null;

function killAll() {
  try {
    execFileSync("taskkill", ["/IM", path.basename(EXE), "/T", "/F"], { stdio: "ignore" });
  } catch {
    /* nada rodando */
  }
}

async function openPanel() {
  killAll();
  await sleep(2000);
  spawn(EXE, [], {
    env: {
      ...process.env,
      WINCARE_DATA_DIR: DATA,
      WINCARE_TEST_OPEN_PANEL: "1",
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`,
    },
    detached: true,
    stdio: "ignore",
  }).unref();
  const started = Date.now();
  while (Date.now() - started < 40_000) {
    try {
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
      const panel = browser
        .contexts()[0]
        ?.pages()
        .find((p) => p.url().includes("#/painel"));
      if (panel) {
        await panel.waitForFunction(() => document.body.innerText.length > 50, null, {
          timeout: 20_000,
        });
        await sleep(1500);
        return { browser, panel };
      }
      await browser.close();
    } catch {
      /* ainda abrindo */
    }
    await sleep(500);
  }
  throw new Error("O painel não abriu");
}

const results = [];
const check = (name, ok, detail) => {
  results.push({ ok: !!ok });
  console.log(`${ok ? "ok  " : "FALHOU"} ${name}${detail ? ` — ${detail}` : ""}`);
};
const near = (a, b, tolerance = 6) => Math.abs(a - b) <= tolerance;

(async () => {
  let opened;
  try {
    opened = await openPanel();
    let { panel } = opened;
    const size = () =>
      panel.evaluate(() => ({
        w: window.outerWidth,
        h: window.outerHeight,
        short: document.querySelector("[data-short]") !== null,
        narrow: document.querySelector("[data-narrow]") !== null,
        charts: [...document.querySelectorAll("section svg")].filter(
          (s) => s.getBoundingClientRect().height > 20 && s.closest(".h-9, .h-8"),
        ).length,
        button: document.querySelector('footer button[aria-label="Painel compacto"]')
          ? "compacto"
          : document.querySelector('footer button[aria-label="Tamanho padrão"]')
            ? "padrão"
            : "nenhum",
      }));
    const settle = () => sleep(700);

    const start = await size();
    const full = Math.min(720, await panel.evaluate(() => window.screen.availHeight - 24));
    check(
      "Tamanho padrão",
      start.w === 392 && near(start.h, full, 2) && !start.short && start.button === "compacto",
      `${start.w}×${start.h}, gráficos: ${start.charts}`,
    );

    // Botão compacto.
    await panel.click('footer button[aria-label="Painel compacto"]');
    await settle();
    const compact = await size();
    check(
      "Botão compacto",
      compact.w === 320 &&
        compact.h === 460 &&
        compact.short &&
        compact.narrow &&
        compact.charts === 0 &&
        compact.button === "padrão",
      `${compact.w}×${compact.h}, gráficos escondidos, botão vira "Tamanho padrão"`,
    );
    if (SHOT) await panel.screenshot({ path: SHOT });
    await panel.click('footer button[aria-label="Tamanho padrão"]');
    await settle();
    const back = await size();
    check("Volta ao padrão", back.w === 392 && near(back.h, full, 2) && !back.short);

    // Arrastar a borda de cima para baixo: diminui a altura.
    await panel.mouse.move(back.w / 2, 4);
    await panel.mouse.down();
    await panel.mouse.move(back.w / 2, 4 + 150);
    await panel.mouse.up();
    await settle();
    const dragY = await size();
    check(
      "Arrastar a borda de cima",
      near(dragY.h, back.h - 150) && dragY.w === back.w,
      `${back.h} → ${dragY.h} px`,
    );

    // Arrastar a borda da esquerda para a direita: diminui a largura.
    await panel.mouse.move(1, dragY.h / 2);
    await panel.mouse.down();
    await panel.mouse.move(1 + 50, dragY.h / 2);
    await panel.mouse.up();
    await settle();
    const dragX = await size();
    check(
      "Arrastar a borda da esquerda",
      near(dragX.w, dragY.w - 50) && near(dragX.h, dragY.h),
      `${dragY.w} → ${dragX.w} px`,
    );

    // Setas do teclado no canto.
    const corner = 'button[aria-label="Mudar o tamanho do painel"]';
    await panel.focus(corner);
    await panel.keyboard.press("ArrowUp");
    await settle();
    const keyUp = await size();
    await panel.keyboard.press("ArrowRight");
    await settle();
    const keyRight = await size();
    check(
      "Setas do teclado",
      near(keyUp.h, dragX.h + 24, 2) && near(keyRight.w, dragX.w - 24, 2),
      `↑ ${dragX.h} → ${keyUp.h}; → ${dragX.w} → ${keyRight.w}`,
    );

    // Limites: não passa do mínimo nem do padrão.
    await panel.focus(corner);
    for (let i = 0; i < 20; i++) await panel.keyboard.press("Shift+ArrowDown");
    for (let i = 0; i < 20; i++) await panel.keyboard.press("Shift+ArrowRight");
    await settle();
    const min = await size();
    await panel.keyboard.press("Home");
    await settle();
    for (let i = 0; i < 20; i++) await panel.keyboard.press("Shift+ArrowUp");
    await settle();
    const max = await size();
    check(
      "Limites",
      min.w === 300 && min.h === 320 && max.w === 392 && near(max.h, full, 2),
      `mínimo ${min.w}×${min.h}; máximo ${max.w}×${max.h}`,
    );

    // Detalhe aberto: os dois cartões com a largura escolhida.
    await panel.evaluate(() => window.wincare.panelResize({ width: 340, height: 500 }));
    await settle();
    await panel.evaluate(() => window.wincare.panelExpand(true));
    await settle();
    const wide = await size();
    await panel.evaluate(() => window.wincare.panelExpand(false));
    await settle();
    check("Com o detalhe aberto", wide.w === 340 * 2 + 14 && wide.h === 500, `${wide.w}×${wide.h}`);

    // Pedido inválido da tela: volta ao padrão.
    await panel.evaluate(() => window.wincare.panelResize({ width: "x", height: 1 }));
    await settle();
    const invalid = await size();
    await panel.evaluate(() => window.wincare.panelResize({ width: 340, height: 500 }));
    await settle();
    check("Pedido inválido volta ao padrão", invalid.w === 392, `${invalid.w}×${invalid.h}`);

    // Guardado: reabrir o app abre o painel no mesmo tamanho.
    const saved = JSON.parse(fs.readFileSync(path.join(DATA, "panel.json"), "utf8"));
    await opened.browser.close();
    opened = await openPanel();
    panel = opened.panel;
    const reopened = await size();
    check(
      "Tamanho guardado ao reabrir",
      saved.width === 340 && saved.height === 500 && reopened.w === 340 && reopened.h === 500,
      `panel.json ${saved.width}×${saved.height}; reaberto ${reopened.w}×${reopened.h}`,
    );
  } finally {
    if (opened) await opened.browser.close().catch(() => {});
    killAll();
    await sleep(2000);
    fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} ok`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  killAll();
  process.exit(1);
});
