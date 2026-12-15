// Driver de vídeo mais novo do fabricante (aba Gamer, "PC pronto para jogar").
//
// - AMD: o mesmo version.json que o instalador do AMD Software consulta. A
//   versão instalada vem do registro do instalador (ReleaseVersion); compara
//   com a mais nova da mesma linha (a principal, a de manutenção das RX 5000/6000
//   ou a legada), sem as betas.
// - NVIDIA: a busca de drivers do site (a mesma da página de download), com o
//   id da placa tirado da lista de produtos da NVIDIA. Instalada: a versão do
//   Windows ("32.0.15.9174" → 591.74).
// - Intel e o resto: sem consulta (a tela mostra só a idade do driver).
//
// Só leitura: nada é baixado nem instalado. O resultado fica guardado 6 horas.
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::Value;

const CACHE_FOR: Duration = Duration::from_secs(6 * 60 * 60);
const AMD_VERSIONS: &str = "https://drivers.amd.com/drivers/installer/json/version.json";
const NVIDIA_PRODUCTS: &str = "https://www.nvidia.com/Download/API/lookupValueSearch.aspx?TypeID=3";
pub const AMD_SITE: &str = "https://www.amd.com/pt/support/download/drivers.html";
pub const NVIDIA_SITE: &str = "https://www.nvidia.com/pt-br/drivers/";

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Vendor {
    Amd,
    Nvidia,
}

pub fn vendor_of(gpu_name: &str) -> Option<Vendor> {
    let n = gpu_name.to_lowercase();
    if n.contains("nvidia") || n.contains("geforce") {
        Some(Vendor::Nvidia)
    } else if n.contains("radeon") || n.starts_with("amd ") {
        Some(Vendor::Amd)
    } else {
        None
    }
}

/** Resultado da consulta para uma placa. */
#[derive(Clone, Debug, PartialEq)]
pub struct Latest {
    pub vendor: Vendor,
    /** Versão instalada como o fabricante mostra ("26.11.2", "591.74"). */
    pub installed: String,
    /** Versão mais nova ("621.47"); a AMD não publica o número "26.x" no arquivo. */
    pub latest: Option<String>,
    /** Data do driver mais novo, "AAAA-MM-DD". */
    pub latest_date: Option<String>,
    pub update: bool,
}

/* ------------------------------ Versões ------------------------------ */

/** "25.10.45.29-261112a-..." → [25, 10, 45, 29]. */
pub fn version_parts(v: &str) -> Vec<u64> {
    v.split(['-', ' '])
        .next()
        .unwrap_or("")
        .split('.')
        .map_while(|p| p.parse().ok())
        .collect()
}

/** "25.10.45.29-261112a-..." → "2026-11-12" (data da compilação do pacote). */
pub fn amd_build_date(v: &str) -> Option<String> {
    let code = v.split('-').nth(1)?;
    let digits = code.get(..6)?;
    if !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some(format!(
        "20{}-{}-{}",
        &digits[..2],
        &digits[2..4],
        &digits[4..6]
    ))
}

/**
 * A versão mais nova da mesma linha da instalada (mesmos dois primeiros
 * números), entre os pacotes para consumidor, sem betas. `None` quando a
 * instalada não é de nenhuma linha conhecida.
 */
pub fn amd_latest_for(installed: &str, versions: &Value) -> Option<String> {
    let mine = version_parts(installed);
    if mine.len() < 2 {
        return None;
    }
    versions
        .as_object()?
        .iter()
        .filter(|(k, _)| k.starts_with("Consumer_") && !k.to_lowercase().contains("beta"))
        .filter_map(|(_, v)| v["version"].as_str())
        .filter(|v| version_parts(v).get(..2) == Some(&mine[..2]))
        .max_by(|a, b| version_parts(a).cmp(&version_parts(b)))
        .map(str::to_string)
}

