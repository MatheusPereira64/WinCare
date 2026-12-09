// Identidade do app: o Tauri substitui o WinCare em Electron e usa os mesmos
// nomes (pasta de dados, "Abrir com o Windows", rotinas agendadas, atalho e
// AppUserModelID). Assim quem atualiza do Electron continua com tudo ligado.
//
// O exe compilado para teste (dentro de `target\`) e o exe aberto por um teste
// automático (WINCARE_DATA_DIR) usam nomes próprios ("-Dev"):
// os testes e as execuções de desenvolvimento nunca mexem na inicialização, nas
// rotinas ou nos atalhos do WinCare instalado de verdade.

use std::path::{Path, PathBuf};

pub const APP_NAME: &str = "WinCare";

/** Exe de desenvolvimento (cargo build): `...\target\release` ou `\debug`. */
pub fn is_dev_build() -> bool {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf))
        .is_some_and(|dir| is_dev_dir(&dir))
}

fn is_dev_dir(dir: &Path) -> bool {
    let s = dir.to_string_lossy().to_lowercase();
    s.ends_with("\\target\\release") || s.ends_with("\\target\\debug")
}

/** Aberto por um teste automático (pasta de dados própria em WINCARE_DATA_DIR). */
pub fn is_test_run() -> bool {
    std::env::var_os("WINCARE_DATA_DIR").is_some_and(|v| !v.is_empty())
}

/**
 * Assume "Abrir com o Windows", rotinas e atalhos que já existem? Só o exe
 * instalado de verdade; WINCARE_TEST_TAKEOVER é só para o teste automático
 * (que roda com os nomes "-Dev").
 */
pub fn takes_over() -> bool {
    std::env::var_os("WINCARE_TEST_TAKEOVER").is_some() || !(is_dev_build() || is_test_run())
}

/**
 * Migra o que a versão de teste do Tauri deixou (nomes antigos)? Só o exe
 * instalado de verdade: um teste nunca apaga a entrada ou a rotina antigas.
 */
pub fn migrates_legacy() -> bool {
    !(is_dev_build() || is_test_run())
}

fn pick(release: &'static str, dev: &'static str) -> &'static str {
    if is_dev_build() || is_test_run() {
        dev
    } else {
        release
    }
}

/** AppUserModelID (barra de tarefas, notificações, atalhos): o mesmo do Electron. */
pub fn app_id() -> &'static str {
    pick("com.wincare.desktop", "com.wincare.desktop.dev")
}

/** Nome em HKCU\...\Run (o Electron grava "WinCare"). */
pub fn login_item_name() -> &'static str {
    pick("WinCare", "WinCare-Dev")
}

/** Nome do atalho do Menu Iniciar e da Área de Trabalho. */
pub fn shortcut_name() -> &'static str {
    pick("WinCare.lnk", "WinCare (Dev).lnk")
}

/** Nome da tarefa agendada (o Electron usa "WinCare-Limpeza"…). */
pub fn task_name(base: &'static str, dev: &'static str) -> &'static str {
    pick(base, dev)
}

/** Nomes usados pela versão de teste do Tauri (antes da troca), para migrar. */
pub const LEGACY_LOGIN_ITEM: &str = "WinCare-Tauri";
pub const LEGACY_SHORTCUT: &str = "WinCare (Tauri).lnk";
pub const LEGACY_APP_ID: &str = "com.wincare.tauri-poc";

/**
 * Pasta de dados: %APPDATA%\WinCare, a mesma do Electron (mesmos arquivos JSON).
 * WINCARE_DATA_DIR é só para os testes automáticos.
 */
pub fn data_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("WINCARE_DATA_DIR").filter(|v| !v.is_empty()) {
        return dir.into();
    }
    std::env::var_os("APPDATA")
        .map(|a| PathBuf::from(a).join(APP_NAME))
        .unwrap_or_else(std::env::temp_dir)
}

/**
 * Quem usou a versão de teste do Tauri tinha os dados em
 * %APPDATA%\com.wincare.tauri-poc: copia o que ainda não existe na pasta nova
 * (uma vez; os dados do Electron, se houver, têm preferência).
 */
pub fn migrate_legacy_data(dir: &Path) {
    if std::env::var_os("WINCARE_DATA_DIR").is_some() {
        return;
    }
    let Some(old) = std::env::var_os("APPDATA").map(|a| PathBuf::from(a).join(LEGACY_APP_ID))
    else {
        return;
    };
    copy_missing(&old, dir);
}

fn copy_missing(old: &Path, dir: &Path) {
    let marker = dir.join("tauri-poc-migrated.txt");
    if marker.exists() || !old.is_dir() {
        return;
    }
    let _ = std::fs::create_dir_all(dir);
    let mut copied = 0;
    if let Ok(list) = std::fs::read_dir(old) {
        for entry in list.flatten() {
            let path = entry.path();
            let is_json = path.extension().and_then(|e| e.to_str()) == Some("json");
            let target = dir.join(entry.file_name());
            if is_json
                && path.is_file()
                && !target.exists()
                && std::fs::copy(&path, &target).is_ok()
            {
                copied += 1;
            }
        }
    }
    let _ = std::fs::write(&marker, format!("{copied}"));
    if copied > 0 {
        crate::log::info(
            "app",
            format!("{copied} arquivo(s) da versão de teste do Tauri copiados"),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pasta_de_desenvolvimento() {
        assert!(is_dev_dir(Path::new("F:\\x\\src-tauri\\target\\release")));
        assert!(is_dev_dir(Path::new("C:\\A\\Target\\Debug")));
        assert!(!is_dev_dir(Path::new(
            "C:\\Users\\x\\AppData\\Local\\WinCare"
        )));
        // Testes rodam do target\...\deps: nomes de verdade, mas não são usados.
        assert_eq!(APP_NAME, "WinCare");
    }

    #[test]
    fn copia_so_o_que_falta() {
        let base = std::env::temp_dir().join(format!("wincare-migra-{}", std::process::id()));
        let (old, new) = (base.join("old"), base.join("new"));
        std::fs::create_dir_all(&old).unwrap();
        std::fs::create_dir_all(&new).unwrap();
        std::fs::write(old.join("background.json"), "{\"a\":1}").unwrap();
        std::fs::write(old.join("locale.json"), "{\"locale\":\"en\"}").unwrap();
        std::fs::write(old.join("icone.png"), "x").unwrap();
        std::fs::write(new.join("locale.json"), "{\"locale\":\"pt-BR\"}").unwrap();
        copy_missing(&old, &new);
        assert_eq!(
            std::fs::read_to_string(new.join("background.json")).unwrap(),
            "{\"a\":1}"
        );
        assert!(std::fs::read_to_string(new.join("locale.json"))
            .unwrap()
            .contains("pt-BR"));
        assert!(!new.join("icone.png").exists());
        // Segunda vez não faz nada (marcador).
        std::fs::remove_file(new.join("background.json")).unwrap();
        copy_missing(&old, &new);
        assert!(!new.join("background.json").exists());
        let _ = std::fs::remove_dir_all(&base);
    }
}
