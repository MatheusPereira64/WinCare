// Tela Redes (e o desligamento agendado da tela Sistema), como
// system-tools.cjs (Electron) e as linhas de rede do catálogo:
// - status: adaptador em uso e velocidade agora, pela API do Windows
//   (GetIfTable2), sem PowerShell nem `netstat -e`;
// - speed_test: latência, download e upload na Cloudflare;
// - ferramentas do catálogo (ping, DNS, ipconfig, netsh, shutdown): programas
//   do Windows com argumentos fixos, com a saída ao vivo na tela.
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use windows::Win32::NetworkManagement::IpHelper::{
    FreeMibTable, GetIfTable2, GetUnicastIpAddressTable, MIB_IF_TABLE2, MIB_UNICASTIPADDRESS_TABLE,
};
use windows::Win32::NetworkManagement::Ndis::IfOperStatusUp;
use windows::Win32::Networking::WinSock::AF_INET;

use crate::forgotten::now_ms;
use crate::i18n::{fmt_num, t};
use crate::repair::{run_streaming, system32};

/* ------------------------------ Adaptador ------------------------------ */

const IF_TYPE_IEEE80211: u32 = 71;

#[derive(Clone, Debug)]
struct Adapter {
    index: u32,
    name: String,
    description: String,
    wifi: bool,
    link_bps: u64,
    received: u64,
    sent: u64,
}

