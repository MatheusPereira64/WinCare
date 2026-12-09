/**
 * Teste da etapa 6 no app Tauri (tela Disco). Só apaga o que ele mesmo cria:
 *
 *   node tauri-poc/test-etapa6.cjs --exe <wincare-tauri-poc.exe>
 *
 * 1. Analisar pasta: uma pasta de teste em Downloads (WINCARE_TEST_PICK_FOLDER
 *    no lugar da janela "Selecionar pasta") com cópias idênticas e fotos
 *    parecidas. Confere árvore, busca, dono do arquivo, duplicados, fotos
 *    parecidas, análises salvas e Lixeira (só arquivos da pasta de teste).
 * 2. Ids inventados, de pasta ou de caminho são recusados.
 * 3. Saúde dos discos (sem "Ver detalhes": não pede administrador), pastas que
 *    ocupam espaço (só leitura) e "o que ocupa a unidade".
 * 4. Análise da unidade do sistema inteira (só leitura), para medir o tempo.
 */
const { chromium } = require("@playwright/test");
const { execFileSync, spawn, spawnSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const PORT = 9223;
const EXE_NAME = "wincare-tauri-poc.exe";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const exeArg = process.argv.indexOf("--exe");
if (exeArg < 0) throw new Error("Use --exe <wincare-tauri-poc.exe>");
const EXE = path.resolve(process.argv[exeArg + 1]);

function killAll() {
  try {
    execFileSync("taskkill", ["/IM", EXE_NAME, "/T", "/F"], { stdio: "ignore" });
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

/**
 * BMP 24 bits 400×300: faixas verticais de brilho variado (`bands`) + ruído leve.
 * Degradê liso não serve: a regra descarta imagem "chapada" (hash todo 0 ou 1).
 */
function bmp(seed, bands) {
  const w = 400;
  const h = 300;
  const row = w * 3;
  const data = Buffer.alloc(54 + row * h);
  data.write("BM", 0);
  data.writeUInt32LE(data.length, 2);
  data.writeUInt32LE(54, 10);
  data.writeUInt32LE(40, 14);
  data.writeInt32LE(w, 18);
  data.writeInt32LE(h, 22);
  data.writeUInt16LE(1, 26);
  data.writeUInt16LE(24, 28);
  data.writeUInt32LE(row * h, 34);
  let state = seed;
  const noise = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return (state % 9) - 4;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const base = bands[Math.floor((x / w) * bands.length)];
      const v = Math.max(0, Math.min(255, base + noise()));
      const o = 54 + y * row + x * 3;
      data[o] = v;
      data[o + 1] = v;
      data[o + 2] = v;
    }
  }
  return data;
}

async function poll(page, fn, done, timeoutMs, arg) {
  const started = Date.now();
  for (;;) {
    const value = await page.evaluate(fn, arg);
    if (done(value)) return value;
    if (Date.now() - started > timeoutMs)
      throw new Error(`Tempo esgotado: ${JSON.stringify(value).slice(0, 300)}`);
    await sleep(300);
  }
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wincare-etapa6-"));
  const folder = path.join(downloadsDir(), `wincare-teste-disco-${process.pid}`);
  const results = {};
  try {
    fs.mkdirSync(path.join(folder, "sub", "fundo"), { recursive: true });
    const blob = crypto.randomBytes(2 * 1024 * 1024);
    fs.writeFileSync(path.join(folder, "original.bin"), blob);
    fs.writeFileSync(path.join(folder, "sub", "copia.bin"), blob);
    fs.writeFileSync(
      path.join(folder, "sub", "diferente.bin"),
      crypto.randomBytes(2 * 1024 * 1024),
    );
    const cena = [200, 60, 180, 90, 220, 40, 150, 100, 170];
    const outra = [50, 210, 70, 190, 30, 160, 120, 230, 80];
    fs.writeFileSync(path.join(folder, "foto-1.bmp"), bmp(1, cena));
    fs.writeFileSync(path.join(folder, "sub", "fundo", "foto-1-copia-editada.bmp"), bmp(2, cena));
    fs.writeFileSync(path.join(folder, "foto-outra.bmp"), bmp(3, outra));
    fs.writeFileSync(path.join(folder, "pequeno.txt"), "oi");

    const { browser, page } = await openApp({
      WINCARE_DATA_DIR: path.join(root, "dados"),
      WINCARE_TEST_PICK_FOLDER: folder,
    });

    // 1. Analisar pasta.
    let t0 = Date.now();
    await page.evaluate(() => window.wincare.storageScanStart({ target: "folder" }));
    const scan = await poll(
      page,
      () => window.wincare.storageScanStatus(),
      (s) => s.state !== "scanning",
      30_000,
    );
    const scanMs = Date.now() - t0;
    const top = await page.evaluate(() => window.wincare.storageChildren());
    const subId = top.children.find((c) => c.name === "sub")?.id;
    const sub = subId
      ? await page.evaluate((id) => window.wincare.storageChildren(id), subId)
      : null;
    const images = await page.evaluate(() =>
      window.wincare.storageFind({ category: "image", size: "any", age: "any", sort: "size" }),
    );
    const all = await page.evaluate(() =>
      window.wincare.storageFind({ category: "all", size: "any", age: "any", sort: "size" }),
    );
    const owners = await page.evaluate(
      (ids) => window.wincare.storageOwners(ids),
      all.items.map((i) => i.id),
    );

    await page.evaluate(() => window.wincare.storageDuplicatesStart("1mb"));
    const dups = await poll(
      page,
      () => window.wincare.storageDuplicates(),
      (d) => d.state !== "running",
      30_000,
    );
    await page.evaluate(() => window.wincare.storagePhotosStart());
    const photos = await poll(
      page,
      () => window.wincare.storagePhotos(),
      (p) => p.state !== "running",
      60_000,
    );

    const saved = await page.evaluate(() => window.wincare.storageSnapshotSave());
    const list = await page.evaluate(() => window.wincare.storageSnapshots());
    const compare = await page.evaluate(
      (id) => window.wincare.storageSnapshotCompare(id, "current"),
      saved.snapshot?.id,
    );
    const deleted = await page.evaluate(
      (id) => window.wincare.storageSnapshotDelete(id),
      saved.snapshot?.id,
    );
    const badSnapshot = await page.evaluate(() =>
      window.wincare.storageSnapshotDelete("..\\..\\x"),
    );

    const copy = dups.groups[0]?.files.find((f) => f.name === "copia.bin");
    const refused = await page.evaluate(
      (ids) => window.wincare.storageTrash(ids, "duplicates"),
      ["s999-f0", top.node.id, "C:\\Windows\\notepad.exe", "g99999"],
    );
    const trashed = copy
      ? await page.evaluate((id) => window.wincare.storageTrash([id], "duplicates"), copy.id)
      : null;
    const after = await page.evaluate(() => window.wincare.storageChildren());
    const dupsAfter = await page.evaluate(() => window.wincare.storageDuplicates());

    results.folder = {
      scanMs,
      state: scan.state,
      kind: scan.kind,
      fileCount: scan.fileCount,
      totalBytes: scan.totalBytes,
      topChildren: top.children.map((c) => `${c.kind}:${c.name}`),
      subChildren: sub?.children.map((c) => `${c.kind}:${c.name}`),
      breadcrumb: sub?.breadcrumb.map((b) => b.name),
      images: images.items.map((i) => i.name),
      deletable: all.items.every((i) => i.deletable),
      ownersFound: Object.keys(owners.owners || {}).length,
      ownerHasDomain: Object.values(owners.owners || {}).every((o) => o.includes("\\")),
      duplicates: dups.groups.map((g) => g.files.map((f) => f.name).sort()),
      wastedBytes: dups.wastedBytes,
      photos: photos.groups.map((g) => g.photos.map((p) => p.name).sort()),
      photoThumbnail: photos.groups[0]?.photos[0]?.thumbnail?.slice(0, 22),
      snapshotSaved: saved.ok,
      snapshotsListed: list.items.length,
      compareOk: compare.ok && compare.sameRoot,
      snapshotDeleted: deleted.ok,
      badSnapshotRefused: badSnapshot.ok === false,
      refused: refused.failed.map((f) => f.reason),
      trashed,
      copyGone: !fs.existsSync(path.join(folder, "sub", "copia.bin")),
      totalAfter: after.node.sizeBytes,
      duplicatesAfter: dupsAfter.groups.length,
    };

    // 3. Saúde, pastas e "o que ocupa a unidade".
    t0 = Date.now();
    const health = await page.evaluate(() => window.wincare.diskHealth(false));
    const healthMs = Date.now() - t0;
    t0 = Date.now();
    const usage = await page.evaluate(() => window.wincare.diskUsage());
    const usageMs = Date.now() - t0;
    const notClearable = await page.evaluate(() => window.wincare.clearDiskFolder("downloads"));
    const systemDrive = (process.env.SystemDrive || "C:").slice(0, 1);
    t0 = Date.now();
    await page.evaluate((d) => window.wincare.diskBreakdown(d, true), systemDrive);
    const breakdown = await poll(
      page,
      (drive) => window.wincare.diskBreakdown(drive),
      (b) => b.state !== "running",
      300_000,
      systemDrive,
    );
    const breakdownMs = Date.now() - t0;
    results.disk = {
      healthMs,
      healthOk: health.ok,
      disks: health.disks.map((d) => ({
        media: d.media,
        bus: d.bus,
        health: d.health,
        operational: d.operational,
        letters: d.letters,
        level: d.assessment.level,
      })),
      usageMs,
      usage: usage.map((u) => `${u.id}:${(u.sizeBytes / 1024 ** 2).toFixed(0)}MB`),
      notClearableRefused: notClearable.ok === false,
      breakdownMs,
      breakdownState: breakdown.state,
      categories: Object.keys(breakdown.sizes).length,
      otherIsNumber: typeof breakdown.otherBytes === "number",
    };

    // 4. Unidade do sistema inteira: cancelar e depois medir.
    await page.evaluate(
      (d) => window.wincare.storageScanStart({ target: "drive", drive: d }),
      systemDrive,
    );
    await sleep(800);
    const cancelled = await page.evaluate(async () => {
      await window.wincare.storageScanCancel();
      return window.wincare.storageScanStatus();
    });
    t0 = Date.now();
    await page.evaluate(
      (d) => window.wincare.storageScanStart({ target: "drive", drive: d }),
      systemDrive,
    );
    const drive = await poll(
      page,
      () => window.wincare.storageScanStatus(),
      (s) => s.state !== "scanning",
      600_000,
    );
    const driveMs = Date.now() - t0;
    const invalid = await page.evaluate(() =>
      window.wincare.storageScanStart({ target: "drive", drive: "A" }),
    );
    results.drive = {
      cancelledState: cancelled.state,
      state: drive.state,
      ms: driveMs,
      files: drive.fileCount,
      dirs: drive.dirCount,
      gb: +(drive.totalBytes / 1024 ** 3).toFixed(1),
      skipped: drive.skipped,
      invalidRefused: invalid.ok === false,
    };
    await browser.close().catch(() => {});
  } finally {
    killAll();
    fs.rmSync(folder, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }

  console.log(JSON.stringify(results, null, 2));
  const f = results.folder;
  const d = results.disk;
  const checks = {
    folderScan:
      f.state === "done" &&
      f.kind === "folder" &&
      f.fileCount === 7 &&
      f.topChildren.includes("dir:sub") &&
      f.subChildren.includes("dir:fundo") &&
      f.breadcrumb?.length === 2,
    find: f.images.length === 3 && f.deletable && f.ownersFound === 6 && f.ownerHasDomain,
    duplicates: f.duplicates.length === 1 && f.duplicates[0].join() === "copia.bin,original.bin",
    photos:
      f.photos.length === 1 &&
      f.photos[0].join() === "foto-1-copia-editada.bmp,foto-1.bmp" &&
      f.photoThumbnail === "data:image/png;base64,",
    snapshots:
      f.snapshotSaved &&
      f.snapshotsListed === 1 &&
      f.compareOk &&
      f.snapshotDeleted &&
      f.badSnapshotRefused,
    trash:
      f.refused.length === 4 &&
      f.trashed?.removed === 1 &&
      f.copyGone &&
      f.totalAfter === f.totalBytes - 2 * 1024 * 1024 &&
      f.duplicatesAfter === 0,
    diskHealth: d.healthOk && d.disks.length > 0 && d.disks.every((x) => x.health && x.level),
    diskUsage: d.usage.length === 7 && d.notClearableRefused,
    breakdown: d.breakdownState === "done" && d.categories === 9 && d.otherIsNumber,
    driveScan:
      results.drive.cancelledState === "cancelled" &&
      results.drive.state === "done" &&
      results.drive.invalidRefused,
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
