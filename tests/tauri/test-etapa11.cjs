/**
 * Teste da etapa 11 no app Tauri ("PC lento", encerrar processos e perfis de
 * energia). Não fecha nenhum programa seu: para "Encerrar" ele abre cópias do
 * Node com nome próprio (wincare-cpu-test.exe, wincare-end-test.exe) que só
 * ocupam o processador, e apaga as cópias no fim. O perfil de energia só é
 * "trocado" para o que já está ativo. Usa uma pasta de dados própria
 * (WINCARE_DATA_DIR):
 *
 *   node tests/tauri/test-etapa11.cjs --exe <wincare.exe>
 */
const { chromium } = require("@playwright/test");
const { execFileSync, spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { killExe } = require("./kill-exe.cjs");

const PORT = 9223;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const exeArg = process.argv.indexOf("--exe");
if (exeArg < 0) throw new Error("Use --exe <wincare.exe>");
const EXE = path.resolve(process.argv[exeArg + 1]);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "wincare-etapa11-"));
const BUSY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "wincare-busy-"));

/** Ocupa `threads` linhas do processador até ser encerrado. */
const BUSY_SCRIPT = (threads) =>
  `const { Worker } = require("worker_threads");` +
  `for (let i = 1; i < ${threads}; i++) new Worker("for(;;){}", { eval: true });` +
  `for (;;) {}`;

