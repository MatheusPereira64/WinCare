// Ferramentas da tela Limpeza e "abrir ferramenta do Windows".
//
// No Electron, o catálogo (src/lib/wincare/tools.ts) manda a linha de comando
// inteira e o processo principal roda no cmd.exe (PowerShell na maioria). Aqui
// a linha só serve para saber QUAL ferramenta do catálogo é: ela é comparada
// com o texto exato do tools.ts (embutido no exe na compilação) e a ferramenta
// roda em Rust. Linha que não é do catálogo não roda.
//
// Também aqui: "Otimizar memória" (memory-optimizer.cjs (Electron)) sem
// PowerShell nem C# compilado na hora.
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Value};
use sysinfo::{ProcessesToUpdate, System};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{CloseHandle, HANDLE, LUID};
use windows::Win32::Security::{
    AdjustTokenPrivileges, LookupPrivilegeValueW, LUID_AND_ATTRIBUTES, SE_PRIVILEGE_ENABLED,
    TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES, TOKEN_QUERY,
};
use windows::Win32::System::ProcessStatus::K32EmptyWorkingSet;
use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
use windows::Win32::System::Threading::{
    GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_INFORMATION,
    PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_QUOTA,
};

use crate::cleaner;
use crate::i18n::{fmt_num, t, tf};
use crate::repair;
use crate::winshell::{self, RunResult};

/** O catálogo da interface, para reconhecer a linha de comando de cada ferramenta. */
const TOOLS_TS: &str = include_str!("../../src/lib/wincare/tools.ts");

/** Ferramentas que já rodam em Rust (ids do tools.ts). */
const NATIVE_TOOLS: &[&str] = &["temp", "prefetch", "icon-cache"];

pub const ELEVATED_TOOL_ARG: &str = "--elevated-tool";
pub const RESULT_FILE_ARG: &str = "--result-file";
const OUTPUT_FILE_ARG: &str = "--output-file";
const RESTORE_DESCRIPTION_ARG: &str = "--restore-description";

/** Texto de uma string JS entre aspas (duplas ou simples) a partir de `s` (com escapes). */
fn js_string(s: &str) -> Option<String> {
    let mut chars = s.trim_start().chars();
    let quote = chars.next()?;
    if quote != '"' && quote != '\'' {
        return None;
    }
    let mut out = String::new();
    while let Some(c) = chars.next() {
        match c {
            c if c == quote => return Some(out),
            '\\' => match chars.next()? {
                'n' => out.push('\n'),
                't' => out.push('\t'),
                'r' => out.push('\r'),
                other => out.push(other),
            },
            c => out.push(c),
        }
    }
    None
}

/** Linha de comando da ferramenta `id` no tools.ts. */
fn catalog_command(id: &str) -> Option<String> {
    let start = TOOLS_TS.find(&format!("id: \"{id}\","))?;
    let rest = &TOOLS_TS[start..];
    // Não pode passar para a ferramenta seguinte.
    let end = rest[1..]
        .find("\n    id: \"")
        .map(|e| e + 1)
        .unwrap_or(rest.len());
    let block = &rest[..end];
    let pos = block.find("command:")?;
    js_string(&block[pos + "command:".len()..])
}

/** Qual ferramenta nativa é esta linha de comando (None se não for do catálogo). */
fn tool_for(command: &str) -> Option<&'static str> {
    let command = command.trim();
    NATIVE_TOOLS
        .iter()
        .chain(repair::REPAIR_TOOLS)
        .chain(crate::network::NETWORK_TOOLS)
        .copied()
        .find(|id| catalog_command(id).is_some_and(|c| c.trim() == command))
}

/* ------------------------------ Ferramentas ------------------------------ */

fn mb(bytes: u64) -> String {
    fmt_num(bytes as f64 / 1_048_576.0, 1)
}

fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

