// Funções do Windows que Inicialização, Programas e Limpeza usam juntas:
// ícone de um programa, destino de atalho .lnk, Lixeira, administrador e
// "abrir e esperar" (com ou sem pedir administrador). Tudo sem PowerShell.
use std::collections::HashMap;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use base64::Engine;
use windows::core::{Interface, PCWSTR};
use windows::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0};
use windows::Win32::Graphics::Gdi::{
    DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO, BITMAPINFOHEADER,
    BI_RGB, DIB_RGB_COLORS, HBITMAP, HGDIOBJ,
};
use windows::Win32::Storage::FileSystem::FILE_FLAGS_AND_ATTRIBUTES;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, IPersistFile, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
    STGM_READ,
};
use windows::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject};
use windows::Win32::UI::Shell::{
    IShellLinkW, IsUserAnAdmin, SHFileOperationW, SHGetFileInfoW, ShellExecuteExW, ShellLink,
    FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FO_DELETE, SEE_MASK_NOASYNC,
    SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW, SHFILEINFOW, SHFILEOPSTRUCTW, SHGFI_ICON,
    SHGFI_LARGEICON,
};
use windows::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, HICON, ICONINFO};

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}

/** COM na thread atual (ícones e atalhos precisam). Repetir não faz mal. */
pub fn com_init() {
    // SAFETY: inicializa COM nesta thread; S_FALSE/RPC_E_CHANGED_MODE são aceitos.
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    }
}

/** Administrador agora (processo elevado). */
pub fn is_admin() -> bool {
    // SAFETY: sem argumentos.
    unsafe { IsUserAnAdmin().as_bool() }
}

/** Destino de um atalho .lnk (None se não der para ler). Precisa de `com_init`. */
pub fn lnk_target(lnk: &Path) -> Option<PathBuf> {
    // SAFETY: objetos COM liberados no drop; buffer de tamanho fixo.
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        let file: IPersistFile = link.cast().ok()?;
        let path = wide(&lnk.to_string_lossy());
        file.Load(PCWSTR(path.as_ptr()), STGM_READ).ok()?;
        let mut buf = [0u16; 1024];
        link.GetPath(&mut buf, std::ptr::null_mut(), 0).ok()?;
        let len = buf.iter().position(|&c| c == 0).unwrap_or(0);
        (len > 0).then(|| PathBuf::from(String::from_utf16_lossy(&buf[..len])))
    }
}

/* ------------------------------ Ícones ------------------------------ */

/** Pixels BGRA de cima para baixo de um bitmap (None se falhar). */
unsafe fn bitmap_bgra(bitmap: HBITMAP) -> Option<(u32, u32, Vec<u8>)> {
    let mut info = BITMAP::default();
    let got = GetObjectW(
        HGDIOBJ(bitmap.0),
        std::mem::size_of::<BITMAP>() as i32,
        Some(&mut info as *mut _ as *mut _),
    );
    if got == 0 || info.bmWidth <= 0 || info.bmHeight <= 0 {
        return None;
    }
    let (w, h) = (info.bmWidth as u32, info.bmHeight as u32);
    let mut bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w as i32,
            biHeight: -(h as i32),
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut pixels = vec![0u8; (w * h * 4) as usize];
    let dc = GetDC(None);
    let lines = GetDIBits(
        dc,
        bitmap,
        0,
        h,
        Some(pixels.as_mut_ptr() as *mut _),
        &mut bmi,
        DIB_RGB_COLORS,
    );
    ReleaseDC(None, dc);
    (lines > 0).then_some((w, h, pixels))
}

/** Ícone → RGBA (ícones antigos sem alfa usam a máscara). */
unsafe fn icon_rgba(icon: HICON) -> Option<(u32, u32, Vec<u8>)> {
    let mut info = ICONINFO::default();
    GetIconInfo(icon, &mut info).ok()?;
    let color = bitmap_bgra(info.hbmColor);
    let mask = bitmap_bgra(info.hbmMask);
    let _ = DeleteObject(HGDIOBJ(info.hbmColor.0));
    let _ = DeleteObject(HGDIOBJ(info.hbmMask.0));
    let (w, h, mut px) = color?;
    let has_alpha = px.chunks(4).any(|p| p[3] != 0);
    for (i, p) in px.chunks_mut(4).enumerate() {
        p.swap(0, 2); // BGRA → RGBA
        if !has_alpha {
            let transparent = mask
                .as_ref()
                .is_some_and(|(_, _, m)| m.get(i * 4).copied().unwrap_or(0) != 0);
            p[3] = if transparent { 0 } else { 255 };
        }
    }
    Some((w, h, px))
}

fn png_data_url(w: u32, h: u32, rgba: &[u8]) -> Option<String> {
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(Cursor::new(&mut out), w, h);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().ok()?;
        writer.write_image_data(rgba).ok()?;
    }
    Some(format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(out)
    ))
}

