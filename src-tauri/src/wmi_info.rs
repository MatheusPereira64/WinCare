// Leituras que o Electron faz abrindo PowerShell (main.cjs (Electron) e
// system-metrics.cjs (Electron)), aqui pelo WMI direto, sem abrir processos:
// nome e build do Windows, Defender, última atualização, temperatura da CPU e
// GPU (nome, uso e memória).
//
// O WMI precisa de COM inicializado na própria thread, então tudo roda numa
// thread separada que guarda o resultado:
// - o lento (Windows, Defender, atualização) a cada 5 min;
// - temperatura e GPU a cada 3 s, só enquanto a tela pede (systemInfo chamado
//   nos últimos 15 s). Na bandeja, sem janela, essas leituras param.
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use wmi::{Variant, WMIConnection};

const SLOW_EVERY_MS: u64 = 5 * 60 * 1000;
const FAST_EVERY: Duration = Duration::from_secs(3);
const WANTED_FOR_MS: u64 = 15 * 1000;

#[derive(Clone, Default)]
pub struct Extra {
    pub os_name: Option<String>,
    pub build: Option<String>,
    pub defender_on: Option<bool>,
    pub other_antivirus: bool,
    pub last_update_at: Option<String>,
    pub cpu_temperature: Option<u32>,
    pub gpu_name: Option<String>,
    pub gpu_usage: Option<u32>,
    pub gpu_memory_used_mb: Option<u64>,
    pub gpu_temperature: Option<u32>,
    pub gpu_memory_total_mb: Option<u64>,
}

#[derive(Default)]
pub struct WmiCache {
    data: Mutex<Extra>,
    wanted_at: AtomicU64,
    /** Quando a temperatura foi lida pela última vez (leitura rápida). */
    fast_at: AtomicU64,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

impl WmiCache {
    /// Último valor lido; marca que a tela quer leituras rápidas.
    pub fn get(&self) -> Extra {
        self.wanted_at.store(now_ms(), Ordering::Relaxed);
        self.data.lock().unwrap().clone()
    }

