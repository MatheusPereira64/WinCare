// Tela Sistema, como system-tools.cjs (Electron), devices.cjs e battery.cjs:
// - security: Defender, firewall, outros antivírus, UAC e SmartScreen (WMI e
//   registro, sem PowerShell);
// - problem_devices: o que o Gerenciador de Dispositivos mostra com o
//   triângulo amarelo, com o motivo e o que fazer;
// - browser_extensions: extensões dos navegadores e o que cada uma pode fazer
//   (só lê os arquivos dos perfis);
// - battery: saúde, ciclos e histórico do `powercfg /batteryreport /xml`.
use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Value};
use wmi::{Variant, WMIConnection};

use crate::forgotten::now_ms;
use crate::i18n::t;
use crate::repair::{days_from_civil, run_streaming, system32};
use crate::wmi_info::{num, query, text, Row};

fn flag(v: Option<&Variant>) -> Option<bool> {
    match v? {
        Variant::Bool(b) => Some(*b),
        other => num(Some(other)).map(|n| n != 0.0),
    }
}

/* ------------------------------ Proteção ------------------------------ */

fn firewall_name(name: &str) -> String {
    match name {
        "Domain" => t("Rede de domínio"),
        "Private" => t("Rede privada"),
        "Public" => t("Rede pública"),
        "" => t("Perfil"),
        other => other.to_string(),
    }
}

fn hklm_value(path: &str, name: &str) -> Option<Value> {
    use winreg::enums::{HKEY_LOCAL_MACHINE, KEY_READ};
    let key = winreg::RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey_with_flags(path, KEY_READ)
        .ok()?;
    if let Ok(n) = key.get_value::<u32, _>(name) {
        return Some(json!(n));
    }
    key.get_value::<String, _>(name).ok().map(Value::from)
}

pub fn security() -> Value {
    let defender = WMIConnection::with_namespace_path("ROOT\\Microsoft\\Windows\\Defender")
        .ok()
        .and_then(|con| {
            query(
                &con,
                "SELECT RealTimeProtectionEnabled, AntivirusEnabled, IsTamperProtected, AntivirusSignatureAge, QuickScanAge FROM MSFT_MpComputerStatus",
            )
            .into_iter()
            .next()
        })
        .map(|r| {
            // 4294967295 = nunca (sem verificação rápida ainda).
            let age = |k: &str| num(r.get(k)).filter(|n| *n >= 0.0 && *n < 100_000.0);
            json!({
                "realtime": flag(r.get("RealTimeProtectionEnabled")).unwrap_or(false),
                "antivirus": flag(r.get("AntivirusEnabled")).unwrap_or(false),
                "tamper": flag(r.get("IsTamperProtected")).unwrap_or(false),
                "signatureAgeDays": age("AntivirusSignatureAge").unwrap_or(0.0) as u64,
                "quickScanAgeDays": age("QuickScanAge").map(|n| n as u64),
            })
        });
    // Enabled: 0 falso, 1 verdadeiro, 2 não configurado (como [bool] no PowerShell).
    let firewall: Vec<Value> = WMIConnection::with_namespace_path("ROOT\\StandardCimv2")
        .map(|con| query(&con, "SELECT Name, Enabled FROM MSFT_NetFirewallProfile"))
        .unwrap_or_default()
        .iter()
        .map(|r| {
            let name = text(r.get("Name")).unwrap_or_default();
            json!({
                "id": name.to_lowercase(),
                "name": firewall_name(&name),
                "enabled": num(r.get("Enabled")).is_some_and(|n| n != 0.0),
            })
        })
        .collect();
    let others: Vec<Value> = WMIConnection::with_namespace_path("ROOT\\SecurityCenter2")
        .map(|con| {
            query(
                &con,
                "SELECT displayName, productState FROM AntiVirusProduct",
            )
        })
        .unwrap_or_default()
        .iter()
        .filter_map(|r| {
            let name = text(r.get("displayName"))?;
            let state = num(r.get("productState")).unwrap_or(0.0) as u64;
            (!name.to_lowercase().contains("defender"))
                .then(|| json!({ "name": name, "enabled": state & 0x1000 != 0 }))
        })
        .collect();
    let uac = hklm_value(
        "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System",
        "EnableLUA",
    )
    .and_then(|v| v.as_u64())
    .map(|n| n != 0);
    let smart_screen = hklm_value(
        "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer",
        "SmartScreenEnabled",
    )
    .and_then(|v| v.as_str().map(str::to_string))
    .filter(|s| !s.is_empty());
    json!({
        "ok": true,
        "at": now_ms(),
        "defender": defender,
        "firewall": firewall,
        "otherAntivirus": others,
        "uacEnabled": uac,
        "smartScreen": smart_screen,
    })
}

/* ------------------------------ Dispositivos com problema ------------------------------ */
// Textos e códigos gerados de devices.cjs (Electron) (lista oficial da Microsoft).

/** O que fazer, por tipo de solução (como FIX_TEXT do Electron). */
fn fix_text(fix: &str) -> String {
    t(match fix {
        "driver" => "Procure um driver novo em Windows Update → Opções avançadas → Atualizações opcionais ou no site do fabricante.",
        "reinstall" => "No Gerenciador de Dispositivos, clique com o botão direito no dispositivo → Desinstalar dispositivo e reinicie o PC: o Windows instala de novo.",
        "restart" => "Reinicie o PC.",
        "reconnect" => "Se for um aparelho externo (USB, Bluetooth), desconecte e conecte de novo. Se continuar, atualize o driver.",
        "firmware" => "Atualize o BIOS/UEFI pelo site do fabricante do PC ou da placa-mãe.",
        "resources" => "Abra o dispositivo no Gerenciador de Dispositivos (aba Recursos) ou atualize o BIOS/UEFI; outro dispositivo pode estar usando os mesmos recursos.",
        "enable" => "Se quiser usar, clique com o botão direito no Gerenciador de Dispositivos → Habilitar dispositivo.",
        _ => return String::new(),
    })
}

