// "Arquivos esquecidos" da tela Limpeza, como scanForgotten/trashFiles/reveal
// de electron/storage-explorer.cjs e as regras de electron/file-rules.cjs:
// instaladores com mais de 14 dias em Downloads e na Área de Trabalho, e
// downloads antigos (90 dias, 180 dias ou 1 ano). A tela manda só os ids "g…"
// da última verificação; remover = Lixeira, e nunca em pasta de sistema ou de
// programa.
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

use crate::i18n::t;
use crate::winshell;

const DAY_MS: u64 = 24 * 60 * 60 * 1000;
const INSTALLER_MIN_DAYS: u64 = 14;
const MAX_VISITED: usize = 50_000;
const MAX_ITEMS: usize = 300;

const CATEGORIES: &[(&str, &[&str])] = &[
    (
        "video",
        &[
            "mp4", "mkv", "avi", "mov", "wmv", "flv", "webm", "m4v", "mpg", "mpeg", "ts", "3gp",
        ],
    ),
    (
        "image",
        &[
            "jpg", "jpeg", "png", "gif", "bmp", "tif", "tiff", "webp", "heic", "heif", "raw",
            "cr2", "nef", "arw", "dng", "psd",
        ],
    ),
    (
        "audio",
        &[
            "mp3", "wav", "flac", "aac", "ogg", "m4a", "wma", "opus", "aiff",
        ],
    ),
    (
        "document",
        &[
            "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "txt", "rtf",
            "epub", "csv",
        ],
    ),
    (
        "archive",
        &[
            "zip", "rar", "7z", "tar", "gz", "bz2", "xz", "tgz", "cab", "zst",
        ],
    ),
    (
        "installer",
        &["exe", "msi", "msix", "msixbundle", "appx", "appxbundle"],
    ),
    (
        "diskImage",
        &["iso", "img", "vhd", "vhdx", "vmdk", "dmg", "wim", "esd"],
    ),
];

pub fn category_of(name: &str) -> &'static str {
    let ext = Path::new(name)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    if ext.is_empty() || ext.len() > 12 {
        return "other";
    }
    CATEGORIES
        .iter()
        .find(|(_, exts)| exts.contains(&ext.as_str()))
        .map(|(c, _)| *c)
        .unwrap_or("other")
}

/* ------------------------------ Segurança ------------------------------ */

fn lower(p: &str) -> String {
    p.replace('/', "\\").trim_end_matches('\\').to_lowercase()
}

fn is_inside(child: &str, parent: &str) -> bool {
    child == parent || child.starts_with(&format!("{parent}\\"))
}

fn env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.is_empty())
}

/** Pastas onde nada é apagado pelas telas de arquivos (Windows e programas). */
fn system_roots() -> Vec<String> {
    let drive = env("SystemDrive")
        .unwrap_or_else(|| "C:".into())
        .to_lowercase();
    let mut roots: Vec<String> = [
        env("WINDIR"),
        env("ProgramFiles"),
        env("ProgramFiles(x86)"),
        env("ProgramW6432"),
        env("ProgramData"),
        env("APPDATA"),
        env("LOCALAPPDATA"),
        env("USERPROFILE").map(|u| format!("{u}\\AppData")),
    ]
    .into_iter()
    .flatten()
    .map(|p| lower(&p))
    .collect();
    for dir in [
        "$recycle.bin",
        "system volume information",
        "recovery",
        "boot",
        "$windows.~bt",
        "$windows.~ws",
        "windows.old",
    ] {
        roots.push(format!("{drive}\\{dir}"));
    }
    roots
}

/** Pode ir para a Lixeira a partir das telas de arquivos? */
pub fn is_user_deletable(target: &str) -> bool {
    let p = lower(target);
    let b = p.as_bytes();
    if b.len() < 4 || !b[0].is_ascii_alphabetic() || b[1] != b':' || b[2] != b'\\' {
        return false;
    }
    if p.split('\\').any(|s| s.is_empty() || s == "." || s == "..") {
        return false;
    }
    let name = p.rsplit('\\').next().unwrap_or("");
    if [
        "pagefile.sys",
        "hiberfil.sys",
        "swapfile.sys",
        "dumpstack.log",
    ]
    .contains(&name)
    {
        return false;
    }
    if p[3..].starts_with('$') || p.contains("\\windowsapps\\") || p.ends_with("\\windowsapps") {
        return false;
    }
    !system_roots().iter().any(|root| is_inside(&p, root))
}

