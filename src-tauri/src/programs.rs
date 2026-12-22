// Programas instalados, como uninstaller.cjs (Electron) + app-usage.cjs:
// lista do registro (Uninstall), último uso (UserAssist), o desinstalador do
// próprio programa (nunca silencioso) e a procura de sobras com as mesmas
// regras conservadoras (só nome exato, pastas protegidas, pasta de outro
// programa não é sobra, backup .reg antes de apagar chave).
//
// O Electron usa PowerShell para listar, ler o UserAssist, abrir o
// desinstalador e apagar como administrador. Aqui: registro direto,
// ShellExecuteEx e, para itens de sistema, o próprio exe pedindo
// administrador (`--elevated-leftovers`), conferido por SHA-256.
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::Duration;

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ};
use winreg::RegKey;

use crate::cleaner;
use crate::i18n::t;
use crate::winshell::{self, RunResult};

const UNINSTALL_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const ELEVATED_TIMEOUT: Duration = Duration::from_secs(5 * 60);
pub const ELEVATED_ARG: &str = "--elevated-leftovers";
pub const ELEVATED_SHA_ARG: &str = "--job-sha256";

/* Nomes genéricos demais para concluir que a pasta é do programa removido. */
const GENERIC_NAMES: &[&str] = &[
    "adobe",
    "app",
    "apps",
    "application",
    "applications",
    "bin",
    "cache",
    "common",
    "common files",
    "components",
    "config",
    "data",
    "default",
    "drivers",
    "files",
    "google",
    "intel",
    "local",
    "logs",
    "microsoft",
    "mozilla",
    "nvidia",
    "packages",
    "program",
    "programs",
    "roaming",
    "setup",
    "shared",
    "software",
    "system",
    "system32",
    "temp",
    "tools",
    "uninstall",
    "update",
    "updater",
    "users",
    "windows",
    "wow6432node",
];

fn is_generic(name: &str) -> bool {
    GENERIC_NAMES.contains(&name.to_lowercase().as_str())
}

/** Componentes dos quais outros programas costumam depender. */
fn is_critical(name: &str) -> bool {
    let n = name.to_lowercase();
    n.contains("visual c++")
        || n.contains(".net ")
        || n.ends_with(".net")
        || n.contains("directx")
        || n.contains("windows sdk")
        || n.contains("windows driver")
        || n.contains("runtime")
        || n.contains("redistributable")
        || n.contains("driver")
}

fn normalize_name(value: &str) -> String {
    value
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn is_arch(token: &str) -> bool {
    matches!(
        token.to_lowercase().as_str(),
        "x64" | "x86" | "64-bit" | "32-bit"
    )
}

/** "7-Zip 23.01 (x64)" → "7-Zip": tira versão, arquitetura e parênteses com número. */
pub fn strip_version_suffix(name: &str) -> String {
    let mut text = String::new();
    let mut rest = name;
    while let Some(open) = rest.find('(') {
        let Some(len) = rest[open..].find(')') else {
            break;
        };
        let inner = &rest[open + 1..open + len];
        text.push_str(&rest[..open]);
        if is_arch(inner) || inner.chars().any(|c| c.is_ascii_digit()) {
            text.push(' ');
        } else {
            text.push_str(&rest[open..=open + len]);
        }
        rest = &rest[open + len + 1..];
    }
    text.push_str(rest);
    let mut words: Vec<&str> = text.split_whitespace().collect();
    if words.len() > 1 {
        let last = words[words.len() - 1];
        let digits = last.strip_prefix(['v', 'V']).unwrap_or(last);
        if digits.starts_with(|c: char| c.is_ascii_digit()) {
            words.pop();
        }
    }
    if words.len() > 1 && is_arch(words[words.len() - 1]) {
        words.pop();
    }
    words.join(" ")
}

fn valid_variant(v: &str) -> bool {
    v.chars().count() >= 3
        && !is_generic(v)
        && !v.contains(['\\', '/', ':', '*', '?', '"', '<', '>', '|'])
}

fn dedupe(list: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    list.into_iter()
        .map(|v| v.trim().to_string())
        .filter(|v| valid_variant(v) && seen.insert(v.clone()))
        .collect()
}

fn name_variants(name: &str) -> Vec<String> {
    let stripped = strip_version_suffix(name);
    dedupe(vec![
        name.to_string(),
        stripped.clone(),
        stripped.replace(' ', ""),
    ])
}

fn publisher_variants(publisher: &str) -> Vec<String> {
    let base = publisher.trim();
    if base.is_empty() {
        return Vec::new();
    }
    let suffixes = [
        "inc",
        "llc",
        "ltd",
        "gmbh",
        "corp",
        "corporation",
        "co",
        "company",
        "s.a",
        "sa",
        "ltda",
    ];
    let mut short = base.to_string();
    if let Some((head, last)) = base.rsplit_once(char::is_whitespace) {
        let word = last.trim_end_matches('.').to_lowercase();
        if suffixes.contains(&word.as_str()) {
            short = head.trim_end_matches([',', '.']).trim().to_string();
        }
    }
    dedupe(vec![base.to_string(), short])
}

/* ------------------------------ Caminhos protegidos ------------------------------ */

fn lower_path(p: &str) -> String {
    p.replace('/', "\\").trim_end_matches('\\').to_lowercase()
}

fn is_inside(child: &str, parent: &str) -> bool {
    child == parent || child.starts_with(&format!("{parent}\\"))
}

fn env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.is_empty())
}