const children = [];
function startBusy(name, threads) {
  const exe = path.join(BUSY_DIR, `${name}.exe`);
  if (!fs.existsSync(exe)) fs.copyFileSync(process.execPath, exe);
  const child = spawn(exe, ["-e", BUSY_SCRIPT(threads)], { stdio: "ignore", windowsHide: true });
  children.push(child);
  return child;
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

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

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "ok  " : "FALHOU"} ${name}${detail ? ` — ${detail}` : ""}`);
};

(async () => {
  let browser;
  try {
    const opened = await openApp();
    browser = opened.browser;
    const page = opened.page;
    const call = (name, ...args) =>
      page.evaluate(([n, a]) => window.wincare[n](...a), [name, args]);

    // Perfis de energia.
    const listed = await call("powerPlan", {});
    const text = execFileSync("powercfg", ["/list"], { encoding: "latin1" });
    const guids = [...text.matchAll(/([0-9a-f]{8}-[0-9a-f-]{27})\s+\((.+?)\)(\s*\*)?/gi)];
    const activeGuid = guids.find((g) => g[3])?.[1].toLowerCase();
    check(
      "Planos de energia",
      listed.ok && listed.plans.length === guids.length && listed.active?.guid === activeGuid,
      `${listed.plans.length} planos, ativo: ${listed.active?.name}`,
    );
    const profile = {
      "381b4222-f694-41f0-9685-ff5bb260df2e": "balanced",
      "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c": "gaming",
      "a1841308-3541-4fab-bc81-f71556f20b4a": "battery",
    }[activeGuid];
    if (profile) {
      const set = await call("powerPlan", { action: "set", profile });
      check(
        "Ativar o perfil que já está ativo",
        set.ok && set.active.guid === activeGuid,
        `${profile} → ${set.active?.name}`,
      );
    }
    const bad = await call("powerPlan", { action: "set", profile: "turbo" });
    const after = execFileSync("powercfg", ["/getactivescheme"], { encoding: "latin1" });
    check(
      "Perfil desconhecido recusado",
      !bad.ok && after.toLowerCase().includes(activeGuid),
      bad.reason,
    );

    // Encerrar processo da lista.
    const target = startBusy("wincare-end-test", 2);
    let list = [];
    let item;
    for (let i = 0; i < 6 && !item; i++) {
      await sleep(2000);
      list = (await call("processes")).items;
      item = list.find((p) => p.pid === target.pid);
    }
    if (!item) {
      console.log("pid", target.pid, "vivo:", alive(target.pid));
      console.log(
        list
          .slice(0, 6)
          .map((p) => `${p.name}(${p.pid}) ${p.cpuPct}%`)
          .join(", "),
      );
    }
    check(
      "Processo na lista, pode encerrar",
      item && item.name === "wincare-end-test" && item.canEnd && !item.hasWindow,
      item ? `${item.cpuPct}% do processador` : "não apareceu",
    );
    check(
      "Protegidos e o próprio WinCare não podem",
      list
        .filter((p) => /^(svchost|explorer|dwm|csrss|system)$/i.test(p.name))
        .every((p) => !p.canEnd) && list.some((p) => p.hasWindow),
      `${list.filter((p) => p.hasWindow).length} com janela`,
    );
    const svchost = list.find((p) => /^svchost$/i.test(p.name));
    if (svchost) {
      const denied = await call("endProcess", svchost.pid);
      check("svchost recusado", !denied.ok, denied.reason);
    }
    const notListed = await call("endProcess", 999_999);
    check("PID fora da lista recusado", !notListed.ok, notListed.reason);
    const ended = await call("endProcess", target.pid);
    await sleep(1000);
    check("Encerrar processo", ended.ok && !alive(target.pid), ended.name);

    // PC lento: com um programa ocupando 3 linhas do processador.
    const hog = startBusy("wincare-cpu-test", 3);
    await sleep(1500);
    const t0 = Date.now();
    const slow = await call("slowCheck");
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    const cause = slow.causes?.find((c) => c.id === "cpu:wincare-cpu-test");
    check(
      "Medição do PC lento",
      slow.ok && slow.summary.durationSec >= 12 && typeof slow.summary.memPct === "number",
      `${secs} s; CPU ${slow.summary?.cpuPct}%, memória ${slow.summary?.memPct}%, disco ${slow.summary?.diskBusyPct}% (${slow.summary?.diskLabel})`,
    );
    check(
      "Acha o programa pesado",
      cause && cause.action?.type === "end-app" && cause.action.key === "wincare-cpu-test",
      cause?.title,
    );
    check(
      "O próprio WinCare não vira causa",
      !slow.causes.some((c) => /(:|-)wincare$|msedgewebview2|wmiprvse/.test(c.id)),
      slow.causes.map((c) => c.id).join(", "),
    );
    const svc = await call("slowCheckEndApp", "svchost");
    const unknown = await call("slowCheckEndApp", "nao-medido");
    check("Encerrar só o que foi medido", !svc.ok && !unknown.ok, unknown.reason);
    const endApp = await call("slowCheckEndApp", "wincare-cpu-test");
    await sleep(1000);
    check(
      "Encerrar tarefa da causa",
      endApp.ok && endApp.ended >= 1 && !alive(hog.pid),
      `${endApp.name}: ${endApp.ended} processo(s)`,
    );
    const again = await call("slowCheckEndApp", "wincare-cpu-test");
    check("Segunda vez: pede para medir de novo", !again.ok);

    // Telas.
    await page.click('a[href$="/ferramentas"]');
    await page.click('main a[href$="/sistema"]');
    await page.waitForFunction(() => document.body.innerText.includes("Perfil de energia"), null, {
      timeout: 30_000,
    });
    await sleep(2000);
    const system = await page.evaluate(() => document.body.innerText);
    check("Tela Sistema com os perfis de energia", !/Ainda não disponível/.test(system));
    await page.click('a[href$="/ferramentas"]');
    await page.click('main a[href$="/monitoramento"]');
    await sleep(4000);
    const monitor = await page.evaluate(() => document.body.innerText);
    check("Tela Monitoramento (lista de processos)", !/Ainda não disponível/.test(monitor));
  } finally {
    for (const c of children) {
      try {
        c.kill();
      } catch {
        /* já fechou */
      }
    }
    if (browser) await browser.close().catch(() => {});
    killAll();
    await sleep(2000);
    for (const dir of [DATA, BUSY_DIR]) {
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
  for (const c of children) c.kill();
  killAll();
  process.exit(1);
});
