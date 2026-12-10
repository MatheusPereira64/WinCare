/**
 * Teste da etapa 12 no app Tauri (detalhes): exportar tabela, salvar texto,
 * atalhos, tempo de inicialização, Bluetooth, temperatura da placa de vídeo,
 * zoom e atalhos de teclado, limpar histórico local e o mini painel da bandeja.
 *
 * Compara com arquivos de referência gerados pelo exportador do WinCare em
 * Electron (fixtures/export-table.*, no fuso de Brasília) e com o PowerShell. Arquivos e atalhos vão para pastas temporárias próprias
 * (WINCARE_TEST_SAVE_DIR, WINCARE_TEST_SHORTCUT_DIR), apagadas no fim; o
 * painel abre sozinho (WINCARE_TEST_OPEN_PANEL), sem clicar na bandeja.
 *
 *   node tests/tauri/test-etapa12.cjs --exe <wincare.exe>
 */
const { chromium } = require("@playwright/test");
const { execFileSync, spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { killExe } = require("./kill-exe.cjs");
const zlib = require("zlib");

const FIXTURES = path.join(__dirname, "fixtures");

/**
 * Pareia boots, logins e "programas prontos" como o WinCare em Electron fazia
 * (boot-times.cjs): login até 10 min depois do boot, programas até 15 min
 * depois do login, os 20 boots mais novos primeiro.
 */
function pairBoots(raw) {
  const MINUTE = 60_000;
  const nums = (list) =>
    (Array.isArray(list) ? list : [])
      .map(Number)
      .filter((n) => Number.isFinite(n) && n > 0)
      .sort((a, b) => a - b);
  const boots = nums(raw?.boots);
  const logons = nums(raw?.logons);
  const ready = nums(raw?.ready);
  const out = [];
  boots.forEach((ts, i) => {
    const next = boots[i + 1] ?? Infinity;
    const logon = logons.find((t) => t > ts && t < next && t - ts <= 10 * MINUTE);
    if (logon === undefined) return;
    const done = ready.filter((t) => t > logon && t < next && t - logon <= 15 * MINUTE);
    out.push({
      ts,
      logonMs: logon - ts,
      readyMs: done.length ? done[done.length - 1] - logon : null,
    });
  });
  return out.reverse().slice(0, 20);
}

const PORT = 9223;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const exeArg = process.argv.indexOf("--exe");
if (exeArg < 0) throw new Error("Use --exe <wincare.exe>");
const EXE = path.resolve(process.argv[exeArg + 1]);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "wincare-etapa12-"));
const SAVE = fs.mkdtempSync(path.join(os.tmpdir(), "wincare-save-"));
const LINKS = fs.mkdtempSync(path.join(os.tmpdir(), "wincare-links-"));

const ps = (script) =>
  execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).trim();

function killAll() {
  try {
    killExe(EXE);
  } catch {
    /* nada rodando */
  }
}