/** Código do Windows → (motivo, solução, nível). */
fn code_info(code: i64) -> Option<(&'static str, &'static str, &'static str)> {
    Some(match code {
        1 => ("O dispositivo não está configurado corretamente.", "driver", "error"),
        3 => ("O driver pode estar corrompido, ou o PC ficou sem memória ao carregá-lo.", "reinstall", "error"),
        9 => ("O firmware do PC informou recursos inválidos para o dispositivo.", "firmware", "error"),
        10 => ("O dispositivo não conseguiu iniciar.", "driver", "error"),
        12 => ("Não há recursos livres suficientes para o dispositivo.", "resources", "error"),
        14 => ("O dispositivo só volta a funcionar depois de reiniciar o PC.", "restart", "warning"),
        16 => ("O Windows não identificou todos os recursos que o dispositivo usa.", "resources", "error"),
        18 => ("Os drivers do dispositivo precisam ser reinstalados.", "reinstall", "error"),
        19 => ("As informações do dispositivo no Registro estão incompletas ou danificadas.", "reinstall", "error"),
        21 => ("O Windows está removendo o dispositivo.", "restart", "warning"),
        22 => ("O dispositivo está desativado.", "enable", "info"),
        24 => ("O dispositivo não está presente, não funciona direito ou faltam drivers.", "reconnect", "error"),
        28 => ("Os drivers do dispositivo não estão instalados.", "driver", "error"),
        29 => ("O firmware do PC não deu ao dispositivo os recursos de que ele precisa (pode estar desligado no BIOS/UEFI).", "firmware", "error"),
        31 => ("O Windows não conseguiu carregar os drivers do dispositivo.", "driver", "error"),
        32 => ("O serviço do driver do dispositivo está desativado.", "reinstall", "error"),
        33 => ("O Windows não consegue determinar quais recursos o dispositivo precisa.", "resources", "error"),
        34 => ("O Windows não consegue determinar as configurações do dispositivo.", "resources", "error"),
        35 => ("O firmware do PC não tem as informações do dispositivo.", "firmware", "error"),
        36 => ("O dispositivo pede uma interrupção configurada de outro jeito.", "firmware", "error"),
        37 => ("O Windows não conseguiu iniciar o driver do dispositivo.", "reinstall", "error"),
        38 => ("Uma cópia anterior do driver ainda está na memória.", "restart", "warning"),
        39 => ("O driver está corrompido ou faltando.", "reinstall", "error"),
        40 => ("Faltam informações do driver no Registro.", "reinstall", "error"),
        41 => ("O driver carregou, mas o Windows não encontrou o aparelho.", "reconnect", "error"),
        42 => ("O Windows encontrou um dispositivo duplicado.", "restart", "warning"),
        43 => ("O Windows parou o dispositivo porque ele informou problemas.", "reconnect", "error"),
        44 => ("Um programa ou serviço desligou o dispositivo.", "restart", "warning"),
        46 => ("O Windows está desligando e não consegue acessar o dispositivo.", "restart", "warning"),
        47 => ("O dispositivo foi preparado para remoção segura.", "reconnect", "warning"),
        48 => ("O Windows bloqueou o driver porque ele tem problemas conhecidos.", "driver", "error"),
        49 => ("O Registro do sistema passou do tamanho máximo e novos dispositivos não iniciam.", "restart", "error"),
        50 => ("O Windows não conseguiu aplicar todas as configurações do dispositivo.", "driver", "error"),
        51 => ("O dispositivo está esperando outro dispositivo iniciar.", "restart", "warning"),
        52 => ("O Windows não conseguiu verificar a assinatura digital do driver.", "driver", "error"),
        53 => ("O dispositivo está reservado para o depurador do Windows.", "restart", "error"),
        54 => ("O dispositivo falhou e está sendo reiniciado.", "restart", "warning"),
        56 => ("O Windows ainda está configurando o dispositivo.", "restart", "warning"),
        _ => return None,
    })
}

/** Categoria do Windows (PNPClass) na língua da tela. */
fn class_name(cls: &str) -> Option<String> {
    Some(match cls {
        "audioendpoint" => t("Som"),
        "media" => t("Som e vídeo"),
        "battery" => t("Bateria"),
        "biometric" => t("Biometria"),
        "camera" => t("Câmera"),
        "cdrom" => t("Unidade de CD/DVD"),
        "computer" => t("Computador"),
        "diskdrive" => t("Disco"),
        "display" => t("Placa de vídeo"),
        "hdc" => t("Controlador de disco"),
        "scsiadapter" => t("Controlador de disco"),
        "hidclass" => t("Dispositivo de entrada"),
        "image" => t("Câmera ou scanner"),
        "keyboard" => t("Teclado"),
        "net" => t("Rede"),
        "ports" => t("Portas (COM e LPT)"),
        "printer" => t("Impressora"),
        "printqueue" => t("Impressora"),
        "processor" => t("Processador"),
        "securitydevices" => t("Segurança (TPM)"),
        "smartcardreader" => t("Leitor de cartão"),
        "softwaredevice" => t("Dispositivo de software"),
        "softwarecomponent" => t("Componente de software"),
        "system" => t("Dispositivo do sistema"),
        "wpd" => t("Dispositivo portátil"),
        "bluetooth" => "Bluetooth".to_string(),
        "firmware" => "Firmware".to_string(),
        "monitor" => "Monitor".to_string(),
        "mouse" => "Mouse".to_string(),
        "sensor" => "Sensor".to_string(),
        "usb" => "USB".to_string(),
        "usbdevice" => "USB".to_string(),
        "volume" => "Volume".to_string(),
        _ => return None,
    })
}