/** Temporários: conteúdo de %TEMP% e %WINDIR%\Temp (arquivo em uso fica). */
fn clean_temp() -> (i32, String, u64) {
    let dirs: Vec<PathBuf> = [env_path("TEMP"), env_path("WINDIR").map(|w| w.join("Temp"))]
        .into_iter()
        .flatten()
        .collect();
    let r = cleaner::remove_contents(&dirs);
    let mut text = tf(
        "Temporários limpos: {mb} MB liberados.",
        &[("mb", mb(r.freed))],
    );
    if r.skipped > 0 {
        text.push(' ');
        text.push_str(&tf(
            "{skipped} arquivos em uso ficaram.",
            &[("skipped", r.skipped.to_string())],
        ));
    }
    (0, text, r.freed)
}

/** Prefetch (administrador): o Windows recria conforme os programas abrem. */
fn clean_prefetch() -> (i32, String) {
    let Some(dir) = env_path("WINDIR").map(|w| w.join("Prefetch")) else {
        return (1, t("Pasta do Windows não encontrada."));
    };
    // Sem administrador o Windows nem deixa listar a pasta: não dizer "limpo".
    if let Err(e) = fs::read_dir(&dir) {
        return (
            1,
            if e.kind() == std::io::ErrorKind::PermissionDenied {
                t("Permissão de administrador negada ou cancelada.")
            } else {
                e.to_string()
            },
        );
    }
    let r = cleaner::remove_contents(&[dir]);
    if r.removed == 0 && r.skipped > 0 {
        return (1, t("Permissão de administrador negada ou cancelada."));
    }
    (
        0,
        tf("Prefetch limpo: {mb} MB liberados.", &[("mb", mb(r.freed))]),
    )
}

/** Arquivos de cache de ícones/miniaturas (iconcache_*.db, thumbcache_*.db). */
fn icon_cache_files(dir: &Path) -> Vec<PathBuf> {
    fs::read_dir(dir)
        .map(|entries| {
            entries
                .flatten()
                .map(|e| e.path())
                .filter(|p| p.is_file())
                .filter(|p| {
                    p.extension()
                        .is_some_and(|e| e.to_string_lossy().eq_ignore_ascii_case("db"))
                })
                .collect()
        })
        .unwrap_or_default()
}

/** Fecha o Explorer, apaga o cache de ícones e abre o Explorer de novo. */
fn rebuild_icon_cache() -> (i32, String) {
    let Some(dir) = env_path("LOCALAPPDATA").map(|l| l.join("Microsoft\\Windows\\Explorer")) else {
        return (1, t("Pasta do cache de ícones não encontrada."));
    };
    if let Ok(mut sys) = System::new() {
        sys.refresh_processes(ProcessesToUpdate::All, true);
        for p in sys.processes().values() {
            if p.name()
                .to_string_lossy()
                .eq_ignore_ascii_case("explorer.exe")
            {
                p.kill();
            }
        }
    }
    std::thread::sleep(Duration::from_secs(1));
    let files = icon_cache_files(&dir);
    let removed = cleaner::remove_contents(&files);
    let _ = std::process::Command::new("explorer.exe").spawn();
    (
        0,
        tf(
            "Cache de ícones recriado ({removed} arquivos).",
            &[("removed", removed.removed.to_string())],
        ),
    )
}

/** Roda a ferramenta aqui: (código, resultado, bytes liberados). */
fn run_native(id: &str, out: &mut dyn FnMut(&str)) -> (i32, String, u64) {
    let (code, result) = match id {
        "temp" => return clean_temp(),
        "prefetch" => clean_prefetch(),
        "icon-cache" => rebuild_icon_cache(),
        id if repair::REPAIR_TOOLS.contains(&id) => repair::run_tool(id, out),
        id if crate::network::NETWORK_TOOLS.contains(&id) => crate::network::run_tool(id, out),
        _ => (1, t("Ferramenta desconhecida.")),
    };
    (code, result, 0)
}

