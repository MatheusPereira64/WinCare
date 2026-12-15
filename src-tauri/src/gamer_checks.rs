// "PC pronto para jogar": itens que tiram FPS sem o usuário saber. Cada item diz
// o que está acontecendo e, quando é seguro, tem um "Corrigir":
// - monitor abaixo da taxa máxima (ex.: 60 Hz num monitor de 144 Hz);
// - Modo de Jogo do Windows desligado;
// - gravação em segundo plano da Xbox Game Bar ligada;
// - agendamento de GPU acelerado por hardware desligado (só abre a tela do Windows);
// - plano "Economia de energia";
// - driver de vídeo sem o do fabricante, com versão nova da AMD/NVIDIA
//   (src/driver_update.rs) ou, sem essa consulta, muito antigo;
// - pouco espaço no disco dos jogos.
//
// A tela manda só o id do item; o que muda vem daqui.
use std::sync::Mutex;

use serde_json::{json, Value};
use windows::core::PCWSTR;
use windows::Win32::Graphics::Gdi::{
    ChangeDisplaySettingsExW, EnumDisplayDevicesW, EnumDisplaySettingsW, CDS_UPDATEREGISTRY,
    DEVMODEW, DISPLAY_DEVICEW, DISPLAY_DEVICE_ATTACHED_TO_DESKTOP, DISPLAY_DEVICE_PRIMARY_DEVICE,
    DISP_CHANGE_SUCCESSFUL, DM_DISPLAYFREQUENCY, DM_PELSHEIGHT, DM_PELSWIDTH,
    ENUM_CURRENT_SETTINGS, ENUM_DISPLAY_SETTINGS_MODE,
};
use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_SET_VALUE};
use winreg::RegKey;

use crate::i18n::{t, tf};

const GB: f64 = 1024.0 * 1024.0 * 1024.0;
/** Plano "Economia de energia" do Windows. */
const POWER_SAVER: &str = "a1841308-3541-4fab-bc81-f71556f20b4a";

/* ------------------------------ Monitores ------------------------------ */

#[derive(Clone, Debug, PartialEq)]
pub struct Display {
    /** "\\.\DISPLAY1" */
    pub device: String,
    pub primary: bool,
    pub width: u32,
    pub height: u32,
    pub hz: u32,
    /** Maior taxa na resolução atual. */
    pub max_hz: u32,
}

