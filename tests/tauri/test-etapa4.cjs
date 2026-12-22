/**
 * Teste da etapa 4 no app Tauri (Inicialização, Programas e limpeza de
 * navegadores/apps) sem mexer em nada do usuário: tudo o que é alterado é
 * criado aqui antes e apagado no fim.
 *
 *   node tests/tauri/test-etapa4.cjs --exe <wincare.exe>
 *
 * 1. Leitura real: lista de inicialização, de programas e varredura da limpeza
 *    (só contagens; nada é apagado).
 * 2. Inicialização: um valor de teste em HKCU\...\Run é desligado e religado
 *    pela tela (vai para HKCU\Software\WinCare\DisabledStartup e volta).
 * 3. Programas: um programa falso em HKCU\...\Uninstall cujo desinstalador
 *    (.cmd) apaga a própria entrada; depois as sobras (pasta em %LOCALAPPDATA%
 *    e chave em HKCU\Software) são achadas e removidas (pasta → Lixeira,
 *    chave → backup .reg antes).
 * 4. Limpeza: com APPDATA/LOCALAPPDATA apontando para uma pasta de teste com
 *    um perfil falso do Chrome: cache, cookies e histórico são apagados e
 *    senhas/favoritos ficam.
 * 5. Modo administrador das sobras (`--elevated-leftovers`), sem UAC: lista
 *    com SHA-256 errado é recusada; com o certo, a pasta some.
 */