fn wide(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

/**
 * Adaptadores físicos ligados (como Get-NetAdapter sem os virtuais): placa de
 * verdade, sem filtros do Windows, com status "Up". Ordem: ifIndex.
 */
fn adapters_up() -> Vec<Adapter> {
    let mut table: *mut MIB_IF_TABLE2 = std::ptr::null_mut();
    // SAFETY: a tabela é alocada pelo Windows e liberada com FreeMibTable.
    unsafe {
        if GetIfTable2(&mut table).is_err() || table.is_null() {
            return vec![];
        }
        let rows =
            std::slice::from_raw_parts((*table).Table.as_ptr(), (*table).NumEntries as usize);
        let mut out: Vec<Adapter> = rows
            .iter()
            .filter(|r| {
                let flags = r.InterfaceAndOperStatusFlags._bitfield;
                // bit 0: HardwareInterface; bit 1: FilterInterface; bit 2: ConnectorPresent.
                flags & 1 != 0 && flags & 2 == 0 && flags & 4 != 0 && r.OperStatus == IfOperStatusUp
            })
            .map(|r| Adapter {
                index: r.InterfaceIndex,
                name: wide(&r.Alias),
                description: wide(&r.Description),
                wifi: r.Type == IF_TYPE_IEEE80211,
                link_bps: r.ReceiveLinkSpeed.max(r.TransmitLinkSpeed),
                received: r.InOctets,
                sent: r.OutOctets,
            })
            .collect();
        FreeMibTable(table as *const _);
        out.sort_by_key(|a| a.index);
        out
    }
}

/** IPv4 do adaptador (o primeiro, como Get-NetIPAddress | Select -First 1). */
fn ipv4_of(index: u32) -> Option<String> {
    let mut table: *mut MIB_UNICASTIPADDRESS_TABLE = std::ptr::null_mut();
    // SAFETY: idem; a união é lida como IPv4 só quando a família é AF_INET.
    unsafe {
        if GetUnicastIpAddressTable(AF_INET, &mut table).is_err() || table.is_null() {
            return None;
        }
        let rows =
            std::slice::from_raw_parts((*table).Table.as_ptr(), (*table).NumEntries as usize);
        let ip = rows
            .iter()
            .find(|r| r.InterfaceIndex == index && r.Address.si_family == AF_INET)
            .map(|r| {
                let b = r.Address.Ipv4.sin_addr.S_un.S_addr.to_ne_bytes();
                format!("{}.{}.{}.{}", b[0], b[1], b[2], b[3])
            });
        FreeMibTable(table as *const _);
        ip
    }
}

/** "1 Gbps", "866,7 Mbps" (como o LinkSpeed do Get-NetAdapter). */
fn link_speed(bps: u64) -> Option<String> {
    if bps == 0 || bps == u64::MAX {
        return None;
    }
    let (value, unit) = if bps >= 1_000_000_000 {
        (bps as f64 / 1e9, "Gbps")
    } else {
        (bps as f64 / 1e6, "Mbps")
    };
    let digits = if (value - value.round()).abs() < 0.05 {
        0
    } else {
        1
    };
    Some(format!("{} {unit}", fmt_num(value, digits)))
}

/** Nome da rede Wi‑Fi (linha "SSID" do `netsh wlan show interfaces`). */
pub fn parse_ssid(text: &str) -> Option<String> {
    text.lines().find_map(|line| {
        let (key, value) = line.split_once(':')?;
        (key.trim() == "SSID")
            .then(|| value.trim().to_string())
            .filter(|v| !v.is_empty())
    })
}

fn wifi_ssid() -> Option<String> {
    let netsh = system32().join("netsh.exe");
    let mut text = String::new();
    let mut collect = |line: &str| {
        text.push_str(line);
        text.push('\n');
    };
    run_streaming(
        &netsh,
        &["wlan", "show", "interfaces"],
        None,
        Duration::from_secs(10),
        &mut collect,
    );
    parse_ssid(&text)
}

/** Contadores de um adaptador numa leitura. */
#[derive(Clone, Copy, Debug, PartialEq)]
struct Counter {
    index: u32,
    received: u64,
    sent: u64,
    link_bps: u64,
}

struct Sample {
    at: Instant,
    counters: Vec<Counter>,
}

/** Leituras mais espaçadas que isto viram ponto de partida (não uma média velha). */
const MAX_GAP: Duration = Duration::from_secs(15);

/**
 * Bytes por segundo (recebidos, enviados) entre duas leituras, adaptador por
 * adaptador: só conta quem estava nas duas (placa que ligou agora não vira um
 * pico com tudo o que ela já tinha recebido), contador que voltou para trás
 * (placa reiniciada) conta zero, e um salto maior que o link da placa é
 * descartado.
 */
fn rates(before: &[Counter], after: &[Counter], secs: f64) -> (f64, f64) {
    if secs <= 0.0 {
        return (0.0, 0.0);
    }
    let (mut down, mut up) = (0.0, 0.0);
    for now in after {
        let Some(prev) = before.iter().find(|c| c.index == now.index) else {
            continue;
        };
        let rate = |new: u64, old: u64| {
            let bytes = new.saturating_sub(old);
            let bps = bytes as f64 / secs;
            // Mais que 1,5× o link da placa: contador fora do normal, não tráfego.
            let limit = now.link_bps.max(prev.link_bps) as f64 / 8.0 * 1.5;
            if now.link_bps > 0 && now.link_bps != u64::MAX && bps > limit {
                0.0
            } else {
                bps
            }
        };
        down += rate(now.received, prev.received);
        up += rate(now.sent, prev.sent);
    }
    (down, up)
}

struct NetState {
    last: Option<Sample>,
    adapter: Option<(Instant, Value)>,
    /** Última velocidade calculada (devolvida a quem lê logo em seguida). */
    rates: (Value, Value),
}

static NET: Mutex<NetState> = Mutex::new(NetState {
    last: None,
    adapter: None,
    rates: (Value::Null, Value::Null),
});

fn adapter_json(first: Option<&Adapter>) -> Value {
    let Some(a) = first else {
        return json!({
            "connected": false, "kind": "none", "name": null, "description": "",
            "ssid": null, "ip": null, "linkSpeed": null,
        });
    };
    let ssid = if a.wifi { wifi_ssid() } else { None };
    json!({
        "connected": true,
        "kind": if a.wifi || ssid.is_some() { "wifi" } else { "ethernet" },
        "name": a.name,
        "description": a.description,
        "ssid": ssid,
        "ip": ipv4_of(a.index),
        "linkSpeed": link_speed(a.link_bps),
    })
}

/** Velocidade agora (bytes/s, desde a leitura anterior) e totais desde que o PC ligou. */
pub fn status() -> Value {
    let adapters = adapters_up();
    let now = Instant::now();
    let received: u64 = adapters.iter().map(|a| a.received).sum();
    let sent: u64 = adapters.iter().map(|a| a.sent).sum();
    let counters: Vec<Counter> = adapters
        .iter()
        .map(|a| Counter {
            index: a.index,
            received: a.received,
            sent: a.sent,
            link_bps: a.link_bps,
        })
        .collect();
    let mut net = NET.lock().unwrap();
    let (mut down, mut up) = (Value::Null, Value::Null);
    if let Some(last) = &net.last {
        let gap = now.duration_since(last.at);
        // Duas telas lendo juntas (menos de 0,5 s): mantém a leitura anterior como base.
        if gap < Duration::from_millis(500) {
            return json!({ "ok": true, "at": now_ms(), "adapter": net.adapter.as_ref().map(|a| a.1.clone()), "downBps": net.rates.0, "upBps": net.rates.1, "totalReceived": (!adapters.is_empty()).then_some(received), "totalSent": (!adapters.is_empty()).then_some(sent) });
        }
        if gap <= MAX_GAP {
            let (d, u) = rates(&last.counters, &counters, gap.as_secs_f64());
            down = json!(d);
            up = json!(u);
        }
    }
    net.rates = (down.clone(), up.clone());
    net.last = Some(Sample { at: now, counters });
    // O adaptador (nome, IP, Wi‑Fi) muda pouco: relido a cada minuto.
    let adapter = match &net.adapter {
        Some((at, v)) if at.elapsed() < Duration::from_secs(60) => v.clone(),
        _ => {
            let v = adapter_json(adapters.first());
            net.adapter = Some((now, v.clone()));
            v
        }
    };
    json!({
        "ok": true,
        "at": now_ms(),
        "adapter": adapter,
        "downBps": down,
        "upBps": up,
        "totalReceived": (!adapters.is_empty()).then_some(received),
        "totalSent": (!adapters.is_empty()).then_some(sent),
    })
}

/* ------------------------------ Teste de velocidade ------------------------------ */

const SPEED_HOST: &str = "https://speed.cloudflare.com";

static SPEED_RUNNING: Mutex<()> = Mutex::new(());

fn mbps(bytes: u64, elapsed: Duration) -> f64 {
    let secs = elapsed.as_secs_f64().max(0.001);
    ((bytes as f64 * 8.0 / secs / 1e6) * 10.0).round() / 10.0
}

fn download(agent: &ureq::Agent, bytes: u64) -> Result<Duration, String> {
    let started = Instant::now();
    let mut res = agent
        .get(&format!("{SPEED_HOST}/__down?bytes={bytes}"))
        .header("Cache-Control", "no-store")
        .call()
        .map_err(|e| e.to_string())?;
    if res.status().as_u16() >= 400 {
        return Err(res.status().to_string());
    }
    let mut reader = res.body_mut().with_config().limit(bytes + 1024).reader();
    std::io::copy(&mut reader, &mut std::io::sink()).map_err(|e| e.to_string())?;
    Ok(started.elapsed())
}

/** Latência (mediana de 5), download de 25 MB e upload de 8 MB, como o Electron. */
pub fn speed_test() -> Value {
    // Um teste por vez: um segundo pedido espera o que está rodando.
    let _running = SPEED_RUNNING.lock().unwrap();
    let agent = crate::updater::agent();
    let run = || -> Result<Value, String> {
        let mut latencies = Vec::new();
        for _ in 0..5 {
            latencies.push(download(&agent, 0)?);
        }
        latencies.sort();
        let down_bytes = 25_000_000;
        let down = download(&agent, down_bytes)?;
        let up_bytes = 8_000_000usize;
        let started = Instant::now();
        let mut res = agent
            .post(&format!("{SPEED_HOST}/__up"))
            .header("Content-Type", "application/octet-stream")
            .send(&vec![0u8; up_bytes][..])
            .map_err(|e| e.to_string())?;
        let _ = res.body_mut().read_to_vec();
        let up = started.elapsed();
        Ok(json!({
            "ok": true,
            "at": now_ms(),
            "latencyMs": latencies[2].as_millis() as u64,
            "downloadMbps": mbps(down_bytes, down),
            "uploadMbps": mbps(up_bytes as u64, up),
            "server": "Cloudflare",
        }))
    };
    run().unwrap_or_else(|error| {
        let offline = ["dns", "resolve", "connect", "host", "timed out", "timeout"]
            .iter()
            .any(|w| error.to_lowercase().contains(w));
        json!({
            "ok": false,
            "reason": if offline {
                t("Sem conexão com a internet.")
            } else {
                t("O teste de velocidade falhou.")
            },
        })
    })
}

/* ------------------------------ Ferramentas do catálogo ------------------------------ */

/** Ids do tools.ts que rodam aqui (categoria Redes e o desligamento da tela Sistema). */
pub const NETWORK_TOOLS: &[&str] = &[
    "ping-google",
    "ping-cloudflare",
    "dns-google",
    "dns-cloudflare",
    "tracert-google",
    "ipconfig-all",
    "flushdns",
    "renew-ip",
    "winsock",
    "tcpip",
    "speedtest",
    "wifi-profiles",
    "wifi-interfaces",
    "shutdown-1",
    "shutdown-5",
    "shutdown-15",
    "shutdown-60",
    "shutdown-abort",
];

/** Programa e argumentos fixos de cada ferramenta (None: não é um programa só). */
fn program(id: &str) -> Option<(&'static str, &'static [&'static str], u64)> {
    Some(match id {
        "ping-google" => ("PING.EXE", &["-n", "4", "-w", "2000", "8.8.8.8"], 60),
        "ping-cloudflare" => ("PING.EXE", &["-n", "4", "-w", "2000", "1.1.1.1"], 60),
        "dns-google" => ("nslookup.exe", &["google.com"], 60),
        "dns-cloudflare" => ("nslookup.exe", &["cloudflare.com"], 60),
        "tracert-google" => (
            "TRACERT.EXE",
            &["-h", "12", "-w", "1500", "-d", "google.com"],
            120,
        ),
        "ipconfig-all" => ("ipconfig.exe", &["/all"], 60),
        "flushdns" => ("ipconfig.exe", &["/flushdns"], 60),
        "winsock" => ("netsh.exe", &["winsock", "reset"], 60),
        "tcpip" => ("netsh.exe", &["int", "ip", "reset"], 60),
        "wifi-profiles" => ("netsh.exe", &["wlan", "show", "profiles"], 15),
        "wifi-interfaces" => ("netsh.exe", &["wlan", "show", "interfaces"], 15),
        "shutdown-1" => ("shutdown.exe", &["/s", "/t", "60"], 30),
        "shutdown-5" => ("shutdown.exe", &["/s", "/t", "300"], 30),
        "shutdown-15" => ("shutdown.exe", &["/s", "/t", "900"], 30),
        "shutdown-60" => ("shutdown.exe", &["/s", "/t", "3600"], 30),
        "shutdown-abort" => ("shutdown.exe", &["/a"], 30),
        _ => return None,
    })
}

fn run_program(dir: &Path, id: &str, out: &mut dyn FnMut(&str)) -> (i32, String) {
    let Some((exe, args, secs)) = program(id) else {
        return (1, t("Ferramenta desconhecida."));
    };
    run_streaming(&dir.join(exe), args, None, Duration::from_secs(secs), out)
}

/** Velocidade da conexão do catálogo: 1 MB da Cloudflare, em Mbps. */
fn quick_speed(out: &mut dyn FnMut(&str)) -> (i32, String) {
    let bytes = 1_048_576;
    match download(&crate::updater::agent(), bytes) {
        Ok(elapsed) => {
            let line = format!(
                "Download: {} Mbps em {}s",
                fmt_num(mbps(bytes, elapsed), 1),
                fmt_num(elapsed.as_secs_f64(), 1)
            );
            out(&line);
            (0, line)
        }
        Err(_) => {
            let line = t("Sem conexão com a internet.");
            out(&line);
            (1, line)
        }
    }
}

pub fn run_tool(id: &str, out: &mut dyn FnMut(&str)) -> (i32, String) {
    let sys = system32();
    match id {
        // "ipconfig /release && ipconfig /renew": o segundo só se o primeiro deu certo.
        "renew-ip" => {
            let ipconfig = sys.join("ipconfig.exe");
            let (code, result) =
                run_streaming(&ipconfig, &["/release"], None, Duration::from_secs(45), out);
            if code != 0 {
                return (code, result);
            }
            run_streaming(&ipconfig, &["/renew"], None, Duration::from_secs(45), out)
        }
        "speedtest" => quick_speed(out),
        _ => {
            let (code, result) = run_program(&sys, id, out);
            // Os atalhos de 1/5/15/60 min e o cancelar mantêm o horário da tela em dia.
            if code == 0 {
                match program(id) {
                    Some((_, ["/s", "/t", secs], _)) => {
                        crate::power::remember(secs.parse().unwrap_or(0));
                    }
                    Some((_, ["/a"], _)) => crate::power::forget(),
                    _ => {}
                }
            }
            (code, result)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ssid_e_velocidade() {
        let text = "    Nome                   : Wi-Fi\n    SSID                   : Casa 5G\n    AP BSSID               : aa:bb:cc:dd:ee:ff\n";
        assert_eq!(parse_ssid(text).as_deref(), Some("Casa 5G"));
        assert_eq!(parse_ssid("    SSID : \n"), None);
        assert_eq!(link_speed(1_000_000_000).as_deref(), Some("1 Gbps"));
        assert_eq!(link_speed(2_500_000_000).as_deref(), Some("2,5 Gbps"));
        assert_eq!(link_speed(866_700_000).as_deref(), Some("866,7 Mbps"));
        assert_eq!(link_speed(0), None);
        assert_eq!(mbps(1_000_000, Duration::from_secs(1)), 8.0);
    }

    fn c(index: u32, received: u64, sent: u64) -> Counter {
        Counter {
            index,
            received,
            sent,
            link_bps: 100_000_000,
        }
    }

    #[test]
    fn velocidade_pelos_contadores_de_cada_placa() {
        // 2 s: 2 MB recebidos e 200 KB enviados → 1 MB/s e 100 KB/s.
        let (d, u) = rates(&[c(5, 1_000, 500)], &[c(5, 2_001_000, 200_500)], 2.0);
        assert_eq!((d, u), (1_000_000.0, 100_000.0));
        // Placa nova na segunda leitura: não vira pico.
        let (d, _) = rates(
            &[c(5, 0, 0)],
            &[c(5, 1_000, 0), c(9, 9_000_000_000, 0)],
            1.0,
        );
        assert_eq!(d, 1_000.0);
        // Contador que voltou para trás (placa reiniciada): zero, nunca negativo.
        let (d, u) = rates(&[c(5, 5_000, 5_000)], &[c(5, 10, 10)], 1.0);
        assert_eq!((d, u), (0.0, 0.0));
        // Mais que o link da placa (100 Mbps ≈ 12,5 MB/s): descartado.
        let (d, _) = rates(&[c(5, 0, 0)], &[c(5, 500_000_000, 0)], 1.0);
        assert_eq!(d, 0.0);
        assert_eq!(rates(&[c(5, 0, 0)], &[c(5, 10, 0)], 0.0), (0.0, 0.0));
    }

    #[test]
    fn catalogo_com_programa_fixo() {
        for id in NETWORK_TOOLS {
            assert!(
                program(id).is_some() || matches!(*id, "renew-ip" | "speedtest"),
                "{id}"
            );
        }
        assert!(program("cmd").is_none());
    }
}
