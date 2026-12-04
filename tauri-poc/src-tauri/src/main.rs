// Prova de conceito: o WinCare em Tauri (Rust + WebView2).
//
// A interface é a mesma do Electron (o build em ../../dist). Este processo
// injeta um `window.wincare` (src/bridge.js) que chama os comandos abaixo, lidos
// direto das APIs do Windows (sysinfo e WMI, em src/wmi_info.rs), sem abrir
// PowerShell.
//
// Igual ao Electron: fechar a janela manda para a bandeja; `--hidden` abre só
// o ícone (como no "Abrir com o Windows"). Assim scripts/measure-tray.cjs mede
// os dois apps do mesmo jeito.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod wmi_info;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use sysinfo::{DiskKind, Disks, ProcessesToUpdate, System};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder};

const BRIDGE: &str = include_str!("bridge.js");
const GB: f64 = 1024.0 * 1024.0 * 1024.0;
/** Leitura em segundo plano na bandeja (o Electron confere alertas de tempos em tempos). */
const BACKGROUND_EVERY: Duration = Duration::from_secs(60);

/** Uma só leitura do sistema: a CPU precisa de duas amostras para dar %. */
struct Metrics(Mutex<System>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SystemInfo {
    hostname: String,
    os_name: String,
    build: String,
    cpu_usage: u32,
    memory_usage: u32,
    memory_total_gb: u32,
    memory_used_gb: f64,
    disk_usage: u32,
    disk_total_gb: u32,
    uptime: String,
    defender_status: String,
    last_update: String,
    uptime_seconds: u64,
    defender_on: Option<bool>,
    last_update_at: Option<String>,
    health: u32,
    simulated: bool,
    cpu_temperature: Option<u32>,
    memory_temperature: Option<u32>,
    gpu_name: Option<String>,
    gpu_usage: Option<u32>,
    gpu_temperature: Option<u32>,
    gpu_memory_used_mb: Option<u64>,
    gpu_memory_total_mb: Option<u64>,
    gpu_memory_usage: Option<u32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DiskDrive {
    letter: String,
    model: String,
    #[serde(rename = "type")]
    kind: Option<&'static str>,
    smart: Option<String>,
    free_gb: f64,
    total_gb: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TopProcess {
    name: String,
    pid: u32,
    cpu: f64,
    cpu_pct: Option<f64>,
    mem_mb: u64,
    /** No Electron vem do título da janela; aqui fica de fora desta etapa. */
    has_window: bool,
    can_end: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProcessList {
    ok: bool,
    items: Vec<TopProcess>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CpuBreakdown {
    ok: bool,
    user_pct: Option<u32>,
    system_pct: Option<u32>,
    idle_pct: Option<u32>,
    model: String,
    cores: usize,
    uptime_seconds: u64,
}

/** Tempos de CPU do Windows (GetSystemTimes): ocioso, kernel (inclui o ocioso), usuário. */
#[repr(C)]
#[derive(Default, Clone, Copy)]
struct FileTime {
    low: u32,
    high: u32,
}

#[link(name = "kernel32")]
extern "system" {
    fn GetSystemTimes(idle: *mut FileTime, kernel: *mut FileTime, user: *mut FileTime) -> i32;
}

fn system_times() -> Option<(u64, u64, u64)> {
    let (mut idle, mut kernel, mut user) = (
        FileTime::default(),
        FileTime::default(),
        FileTime::default(),
    );
    // SAFETY: três ponteiros válidos para estruturas FILETIME na pilha.
    let ok = unsafe { GetSystemTimes(&mut idle, &mut kernel, &mut user) };
    let v = |f: FileTime| ((f.high as u64) << 32) | f.low as u64;
    (ok != 0).then(|| (v(idle), v(kernel), v(user)))
}

/** Última leitura de GetSystemTimes, para a diferença entre duas chamadas. */
struct CpuTimes(Mutex<Option<(u64, u64, u64)>>);

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

/** Espaço usado do C: (%), total (GB). */
fn c_drive() -> (u32, u32) {
    let Ok(disks) = Disks::new_with_refreshed_list() else {
        return (0, 0);
    };
    disks
        .iter()
        .find(|d| {
            d.mount_point()
                .to_string_lossy()
                .to_uppercase()
                .starts_with("C:")
        })
        .map(|d| {
            let total = d.total_space() as f64;
            let used = total - d.available_space() as f64;
            let pct = if total > 0.0 {
                (used / total * 100.0).round()
            } else {
                0.0
            };
            (pct as u32, (total / GB).round() as u32)
        })
        .unwrap_or((0, 0))
}

#[tauri::command]
fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
fn system_info(metrics: State<Metrics>, wmi: State<Arc<wmi_info::WmiCache>>) -> SystemInfo {
    let extra = wmi.get();
    let mut sys = metrics.0.lock().unwrap();
    sys.refresh_cpu_usage();
    sys.refresh_memory();
    let cpu_usage = sys.global_cpu_usage().round() as u32;
    let total = sys.total_memory() as f64;
    let used = sys.used_memory() as f64;
    let memory_usage = if total > 0.0 {
        (used / total * 100.0).round() as u32
    } else {
        0
    };
    let (disk_usage, disk_total_gb) = c_drive();
    // Mesma fórmula do Electron (electron/main.cjs, wincare:systemInfo).
    let health = (100.0
        - cpu_usage as f64 * 0.2
        - memory_usage as f64 * 0.2
        - (disk_usage as f64 - 70.0).max(0.0) * 1.2
        - extra.gpu_usage.map_or(0.0, |g| g as f64 * 0.05))
    .round()
    .max(0.0) as u32;
    let up = System::uptime().unwrap_or(0);
    SystemInfo {
        hostname: System::host_name().unwrap_or_default(),
        os_name: extra
            .os_name
            .clone()
            .or_else(|| System::long_os_version().ok())
            .unwrap_or_else(|| "Windows".into()),
        build: extra
            .build
            .clone()
            .or_else(|| System::kernel_version().ok())
            .unwrap_or_default(),
        cpu_usage,
        memory_usage,
        memory_total_gb: (total / GB).round() as u32,
        memory_used_gb: round1(used / GB),
        disk_usage,
        disk_total_gb,
        uptime: format!(
            "{} dias, {:02}:{:02}",
            up / 86400,
            (up % 86400) / 3600,
            (up % 3600) / 60
        ),
        // Campos antigos em texto fixo: a tela usa defenderOn e lastUpdateAt.
        defender_status: match extra.defender_on {
            Some(true) => "Ativo e atualizado".into(),
            Some(false) => "Desativado".into(),
            None => "Desconhecido".into(),
        },
        last_update: extra
            .last_update_at
            .as_deref()
            .map(|d| format!("{}/{}/{}", &d[8..10], &d[5..7], &d[0..4]))
            .unwrap_or_else(|| "Desconhecida".into()),
        uptime_seconds: up,
        defender_on: extra.defender_on,
        last_update_at: extra.last_update_at,
        health,
        simulated: false,
        cpu_temperature: extra.cpu_temperature,
        memory_temperature: None,
        gpu_name: extra.gpu_name,
        gpu_usage: extra.gpu_usage,
        // Temperatura e memória total da GPU vêm do nvidia-smi / ADL da AMD no
        // Electron: fora desta etapa.
        gpu_temperature: None,
        gpu_memory_used_mb: extra.gpu_memory_used_mb,
        gpu_memory_total_mb: None,
        gpu_memory_usage: None,
    }
}

#[tauri::command]
fn disks() -> Vec<DiskDrive> {
    let Ok(list) = Disks::new_with_refreshed_list() else {
        return Vec::new();
    };
    list.iter()
        .filter(|d| !d.is_removable() && d.total_space() > 0)
        .map(|d| {
            let letter = d
                .mount_point()
                .to_string_lossy()
                .trim_end_matches('\\')
                .to_string();
            DiskDrive {
                model: {
                    let label = d.name().to_string_lossy().to_string();
                    if label.is_empty() {
                        format!("Disco {letter}")
                    } else {
                        label
                    }
                },
                letter,
                kind: match d.kind() {
                    DiskKind::SSD => Some("SSD"),
                    DiskKind::HDD => Some("HDD"),
                    _ => None,
                },
                smart: None,
                free_gb: round1(d.available_space() as f64 / GB),
                total_gb: round1(d.total_space() as f64 / GB),
            }
        })
        .collect()
}

#[tauri::command]
fn top_processes(metrics: State<Metrics>) -> Vec<TopProcess> {
    let mut sys = metrics.0.lock().unwrap();
    sys.refresh_processes(ProcessesToUpdate::All, true);
    let cores = sys.cpus().len().max(1) as f64;
    let mut list: Vec<TopProcess> = sys
        .processes()
        .values()
        .filter(|p| p.pid().as_u32() != 0)
        .map(|p| TopProcess {
            name: p.name().to_string_lossy().to_string(),
            pid: p.pid().as_u32(),
            cpu: p.accumulated_cpu_time() as f64 / 1000.0,
            cpu_pct: Some(round1(p.cpu_usage() as f64 / cores)),
            mem_mb: p.memory() / (1024 * 1024),
            // Encerrar processos fica fora da prova de conceito.
            has_window: false,
            can_end: false,
        })
        .collect();
    // Os que mais usam CPU + os que mais usam memória, sem repetir (como o Electron).
    list.sort_by(|a, b| b.cpu_pct.partial_cmp(&a.cpu_pct).unwrap());
    let mut picked: Vec<TopProcess> = Vec::new();
    let mut rest: Vec<TopProcess> = Vec::new();
    for (i, p) in list.into_iter().enumerate() {
        if i < 20 {
            picked.push(p)
        } else {
            rest.push(p)
        }
    }
    rest.sort_by(|a, b| b.mem_mb.cmp(&a.mem_mb));
    picked.extend(rest.into_iter().take(20));
    picked
}

/** Mesmo formato do Electron (wincare:processes). */
#[tauri::command]
fn processes(metrics: State<Metrics>) -> ProcessList {
    ProcessList {
        ok: true,
        items: top_processes(metrics),
    }
}

/** Uso da CPU dividido em usuário / sistema / ocioso (como electron/system-tools.cjs). */
#[tauri::command]
fn cpu_breakdown(metrics: State<Metrics>, last: State<CpuTimes>) -> CpuBreakdown {
    let (model, cores) = {
        let sys = metrics.0.lock().unwrap();
        let cpus = sys.cpus();
        (
            cpus.first()
                .map(|c| c.brand().trim().to_string())
                .unwrap_or_default(),
            cpus.len(),
        )
    };
    let now = system_times();
    let prev = std::mem::replace(&mut *last.0.lock().unwrap(), now);
    let pcts = match (prev, now) {
        (Some((i0, k0, u0)), Some((i1, k1, u1))) => {
            let idle = i1.saturating_sub(i0) as f64;
            let sys = k1.saturating_sub(k0).saturating_sub(i1.saturating_sub(i0)) as f64;
            let user = u1.saturating_sub(u0) as f64;
            let sum = idle + sys + user;
            (sum > 0.0).then(|| {
                let pct = |v: f64| (v / sum * 100.0).round() as u32;
                (pct(user), pct(sys), pct(idle))
            })
        }
        _ => None,
    };
    CpuBreakdown {
        ok: true,
        user_pct: pcts.map(|p| p.0),
        system_pct: pcts.map(|p| p.1),
        idle_pct: pcts.map(|p| p.2),
        model,
        cores,
        uptime_seconds: System::uptime().unwrap_or(0),
    }
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
        return;
    }
    let _ = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("WinCare (Tauri)")
        .inner_size(1280.0, 800.0)
        .min_inner_size(900.0, 600.0)
        .initialization_script(BRIDGE)
        .build();
}

fn main() {
    let hidden = std::env::args().any(|a| a == "--hidden");
    tauri::Builder::default()
        .manage(Metrics(Mutex::new(System::new().expect("sysinfo"))))
        .manage(wmi_info::start())
        .manage(CpuTimes(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![
            app_version,
            system_info,
            disks,
            top_processes,
            processes,
            cpu_breakdown
        ])
        .setup(move |app| {
            let open = MenuItem::with_id(app, "open", "Abrir o WinCare", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Sair", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            TrayIconBuilder::with_id("tray")
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("WinCare (Tauri)")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => show_main(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;

            // Segundo plano: lê CPU e memória de tempos em tempos, como a
            // conferência de alertas do Electron (aqui sem abrir processos).
            let handle = app.handle().clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(BACKGROUND_EVERY);
                let metrics = handle.state::<Metrics>();
                let mut sys = metrics.0.lock().unwrap();
                sys.refresh_cpu_usage();
                sys.refresh_memory();
            });

            if !hidden {
                show_main(app.handle());
            }
            Ok(())
        })
        // Fechar a janela destrói o WebView2 (libera a memória dele) e o app
        // continua na bandeja; o ícone abre uma janela nova. O Electron só
        // libera a janela escondida depois de 10 min (electron/idle-release.cjs).
        .build(tauri::generate_context!())
        .expect("falha ao iniciar o WinCare (Tauri)")
        .run(|_app, event| {
            // Sem janelas o app continua rodando na bandeja.
            if let tauri::RunEvent::ExitRequested { api, code, .. } = event {
                if code.is_none() {
                    api.prevent_exit();
                }
            }
        });
}