fn wide_str(buf: &[u16]) -> String {
    let end = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

fn devmode() -> DEVMODEW {
    DEVMODEW {
        dmSize: std::mem::size_of::<DEVMODEW>() as u16,
        ..Default::default()
    }
}

/** Maior taxa da lista de modos (w, h, hz) na resolução pedida. */
pub fn max_refresh(modes: &[(u32, u32, u32)], width: u32, height: u32) -> u32 {
    modes
        .iter()
        .filter(|(w, h, _)| *w == width && *h == height)
        .map(|(_, _, hz)| *hz)
        .max()
        .unwrap_or(0)
}

pub fn displays() -> Vec<Display> {
    let mut out = Vec::new();
    for index in 0..16 {
        let mut dd = DISPLAY_DEVICEW {
            cb: std::mem::size_of::<DISPLAY_DEVICEW>() as u32,
            ..Default::default()
        };
        // SAFETY: estrutura com cb preenchido.
        if !unsafe { EnumDisplayDevicesW(PCWSTR::null(), index, &mut dd, 0) }.as_bool() {
            break;
        }
        if dd.StateFlags.0 & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP.0 == 0 {
            continue;
        }
        let name: Vec<u16> = dd
            .DeviceName
            .iter()
            .copied()
            .take_while(|c| *c != 0)
            .chain([0])
            .collect();
        let mut current = devmode();
        // SAFETY: nome terminado em zero e DEVMODEW com dmSize.
        if !unsafe {
            EnumDisplaySettingsW(PCWSTR(name.as_ptr()), ENUM_CURRENT_SETTINGS, &mut current)
        }
        .as_bool()
        {
            continue;
        }
        let mut modes = Vec::new();
        for mode in 0..2000u32 {
            let mut dm = devmode();
            // SAFETY: idem.
            if !unsafe {
                EnumDisplaySettingsW(
                    PCWSTR(name.as_ptr()),
                    ENUM_DISPLAY_SETTINGS_MODE(mode),
                    &mut dm,
                )
            }
            .as_bool()
            {
                break;
            }
            modes.push((dm.dmPelsWidth, dm.dmPelsHeight, dm.dmDisplayFrequency));
        }
        out.push(Display {
            device: wide_str(&dd.DeviceName),
            primary: dd.StateFlags.0 & DISPLAY_DEVICE_PRIMARY_DEVICE.0 != 0,
            width: current.dmPelsWidth,
            height: current.dmPelsHeight,
            hz: current.dmDisplayFrequency,
            max_hz: max_refresh(&modes, current.dmPelsWidth, current.dmPelsHeight)
                .max(current.dmDisplayFrequency),
        });
    }
    out
}

/** Troca a taxa de um monitor (só para uma que a lista do Windows oferece). */
fn set_refresh(device: &str, hz: u32) -> bool {
    let Some(display) = displays().into_iter().find(|d| d.device == device) else {
        return false;
    };
    if hz == 0 || hz > display.max_hz {
        return false;
    }
    let name: Vec<u16> = device.encode_utf16().chain([0]).collect();
    let mut dm = devmode();
    dm.dmPelsWidth = display.width;
    dm.dmPelsHeight = display.height;
    dm.dmDisplayFrequency = hz;
    dm.dmFields = DM_PELSWIDTH | DM_PELSHEIGHT | DM_DISPLAYFREQUENCY;
    // SAFETY: nome terminado em zero e DEVMODEW preenchido.
    let r = unsafe {
        ChangeDisplaySettingsExW(
            PCWSTR(name.as_ptr()),
            Some(&dm),
            None,
            CDS_UPDATEREGISTRY,
            None,
        )
    };
    r == DISP_CHANGE_SUCCESSFUL
}

/** Última troca de taxa (para o "Voltar" da tela): (monitor, taxa anterior). */
static LAST_REFRESH: Mutex<Option<(String, u32)>> = Mutex::new(None);

/* ------------------------------ Registro ------------------------------ */

fn hkcu_dword(path: &str, name: &str) -> Option<u32> {
    RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(path)
        .ok()?
        .get_value(name)
        .ok()
}

fn set_hkcu_dword(path: &str, name: &str, value: u32) -> bool {
    RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey(path)
        .and_then(|(key, _)| key.set_value(name, &value))
        .is_ok()
}

const GAME_BAR: &str = "Software\\Microsoft\\GameBar";
const GAME_DVR: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR";

/* ------------------------------ Driver ------------------------------ */

/** Dias desde 1970 de uma data civil (algoritmo de Howard Hinnant). */
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/** "20240115000000.000000-000" (data do WMI) → dias desde 1970. */
pub fn wmi_date_days(s: &str) -> Option<i64> {
    let digits = s.get(..8)?;
    if !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let y = digits[..4].parse().ok()?;
    let m = digits[4..6].parse().ok()?;
    let d = digits[6..8].parse().ok()?;
    Some(days_from_civil(y, m, d))
}

fn today_days() -> i64 {
    (std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
        / 86_400) as i64
}

/** Placa de vídeo pelo WMI. */
#[derive(Clone, Debug)]
pub struct VideoDriver {
    pub name: String,
    /** Versão do Windows ("32.0.21045.29003"). */
    pub version: String,
    /** Dias desde a data do driver. */
    pub days: Option<i64>,
    /** Adaptador básico da Microsoft (sem driver do fabricante). */
    pub basic: bool,
}

pub fn video_drivers() -> Vec<VideoDriver> {
    let Ok(con) = wmi::WMIConnection::new() else {
        return vec![];
    };
    crate::wmi_info::query(
        &con,
        "SELECT Name, DriverDate, DriverVersion FROM Win32_VideoController",
    )
    .iter()
    .filter_map(|r| {
        let name = crate::wmi_info::text(r.get("Name"))?;
        let days = crate::wmi_info::text(r.get("DriverDate"))
            .and_then(|d| wmi_date_days(&d))
            .map(|d| today_days() - d);
        Some(VideoDriver {
            basic: name.contains("Microsoft Basic Display"),
            version: crate::wmi_info::text(r.get("DriverVersion")).unwrap_or_default(),
            name,
            days,
        })
    })
    .collect()
}

/**
 * Item do driver: versão nova do fabricante, em dia, ou (sem consulta) a idade.
 * Sem consulta, placa AMD/NVIDIA ganha o botão "Procurar driver novo": a
 * consulta à internet só acontece quando a pessoa pede.
 */
pub fn driver_item(
    d: &VideoDriver,
    latest: Option<&crate::driver_update::Latest>,
) -> Option<Value> {
    use crate::driver_update::Vendor;
    if d.basic {
        return Some(item(
            "driver",
            "warn",
            t("Placa de vídeo sem driver do fabricante"),
            t("O Windows está usando o driver básico: os jogos ficam lentos ou nem abrem. Instale o driver pelo site da NVIDIA, AMD ou Intel."),
            None,
        ));
    }
    if let Some(l) = latest {
        let maker = match l.vendor {
            Vendor::Amd => "AMD",
            Vendor::Nvidia => "NVIDIA",
        };
        let when = l.latest_date.as_deref().map(crate::i18n::short_date);
        if l.update {
            let title = match &l.latest {
                Some(v) => tf(
                    "Driver novo da {maker}: {version}",
                    &[("maker", maker.into()), ("version", v.clone())],
                ),
                None => tf("Driver novo da {maker}", &[("maker", maker.into())]),
            };
            let detail = match when {
                Some(when) => tf(
                    "{name}: você está com o {installed}; a {maker} lançou um mais novo em {date}. Drivers novos trazem correções e mais FPS.",
                    &[("name", d.name.clone()), ("installed", l.installed.clone()), ("maker", maker.into()), ("date", when)],
                ),
                None => tf(
                    "{name}: você está com o {installed}; a {maker} já lançou um mais novo. Drivers novos trazem correções e mais FPS.",
                    &[("name", d.name.clone()), ("installed", l.installed.clone()), ("maker", maker.into())],
                ),
            };
            return Some(item("driver", "warn", title, detail, Some("driver-update")));
        }
        return Some(item(
            "driver",
            "ok",
            t("Driver de vídeo em dia"),
            tf(
                "{name}: {installed}, o mais novo da {maker}.",
                &[
                    ("name", d.name.clone()),
                    ("installed", l.installed.clone()),
                    ("maker", maker.into()),
                ],
            ),
            None,
        ));
    }
    let check = crate::driver_update::vendor_of(&d.name).map(|_| "driver-check");
    match d.days {
        Some(days) if days > 365 => Some(item(
            "driver",
            "warn",
            tf("Driver de vídeo com {n} meses", &[("n", (days / 30).to_string())]),
            tf(
                "{name}: drivers novos trazem correções e mais FPS em jogos recentes. Atualize pelo app ou site do fabricante.",
                &[("name", d.name.clone())],
            ),
            check,
        )),
        Some(_) => Some(item(
            "driver",
            "ok",
            t("Driver de vídeo atualizado"),
            tf("{name}: driver do último ano.", &[("name", d.name.clone())]),
            check,
        )),
        None => check.map(|fix| {
            item(
                "driver",
                "info",
                t("Driver de vídeo"),
                tf(
                    "{name}: versão {installed}.",
                    &[("name", d.name.clone()), ("installed", d.version.clone())],
                ),
                Some(fix),
            )
        }),
    }
}

/* ------------------------------ Itens ------------------------------ */

fn item(id: &str, status: &str, title: String, detail: String, fix: Option<&str>) -> Value {
    json!({ "id": id, "status": status, "title": title, "detail": detail, "fix": fix })
}

/** Texto do item do monitor (separado para testar). */
pub fn refresh_item(d: &Display, many: bool) -> Value {
    let label = if many {
        tf(
            "Monitor {n}",
            &[(
                "n",
                d.device.trim_start_matches("\\\\.\\DISPLAY").to_string(),
            )],
        )
    } else {
        t("Monitor")
    };
    let id = format!("refresh:{}", d.device);
    if d.max_hz > d.hz && d.max_hz - d.hz >= 5 {
        item(
            &id,
            "warn",
            tf(
                "{monitor} em {hz} Hz, mas aceita {max} Hz",
                &[
                    ("monitor", label),
                    ("hz", d.hz.to_string()),
                    ("max", d.max_hz.to_string()),
                ],
            ),
            t("Com a taxa máxima, os jogos podem mostrar mais quadros por segundo e a imagem fica mais fluida."),
            Some("refresh"),
        )
    } else {
        item(
            &id,
            "ok",
            tf(
                "{monitor} na taxa máxima ({hz} Hz)",
                &[("monitor", label), ("hz", d.hz.to_string())],
            ),
            t("A tela já mostra o máximo de quadros que consegue."),
            None,
        )
    }
}

/**
 * `online`: consultar a AMD/NVIDIA pelo driver mais novo. Só quando a pessoa
 * clica em "Procurar driver novo"; senão, vale só o que já foi consultado.
 */
pub fn checks(game_dirs: &[String], online: bool) -> Value {
    let mut items = Vec::new();

    // A consulta ao fabricante (internet) corre junto com o resto.
    let drivers = video_drivers();
    let lookup = {
        let drivers = drivers.clone();
        std::thread::spawn(move || {
            drivers
                .iter()
                .map(|d| match (d.basic, online) {
                    (true, _) => None,
                    (false, true) => crate::driver_update::latest(&d.name, &d.version),
                    (false, false) => crate::driver_update::latest_cached(&d.name, &d.version),
                })
                .collect::<Vec<_>>()
        })
    };

    let list = displays();
    for d in &list {
        items.push(refresh_item(d, list.len() > 1));
    }

    // Modo de Jogo: ligado por padrão (sem o valor) desde o Windows 10 1903.
    let game_mode = hkcu_dword(GAME_BAR, "AutoGameModeEnabled").unwrap_or(1) != 0;
    items.push(if game_mode {
        item(
            "game-mode",
            "ok",
            t("Modo de Jogo do Windows ligado"),
            t("O Windows dá prioridade ao jogo aberto e segura atualizações durante a partida."),
            None,
        )
    } else {
        item(
            "game-mode",
            "warn",
            t("Modo de Jogo do Windows desligado"),
            t("Ligado, o Windows dá prioridade ao jogo e evita instalar atualizações no meio da partida."),
            Some("game-mode"),
        )
    });

    let recording = hkcu_dword(GAME_DVR, "HistoricalCaptureEnabled").unwrap_or(0) != 0;
    items.push(if recording {
        item(
            "background-recording",
            "warn",
            t("Gravação em segundo plano ligada"),
            t("A Xbox Game Bar grava os últimos minutos o tempo todo, o que gasta GPU e disco. Gravar quando você quiser continua funcionando."),
            Some("background-recording"),
        )
    } else {
        item(
            "background-recording",
            "ok",
            t("Gravação em segundo plano desligada"),
            t("A Game Bar só grava quando você pedir."),
            None,
        )
    });

    let hags = RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey("SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers")
        .ok()
        .and_then(|k| k.get_value::<u32, _>("HwSchMode").ok());
    match hags {
        Some(2) => items.push(item(
            "hags",
            "ok",
            t("Agendamento de GPU acelerado por hardware ligado"),
            t("A placa de vídeo organiza o próprio trabalho, com um pouco menos de atraso."),
            None,
        )),
        Some(_) => items.push(item(
            "hags",
            "info",
            t("Agendamento de GPU acelerado por hardware desligado"),
            t("Em placas recentes, ligar pode reduzir o atraso. Precisa reiniciar o PC; se algum jogo piorar, desligue de novo."),
            Some("open-graphics"),
        )),
        None => {}
    }

    let power = crate::system::power_plan("list", "");
    if let Some(active) = power["active"]["guid"].as_str() {
        let name = power["active"]["name"].as_str().unwrap_or("").to_string();
        items.push(if active.eq_ignore_ascii_case(POWER_SAVER) {
            item(
                "power",
                "warn",
                tf("Plano de energia: {name}", &[("name", name)]),
                t("A economia de energia segura o processador e a placa de vídeo. Para jogar, use o Alto desempenho (o Modo Jogo faz isso e volta depois)."),
                Some("power"),
            )
        } else {
            item(
                "power",
                "ok",
                tf("Plano de energia: {name}", &[("name", name)]),
                t("O plano não está segurando o desempenho."),
                None,
            )
        });
    }

    let latest = lookup.join().unwrap_or_default();
    for (i, d) in drivers.iter().enumerate() {
        if let Some(it) = driver_item(d, latest.get(i).and_then(Option::as_ref)) {
            items.push(it);
        }
    }

    // Disco do sistema e os discos onde há jogos.
    let mut letters: Vec<char> = game_dirs
        .iter()
        .filter_map(|d| d.chars().next())
        .map(|c| c.to_ascii_uppercase())
        .collect();
    letters.push(
        std::env::var("SystemDrive")
            .ok()
            .and_then(|s| s.chars().next())
            .unwrap_or('C'),
    );
    letters.sort_unstable();
    letters.dedup();
    let drives = crate::storage::drives();
    let low: Vec<String> = letters
        .iter()
        .filter_map(|l| drives.iter().find(|(c, _, _)| c.eq_ignore_ascii_case(l)))
        .filter(|(_, total, free)| {
            *total > 0 && ((*free as f64) < 15.0 * GB || (*free as f64) / (*total as f64) < 0.08)
        })
        .map(|(c, _, free)| format!("{c}: ({:.0} GB)", *free as f64 / GB))
        .collect();
    items.push(if low.is_empty() {
        item(
            "disk",
            "ok",
            t("Espaço livre nos discos dos jogos"),
            t("Há espaço para atualizações e para o Windows trabalhar."),
            None,
        )
    } else {
        item(
            "disk",
            "warn",
            tf("Pouco espaço: {drives}", &[("drives", low.join(", "))]),
            t("Disco cheio faz atualizações de jogos falharem e deixa o carregamento mais lento."),
            Some("open-cleanup"),
        )
    });

    json!({ "ok": true, "items": items })
}

/* ------------------------------ Corrigir ------------------------------ */

/**
 * Monitor que o "Usar a taxa máxima" muda: "refresh:\\.\DISPLAY2" escolhe o
 * do item; "refresh" sozinho, o primeiro abaixo da taxa máxima. O nome só vale
 * se for de um monitor que o Windows listou agora.
 */
pub fn refresh_target(list: Vec<Display>, id: &str) -> Option<Display> {
    let device = id.strip_prefix("refresh:");
    list.into_iter()
        .find(|d| d.max_hz > d.hz + 4 && device.is_none_or(|dev| dev == d.device))
}

pub fn fix(id: &str) -> Value {
    let ok = match id {
        _ if id == "refresh" || id.starts_with("refresh:") => {
            match refresh_target(displays(), id) {
                Some(d) if set_refresh(&d.device, d.max_hz) => {
                    *LAST_REFRESH.lock().unwrap() = Some((d.device.clone(), d.hz));
                    return json!({
                        "ok": true,
                        "undo": true,
                        "message": tf("Monitor em {hz} Hz.", &[("hz", d.max_hz.to_string())]),
                    });
                }
                _ => false,
            }
        }
        "refresh-undo" => match LAST_REFRESH.lock().unwrap().take() {
            Some((device, hz)) => set_refresh(&device, hz),
            None => false,
        },
        "game-mode" => set_hkcu_dword(GAME_BAR, "AutoGameModeEnabled", 1),
        "background-recording" => {
            // Só a gravação contínua; o resto da Game Bar fica como está.
            RegKey::predef(HKEY_CURRENT_USER)
                .open_subkey_with_flags(GAME_DVR, KEY_SET_VALUE)
                .and_then(|k| k.set_value("HistoricalCaptureEnabled", &0u32))
                .is_ok()
        }
        "power" => crate::system::power_plan("set", "gaming")["ok"] == true,
        "open-graphics" => crate::winshell::shell_open("ms-settings:display-advancedgraphics"),
        "driver-update" => {
            let names: Vec<String> = video_drivers().into_iter().map(|d| d.name).collect();
            crate::driver_update::open_update(&names)
        }
        _ => return json!({ "ok": false, "reason": t("Ajuste desconhecido.") }),
    };
    if ok {
        json!({ "ok": true })
    } else {
        json!({ "ok": false, "reason": t("O Windows não aceitou a mudança.") })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn taxa_maxima_na_resolucao_atual() {
        let modes = [
            (1920, 1080, 60),
            (1920, 1080, 144),
            (2560, 1440, 165),
            (1920, 1080, 120),
        ];
        assert_eq!(max_refresh(&modes, 1920, 1080), 144);
        assert_eq!(max_refresh(&modes, 800, 600), 0);
        let d = Display {
            device: "\\\\.\\DISPLAY1".into(),
            primary: true,
            width: 1920,
            height: 1080,
            hz: 60,
            max_hz: 144,
        };
        let v = refresh_item(&d, false);
        assert_eq!(
            (v["status"].as_str(), v["fix"].as_str()),
            (Some("warn"), Some("refresh"))
        );
        // 59,94 Hz e 60 Hz aparecem como 59 e 60: não é problema.
        let near = Display {
            hz: 59,
            max_hz: 60,
            ..d.clone()
        };
        assert_eq!(refresh_item(&near, false)["status"], "ok");

        // Dois monitores abaixo da taxa máxima: cada botão muda o seu.
        let second = Display {
            device: "\\\\.\\DISPLAY2".into(),
            primary: false,
            ..d.clone()
        };
        let list = || vec![d.clone(), second.clone()];
        let pick = |id: &str| refresh_target(list(), id).map(|x| x.device);
        assert_eq!(
            pick("refresh:\\\\.\\DISPLAY2").as_deref(),
            Some("\\\\.\\DISPLAY2")
        );
        assert_eq!(pick("refresh").as_deref(), Some("\\\\.\\DISPLAY1"));
        assert_eq!(pick("refresh:\\\\.\\DISPLAY9"), None);
        assert_eq!(refresh_target(vec![near.clone()], "refresh"), None);
    }

    #[test]
    fn driver_sem_consulta_oferece_procurar_so_para_amd_e_nvidia() {
        let nvidia = VideoDriver {
            name: "NVIDIA GeForce RTX 3060".into(),
            version: "32.0.15.9174".into(),
            days: Some(40),
            basic: false,
        };
        assert_eq!(driver_item(&nvidia, None).unwrap()["fix"], "driver-check");
        let old = VideoDriver {
            days: Some(500),
            ..nvidia.clone()
        };
        assert_eq!(driver_item(&old, None).unwrap()["fix"], "driver-check");
        let no_date = VideoDriver {
            days: None,
            ..nvidia.clone()
        };
        assert_eq!(driver_item(&no_date, None).unwrap()["fix"], "driver-check");
        let intel = VideoDriver {
            name: "Intel(R) UHD Graphics 770".into(),
            ..nvidia
        };
        assert!(driver_item(&intel, None).unwrap()["fix"].is_null());
    }

    #[test]
    fn data_do_driver() {
        assert_eq!(wmi_date_days("19700102000000.000000-000"), Some(1));
        assert_eq!(wmi_date_days("20240115000000.000000-000"), Some(19_737));
        assert_eq!(wmi_date_days("abc"), None);
    }
}
