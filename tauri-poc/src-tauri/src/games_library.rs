// Biblioteca de jogos instalados, lida dos arquivos que as lojas deixam no disco
// (nada é aberto nem enviado para fora):
// - Steam: libraryfolders.vdf + appmanifest_*.acf de cada biblioteca;
// - Epic: manifestos *.item em ProgramData;
// - GOG: registro (GOG.com\Games);
// - Xbox / Microsoft Store: pastas X:\XboxGames\<jogo>\Content;
// - Battle.net, EA, Ubisoft e Riot: "Programas instalados" do Windows pelo fabricante.
//
// Serve para dar o nome certo ao jogo aberto (o exe está dentro da pasta de
// instalação) e para a lista da aba Gamer.
use std::path::{Path, PathBuf};

use serde_json::{json, Value};
use winreg::enums::{
    HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_32KEY, KEY_WOW64_64KEY,
};
use winreg::RegKey;

#[derive(Clone, Debug, PartialEq)]
pub struct Game {
    pub id: String,
    pub name: String,
    /** steam · epic · gog · xbox · battlenet · ea · ubisoft · riot */
    pub store: &'static str,
    pub install_dir: String,
    pub size_bytes: Option<u64>,
}

impl Game {
    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "name": self.name,
            "store": self.store,
            "installDir": self.install_dir,
            "sizeBytes": self.size_bytes,
        })
    }
}

/* ------------------------------ Steam (VDF) ------------------------------ */

/** Textos entre aspas de um arquivo VDF/ACF, com \\ e \" desfeitos. */
pub fn vdf_tokens(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        if c != '"' {
            continue;
        }
        let mut token = String::new();
        while let Some(c) = chars.next() {
            match c {
                '\\' => {
                    if let Some(next) = chars.next() {
                        token.push(next);
                    }
                }
                '"' => break,
                _ => token.push(c),
            }
        }
        out.push(token);
    }
    out
}

/** Primeiro valor da chave (sem diferenciar maiúsculas). */
pub fn vdf_value<'a>(tokens: &'a [String], key: &str) -> Option<&'a str> {
    tokens
        .windows(2)
        .find(|w| w[0].eq_ignore_ascii_case(key))
        .map(|w| w[1].as_str())
}

/** Todas as pastas "path" do libraryfolders.vdf. */
pub fn steam_library_paths(vdf: &str) -> Vec<String> {
    let tokens = vdf_tokens(vdf);
    tokens
        .windows(2)
        .filter(|w| w[0].eq_ignore_ascii_case("path"))
        .map(|w| w[1].clone())
        .collect()
}

/** Ferramentas da Steam que não são jogos. */
fn steam_tool(app_id: &str, name: &str) -> bool {
    const TOOLS: &[&str] = &[
        "228980", "1070560", "1391110", "1628350", "250820", "1493710",
    ];
    let lower = name.to_lowercase();
    TOOLS.contains(&app_id)
        || lower.contains("redistributable")
        || lower.starts_with("proton ")
        || lower.starts_with("steam linux runtime")
        || lower == "steamvr"
}

pub fn parse_steam_manifest(acf: &str, library: &Path) -> Option<Game> {
    let tokens = vdf_tokens(acf);
    let app_id = vdf_value(&tokens, "appid")?.to_string();
    let name = vdf_value(&tokens, "name")?.trim().to_string();
    let dir = vdf_value(&tokens, "installdir")?;
    if name.is_empty() || dir.is_empty() || steam_tool(&app_id, &name) {
        return None;
    }
    let install_dir = library.join("steamapps").join("common").join(dir);
    Some(Game {
        id: format!("steam:{app_id}"),
        name,
        store: "steam",
        install_dir: install_dir.to_string_lossy().into_owned(),
        size_bytes: vdf_value(&tokens, "SizeOnDisk")
            .and_then(|s| s.parse().ok())
            .filter(|s| *s > 0),
    })
}