fn level_rank(level: &str) -> u8 {
    match level {
        "error" => 0,
        "warning" => 1,
        _ => 2,
    }
}

/** Um item do Win32_PnPEntity pronto para a tela (None: desconectado ou código 45). */
pub fn describe_device(
    id: &str,
    name: &str,
    description: &str,
    cls: &str,
    manufacturer: &str,
    code: i64,
    present: Option<bool>,
) -> Option<Value> {
    // Present = false: lembrado pelo Windows mas desconectado (pendrive de ontem).
    if present == Some(false) || code == 45 {
        return None;
    }
    let (reason, fix, level) = match code_info(code) {
        Some((reason, fix, level)) => (t(reason), fix, level),
        None => (
            t("O Windows informou um problema com este dispositivo."),
            "reinstall",
            "error",
        ),
    };
    let cls = cls.trim();
    let name = [name, description]
        .iter()
        .map(|s| s.trim())
        .find(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| t("Dispositivo desconhecido"));
    let category = class_name(&cls.to_lowercase()).unwrap_or_else(|| {
        if cls.is_empty() {
            t("Sem categoria")
        } else {
            cls.to_string()
        }
    });
    Some(json!({
        "id": id,
        "name": name,
        "category": category,
        "manufacturer": Some(manufacturer.trim()).filter(|m| !m.is_empty()),
        "code": code,
        "level": level,
        "reason": reason,
        "fix": fix,
        "advice": fix_text(fix),
    }))
}

pub fn problem_devices() -> Value {
    let failed = || json!({ "ok": false, "reason": "read-failed", "items": [] });
    let Ok(con) = WMIConnection::new() else {
        return failed();
    };
    let Ok(rows) = con.raw_query::<Row>(
        "SELECT PNPDeviceID, Name, Description, PNPClass, Manufacturer, ConfigManagerErrorCode, Present FROM Win32_PnPEntity WHERE ConfigManagerErrorCode <> 0",
    ) else {
        return failed();
    };
    let s = |r: &Row, k: &str| text(r.get(k)).unwrap_or_default();
    let mut items: Vec<Value> = rows
        .iter()
        .filter_map(|r| {
            describe_device(
                &s(r, "PNPDeviceID"),
                &s(r, "Name"),
                &s(r, "Description"),
                &s(r, "PNPClass"),
                &s(r, "Manufacturer"),
                num(r.get("ConfigManagerErrorCode")).unwrap_or(0.0) as i64,
                flag(r.get("Present")),
            )
        })
        .collect();
    let key = |v: &Value, k: &str| v[k].as_str().unwrap_or("").to_lowercase();
    items.sort_by(|a, b| {
        level_rank(a["level"].as_str().unwrap_or(""))
            .cmp(&level_rank(b["level"].as_str().unwrap_or("")))
            .then_with(|| key(a, "category").cmp(&key(b, "category")))
            .then_with(|| key(a, "name").cmp(&key(b, "name")))
    });
    json!({ "ok": true, "at": now_ms(), "items": items })
}

/* ------------------------------ Extensões ------------------------------ */

const BROAD_HOSTS: &[&str] = &[
    "<all_urls>",
    "*://*/*",
    "http://*/*",
    "https://*/*",
    "*://*/",
];

/** Permissões que dão acesso a dados pessoais ou ao tráfego do navegador. */
fn sensitive(permission: &str) -> Option<String> {
    Some(t(match permission {
        "tabs" => "ver as abas e endereços abertos",
        "history" => "ler o histórico",
        "cookies" => "ler e alterar cookies (sessões logadas)",
        "webRequest" => "ver o tráfego das páginas",
        "webRequestBlocking" => "alterar o tráfego das páginas",
        "clipboardRead" => "ler a área de transferência",
        "nativeMessaging" => "conversar com programas do PC",
        "debugger" => "controlar páginas como depurador",
        "proxy" => "mudar o proxy",
        "management" => "gerenciar outras extensões",
        "downloads" => "gerenciar downloads",
        "privacy" => "mudar configurações de privacidade",
        "browsingData" => "apagar dados de navegação",
        "geolocation" => "saber a localização",
        "scripting" => "injetar código nas páginas",
        _ => return None,
    }))
}

/** O que a extensão pode fazer: nível, todos os sites e os motivos. */
pub fn assess_extension(permissions: &[String], hosts: &[String], matches: &[String]) -> Value {
    let all_sites = permissions
        .iter()
        .chain(hosts)
        .chain(matches)
        .any(|p| BROAD_HOSTS.contains(&p.as_str()));
    let mut seen = BTreeSet::new();
    let sensitive: Vec<String> = permissions
        .iter()
        .filter(|p| seen.insert(p.as_str()))
        .filter_map(|p| sensitive(p))
        .collect();
    let mut reasons = Vec::new();
    if all_sites {
        reasons.push(t("ler e alterar dados em todos os sites"));
    }
    reasons.extend(sensitive.iter().cloned());
    let level = if all_sites && !sensitive.is_empty() {
        "high"
    } else if all_sites || sensitive.len() >= 2 {
        "medium"
    } else {
        "low"
    };
    json!({ "level": level, "allSites": all_sites, "reasons": reasons })
}

fn read_json(file: &Path) -> Option<Value> {
    let text = fs::read_to_string(file).ok()?;
    serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()
}

fn as_list(v: &Value) -> Vec<Value> {
    match v {
        Value::Array(a) => a.clone(),
        Value::Null => vec![],
        other => vec![other.clone()],
    }
}

fn strings(v: &Value) -> Vec<String> {
    as_list(v)
        .into_iter()
        .filter_map(|x| x.as_str().map(str::to_string))
        .collect()
}