/** Pastas que nunca podem ser removidas, mesmo com o nome de um programa. */
pub fn is_protected_path(target: &str) -> bool {
    let p = lower_path(target);
    let b = p.as_bytes();
    if b.len() < 4 || !b[0].is_ascii_alphabetic() || b[1] != b':' || b[2] != b'\\' {
        return true;
    }
    if p.split('\\').any(|s| s.is_empty() || s == "." || s == "..") {
        return true;
    }
    let system_drive = env("SystemDrive")
        .unwrap_or_else(|| "C:".into())
        .to_lowercase();
    if p.starts_with(&system_drive) && p.split('\\').count() - 1 < 2 {
        return true;
    }
    if let Some(windir) = env("WINDIR") {
        if is_inside(&p, &lower_path(&windir)) {
            return true;
        }
    }
    if p.contains("\\windowsapps\\") || p.ends_with("\\windowsapps") {
        return true;
    }
    let join = |base: Option<String>, rest: &str| base.map(|b| format!("{b}\\{rest}"));
    let exact = [
        env("ProgramFiles"),
        env("ProgramFiles(x86)"),
        env("ProgramW6432"),
        env("ProgramData"),
        env("USERPROFILE"),
        env("PUBLIC"),
        env("APPDATA"),
        env("LOCALAPPDATA"),
        join(env("LOCALAPPDATA"), "Programs"),
        join(env("LOCALAPPDATA"), "Temp"),
        join(env("APPDATA"), "Microsoft"),
        join(env("LOCALAPPDATA"), "Microsoft"),
        join(env("ProgramData"), "Microsoft"),
        join(env("USERPROFILE"), "AppData"),
        join(env("USERPROFILE"), "Desktop"),
        join(env("USERPROFILE"), "Documents"),
        join(env("USERPROFILE"), "Downloads"),
        Some(format!("{system_drive}\\users")),
    ];
    if exact.iter().flatten().any(|e| lower_path(e) == p) {
        return true;
    }
    for root in [env("ProgramFiles"), env("ProgramFiles(x86)")]
        .into_iter()
        .flatten()
    {
        let root = lower_path(&root);
        if is_inside(&p, &format!("{root}\\common files"))
            || is_inside(&p, &format!("{root}\\windows defender"))
        {
            return true;
        }
    }
    false
}

/** Chaves nunca removidas: raízes e árvores do Windows/Microsoft. */
pub fn is_protected_registry_key(key: &str) -> bool {
    let k = key.trim_end_matches('\\').to_lowercase();
    let rest = k
        .strip_prefix("hkcu\\software\\")
        .or_else(|| k.strip_prefix("hklm\\software\\"));
    let Some(rest) = rest else { return true };
    let rest = rest.strip_prefix("wow6432node\\").unwrap_or(rest);
    let segments: Vec<&str> = rest.split('\\').collect();
    if segments.iter().any(|s| s.is_empty() || *s == "..") {
        return true;
    }
    if k.contains("\\microsoft\\windows\\currentversion\\uninstall\\") {
        return false;
    }
    if segments.len() == 1 && is_generic(segments[0]) {
        return true;
    }
    matches!(segments[0], "microsoft" | "classes" | "policies")
}

/* ------------------------------ Lista ------------------------------ */

#[derive(Clone)]
struct Program {
    id: String,
    name: String,
    publisher: String,
    version: String,
    install_date: Option<String>,
    size_bytes: u64,
    install_location: String,
    scope: &'static str,
    display_icon: String,
    uninstall_string: String,
}

static PROGRAMS: Mutex<Option<HashMap<String, Program>>> = Mutex::new(None);

struct LeftoverScan {
    program: String,
    items: HashMap<String, Leftover>,
}

#[derive(Clone)]
struct Leftover {
    kind: &'static str,
    path: String,
    requires_admin: bool,
    size_bytes: u64,
}

static LEFTOVERS: Mutex<Option<LeftoverScan>> = Mutex::new(None);

fn open_key(full: &str) -> Option<RegKey> {
    let (root, path) = full.split_once('\\')?;
    let hive = match root.to_uppercase().as_str() {
        "HKCU" => RegKey::predef(HKEY_CURRENT_USER),
        "HKLM" => RegKey::predef(HKEY_LOCAL_MACHINE),
        _ => return None,
    };
    hive.open_subkey_with_flags(path, KEY_READ).ok()
}

fn registry_key_exists(full: &str) -> bool {
    open_key(full).is_some()
}