fn steam_games() -> Vec<Game> {
    let Ok(key) = RegKey::predef(HKEY_CURRENT_USER).open_subkey("Software\\Valve\\Steam") else {
        return vec![];
    };
    let Ok(steam) = key.get_value::<String, _>("SteamPath") else {
        return vec![];
    };
    let steam = PathBuf::from(steam.replace('/', "\\"));
    let mut libraries = vec![steam.clone()];
    if let Ok(vdf) = std::fs::read_to_string(steam.join("steamapps").join("libraryfolders.vdf")) {
        for p in steam_library_paths(&vdf) {
            let p = PathBuf::from(p);
            if !libraries.iter().any(|l| {
                l.to_string_lossy()
                    .eq_ignore_ascii_case(&p.to_string_lossy())
            }) {
                libraries.push(p);
            }
        }
    }
    let mut out = Vec::new();
    for library in libraries {
        let Ok(entries) = std::fs::read_dir(library.join("steamapps")) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if !(name.starts_with("appmanifest_") && name.ends_with(".acf")) {
                continue;
            }
            if let Some(game) = std::fs::read_to_string(entry.path())
                .ok()
                .and_then(|acf| parse_steam_manifest(&acf, &library))
            {
                out.push(game);
            }
        }
    }
    out
}

/* ------------------------------ Epic ------------------------------ */

pub fn parse_epic_manifest(text: &str) -> Option<Game> {
    let v: Value = serde_json::from_str(text).ok()?;
    if v["bIsIncompleteInstall"] == true {
        return None;
    }
    if let Some(categories) = v["AppCategories"].as_array() {
        if !categories.iter().any(|c| c == "games") {
            return None;
        }
    }
    let name = v["DisplayName"].as_str()?.trim().to_string();
    let dir = v["InstallLocation"].as_str()?.trim().replace('/', "\\");
    if name.is_empty() || dir.is_empty() {
        return None;
    }
    Some(Game {
        id: format!("epic:{}", v["AppName"].as_str().unwrap_or(&name)),
        name,
        store: "epic",
        install_dir: dir,
        size_bytes: v["InstallSize"].as_u64().filter(|s| *s > 0),
    })
}

fn epic_games() -> Vec<Game> {
    let base = std::env::var("ProgramData").unwrap_or_else(|_| "C:\\ProgramData".into());
    let dir = Path::new(&base).join("Epic\\EpicGamesLauncher\\Data\\Manifests");
    let Ok(entries) = std::fs::read_dir(dir) else {
        return vec![];
    };
    entries
        .flatten()
        .filter(|e| {
            e.path()
                .extension()
                .is_some_and(|x| x.eq_ignore_ascii_case("item"))
        })
        .filter_map(|e| std::fs::read_to_string(e.path()).ok())
        .filter_map(|text| parse_epic_manifest(&text))
        .collect()
}

/* ------------------------------ GOG ------------------------------ */

fn gog_games() -> Vec<Game> {
    let Ok(games) = RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey_with_flags("SOFTWARE\\GOG.com\\Games", KEY_READ | KEY_WOW64_32KEY)
    else {
        return vec![];
    };
    games
        .enum_keys()
        .flatten()
        .filter_map(|id| {
            let key = games.open_subkey(&id).ok()?;
            let name: String = key.get_value("gameName").ok()?;
            let path: String = key.get_value("path").ok()?;
            (!name.trim().is_empty() && !path.trim().is_empty()).then(|| Game {
                id: format!("gog:{id}"),
                name: name.trim().to_string(),
                store: "gog",
                install_dir: path.trim().to_string(),
                size_bytes: None,
            })
        })
        .collect()
}

/* ------------------------------ Xbox ------------------------------ */

/** "Minecraft Launcher": abre o jogo, mas não é o jogo (o FPS vem de outro exe). */
fn is_launcher_name(name: &str) -> bool {
    let lower = name.to_lowercase();
    lower == "launcher" || lower.ends_with(" launcher")
}

