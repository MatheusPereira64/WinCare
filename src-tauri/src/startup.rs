// Programas que abrem com o Windows, como listStartup/setStartupEnabled do
// main.cjs (Electron): chaves Run (HKCU/HKLM), pasta Inicializar e os itens que o
// WinCare desativou (HKCU\Software\WinCare\DisabledStartup, mesmo formato do
// Electron, então desativar num e reativar no outro funciona).
//
// O Electron usa reg.exe, PowerShell (Get-Process, atalhos) e o ícone do
// Chromium; aqui é registro direto, a lista de processos e o ícone do Windows.
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};
use sysinfo::{ProcessesToUpdate, System};
use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WRITE};
use winreg::RegKey;

use crate::i18n::t;
use crate::winshell;

const RUN: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const RUN_WOW: &str = "Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run";
const DISABLED: &str = "Software\\WinCare\\DisabledStartup";

fn startup_dir() -> PathBuf {
    let appdata = std::env::var("APPDATA").unwrap_or_default();
    Path::new(&appdata).join("Microsoft\\Windows\\Start Menu\\Programs\\Startup")
}

/** Valores texto (REG_SZ / REG_EXPAND_SZ) de uma chave. */
fn string_values(root: &RegKey, path: &str) -> Vec<(String, String)> {
    let Ok(key) = root.open_subkey_with_flags(path, KEY_READ) else {
        return Vec::new();
    };
    key.enum_values()
        .filter_map(Result::ok)
        .filter_map(|(name, value)| {
            use winreg::enums::RegType::{REG_EXPAND_SZ, REG_SZ};
            if !matches!(value.vtype, REG_SZ | REG_EXPAND_SZ) || name.trim().is_empty() {
                return None;
            }
            let text = value.to_string();
            Some((name.trim().to_string(), text.trim().to_string()))
        })
        .collect()
}

fn item(id: String, name: &str, command: &str, location: &str, enabled: bool) -> Value {
    json!({
        "id": id,
        "name": name,
        "command": command,
        "location": location,
        "enabled": enabled,
        "requiresAdmin": location == "hklm-run",
    })
}

fn collect() -> Vec<Value> {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let mut seen = HashSet::new();
    let mut items = Vec::new();
    let mut push = |v: Value| {
        let id = v["id"].as_str().unwrap_or("").to_string();
        if !id.is_empty() && seen.insert(id) {
            items.push(v);
        }
    };
    for (root, path, location) in [
        (&hkcu, RUN, "hkcu-run"),
        (&hkcu, RUN_WOW, "hkcu-run"),
        (&hklm, RUN, "hklm-run"),
        (&hklm, RUN_WOW, "hklm-run"),
    ] {
        for (name, command) in string_values(root, path) {
            push(item(
                format!("{location}:{name}"),
                &name,
                &command,
                location,
                true,
            ));
        }
    }

    let dir = startup_dir();
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                continue;
            }
            let file = entry.file_name().to_string_lossy().to_string();
            let lower = file.to_lowercase();
            if lower == "desktop.ini" || lower == "thumbs.db" {
                continue;
            }
            let enabled = !lower.ends_with(".disabled");
            let shown = if enabled {
                file.as_str()
            } else {
                &file[..file.len() - ".disabled".len()]
            };
            let display = Path::new(shown)
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default();
            if display.is_empty() {
                continue;
            }
            push(item(
                format!("startup-folder:{file}"),
                &display,
                &dir.join(&file).to_string_lossy(),
                "startup-folder",
                enabled,
            ));
        }
    }

    for (name, saved) in string_values(&hkcu, DISABLED) {
        let (location, command) = match saved.split_once("||") {
            Some((loc, cmd)) => (loc, cmd),
            None => ("hkcu-run", saved.as_str()),
        };
        let location = match location {
            "hklm-run" | "startup-folder" => location,
            _ => "hkcu-run",
        };
        push(item(
            format!("{location}:{name}"),
            &name,
            command,
            location,
            false,
        ));
    }
    items
}

/* ------------------------------ Processos e ícones ------------------------------ */