/** Versão do Windows de um driver NVIDIA ("32.0.15.9174") → "591.74". */
pub fn nvidia_version(windows_version: &str) -> Option<String> {
    let parts: Vec<&str> = windows_version.split('.').collect();
    if parts.len() != 4 {
        return None;
    }
    let digits: String = format!("{}{}", parts[2], parts[3]);
    if digits.len() < 5 || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let tail = &digits[digits.len() - 5..];
    Some(format!("{}.{}", &tail[..3], &tail[3..]))
}

fn norm_gpu(name: &str) -> String {
    name.trim()
        .trim_start_matches("NVIDIA ")
        .trim()
        .to_lowercase()
}

/** (psid, pfid) da placa na lista de produtos da NVIDIA (XML). */
pub fn nvidia_ids(products_xml: &str, gpu_name: &str) -> Option<(String, String)> {
    let want = norm_gpu(gpu_name);
    let mut rest = products_xml;
    while let Some(at) = rest.find("<LookupValue ParentID=\"") {
        rest = &rest[at + 23..];
        let parent = rest.split('"').next()?.to_string();
        let name = between(rest, "<Name>", "</Name>")?;
        let value = between(rest, "<Value>", "</Value>")?;
        if norm_gpu(name) == want {
            return Some((parent, value.to_string()));
        }
    }
    None
}

fn between<'a>(s: &'a str, open: &str, close: &str) -> Option<&'a str> {
    let start = s.find(open)? + open.len();
    let end = s[start..].find(close)? + start;
    Some(s[start..end].trim())
}

/** "Tue Dec 01, 2026" → "2026-12-01". */
pub fn nvidia_date(text: &str) -> Option<String> {
    const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let mut it = text.split([' ', ',']).filter(|p| !p.is_empty()).skip(1);
    let name = it.next()?;
    let month = MONTHS.iter().position(|m| *m == name)? + 1;
    let day: u32 = it.next()?.parse().ok()?;
    let year: u32 = it.next()?.parse().ok()?;
    Some(format!("{year:04}-{month:02}-{day:02}"))
}

/* ------------------------------ Rede ------------------------------ */

fn agent() -> ureq::Agent {
    use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
    ureq::Agent::config_builder()
        .tls_config(
            TlsConfig::builder()
                .provider(TlsProvider::NativeTls)
                .root_certs(RootCerts::PlatformVerifier)
                .build(),
        )
        .timeout_global(Some(Duration::from_secs(8)))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) WinCare")
        .build()
        .new_agent()
}

fn get_text(url: &str) -> Option<String> {
    let mut res = agent().get(url).call().ok()?;
    res.body_mut()
        .with_config()
        .limit(2 * 1024 * 1024)
        .read_to_string()
        .ok()
}

fn amd_installed() -> Option<(String, String)> {
    use winreg::enums::HKEY_LOCAL_MACHINE;
    let key = winreg::RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey("SOFTWARE\\ATI Technologies\\Install")
        .ok()?;
    let release: String = key.get_value("ReleaseVersion").ok()?;
    let display: String = key
        .get_value("RadeonSoftwareVersion")
        .unwrap_or_else(|_| release.split('-').next().unwrap_or("").to_string());
    Some((release, display))
}

fn amd_check() -> Option<Latest> {
    let (release, display) = amd_installed()?;
    let versions: Value = serde_json::from_str(&get_text(AMD_VERSIONS)?).ok()?;
    let latest = amd_latest_for(&release, &versions)?;
    Some(Latest {
        vendor: Vendor::Amd,
        installed: display,
        latest: None,
        latest_date: amd_build_date(&latest),
        update: version_parts(&latest) > version_parts(&release),
    })
}