/**
 * Pedido da tela (`window.wincare.run`). Com `elevated`, este exe abre como
 * administrador só para a ferramenta (`--elevated-tool=<id>`): o id é fixo,
 * não há linha de comando nem arquivo de lista para trocar.
 *
 * As ferramentas de reparo mandam cada linha de saída para `live` enquanto
 * rodam (a tela mostra ao vivo); as outras devolvem o texto no fim.
 */
pub fn run(command: &str, elevated: bool, live: &mut dyn FnMut(&str)) -> Value {
    let Some(id) = tool_for(command) else {
        return json!({ "code": 1, "unavailable": true });
    };
    let streams = repair::REPAIR_TOOLS.contains(&id) || crate::network::NETWORK_TOOLS.contains(&id);
    let started = std::time::Instant::now();
    let (code, result, freed) = if elevated && !winshell::is_admin() {
        run_elevated(id, live)
    } else {
        run_native(id, live)
    };
    crate::history::record_tool(
        id,
        code,
        &result,
        freed,
        started.elapsed().as_millis() as u64,
    );
    if streams {
        json!({ "code": code, "result": result, "streamed": true })
    } else {
        json!({ "code": code, "result": result, "output": format!("{result}\n") })
    }
}

/** Por que o modo administrador não trouxe resultado. */
pub enum ElevateError {
    Cancelled,
    Failed,
}

/**
 * Lê as linhas que o processo administrador grava em `log` enquanto `wait`
 * não termina (a cada 400 ms) e manda cada uma para `live`.
 */
fn follow_log(
    log: &Path,
    wait: impl FnOnce() -> RunResult + Send + 'static,
    live: &mut dyn FnMut(&str),
) -> RunResult {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(wait());
    });
    let mut offset = 0usize;
    let mut partial = String::new();
    let mut read_new = |partial: &mut String, last: bool| {
        let bytes = fs::read(log).unwrap_or_default();
        if bytes.len() > offset {
            partial.push_str(&String::from_utf8_lossy(&bytes[offset..]));
            offset = bytes.len();
        }
        while let Some(pos) = partial.find('\n') {
            let line: String = partial.drain(..=pos).collect();
            let line = line.trim();
            if !line.is_empty() {
                live(line);
            }
        }
        if last && !partial.trim().is_empty() {
            live(partial.trim());
            partial.clear();
        }
    };
    loop {
        match rx.recv_timeout(Duration::from_millis(400)) {
            Ok(result) => {
                read_new(&mut partial, true);
                return result;
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => read_new(&mut partial, false),
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                return RunResult::Failed(String::new())
            }
        }
    }
}

/**
 * Abre este exe como administrador só para a tarefa `id`
 * (`--elevated-tool=<id>`) e devolve o JSON que ela gravou. O id é fixo: não
 * há linha de comando nem arquivo de lista para trocar. `extra`: argumentos a
 * mais já validados (ex.: a descrição do ponto de restauração). As linhas que
 * a tarefa grava no log vão para `live` enquanto ela roda.
 */
pub fn elevated_streaming(
    id: &str,
    extra: &str,
    timeout: Duration,
    live: &mut dyn FnMut(&str),
) -> Result<Value, ElevateError> {
    let exe = std::env::current_exe().map_err(|_| ElevateError::Failed)?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let base = std::env::temp_dir().join(format!("wincare-tauri-tool-{id}-{stamp}"));
    let out = base.with_extension("json");
    let log = base.with_extension("log");
    let _ = fs::write(&log, b"");
    let args = format!(
        "{ELEVATED_TOOL_ARG}={id} {RESULT_FILE_ARG}=\"{}\" {OUTPUT_FILE_ARG}=\"{}\" {extra}",
        out.display(),
        log.display()
    );
    let file = exe.to_string_lossy().into_owned();
    let result = follow_log(
        &log,
        move || winshell::run_and_wait(&file, args.trim(), true, timeout),
        live,
    );
    let parsed: Option<Value> = fs::read(&out)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok());
    let _ = fs::remove_file(&out);
    let _ = fs::remove_file(&log);
    match (result, parsed) {
        (RunResult::Exited(_), Some(v)) => Ok(v),
        (RunResult::Cancelled, _) => Err(ElevateError::Cancelled),
        _ => Err(ElevateError::Failed),
    }
}