static ICONS: Mutex<Option<HashMap<String, Option<String>>>> = Mutex::new(None);

/**
 * Ícone 32×32 do arquivo (.exe, .lnk, .ico, .dll) em PNG data URL, como o
 * `app.getFileIcon` do Electron. Fica guardado por caminho.
 */
pub fn file_icon(path: &Path) -> Option<String> {
    let key = path.to_string_lossy().to_lowercase();
    if let Some(hit) = ICONS
        .lock()
        .unwrap()
        .get_or_insert_with(HashMap::new)
        .get(&key)
    {
        return hit.clone();
    }
    let result = if path.exists() {
        // SAFETY: estrutura zerada de saída; ícone destruído depois de copiado.
        unsafe {
            let mut info = SHFILEINFOW::default();
            let wpath = wide(&path.to_string_lossy());
            let ok = SHGetFileInfoW(
                PCWSTR(wpath.as_ptr()),
                FILE_FLAGS_AND_ATTRIBUTES(0),
                Some(&mut info),
                std::mem::size_of::<SHFILEINFOW>() as u32,
                SHGFI_ICON | SHGFI_LARGEICON,
            );
            if ok != 0 && !info.hIcon.is_invalid() {
                let data = icon_rgba(info.hIcon).and_then(|(w, h, px)| png_data_url(w, h, &px));
                let _ = DestroyIcon(info.hIcon);
                data
            } else {
                None
            }
        }
    } else {
        None
    };
    ICONS
        .lock()
        .unwrap()
        .get_or_insert_with(HashMap::new)
        .insert(key, result.clone());
    result
}

/* ------------------------------ Lixeira ------------------------------ */

/** Manda arquivo ou pasta para a Lixeira (sem perguntar nem mostrar janela). */
pub fn trash(path: &Path) -> Result<(), String> {
    let mut from: Vec<u16> = path.to_string_lossy().encode_utf16().collect();
    from.extend([0, 0]);
    let mut op = SHFILEOPSTRUCTW {
        wFunc: FO_DELETE,
        pFrom: PCWSTR(from.as_ptr()),
        fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI).0 as u16,
        ..Default::default()
    };
    // SAFETY: pFrom termina com dois zeros, como a API pede.
    let code = unsafe { SHFileOperationW(&mut op) };
    if code != 0 || op.fAnyOperationsAborted.as_bool() || path.exists() {
        return Err(format!(
            "Não foi possível mover para a Lixeira (código {code})."
        ));
    }
    Ok(())
}

/* ------------------------------ Abrir e esperar ------------------------------ */

/** Abre arquivo, ferramenta ou endereço pelo Windows (como um clique duplo). */
pub fn shell_open(target: &str) -> bool {
    let verb = wide("open");
    let file = wide(target);
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOASYNC,
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(file.as_ptr()),
        nShow: 1,
        ..Default::default()
    };
    // SAFETY: textos vivos até o fim da chamada.
    unsafe { ShellExecuteExW(&mut info).is_ok() }
}

/** Mostra o arquivo selecionado no Explorador. */
pub fn reveal(path: &Path) -> bool {
    use std::os::windows::process::CommandExt;
    // O Explorer só entende /select,"caminho" (aspas só no caminho).
    std::process::Command::new("explorer.exe")
        .raw_arg(format!("/select,\"{}\"", path.display()))
        .spawn()
        .is_ok()
}

pub enum RunResult {
    Exited(u32),
    Cancelled,
    TimedOut,
    Failed(String),
}

/**
 * Abre o programa (com "runas" pede administrador) e espera ele terminar.
 * É o mesmo que o `Start-Process -Wait [-Verb RunAs]` do Electron.
 */
pub fn run_and_wait(file: &str, args: &str, elevate: bool, timeout: Duration) -> RunResult {
    let verb = wide(if elevate { "runas" } else { "open" });
    let wfile = wide(file);
    let wargs = wide(args);
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC,
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(wfile.as_ptr()),
        lpParameters: if args.is_empty() {
            PCWSTR::null()
        } else {
            PCWSTR(wargs.as_ptr())
        },
        nShow: 1,
        ..Default::default()
    };
    // SAFETY: textos vivos até o fim da chamada; o handle é fechado aqui.
    unsafe {
        if let Err(e) = ShellExecuteExW(&mut info) {
            // ERROR_CANCELLED: o usuário recusou o pedido de administrador.
            return if e.code().0 as u32 == 0x8007_04C7 {
                RunResult::Cancelled
            } else {
                RunResult::Failed(e.message())
            };
        }
        let process: HANDLE = info.hProcess;
        if process.is_invalid() {
            return RunResult::Exited(0);
        }
        let waited = WaitForSingleObject(process, timeout.as_millis().min(u32::MAX as u128) as u32);
        let mut code = 0u32;
        let result = if waited == WAIT_OBJECT_0 {
            let _ = GetExitCodeProcess(process, &mut code);
            RunResult::Exited(code)
        } else {
            RunResult::TimedOut
        };
        let _ = CloseHandle(process);
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn icone_de_um_exe_do_windows() {
        com_init();
        let windir = std::env::var("WINDIR").unwrap_or_else(|_| "C:\\Windows".into());
        let url = file_icon(&Path::new(&windir).join("notepad.exe")).expect("ícone");
        assert!(url.starts_with("data:image/png;base64,"));
        assert!(file_icon(Path::new("C:\\nao\\existe.exe")).is_none());
    }
}