fn nvidia_check(gpu_name: &str, windows_version: &str) -> Option<Latest> {
    let installed = nvidia_version(windows_version)?;
    let (psid, pfid) = nvidia_ids(&get_text(NVIDIA_PRODUCTS)?, gpu_name)?;
    let url = format!(
        "https://gfwsl.geforce.com/services_toolkit/services/com/nvidia/services/AjaxDriverService.php?func=DriverManualLookup&psid={psid}&pfid={pfid}&osID=57&languageCode=1033&isWHQL=1&dch=1&sort1=0&numberOfResults=1"
    );
    let found: Value = serde_json::from_str(&get_text(&url)?).ok()?;
    let info = &found["IDS"][0]["downloadInfo"];
    let latest = info["Version"].as_str()?.to_string();
    Some(Latest {
        vendor: Vendor::Nvidia,
        update: version_parts(&latest) > version_parts(&installed),
        installed,
        latest_date: info["ReleaseDateTime"].as_str().and_then(nvidia_date),
        latest: Some(latest),
    })
}

/* ------------------------------ Consulta ------------------------------ */

type Cache = Vec<(String, Instant, Option<Latest>)>;
static CACHE: Mutex<Cache> = Mutex::new(Vec::new());

/**
 * O driver mais novo para a placa (nome e versão do Windows, do WMI). `None`
 * sem internet, placa sem consulta (Intel) ou resposta que não deu para ler.
 */
pub fn latest(gpu_name: &str, windows_version: &str) -> Option<Latest> {
    let key = format!("{gpu_name}|{windows_version}");
    if let Some(hit) = cached(&key) {
        return hit;
    }
    let result = match vendor_of(gpu_name)? {
        Vendor::Amd => amd_check(),
        Vendor::Nvidia => nvidia_check(gpu_name, windows_version),
    };
    let mut cache = CACHE.lock().unwrap();
    cache.retain(|(k, _, _)| *k != key);
    cache.push((key, Instant::now(), result.clone()));
    result
}

/**
 * Só o que já foi consultado (sem internet): `None` se a pessoa ainda não
 * pediu a consulta nas últimas horas.
 */
pub fn latest_cached(gpu_name: &str, windows_version: &str) -> Option<Latest> {
    cached(&format!("{gpu_name}|{windows_version}")).flatten()
}

fn cached(key: &str) -> Option<Option<Latest>> {
    CACHE
        .lock()
        .unwrap()
        .iter()
        .find(|(k, at, _)| k == key && at.elapsed() < CACHE_FOR)
        .map(|(_, _, hit)| hit.clone())
}

/** Programa do fabricante para atualizar, se estiver instalado. */
fn vendor_app(vendor: Vendor) -> Option<std::path::PathBuf> {
    match vendor {
        Vendor::Amd => {
            use winreg::enums::HKEY_LOCAL_MACHINE;
            let dir: String = winreg::RegKey::predef(HKEY_LOCAL_MACHINE)
                .open_subkey("SOFTWARE\\AMD\\CN")
                .and_then(|k| k.get_value("InstallDir"))
                .ok()?;
            let exe = std::path::Path::new(&dir).join("RadeonSoftware.exe");
            exe.is_file().then_some(exe)
        }
        Vendor::Nvidia => {
            let base = std::env::var("ProgramFiles").unwrap_or_else(|_| "C:\\Program Files".into());
            let exe = std::path::Path::new(&base)
                .join("NVIDIA Corporation")
                .join("NVIDIA App")
                .join("CEF")
                .join("NVIDIA App.exe");
            exe.is_file().then_some(exe)
        }
    }
}