fn read_programs() -> Vec<Program> {
    let roots = [
        (
            "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
            "machine",
        ),
        (
            "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
            "machine",
        ),
        (
            "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
            "user",
        ),
    ];
    let mut seen = HashSet::new();
    let mut list = Vec::new();
    for (root, scope) in roots {
        let Some(key) = open_key(root) else { continue };
        for sub in key.enum_keys().filter_map(Result::ok) {
            let Ok(k) = key.open_subkey_with_flags(&sub, KEY_READ) else {
                continue;
            };
            let text = |n: &str| {
                k.get_value::<String, _>(n)
                    .unwrap_or_default()
                    .trim()
                    .to_string()
            };
            let name = text("DisplayName");
            let uninstall = text("UninstallString");
            if name.is_empty() || uninstall.is_empty() {
                continue;
            }
            if k.get_value::<u32, _>("SystemComponent").unwrap_or(0) == 1
                || !text("ParentKeyName").is_empty()
            {
                continue;
            }
            let release = text("ReleaseType");
            if release.contains("Update") || release.contains("Hotfix") {
                continue;
            }
            let version = text("DisplayVersion");
            if !seen.insert(format!("{name}|{version}").to_lowercase()) {
                continue;
            }
            let date = text("InstallDate");
            let install_date = (date.len() == 8 && date.chars().all(|c| c.is_ascii_digit()))
                .then(|| format!("{}-{}-{}", &date[..4], &date[4..6], &date[6..]));
            list.push(Program {
                id: format!("{root}\\{sub}"),
                name,
                publisher: text("Publisher"),
                version,
                install_date,
                size_bytes: u64::from(k.get_value::<u32, _>("EstimatedSize").unwrap_or(0)) * 1024,
                install_location: text("InstallLocation"),
                scope,
                display_icon: text("DisplayIcon"),
                uninstall_string: uninstall,
            });
        }
    }
    list
}

/* ------------------------------ Último uso (UserAssist) ------------------------------ */

fn rot13(text: &str) -> String {
    text.chars()
        .map(|c| match c {
            'a'..='z' => (((c as u8 - b'a') + 13) % 26 + b'a') as char,
            'A'..='Z' => (((c as u8 - b'A') + 13) % 26 + b'A') as char,
            _ => c,
        })
        .collect()
}

/** "{6D80…}\Foo\foo.exe" → "c:\program files\foo\foo.exe". */
fn expand_known_folder(raw: &str) -> String {
    let lower = raw.to_lowercase();
    if lower.len() < 38 || !lower.starts_with('{') || lower.as_bytes()[37] != b'}' {
        return lower;
    }
    let (guid, rest) = lower.split_at(38);
    let windir = env("WINDIR");
    let base = match guid {
        "{6d809377-6af0-444b-8957-a3773f02200e}" => env("ProgramFiles"),
        "{7c5a40ef-a0fb-4bfc-874a-c0f2e0b9fa8e}" => env("ProgramFiles(x86)"),
        "{f38bf404-1d43-42f2-9305-67de0b28fc23}" => windir,
        "{1ac14e77-02e7-4e5d-b744-2eb1ae5198b7}" => windir.map(|w| format!("{w}\\System32")),
        "{d65231b0-b2f1-4857-a4ce-a8e7c6ea7d27}" => windir.map(|w| format!("{w}\\SysWOW64")),
        "{a77f5d77-2e2b-44c3-a6a2-aba601054a51}" => {
            env("APPDATA").map(|a| format!("{a}\\Microsoft\\Windows\\Start Menu\\Programs"))
        }
        _ => None,
    };
    match base {
        Some(base) => format!("{base}{rest}").to_lowercase(),
        None => lower,
    }
}

/** (caminho expandido em minúsculas, último uso em ms) do usuário atual. */
fn usage_entries() -> Vec<(String, u64)> {
    let mut out = Vec::new();
    let Some(root) =
        open_key("HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\UserAssist")
    else {
        return out;
    };
    for guid in root.enum_keys().filter_map(Result::ok) {
        let Ok(count) = root.open_subkey_with_flags(format!("{guid}\\Count"), KEY_READ) else {
            continue;
        };
        for (name, value) in count.enum_values().filter_map(Result::ok) {
            if value.bytes.len() < 68 {
                continue;
            }
            let ft = i64::from_le_bytes(value.bytes[60..68].try_into().unwrap_or([0; 8]));
            let ms = ft / 10_000 - 11_644_473_600_000;
            if ft > 0 && ms > 0 {
                out.push((expand_known_folder(&rot13(&name)), ms as u64));
            }
        }
    }
    out
}