/* ------------------------------ Tela Disco ------------------------------ */

/** Janela "Selecionar pasta" do Windows (a pasta nunca vem da tela). */
pub fn pick_folder(title: &str, owner: Option<isize>) -> Option<PathBuf> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::UI::Shell::{
        FileOpenDialog, IFileOpenDialog, FOS_FORCEFILESYSTEM, FOS_PICKFOLDERS, SIGDN_FILESYSPATH,
    };
    com_init();
    // SAFETY: diálogo COM nesta thread; o texto devolvido é liberado com CoTaskMemFree.
    unsafe {
        let dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).ok()?;
        let options = dialog.GetOptions().ok()?;
        dialog
            .SetOptions(options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM)
            .ok()?;
        let wtitle = wide(title);
        let _ = dialog.SetTitle(PCWSTR(wtitle.as_ptr()));
        dialog
            .Show(owner.map(|h| HWND(h as *mut core::ffi::c_void)))
            .ok()?;
        let item = dialog.GetResult().ok()?;
        let name = item.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
        let path = name.to_string().ok();
        CoTaskMemFree(Some(name.0 as *const core::ffi::c_void));
        path.map(PathBuf::from)
    }
}

/**
 * Janela "Salvar como" do Windows: o destino sempre vem daqui, nunca da tela.
 * `filters`: (nome, extensão sem ponto); a primeira é a padrão.
 */
pub fn pick_save_file(
    title: &str,
    default_name: &str,
    filters: &[(String, String)],
    owner: Option<isize>,
) -> Option<PathBuf> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::UI::Shell::Common::COMDLG_FILTERSPEC;
    use windows::Win32::UI::Shell::{
        FileSaveDialog, IFileSaveDialog, FOS_FORCEFILESYSTEM, FOS_OVERWRITEPROMPT,
        SIGDN_FILESYSPATH,
    };
    com_init();
    // SAFETY: diálogo COM nesta thread; os textos ficam vivos até o Show terminar.
    unsafe {
        let dialog: IFileSaveDialog =
            CoCreateInstance(&FileSaveDialog, None, CLSCTX_INPROC_SERVER).ok()?;
        let options = dialog.GetOptions().ok()?;
        dialog
            .SetOptions(options | FOS_FORCEFILESYSTEM | FOS_OVERWRITEPROMPT)
            .ok()?;
        let texts: Vec<(Vec<u16>, Vec<u16>)> = filters
            .iter()
            .map(|(name, ext)| {
                let spec = if ext == "*" {
                    "*.*".to_string()
                } else {
                    format!("*.{ext}")
                };
                (wide(name), wide(&spec))
            })
            .collect();
        let specs: Vec<COMDLG_FILTERSPEC> = texts
            .iter()
            .map(|(name, spec)| COMDLG_FILTERSPEC {
                pszName: PCWSTR(name.as_ptr()),
                pszSpec: PCWSTR(spec.as_ptr()),
            })
            .collect();
        if !specs.is_empty() {
            dialog.SetFileTypes(&specs).ok()?;
        }
        // Sem extensão digitada, o Windows completa com a do filtro escolhido.
        if let Some((_, ext)) = filters.first().filter(|f| f.1 != "*") {
            let wext = wide(ext);
            let _ = dialog.SetDefaultExtension(PCWSTR(wext.as_ptr()));
        }
        let wtitle = wide(title);
        let _ = dialog.SetTitle(PCWSTR(wtitle.as_ptr()));
        let wname = wide(default_name);
        let _ = dialog.SetFileName(PCWSTR(wname.as_ptr()));
        dialog
            .Show(owner.map(|h| HWND(h as *mut core::ffi::c_void)))
            .ok()?;
        let item = dialog.GetResult().ok()?;
        let name = item.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
        let path = name.to_string().ok();
        CoTaskMemFree(Some(name.0 as *const core::ffi::c_void));
        path.map(PathBuf::from)
    }
}

/**
 * Miniatura do Windows (a mesma do Explorer) em RGBA, cabendo em `size`×`size`,
 * como o `nativeImage.createThumbnailFromPath` do Electron. Precisa de COM.
 */
