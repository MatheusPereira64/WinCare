// Limpeza de navegadores e apps, como cleaner.cjs (Electron) + file-walker.cjs:
// mesmos navegadores, perfis, pastas e regras (cookies e histórico só com o
// app fechado; senhas, favoritos e extensões nunca entram). A tela manda só
// os IDs da última varredura, nunca caminhos.
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::{json, Value};
use sysinfo::{ProcessesToUpdate, System};

use crate::i18n::t;

const SAMPLE_LIMIT: usize = 20;
/** Temporário mais novo que isto pode ser de uma instalação em andamento: fica. */
const TEMP_MIN_AGE_MS: u64 = 24 * 60 * 60 * 1000;

/** Só temporários modificados antes deste instante podem ser apagados. */
pub fn temp_cutoff() -> u64 {
    crate::forgotten::now_ms().saturating_sub(TEMP_MIN_AGE_MS)
}

/** %TEMP% e %WINDIR%\Temp. */
pub fn temp_dirs(env: &dyn Fn(&str) -> Option<String>) -> Vec<PathBuf> {
    [
        env("TEMP").map(PathBuf::from),
        env("WINDIR").map(|w| Path::new(&w).join("Temp")),
    ]
    .into_iter()
    .flatten()
    .collect()
}

/** Corte de idade da categoria (só os temporários têm). */
fn cutoff_for(category: &str) -> Option<u64> {
    (category == "temp").then(temp_cutoff)
}

const CHROMIUM_CACHE: &[&str] = &[
    "Cache",
    "Code Cache",
    "GPUCache",
    "DawnCache",
    "DawnWebGPUCache",
    "DawnGraphiteCache",
    "Service Worker/CacheStorage",
    "Service Worker/ScriptCache",
];
const CHROMIUM_COOKIES: &[&str] = &[
    "Network/Cookies",
    "Network/Cookies-journal",
    "Cookies",
    "Cookies-journal",
];
const CHROMIUM_HISTORY: &[&str] = &["History", "History-journal", "Visited Links", "Top Sites"];
const ELECTRON_APP_CACHE: &[&str] = &["Cache", "Code Cache", "GPUCache"];

/** (id, nome, base, pasta, processo) */
const CHROMIUM_BROWSERS: &[(&str, &str, &str, &str, &str)] = &[
    (
        "chrome",
        "Google Chrome",
        "LOCALAPPDATA",
        "Google/Chrome/User Data",
        "chrome.exe",
    ),
    (
        "edge",
        "Microsoft Edge",
        "LOCALAPPDATA",
        "Microsoft/Edge/User Data",
        "msedge.exe",
    ),
    (
        "brave",
        "Brave",
        "LOCALAPPDATA",
        "BraveSoftware/Brave-Browser/User Data",
        "brave.exe",
    ),
    (
        "vivaldi",
        "Vivaldi",
        "LOCALAPPDATA",
        "Vivaldi/User Data",
        "vivaldi.exe",
    ),
];
const OPERA_BROWSERS: &[(&str, &str, &str, &str)] = &[
    ("opera", "Opera", "Opera Software/Opera Stable", "opera.exe"),
    (
        "opera-gx",
        "Opera GX",
        "Opera Software/Opera GX Stable",
        "opera.exe",
    ),
];
/** (id, nome, base, pasta, entradas extras além do cache do Electron, processo) */
type AppCache = (
    &'static str,
    &'static str,
    &'static str,
    &'static str,
    &'static [&'static str],
    &'static str,
);
const APP_CACHES: &[AppCache] = &[
    (
        "discord",
        "Discord",
        "APPDATA",
        "discord",
        &[],
        "discord.exe",
    ),
    ("slack", "Slack", "APPDATA", "Slack", &[], "slack.exe"),
    (
        "vscode",
        "Visual Studio Code",
        "APPDATA",
        "Code",
        &["CachedData"],
        "code.exe",
    ),
    (
        "spotify",
        "Spotify",
        "LOCALAPPDATA",
        "Spotify/Browser",
        &[],
        "spotify.exe",
    ),
    ("steam", "Steam", "LOCALAPPDATA", "Steam", &[], "steam.exe"),
    (
        "teams",
        "Microsoft Teams",
        "LOCALAPPDATA",
        "Packages/MSTeams_8wekyb3d8bbwe/LocalCache/Microsoft/MSTeams/EBWebView/Default",
        &[],
        "ms-teams.exe",
    ),
    (
        "teams-classic",
        "",
        "APPDATA",
        "Microsoft/Teams",
        &[],
        "teams.exe",
    ),
];