/** "C:\…\Discord\Update.exe --processStart Discord.exe" → "Discord". */
fn exe_stem(command: &str) -> String {
    let lower = command.to_lowercase();
    if let Some(pos) = lower.find("--processstart") {
        let rest = command[pos + "--processstart".len()..]
            .trim_start()
            .trim_start_matches('"');
        if let Some(end) = rest.to_lowercase().find(".exe") {
            return rest[..end].to_string();
        }
    }
    let mut names = Vec::new();
    let bytes: Vec<char> = command.chars().collect();
    let text_lower: Vec<char> = lower.chars().collect();
    let mut i = 0;
    while i + 4 <= text_lower.len() {
        if text_lower[i..i + 4] == ['.', 'e', 'x', 'e'] {
            let mut start = i;
            while start > 0 {
                let c = bytes[start - 1];
                if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                    start -= 1;
                } else {
                    break;
                }
            }
            if start < i {
                names.push(bytes[start..i].iter().collect::<String>());
            }
            i += 4;
        } else {
            i += 1;
        }
    }
    let generic = ["update", "updater", "installer", "unins000", "setup"];
    names
        .iter()
        .rev()
        .find(|n| !generic.contains(&n.to_lowercase().as_str()))
        .or(names.last())
        .cloned()
        .unwrap_or_default()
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
        match std::env::var(name) {
            Ok(v) if !name.is_empty() => out.push_str(&v),
            _ => out.push_str(&rest[start..start + len + 2]),
        }
        rest = &rest[start + len + 2..];
    }
    out.push_str(rest);
    out
}

/** Caminhos possíveis do programa dentro do comando (para achar o ícone). */
fn icon_candidates(command: &str) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut quoted = command.split('"').skip(1).step_by(2);
    for part in quoted.by_ref() {
        let lower = part.to_lowercase();
        if lower.ends_with(".exe") || lower.ends_with(".lnk") || lower.ends_with(".msc") {
            out.push(PathBuf::from(expand_env(part)));
        }
    }
    // Sem aspas: "C:\Pasta\app.exe --arg" ou "%ProgramFiles%\app.exe".
    let first = command.trim();
    if !first.starts_with('"') {
        let lower = first.to_lowercase();
        if let Some(end) = lower.find(".exe").or_else(|| lower.find(".lnk")) {
            out.push(PathBuf::from(expand_env(&first[..end + 4])));
        }
    }
    // Update.exe --processStart App.exe: o ícone é o do App.exe ao lado (app-x.y.z\).
    if let (Some(exe), Some(update)) = (
        command
            .to_lowercase()
            .find("--processstart")
            .map(|_| exe_stem(command)),
        out.first().cloned(),
    ) {
        if let Some(dir) = update.parent() {
            if let Ok(entries) = fs::read_dir(dir) {
                let mut versions: Vec<PathBuf> = entries
                    .flatten()
                    .map(|e| e.path())
                    .filter(|p| p.is_dir())
                    .filter(|p| {
                        p.file_name()
                            .is_some_and(|n| n.to_string_lossy().to_lowercase().starts_with("app-"))
                    })
                    .collect();
                versions.sort();
                if let Some(latest) = versions.last() {
                    out.insert(0, latest.join(format!("{exe}.exe")));
                }
            }
        }
    }
    out
}

fn icon_for(item: &Value) -> Option<String> {
    let command = item["command"].as_str().unwrap_or("");
    let mut files = Vec::new();
    if item["location"] == "startup-folder" {
        files.push(PathBuf::from(command.trim_end_matches(".disabled")));
    }
    files.extend(icon_candidates(command));
    for file in files {
        let lower = file.to_string_lossy().to_lowercase();
        let target = if lower.ends_with(".lnk") {
            winshell::lnk_target(&file).filter(|t| t.exists())
        } else {
            Some(file)
        };
        if let Some(target) = target.filter(|p| p.exists()) {
            if let Some(icon) = winshell::file_icon(&target) {
                return Some(icon);
            }
        }
    }
    None
}

/** Memória e quantidade de processos de um programa aberto. */
type Usage = (u64, u32);

