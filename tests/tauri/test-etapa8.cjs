/**
 * Teste da etapa 8 no app Tauri (Histórico e Agendamento). Usa uma pasta de
 * dados própria (WINCARE_DATA_DIR) e apaga só o que ele mesmo cria:
 *
 *   node tests/tauri/test-etapa8.cjs --exe <wincare.exe>
 *
 * 1. Histórico: rotinas antigas (schedule-history.json) entram na primeira
 *    leitura; a tela mostra os eventos; a saúde do dia é gravada.
 * 2. Uma ação registra o resultado real (CHKDSK sem administrador: falha) e a
 *    tela recebe o aviso "historyChanged". Apagar o histórico.
 * 3. Agendamento: agenda a limpeza ("WinCare-Dev-Limpeza", sem
 *    administrador), confere dia e hora no Agendador e remove. A verificação
 *    completa não é agendada (pede administrador).
 * 4. Rotina sem janela em modo de teste (WINCARE_JOB_DRY_RUN=1: não apaga nem
 *    repara): as duas rotinas gravam a execução e não entram no histórico.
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
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "wincare-etapa8-"));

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

const TOOLS_TS = fs.readFileSync(
  path.join(__dirname, "..", "..", "src", "lib", "wincare", "tools.ts"),
  "utf8",
);
function catalogCommand(id) {
  const rest = TOOLS_TS.slice(TOOLS_TS.indexOf(`id: "${id}",`));
  const m = rest.match(/command:\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/);
  return eval(m[1]);
}

/** Rotina como o Agendador abriria, em modo de teste. */
function runJob(job) {
  const out = spawnSync(EXE, [`--wincare-job=${job}`], {
    env: { ...process.env, WINCARE_DATA_DIR: DATA, WINCARE_JOB_DRY_RUN: "1" },
    // A limpeza conta todos os temporários e caches: pode passar de 1 min.
    timeout: 600_000,
    windowsHide: true,
  });
  return out.status;
}