#[derive(Clone)]
struct Target {
    id: String,
    app_id: String,
    app_name: String,
    app_kind: &'static str,
    process: String,
    profile: String,
    category: &'static str,
    paths: Vec<PathBuf>,
}

fn join_all(base: &Path, entries: &[&str]) -> Vec<PathBuf> {
    entries
        .iter()
        .map(|e| base.join(e.replace('/', "\\")))
        .collect()
}

/** Nome amigável dos perfis Chromium ("Local State"); senão o nome da pasta. */
fn profile_names(user_data: &Path) -> HashMap<String, String> {
    let Ok(raw) = fs::read_to_string(user_data.join("Local State")) else {
        return HashMap::new();
    };
    let Ok(state) = serde_json::from_str::<Value>(&raw) else {
        return HashMap::new();
    };
    state["profile"]["info_cache"]
        .as_object()
        .map(|cache| {
            cache
                .iter()
                .filter_map(|(k, v)| Some((k.clone(), v["name"].as_str()?.to_string())))
                .collect()
        })
        .unwrap_or_default()
}

fn dirs_in(dir: &Path) -> Vec<String> {
    fs::read_dir(dir)
        .map(|entries| {
            entries
                .flatten()
                .filter(|e| e.file_type().is_ok_and(|k| k.is_dir()))
                .map(|e| e.file_name().to_string_lossy().to_string())
                .collect()
        })
        .unwrap_or_default()
}

fn is_chromium_profile(name: &str) -> bool {
    name == "Default"
        || name
            .strip_prefix("Profile ")
            .is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()))
}