/**
 * Uso de um item entre os processos com o mesmo nome. Opera e Opera GX são os dois
 * "opera.exe": vale primeiro o que roda da pasta do item. `shared`: outro item da
 * lista tem o mesmo nome, então sem achar pela pasta não dá para dizer de quem é.
 */
fn usage_of(processes: &[(PathBuf, u64)], folders: &[PathBuf], shared: bool) -> Option<Usage> {
    let sum = |list: Vec<&(PathBuf, u64)>| {
        (!list.is_empty()).then(|| (list.iter().map(|p| p.1).sum(), list.len() as u32))
    };
    let lower = |p: &Path| PathBuf::from(p.to_string_lossy().to_lowercase());
    let folders: Vec<PathBuf> = folders.iter().map(|f| lower(f)).collect();
    let own = processes
        .iter()
        .filter(|(exe, _)| folders.iter().any(|f| lower(exe).starts_with(f)))
        .collect();
    sum(own).or_else(|| (!shared).then(|| sum(processes.iter().collect())).flatten())
}

/** Lista para a tela: itens + processo aberto, memória e ícone. */
pub fn list() -> Vec<Value> {
    let mut items = collect();
    let Ok(mut sys) = System::new() else {
        return items;
    };
    sys.refresh_processes(ProcessesToUpdate::All, true);
    let mut by_name: HashMap<String, Vec<(PathBuf, u64)>> = HashMap::new();
    for p in sys.processes().values() {
        let name = p.name().to_string_lossy().to_lowercase();
        let stem = name.strip_suffix(".exe").unwrap_or(&name).to_string();
        let exe = p.exe().map(Path::to_path_buf).unwrap_or_default();
        by_name.entry(stem).or_default().push((exe, p.memory()));
    }
    let mut same_name: HashMap<String, u32> = HashMap::new();
    for item in &items {
        let stem = exe_stem(item["command"].as_str().unwrap_or("")).to_lowercase();
        *same_name.entry(stem).or_default() += 1;
    }
    winshell::com_init();
    for item in &mut items {
        let command = item["command"].as_str().unwrap_or("").to_string();
        let name = item["name"].as_str().unwrap_or("").to_string();
        let stem = exe_stem(&command);
        let stem = if stem.is_empty() { name.clone() } else { stem };
        let hit = by_name
            .get(&stem.to_lowercase())
            .or_else(|| by_name.get(&name.to_lowercase()))
            .and_then(|processes| {
                let folders: Vec<PathBuf> = icon_candidates(&command)
                    .iter()
                    .filter_map(|file| file.parent().map(Path::to_path_buf))
                    .filter(|folder| !folder.as_os_str().is_empty())
                    .collect();
                let shared = same_name.get(&stem.to_lowercase()).is_some_and(|n| *n > 1);
                usage_of(processes, &folders, shared)
            });
        item["processName"] = json!(stem);
        item["running"] = json!(hit.is_some());
        item["memMb"] = json!(hit
            .map(|h| (h.0 as f64 / 1_048_576.0).round() as u64)
            .unwrap_or(0));
        item["processCount"] = json!(hit.map(|h| h.1).unwrap_or(0));
        if let Some(icon) = icon_for(item) {
            item["iconDataUrl"] = json!(icon);
        }
    }
    items
}

/* ------------------------------ Ligar / desligar ------------------------------ */

fn fail(reason: String) -> Value {
    json!({ "ok": false, "reason": reason })
}

fn set_folder_item(raw: &str, enabled: bool) -> Value {
    // Só nomes de arquivo da pasta Inicializar (nada de caminhos vindos da tela).
    if raw.is_empty() || raw.contains(['\\', '/']) || raw.contains("..") {
        return fail(t("Caminho de inicializacao invalido."));
    }
    let dir = startup_dir();
    let base = raw.strip_suffix(".disabled").unwrap_or(raw);
    let on = dir.join(base);
    let off = dir.join(format!("{base}.disabled"));
    let (from, to) = if enabled { (&off, &on) } else { (&on, &off) };
    if !from.exists() {
        return if to.exists() {
            json!({ "ok": true })
        } else {
            fail(t("Arquivo de inicializacao nao encontrado."))
        };
    }
    match fs::rename(from, to) {
        Ok(()) => json!({ "ok": true }),
        Err(e) => fail(e.to_string()),
    }
}

