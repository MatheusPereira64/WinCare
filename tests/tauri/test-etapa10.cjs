/**
 * Teste da etapa 10 no app Tauri (telas Sistema e Redes). Só lê o estado do
 * PC e roda as ferramentas de consulta; não reinicia a rede, não reseta o
 * Winsock/TCP-IP e não agenda desligamento. Usa uma pasta de dados própria
 * (WINCARE_DATA_DIR) e apaga só o que ele mesmo cria:
 *
 *   node tests/tauri/test-etapa10.cjs --exe <wincare.exe>
 *
 * O teste de velocidade baixa 25 MB e envia 8 MB para a Cloudflare (o mesmo
 * que o botão da tela faz); nada é gravado em disco.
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
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "wincare-etapa10-"));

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

/** Mesma conta que o PowerShell faria, para comparar com o app. */
function ps(script) {
  return execFileSync("powershell.exe", ["-NoProfile", "-Command", script], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 60_000,
  }).trim();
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

    // Proteção: compara com o PowerShell (Get-MpComputerStatus, Get-NetFirewallProfile).
    const sec = await call("securityStatus");
    const psFw = ps(
      "(Get-NetFirewallProfile | ForEach-Object { $_.Name + '=' + [bool]$_.Enabled }) -join ','",
    );
    const appFw = sec.firewall
      ?.map((f) => `${f.id[0].toUpperCase()}${f.id.slice(1)}=${f.enabled ? "True" : "False"}`)
      .join(",");
    check("Firewall igual ao PowerShell", sec.ok && appFw === psFw, appFw);
    const psRealtime = ps("[bool](Get-MpComputerStatus).RealTimeProtectionEnabled");
    check(
      "Defender igual ao PowerShell",
      sec.defender && String(sec.defender.realtime) === psRealtime.toLowerCase(),
      `tempo real: ${sec.defender?.realtime}, assinatura de ${sec.defender?.signatureAgeDays} dia(s)`,
    );
    check(
      "UAC e SmartScreen",
      typeof sec.uacEnabled === "boolean",
      `UAC ${sec.uacEnabled}, SmartScreen ${sec.smartScreen}`,
    );

    // Dispositivos com problema: mesma contagem do Win32_PnPEntity (sem os desconectados e o 45).
    const dev = await call("problemDevices");
    const psDev = Number(
      ps(
        "@(Get-CimInstance Win32_PnPEntity -Filter 'ConfigManagerErrorCode <> 0' | Where-Object { $_.Present -ne $false -and $_.ConfigManagerErrorCode -ne 45 }).Count",
      ),
    );
    check(
      "Dispositivos com problema",
      dev.ok && dev.items.length === psDev && dev.items.every((d) => d.reason && d.advice),
      `${dev.items?.length} (PowerShell: ${psDev})${dev.items?.[0] ? `; ${dev.items[0].category}: ${dev.items[0].reason}` : ""}`,
    );

    // Extensões: estrutura e níveis.
    const ext = await call("browserExtensions");
    const levels = { high: 0, medium: 0, low: 0 };
    for (const e of ext.items || []) levels[e.level]++;
    check(
      "Extensões dos navegadores",
      ext.ok &&
        ext.items.every(
          (e) =>
            /^(chrome|edge|brave|vivaldi|opera|firefox):/.test(e.id) &&
            e.name &&
            Array.isArray(e.reasons),
        ),
      `${ext.items?.length} (alto ${levels.high}, médio ${levels.medium}, baixo ${levels.low})`,
    );

    // Bateria: em desktop, sem bateria (como o Win32_Battery).
    const bat = await call("batteryReport");
    const psBat = Number(ps("@(Get-CimInstance Win32_Battery).Count"));
    check(
      "Bateria",
      bat.ok && bat.hasBattery === psBat > 0,
      psBat ? `${bat.batteries?.length} bateria(s)` : "PC sem bateria",
    );

    // Rede: adaptador e velocidade.
    const net1 = await call("networkStatus");
    await sleep(1500);
    const net2 = await call("networkStatus");
    const psIp = ps(
      "$a = Get-NetAdapter | Where-Object { $_.Status -eq 'Up' -and -not $_.Virtual } | Sort-Object ifIndex | Select-Object -First 1; if ($a) { $a.Name + '|' + (Get-NetIPAddress -InterfaceIndex $a.ifIndex -AddressFamily IPv4 | Select-Object -First 1).IPAddress + '|' + $a.LinkSpeed }",
    );
    const a = net2.adapter || {};
    check(
      "Adaptador igual ao PowerShell",
      net2.ok && a.connected && `${a.name}|${a.ip}|${a.linkSpeed}`.replace(",", ".") === psIp,
      `${a.kind}, ${a.linkSpeed}`,
    );
    check(
      "Velocidade e totais",
      net1.downBps === null &&
        typeof net2.downBps === "number" &&
        net2.totalReceived >= net1.totalReceived,
      `${Math.round(net2.downBps)} B/s agora`,
    );

    const speed = await call("speedTest");
    check(
      "Teste de velocidade",
      speed.ok && speed.downloadMbps > 0 && speed.uploadMbps > 0 && speed.latencyMs > 0,
      speed.ok
        ? `${speed.downloadMbps} Mbps / ${speed.uploadMbps} Mbps, ${speed.latencyMs} ms`
        : speed.reason,
    );

    // Ferramentas do catálogo: saída ao vivo.
    const runTool = (command) =>
      page.evaluate(async (cmd) => {
        const lines = [];
        const out = await window.wincare.run(cmd, (chunk) => lines.push(chunk));
        return { ...out, lines: lines.join("") };
      }, command);
    const ping = await runTool("ping -n 4 -w 2000 1.1.1.1");
    check(
      "Ping ao vivo",
      ping.code === 0 && /1\.1\.1\.1/.test(ping.lines) && /TTL=/i.test(ping.lines),
      ping.result,
    );
    const dns = await runTool("nslookup google.com");
    check("DNS", /google\.com/i.test(dns.lines), dns.result);
    const ipc = await runTool("ipconfig /all");
    check(
      "ipconfig /all",
      ipc.code === 0 && ipc.lines.includes(a.ip),
      `${ipc.lines.split("\n").length} linhas`,
    );
    const flush = await runTool("ipconfig /flushdns");
    const quick = await runTool(
      "powershell -NoProfile -ExecutionPolicy Bypass -Command \"$ErrorActionPreference='Stop'; $sw=[Diagnostics.Stopwatch]::StartNew(); Invoke-WebRequest -Uri 'https://speed.cloudflare.com/__down?bytes=1048576' -UseBasicParsing | Out-Null; $sw.Stop(); $s=$sw.Elapsed.TotalSeconds; $mb=[math]::Round(8/$s,1); Write-Output ('Download: ' + $mb + ' Mbps em ' + [math]::Round($s,1) + 's')\"",
    );
    check(
      "Velocidade do catálogo (1 MB)",
      quick.code === 0 && /Download: .* Mbps/.test(quick.lines),
      quick.result,
    );
    const abort = await runTool("shutdown /a");
    check(
      "Cancelar desligamento sem nenhum agendado",
      abort.code !== 0 && abort.lines.length > 0,
      abort.result,
    );
    const history = await call("maintenanceHistory");
    // Em algumas versões do Windows o /flushdns pede administrador: o Histórico
    // guarda o resultado real (deu certo ou não).
    check(
      "Histórico: limpar DNS entra, ping não",
      history.events.some((e) => e.action === "flushdns" && e.ok === (flush.code === 0)) &&
        !history.events.some((e) => /ping/.test(e.action)),
      `limpar DNS: ${flush.result}`,
    );
    let rejected = null;
    try {
      await runTool("ping -n 4 exemplo.com & calc");
    } catch (e) {
      rejected = String(e.message || e);
    }
    check("Linha fora do catálogo não roda", rejected !== null, rejected?.slice(0, 60));

    // Telas.
    await page.click('a[href$="/ferramentas"]');
    await page.click('main a[href$="/sistema"]');
    await page.waitForFunction(() => document.body.textContent.includes("Firewall"), null, {
      timeout: 60_000,
    });
    await sleep(3000);
    const sistema = await page.evaluate(() => document.body.innerText);
    check(
      "Tela Sistema",
      !/Ainda não disponível|não foi possível ler/i.test(sistema),
      "proteção, dispositivos e bateria carregados",
    );
    await page.click('a[href$="/ferramentas"]');
    await page.click('main a[href$="/redes"]');
    await page.waitForFunction((name) => document.body.textContent.includes(name), a.name, {
      timeout: 30_000,
    });
    const redes = await page.evaluate(() => document.body.textContent); // IP fica em "Detalhes técnicos"
    check(
      "Tela Internet mostra o adaptador",
      redes.includes(a.ip) && !/Ainda não disponível/.test(redes),
    );
  } finally {
    if (browser) await browser.close().catch(() => {});
    killAll();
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