fn targets(env: &dyn Fn(&str) -> Option<String>) -> Vec<Target> {
    let mut out = Vec::new();
    let mut add =
        |app: (&str, &str, &'static str, &str), profile: &str, category: &'static str, paths| {
            out.push(Target {
                id: format!("{}|{profile}|{category}", app.0),
                app_id: app.0.into(),
                app_name: app.1.into(),
                app_kind: app.2,
                process: app.3.into(),
                profile: profile.into(),
                category,
                paths,
            })
        };

    for &(id, name, base, dir, process) in CHROMIUM_BROWSERS {
        let Some(base) = env(base) else { continue };
        let user_data = Path::new(&base).join(dir.replace('/', "\\"));
        let names = profile_names(&user_data);
        let mut profiles: Vec<String> = dirs_in(&user_data)
            .into_iter()
            .filter(|d| is_chromium_profile(d))
            .collect();
        profiles.sort();
        for profile in profiles {
            let dir = user_data.join(&profile);
            let label = names.get(&profile).cloned().unwrap_or(profile);
            let app = (id, name, "browser", process);
            add(app, &label, "cache", join_all(&dir, CHROMIUM_CACHE));
            add(app, &label, "cookies", join_all(&dir, CHROMIUM_COOKIES));
            add(app, &label, "history", join_all(&dir, CHROMIUM_HISTORY));
        }
    }

    if let Some(appdata) = env("APPDATA") {
        let default = t("Padrão");
        for &(id, name, dir, process) in OPERA_BROWSERS {
            let app = (id, name, "browser", process);
            let roaming = Path::new(&appdata).join(dir.replace('/', "\\"));
            if let Some(local) = env("LOCALAPPDATA") {
                let local = Path::new(&local).join(dir.replace('/', "\\"));
                add(app, &default, "cache", join_all(&local, CHROMIUM_CACHE));
            }
            add(
                app,
                &default,
                "cookies",
                join_all(&roaming, CHROMIUM_COOKIES),
            );
            add(
                app,
                &default,
                "history",
                join_all(&roaming, CHROMIUM_HISTORY),
            );
        }

        // Firefox: places.sqlite guarda histórico E favoritos, então não é apagado.
        let profiles_dir = Path::new(&appdata).join("Mozilla\\Firefox\\Profiles");
        let mut profiles = dirs_in(&profiles_dir);
        profiles.sort();
        for entry in profiles {
            let label = entry
                .split_once('.')
                .map(|(_, rest)| rest.to_string())
                .filter(|r| !r.is_empty())
                .unwrap_or_else(|| entry.clone());
            let app = ("firefox", "Mozilla Firefox", "browser", "firefox.exe");
            if let Some(local) = env("LOCALAPPDATA") {
                let local = Path::new(&local)
                    .join("Mozilla\\Firefox\\Profiles")
                    .join(&entry);
                add(
                    app,
                    &label,
                    "cache",
                    join_all(&local, &["cache2", "startupCache", "thumbnails"]),
                );
            }
            let roaming = profiles_dir.join(&entry);
            add(
                app,
                &label,
                "cookies",
                join_all(
                    &roaming,
                    &["cookies.sqlite", "cookies.sqlite-wal", "cookies.sqlite-shm"],
                ),
            );
        }
    }

    let teams_classic = t("Microsoft Teams (clássico)");
    for &(id, name, base, dir, extra, process) in APP_CACHES {
        let Some(base) = env(base) else { continue };
        let name = if name.is_empty() {
            teams_classic.as_str()
        } else {
            name
        };
        let root = Path::new(&base).join(dir.replace('/', "\\"));
        let mut entries: Vec<&str> = if id == "steam" {
            vec!["htmlcache"]
        } else {
            ELECTRON_APP_CACHE.to_vec()
        };
        entries.extend_from_slice(extra);
        add(
            (id, name, "app", process),
            "",
            "cache",
            join_all(&root, &entries),
        );
    }
    out
}

/* ------------------------------ Medir e apagar ------------------------------ */

pub struct Measured {
    pub size: u64,
    pub files: u64,
    pub samples: Vec<(PathBuf, u64)>,
}

/** Soma arquivos sem seguir atalhos de pasta (symlinks/junctions). */
pub fn measure(paths: &[PathBuf], sample_limit: usize) -> Measured {
    measure_older(paths, sample_limit, None)
}

/** Como `measure`, mas só conta arquivos modificados até `cutoff_ms`. */
pub fn measure_older(paths: &[PathBuf], sample_limit: usize, cutoff_ms: Option<u64>) -> Measured {
    let recent =
        |meta: &fs::Metadata| cutoff_ms.is_some_and(|c| crate::forgotten::modified_ms(meta) > c);
    let mut m = Measured {
        size: 0,
        files: 0,
        samples: Vec::new(),
    };
    let mut stack: Vec<PathBuf> = Vec::new();
    let add = |m: &mut Measured, path: PathBuf, size: u64| {
        m.size += size;
        m.files += 1;
        if sample_limit > 0 {
            m.samples.push((path, size));
            if m.samples.len() > sample_limit * 4 {
                m.samples.sort_by_key(|s| std::cmp::Reverse(s.1));
                m.samples.truncate(sample_limit);
            }
        }
    };
    for target in paths {
        let Ok(meta) = fs::symlink_metadata(target) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            stack.push(target.clone());
        } else if !recent(&meta) {
            add(&mut m, target.clone(), meta.len());
        }
    }
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_symlink() {
                continue;
            }
            if kind.is_dir() {
                stack.push(entry.path());
            } else if let Ok(meta) = entry.metadata() {
                if !recent(&meta) {
                    add(&mut m, entry.path(), meta.len());
                }
            }
        }
    }
    m.samples.sort_by_key(|s| std::cmp::Reverse(s.1));
    m.samples.truncate(sample_limit);
    m
}