pub fn thumbnail(path: &Path, size: i32) -> Option<(u32, u32, Vec<u8>)> {
    use windows::Win32::Foundation::SIZE;
    use windows::Win32::UI::Shell::{
        IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_RESIZETOFIT,
        SIIGBF_THUMBNAILONLY,
    };
    let wpath = wide(&path.to_string_lossy());
    // SAFETY: item COM do arquivo; o bitmap devolvido é apagado depois de copiado.
    unsafe {
        let factory: IShellItemImageFactory =
            SHCreateItemFromParsingName(PCWSTR(wpath.as_ptr()), None).ok()?;
        let bitmap = factory
            .GetImage(
                SIZE { cx: size, cy: size },
                SIIGBF_RESIZETOFIT | SIIGBF_THUMBNAILONLY,
            )
            .ok()?;
        let pixels = bitmap_bgra(bitmap);
        let _ = DeleteObject(HGDIOBJ(bitmap.0));
        let (w, h, mut px) = pixels?;
        // Fotos vêm sem alfa (tudo 0): opacas.
        let no_alpha = px.chunks(4).all(|p| p[3] == 0);
        for p in px.chunks_mut(4) {
            p.swap(0, 2);
            if no_alpha {
                p[3] = 255;
            }
        }
        Some((w, h, px))
    }
}

/** RGBA → PNG em data URL (miniaturas das fotos parecidas). */
pub fn rgba_png_data_url(w: u32, h: u32, rgba: &[u8]) -> Option<String> {
    png_data_url(w, h, rgba)
}

/** Conta dona do arquivo (`PC\usuário`, `BUILTIN\Administradores`), como o Get-Acl. */
pub fn file_owner(path: &Path) -> Option<String> {
    use windows::core::PWSTR;
    use windows::Win32::Foundation::{LocalFree, ERROR_SUCCESS, HLOCAL};
    use windows::Win32::Security::Authorization::{GetNamedSecurityInfoW, SE_FILE_OBJECT};
    use windows::Win32::Security::{
        LookupAccountSidW, OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID, SID_NAME_USE,
    };
    let wpath = wide(&path.to_string_lossy());
    // SAFETY: buffers locais de tamanho informado; o descritor é liberado com LocalFree.
    unsafe {
        let mut owner = PSID::default();
        let mut descriptor = PSECURITY_DESCRIPTOR::default();
        let err = GetNamedSecurityInfoW(
            PCWSTR(wpath.as_ptr()),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION,
            Some(&mut owner),
            None,
            None,
            None,
            &mut descriptor,
        );
        if err != ERROR_SUCCESS {
            return None;
        }
        let mut name = [0u16; 256];
        let mut domain = [0u16; 256];
        let (mut name_len, mut domain_len) = (name.len() as u32, domain.len() as u32);
        let mut kind = SID_NAME_USE::default();
        let found = LookupAccountSidW(
            PCWSTR::null(),
            owner,
            Some(PWSTR(name.as_mut_ptr())),
            &mut name_len,
            Some(PWSTR(domain.as_mut_ptr())),
            &mut domain_len,
            &mut kind,
        )
        .is_ok();
        let _ = LocalFree(Some(HLOCAL(descriptor.0)));
        if !found {
            return None;
        }
        let name = String::from_utf16_lossy(&name[..name_len as usize]);
        let domain = String::from_utf16_lossy(&domain[..domain_len as usize]);
        Some(if domain.is_empty() {
            name
        } else {
            format!("{domain}\\{name}")
        })
    }
}

/** Bytes na Lixeira (todas as unidades). */
pub fn recycle_bin_size() -> u64 {
    use windows::Win32::UI::Shell::{SHQueryRecycleBinW, SHQUERYRBINFO};
    let mut info = SHQUERYRBINFO {
        cbSize: std::mem::size_of::<SHQUERYRBINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: estrutura de saída com cbSize preenchido.
    match unsafe { SHQueryRecycleBinW(PCWSTR::null(), &mut info) } {
        Ok(()) => info.i64Size.max(0) as u64,
        Err(_) => 0,
    }
}

/** Esvazia a Lixeira (sem perguntar, sem janela, sem som). */
pub fn empty_recycle_bin() -> bool {
    use windows::Win32::UI::Shell::{
        SHEmptyRecycleBinW, SHERB_NOCONFIRMATION, SHERB_NOPROGRESSUI, SHERB_NOSOUND,
    };
    // SAFETY: sem janela dona; todas as unidades.
    unsafe {
        SHEmptyRecycleBinW(
            None,
            PCWSTR::null(),
            SHERB_NOCONFIRMATION | SHERB_NOPROGRESSUI | SHERB_NOSOUND,
        )
        .is_ok()
    }
}