const readJson = (name) => JSON.parse(fs.readFileSync(path.join(DATA, name), "utf8"));

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "ok  " : "FALHOU"} ${name}${detail ? ` — ${detail}` : ""}`);
};

(async () => {
  // Rotina que "já rodou" antes do histórico existir.
  fs.writeFileSync(
    path.join(DATA, "schedule-history.json"),
    JSON.stringify([
      {
        id: "cleanup-1",
        job: "cleanup",
        startedAt: "2026-12-01T10:00:00.000Z",
        finishedAt: "2026-12-01T10:00:07.000Z",
        ok: true,
        summary: "12 arquivos removidos, 3 mantidos (recentes ou em uso).",
        freedBytes: 52428800,
      },
    ]),
  );

  let browser;
  let scheduled = false;
  try {
    const opened = await openApp();
    browser = opened.browser;
    const page = opened.page;

    // 1. Histórico.
    // A nota só é gravada quando todas as leituras do Dashboard terminam.
    let first;
    for (let i = 0; i < 30; i += 1) {
      await sleep(1000);
      first = await page.evaluate(() => window.wincare.maintenanceHistory());
      if (first.health.length > 0) break;
    }
    const legacy = first.events.find((e) => e.id === "sched-cleanup-1");
    check(
      "Rotina antiga entra no histórico",
      legacy && legacy.source === "scheduled" && legacy.durationMs === 7000,
      legacy?.title,
    );
    const today = new Date();
    const day = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    const health = first.health.find((h) => h.day === day);
    check("Saúde de hoje gravada", health && health.n >= 1, health && `média ${health.avg}`);
    check(
      "Limites informados",
      first.limits?.maxEvents === 1500 && first.limits?.maxHealthDays === 400,
    );

    await page.click('a[href$="/historico"]');
    await page.waitForFunction(() => document.body.innerText.includes("Limpeza agendada"), null, {
      timeout: 20_000,
    });
    const text = await page.evaluate(() => document.body.innerText);
    check("Tela Histórico mostra os eventos", text.includes("Limpeza agendada"));
    check("Sem aviso de função indisponível", !/Ainda não disponível/.test(text));

    // 2. Ação registrada + aviso para a tela.
    const recorded = await page.evaluate(async (cmd) => {
      let changed = 0;
      const stop = window.wincare.onHistoryChanged(() => changed++);
      const out = await window.wincare.run(cmd, () => {});
      await new Promise((r) => setTimeout(r, 300));
      stop();
      const h = await window.wincare.maintenanceHistory();
      return { out, changed, event: h.events[0] };
    }, catalogCommand("chkdsk"));
    check(
      "CHKDSK entra no histórico com o resultado real",
      recorded.event.action === "chkdsk" &&
        recorded.event.ok === (recorded.out.code === 0) &&
        recorded.event.durationMs >= 0,
      `${recorded.event.title} — ${recorded.event.ok ? "ok" : recorded.event.detail}`,
    );
    check("Tela recebe historyChanged", recorded.changed >= 1, `${recorded.changed} aviso(s)`);
    const smart = await page.evaluate(async (cmd) => {
      await window.wincare.run(cmd, () => {});
      return (await window.wincare.maintenanceHistory()).events.length;
    }, catalogCommand("smart"));
    check("Consulta (status SMART) não entra", smart === 2, `${smart} eventos`);

    const cleared = await page.evaluate(async () => {
      const out = await window.wincare.clearMaintenanceHistory();
      const h = await window.wincare.maintenanceHistory();
      return { ok: out.ok, events: h.events.length };
    });
    check("Apagar o histórico", cleared.ok && cleared.events === 0);

    // 3. Agendamento.
    await page.click('a[href$="/ferramentas"]');
    await page.click('main a[href$="/agendamento"]');
    await page.waitForFunction(() => document.body.innerText.includes("Execuções recentes"), null, {
      timeout: 20_000,
    });
    const before = await page.evaluate(() => window.wincare.listSchedules());
    const cleanup0 = before.items.find((i) => i.job === "cleanup");
    check(
      "Rotinas listadas",
      before.items.length === 2 && before.items.find((i) => i.job === "full-check").requiresAdmin,
      before.items.map((i) => `${i.job}: ${i.enabled ? "ativa" : "desativada"}`).join(", "),
    );
    if (cleanup0.enabled) throw new Error("A limpeza do Tauri já estava agendada; teste parado.");

    const set = await page.evaluate(() =>
      window.wincare.setSchedule("cleanup", {
        frequency: "weekly",
        weekDay: 3,
        time: "03:15",
        includeInstallers: true,
      }),
    );
    scheduled = set.ok;
    const after = await page.evaluate(() => window.wincare.listSchedules());
    const cleanup = after.items.find((i) => i.job === "cleanup");
    const next = cleanup.nextRun ? new Date(cleanup.nextRun) : null;
    check(
      "Limpeza agendada no Agendador de Tarefas",
      set.ok &&
        cleanup.enabled &&
        !cleanup.stale &&
        next &&
        next.getDay() === 3 &&
        next.getHours() === 3 &&
        next.getMinutes() === 15,
      `próxima: ${cleanup.nextRun}`,
    );
    check(
      "Configuração guardada",
      cleanup.config.weekDay === 3 && cleanup.config.includeInstallers === true,
    );
    const bad = await page.evaluate(async () => [
      await window.wincare.setSchedule("rm -rf", {}),
      await window.wincare.runScheduleNow("x"),
      await window.wincare.removeSchedule("../x"),
    ]);
    check(
      "Rotina desconhecida recusada",
      bad.every((b) => b.ok === false),
      bad.map((b) => b.reason).join(" / "),
    );
    const removed = await page.evaluate(() => window.wincare.removeSchedule("cleanup"));
    const gone = (await page.evaluate(() => window.wincare.listSchedules())).items.find(
      (i) => i.job === "cleanup",
    );
    scheduled = !(removed.ok && !gone.enabled);
    check("Agendamento removido", !scheduled);

    // 4. Rotinas sem janela (modo de teste).
    await browser.close().catch(() => {});
    browser = null;
    killAll();
    const cleanupCode = runJob("cleanup");
    const checkCode = runJob("full-check");
    const runs = readJson("schedule-history.json");
    const [fullRun, cleanupRun] = runs;
    check(
      "Limpeza (teste) grava a execução",
      cleanupCode === 0 &&
        cleanupRun.job === "cleanup" &&
        cleanupRun.steps.some((s) => s.name === "Instaladores esquecidos"),
      cleanupRun.summary,
    );
    check(
      "Verificação completa (teste) não roda comandos",
      checkCode === 0 && fullRun.job === "full-check" && fullRun.steps.length === 5,
      fullRun.summary,
    );
    const events = readJson("maintenance-history.json").events;
    check("Teste não entra no histórico", events.length === 0);
    check("Rotina desconhecida sai com erro", runJob("x") === 1);
  } finally {
    if (browser) await browser.close().catch(() => {});
    killAll();
    if (scheduled) {
      spawnSync("schtasks", ["/Delete", "/TN", "WinCare-Dev-Limpeza", "/F"], {
        windowsHide: true,
      });
    }
    fs.rmSync(DATA, { recursive: true, force: true });
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} ok`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error(e);
  killAll();
  process.exit(1);
});