/** "__MSG_appName__" → texto do idioma da extensão. */
fn localized_name(dir: &Path, manifest: &Value) -> String {
    let raw = manifest["name"].as_str().unwrap_or("").to_string();
    let Some(key) = raw
        .strip_prefix("__MSG_")
        .and_then(|r| r.strip_suffix("__"))
    else {
        return raw;
    };
    let default = manifest["default_locale"].as_str().unwrap_or("");
    for locale in ["pt_BR", "pt", default, "en", "en_US"] {
        if locale.is_empty() {
            continue;
        }
        let Some(Value::Object(messages)) =
            read_json(&dir.join("_locales").join(locale).join("messages.json"))
        else {
            continue;
        };
        if let Some(message) = messages
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(key))
            .and_then(|(_, v)| v["message"].as_str())
        {
            return message.to_string();
        }
    }
    raw
}

struct Browser {
    id: &'static str,
    name: &'static str,
    roaming: bool,
    dir: &'static [&'static str],
}

const CHROMIUM_BROWSERS: &[Browser] = &[
    Browser {
        id: "chrome",
        name: "Google Chrome",
        roaming: false,
        dir: &["Google", "Chrome", "User Data"],
    },
    Browser {
        id: "edge",
        name: "Microsoft Edge",
        roaming: false,
        dir: &["Microsoft", "Edge", "User Data"],
    },
    Browser {
        id: "brave",
        name: "Brave",
        roaming: false,
        dir: &["BraveSoftware", "Brave-Browser", "User Data"],
    },
    Browser {
        id: "vivaldi",
        name: "Vivaldi",
        roaming: false,
        dir: &["Vivaldi", "User Data"],
    },
    Browser {
        id: "opera",
        name: "Opera",
        roaming: true,
        dir: &["Opera Software", "Opera Stable"],
    },
];

fn env_dir(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

fn dir_names(dir: &Path) -> Vec<String> {
    fs::read_dir(dir)
        .map(|it| {
            it.flatten()
                .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .collect()
        })
        .unwrap_or_default()
}

fn is_profile(name: &str) -> bool {
    name == "Default"
        || name
            .strip_prefix("Profile ")
            .is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()))
}

fn merge(base: &mut Value, extra: Value) {
    if let (Some(b), Value::Object(e)) = (base.as_object_mut(), extra) {
        b.extend(e);
    }
}

/** Extensão desligada pelo usuário ou pelo navegador (None: sem registro nas preferências). */
fn chromium_enabled(state: &Value) -> Option<bool> {
    if !state.is_object() {
        return None;
    }
    let has_reasons = match &state["disable_reasons"] {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64() != Some(0.0),
        Value::String(s) => !s.is_empty(),
        _ => true,
    };
    Some(!(state["state"].as_i64() == Some(0) || has_reasons))
}

fn chromium_extensions(browser: &Browser) -> Vec<Value> {
    let Some(base) = env_dir(if browser.roaming {
        "APPDATA"
    } else {
        "LOCALAPPDATA"
    }) else {
        return vec![];
    };
    let user_data = browser.dir.iter().fold(base, |p, d| p.join(d));
    let profiles: Vec<String> = if browser.roaming {
        vec![".".into()]
    } else {
        dir_names(&user_data)
            .into_iter()
            .filter(|n| is_profile(n))
            .collect()
    };
    let mut out = Vec::new();
    for profile in profiles {
        let profile_dir = user_data.join(&profile);
        let prefs = read_json(&profile_dir.join("Secure Preferences"))
            .or_else(|| read_json(&profile_dir.join("Preferences")))
            .unwrap_or(Value::Null);
        let settings = &prefs["extensions"]["settings"];
        let ext_root = profile_dir.join("Extensions");
        for ext_id in dir_names(&ext_root) {
            if ext_id.len() != 32 || !ext_id.chars().all(|c| ('a'..='p').contains(&c)) {
                continue;
            }
            let mut versions = dir_names(&ext_root.join(&ext_id));
            versions.sort();
            let Some(version) = versions.pop() else {
                continue;
            };
            let dir = ext_root.join(&ext_id).join(&version);
            let Some(manifest) = read_json(&dir.join("manifest.json")) else {
                continue;
            };
            let state = &settings[&ext_id];
            // Componentes internos do navegador (não aparecem na página de extensões).
            if state["location"].as_i64() == Some(5) {
                continue;
            }
            let perms = strings(&manifest["permissions"]);
            let mut hosts = strings(&manifest["host_permissions"]);
            hosts.extend(perms.iter().filter(|p| p.contains('/')).cloned());
            let matches: Vec<String> = as_list(&manifest["content_scripts"])
                .iter()
                .flat_map(|c| strings(&c["matches"]))
                .collect();
            let name = Some(localized_name(&dir, &manifest))
                .filter(|n| !n.is_empty())
                .unwrap_or_else(|| ext_id.clone());
            let mut item = json!({
                "id": format!("{}:{}:{}", browser.id, profile, ext_id),
                "browser": browser.name,
                "profile": if profile == "." || profile == "Default" { t("Padrão") } else { profile.clone() },
                "name": name,
                "version": manifest["version"].as_str().map(str::to_string).unwrap_or(version),
                "enabled": chromium_enabled(state),
            });
            merge(&mut item, assess_extension(&perms, &hosts, &matches));
            out.push(item);
        }
    }
    out
}

/** "abc123.default-release" → "default-release". */
fn firefox_profile_label(profile: &str) -> String {
    match profile.split_once('.') {
        Some((head, rest))
            if !head.is_empty()
                && head
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit()) =>
        {
            rest.to_string()
        }
        _ => profile.to_string(),
    }
}