/** Abre o programa do fabricante (AMD Software, NVIDIA App) ou a página de drivers. */
pub fn open_update(gpu_names: &[String]) -> bool {
    let Some(vendor) = gpu_names.iter().find_map(|n| vendor_of(n)) else {
        return false;
    };
    if let Some(exe) = vendor_app(vendor) {
        if crate::winshell::shell_open(&exe.to_string_lossy()) {
            return true;
        }
    }
    crate::winshell::shell_open(match vendor {
        Vendor::Amd => AMD_SITE,
        Vendor::Nvidia => NVIDIA_SITE,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn fabricante_pelo_nome() {
        assert_eq!(vendor_of("AMD Radeon RX 6700 XT"), Some(Vendor::Amd));
        assert_eq!(vendor_of("NVIDIA GeForce RTX 3060"), Some(Vendor::Nvidia));
        assert_eq!(vendor_of("Intel(R) UHD Graphics 770"), None);
        assert_eq!(vendor_of("Microsoft Basic Display Adapter"), None);
    }

    #[test]
    fn amd_mesma_linha_sem_beta() {
        let versions = json!({
            "ADDL_VERSION": "1.0",
            "Consumer_Whql_Win10": { "version": "26.20.29.02-261116a-206168C-AMD-Software-Adrenalin-Edition" },
            "Consumer_Maintenance_Win10": { "version": "25.10.45.29-261112a-206089C-AMD-Software-Adrenalin-Edition" },
            "Consumer_beta_Maintenance_Win10": { "version": "25.10.45.31-261120a-206029E-AMD-Software-Adrenalin-Edition" },
            "Consumer_Legacy_Win10": { "version": "23.19.27.06-261124a-206598C-AMD-Software-Adrenalin-Edition" },
            "Workstation_Whql_Win10": { "version": "25.10.99.05-261116a-206298C-AMD-Software-PRO-Edition" },
        });
        // RX 6700 XT na linha de manutenção, já no mais novo.
        let latest = amd_latest_for("25.10.45.29-261112a-206089C", &versions).unwrap();
        assert!(latest.starts_with("25.10.45.29"));
        // Mesma linha, mais antigo: tem atualização (a beta e a PRO não contam).
        let latest = amd_latest_for("25.10.40.01-261001a-1", &versions).unwrap();
        assert!(version_parts(&latest) > version_parts("25.10.40.01"));
        assert!(latest.starts_with("25.10.45.29"));
        assert_eq!(amd_build_date(&latest).as_deref(), Some("2026-11-12"));
        // Linha que não existe mais: sem resposta (a tela fica na idade do driver).
        assert_eq!(amd_latest_for("22.40.01.01-220101a", &versions), None);
    }

    #[test]
    fn nvidia_versao_e_placa() {
        assert_eq!(nvidia_version("32.0.15.9174").as_deref(), Some("591.74"));
        assert_eq!(nvidia_version("31.0.15.3623").as_deref(), Some("536.23"));
        assert_eq!(nvidia_version("abc"), None);
        let xml = r#"<LookupValueSearch><LookupValues>
<LookupValue ParentID="120"><Name>GeForce RTX 3060 Ti</Name><Value>934</Value></LookupValue>
<LookupValue ParentID="120"><Name>GeForce RTX 3060</Name><Value>942</Value></LookupValue>
<LookupValue ParentID="123"><Name>GeForce RTX 3060 Laptop GPU</Name><Value>940</Value></LookupValue>
<LookupValue ParentID="131"><Name>NVIDIA GeForce RTX 5070</Name><Value>1070</Value></LookupValue>
</LookupValues></LookupValueSearch>"#;
        assert_eq!(
            nvidia_ids(xml, "NVIDIA GeForce RTX 3060"),
            Some(("120".into(), "942".into()))
        );
        assert_eq!(
            nvidia_ids(xml, "NVIDIA GeForce RTX 3060 Laptop GPU"),
            Some(("123".into(), "940".into()))
        );
        assert_eq!(
            nvidia_ids(xml, "NVIDIA GeForce RTX 5070"),
            Some(("131".into(), "1070".into()))
        );
        assert_eq!(nvidia_ids(xml, "NVIDIA GeForce GTX 1650"), None);
        assert_eq!(
            nvidia_date("Tue Dec 01, 2026").as_deref(),
            Some("2026-12-01")
        );
        assert!(version_parts("621.47") > version_parts("591.74"));
    }

    /// Consulta de verdade (internet e registro): `cargo test -- --ignored driver_de_verdade --nocapture`.
    #[test]
    #[ignore]
    fn driver_de_verdade() {
        for d in crate::gamer_checks::video_drivers() {
            println!(
                "{} ({}): {:?}",
                d.name,
                d.version,
                latest(&d.name, &d.version)
            );
        }
    }
}