fn loose_name(text: &str) -> String {
    let mut s = text.to_lowercase();
    while let (Some(a), Some(b)) = (s.find('('), s.find(')')) {
        if b < a {
            break;
        }
        s.replace_range(a..=b, " ");
    }
    for arch in ["x64", "x86", "64-bit", "32-bit"] {
        s = s.replace(arch, " ");
    }
    s.split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn last_used(program: &Program, entries: &[(String, u64)]) -> Option<u64> {
    let location = program.install_location.to_lowercase();
    let location = location.trim_end_matches('\\');
    let name = loose_name(&program.name);
    entries
        .iter()
        .filter(|(p, _)| {
            let inside = location.len() > 3 && p.starts_with(&format!("{location}\\"));
            let shortcut = p.ends_with(".lnk")
                && name.len() >= 3
                && Path::new(p)
                    .file_stem()
                    .is_some_and(|s| loose_name(&s.to_string_lossy()) == name);
            inside || shortcut
        })
        .map(|(_, t)| *t)
        .max()
}

fn icon_of(display_icon: &str) -> Option<String> {
    let mut path = display_icon.trim().trim_matches('"').to_string();
    if let Some((head, tail)) = path.rsplit_once(',') {
        if tail
            .trim_start_matches('-')
            .chars()
            .all(|c| c.is_ascii_digit())
            && !tail.is_empty()
        {
            path = head.to_string();
        }
    }
    let path = path.trim_matches('"');
    let lower = path.to_lowercase();
    if !(lower.ends_with(".exe") || lower.ends_with(".ico") || lower.ends_with(".dll")) {
        return None;
    }
    winshell::file_icon(Path::new(path))
}

/** "{12345678-ABCD-EF01-…}" → nome do produto no registro do Windows Installer. */
fn packed_product_code(guid: &str) -> Option<String> {
    let hex: Vec<char> = guid
        .trim_matches(|c| c == '{' || c == '}')
        .chars()
        .filter(|c| *c != '-')
        .collect();
    if guid.len() != 38 || hex.len() != 32 || !hex.iter().all(char::is_ascii_hexdigit) {
        return None;
    }
    let mut out = String::with_capacity(32);
    let mut at = 0;
    for size in [8, 4, 4, 2, 2, 2, 2, 2, 2, 2, 2] {
        out.extend(hex[at..at + size].iter().rev());
        at += size;
    }
    Some(out.to_uppercase())
}

/** Programas do Windows Installer guardam o ícone no cadastro do produto. */
fn installer_icon(program: &Program) -> Option<String> {
    let code = packed_product_code(program.id.rsplit('\\').next()?)?;
    [
        format!("HKLM\\SOFTWARE\\Classes\\Installer\\Products\\{code}"),
        format!("HKCU\\Software\\Microsoft\\Installer\\Products\\{code}"),
    ]
    .iter()
    .filter_map(|key| open_key(key)?.get_value::<String, _>("ProductIcon").ok())
    .find_map(|icon| icon_of(&icon))
}

/** Exe da pasta de instalação com o nome do programa ("Foo 2.1" → foo.exe). */
fn main_exe(program: &Program) -> Option<PathBuf> {
    let folder = Path::new(&program.install_location);
    if program.install_location.len() <= 3 || !folder.is_absolute() {
        return None;
    }
    let name = loose_name(&program.name).replace(' ', "");
    std::fs::read_dir(folder)
        .ok()?
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x.eq_ignore_ascii_case("exe")))
        .filter_map(|p| {
            let stem = loose_name(&p.file_stem()?.to_string_lossy()).replace(' ', "");
            (stem.len() >= 3 && name.contains(&stem)).then_some((stem.len(), p))
        })
        .max_by_key(|(len, _)| *len)
        .map(|(_, p)| p)
}

fn program_icon(program: &Program) -> Option<String> {
    icon_of(&program.display_icon)
        .or_else(|| installer_icon(program))
        .or_else(|| winshell::file_icon(&main_exe(program)?))
}

pub fn list() -> Value {
    let programs = read_programs();
    let usage = usage_entries();
    winshell::com_init();
    let mut items: Vec<Value> = programs
        .iter()
        .map(|p| {
            json!({
                "id": p.id,
                "name": p.name,
                "publisher": p.publisher,
                "version": p.version,
                "installDate": p.install_date,
                "sizeBytes": p.size_bytes,
                "installLocation": p.install_location,
                "scope": p.scope,
                "critical": is_critical(&p.name),
                "icon": program_icon(p),
                "lastUsedAt": last_used(p, &usage),
            })
        })
        .collect();
    items.sort_by_key(|v| v["name"].as_str().unwrap_or("").to_lowercase());
    *PROGRAMS.lock().unwrap() = Some(programs.into_iter().map(|p| (p.id.clone(), p)).collect());
    json!({ "ok": true, "items": items })
}

fn program(id: &str) -> Option<Program> {
    PROGRAMS.lock().unwrap().as_ref()?.get(id).cloned()
}

/* ------------------------------ Desinstalar ------------------------------ */

/** Separa executável e argumentos de um UninstallString. */
pub fn parse_command_line(raw: &str) -> Option<(String, String)> {
    let value = raw.trim();
    if value.is_empty() {
        return None;
    }
    if let Some(rest) = value.strip_prefix('"') {
        let end = rest.find('"').filter(|&e| e > 0)?;
        return Some((rest[..end].to_string(), rest[end + 1..].trim().to_string()));
    }
    let lower = value.to_lowercase();
    for ext in [".exe", ".cmd", ".bat", ".com"] {
        if let Some(pos) = lower.find(ext) {
            let end = pos + ext.len();
            if end == value.len() || value[end..].starts_with(char::is_whitespace) {
                return Some((value[..end].to_string(), value[end..].trim().to_string()));
            }
        }
    }
    let (file, args) = value.split_once(char::is_whitespace).unwrap_or((value, ""));
    Some((file.to_string(), args.trim().to_string()))
}