fn firefox_extensions() -> Vec<Value> {
    let Some(root) = env_dir("APPDATA").map(|a| a.join("Mozilla").join("Firefox").join("Profiles"))
    else {
        return vec![];
    };
    let mut out = Vec::new();
    for profile in dir_names(&root) {
        let Some(data) = read_json(&root.join(&profile).join("extensions.json")) else {
            continue;
        };
        for addon in as_list(&data["addons"]) {
            if addon["type"] != "extension" || addon["location"] != "app-profile" {
                continue;
            }
            let id = addon["id"].as_str().unwrap_or("").to_string();
            let perms = &addon["userPermissions"];
            let mut item = json!({
                "id": format!("firefox:{profile}:{id}"),
                "browser": "Mozilla Firefox",
                "profile": firefox_profile_label(&profile),
                "name": addon["defaultLocale"]["name"].as_str().map(str::to_string).unwrap_or(id.clone()),
                "version": addon["version"].as_str().unwrap_or(""),
                "enabled": addon["active"] != false,
            });
            merge(
                &mut item,
                assess_extension(
                    &strings(&perms["permissions"]),
                    &strings(&perms["origins"]),
                    &[],
                ),
            );
            out.push(item);
        }
    }
    out
}

pub fn browser_extensions() -> Value {
    let mut items: Vec<Value> = CHROMIUM_BROWSERS
        .iter()
        .flat_map(chromium_extensions)
        .chain(firefox_extensions())
        .collect();
    let rank = |v: &Value| match v["level"].as_str() {
        Some("high") => 0,
        Some("medium") => 1,
        _ => 2,
    };
    let name = |v: &Value| v["name"].as_str().unwrap_or("").to_lowercase();
    items.sort_by(|a, b| rank(a).cmp(&rank(b)).then_with(|| name(a).cmp(&name(b))));
    json!({ "ok": true, "items": items })
}

/* ------------------------------ Bateria ------------------------------ */

/** Pontos no gráfico de capacidade (um por mês, os mais recentes). */
const MAX_HISTORY_POINTS: usize = 24;

fn decode_entities(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

/** Onde começa `<name` seguido de espaço, `>` ou `/` (não `<names`). */
fn open_tag(xml: &str, name: &str, from: usize) -> Option<usize> {
    let pat = format!("<{name}");
    let mut at = from;
    while let Some(i) = xml[at..].find(&pat) {
        let start = at + i;
        match xml[start + pat.len()..].chars().next() {
            Some(c) if c.is_whitespace() || c == '>' || c == '/' => return Some(start),
            _ => at = start + pat.len(),
        }
    }
    None
}

/** Atributos e conteúdo do próximo `<name …>…</name>` (ou `<name … />`) e onde acaba. */
fn next_element<'a>(xml: &'a str, name: &str, from: usize) -> Option<(&'a str, &'a str, usize)> {
    let start = open_tag(xml, name, from)?;
    let gt = start + xml[start..].find('>')?;
    let attrs = &xml[start + name.len() + 1..gt];
    if attrs.ends_with('/') {
        return Some((attrs.trim_end_matches('/'), "", gt + 1));
    }
    let close = format!("</{name}>");
    let end = gt + 1 + xml[gt + 1..].find(&close)?;
    Some((attrs, &xml[gt + 1..end], end + close.len()))
}

/** XML dentro do primeiro `<name>…</name>`. */
fn block<'a>(xml: &'a str, name: &str) -> &'a str {
    next_element(xml, name, 0)
        .map(|(_, inner, _)| inner)
        .unwrap_or("")
}

fn tag_text(xml: &str, name: &str) -> String {
    decode_entities(block(xml, name).trim())
}

type Fields = HashMap<String, String>;

/** Cada elemento `name`: atributos + filhos simples (`<X>texto</X>`) num só mapa. */
fn elements(xml: &str, name: &str) -> Vec<Fields> {
    let mut out = Vec::new();
    let mut at = 0;
    while let Some((attrs, inner, end)) = next_element(xml, name, at) {
        let mut fields = Fields::new();
        let mut rest = attrs;
        while let Some(eq) = rest.find("=\"") {
            let key = rest[..eq]
                .split_whitespace()
                .last()
                .unwrap_or("")
                .to_string();
            let after = &rest[eq + 2..];
            let Some(q) = after.find('"') else { break };
            if !key.is_empty() {
                fields.insert(key, decode_entities(&after[..q]));
            }
            rest = &after[q + 1..];
        }
        let mut pos = 0;
        while let Some(lt) = inner[pos..].find('<') {
            let s = pos + lt + 1;
            let tag: String = inner[s..]
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || "_.-".contains(*c))
                .collect();
            let Some(gt) = inner[s..].find('>').map(|g| s + g) else {
                break;
            };
            pos = gt + 1;
            if tag.is_empty() || inner[..gt].ends_with('/') {
                continue;
            }
            let text_end = inner[pos..]
                .find('<')
                .map(|e| pos + e)
                .unwrap_or(inner.len());
            if inner[text_end..].starts_with(&format!("</{tag}>")) {
                fields.insert(tag, decode_entities(inner[pos..text_end].trim()));
            }
        }
        out.push(fields);
        at = end;
    }
    out
}

fn to_int(v: Option<&String>) -> i64 {
    v.and_then(|s| s.trim().parse::<i64>().ok()).unwrap_or(0)
}

/** Duração ISO 8601 do relatório ("P2DT19H16M10S", "PT6H2M") em segundos. */
pub fn parse_iso_duration(value: &str) -> Option<u64> {
    let v = value.trim().strip_prefix('P')?;
    let (date, time) = v.split_once('T').unwrap_or((v, ""));
    let mut total = 0f64;
    let mut take = |part: &str, units: &[(char, f64)]| -> Option<()> {
        let mut number = String::new();
        let mut idx = 0;
        for c in part.chars() {
            if c.is_ascii_digit() || c == '.' {
                number.push(c);
            } else {
                let pos = units[idx..].iter().position(|(u, _)| *u == c)? + idx;
                total += number.parse::<f64>().ok()? * units[pos].1;
                number.clear();
                idx = pos + 1;
            }
        }
        number.is_empty().then_some(())
    };
    take(date, &[('D', 86400.0)])?;
    take(time, &[('H', 3600.0), ('M', 60.0), ('S', 1.0)])?;
    Some(total.round() as u64)
}