fn xbox_games() -> Vec<Game> {
    let mut out = Vec::new();
    for (letter, _, _) in crate::storage::drives() {
        let root = PathBuf::from(format!("{letter}:\\XboxGames"));
        let Ok(entries) = std::fs::read_dir(&root) else {
            continue;
        };
        for entry in entries.flatten() {
            let dir = entry.path();
            if !dir.join("Content").is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.eq_ignore_ascii_case("GameSave") || is_launcher_name(&name) {
                continue;
            }
            out.push(Game {
                id: format!("xbox:{}", name.to_lowercase()),
                name,
                store: "xbox",
                install_dir: dir.to_string_lossy().into_owned(),
                size_bytes: None,
            });
        }
    }
    out
}

/* ------------------------------ Programas instalados ------------------------------ */

/** Loja pelo fabricante, sem os próprios inicializadores. */
pub fn store_of_publisher(publisher: &str, name: &str) -> Option<&'static str> {
    let p = publisher.to_lowercase();
    let n = name.to_lowercase();
    const LAUNCHERS: &[&str] = &[
        "battle.net",
        "ea app",
        "ea desktop",
        "origin",
        "ubisoft connect",
        "uplay",
        "riot client",
        "riot vanguard",
    ];
    if LAUNCHERS
        .iter()
        .any(|l| n == *l || n.starts_with(&format!("{l} ")))
    {
        return None;
    }
    if p.contains("blizzard") {
        Some("battlenet")
    } else if p.contains("electronic arts") {
        Some("ea")
    } else if p.contains("ubisoft") {
        Some("ubisoft")
    } else if p.contains("riot games") {
        Some("riot")
    } else {
        None
    }
}

fn publisher_games() -> Vec<Game> {
    let mut out = Vec::new();
    let roots = [
        (HKEY_LOCAL_MACHINE, KEY_WOW64_64KEY),
        (HKEY_LOCAL_MACHINE, KEY_WOW64_32KEY),
        (HKEY_CURRENT_USER, KEY_WOW64_64KEY),
    ];
    for (root, view) in roots {
        let Ok(uninstall) = RegKey::predef(root).open_subkey_with_flags(
            "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
            KEY_READ | view,
        ) else {
            continue;
        };
        for id in uninstall.enum_keys().flatten() {
            let Ok(key) = uninstall.open_subkey(&id) else {
                continue;
            };
            let name: String = key.get_value("DisplayName").unwrap_or_default();
            let publisher: String = key.get_value("Publisher").unwrap_or_default();
            let dir: String = key.get_value("InstallLocation").unwrap_or_default();
            let Some(store) = store_of_publisher(&publisher, &name) else {
                continue;
            };
            let dir = dir.trim().trim_matches('"').to_string();
            if name.trim().is_empty() || dir.is_empty() {
                continue;
            }
            out.push(Game {
                id: format!("{store}:{}", id.to_lowercase()),
                name: name.trim().to_string(),
                store,
                install_dir: dir,
                size_bytes: None,
            });
        }
    }
    out
}

/* ------------------------------ Juntando ------------------------------ */

fn norm(dir: &str) -> String {
    dir.trim_end_matches(['\\', '/']).to_lowercase()
}

/** Sem repetir a mesma pasta (o mesmo jogo listado por dois lugares). */
pub fn dedupe(mut games: Vec<Game>) -> Vec<Game> {
    let mut seen = std::collections::HashSet::new();
    games.retain(|g| seen.insert(norm(&g.install_dir)));
    games.sort_by_key(|g| g.name.to_lowercase());
    games
}

/** Jogos instalados (só os que ainda têm a pasta). */
pub fn scan() -> Vec<Game> {
    let mut all = steam_games();
    all.extend(epic_games());
    all.extend(gog_games());
    all.extend(xbox_games());
    all.extend(publisher_games());
    dedupe(
        all.into_iter()
            .filter(|g| Path::new(&g.install_dir).is_dir())
            .collect(),
    )
}