fn expand_env(value: &str) -> String {
    let mut out = String::new();
    let mut rest = value;
    while let Some(start) = rest.find('%') {
        let Some(len) = rest[start + 1..].find('%') else {
            break;
        };
        let name = &rest[start + 1..start + 1 + len];
        out.push_str(&rest[..start]);
        match env(name) {
            Some(v) => out.push_str(&v),
            None => out.push_str(&rest[start..start + len + 2]),
        }
        rest = &rest[start + len + 2..];
    }
    out.push_str(rest);
    out
}

fn uninstaller(p: &Program) -> Option<(String, String)> {
    parse_command_line(&p.uninstall_string).map(|(file, args)| (expand_env(&file), args))
}

fn uninstaller_missing(command: &Option<(String, String)>) -> bool {
    match command {
        None => true,
        Some((file, _)) => file.contains(['\\', '/']) && !Path::new(file).exists(),
    }
}

/** Abre o desinstalador do próprio programa e espera. Nunca em modo silencioso. */
pub fn uninstall(id: &str) -> Value {
    let Some(p) = program(id) else {
        return json!({ "ok": false, "reason": "not-found" });
    };
    let command = uninstaller(&p);
    let Some((file, args)) = command.clone() else {
        return json!({ "ok": false, "reason": "no-uninstaller" });
    };
    if uninstaller_missing(&command) {
        return json!({ "ok": false, "reason": "uninstaller-missing" });
    }
    let elevate = p.scope == "machine" && !winshell::is_admin();
    let mut out = match winshell::run_and_wait(&file, &args, elevate, UNINSTALL_TIMEOUT) {
        RunResult::Exited(code) => json!({ "ok": true, "exitCode": code }),
        RunResult::Cancelled => json!({
            "ok": false,
            "reason": "cancelled",
            "message": t("Permissão de administrador negada ou cancelada."),
        }),
        RunResult::TimedOut => json!({ "ok": true, "exitCode": null }),
        RunResult::Failed(message) => {
            json!({ "ok": false, "reason": "failed", "message": message })
        }
    };
    out["stillInstalled"] = json!(registry_key_exists(&p.id));
    out["programName"] = json!(p.name);
    out["sizeBytes"] = json!(p.size_bytes);
    out
}

/* ------------------------------ Sobras ------------------------------ */

struct Candidate {
    path: String,
    requires_admin: bool,
    reason: String,
}

fn is_admin_folder(folder: &str) -> bool {
    let p = lower_path(folder);
    ![env("LOCALAPPDATA"), env("APPDATA"), env("USERPROFILE")]
        .into_iter()
        .flatten()
        .any(|root| is_inside(&p, &lower_path(&root)))
}

/** Só correspondência exata de nome (ou Fabricante\Nome). */
fn leftover_candidates(p: &Program) -> (Vec<Candidate>, Vec<Candidate>) {
    let names = name_variants(&p.name);
    let publishers = publisher_variants(&p.publisher);
    let mut folders: Vec<Candidate> = Vec::new();
    let mut keys: Vec<Candidate> = Vec::new();
    let push = |list: &mut Vec<Candidate>, path: String, admin: bool, reason: String| {
        let lower = path.to_lowercase();
        if let Some(existing) = list.iter_mut().find(|c| c.path.to_lowercase() == lower) {
            existing.requires_admin = admin;
            existing.reason = reason;
        } else {
            list.push(Candidate {
                path,
                requires_admin: admin,
                reason,
            });
        }
    };
    let join = |base: Option<String>, rest: &str| base.map(|b| format!("{b}\\{rest}"));
    let roots = [
        (env("ProgramFiles"), true),
        (env("ProgramFiles(x86)"), true),
        (env("ProgramData"), true),
        (env("LOCALAPPDATA"), false),
        (env("APPDATA"), false),
        (join(env("LOCALAPPDATA"), "Programs"), false),
        (
            join(env("APPDATA"), "Microsoft\\Windows\\Start Menu\\Programs"),
            false,
        ),
        (
            join(
                env("ProgramData"),
                "Microsoft\\Windows\\Start Menu\\Programs",
            ),
            true,
        ),
    ];
    for (base, admin) in roots {
        let Some(base) = base else { continue };
        for name in &names {
            push(
                &mut folders,
                format!("{base}\\{name}"),
                admin,
                t("Pasta com o nome do programa"),
            );
            for publisher in &publishers {
                push(
                    &mut folders,
                    format!("{base}\\{publisher}\\{name}"),
                    admin,
                    t("Pasta do fabricante"),
                );
            }
        }
    }
    if !p.install_location.is_empty() {
        let location = p
            .install_location
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_string();
        let base = normalize_name(location.rsplit('\\').next().unwrap_or(""));
        let matches = names.iter().any(|n| {
            let norm = normalize_name(n);
            base.chars().count() >= 3 && (base.contains(&norm) || norm.contains(&base))
        });
        if matches {
            let admin = is_admin_folder(&location);
            push(
                &mut folders,
                location,
                admin,
                t("Pasta de instalação informada pelo programa"),
            );
        }
    }
    for hive in [
        "HKCU\\Software",
        "HKLM\\Software",
        "HKLM\\Software\\WOW6432Node",
    ] {
        let admin = hive.starts_with("HKLM");
        for name in &names {
            push(
                &mut keys,
                format!("{hive}\\{name}"),
                admin,
                t("Configurações do programa"),
            );
            for publisher in &publishers {
                push(
                    &mut keys,
                    format!("{hive}\\{publisher}\\{name}"),
                    admin,
                    t("Configurações do programa"),
                );
            }
        }
    }
    (folders, keys)
}

