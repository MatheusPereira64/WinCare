// Encerrar processos (como endProcess de system-tools.cjs (Electron)): só um PID
// da última lista mostrada, nunca um processo do Windows, sem shell
// (TerminateProcess, o mesmo que "Finalizar tarefa").
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

use serde_json::{json, Value};
use windows::core::BOOL;
use windows::Win32::Foundation::{CloseHandle, ERROR_ACCESS_DENIED, HWND, LPARAM};
use windows::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetWindow, GetWindowTextLengthW, GetWindowThreadProcessId, IsWindowVisible,
    GW_OWNER,
};

use crate::i18n::{t, tf};

/** Encerrar qualquer um destes derruba o Windows ou a sessão. */
const PROTECTED: &[&str] = &[
    "system",
    "idle",
    "registry",
    "smss",
    "csrss",
    "wininit",
    "winlogon",
    "services",
    "lsass",
    "lsaiso",
    "svchost",
    "dwm",
    "fontdrvhost",
    "memcompression",
    "memory compression",
    "secure system",
    "sihost",
    "ctfmon",
    "spoolsv",
    "audiodg",
    "msmpeng",
    "nissrv",
    "securityhealthservice",
    "wudfhost",
    "conhost",
    "explorer",
    "startmenuexperiencehost",
    "shellexperiencehost",
    "searchhost",
    "taskhostw",
    "runtimebroker",
    // Windows Update no meio da instalação: encerrar pode corromper a atualização.
    "tiworker",
    "trustedinstaller",
];

/** "Chrome.exe" → "chrome" (como o ProcessName do PowerShell, em minúsculas). */
pub fn key_of(name: &str) -> String {
    let name = name.trim();
    let base = if name.len() > 4 && name[name.len() - 4..].eq_ignore_ascii_case(".exe") {
        &name[..name.len() - 4]
    } else {
        name
    };
    base.trim().to_lowercase()
}

/** "Chrome.exe" → "Chrome" (o nome que a tela mostra, como no Electron). */
pub fn display_name(name: &str) -> String {
    let name = name.trim();
    if name.len() > 4 && name[name.len() - 4..].eq_ignore_ascii_case(".exe") {
        name[..name.len() - 4].trim().to_string()
    } else {
        name.to_string()
    }
}

pub fn is_protected(name: &str) -> bool {
    PROTECTED.contains(&key_of(name).as_str())
}

/** O próprio WinCare (a tela não pode pedir para encerrá-lo). */
pub fn is_self(pid: u32) -> bool {
    pid == std::process::id()
}

pub enum KillError {
    Denied,
    Gone,
    Failed,
}

/** "Finalizar tarefa" de um PID. */
pub fn terminate(pid: u32) -> Result<(), KillError> {
    // SAFETY: handle aberto e fechado aqui.
    unsafe {
        let handle = match OpenProcess(PROCESS_TERMINATE, false, pid) {
            Ok(h) => h,
            Err(e) if e.code() == ERROR_ACCESS_DENIED.to_hresult() => {
                return Err(KillError::Denied)
            }
            // ERROR_INVALID_PARAMETER: o PID não existe mais.
            Err(_) => return Err(KillError::Gone),
        };
        let out = TerminateProcess(handle, 1);
        let _ = CloseHandle(handle);
        match out {
            Ok(()) => Ok(()),
            Err(e) if e.code() == ERROR_ACCESS_DENIED.to_hresult() => Err(KillError::Denied),
            Err(_) => Err(KillError::Failed),
        }
    }
}

unsafe extern "system" fn collect_window(hwnd: HWND, data: LPARAM) -> BOOL {
    // SAFETY: data é o HashSet passado por windowed_pids, vivo durante o EnumWindows.
    let pids = unsafe { &mut *(data.0 as *mut HashSet<u32>) };
    // Janela principal: visível, sem dona e com título (como MainWindowTitle).
    let main = unsafe {
        IsWindowVisible(hwnd).as_bool()
            && GetWindow(hwnd, GW_OWNER).map_or(true, |o| o.is_invalid())
            && GetWindowTextLengthW(hwnd) > 0
    };
    if main {
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
        pids.insert(pid);
    }
    BOOL(1)
}