/** "2026-01-01T10:00:00" (hora local do relatório) em segundos. */
fn timestamp_secs(s: &str) -> Option<i64> {
    let (date, time) = s.trim().split_once('T')?;
    let mut d = date.split('-').map(|p| p.parse::<i64>().ok());
    let (y, m, day) = (d.next()??, d.next()??, d.next()??);
    let mut tm = time
        .split(':')
        .map(|p| p.get(..2).unwrap_or(p).parse::<i64>().ok());
    let (h, mi) = (tm.next()??, tm.next()??);
    let sec = tm.next().flatten().unwrap_or(0);
    Some(days_from_civil(y, m, day) * 86400 + h * 3600 + mi * 60 + sec)
}

fn is_date(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10
        && b.iter().enumerate().all(|(i, c)| {
            if i == 4 || i == 7 {
                *c == b'-'
            } else {
                c.is_ascii_digit()
            }
        })
}

/** Capacidade a partir da última troca de bateria, um ponto por mês (o último do mês). */
fn capacity_history(xml: &str) -> Vec<Value> {
    let entries = elements(block(xml, "History"), "HistoryEntry");
    let start = entries
        .iter()
        .rposition(|e| e.get("BatteryChanged").map(String::as_str) == Some("1"))
        .unwrap_or(0);
    let mut months: Vec<(String, Value)> = Vec::new();
    for e in &entries[start..] {
        let full = to_int(e.get("FullChargeCapacity"));
        let design = to_int(e.get("DesignCapacity"));
        let date: String = e
            .get("LocalEndDate")
            .or_else(|| e.get("EndDate"))
            .map(|d| d.chars().take(10).collect())
            .unwrap_or_default();
        if full == 0 || design == 0 || !is_date(&date) {
            continue;
        }
        let point = json!({ "date": date, "fullChargeMwh": full, "designMwh": design });
        let month = date[..7].to_string();
        match months.iter_mut().find(|(m, _)| *m == month) {
            Some(slot) => slot.1 = point,
            None => months.push((month, point)),
        }
    }
    let skip = months.len().saturating_sub(MAX_HISTORY_POINTS);
    months.into_iter().skip(skip).map(|(_, p)| p).collect()
}

/** Parte do tempo ativo recente passada na tomada (0–1). */
fn ac_share(xml: &str) -> Option<f64> {
    let usage = elements(xml, "UsageEntry");
    let (mut ac, mut total) = (0i64, 0i64);
    for (i, e) in usage.iter().enumerate() {
        if e.get("EntryType").map(String::as_str) != Some("Active") {
            continue;
        }
        // A distância até a próxima entrada (a Duration não é confiável).
        let start = e.get("Timestamp").and_then(|s| timestamp_secs(s));
        let end = usage
            .get(i + 1)
            .and_then(|n| n.get("Timestamp"))
            .and_then(|s| timestamp_secs(s));
        let span = match (start, end) {
            (Some(s), Some(e)) if e > s => e - s,
            _ => continue,
        };
        total += span;
        if e.get("Ac").map(String::as_str) == Some("1") {
            ac += span;
        }
    }
    (total > 0).then(|| ((ac as f64 / total as f64) * 100.0).round() / 100.0)
}

/** Converte o XML do `powercfg /batteryreport /xml` no formato da tela. */
pub fn parse_battery_xml(xml: &str) -> Result<Value, String> {
    if open_tag(xml, "BatteryReport", 0).is_none() {
        return Err(t("Relatório de bateria inválido."));
    }
    let batteries: Vec<Value> = elements(block(xml, "Batteries"), "Battery")
        .iter()
        .map(|b| {
            let s = |k: &str| b.get(k).cloned().unwrap_or_default();
            let cycles = to_int(b.get("CycleCount"));
            json!({
                "name": Some(s("Id")).filter(|v| !v.is_empty()).unwrap_or_else(|| t("Bateria")),
                "manufacturer": s("Manufacturer"),
                "chemistry": s("Chemistry"),
                "designMwh": to_int(b.get("DesignCapacity")),
                "fullChargeMwh": to_int(b.get("FullChargeCapacity")),
                "cycleCount": (cycles > 0).then_some(cycles),
            })
        })
        .filter(|b| b["designMwh"].as_i64().unwrap_or(0) > 0)
        .collect();
    let estimates = block(xml, "RuntimeEstimates");
    let runtime = |name: &str| {
        parse_iso_duration(&tag_text(block(estimates, name), "ActiveRuntime")).filter(|s| *s > 0)
    };
    let has = !batteries.is_empty();
    let scanned = tag_text(xml, "ScanTime");
    let role = tag_text(xml, "PlatformRole");
    Ok(json!({
        "ok": true,
        "hasBattery": has,
        "scannedAt": if scanned.is_empty() { crate::repair::iso(now_ms() as i64) } else { scanned },
        "platformRole": Some(role).filter(|r| !r.is_empty()),
        "history": if has { capacity_history(xml) } else { vec![] },
        "batteries": batteries,
        "runtime": { "fullChargeSec": runtime("FullChargeCapacity"), "designSec": runtime("DesignCapacity") },
        "acShare": if has { ac_share(xml) } else { None },
    }))
}