/** Pasta compartilhada com outro programa ainda instalado não é sobra. */
fn used_by_other(folder: &str, p: &Program, others: &[Program]) -> bool {
    let path = lower_path(folder);
    let base = normalize_name(path.rsplit('\\').next().unwrap_or(""));
    others.iter().any(|o| {
        if o.id == p.id {
            return false;
        }
        if normalize_name(&strip_version_suffix(&o.name)) == base {
            return true;
        }
        if o.install_location.is_empty() {
            return false;
        }
        let location = lower_path(&o.install_location);
        is_inside(&location, &path) || is_inside(&path, &location)
    })
}

/** Só procura sobras depois que o programa saiu do registro (ou o desinstalador sumiu). */
pub fn scan_leftovers(id: &str) -> Value {
    let Some(p) = program(id) else {
        return json!({ "ok": false, "reason": "not-found", "items": [] });
    };
    let key_exists = registry_key_exists(&p.id);
    if key_exists && !uninstaller_missing(&uninstaller(&p)) {
        return json!({ "ok": false, "reason": "still-installed", "items": [] });
    }
    let others: Vec<Program> = PROGRAMS
        .lock()
        .unwrap()
        .as_ref()
        .map(|m| m.values().cloned().collect())
        .unwrap_or_default();
    let (folders, keys) = leftover_candidates(&p);
    let mut items = Vec::new();
    let mut found = HashMap::new();
    let mut add = |kind: &'static str, c: &Candidate, size: u64, files: u64| {
        let id = format!("lo-{}", found.len() + 1);
        items.push(json!({
            "id": id,
            "kind": kind,
            "path": c.path,
            "requiresAdmin": c.requires_admin,
            "reason": c.reason,
            "sizeBytes": size,
            "fileCount": files,
        }));
        found.insert(
            id,
            Leftover {
                kind,
                path: c.path.clone(),
                requires_admin: c.requires_admin,
                size_bytes: size,
            },
        );
    };
    for folder in &folders {
        if is_protected_path(&folder.path)
            || !Path::new(&folder.path).exists()
            || used_by_other(&folder.path, &p, &others)
        {
            continue;
        }
        let m = cleaner::measure(&[PathBuf::from(&folder.path)], 0);
        add("folder", folder, m.size, m.files);
    }
    for key in &keys {
        if !is_protected_registry_key(&key.path) && registry_key_exists(&key.path) {
            add("registry", key, 0, 0);
        }
    }
    if key_exists {
        let orphan = Candidate {
            path: p.id.clone(),
            requires_admin: p.id.starts_with("HKLM"),
            reason: t("Entrada órfã na lista de programas"),
        };
        add("registry", &orphan, 0, 0);
    }
    *LEFTOVERS.lock().unwrap() = Some(LeftoverScan {
        program: p.name.clone(),
        items: found,
    });
    json!({ "ok": true, "items": items })
}

/** Backup .reg e remoção da chave. Erro em texto para a tela. */
fn delete_key(key: &str, backup: &Path) -> Result<(), String> {
    if is_protected_registry_key(key) {
        return Err(t("Chave protegida"));
    }
    let exported = Command::new("reg.exe")
        .args(["export", key])
        .arg(backup)
        .arg("/y")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    if !exported {
        return Err("Backup do registro falhou".into());
    }
    let (root, path) = key
        .split_once('\\')
        .ok_or_else(|| t("Falha ao remover a chave"))?;
    let hive = if root.eq_ignore_ascii_case("HKLM") {
        RegKey::predef(HKEY_LOCAL_MACHINE)
    } else {
        RegKey::predef(HKEY_CURRENT_USER)
    };
    hive.delete_subkey_all(path)
        .map_err(|e| format!("{} ({e})", t("Falha ao remover a chave")))
}

/** Pasta de sistema (já como administrador): apagada de vez, como no Electron. */
fn delete_folder(path: &str) -> Result<(), String> {
    if is_protected_path(path) {
        return Err(t("Pasta protegida"));
    }
    fs::remove_dir_all(path).map_err(|e| e.to_string())
}

fn stamp() -> String {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis().to_string())
        .unwrap_or_default()
}