const { chromium } = require("@playwright/test");
const { execFileSync, spawn, spawnSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { killExe } = require("./kill-exe.cjs");

const PORT = 9223;
const TEST = "WinCareTauriTeste";
const PROGRAM = "WinCare Teste Sobras";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const exeArg = process.argv.indexOf("--exe");
if (exeArg < 0) throw new Error("Use --exe <wincare.exe>");
const EXE = path.resolve(process.argv[exeArg + 1]);

const reg = (...args) => spawnSync("reg.exe", args, { encoding: "utf8", windowsHide: true });
const regHas = (key, value) => reg("query", key, ...(value ? ["/v", value] : [])).status === 0;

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

const RUN = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const DISABLED = "HKCU\\Software\\WinCare\\DisabledStartup";
const UNINSTALL = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${TEST}`;
const SETTINGS_KEY = `HKCU\\Software\\${PROGRAM}`;

function cleanupUserState(root) {
  reg("delete", RUN, "/v", TEST, "/f");
  reg("delete", DISABLED, "/v", TEST, "/f");
  reg("delete", UNINSTALL, "/f");
  reg("delete", SETTINGS_KEY, "/f");
  fs.rmSync(path.join(process.env.LOCALAPPDATA, PROGRAM), { recursive: true, force: true });
  if (root) fs.rmSync(root, { recursive: true, force: true });
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wincare-etapa4-"));
  const results = {};
  cleanupUserState();
  try {
    /* ---------- 1 a 3: perfil normal ---------- */
    const notepad = path.join(process.env.WINDIR, "notepad.exe");
    reg("add", RUN, "/v", TEST, "/t", "REG_SZ", "/d", `"${notepad}" /x`, "/f");

    const uninstallCmd = path.join(root, "desinstalar.cmd");
    fs.writeFileSync(uninstallCmd, `@echo off\r\nreg delete "${UNINSTALL}" /f >nul\r\n`);
    reg("add", UNINSTALL, "/v", "DisplayName", "/t", "REG_SZ", "/d", PROGRAM, "/f");
    reg("add", UNINSTALL, "/v", "DisplayVersion", "/t", "REG_SZ", "/d", "1.0.0", "/f");
    reg("add", UNINSTALL, "/v", "Publisher", "/t", "REG_SZ", "/d", "WinCare QA", "/f");
    reg("add", UNINSTALL, "/v", "UninstallString", "/t", "REG_SZ", "/d", `"${uninstallCmd}"`, "/f");
    reg("add", UNINSTALL, "/v", "DisplayIcon", "/t", "REG_SZ", "/d", `${notepad},0`, "/f");
    reg("add", SETTINGS_KEY, "/v", "Tema", "/t", "REG_SZ", "/d", "escuro", "/f");
    const leftoverDir = path.join(process.env.LOCALAPPDATA, PROGRAM);
    fs.mkdirSync(path.join(leftoverDir, "logs"), { recursive: true });
    fs.writeFileSync(path.join(leftoverDir, "logs", "app.log"), "x".repeat(4096));

    const dataDir = path.join(root, "dados");
    let { browser, page } = await openApp({ WINCARE_DATA_DIR: dataDir });

    const t0 = Date.now();
    const startup = await page.evaluate(() => window.wincare.listStartup());
    results.startupList = {
      ms: Date.now() - t0,
      items: startup.length,
      withIcon: startup.filter((i) => i.iconDataUrl).length,
      running: startup.filter((i) => i.running).length,
      byLocation: startup.reduce(
        (acc, i) => ({ ...acc, [i.location]: (acc[i.location] || 0) + 1 }),
        {},
      ),
      testItem: startup.find((i) => i.id === `hkcu-run:${TEST}`),
    };
    if (results.startupList.testItem) {
      const { iconDataUrl, ...rest } = results.startupList.testItem;
      results.startupList.testItem = { ...rest, hasIcon: !!iconDataUrl };
    }

    const off = await page.evaluate(
      (id) => window.wincare.setStartupEnabled(id, false),
      `hkcu-run:${TEST}`,
    );
    const afterOff = { inRun: regHas(RUN, TEST), inDisabled: regHas(DISABLED, TEST) };
    const listedOff = (await page.evaluate(() => window.wincare.listStartup())).find(
      (i) => i.id === `hkcu-run:${TEST}`,
    );
    const on = await page.evaluate(
      (id) => window.wincare.setStartupEnabled(id, true),
      `hkcu-run:${TEST}`,
    );
    const afterOn = { inRun: regHas(RUN, TEST), inDisabled: regHas(DISABLED, TEST) };
    const bad = await page.evaluate(() =>
      window.wincare.setStartupEnabled("startup-folder:..\\x.lnk", false),
    );
    const hklm = await page.evaluate(() =>
      window.wincare.setStartupEnabled("hklm-run:Algo", false),
    );
    results.startupToggle = {
      off,
      afterOff,
      listedAsDisabled: listedOff?.enabled === false,
      on,
      afterOn,
      pathRefused: bad.ok === false,
      hklmNeedsAdmin: hklm.ok === false,
    };

    const t1 = Date.now();
    const programs = await page.evaluate(() => window.wincare.listPrograms());
    const fake = programs.items.find((p) => p.name === PROGRAM);
    results.programList = {
      ms: Date.now() - t1,
      items: programs.items.length,
      withIcon: programs.items.filter((p) => p.icon).length,
      withLastUsed: programs.items.filter((p) => p.lastUsedAt).length,
      critical: programs.items.filter((p) => p.critical).length,
      fake: fake && { ...fake, icon: !!fake.icon },
    };
    const early = await page.evaluate((id) => window.wincare.scanLeftovers(id), fake.id);
    const uninstall = await page.evaluate((id) => window.wincare.uninstallProgram(id), fake.id);
    const scan = await page.evaluate((id) => window.wincare.scanLeftovers(id), fake.id);
    const removal = await page.evaluate(
      (ids) => window.wincare.removeLeftovers(ids),
      scan.items.map((i) => i.id),
    );
    const backups = fs.existsSync(path.join(dataDir, "registry-backups"))
      ? fs.readdirSync(path.join(dataDir, "registry-backups"))
      : [];
    results.uninstall = {
      beforeUninstall: early.reason,
      uninstall,
      leftovers: scan.items.map(({ id, ...rest }) => rest),
      removal,
      folderGone: !fs.existsSync(leftoverDir),
      keyGone: !regHas(SETTINGS_KEY),
      regBackups: backups.length,
    };

    const t2 = Date.now();
    const realScan = await page.evaluate(() => window.wincare.cleanerScan());
    results.cleanerRealScan = {
      ms: Date.now() - t2,
      items: realScan.items.length,
      apps: [...new Set(realScan.items.map((i) => i.appName))],
      totalMb: Math.round(realScan.items.reduce((s, i) => s + i.sizeBytes, 0) / 1048576),
    };
    await browser.close().catch(() => {});

    /* ---------- 4: limpeza com um perfil falso do Chrome ---------- */
    const fakeLocal = path.join(root, "Local");
    const fakeRoaming = path.join(root, "Roaming");
    const profile = path.join(fakeLocal, "Google", "Chrome", "User Data", "Default");
    for (const dir of ["Cache\\Cache_Data", "Code Cache\\js", "Network"]) {
      fs.mkdirSync(path.join(profile, dir), { recursive: true });
    }
    fs.writeFileSync(path.join(profile, "Cache", "Cache_Data", "f_000001"), Buffer.alloc(200_000));
    fs.writeFileSync(path.join(profile, "Code Cache", "js", "abc"), Buffer.alloc(50_000));
    fs.writeFileSync(path.join(profile, "Network", "Cookies"), Buffer.alloc(30_000));
    fs.writeFileSync(path.join(profile, "History"), Buffer.alloc(40_000));
    fs.writeFileSync(path.join(profile, "Login Data"), "senhas");
    fs.writeFileSync(path.join(profile, "Bookmarks"), "favoritos");
    fs.mkdirSync(fakeRoaming, { recursive: true });

    ({ browser, page } = await openApp({
      WINCARE_DATA_DIR: dataDir,
      LOCALAPPDATA: fakeLocal,
      APPDATA: fakeRoaming,
    }));
    const fakeScan = await page.evaluate(() => window.wincare.cleanerScan());
    // Os temporários da varredura são os do PC de verdade: nunca entram aqui
    // (test-etapa5 testa esses com TEMP e WINDIR de mentira).
    const fakeItems = fakeScan.items.filter(
      (i) =>
        i.category !== "temp" &&
        i.samples.length > 0 &&
        i.samples.every((s) => s.path.toLowerCase().startsWith(root.toLowerCase())),
    );
    const clean = await page.evaluate(
      (ids) => window.wincare.cleanerClean(ids),
      fakeItems.map((i) => i.id),
    );
    const stale = await page.evaluate(() =>
      window.wincare.cleanerClean(["chrome|..\\..|cache", "x"]),
    );
    await browser.close().catch(() => {});
    results.cleanerFakeProfile = {
      found: fakeItems.map((i) => `${i.appName} ${i.profile} ${i.category} ${i.sizeBytes}`),
      clean,
      unknownIdsIgnored: stale.removed === 0,
      passwordsKept: fs.existsSync(path.join(profile, "Login Data")),
      bookmarksKept: fs.existsSync(path.join(profile, "Bookmarks")),
      cacheEmpty: fs.readdirSync(path.join(profile, "Cache")).length === 0,
      cookiesGone: !fs.existsSync(path.join(profile, "Network", "Cookies")),
      historyGone: !fs.existsSync(path.join(profile, "History")),
    };
    killAll();

    /* ---------- 5: modo administrador das sobras ---------- */
    const victim = path.join(root, "sobra-de-sistema");
    fs.mkdirSync(victim);
    fs.writeFileSync(path.join(victim, "x.dat"), "x");
    const job = path.join(root, "job.json");
    const body = JSON.stringify({ items: [{ kind: "folder", path: victim, backup: "" }] });
    fs.writeFileSync(job, body);
    const run = (sha) =>
      spawnSync(EXE, [`--elevated-leftovers=${job}`, `--job-sha256=${sha}`], { windowsHide: true })
        .status;
    const wrongExit = run("0".repeat(64));
    const keptWithWrongHash = fs.existsSync(victim);
    const rightExit = run(crypto.createHash("sha256").update(body).digest("hex"));
    const out = JSON.parse(fs.readFileSync(path.join(root, "job.out.json"), "utf8"));
    results.elevatedJob = {
      wrongHashExit: wrongExit,
      keptWithWrongHash,
      rightHashExit: rightExit,
      removed: !fs.existsSync(victim),
      out,
    };
  } finally {
    killAll();
    cleanupUserState(root);
  }

  console.log(JSON.stringify(results, null, 2));
  const checks = {
    startupListed: !!results.startupList?.testItem,
    startupToggle:
      results.startupToggle?.off.ok &&
      !results.startupToggle.afterOff.inRun &&
      results.startupToggle.afterOff.inDisabled &&
      results.startupToggle.listedAsDisabled &&
      results.startupToggle.on.ok &&
      results.startupToggle.afterOn.inRun &&
      !results.startupToggle.afterOn.inDisabled &&
      results.startupToggle.pathRefused &&
      results.startupToggle.hklmNeedsAdmin,
    programListed: !!results.programList?.fake,
    uninstallFlow:
      results.uninstall?.beforeUninstall === "still-installed" &&
      results.uninstall.uninstall.ok &&
      results.uninstall.uninstall.stillInstalled === false &&
      results.uninstall.removal.ok &&
      results.uninstall.folderGone &&
      results.uninstall.keyGone &&
      results.uninstall.regBackups >= 1,
    cleaner:
      results.cleanerFakeProfile?.clean.ok &&
      results.cleanerFakeProfile.unknownIdsIgnored &&
      results.cleanerFakeProfile.passwordsKept &&
      results.cleanerFakeProfile.bookmarksKept &&
      results.cleanerFakeProfile.cacheEmpty &&
      // Com o Chrome de verdade aberto, cookies e histórico ficam (bloqueados).
      (results.cleanerFakeProfile.clean.blocked.includes("Google Chrome")
        ? !results.cleanerFakeProfile.cookiesGone && !results.cleanerFakeProfile.historyGone
        : results.cleanerFakeProfile.cookiesGone && results.cleanerFakeProfile.historyGone),
    elevatedJob:
      results.elevatedJob?.wrongHashExit === 1 &&
      results.elevatedJob.keptWithWrongHash &&
      results.elevatedJob.rightHashExit === 0 &&
      results.elevatedJob.removed,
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
  cleanupUserState();
  process.exit(1);
});