#[derive(Default)]
pub struct Removed {
    pub freed: u64,
    pub removed: u64,
    pub skipped: u64,
}

/** Apaga o conteúdo (a pasta-alvo fica); arquivo em uso é pulado e contado. */
pub fn remove_contents(paths: &[PathBuf]) -> Removed {
    remove_paths(paths, None, false)
}

/**
 * Como `remove_contents`, mas só arquivos modificados antes de `cutoff_ms`
 * (os mais novos contam como pulados) e, com `dry_run`, só conta.
 */
pub fn remove_paths(paths: &[PathBuf], cutoff_ms: Option<u64>, dry_run: bool) -> Removed {
    let opts = (cutoff_ms, dry_run);
    fn clear_dir(dir: &Path, r: &mut Removed, opts: (Option<u64>, bool)) {
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_symlink() {
                continue;
            }
            let path = entry.path();
            if kind.is_dir() {
                // Lido antes: apagar o conteúdo muda a data da própria pasta.
                let recent = opts.0.is_some_and(|c| {
                    entry
                        .metadata()
                        .map_or(true, |m| crate::forgotten::modified_ms(&m) > c)
                });
                clear_dir(&path, r, opts);
                if !opts.1 && !recent {
                    let _ = fs::remove_dir(&path);
                }
            } else {
                remove_file(&path, r, opts);
            }
        }
    }
    fn remove_file(path: &Path, r: &mut Removed, (cutoff, dry_run): (Option<u64>, bool)) {
        let Ok(meta) = fs::symlink_metadata(path) else {
            return;
        };
        if cutoff.is_some_and(|c| crate::forgotten::modified_ms(&meta) > c) {
            r.skipped += 1;
            return;
        }
        let size = meta.len();
        let result = if dry_run {
            Ok(())
        } else {
            fs::remove_file(path)
        };
        match result {
            Ok(()) => {
                r.freed += size;
                r.removed += 1;
            }
            Err(_) => r.skipped += 1,
        }
    }
    let mut r = Removed::default();
    for target in paths {
        let Ok(meta) = fs::symlink_metadata(target) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            clear_dir(target, &mut r, opts);
        } else {
            remove_file(target, &mut r, opts);
        }
    }
    r
}

fn running_processes() -> HashSet<String> {
    let Ok(mut sys) = System::new() else {
        return HashSet::new();
    };
    sys.refresh_processes(ProcessesToUpdate::All, true);
    sys.processes()
        .values()
        .map(|p| p.name().to_string_lossy().to_lowercase())
        .collect()
}

/**
 * Limpeza agendada (como runScheduledCleanup do Electron): temporários com
 * mais de 24 h e caches dos apps que estão fechados. Cookies e histórico não.
 */
pub fn scheduled_cleanup(dry_run: bool) -> Removed {
    let mut total = Removed::default();
    let mut merge = |r: Removed| {
        total.freed += r.freed;
        total.removed += r.removed;
        total.skipped += r.skipped;
    };
    merge(remove_paths(
        &temp_dirs(&env_var),
        Some(temp_cutoff()),
        dry_run,
    ));
    let running = running_processes();
    for target in targets(&env_var) {
        if target.category != "cache" || running.contains(&target.process) {
            continue;
        }
        merge(remove_paths(&target.paths, None, dry_run));
    }
    total
}

/** Resultado da última varredura: apagar só aceita IDs daqui. */
static LAST_SCAN: Mutex<Option<HashMap<String, Target>>> = Mutex::new(None);

fn env_var(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.is_empty())
}