async function openApp() {
  killAll();
  await sleep(2000);
  spawn(EXE, [], {
    env: {
      ...process.env,
      WINCARE_DATA_DIR: DATA,
      WINCARE_TEST_SAVE_DIR: SAVE,
      WINCARE_TEST_SHORTCUT_DIR: LINKS,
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
      /* ainda abrindo */
    }
    await sleep(500);
  }
  throw new Error("A janela do WinCare não abriu");
}

/** Arquivos de um ZIP (guardado ou comprimido), para comparar planilhas. */
function unzip(buffer) {
  const files = {};
  let at = 0;
  while (buffer.readUInt32LE(at) === 0x04034b50) {
    const method = buffer.readUInt16LE(at + 8);
    const size = buffer.readUInt32LE(at + 18);
    const nameLen = buffer.readUInt16LE(at + 26);
    const extra = buffer.readUInt16LE(at + 28);
    const name = buffer.toString("utf8", at + 30, at + 30 + nameLen);
    const start = at + 30 + nameLen + extra;
    const data = buffer.subarray(start, start + size);
    files[name] = (method === 8 ? zlib.inflateRawSync(data) : data).toString("utf8");
    at = start + size;
  }
  return files;
}

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "ok  " : "FALHOU"} ${name}${detail ? ` — ${detail}` : ""}`);
};

const TABLE = {
  title: "Arquivos grandes",
  fileName: "arquivos: grandes",
  columns: [
    { key: "name", label: "Nome" },
    { key: "size", label: "Tamanho", type: "bytes" },
    { key: "count", label: "Quantidade", type: "number" },
    { key: "when", label: "Modificado", type: "date" },
  ],
  rows: [
    { name: 'vídeo; "final".mp4', size: 1610612736, count: 1234.5, when: 1796774400000 },
    { name: "a<b>&c", size: 512, count: "x", when: 0 },
    { name: "relatório\nlinha 2", size: 3 * 1024 * 1024, count: 7 },
    { name: "C:\\Usuários\\fotos", size: 2048, count: 0, when: 1700000000000 },
    { name: "último", size: 0, count: 1e6 },
  ],
};

(async () => {
  let browser;
  try {
    const opened = await openApp();
    browser = opened.browser;
    const page = opened.page;
    const call = (name, ...args) =>
      page.evaluate(([n, a]) => window.wincare[n](...a), [name, args]);

    // Mini painel da bandeja (aberto pelo WINCARE_TEST_OPEN_PANEL), primeiro: ele
    // some ao perder o foco, e o resto do teste usa a janela principal.
    const context = browser.contexts()[0];
    let panel = context.pages().find((p) => p.url().includes("#/painel"));
    for (let i = 0; i < 20 && !panel; i++) {
      await sleep(500);
      panel = context.pages().find((p) => p.url().includes("#/painel"));
    }
    if (panel) {
      await panel.waitForFunction(() => document.body.innerText.length > 50, null, {
        timeout: 20_000,
      });
      await sleep(3000);
      const text = await panel.evaluate(() => document.body.innerText);
      const width = await panel.evaluate(() => window.outerWidth);
      await panel.evaluate(() => window.wincare.panelExpand(true));
      await sleep(600);
      const wide = await panel.evaluate(() => window.outerWidth);
      await panel.evaluate(() => window.wincare.panelExpand(false));
      check(
        "Mini painel abre",
        width === 392 && wide === 392 * 2 + 14 && !/Ainda não disponível/.test(text),
        `${width}px; aberto o detalhe, ${wide}px`,
      );
      const visible = await panel.evaluate(() => {
        window.__seen = [];
        window.wincare.onPanelVisibility((v) => window.__seen.push(v));
        return document.visibilityState;
      });
      await panel.evaluate(() =>
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
      );
      await sleep(800);
      const seen = await panel.evaluate(() => window.__seen);
      check("Esc esconde o painel", visible === "visible" && seen.join() === "false", seen.join());
      await page.goto(page.url().replace(/#.*$/, "#/"));
      await sleep(1500);
      await panel.evaluate(() => window.wincare.panelOpenApp("/disco"));
      await sleep(2000);
      check("Abrir o app numa tela pelo painel", page.url().endsWith("#/disco"), page.url());
    } else {
      check("Mini painel abre", false, "a janela do painel não apareceu");
    }

    // Exportar: CSV e Excel iguais aos do Electron.
    const today = new Date().toISOString().slice(0, 10);
    const outs = {};
    for (const format of ["csv", "xlsx", "txt", "html", "pdf"]) {
      outs[format] = await call("exportTable", { ...TABLE, format });
    }
    const csvPath = path.join(SAVE, `arquivos- grandes-${today}.csv`);
    check(
      "Exportar CSV",
      outs.csv.ok &&
        outs.csv.path === csvPath &&
        outs.csv.rows === 5 &&
        fs.readFileSync(csvPath, "utf8") ===
          fs.readFileSync(path.join(FIXTURES, "export-table.csv"), "utf8"),
      "igual ao do Electron, byte a byte",
    );
    const mine = unzip(fs.readFileSync(outs.xlsx.path));
    const theirs = unzip(fs.readFileSync(path.join(FIXTURES, "export-table.xlsx")));
    check(
      "Exportar Excel",
      outs.xlsx.ok &&
        Object.keys(mine).length === 6 &&
        Object.keys(theirs).every((k) => mine[k] === theirs[k]),
      "6 partes, o mesmo XML do Electron",
    );
    const txt = fs.readFileSync(outs.txt.path, "utf8");
    const html = fs.readFileSync(outs.html.path, "utf8");
    check(
      "Exportar texto e HTML",
      txt.startsWith("Arquivos grandes\r\nGerado em ") &&
        html.includes("<td>a&lt;b&gt;&amp;c</td>") &&
        html.includes("5 linhas"),
    );
    const pdf = outs.pdf.ok ? fs.readFileSync(outs.pdf.path) : Buffer.alloc(0);
    check(
      "Exportar PDF",
      outs.pdf.ok && pdf.subarray(0, 5).toString() === "%PDF-" && pdf.length > 5000,
      `${Math.round(pdf.length / 1024)} KB`,
    );
    const empty = await call("exportTable", { title: "x", columns: [], rows: [], format: "csv" });
    check("Nada para exportar", !empty.ok, empty.reason);

    // Salvar texto (relatório, histórico em JSON).
    const savedText = await call("saveTextFile", '{"a":1}', "historico.json", "Salvar histórico");
    check(
      "Salvar texto",
      savedText.ok && fs.readFileSync(path.join(SAVE, "historico.json"), "utf8") === '{"a":1}',
    );

    // Atalhos (pasta temporária no lugar do Menu Iniciar e da Área de Trabalho).
    const before = await call("shortcuts");
    const on = await call("setShortcuts", { startMenu: true, desktop: true, extra: "x" });
    const lnk = path.join(LINKS, "Start Menu", "WinCare (Dev).lnk");
    const target = fs.existsSync(lnk)
      ? ps(`(New-Object -ComObject WScript.Shell).CreateShortcut('${lnk}').TargetPath`)
      : "";
    check(
      "Criar atalhos",
      !before.startMenu &&
        on.ok &&
        on.startMenu &&
        on.desktop &&
        target.toLowerCase() === EXE.toLowerCase(),
      "Menu Iniciar e Área de Trabalho apontam para o exe",
    );
    const off = await call("setShortcuts", { startMenu: false, desktop: false });
    check("Remover atalhos", off.ok && !off.startMenu && !off.desktop && !fs.existsSync(lnk));
    // Atalho de mesmo nome de outro programa: não apaga.
    fs.mkdirSync(path.join(LINKS, "Desktop"), { recursive: true });
    const foreign = path.join(LINKS, "Desktop", "WinCare (Dev).lnk");
    ps(
      `$s=(New-Object -ComObject WScript.Shell).CreateShortcut('${foreign}'); $s.TargetPath='C:\\Windows\\notepad.exe'; $s.Save()`,
    );
    const keep = await call("setShortcuts", { desktop: false });
    check("Atalho de outro programa fica", !keep.ok && fs.existsSync(foreign), keep.reason);

    // Tempo de inicialização: mesmos eventos do Get-WinEvent, pareados pelo Electron.
    const boot = await call("bootTimes");
    const raw = JSON.parse(
      ps(`$since = (Get-Date).AddDays(-60)
