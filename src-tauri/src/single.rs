// Uma cópia só do app, como o requestSingleInstanceLock do Electron: abrir o
// WinCare de novo (atalho, exe) mostra a janela da cópia que já está aberta,
// em vez de criar outro ícone na bandeja e outro monitor (alertas em dobro).
//
// Uma trava (mutex) e um aviso (evento) do Windows com nome, por pasta de dados,
// como no Electron (a trava dele é por pasta de dados): o teste automático, com
// outra pasta, não esbarra no app do usuário. As rotinas do Agendador, o
// atualizador e as ferramentas de administrador não passam por aqui.

use std::path::Path;
use std::time::Duration;

use sha2::{Digest, Sha256};
use windows::core::HSTRING;
use windows::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, WAIT_OBJECT_0};
use windows::Win32::System::Threading::{
    CreateEventW, CreateMutexW, OpenEventW, OpenProcess, SetEvent, WaitForSingleObject,
    EVENT_MODIFY_STATE, INFINITE, PROCESS_SYNCHRONIZE,
};
use windows::Win32::UI::WindowsAndMessaging::{AllowSetForegroundWindow, ASFW_ANY};

/** Nomes da trava e do aviso para uma pasta de dados (só a sessão do usuário). */
fn names(data_dir: &Path) -> (String, String) {
    let key = data_dir.to_string_lossy().to_lowercase();
    let hash = Sha256::digest(key.trim_end_matches(['\\', '/']).as_bytes());
    let id: String = hash[..8].iter().map(|b| format!("{b:02x}")).collect();
    (
        format!("Local\\WinCare-Tauri-{id}"),
        format!("Local\\WinCare-Tauri-{id}-show"),
    )
}

/**
 * true: esta é a primeira cópia; `on_show` roda quando outra cópia for aberta.
 * false: já há uma cópia aberta, que foi avisada para mostrar a janela; esta deve sair.
 */
pub fn claim(data_dir: &Path, on_show: impl Fn() + Send + 'static) -> bool {
    let (mutex_name, event_name) = names(data_dir);
    // A trava nunca é fechada: vive enquanto o processo viver (o Windows solta ao sair).
    let Ok(_mutex) = (unsafe { CreateMutexW(None, false, &HSTRING::from(&mutex_name)) }) else {
        return true; // sem trava, segue como antes
    };
    if unsafe { GetLastError() } != ERROR_ALREADY_EXISTS {
        let Ok(event) = (unsafe { CreateEventW(None, false, false, &HSTRING::from(&event_name)) })
        else {
            return true;
        };
        let event = event.0 as usize;
        std::thread::spawn(move || loop {
            let handle = windows::Win32::Foundation::HANDLE(event as *mut _);
            if unsafe { WaitForSingleObject(handle, INFINITE) } != WAIT_OBJECT_0 {
                return;
            }
            on_show();
        });
        return true;
    }
    // A primeira cópia pode estar abrindo ainda: espera o aviso dela existir.
    let _ = unsafe { AllowSetForegroundWindow(ASFW_ANY) };
    for _ in 0..20 {
        if let Ok(event) =
            unsafe { OpenEventW(EVENT_MODIFY_STATE, false, &HSTRING::from(&event_name)) }
        {
            let _ = unsafe { SetEvent(event) };
            break;
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    false
}

/** Argumento da cópia aberta por "Reabrir como administrador": `--after-pid=<pid da anterior>`. */
pub const AFTER_PID_ARG: &str = "--after-pid";

/**
 * "Reabrir como administrador": a cópia nova abre enquanto a anterior ainda
 * está fechando. Sem esperar, a trava acima achava a anterior aberta e a nova
 * saía também (ficava nenhuma). Espera até `timeout`; true = a anterior fechou.
 */
pub fn wait_for_exit(pid: u32, timeout: Duration) -> bool {
    if pid == 0 || pid == std::process::id() {
        return true;
    }
    // SAFETY: handle só de espera, aberto e fechado aqui.
    unsafe {
        let Ok(process) = OpenProcess(PROCESS_SYNCHRONIZE, false, pid) else {
            return true; // já fechou
        };
        let waited = WaitForSingleObject(process, timeout.as_millis().min(u32::MAX as u128) as u32);
        let _ = CloseHandle(process);
        waited == WAIT_OBJECT_0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nomes_por_pasta_de_dados() {
        let (a, b) = names(Path::new(
            "C:\\Users\\x\\AppData\\Roaming\\com.wincare.tauri-poc",
        ));
        let (c, _) = names(Path::new(
            "c:\\users\\x\\appdata\\roaming\\com.wincare.tauri-poc\\",
        ));
        let (d, _) = names(Path::new("C:\\Temp\\wincare-teste"));
        assert!(
            a.starts_with("Local\\WinCare-Tauri-") && a.len() == "Local\\WinCare-Tauri-".len() + 16
        );
        assert_eq!(b, format!("{a}-show"));
        assert_eq!(a, c);
        assert_ne!(a, d);
    }

    #[test]
    fn espera_a_copia_anterior_fechar() {
        let mut child = std::process::Command::new("cmd")
            .args(["/c", "ping -n 2 127.0.0.1 >nul"])
            .spawn()
            .unwrap();
        let start = std::time::Instant::now();
        assert!(wait_for_exit(child.id(), Duration::from_secs(10)));
        assert!(
            child.try_wait().unwrap().is_some(),
            "o processo já tinha fechado"
        );
        assert!(start.elapsed() >= Duration::from_millis(500));
        // Processo que não existe (ou já saiu): segue na hora.
        assert!(wait_for_exit(child.id(), Duration::from_secs(10)));
        assert!(wait_for_exit(0, Duration::from_secs(10)));
    }

    #[test]
    fn segunda_copia_avisa_a_primeira() {
        let dir = std::env::temp_dir().join(format!("wincare-single-{}", std::process::id()));
        let (tx, rx) = std::sync::mpsc::channel();
        assert!(claim(&dir, move || {
            let _ = tx.send(());
        }));
        assert!(!claim(&dir, || {}));
        assert!(rx.recv_timeout(Duration::from_secs(5)).is_ok());
    }
}