/** Jogo cuja pasta contém este exe (a pasta mais funda ganha). */
pub fn find_by_exe<'a>(games: &'a [Game], exe: &str) -> Option<&'a Game> {
    let exe = exe.to_lowercase();
    games
        .iter()
        .filter(|g| {
            let dir = norm(&g.install_dir);
            !dir.is_empty() && exe.starts_with(&format!("{dir}\\"))
        })
        .max_by_key(|g| g.install_dir.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inicializador_nao_e_jogo() {
        assert!(is_launcher_name("Minecraft Launcher"));
        assert!(!is_launcher_name("Forza Horizon 5"));
        assert!(!is_launcher_name("Launcher Wars 2"));
    }

    #[test]
    fn steam_bibliotecas_e_manifesto() {
        let vdf = r#""libraryfolders"
{
	"0"
	{
		"path"		"C:\\Program Files (x86)\\Steam"
		"apps" { "730" "123" }
	}
	"1"
	{
		"path"		"D:\\SteamLibrary"
	}
}"#;
        assert_eq!(
            steam_library_paths(vdf),
            vec!["C:\\Program Files (x86)\\Steam", "D:\\SteamLibrary"]
        );
        let acf = r#""AppState"
{
	"appid"		"730"
	"name"		"Counter-Strike 2"
	"installdir"		"Counter-Strike Global Offensive"
	"SizeOnDisk"		"34000000000"
	"UserConfig" { "language" "brazilian" }
}"#;
        let g = parse_steam_manifest(acf, Path::new("D:\\SteamLibrary")).unwrap();
        assert_eq!(g.id, "steam:730");
        assert_eq!(g.name, "Counter-Strike 2");
        assert_eq!(
            g.install_dir,
            "D:\\SteamLibrary\\steamapps\\common\\Counter-Strike Global Offensive"
        );
        assert_eq!(g.size_bytes, Some(34_000_000_000));
        let redist = acf.replace("730", "228980");
        assert!(parse_steam_manifest(&redist, Path::new("C:\\")).is_none());
    }

    #[test]
    fn epic_so_jogos_completos() {
        let ok = r#"{"DisplayName":"Fortnite","InstallLocation":"C:/Program Files/Epic Games/Fortnite","AppName":"Fortnite","InstallSize":1000,"AppCategories":["public","games","applications"]}"#;
        let g = parse_epic_manifest(ok).unwrap();
        assert_eq!(g.install_dir, "C:\\Program Files\\Epic Games\\Fortnite");
        assert_eq!(g.id, "epic:Fortnite");
        let app = ok.replace("\"games\",", "");
        assert!(parse_epic_manifest(&app).is_none());
        let partial = ok.replace(
            "{\"DisplayName\"",
            "{\"bIsIncompleteInstall\":true,\"DisplayName\"",
        );
        assert!(parse_epic_manifest(&partial).is_none());
    }

    #[test]
    fn fabricante_e_jogo_pelo_exe() {
        assert_eq!(
            store_of_publisher("Riot Games, Inc", "VALORANT"),
            Some("riot")
        );
        assert_eq!(store_of_publisher("Riot Games, Inc", "Riot Vanguard"), None);
        assert_eq!(
            store_of_publisher("Blizzard Entertainment", "Battle.net"),
            None
        );
        assert_eq!(
            store_of_publisher("Blizzard Entertainment", "Overwatch"),
            Some("battlenet")
        );
        assert_eq!(store_of_publisher("Microsoft", "Teams"), None);
        let game = |id: &str, dir: &str| Game {
            id: id.into(),
            name: id.into(),
            store: "steam",
            install_dir: dir.into(),
            size_bytes: None,
        };
        let games = dedupe(vec![
            game("a", "D:\\Jogos\\A"),
            game("b", "D:\\Jogos\\A\\Mod"),
            game("c", "d:\\jogos\\a\\"),
        ]);
        assert_eq!(games.len(), 2);
        assert_eq!(
            find_by_exe(&games, "D:\\Jogos\\A\\Mod\\x.exe").unwrap().id,
            "b"
        );
        assert_eq!(
            find_by_exe(&games, "d:\\JOGOS\\a\\bin\\a.exe").unwrap().id,
            "a"
        );
        assert!(find_by_exe(&games, "D:\\Jogos\\AB\\x.exe").is_none());
    }
}