function T($f) { try { @(Get-WinEvent -FilterHashtable $f -ErrorAction Stop | % { [int64](([DateTimeOffset]$_.TimeCreated).ToUnixTimeMilliseconds()) }) } catch { @() } }
@{ boots = T @{ LogName='System'; ProviderName='Microsoft-Windows-Kernel-General'; Id=12; StartTime=$since }
   logons = T @{ LogName='System'; ProviderName='Microsoft-Windows-Winlogon'; Id=7001; StartTime=$since }
   ready = T @{ LogName='Microsoft-Windows-Shell-Core/Operational'; Id=9706; StartTime=$since } } | ConvertTo-Json -Compress`),
    );
    const expected = pairBoots(raw);
    check(
      "Tempo de inicialização",
      boot.supported &&
        boot.boots.length === expected.length &&
        expected.every(
          (b, i) =>
            b.ts === boot.boots[i].ts &&
            b.logonMs === boot.boots[i].logonMs &&
            b.readyMs === boot.boots[i].readyMs,
        ),
      `${boot.boots.length} boots iguais ao Electron; último: login em ${(boot.boots[0]?.logonMs / 1000).toFixed(0)} s, programas em ${boot.boots[0]?.readyMs == null ? "—" : `${(boot.boots[0].readyMs / 1000).toFixed(0)} s`}`,
    );

    // Bluetooth: igual ao Get-PnpDevice.
    const bt = await call("bluetooth");
    const pnp = Number(
      ps(
        "@(Get-PnpDevice -Class Bluetooth -ErrorAction SilentlyContinue | ? { $_.InstanceId -match '^BTH(ENUM|LE)\\\\DEV_' }).Count",
      ),
    );
    check(
      "Bluetooth",
      bt.ok && (pnp === 0 ? bt.devices.length === 0 : bt.devices.length > 0),
      bt.available ? `${bt.devices.length} aparelhos` : "PC sem Bluetooth, como o Get-PnpDevice",
    );

    // Placa de vídeo: temperatura pelo driver (sem leitura, fica vazia).
    await call("systemInfo");
    await sleep(4000);
    const info = await call("systemInfo");
    const total = Number(
      ps(
        "(Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' -ErrorAction SilentlyContinue | % { $_.'HardwareInformation.qwMemorySize' } | Measure-Object -Maximum).Maximum",
      ),
    );
    check(
      "Temperatura da placa de vídeo",
      info.gpuTemperature == null ||
        (typeof info.gpuTemperature === "number" &&
          info.gpuTemperature > 5 &&
          info.gpuTemperature < 120),
      `${info.gpuTemperature} °C`,
    );
    check(
      "Memória da placa de vídeo",
      info.gpuMemoryTotalMb === Math.floor(total / 1024 / 1024) &&
        typeof info.gpuMemoryUsage === "number",
      `${info.gpuMemoryUsedMb} de ${info.gpuMemoryTotalMb} MB (${info.gpuMemoryUsage}%)`,
    );

    // Zoom e atalhos de teclado.
    const keys = await page.evaluate(async () => {
      const got = [];
      const off = window.wincare.onZoomCommand((c) => got.push(c));
      const key = (init) =>
        window.dispatchEvent(
          new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
        );
      key({ key: "+", code: "Equal", ctrlKey: true });
      key({ key: "-", code: "Minus", ctrlKey: true });
      key({ key: "0", code: "Digit0", ctrlKey: true });
      key({ key: "+", code: "Equal", ctrlKey: true, altKey: true }); // AltGr: nada
      window.dispatchEvent(
        new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, cancelable: true }),
      );
      key({ key: "0", code: "Digit0", ctrlKey: true }); // volta para 100%
      off();
      return got;
    });
    check(
      "Ctrl +, −, 0 e roda do mouse",
      keys.join(",") === "in,out,reset,in,reset",
      keys.join(", "),
    );
    await page.evaluate(() => window.wincare.setZoomFactor(1.25));
    await sleep(800);
    const ratio = await page.evaluate(() => window.devicePixelRatio);
    await page.evaluate(() => window.wincare.setZoomFactor(1));
    await sleep(800);
    const back = await page.evaluate(() => window.devicePixelRatio);
    check("Zoom da janela", Math.abs(ratio / back - 1.25) < 0.02, `${back} → ${ratio}`);
    // Boas-vindas da primeira abertura: com um diálogo aberto o atalho não troca de tela.
    for (let i = 0; i < 5; i++) {
      const open = await page.evaluate(
        () => !!document.querySelector("[role=dialog][aria-modal=true]"),
      );
      if (!open) break;
      await page.keyboard.press("Escape");
      await sleep(600);
    }
    await page.evaluate(() =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", { code: "Digit2", key: "2", altKey: true, bubbles: true }),
      ),
    );
    await sleep(1500);
    check("Alt+2 abre o Monitoramento", page.url().endsWith("#/monitoramento"), page.url());

    // Limpar histórico local.
    // O armazenamento da página fica no perfil do WebView2 do app (o mesmo fora
    // do teste): guarda tudo antes e devolve depois.
    const saved = await page.evaluate(() => JSON.stringify({ ...window.localStorage }));
    await page.evaluate(() => window.localStorage.setItem("wincare-teste", "1"));
    const cleared = await call("clearStorage");
    const left = await page.evaluate(() => window.localStorage.getItem("wincare-teste"));
    await page.evaluate((text) => {
      for (const [k, v] of Object.entries(JSON.parse(text))) window.localStorage.setItem(k, v);
    }, saved);
    check("Limpar histórico local", cleared.ok && left === null);
  } finally {
    if (browser) await browser.close().catch(() => {});
    killAll();
    await sleep(2000);
    for (const dir of [DATA, SAVE, LINKS]) {
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
      } catch (e) {
        console.log(`Não consegui apagar ${dir}: ${e.code}`);
      }
    }
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} ok`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error(e);
  killAll();
  process.exit(1);
});