pub fn elevated_json(id: &str, timeout: Duration) -> Result<Value, ElevateError> {
    elevated_streaming(id, "", timeout, &mut |_| {})
}

fn run_elevated(id: &str, live: &mut dyn FnMut(&str)) -> (i32, String, u64) {
    // Reparos longos (SFC/DISM/CHKDSK) têm até 30 min, como no Electron.
    let timeout = if repair::REPAIR_TOOLS.contains(&id) {
        Duration::from_secs(31 * 60)
    } else {
        Duration::from_secs(5 * 60)
    };
    match elevated_streaming(id, "", timeout, live) {
        Ok(v) => (
            v["code"].as_i64().unwrap_or(1) as i32,
            v["result"].as_str().unwrap_or("").to_string(),
            v["freedBytes"].as_u64().unwrap_or(0),
        ),
        Err(ElevateError::Cancelled) => {
            (1, t("Permissão de administrador negada ou cancelada."), 0)
        }
        Err(ElevateError::Failed) => (1, t("Falha ao executar com privilégios elevados."), 0),
    }
}

fn arg_value<'a>(args: &'a [String], name: &str) -> Option<&'a str> {
    let prefix = format!("{name}=");
    args.iter()
        .find_map(|a| a.strip_prefix(&prefix))
        .map(|v| v.trim_matches('"'))
}

/**
 * Modo `--elevated-tool=<id>`: roda a tarefa como administrador, sem janela,
 * grava as linhas de saída em `--output-file` enquanto roda e o resultado em
 * `--result-file`.
 */
pub fn run_elevated_tool(args: &[String]) -> Option<i32> {
    let id = arg_value(args, ELEVATED_TOOL_ARG)?;
    let mut log = arg_value(args, OUTPUT_FILE_ARG).and_then(|f| {
        fs::OpenOptions::new()
            .append(true)
            .create(true)
            .open(f)
            .ok()
    });
    let mut live = |line: &str| {
        if let Some(file) = log.as_mut() {
            let _ = writeln!(file, "{line}");
            let _ = file.flush();
        }
    };
    let (code, result) = if id == "disk-health" {
        (0, crate::disk::read_details())
    } else if id == "restore-point" {
        let point =
            repair::create_restore_point(arg_value(args, RESTORE_DESCRIPTION_ARG).unwrap_or(""));
        (if point["ok"] == true { 0 } else { 1 }, point)
    } else if NATIVE_TOOLS.contains(&id)
        || repair::REPAIR_TOOLS.contains(&id)
        || crate::network::NETWORK_TOOLS.contains(&id)
    {
        let (code, result, freed) = run_native(id, &mut live);
        (
            code,
            json!({ "code": code, "result": result, "freedBytes": freed }),
        )
    } else if let Some(out) = crate::scheduler::run_elevated(id, args) {
        (if out["ok"] == true { 0 } else { 1 }, out)
    } else {
        return Some(1);
    };
    if let Some(file) = arg_value(args, RESULT_FILE_ARG) {
        let _ = fs::write(file, result.to_string());
    }
    Some(code)
}

/**
 * Ponto de restauração pedido pela tela (antes de um reparo arriscado ou o
 * botão "Criar ponto de restauração"). Sem administrador, pede pelo UAC.
 */