/** Planos de energia do `powercfg /list` ("GUID (Nome)", com * no ativo). */
pub fn parse_power_plans(text: &str) -> Vec<(String, String, bool)> {
    let mut out = Vec::new();
    for line in text.lines() {
        let Some(open) = line.find('(') else { continue };
        let Some(close) = line[open..].find(')').map(|c| open + c) else {
            continue;
        };
        let guid = line[..open]
            .trim_end()
            .rsplit(char::is_whitespace)
            .next()
            .unwrap_or("");
        let is_guid = guid.len() == 36
            && guid.char_indices().all(|(i, c)| {
                if [8, 13, 18, 23].contains(&i) {
                    c == '-'
                } else {
                    c.is_ascii_hexdigit()
                }
            });
        if is_guid {
            out.push((
                guid.to_lowercase(),
                line[open + 1..close].trim().to_string(),
                line[close..].contains('*'),
            ));
        }
    }
    out
}

pub(crate) fn powercfg(args: &[&str], timeout: Duration) -> String {
    let mut text = String::new();
    let mut collect = |l: &str| {
        text.push_str(l);
        text.push('\n');
    };
    run_streaming(
        &system32().join("powercfg.exe"),
        args,
        None,
        timeout,
        &mut collect,
    );
    text
}

fn on_battery() -> bool {
    use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    let mut status = SYSTEM_POWER_STATUS::default();
    // SAFETY: estrutura local.
    unsafe { GetSystemPowerStatus(&mut status) }.is_ok() && status.ACLineStatus == 0
}

fn empty_battery(ok: bool, reason: Option<String>) -> Value {
    json!({ "ok": ok, "reason": reason, "hasBattery": false, "batteries": [], "history": [] })
}

pub fn battery() -> Value {
    // Desktop: a consulta WMI basta; o relatório (mais lento) só com bateria.
    let count = WMIConnection::new()
        .ok()
        .map(|con| query(&con, "SELECT DeviceID FROM Win32_Battery").len());
    if count == Some(0) {
        return empty_battery(true, None);
    }
    let file = std::env::temp_dir().join(format!(
        "wincare-battery-{}-{}.xml",
        now_ms(),
        std::process::id()
    ));
    let path = file.to_string_lossy().into_owned();
    powercfg(
        &["/batteryreport", "/xml", "/output", &path],
        Duration::from_secs(30),
    );
    let xml = fs::read_to_string(&file);
    let _ = fs::remove_file(&file);
    let mut report = match xml
        .map_err(|e| e.to_string())
        .and_then(|x| parse_battery_xml(&x))
    {
        Ok(r) => r,
        Err(reason) => return empty_battery(false, Some(reason)),
    };
    if report["hasBattery"] == true {
        let active = parse_power_plans(&powercfg(&["/list"], Duration::from_secs(12)))
            .into_iter()
            .find(|p| p.2);
        report["onBattery"] = json!(on_battery());
        report["activePlan"] = active.map_or(
            Value::Null,
            |(guid, name, _)| json!({ "guid": guid, "name": name }),
        );
    }
    report
}

/* ------------------------------ Perfis de energia ------------------------------ */

/** Plano do Windows de cada perfil da tela (o mesmo do Electron). */
fn profile_guid(profile: &str) -> Option<&'static str> {
    Some(match profile {
        "battery" => "a1841308-3541-4fab-bc81-f71556f20b4a",
        "balanced" | "work" => "381b4222-f694-41f0-9685-ff5bb260df2e",
        "gaming" => "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c",
        _ => return None,
    })
}

fn plans_json() -> (Value, Option<String>) {
    let plans = parse_power_plans(&powercfg(&["/list"], Duration::from_secs(12)));
    let active = plans.iter().find(|p| p.2).cloned();
    let list: Vec<Value> = plans
        .into_iter()
        .map(|(guid, name, active)| json!({ "guid": guid, "name": name, "active": active }))
        .collect();
    let active_json = active.as_ref().map_or(
        Value::Null,
        |(guid, name, _)| json!({ "guid": guid, "name": name, "active": true }),
    );
    (
        json!({ "ok": true, "plans": list, "active": active_json }),
        active.map(|a| a.0),
    )
}

/**
 * Lista os planos de energia ou ativa o de um perfil ("set"). A tela manda só
 * o id do perfil; o GUID vem daqui.
 */
pub fn power_plan(action: &str, profile: &str) -> Value {
    if action == "set" {
        let Some(guid) = profile_guid(profile) else {
            return json!({ "ok": false, "reason": t("Perfil desconhecido.") });
        };
        powercfg(&["/setactive", guid], Duration::from_secs(12));
        let (_, active) = plans_json();
        // "Alto desempenho" pode não estar na lista (PCs com espera moderna):
        // cria a cópia com o mesmo GUID e tenta de novo.
        if active.as_deref() != Some(guid) && profile == "gaming" {
            powercfg(&["-duplicatescheme", guid, guid], Duration::from_secs(12));
            powercfg(&["/setactive", guid], Duration::from_secs(12));
        }
        let (mut out, active) = plans_json();
        if active.as_deref() != Some(guid) {
            out["ok"] = json!(false);
            out["reason"] = json!(t("O Windows não ativou o plano de energia."));
        }
        return out;
    }
    plans_json().0
}