/* ------------------------------ Verificação ------------------------------ */

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn modified_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|m| m.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/** Arquivos até `max_depth` pastas abaixo, sem seguir atalhos de pasta. */
fn walk_shallow(root: &Path, max_depth: usize, visit: &mut dyn FnMut(PathBuf, &fs::Metadata)) {
    let mut stack = vec![(root.to_path_buf(), 0usize)];
    let mut visited = 0usize;
    while let Some((dir, depth)) = stack.pop() {
        if visited >= MAX_VISITED {
            break;
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            visited += 1;
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_symlink() {
                continue;
            }
            if kind.is_dir() {
                if depth < max_depth {
                    stack.push((entry.path(), depth + 1));
                }
            } else if let Ok(meta) = entry.metadata() {
                visit(entry.path(), &meta);
            }
        }
    }
}

/** id "g…" → (caminho, tamanho) da última verificação. */
static FOUND: Mutex<Option<HashMap<String, (PathBuf, u64)>>> = Mutex::new(None);

fn age_days(age: &str) -> Option<u64> {
    match age {
        "90d" => Some(90),
        "180d" => Some(180),
        "1y" => Some(365),
        _ => None,
    }
}

pub fn scan(age: &str, downloads: Option<PathBuf>, desktop: Option<PathBuf>) -> Value {
    scan_with(age, downloads, desktop, &is_user_deletable)
}

fn scan_with(
    age: &str,
    downloads: Option<PathBuf>,
    desktop: Option<PathBuf>,
    deletable: &dyn Fn(&str) -> bool,
) -> Value {
    let age = if age_days(age).is_some() { age } else { "180d" };
    let now = now_ms();
    let cutoff = now.saturating_sub(age_days(age).unwrap_or(180) * DAY_MS);
    let mut installers: Vec<Value> = Vec::new();
    let mut old_downloads: Vec<Value> = Vec::new();
    let mut found = HashMap::new();
    let roots = [
        (downloads, "Downloads".to_string()),
        (desktop, t("Área de Trabalho")),
    ];
    for (root, where_) in roots {
        let Some(root) = root.filter(|r| r.is_dir()) else {
            continue;
        };
        let is_downloads = where_ == "Downloads";
        walk_shallow(&root, 3, &mut |path, meta| {
            let full = path.to_string_lossy().to_string();
            if !deletable(&full) {
                return;
            }
            let name = path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default();
            let modified = modified_ms(meta);
            let installer = category_of(&name) == "installer"
                && now.saturating_sub(modified) >= INSTALLER_MIN_DAYS * DAY_MS;
            let list = if installer {
                &mut installers
            } else if is_downloads && modified <= cutoff {
                &mut old_downloads
            } else {
                return;
            };
            let id = format!("g{}", found.len() + 1);
            found.insert(id.clone(), (path.clone(), meta.len()));
            list.push(json!({
                "id": id,
                "name": name,
                "path": full,
                "where": where_,
                "sizeBytes": meta.len(),
                "modifiedAt": modified,
                "category": category_of(&name),
            }));
        });
    }
    let size = |v: &Value| v["sizeBytes"].as_u64().unwrap_or(0);
    installers.sort_by_key(|v| std::cmp::Reverse(size(v)));
    old_downloads.sort_by_key(|v| std::cmp::Reverse(size(v)));
    let installers_bytes: u64 = installers.iter().map(size).sum();
    let old_bytes: u64 = old_downloads.iter().map(size).sum();
    installers.truncate(MAX_ITEMS);
    old_downloads.truncate(MAX_ITEMS);
    *FOUND.lock().unwrap() = Some(found);
    json!({
        "ok": true,
        "age": age,
        "installers": installers,
        "oldDownloads": old_downloads,
        "installersBytes": installers_bytes,
        "oldDownloadsBytes": old_bytes,
    })
}

fn lookup(id: &str) -> Option<(PathBuf, u64)> {
    FOUND.lock().unwrap().as_ref()?.get(id).cloned()
}