pub fn restore_point(description: &str) -> Value {
    let out = restore_point_inner(description);
    // "recent": já havia um ponto das últimas 24 h; "cancelled": UAC recusado.
    let status = out["status"].as_str().unwrap_or("");
    if status != "recent" && status != "cancelled" {
        let ok = out["ok"] == true;
        crate::history::record(json!({
            "kind": "safety",
            "action": "restore-point",
            "title": if ok { t("Ponto de restauração criado") } else { t("Ponto de restauração não foi criado") },
            "detail": if ok { Value::Null } else { out["message"].clone() },
            "ok": ok,
        }));
    }
    out
}

fn restore_point_inner(description: &str) -> Value {
    let description = repair::sanitize_description(description);
    if winshell::is_admin() {
        return repair::create_restore_point(&description);
    }
    let extra = format!("{RESTORE_DESCRIPTION_ARG}=\"{description}\"");
    match elevated_streaming(
        "restore-point",
        &extra,
        Duration::from_secs(5 * 60),
        &mut |_| {},
    ) {
        Ok(v) => v,
        Err(ElevateError::Cancelled) => json!({
            "ok": false,
            "status": "cancelled",
            "message": t("Permissão de administrador negada ou cancelada."),
        }),
        Err(ElevateError::Failed) => json!({
            "ok": false,
            "status": "failed",
            "message": t("Sem resposta do Windows."),
        }),
    }
}

/**
 * "Reabrir como administrador": abre este exe pelo UAC e fecha o atual
 * (`quit`). Recusado no UAC: continua tudo como está.
 */
pub fn restart_as_admin(quit: impl FnOnce() + Send + 'static) -> Value {
    if winshell::is_admin() {
        return json!({ "ok": true, "reason": "already-elevated" });
    }
    let Ok(exe) = std::env::current_exe() else {
        return json!({ "ok": false, "reason": t("Falha ao solicitar administrador.") });
    };
    // Sem esperar: tempo 0 = "abriu e continua rodando". A cópia nova espera
    // esta fechar antes da trava de uma cópia só (single.rs).
    let after = format!("{}={}", crate::single::AFTER_PID_ARG, std::process::id());
    match winshell::run_and_wait(&exe.to_string_lossy(), &after, true, Duration::ZERO) {
        RunResult::Cancelled => json!({
            "ok": false,
            "reason": t("Permissão de administrador negada ou cancelada."),
        }),
        RunResult::Failed(e) => {
            crate::log::error("admin", format!("Falha ao elevar: {e}"));
            json!({ "ok": false, "reason": e })
        }
        RunResult::Exited(_) | RunResult::TimedOut => {
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(300));
                quit();
            });
            json!({ "ok": true })
        }
    }
}

#[cfg(test)]
mod elevated_tests {
    use super::*;

    #[test]
    fn segue_o_log_enquanto_roda() {
        let log = std::env::temp_dir().join(format!("wincare-follow-{}.log", std::process::id()));
        fs::write(&log, b"").unwrap();
        let writer = log.clone();
        let mut lines = Vec::new();
        let result = follow_log(
            &log,
            move || {
                let mut f = fs::OpenOptions::new().append(true).open(&writer).unwrap();
                writeln!(f, "primeira").unwrap();
                std::thread::sleep(Duration::from_millis(900));
                write!(f, "segunda\nterceira sem fim").unwrap();
                RunResult::Exited(0)
            },
            &mut |l| lines.push(l.to_string()),
        );
        assert!(matches!(result, RunResult::Exited(0)));
        assert_eq!(lines, ["primeira", "segunda", "terceira sem fim"]);
        let _ = fs::remove_file(log);
    }
}

/* ------------------------------ Abrir ferramenta do Windows ------------------------------ */

/** Ferramentas do Windows que a tela pode abrir (as mesmas do Electron). */
const LAUNCHERS: &[&str] = &[
    "rstrui",
    "systempropertiesprotection",
    "cleanmgr",
    "devmgmt",
    "devmgmt.msc",
    "diskmgmt.msc",
    "services.msc",
    "regedit",
    "eventvwr",
    "taskmgr",
    "control",
    "useraccountcontrolsettings",
];