/** Relatório HTML completo do Windows na pasta de dados do app, aberto no navegador. */
pub fn open_battery_report(data_dir: &Path) -> Value {
    let dir = data_dir.join("reports");
    let _ = fs::create_dir_all(&dir);
    let file = dir.join("battery-report.html");
    let _ = fs::remove_file(&file);
    let path = file.to_string_lossy().into_owned();
    powercfg(
        &["/batteryreport", "/output", &path],
        Duration::from_secs(30),
    );
    if !file.exists() {
        return json!({ "ok": false, "reason": t("O Windows não gerou o relatório.") });
    }
    if crate::winshell::shell_open(&path) {
        json!({ "ok": true, "path": path })
    } else {
        json!({ "ok": false, "reason": t("Falha ao gerar o relatório.") })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const XML: &str = r#"<?xml version="1.0"?>
<BatteryReport xmlns="http://schemas.microsoft.com/battery/2012">
  <ReportInformation><ScanTime>2026-12-09T10:00:00</ScanTime></ReportInformation>
  <SystemInformation><PlatformRole>Mobile</PlatformRole></SystemInformation>
  <Batteries>
    <Battery><Id>DELL 1234</Id><Manufacturer>SMP</Manufacturer><Chemistry>LiP</Chemistry>
      <DesignCapacity>54000</DesignCapacity><FullChargeCapacity>48600</FullChargeCapacity><CycleCount>312</CycleCount></Battery>
  </Batteries>
  <RuntimeEstimates>
    <FullChargeCapacity><ActiveRuntime>PT6H2M</ActiveRuntime></FullChargeCapacity>
    <DesignCapacity><ActiveRuntime>P0DT6H42M10S</ActiveRuntime></DesignCapacity>
  </RuntimeEstimates>
  <History>
    <HistoryEntry LocalEndDate="2025-01-10" FullChargeCapacity="50000" DesignCapacity="54000" BatteryChanged="0" />
    <HistoryEntry LocalEndDate="2026-11-02" FullChargeCapacity="49500" DesignCapacity="54000" BatteryChanged="1" />
    <HistoryEntry LocalEndDate="2026-11-20" FullChargeCapacity="49000" DesignCapacity="54000" BatteryChanged="0" />
    <HistoryEntry LocalEndDate="2026-12-05" FullChargeCapacity="48600" DesignCapacity="54000" BatteryChanged="0" />
  </History>
  <RecentUsage>
    <UsageEntry Timestamp="2026-12-09T08:00:00" EntryType="Active" Ac="1" />
    <UsageEntry Timestamp="2026-12-09T09:00:00" EntryType="Active" Ac="0" />
    <UsageEntry Timestamp="2026-12-09T09:20:00" EntryType="Suspend" Ac="0" />
  </RecentUsage>
</BatteryReport>"#;

    #[test]
    fn le_o_relatorio_da_bateria() {
        let r = parse_battery_xml(XML).unwrap();
        assert_eq!(r["hasBattery"], true);
        let b = &r["batteries"][0];
        assert_eq!(b["name"], "DELL 1234");
        assert_eq!(b["fullChargeMwh"], 48600);
        assert_eq!(b["cycleCount"], 312);
        assert_eq!(r["runtime"]["fullChargeSec"], 6 * 3600 + 120);
        assert_eq!(r["runtime"]["designSec"], 6 * 3600 + 42 * 60 + 10);
        // Da troca de bateria em diante, um ponto por mês (o último do mês).
        let dates: Vec<&str> = r["history"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| p["date"].as_str().unwrap())
            .collect();
        assert_eq!(dates, ["2026-11-20", "2026-12-05"]);
        assert_eq!(r["acShare"], 0.75);
        assert_eq!(r["platformRole"], "Mobile");
        assert_eq!(r["scannedAt"], "2026-12-09T10:00:00");
        assert!(parse_battery_xml("<html/>").is_err());
        assert_eq!(
            parse_iso_duration("P2DT19H16M10S"),
            Some(2 * 86400 + 19 * 3600 + 16 * 60 + 10)
        );
        assert_eq!(parse_iso_duration("6H"), None);
    }

    #[test]
    fn planos_de_energia() {
        let text = "Esquemas de Energia Existentes (* Ativo)\n-----\nGUID do Esquema de Energia: 381b4222-f694-41f0-9685-ff5bb260df2e  (Equilibrado) *\nGUID do Esquema de Energia: 8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c  (Alto desempenho)\n";
        let plans = parse_power_plans(text);
        assert_eq!(plans.len(), 2);
        assert_eq!(
            plans[0],
            (
                "381b4222-f694-41f0-9685-ff5bb260df2e".to_string(),
                "Equilibrado".to_string(),
                true
            )
        );
        assert!(!plans[1].2);
    }

    #[test]
    fn dispositivos() {
        assert!(describe_device("x", "Pendrive", "", "USB", "", 28, Some(false)).is_none());
        assert!(describe_device("x", "Placa", "", "Net", "", 45, None).is_none());
        let d = describe_device("PCI\\X", "", "Controlador", "Net", "  ", 28, Some(true)).unwrap();
        assert_eq!(d["name"], "Controlador");
        assert_eq!(d["category"], "Rede");
        assert_eq!(d["fix"], "driver");
        assert_eq!(d["manufacturer"], Value::Null);
        let off = describe_device("x", "Webcam", "", "Camera", "", 22, None).unwrap();
        assert_eq!(off["level"], "info");
        let unknown = describe_device("x", "", "", "", "", 999, None).unwrap();
        assert_eq!(unknown["name"], "Dispositivo desconhecido");
        assert_eq!(unknown["category"], "Sem categoria");
        assert_eq!(unknown["fix"], "reinstall");
    }

    #[test]
    fn extensoes() {
        let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        let high = assess_extension(&s(&["cookies", "storage"]), &s(&["<all_urls>"]), &[]);
        assert_eq!(high["level"], "high");
        assert_eq!(high["reasons"].as_array().unwrap().len(), 2);
        assert_eq!(
            assess_extension(&s(&["tabs", "history"]), &[], &[])["level"],
            "medium"
        );
        assert_eq!(
            assess_extension(&[], &[], &s(&["https://*/*"]))["level"],
            "medium"
        );
        assert_eq!(assess_extension(&s(&["storage"]), &[], &[])["level"], "low");
        assert!(is_profile("Profile 3") && is_profile("Default") && !is_profile("System Profile"));
        assert_eq!(
            firefox_profile_label("ab12cd.default-release"),
            "default-release"
        );
        assert_eq!(chromium_enabled(&json!({ "state": 1 })), Some(true));
        assert_eq!(
            chromium_enabled(&json!({ "state": 1, "disable_reasons": [1] })),
            Some(false)
        );
        assert_eq!(chromium_enabled(&Value::Null), None);
    }
}