/** Onde o Windows diz que o programa está (o mesmo que "Executar" usa). */
fn registered_exe(process: &str) -> Option<PathBuf> {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    use winreg::RegKey;
    let key = format!("SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\{process}");
    [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE]
        .into_iter()
        .find_map(|hive| {
            let value: String = RegKey::predef(hive)
                .open_subkey(&key)
                .ok()?
                .get_value("")
                .ok()?;
            let path = PathBuf::from(value.trim().trim_matches('"'));
            path.is_file().then_some(path)
        })
}

/** (id, base, caminho) dos apps que não se registram em "App Paths". */
const KNOWN_EXES: &[(&str, &str, &str)] = &[
    ("discord", "LOCALAPPDATA", "Discord\\app.ico"),
    ("slack", "LOCALAPPDATA", "slack\\slack.exe"),
    (
        "vscode",
        "LOCALAPPDATA",
        "Programs\\Microsoft VS Code\\Code.exe",
    ),
    ("vscode", "ProgramFiles", "Microsoft VS Code\\Code.exe"),
    ("spotify", "APPDATA", "Spotify\\Spotify.exe"),
    ("steam", "ProgramFiles(x86)", "Steam\\steam.exe"),
    ("opera", "LOCALAPPDATA", "Programs\\Opera\\opera.exe"),
    ("opera-gx", "LOCALAPPDATA", "Programs\\Opera GX\\opera.exe"),
];

fn app_exe(target: &Target, env: &dyn Fn(&str) -> Option<String>) -> Option<PathBuf> {
    KNOWN_EXES
        .iter()
        .filter(|(id, _, _)| *id == target.app_id)
        .filter_map(|(_, base, rel)| Some(Path::new(&env(base)?).join(rel)))
        .find(|p| p.is_file())
        // Opera e Opera GX têm o mesmo processo: o registro não diz qual é qual.
        .or_else(|| {
            (!target.process.is_empty() && !target.app_id.starts_with("opera"))
                .then(|| registered_exe(&target.process))
                .flatten()
        })
}

pub fn scan() -> Value {
    let running = running_processes();
    let mut items = Vec::new();
    let mut next = HashMap::new();
    let temp = Target {
        id: "windows||temp".into(),
        app_id: "windows".into(),
        app_name: t("Arquivos temporários"),
        app_kind: "system",
        process: String::new(),
        profile: String::new(),
        category: "temp",
        paths: temp_dirs(&env_var),
    };
    for target in std::iter::once(temp).chain(targets(&env_var)) {
        let m = measure_older(&target.paths, SAMPLE_LIMIT, cutoff_for(target.category));
        if m.size == 0 {
            continue;
        }
        items.push(json!({
            "id": target.id,
            "appId": target.app_id,
            "appName": target.app_name,
            "appKind": target.app_kind,
            "profile": target.profile,
            "category": target.category,
            "sizeBytes": m.size,
            "fileCount": m.files,
            "samples": m.samples.iter().map(|(p, s)| json!({ "path": p.to_string_lossy(), "sizeBytes": s })).collect::<Vec<_>>(),
            "running": running.contains(&target.process),
            "icon": app_exe(&target, &env_var).and_then(|p| crate::winshell::file_icon(&p)),
        }));
        next.insert(target.id.clone(), target);
    }
    *LAST_SCAN.lock().unwrap() = Some(next);
    json!({ "ok": true, "items": items })
}

/** Cookies e histórico são bancos SQLite: apagar com o app aberto pode corrompê-los. */
fn requires_closed_app(category: &str) -> bool {
    !matches!(category, "cache" | "temp")
}