/** Lixeira (recuperável). Só ids "g…" da última verificação. */
pub fn trash(ids: &[String]) -> Value {
    if ids.is_empty() {
        return json!({ "ok": false, "reason": t("Nada selecionado.") });
    }
    let (mut removed, mut freed) = (0u64, 0u64);
    let mut failed = Vec::new();
    for id in ids.iter().take(2000) {
        let Some((path, _)) = lookup(id) else {
            failed.push(json!({ "id": id, "name": "?", "reason": t("Item não encontrado.") }));
            continue;
        };
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        if !is_user_deletable(&path.to_string_lossy()) {
            failed.push(json!({
                "id": id,
                "name": name,
                "reason": t("Arquivo de sistema ou de programa: o WinCare não remove."),
            }));
            continue;
        }
        let meta = fs::symlink_metadata(&path);
        let result = match &meta {
            Ok(m) if m.is_file() => winshell::trash(&path),
            Ok(_) => Err(t("Não é um arquivo.")),
            Err(e) => Err(e.to_string()),
        };
        match result {
            Ok(()) => {
                removed += 1;
                freed += meta.map(|m| m.len()).unwrap_or(0);
                if let Some(map) = FOUND.lock().unwrap().as_mut() {
                    map.remove(id);
                }
            }
            Err(reason) => failed.push(json!({ "id": id, "name": name, "reason": reason })),
        }
    }
    json!({
        "ok": removed > 0 || failed.is_empty(),
        "removed": removed,
        "freedBytes": freed,
        "failed": failed,
    })
}

pub fn reveal(id: &str) -> Value {
    match lookup(id) {
        Some((path, _)) => json!({ "ok": winshell::reveal(&path) }),
        None => json!({ "ok": false, "reason": t("Item não encontrado.") }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn categorias() {
        assert_eq!(category_of("Setup.EXE"), "installer");
        assert_eq!(category_of("foto.heic"), "image");
        assert_eq!(category_of("sem-extensao"), "other");
    }

    #[test]
    fn so_arquivos_do_usuario() {
        let windir = env("WINDIR").unwrap_or_else(|| "C:\\Windows".into());
        assert!(!is_user_deletable(&format!("{windir}\\notepad.exe")));
        assert!(!is_user_deletable("C:\\pagefile.sys"));
        assert!(!is_user_deletable("C:\\$Recycle.Bin\\x"));
        assert!(!is_user_deletable("relativo.txt"));
        assert!(!is_user_deletable("C:\\Users\\x\\..\\..\\Windows\\a"));
        if let Some(local) = env("LOCALAPPDATA") {
            assert!(!is_user_deletable(&format!("{local}\\app\\x.exe")));
        }
        assert!(is_user_deletable("D:\\Downloads\\setup.exe"));
    }

    #[test]
    fn instaladores_e_downloads_antigos() {
        let base = std::env::temp_dir().join(format!("wincare-forgotten-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let downloads = base.join("Downloads");
        fs::create_dir_all(downloads.join("sub")).unwrap();
        let old = SystemTime::now() - std::time::Duration::from_secs(400 * 86_400);
        let write = |name: &str, when: SystemTime| {
            let p = downloads.join(name);
            fs::write(&p, vec![0u8; 10]).unwrap();
            fs::File::options()
                .write(true)
                .open(&p)
                .unwrap()
                .set_modified(when)
                .unwrap();
        };
        write("velho-setup.exe", old);
        write("novo-setup.exe", SystemTime::now());
        write("sub\\relatorio.pdf", old);
        write("recente.pdf", SystemTime::now());
        // %TEMP% fica dentro de %LOCALAPPDATA% (área de sistema): a checagem
        // de pasta protegida tem teste próprio acima.
        let r = scan_with("180d", Some(downloads.clone()), None, &|_| true);
        assert_eq!(r["installers"].as_array().unwrap().len(), 1);
        assert_eq!(r["oldDownloads"].as_array().unwrap().len(), 1);
        assert_eq!(r["installers"][0]["name"], "velho-setup.exe");
        assert_eq!(
            trash(&["g999".into()])["failed"][0]["reason"],
            t("Item não encontrado.")
        );
        let _ = fs::remove_dir_all(base);
    }
}