/** PIDs com janela aberta na área de trabalho (os "aplicativos" do Gerenciador de Tarefas). */
pub fn windowed_pids() -> HashSet<u32> {
    let mut pids = HashSet::new();
    // SAFETY: o ponteiro só é usado durante a chamada.
    let _ = unsafe {
        EnumWindows(
            Some(collect_window),
            LPARAM(&mut pids as *mut HashSet<u32> as isize),
        )
    };
    pids
}

/** PIDs que a tela pode pedir para encerrar (da última lista): pid → nome. */
static LISTED: Mutex<Option<HashMap<u32, String>>> = Mutex::new(None);

pub fn remember_listed(items: impl IntoIterator<Item = (u32, String)>) {
    *LISTED.lock().unwrap() = Some(items.into_iter().collect());
}

/** Encerra um processo da última lista (equivale a "Finalizar tarefa"). */
pub fn end_process(pid: u32) -> Value {
    let name = LISTED
        .lock()
        .unwrap()
        .as_ref()
        .and_then(|m| m.get(&pid).cloned());
    let Some(name) = name else {
        return json!({
            "ok": false,
            "reason": t("Processo não está mais na lista. Atualize e tente de novo."),
        });
    };
    let display = display_name(&name);
    if is_protected(&name) || is_self(pid) || pid <= 4 {
        return json!({
            "ok": false,
            "reason": tf(
                "{name} é um processo do Windows e não pode ser encerrado aqui.",
                &[("name", display)],
            ),
        });
    }
    // O Windows reaproveita PIDs: confere se ainda é o mesmo programa.
    let now = current_name(pid);
    if now.as_deref().map(key_of) != Some(key_of(&name)) {
        forget(pid);
        return json!({
            "ok": false,
            "name": display,
            "reason": tf("{name} já tinha sido fechado.", &[("name", display.clone())]),
        });
    }
    match terminate(pid) {
        Ok(()) => {
            forget(pid);
            json!({ "ok": true, "name": display })
        }
        Err(KillError::Denied) => json!({
            "ok": false,
            "name": display,
            "reason": tf(
                "{name} roda como administrador. Reabra o WinCare como administrador para encerrá-lo.",
                &[("name", display.clone())],
            ),
        }),
        Err(KillError::Gone) => json!({
            "ok": false,
            "name": display,
            "reason": tf("{name} já tinha sido fechado.", &[("name", display.clone())]),
        }),
        Err(KillError::Failed) => json!({
            "ok": false,
            "name": display,
            "reason": t("Não foi possível encerrar o processo."),
        }),
    }
}

fn forget(pid: u32) {
    if let Some(m) = LISTED.lock().unwrap().as_mut() {
        m.remove(&pid);
    }
}

/** Nome do programa que tem este PID agora. */
pub fn current_name(pid: u32) -> Option<String> {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
    let mut sys = System::new().ok()?;
    let pid = Pid::from_u32(pid);
    sys.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[pid]),
        true,
        ProcessRefreshKind::nothing(),
    );
    sys.process(pid)
        .map(|p| p.name().to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nomes_e_protegidos() {
        assert_eq!(key_of("Chrome.EXE"), "chrome");
        assert_eq!(key_of("Memory Compression"), "memory compression");
        assert!(is_protected("svchost.exe"));
        assert!(is_protected("TiWorker.exe"));
        assert!(!is_protected("chrome.exe"));
        assert!(is_self(std::process::id()));
        // Um PID que não existe: some sem erro estranho.
        assert!(matches!(terminate(0xFFFF_FFF0), Err(KillError::Gone)));
    }
}