/** Pasta do usuário → Lixeira; de sistema → como administrador; chave → backup .reg antes. */
pub fn remove_leftovers(ids: &[String], data_dir: &Path) -> Value {
    let guard = LEFTOVERS.lock().unwrap();
    let Some(scan) = guard.as_ref() else {
        return json!({ "ok": true, "removed": 0, "freedBytes": 0, "failed": [], "backupDir": null });
    };
    let selected: Vec<Leftover> = ids
        .iter()
        .filter_map(|id| scan.items.get(id).cloned())
        .collect();
    let program_name = scan.program.clone();
    drop(guard);

    let backups = data_dir.join("registry-backups");
    let _ = fs::create_dir_all(&backups);
    let stamp = stamp();
    let admin = winshell::is_admin();
    let (mut removed, mut freed) = (0u64, 0u64);
    let mut failed: Vec<Value> = Vec::new();
    let mut elevated: Vec<Value> = Vec::new();
    for (index, item) in selected.iter().enumerate() {
        let backup = backups.join(format!("{stamp}-{}.reg", index + 1));
        if item.requires_admin && !admin {
            elevated.push(json!({
                "kind": item.kind,
                "path": item.path,
                "backup": backup.to_string_lossy(),
            }));
            continue;
        }
        let result = if item.kind == "folder" {
            if is_protected_path(&item.path) {
                Err(t("Pasta protegida"))
            } else if item.requires_admin {
                delete_folder(&item.path)
            } else {
                winshell::trash(Path::new(&item.path))
            }
        } else {
            delete_key(&item.path, &backup)
        };
        match result {
            Ok(()) => {
                removed += 1;
                freed += item.size_bytes;
            }
            Err(reason) => failed.push(json!({ "path": item.path, "reason": reason })),
        }
    }

    if !elevated.is_empty() {
        match run_elevated(&elevated) {
            Some(out) => {
                let done: HashSet<String> = out["done"]
                    .as_array()
                    .map(|a| {
                        a.iter()
                            .filter_map(|v| v.as_str().map(str::to_string))
                            .collect()
                    })
                    .unwrap_or_default();
                removed += done.len() as u64;
                freed += selected
                    .iter()
                    .filter(|i| i.kind == "folder" && done.contains(&i.path))
                    .map(|i| i.size_bytes)
                    .sum::<u64>();
                if let Some(list) = out["fail"].as_array() {
                    failed.extend(list.iter().cloned());
                }
            }
            None => failed.push(json!({
                "path": t("Itens de sistema"),
                "reason": t("Permissão de administrador negada ou cancelada."),
            })),
        }
    }
    let has_registry = selected.iter().any(|i| i.kind == "registry");
    json!({
        "ok": failed.is_empty(),
        "removed": removed,
        "freedBytes": freed,
        "failed": failed,
        "backupDir": has_registry.then(|| backups.to_string_lossy().to_string()),
        "programName": program_name,
    })
}

/* ------------------------------ Como administrador ------------------------------ */

/**
 * Abre este exe como administrador só para apagar os itens de sistema. A lista
 * vai num arquivo e o SHA-256 dela na linha de comando (que ninguém troca
 * depois de aberto), então o processo elevado só aceita exatamente esta lista;
 * e confere de novo as pastas/chaves protegidas.
 */
