// Atalhos do WinCare no Menu Iniciar e na Área de Trabalho (Configurações),
// como shortcuts.cjs. (Electron) Cada atalho leva o AppUserModelID do app (a
// barra de tarefas usa o ícone dele) e é corrigido se a pasta do app mudar.
//
// Diferenças da prova de conceito:
// - o atalho se chama "WinCare (Tauri).lnk", para não sobrescrever o
//   "WinCare.lnk" do WinCare em Electron instalado no mesmo PC;
// - nada é criado sozinho ao abrir: só quando o usuário liga em Configurações.
// Só apaga um atalho que tenha o AppUserModelID do próprio app.
use std::path::{Path, PathBuf};

use serde_json::{json, Value};
use windows::core::{Interface, PCWSTR};
use windows::Win32::Storage::EnhancedStorage::PKEY_AppUserModel_ID;
use windows::Win32::System::Com::StructuredStorage::{PropVariantToStringAlloc, PROPVARIANT};
use windows::Win32::System::Com::{
    CoCreateInstance, CoTaskMemFree, IPersistFile, CLSCTX_INPROC_SERVER, STGM_READ,
};
use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};

use crate::i18n::t;
use crate::identity::{app_id, shortcut_name};
use crate::winshell::com_init;

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}

/**
 * Pastas do Menu Iniciar e da Área de Trabalho. WINCARE_TEST_SHORTCUT_DIR é só
 * para o teste automático (vem do ambiente de quem abriu o exe): as duas
 * pastas ficam dentro dela, longe das do usuário.
 */
fn folders() -> (PathBuf, PathBuf) {
    if let Some(dir) = std::env::var_os("WINCARE_TEST_SHORTCUT_DIR").filter(|d| !d.is_empty()) {
        let dir = PathBuf::from(dir);
        return (dir.join("Start Menu"), dir.join("Desktop"));
    }
    let appdata = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_default();
    let desktop = known_desktop().unwrap_or_else(|| {
        std::env::var_os("USERPROFILE")
            .map(PathBuf::from)
            .unwrap_or_default()
            .join("Desktop")
    });
    (
        appdata.join("Microsoft\\Windows\\Start Menu\\Programs"),
        desktop,
    )
}

/** Área de Trabalho de verdade (pode estar no OneDrive). */
fn known_desktop() -> Option<PathBuf> {
    use windows::Win32::UI::Shell::{FOLDERID_Desktop, SHGetKnownFolderPath, KF_FLAG_DEFAULT};
    // SAFETY: texto devolvido liberado com CoTaskMemFree.
    unsafe {
        let p = SHGetKnownFolderPath(&FOLDERID_Desktop, KF_FLAG_DEFAULT, None).ok()?;
        let text = p.to_string().ok();
        CoTaskMemFree(Some(p.0 as *const _));
        text.map(PathBuf::from)
    }
}

fn start_menu_path() -> PathBuf {
    folders().0.join(shortcut_name())
}

fn desktop_path() -> PathBuf {
    folders().1.join(shortcut_name())
}

/** O que o atalho guarda: destino, ícone e AppUserModelID. */
#[derive(Debug, PartialEq)]
pub struct Link {
    pub target: String,
    pub icon: String,
    pub app_id: String,
}

pub fn read_link(file: &Path) -> Option<Link> {
    com_init();
    // SAFETY: objetos COM liberados no drop; buffers locais.
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        let wpath = wide(&file.to_string_lossy());
        link.cast::<IPersistFile>()
            .ok()?
            .Load(PCWSTR(wpath.as_ptr()), STGM_READ)
            .ok()?;
        let mut buf = [0u16; 1024];
        link.GetPath(&mut buf, std::ptr::null_mut(), 0).ok()?;
        let end = buf.iter().position(|c| *c == 0).unwrap_or(0);
        let target = String::from_utf16_lossy(&buf[..end]);
        let mut icon_buf = [0u16; 1024];
        let mut index = 0;
        let _ = link.GetIconLocation(&mut icon_buf, &mut index);
        let end = icon_buf.iter().position(|c| *c == 0).unwrap_or(0);
        let icon = String::from_utf16_lossy(&icon_buf[..end]);
        let mut app_id = String::new();
        if let Ok(store) = link.cast::<IPropertyStore>() {
            if let Ok(value) = store.GetValue(&PKEY_AppUserModel_ID) {
                if let Ok(text) = PropVariantToStringAlloc(&value) {
                    app_id = text.to_string().unwrap_or_default();
                    CoTaskMemFree(Some(text.0 as *const _));
                }
            }
        }
        Some(Link {
            target,
            icon,
            app_id,
        })
    }
}