pub fn clean(ids: &[String]) -> Value {
    let running = running_processes();
    let scan = LAST_SCAN.lock().unwrap().clone().unwrap_or_default();
    let (mut freed, mut removed, mut skipped) = (0u64, 0u64, 0u64);
    let mut blocked: Vec<String> = Vec::new();
    let mut apps: Vec<String> = Vec::new();
    for id in ids {
        let Some(target) = scan.get(id) else { continue };
        if requires_closed_app(target.category) && running.contains(&target.process) {
            if !blocked.contains(&target.app_name) {
                blocked.push(target.app_name.clone());
            }
            continue;
        }
        let r = remove_paths(&target.paths, cutoff_for(target.category), false);
        if r.removed > 0 && !apps.contains(&target.app_name) {
            apps.push(target.app_name.clone());
        }
        freed += r.freed;
        removed += r.removed;
        skipped += r.skipped;
    }
    json!({
        "ok": true,
        "freedBytes": freed,
        "removed": removed,
        "skipped": skipped,
        "blocked": blocked,
        "apps": apps,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("wincare-cleaner-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn perfis_e_pastas_como_no_electron() {
        let local = temp_dir("local");
        let chrome = local.join("Google\\Chrome\\User Data");
        for p in ["Default", "Profile 2", "System Profile", "Guest Profile"] {
            fs::create_dir_all(chrome.join(p)).unwrap();
        }
        fs::write(
            chrome.join("Local State"),
            r#"{"profile":{"info_cache":{"Profile 2":{"name":"Trabalho"}}}}"#,
        )
        .unwrap();
        let env =
            |name: &str| (name == "LOCALAPPDATA").then(|| local.to_string_lossy().to_string());
        let list = targets(&env);
        let chrome: Vec<&Target> = list.iter().filter(|t| t.app_id == "chrome").collect();
        assert_eq!(chrome.len(), 6); // 2 perfis × cache, cookies, histórico
        assert!(chrome.iter().any(|t| t.id == "chrome|Trabalho|history"));
        // Senhas e favoritos nunca entram.
        assert!(list
            .iter()
            .flat_map(|t| &t.paths)
            .all(|p| !p.ends_with("Login Data") && !p.ends_with("Bookmarks")));
        assert!(!requires_closed_app("cache") && !requires_closed_app("temp"));
        assert!(requires_closed_app("cookies") && requires_closed_app("history"));
        let _ = fs::remove_dir_all(local);
    }

    /** Um instalador aberto agora não pode perder os arquivos dele. */
    #[test]
    fn temporario_recente_fica() {
        let dir = temp_dir("recente");
        fs::create_dir_all(dir.join("instalador\\vazia")).unwrap();
        fs::write(dir.join("instalador\\novo.bin"), vec![0u8; 300]).unwrap();
        let paths = vec![dir.clone()];
        assert_eq!(measure_older(&paths, 5, Some(temp_cutoff())).files, 0);
        let r = remove_paths(&paths, Some(temp_cutoff()), false);
        assert_eq!((r.freed, r.removed, r.skipped), (0, 0, 1));
        assert!(dir.join("instalador\\novo.bin").exists());
        assert!(dir.join("instalador\\vazia").exists());
        // Passado o prazo, entra na conta e sai.
        let depois = crate::forgotten::now_ms() + 60_000;
        assert_eq!(measure_older(&paths, 5, Some(depois)).size, 300);
        assert_eq!(remove_paths(&paths, Some(depois), false).freed, 300);
        assert!(!dir.join("instalador").exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn mede_e_apaga_o_conteudo() {
        let dir = temp_dir("walk");
        fs::create_dir_all(dir.join("Cache\\sub")).unwrap();
        fs::write(dir.join("Cache\\a.bin"), vec![0u8; 1000]).unwrap();
        fs::write(dir.join("Cache\\sub\\b.bin"), vec![0u8; 500]).unwrap();
        let paths = vec![dir.join("Cache"), dir.join("nao-existe")];
        let m = measure(&paths, 1);
        assert_eq!((m.size, m.files, m.samples.len()), (1500, 2, 1));
        let r = remove_contents(&paths);
        assert_eq!((r.freed, r.removed, r.skipped), (1500, 2, 0));
        assert!(dir.join("Cache").exists() && !dir.join("Cache\\sub").exists());
        let _ = fs::remove_dir_all(dir);
    }
}