    /**
     * Temperaturas (processador, placa de vídeo) lidas há pouco para a tela,
     * sem pedir leitura nova: os alertas e o "PC lento" aproveitam.
     */
    pub fn recent_temperatures(&self, max_age_ms: u64) -> Option<(Option<u32>, Option<u32>)> {
        let at = self.fast_at.load(Ordering::Relaxed);
        (at > 0 && now_ms().saturating_sub(at) < max_age_ms).then(|| {
            let data = self.data.lock().unwrap();
            (data.cpu_temperature, data.gpu_temperature)
        })
    }
}

pub type Row = HashMap<String, Variant>;

pub fn num(v: Option<&Variant>) -> Option<f64> {
    match v? {
        Variant::I1(n) => Some(*n as f64),
        Variant::I2(n) => Some(*n as f64),
        Variant::I4(n) => Some(*n as f64),
        Variant::I8(n) => Some(*n as f64),
        Variant::UI1(n) => Some(*n as f64),
        Variant::UI2(n) => Some(*n as f64),
        Variant::UI4(n) => Some(*n as f64),
        Variant::UI8(n) => Some(*n as f64),
        Variant::R4(n) => Some(*n as f64),
        Variant::R8(n) => Some(*n),
        // uint64 do WMI costuma chegar como texto.
        Variant::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

pub fn text(v: Option<&Variant>) -> Option<String> {
    match v? {
        Variant::String(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
        _ => None,
    }
}

/** Letra de unidade do MSFT_Partition: chega como texto ("C", ou "\0" sem letra). */
pub fn drive_letter(v: Option<&Variant>) -> Option<char> {
    let c = match v? {
        Variant::String(s) => s.chars().next()?,
        other => char::from_u32(num(Some(other))? as u32)?,
    };
    c.is_ascii_alphabetic().then(|| c.to_ascii_uppercase())
}

pub fn query(con: &WMIConnection, q: &str) -> Vec<Row> {
    con.raw_query(q).unwrap_or_default()
}

/// "M/D/AAAA" do Win32_QuickFixEngineering → "AAAA-MM-DD".
pub fn hotfix_date(s: &str) -> Option<String> {
    let parts: Vec<u32> = s.split('/').filter_map(|p| p.trim().parse().ok()).collect();
    match parts[..] {
        [m, d, y] if (1..=12).contains(&m) && (1..=31).contains(&d) && y > 1990 => {
            Some(format!("{y:04}-{m:02}-{d:02}"))
        }
        _ => None,
    }
}

fn read_slow(cimv2: &WMIConnection, out: &mut Extra) {
    if let Some(os) = query(
        cimv2,
        "SELECT Caption, BuildNumber FROM Win32_OperatingSystem",
    )
    .first()
    {
        out.os_name =
            text(os.get("Caption")).map(|c| c.trim_start_matches("Microsoft ").to_string());
        out.build = text(os.get("BuildNumber"));
    }
    out.defender_on = WMIConnection::with_namespace_path("ROOT\\Microsoft\\Windows\\Defender")
        .ok()
        .and_then(|con| {
            query(
                &con,
                "SELECT RealTimeProtectionEnabled FROM MSFT_MpComputerStatus",
            )
            .first()
            .and_then(|r| match r.get("RealTimeProtectionEnabled") {
                Some(Variant::Bool(b)) => Some(*b),
                _ => None,
            })
        });
    out.other_antivirus = !other_antivirus().is_empty();
    out.last_update_at = query(cimv2, "SELECT InstalledOn FROM Win32_QuickFixEngineering")
        .iter()
        .filter_map(|r| text(r.get("InstalledOn")).and_then(|s| hotfix_date(&s)))
        .max();
    out.gpu_name = query(cimv2, "SELECT Name FROM Win32_VideoController")
        .iter()
        .filter_map(|r| text(r.get("Name")))
        .find(|n| !n.contains("Microsoft Basic") && !n.contains("Remote Desktop"));
    out.gpu_memory_total_mb = crate::gpu::memory_total_mb();
}

/** Proteção em tempo real do Defender (None = não deu para ler). */
pub fn defender_on() -> Option<bool> {
    let con = WMIConnection::with_namespace_path("ROOT\\Microsoft\\Windows\\Defender").ok()?;
    query(
        &con,
        "SELECT RealTimeProtectionEnabled FROM MSFT_MpComputerStatus",
    )
    .first()
    .and_then(|r| match r.get("RealTimeProtectionEnabled") {
        Some(Variant::Bool(b)) => Some(*b),
        _ => None,
    })
}

/** Antivírus ligados além do Defender (Central de Segurança do Windows). */
pub fn other_antivirus() -> Vec<String> {
    let Ok(con) = WMIConnection::with_namespace_path("ROOT\\SecurityCenter2") else {
        return vec![];
    };
    query(
        &con,
        "SELECT displayName, productState FROM AntiVirusProduct",
    )
    .iter()
    .filter_map(|r| {
        let name = text(r.get("displayName"))?;
        let state = num(r.get("productState")).unwrap_or(0.0) as u64;
        (state & 0x1000 != 0 && !name.contains("Defender")).then_some(name)
    })
    .collect()
}

/** Data ("AAAA-MM-DD") da atualização do Windows mais recente. */
pub fn last_update(cimv2: &WMIConnection) -> Option<String> {
    query(cimv2, "SELECT InstalledOn FROM Win32_QuickFixEngineering")
        .iter()
        .filter_map(|r| text(r.get("InstalledOn")).and_then(|s| hotfix_date(&s)))
        .max()
}

/** Mesma conta do Electron: décimos de Kelvin → °C, fora de 1–120 é lixo. */
pub fn cpu_temperature(cimv2: &WMIConnection) -> Option<u32> {
    query(
        cimv2,
        "SELECT HighPrecisionTemperature, Temperature FROM Win32_PerfFormattedData_Counters_ThermalZoneInformation",
    )
    .first()
    .and_then(|r| {
        let high = num(r.get("HighPrecisionTemperature")).unwrap_or(0.0);
        let raw = if high > 0.0 { high / 10.0 } else { num(r.get("Temperature"))? };
        let c = (raw - 273.15).round();
        (1.0..=120.0).contains(&c).then_some(c as u32)
    })
}

fn read_fast(cimv2: &WMIConnection, out: &mut Extra) {
    out.cpu_temperature = cpu_temperature(cimv2);
    // Uso: máximo dos motores 3D (a média dilui o valor real).
    out.gpu_usage = query(
        cimv2,
        "SELECT Name, UtilizationPercentage FROM Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine",
    )
    .iter()
    .filter(|r| text(r.get("Name")).is_some_and(|n| n.contains("engtype_3D")))
    .filter_map(|r| num(r.get("UtilizationPercentage")))
    .fold(None, |acc: Option<f64>, v| Some(acc.map_or(v, |a| a.max(v))))
    .map(|v| v.round().min(100.0) as u32);
    out.gpu_memory_used_mb = query(
        cimv2,
        "SELECT DedicatedUsage FROM Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory",
    )
    .iter()
    .filter_map(|r| num(r.get("DedicatedUsage")))
    .fold(None, |acc: Option<f64>, v| Some(acc.map_or(v, |a| a.max(v))))
    .filter(|v| *v > 0.0)
    .map(|v| (v / (1024.0 * 1024.0)).round() as u64);
    // Driver da NVIDIA/AMD: temperatura e o uso que o fabricante informa.
    let vendor = crate::gpu::read();
    out.gpu_temperature = vendor.temperature;
    if vendor.usage.is_some() {
        out.gpu_usage = vendor.usage;
    }
    if vendor.memory_used_mb.is_some() {
        out.gpu_memory_used_mb = vendor.memory_used_mb;
    }
    if let Some(total) = vendor.memory_total_mb {
        out.gpu_memory_total_mb = Some(total);
    }
}

pub fn start() -> Arc<WmiCache> {
    let cache = Arc::new(WmiCache::default());
    let worker = cache.clone();
    std::thread::spawn(move || {
        let Ok(cimv2) = WMIConnection::new() else {
            return;
        };
        let mut slow_at = 0u64;
        loop {
            let now = now_ms();
            let wanted =
                now.saturating_sub(worker.wanted_at.load(Ordering::Relaxed)) < WANTED_FOR_MS;
            let slow_due = now.saturating_sub(slow_at) >= SLOW_EVERY_MS;
            if slow_due || wanted {
                let mut next = worker.data.lock().unwrap().clone();
                if slow_due {
                    read_slow(&cimv2, &mut next);
                    slow_at = now;
                }
                if wanted {
                    read_fast(&cimv2, &mut next);
                    worker.fast_at.store(now_ms(), Ordering::Relaxed);
                }
                *worker.data.lock().unwrap() = next;
            }
            std::thread::sleep(FAST_EVERY);
        }
    });
    cache
}

#[cfg(test)]
mod tests {
    use super::hotfix_date;

    #[test]
    fn data_da_atualizacao() {
        assert_eq!(hotfix_date("11/25/2026").as_deref(), Some("2026-11-25"));
        assert_eq!(hotfix_date("1/5/2026").as_deref(), Some("2026-01-05"));
        assert_eq!(hotfix_date("01d9a7c3b2f1e000"), None);
        assert_eq!(hotfix_date(""), None);
    }
}

#[cfg(test)]
mod letter_tests {
    use super::*;

    #[test]
    fn letra_da_particao() {
        assert_eq!(drive_letter(Some(&Variant::String("c".into()))), Some('C'));
        assert_eq!(drive_letter(Some(&Variant::String("\0".into()))), None);
        assert_eq!(drive_letter(Some(&Variant::UI2(68))), Some('D'));
        assert_eq!(drive_letter(None), None);
    }
}