fn set_hkcu_item(name: &str, enabled: bool) -> Result<Value, std::io::Error> {
    if name.is_empty() || name.contains(['\\', '/']) {
        return Ok(fail(t("Nome de item invalido.")));
    }
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let (disabled, _) = hkcu.create_subkey(DISABLED)?;
    let run = hkcu.open_subkey_with_flags(RUN, KEY_READ | KEY_WRITE)?;
    if enabled {
        let Ok(saved) = disabled.get_value::<String, _>(name) else {
            return Ok(fail(t("Nao ha valor salvo para reativar este item.")));
        };
        let command = saved.split_once("||").map(|(_, c)| c).unwrap_or(&saved);
        run.set_value(name, &command.to_string())?;
        let _ = disabled.delete_value(name);
        return Ok(json!({ "ok": true }));
    }
    let Ok(current) = run.get_value::<String, _>(name) else {
        return Ok(fail(t("Item ja nao esta na inicializacao do usuario.")));
    };
    disabled.set_value(name, &format!("hkcu-run||{current}"))?;
    run.delete_value(name)?;
    Ok(json!({ "ok": true }))
}

pub fn set_enabled(id: &str, enabled: bool) -> Value {
    if let Some(raw) = id.strip_prefix("startup-folder:") {
        return set_folder_item(raw, enabled);
    }
    if id.starts_with("hklm-run:") {
        return fail(t(
            "Itens do sistema (HKLM) exigem administrador. Use Executar como admin.",
        ));
    }
    let Some(name) = id.strip_prefix("hkcu-run:") else {
        return fail(t("Tipo de item nao suportado."));
    };
    set_hkcu_item(name, enabled)
        .unwrap_or_else(|e| fail(format!("{} ({e})", t("Falha ao alterar inicializacao."))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nome_do_processo_pelo_comando() {
        assert_eq!(
            exe_stem(
                "\"C:\\Users\\x\\AppData\\Local\\Discord\\Update.exe\" --processStart Discord.exe"
            ),
            "Discord"
        );
        assert_eq!(
            exe_stem("\"C:\\Program Files\\Steam\\steam.exe\" -silent"),
            "steam"
        );
        assert_eq!(exe_stem("C:\\Tools\\setup.exe /run"), "setup");
        assert_eq!(exe_stem("rundll32 foo"), "");
    }

    #[test]
    fn memoria_separa_programas_com_o_mesmo_nome() {
        let p = |s: &str| PathBuf::from(s);
        let open = [
            (p("C:\\Apps\\Opera GX\\opera.exe"), 100),
            (p("C:\\Apps\\Opera GX\\120\\opera.exe"), 50),
        ];
        let gx = [p("c:\\apps\\opera gx")];
        let normal = [p("C:\\Apps\\Opera")];
        assert_eq!(usage_of(&open, &gx, true), Some((150, 2)));
        assert_eq!(usage_of(&open, &normal, true), None);
        // Sozinho na lista: o nome basta, mesmo rodando de outra pasta.
        assert_eq!(usage_of(&open, &normal, false), Some((150, 2)));
    }

    #[test]
    fn caminhos_do_icone() {
        std::env::set_var("WINCARE_TEST_DIR", "C:\\Apps");
        let c = icon_candidates("\"%WINCARE_TEST_DIR%\\app.exe\" --min");
        assert_eq!(c, vec![PathBuf::from("C:\\Apps\\app.exe")]);
        let c = icon_candidates("C:\\Apps\\tool.exe /background");
        assert_eq!(c, vec![PathBuf::from("C:\\Apps\\tool.exe")]);
    }

    #[test]
    fn pasta_inicializar_so_aceita_nome_de_arquivo() {
        assert_eq!(set_folder_item("..\\x.lnk", false)["ok"], false);
        assert_eq!(set_folder_item("C:\\x.lnk", false)["ok"], false);
    }
}