fn allowed_target(target: &str) -> bool {
    let lower = target.to_lowercase();
    let scheme_ok = |prefix: &str| {
        lower.strip_prefix(prefix).is_some_and(|rest| {
            rest.chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '/')
        })
    };
    LAUNCHERS.contains(&lower.as_str())
        || scheme_ok("ms-settings:")
        || scheme_ok("windowsdefender://")
}

/** Linhas que são só "abrir algo do Windows" (como LAUNCHERS do preload). */
pub fn is_launcher(command: &str) -> bool {
    let target = command.trim();
    let target = target.strip_prefix("start ").unwrap_or(target).trim();
    allowed_target(target)
}

pub fn open_target(command: &str) -> Value {
    let target = command.trim();
    let target = target.strip_prefix("start ").unwrap_or(target).trim();
    if !allowed_target(target) {
        return json!({ "code": 1, "unavailable": true });
    }
    // .msc e programas do Windows abrem pelo próprio Windows (o UAC, se for o caso, é dele).
    let file = match target.to_lowercase().as_str() {
        "devmgmt" => "devmgmt.msc".to_string(),
        "eventvwr" => "eventvwr.msc".to_string(),
        _ => target.to_string(),
    };
    if winshell::shell_open(&file) {
        let result = if target.to_lowercase().starts_with("ms-settings:") {
            t("Configurações abertas.")
        } else {
            tf("{target} aberto.", &[("target", target.to_string())])
        };
        json!({ "code": 0, "result": result })
    } else {
        json!({ "code": 1, "result": t("Falha ao executar o comando.") })
    }
}

/* ------------------------------ Otimizar memória ------------------------------ */

fn ram() -> Value {
    let mut status = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    // SAFETY: estrutura com dwLength preenchido.
    let _ = unsafe { GlobalMemoryStatusEx(&mut status) };
    let total = status.ullTotalPhys / 1_048_576;
    let free = status.ullAvailPhys / 1_048_576;
    let used = total.saturating_sub(free);
    json!({
        "totalMb": total,
        "usedMb": used,
        "freeMb": free,
        "usagePct": (used * 100 + total / 2).checked_div(total).unwrap_or(0),
    })
}

/** Liga um privilégio no próprio processo (só funciona como administrador). */
fn enable_privilege(name: &str) -> bool {
    let wide: Vec<u16> = name.encode_utf16().chain([0]).collect();
    // SAFETY: token aberto e fechado aqui; estruturas locais.
    unsafe {
        let mut token = HANDLE::default();
        if OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY,
            &mut token,
        )
        .is_err()
        {
            return false;
        }
        let mut luid = LUID::default();
        let ok = LookupPrivilegeValueW(PCWSTR::null(), PCWSTR(wide.as_ptr()), &mut luid).is_ok()
            && AdjustTokenPrivileges(
                token,
                false,
                Some(&TOKEN_PRIVILEGES {
                    PrivilegeCount: 1,
                    Privileges: [LUID_AND_ATTRIBUTES {
                        Luid: luid,
                        Attributes: SE_PRIVILEGE_ENABLED,
                    }],
                }),
                0,
                None,
                None,
            )
            .is_ok();
        let _ = CloseHandle(token);
        ok
    }
}

#[link(name = "ntdll")]
extern "system" {
    fn NtSetSystemInformation(class: i32, info: *mut i32, len: u32) -> i32;
}

/** Lista de espera do Windows (só como administrador). */
fn purge_standby() -> bool {
    enable_privilege("SeIncreaseQuotaPrivilege");
    enable_privilege("SeProfileSingleProcessPrivilege");
    let mut command = 4; // MemoryPurgeStandbyList
                         // SAFETY: SystemMemoryListInformation (80) com um inteiro de 4 bytes.
    unsafe { NtSetSystemInformation(80, &mut command, 4) == 0 }
}