/** Cria ou substitui o atalho apontando para este exe. */
pub fn write_link(file: &Path, exe: &Path) -> bool {
    com_init();
    if let Some(dir) = file.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let exe_text = exe.to_string_lossy().into_owned();
    let cwd = exe
        .parent()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();
    let description = t("WinCare — Central de manutenção do Windows");
    // SAFETY: objetos COM liberados no drop; os textos ficam vivos durante as chamadas.
    unsafe {
        let run = || -> windows::core::Result<()> {
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
            let (wexe, wcwd, wdesc) = (wide(&exe_text), wide(&cwd), wide(&description));
            link.SetPath(PCWSTR(wexe.as_ptr()))?;
            link.SetWorkingDirectory(PCWSTR(wcwd.as_ptr()))?;
            link.SetDescription(PCWSTR(wdesc.as_ptr()))?;
            link.SetIconLocation(PCWSTR(wexe.as_ptr()), 0)?;
            let store: IPropertyStore = link.cast()?;
            // PROPVARIANT libera o próprio texto ao sair de escopo.
            let value = PROPVARIANT::from(app_id());
            store.SetValue(&PKEY_AppUserModel_ID, &value)?;
            store.Commit()?;
            let wfile = wide(&file.to_string_lossy());
            link.cast::<IPersistFile>()?
                .Save(PCWSTR(wfile.as_ptr()), true)?;
            Ok(())
        };
        run().is_ok()
    }
}

fn current_exe() -> PathBuf {
    std::env::current_exe().unwrap_or_default()
}

/** Cria, ou corrige se o app mudou de pasta. */
fn ensure(file: &Path) -> bool {
    let exe = current_exe();
    if let Some(link) = read_link(file) {
        let same = |a: &str| {
            Path::new(a) == exe.as_path() || a.eq_ignore_ascii_case(&exe.to_string_lossy())
        };
        if same(&link.target) && same(&link.icon) && link.app_id == app_id() {
            return true;
        }
    }
    write_link(file, &exe)
}

/** Apaga só um atalho do próprio app (nunca um de mesmo nome de outro programa). */
fn remove(file: &Path) -> bool {
    if !file.exists() {
        return true;
    }
    match read_link(file) {
        Some(link) if link.app_id == app_id() => std::fs::remove_file(file).is_ok(),
        _ => false,
    }
}

pub fn state() -> Value {
    json!({
        "ok": true,
        "supported": true,
        "startMenu": start_menu_path().exists(),
        "desktop": desktop_path().exists(),
    })
}

/** Liga/desliga os atalhos (`patch`: { startMenu?: bool, desktop?: bool }). */
pub fn set(patch: &Value) -> Value {
    let mut ok = true;
    for (key, file) in [
        ("startMenu", start_menu_path()),
        ("desktop", desktop_path()),
    ] {
        match patch[key].as_bool() {
            Some(true) => ok &= ensure(&file),
            Some(false) => ok &= remove(&file),
            None => {}
        }
    }
    let mut out = state();
    if !ok {
        out["ok"] = json!(false);
        out["reason"] = json!(t("Não foi possível alterar o atalho."));
    }
    out
}

/**
 * Na abertura (exe instalado): atalhos do WinCare que já existem passam a abrir
 * este exe (como o Electron fazia), e o atalho da versão de teste do Tauri vira
 * o atalho "WinCare". Não cria atalho que o usuário não tinha.
 */
pub fn repair() {
    let (start_menu, desktop) = folders();
    for dir in [start_menu, desktop] {
        let file = dir.join(shortcut_name());
        if read_link(&file).is_some_and(|l| l.app_id == app_id()) {
            ensure(&file);
        }
        let legacy = dir.join(crate::identity::LEGACY_SHORTCUT);
        let is_legacy = crate::identity::migrates_legacy()
            && read_link(&legacy).is_some_and(|l| l.app_id == crate::identity::LEGACY_APP_ID);
        if is_legacy && (file.exists() || ensure(&file)) {
            let _ = std::fs::remove_file(&legacy);
        }
    }
}

/** O app usa o mesmo AppUserModelID dos atalhos (barra de tarefas e notificações). */
pub fn set_process_app_id() {
    use windows::core::HSTRING;
    use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;
    // SAFETY: só registra o identificador deste processo.
    let _ = unsafe { SetCurrentProcessExplicitAppUserModelID(&HSTRING::from(app_id())) };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cria_le_e_apaga_atalho() {
        let dir = std::env::temp_dir().join(format!("wincare-lnk-{}", std::process::id()));
        let file = dir.join(shortcut_name());
        let exe = std::env::current_exe().unwrap();
        assert!(write_link(&file, &exe));
        let link = read_link(&file).unwrap();
        assert_eq!(
            link.target.to_lowercase(),
            exe.to_string_lossy().to_lowercase()
        );
        assert_eq!(link.app_id, app_id());
        assert!(ensure(&file));
        assert!(remove(&file));
        assert!(!file.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