fn run_elevated(items: &[Value]) -> Option<Value> {
    let exe = std::env::current_exe().ok()?;
    let job = std::env::temp_dir().join(format!("wincare-tauri-leftovers-{}.json", stamp()));
    let body = serde_json::to_vec(&json!({ "items": items })).ok()?;
    fs::write(&job, &body).ok()?;
    let sha = hex(&Sha256::digest(&body));
    let args = format!(
        "{ELEVATED_ARG}=\"{}\" {ELEVATED_SHA_ARG}={sha}",
        job.display()
    );
    let result = winshell::run_and_wait(&exe.to_string_lossy(), &args, true, ELEVATED_TIMEOUT);
    let out_file = job.with_extension("out.json");
    let out = match result {
        RunResult::Exited(_) => fs::read(&out_file)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok()),
        _ => None,
    };
    let _ = fs::remove_file(&job);
    let _ = fs::remove_file(&out_file);
    out
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/** Modo `--elevated-leftovers`: roda como administrador, sem janela. */
pub fn run_elevated_job(args: &[String]) -> Option<i32> {
    let prefix = format!("{ELEVATED_ARG}=");
    let job = args.iter().find_map(|a| a.strip_prefix(&prefix))?;
    let sha_prefix = format!("{ELEVATED_SHA_ARG}=");
    let expected = args
        .iter()
        .find_map(|a| a.strip_prefix(&sha_prefix))
        .unwrap_or("");
    let job = PathBuf::from(job.trim_matches('"'));
    let Ok(body) = fs::read(&job) else {
        return Some(1);
    };
    if expected.len() != 64 || hex(&Sha256::digest(&body)) != expected.to_lowercase() {
        return Some(1);
    }
    let Ok(parsed) = serde_json::from_slice::<Value>(&body) else {
        return Some(1);
    };
    let mut done = Vec::new();
    let mut fail = Vec::new();
    for item in parsed["items"].as_array().into_iter().flatten() {
        let path = item["path"].as_str().unwrap_or("");
        let result = match item["kind"].as_str() {
            Some("folder") => delete_folder(path),
            Some("registry") => delete_key(path, Path::new(item["backup"].as_str().unwrap_or(""))),
            _ => Err(t("Falha")),
        };
        match result {
            Ok(()) => done.push(json!(path)),
            Err(reason) => fail.push(json!({ "path": path, "reason": reason })),
        }
    }
    let out = json!({ "ok": true, "done": done, "fail": fail });
    let _ = fs::write(job.with_extension("out.json"), out.to_string());
    Some(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nomes_sem_versao() {
        assert_eq!(strip_version_suffix("7-Zip 23.01 (x64)"), "7-Zip");
        assert_eq!(strip_version_suffix("Notepad++ (64-bit x64)"), "Notepad++");
        assert_eq!(
            strip_version_suffix("Mozilla Firefox (x64 pt-BR)"),
            "Mozilla Firefox"
        );
        assert_eq!(strip_version_suffix("VLC media player"), "VLC media player");
        assert_eq!(strip_version_suffix("Python 3.12.1 (64-bit)"), "Python");
        assert_eq!(
            name_variants("7-Zip 23.01 (x64)"),
            vec!["7-Zip 23.01 (x64)", "7-Zip"]
        );
        assert_eq!(
            publisher_variants("Valve Corp."),
            vec!["Valve Corp.", "Valve"]
        );
        assert_eq!(publisher_variants("Igor Pavlov"), vec!["Igor Pavlov"]);
        assert!(name_variants("App").is_empty());
    }

    #[test]
    fn pastas_e_chaves_protegidas() {
        let windir = env("WINDIR").unwrap_or_else(|| "C:\\Windows".into());
        assert!(is_protected_path(&format!("{windir}\\System32\\x")));
        assert!(is_protected_path("C:\\"));
        assert!(is_protected_path("C:\\Pasta"));
        assert!(is_protected_path("relativo\\x"));
        assert!(is_protected_path("C:\\Apps\\..\\Windows"));
        if let Some(pf) = env("ProgramFiles") {
            assert!(is_protected_path(&pf));
            assert!(is_protected_path(&format!("{pf}\\Common Files\\X")));
            assert!(!is_protected_path(&format!("{pf}\\7-Zip")));
        }
        assert!(is_protected_registry_key(
            "HKCU\\Software\\Microsoft\\Office"
        ));
        assert!(is_protected_registry_key("HKLM\\Software\\Classes\\x"));
        assert!(is_protected_registry_key("HKCU\\Software\\Google"));
        assert!(is_protected_registry_key("HKCU\\System\\X"));
        assert!(!is_protected_registry_key("HKCU\\Software\\7-Zip"));
        assert!(!is_protected_registry_key(
            "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\7-Zip"
        ));
    }

    #[test]
    fn linha_do_desinstalador() {
        assert_eq!(
            parse_command_line("\"C:\\Program Files\\7-Zip\\Uninstall.exe\" /S"),
            Some((
                "C:\\Program Files\\7-Zip\\Uninstall.exe".into(),
                "/S".into()
            ))
        );
        assert_eq!(
            parse_command_line("MsiExec.exe /X{1234}"),
            Some(("MsiExec.exe".into(), "/X{1234}".into()))
        );
        assert_eq!(
            parse_command_line("C:\\Program Files\\App\\unins000.exe /x"),
            Some(("C:\\Program Files\\App\\unins000.exe".into(), "/x".into()))
        );
    }

    #[test]
    fn codigo_do_windows_installer() {
        assert_eq!(
            packed_product_code("{12345678-ABCD-EF01-2345-6789abcdef01}").as_deref(),
            Some("87654321DCBA10FE32547698BADCFE10")
        );
        assert_eq!(packed_product_code("Discord"), None);
        assert_eq!(
            packed_product_code("{não-é-um-código-de-produto-do-windows}"),
            None
        );
    }

    #[test]
    fn ultimo_uso() {
        assert_eq!(rot13("Pbqr.rkr"), "Code.exe");
        let p = Program {
            id: "x".into(),
            name: "7-Zip 23.01 (x64)".into(),
            publisher: String::new(),
            version: String::new(),
            install_date: None,
            size_bytes: 0,
            install_location: "C:\\Program Files\\7-Zip\\".into(),
            scope: "machine",
            display_icon: String::new(),
            uninstall_string: String::new(),
        };
        let entries = vec![
            ("c:\\program files\\7-zip\\7zfm.exe".to_string(), 100),
            ("c:\\outro\\7zfm.exe".to_string(), 900),
            (
                "c:\\users\\x\\start menu\\7-zip 23.01 (x64).lnk".to_string(),
                50,
            ),
        ];
        assert_eq!(last_used(&p, &entries), Some(100));
    }
}