const SKIP: &[&str] = &[
    "idle",
    "system",
    "registry",
    "smss.exe",
    "csrss.exe",
    "wininit.exe",
    "services.exe",
    "lsass.exe",
    "winlogon.exe",
    "secure system",
    "memory compression",
];

/** Esvazia o working set de cada processo (o Windows traz de volta o que for usado). */
pub fn optimize_memory() -> Value {
    let before = ram();
    let (mut trimmed, mut skipped) = (0u32, 0u32);
    if let Ok(mut sys) = System::new() {
        sys.refresh_processes(ProcessesToUpdate::All, false);
        for (pid, p) in sys.processes() {
            let name = p.name().to_string_lossy().to_lowercase();
            if SKIP.contains(&name.as_str()) {
                skipped += 1;
                continue;
            }
            let access =
                PROCESS_QUERY_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SET_QUOTA;
            // SAFETY: handle aberto e fechado aqui.
            unsafe {
                match OpenProcess(access, false, pid.as_u32()) {
                    Ok(h) => {
                        if K32EmptyWorkingSet(h).as_bool() {
                            trimmed += 1;
                        } else {
                            skipped += 1;
                        }
                        let _ = CloseHandle(h);
                    }
                    Err(_) => skipped += 1,
                }
            }
        }
    }
    let standby = winshell::is_admin() && purge_standby();
    std::thread::sleep(Duration::from_millis(450));
    let after = ram();
    let freed = before["usedMb"]
        .as_u64()
        .unwrap_or(0)
        .saturating_sub(after["usedMb"].as_u64().unwrap_or(0));
    json!({
        "ok": true,
        "before": before,
        "after": after,
        "freedMb": freed,
        "trimmed": trimmed,
        "skipped": skipped,
        "standbyPurged": standby,
        "message": if freed > 0 {
            tf("Liberou cerca de {freedMb} MB de RAM.", &[("freedMb", freed.to_string())])
        } else {
            t("Otimização concluída. A RAM em uso não caiu de forma visível neste momento.")
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reconhece_as_ferramentas_do_catalogo() {
        for id in NATIVE_TOOLS.iter().chain(repair::REPAIR_TOOLS) {
            let command = catalog_command(id).unwrap_or_else(|| panic!("{id} fora do tools.ts"));
            assert_eq!(tool_for(&command), Some(*id));
        }
        assert!(catalog_command("temp").unwrap().contains("$env:TEMP"));
        // Linha que não é do catálogo, ou parecida, não roda.
        assert_eq!(tool_for("del /s /q C:\\"), None);
        let mut changed = catalog_command("temp").unwrap();
        changed.push_str("; rm -r C:\\");
        assert_eq!(tool_for(&changed), None);
    }

    #[test]
    fn so_abre_ferramentas_do_windows() {
        assert!(is_launcher("start ms-settings:windowsupdate-history"));
        assert!(is_launcher("start windowsdefender://threat"));
        assert!(is_launcher("devmgmt.msc"));
        assert!(is_launcher("cleanmgr"));
        assert!(!is_launcher("start ms-settings:x & calc"));
        assert!(!is_launcher("cmd /c calc"));
        assert!(!is_launcher("start https://exemplo.com"));
    }

    #[test]
    fn cache_de_icones_so_db() {
        let dir = std::env::temp_dir().join(format!("wincare-iconcache-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("sub")).unwrap();
        for f in ["iconcache_32.db", "thumbcache_256.DB", "notas.txt"] {
            fs::write(dir.join(f), "x").unwrap();
        }
        let mut names: Vec<String> = icon_cache_files(&dir)
            .iter()
            .map(|p| p.file_name().unwrap().to_string_lossy().to_string())
            .collect();
        names.sort();
        assert_eq!(names, vec!["iconcache_32.db", "thumbcache_256.DB"]);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn memoria_do_pc() {
        let r = ram();
        assert!(r["totalMb"].as_u64().unwrap() > 0);
        assert!(r["usagePct"].as_u64().unwrap() <= 100);
    }
}
