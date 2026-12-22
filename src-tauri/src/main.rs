// O WinCare em Tauri (Rust + WebView2).
//
// A interface React vem embutida no exe (o build em ../dist). Este processo
// injeta um `window.wincare` (src/bridge.js) que chama os comandos abaixo, lidos
// direto das APIs do Windows (sysinfo e WMI, em src/wmi_info.rs), sem abrir
// PowerShell.
//
// Igual ao Electron: bandeja com alertas e notificações (src/background.rs),
// fechar a janela manda para a bandeja quando "Manter na bandeja ao fechar"
// está ligado, e `--hidden` abre só o ícone (como no "Abrir com o Windows").
// WINCARE_DATA_DIR troca a pasta de dados (medições com perfil limpo).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod alerts;
mod background;
mod bluetooth;
mod boot;
mod cleaner;
mod disk;
mod driver_update;
mod electron_data;
mod export;
mod forgotten;
mod fps;
mod gamer;
mod gamer_checks;
mod games_library;
mod gpu;
mod history;
mod i18n;
mod identity;
mod log;
mod network;
mod panel;
mod power;
mod processes;
mod programs;
mod repair;
mod scheduler;
mod shortcuts;
mod single;
mod slow;
mod snapshots;
mod startup;
mod storage;
mod system;
mod taskbar;
mod tools;
mod updater;
mod winget;
mod winshell;
mod wmi_info;

use std::sync::{Arc, Mutex};

use serde::Serialize;
use sysinfo::{DiskKind, Disks, ProcessesToUpdate, System};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder};

use background::Background;

pub(crate) const BRIDGE: &str = include_str!("bridge.js");
const GB: f64 = 1024.0 * 1024.0 * 1024.0;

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
    other_antivirus: bool,
    health: Option<u32>,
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
    /** Tem janela aberta na área de trabalho (como o MainWindowTitle do Electron). */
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
        other_antivirus: extra.other_antivirus,
        // Calculada pela tela (src/lib/wincare/health.ts), que junta todas as leituras.
        health: history::last_health(),
        simulated: false,
        cpu_temperature: extra.cpu_temperature,
        memory_temperature: None,
        gpu_name: extra.gpu_name,
        gpu_usage: extra.gpu_usage,
        gpu_temperature: extra.gpu_temperature,
        gpu_memory_used_mb: extra.gpu_memory_used_mb,
        gpu_memory_total_mb: extra.gpu_memory_total_mb,
        gpu_memory_usage: match (extra.gpu_memory_used_mb, extra.gpu_memory_total_mb) {
            (Some(used), Some(total)) if total > 0 => {
                Some(((used as f64 / total as f64) * 100.0).round() as u32)
            }
            _ => None,
        },
    }
}

#[tauri::command]
async fn disks() -> Vec<DiskDrive> {
    tauri::async_runtime::spawn_blocking(read_disks)
        .await
        .unwrap_or_default()
}

/** Unidades com espaço (sysinfo) + modelo e status do disco físico (WMI). */
fn read_disks() -> Vec<DiskDrive> {
    let Ok(list) = Disks::new_with_refreshed_list() else {
        return Vec::new();
    };
    let models = disk::drive_models();
    list.iter()
        .filter(|d| !d.is_removable() && d.total_space() > 0)
        .map(|d| {
            let letter = d
                .mount_point()
                .to_string_lossy()
                .trim_end_matches('\\')
                .to_string();
            let (model, smart) = models
                .get(&letter.to_uppercase())
                .cloned()
                .filter(|(m, _)| !m.is_empty())
                .unwrap_or_else(|| {
                    (
                        i18n::tf("Unidade {letter}", &[("letter", letter.clone())]),
                        None,
                    )
                });
            let by_name = model.to_uppercase();
            DiskDrive {
                kind: match d.kind() {
                    DiskKind::SSD => Some("SSD"),
                    DiskKind::HDD => Some("HDD"),
                    _ if by_name.contains("SSD") || by_name.contains("NVME") => Some("SSD"),
                    _ => None,
                },
                model,
                letter,
                smart,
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
    let windows = processes::windowed_pids();
    let mut list: Vec<TopProcess> = sys
        .processes()
        .values()
        .filter(|p| p.pid().as_u32() != 0)
        .map(|p| TopProcess {
            name: processes::display_name(&p.name().to_string_lossy()),
            pid: p.pid().as_u32(),
            cpu: p.accumulated_cpu_time() as f64 / 1000.0,
            cpu_pct: Some(round1(p.cpu_usage() as f64 / cores)),
            mem_mb: p.memory() / (1024 * 1024),
            has_window: windows.contains(&p.pid().as_u32()),
            can_end: !processes::is_protected(&p.name().to_string_lossy())
                && !processes::is_self(p.pid().as_u32())
                && p.pid().as_u32() > 4,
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
    rest.sort_by_key(|p| std::cmp::Reverse(p.mem_mb));
    picked.extend(rest.into_iter().take(20));
    // Só estes PIDs podem ser encerrados pela tela (end_process).
    processes::remember_listed(picked.iter().map(|p| (p.pid, p.name.clone())));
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

/** Uso da CPU dividido em usuário / sistema / ocioso (como system-tools.cjs (Electron)). */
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
    // O idioma vem do processo principal, como no preload do Electron.
    let script = format!(
        "window.__WINCARE_LOCALE__ = {};\n{}{BRIDGE}",
        serde_json::json!(i18n::current().id()),
        electron_data::take_script()
    );
    let built = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("WinCare")
        // O topo do app é a barra da janela (arrastar e botões em WindowControls.tsx).
        .decorations(false)
        .inner_size(1280.0, 800.0)
        .min_inner_size(900.0, 600.0)
        .initialization_script(&script)
        .on_page_load(|window, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                on_page_loaded(window.app_handle());
            }
        })
        .build();
    let Ok(window) = built else {
        return;
    };
    // Minimizar: a janela sai da barra de tarefas e o mini painel abre no canto.
    let (app, main) = (app.clone(), window.clone());
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::Resized(_) = event {
            if main.is_minimized().unwrap_or(false) && main.is_visible().unwrap_or(false) {
                minimize_to_panel(&app, &main);
            }
        }
    });
}

fn minimize_to_panel(app: &AppHandle, main: &tauri::WebviewWindow) {
    let _ = main.hide();
    log::info("app", "Janela minimizada: mini painel aberto");
    // Espera o Windows ativar a próxima janela; senão ela tira o foco do
    // painel na hora e ele se esconde.
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(250));
        let inner = app.clone();
        let _ = app.run_on_main_thread(move || panel::open_from_minimize(&inner));
    });
}

fn data_dir(_app: &AppHandle) -> std::path::PathBuf {
    identity::data_dir()
}

/** Sinais da atualização: a versão nova avisa que abriu; a anterior, que voltou. */
struct UpdateSignals {
    ok_file: Mutex<Option<std::path::PathBuf>>,
    rolled_back: Mutex<Option<String>>,
}

/** Janela carregou: avisa o atualizador e entrega avisos pendentes. */
fn on_page_loaded(app: &AppHandle) {
    let signals = app.state::<UpdateSignals>();
    if let Some(file) = signals.ok_file.lock().unwrap().take() {
        let _ = std::fs::write(file, app.package_info().version.to_string());
    }
    if let Some(version) = signals.rolled_back.lock().unwrap().take() {
        updater::show_rolled_back(version);
    }
    if let Some(bg) = app.try_state::<Arc<Background>>() {
        bg.on_page_loaded();
    }
}

#[tauri::command]
async fn check_for_update(app: AppHandle) -> serde_json::Value {
    let version = app.package_info().version.to_string();
    tauri::async_runtime::spawn_blocking(move || updater::check_for_update(&version))
        .await
        .unwrap_or_default()
}

/** Botão "Atualizar agora": baixa, abre o exe novo para a troca e fecha este. */
#[tauri::command]
async fn apply_update(app: AppHandle) -> serde_json::Value {
    let version = app.package_info().version.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let progress = |p: serde_json::Value| background::emit(&app, "updateProgress", p);
        let (mut result, new_exe) = updater::download_and_apply(&version, &progress);
        if let Some(exe) = new_exe {
            match updater::launch_apply(&exe) {
                Ok(()) => {
                    let app = app.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_millis(400));
                        app.exit(0);
                    });
                }
                Err(e) => {
                    result = serde_json::json!({ "ok": false, "reason": "failed", "message": e.to_string() });
                }
            }
        }
        log_failure("updater", &result);
        result
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
async fn open_release_page(app: AppHandle) -> serde_json::Value {
    let version = app.package_info().version.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let info = updater::check_for_update(&version);
        let ok = updater::open_release_page(info["htmlUrl"].as_str().unwrap_or(""));
        serde_json::json!({ "ok": ok, "info": info })
    })
    .await
    .unwrap_or_default()
}

/** Roda trabalho bloqueante (registro, disco, desinstalador) fora da thread da janela. */
async fn blocking<F>(work: F) -> serde_json::Value
where
    F: FnOnce() -> serde_json::Value + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .unwrap_or_else(|e| {
            log::error("comando", e.to_string());
            serde_json::json!({ "ok": false, "reason": e.to_string(), "items": [] })
        })
}

/** Falha de verdade (não "cancelado" nem "nada a fazer") vai para o log. */
fn log_failure(scope: &str, result: &serde_json::Value) {
    if result["ok"] == serde_json::json!(false) && result["reason"] == "failed" {
        log::error(scope, result["message"].as_str().unwrap_or("falhou"));
    }
}

// Etapa 4: Inicialização, Programas e limpeza de navegadores/apps.
#[tauri::command]
async fn list_startup() -> serde_json::Value {
    blocking(|| serde_json::json!(startup::list())).await
}

#[tauri::command]
async fn set_startup_enabled(id: String, enabled: bool) -> serde_json::Value {
    blocking(move || {
        let out = startup::set_enabled(&id, enabled);
        history::note_startup(&id, enabled, &out);
        out
    })
    .await
}

#[tauri::command]
async fn cleaner_scan() -> serde_json::Value {
    blocking(cleaner::scan).await
}

#[tauri::command]
async fn cleaner_clean(ids: Vec<String>) -> serde_json::Value {
    blocking(move || {
        let out = cleaner::clean(&ids);
        history::note_cleaner(&out);
        out
    })
    .await
}

#[tauri::command]
async fn list_programs() -> serde_json::Value {
    blocking(programs::list).await
}

#[tauri::command]
async fn uninstall_program(id: String) -> serde_json::Value {
    blocking(move || {
        let out = programs::uninstall(&id);
        history::note_uninstall(&out);
        out
    })
    .await
}

#[tauri::command]
async fn scan_leftovers(id: String) -> serde_json::Value {
    blocking(move || programs::scan_leftovers(&id)).await
}

#[tauri::command]
async fn remove_leftovers(app: AppHandle, ids: Vec<String>) -> serde_json::Value {
    let dir = data_dir(&app);
    blocking(move || {
        let out = programs::remove_leftovers(&ids, &dir);
        history::note_leftovers(&out);
        out
    })
    .await
}

// Etapa 5: resto da Limpeza (ferramentas, arquivos esquecidos, memória).
#[tauri::command]
async fn run_tool(
    app: AppHandle,
    command: String,
    elevated: bool,
    run_id: String,
) -> serde_json::Value {
    blocking(move || {
        if tools::is_launcher(&command) {
            tools::open_target(&command)
        } else {
            // Cada linha vai para a tela enquanto roda (SFC/DISM/CHKDSK).
            let mut live = |line: &str| {
                background::emit(
                    &app,
                    "runData",
                    serde_json::json!({ "runId": run_id, "chunk": format!("{line}\n") }),
                )
            };
            tools::run(&command, elevated, &mut live)
        }
    })
    .await
}

#[tauri::command]
async fn create_restore_point(description: String) -> serde_json::Value {
    blocking(move || tools::restore_point(&description)).await
}

#[tauri::command]
async fn restart_as_admin(app: AppHandle) -> serde_json::Value {
    blocking(move || tools::restart_as_admin(move || app.exit(0))).await
}

/** Erros e avisos da interface, como o console-message do Electron. */
#[tauri::command]
fn log_renderer(level: String, message: String) {
    log::renderer(&level, &message);
}

#[tauri::command]
fn is_elevated() -> bool {
    winshell::is_admin()
}

#[tauri::command]
async fn optimize_memory() -> serde_json::Value {
    blocking(|| {
        let out = tools::optimize_memory();
        history::note_memory(&out);
        out
    })
    .await
}

#[tauri::command]
async fn storage_forgotten(app: AppHandle, age: String) -> serde_json::Value {
    let downloads = app.path().download_dir().ok();
    let desktop = app.path().desktop_dir().ok();
    blocking(move || forgotten::scan(&age, downloads, desktop)).await
}

#[tauri::command]
async fn storage_trash(ids: Vec<String>, source: Option<String>) -> serde_json::Value {
    blocking(move || {
        let out = storage::trash(&ids);
        history::note_trash(source.as_deref().unwrap_or("files"), &out);
        out
    })
    .await
}

#[tauri::command]
async fn storage_reveal(id: String) -> serde_json::Value {
    blocking(move || storage::reveal(&id)).await
}

// Etapa 6: tela Disco (mapa, busca, duplicados, fotos, análises, saúde).
fn user_dirs(app: &AppHandle) -> disk::UserDirs {
    let p = app.path();
    disk::UserDirs {
        desktop: p.desktop_dir().ok(),
        downloads: p.download_dir().ok(),
        documents: p.document_dir().ok(),
        pictures: p.picture_dir().ok(),
        videos: p.video_dir().ok(),
        music: p.audio_dir().ok(),
    }
}

#[tauri::command]
async fn storage_scan_start(
    window: tauri::Window,
    target: String,
    drive: String,
) -> serde_json::Value {
    let owner = window.hwnd().ok().map(|h| h.0 as isize);
    blocking(move || {
        // WINCARE_TEST_PICK_FOLDER: só para o teste automático (vem do ambiente
        // de quem abriu o exe, nunca da tela), no lugar de clicar na janela.
        let folder = (target == "folder")
            .then(|| match std::env::var_os("WINCARE_TEST_PICK_FOLDER") {
                Some(dir) if !dir.is_empty() => Some(std::path::PathBuf::from(dir)),
                _ => winshell::pick_folder(&i18n::t("Escolha a pasta para analisar"), owner),
            })
            .flatten();
        storage::start_scan(&target, &drive, folder)
    })
    .await
}

#[tauri::command]
fn storage_scan_status() -> serde_json::Value {
    storage::status()
}

#[tauri::command]
fn storage_scan_cancel() -> serde_json::Value {
    storage::cancel_scan()
}

#[tauri::command]
async fn storage_children(id: Option<String>) -> serde_json::Value {
    blocking(move || storage::children(id.as_deref())).await
}

#[tauri::command]
async fn storage_find(
    category: String,
    size: String,
    age: String,
    sort: String,
) -> serde_json::Value {
    blocking(move || storage::find(&category, &size, &age, &sort)).await
}

#[tauri::command]
async fn storage_owners(ids: Vec<String>) -> serde_json::Value {
    blocking(move || storage::owners(&ids)).await
}

#[tauri::command]
async fn storage_duplicates_start(min_size: String) -> serde_json::Value {
    blocking(move || storage::start_duplicates(&min_size)).await
}

#[tauri::command]
fn storage_duplicates() -> serde_json::Value {
    storage::duplicates()
}

#[tauri::command]
async fn storage_photos_start() -> serde_json::Value {
    blocking(storage::start_photos).await
}

#[tauri::command]
fn storage_photos() -> serde_json::Value {
    storage::photos()
}

#[tauri::command]
async fn storage_snapshots(app: AppHandle) -> serde_json::Value {
    let dir = data_dir(&app);
    blocking(move || snapshots::list(&dir)).await
}

#[tauri::command]
async fn storage_snapshot_save(app: AppHandle) -> serde_json::Value {
    let dir = data_dir(&app);
    blocking(move || snapshots::save(&dir)).await
}

#[tauri::command]
async fn storage_snapshot_delete(app: AppHandle, id: String) -> serde_json::Value {
    let dir = data_dir(&app);
    blocking(move || snapshots::delete(&dir, &id)).await
}

#[tauri::command]
async fn storage_snapshot_compare(app: AppHandle, a: String, b: String) -> serde_json::Value {
    let dir = data_dir(&app);
    blocking(move || snapshots::compare(&dir, &a, &b)).await
}

#[tauri::command]
async fn disk_breakdown(app: AppHandle, drive: String, refresh: bool) -> serde_json::Value {
    let (dirs, data) = (user_dirs(&app), data_dir(&app));
    blocking(move || disk::breakdown(&drive, refresh, dirs, &data)).await
}

#[tauri::command]
async fn disk_health(details: bool) -> serde_json::Value {
    blocking(move || disk::health(details)).await
}

#[tauri::command]
async fn disk_usage(app: AppHandle) -> serde_json::Value {
    let downloads = app.path().download_dir().ok();
    blocking(move || disk::usage(downloads)).await
}

#[tauri::command]
async fn clear_disk_folder(id: String) -> serde_json::Value {
    blocking(move || {
        let out = disk::clear_folder(&id);
        history::note_disk_folder(&id, &out);
        out
    })
    .await
}

// Etapa 12: detalhes (src/export.rs, src/shortcuts.rs, src/boot.rs,
// src/bluetooth.rs, src/panel.rs, src/gpu.rs).
#[tauri::command]
async fn export_table(
    app: AppHandle,
    window: tauri::Window,
    payload: serde_json::Value,
) -> serde_json::Value {
    let owner = window.hwnd().ok().map(|h| h.0 as isize);
    export::export_table(&app, payload, owner).await
}

#[tauri::command]
async fn save_report_pdf(
    app: AppHandle,
    window: tauri::Window,
    html: String,
    default_name: String,
    title: String,
) -> serde_json::Value {
    let owner = window.hwnd().ok().map(|h| h.0 as isize);
    export::save_report_pdf(&app, &html, &default_name, &title, owner).await
}

#[tauri::command]
async fn save_text_file(
    window: tauri::Window,
    content: String,
    default_name: String,
    title: String,
) -> serde_json::Value {
    let owner = window.hwnd().ok().map(|h| h.0 as isize);
    blocking(move || export::save_text_file(&content, &default_name, &title, owner)).await
}

#[tauri::command]
async fn shortcuts_state() -> serde_json::Value {
    blocking(shortcuts::state).await
}

#[tauri::command]
async fn set_shortcuts(patch: serde_json::Value) -> serde_json::Value {
    blocking(move || shortcuts::set(&patch)).await
}

#[tauri::command]
async fn power_state() -> serde_json::Value {
    blocking(power::state).await
}

#[tauri::command]
async fn power_schedule(seconds: u64) -> serde_json::Value {
    blocking(move || power::schedule(seconds)).await
}

#[tauri::command]
async fn power_cancel() -> serde_json::Value {
    blocking(power::cancel).await
}

#[tauri::command]
async fn taskbar_state() -> serde_json::Value {
    blocking(taskbar::state).await
}

/** Pede ao Windows para fixar na barra de tarefas (ele pergunta ao usuário). */
#[tauri::command]
async fn taskbar_pin(app: AppHandle) -> serde_json::Value {
    blocking(move || {
        // O Windows só fixa app sem pacote que tenha atalho no Menu Iniciar.
        shortcuts::set(&serde_json::json!({ "startMenu": true }));
        let (tx, rx) = std::sync::mpsc::channel();
        let asked = app.run_on_main_thread(move || {
            let _ = tx.send(taskbar::start());
        });
        let request = asked
            .ok()
            .and_then(|()| rx.recv_timeout(std::time::Duration::from_secs(10)).ok())
            .flatten();
        taskbar::finish(request)
    })
    .await
}

#[tauri::command]
async fn boot_times() -> serde_json::Value {
    blocking(|| boot::read(forgotten::now_ms(), &history::read().events)).await
}

#[tauri::command]
async fn bluetooth() -> serde_json::Value {
    blocking(bluetooth::status).await
}

#[tauri::command]
fn panel_expand(app: AppHandle, expanded: bool) -> serde_json::Value {
    panel::set_expanded(&app, expanded)
}

/** Tamanho do painel escolhido pelo usuário; sem números volta ao padrão. */
#[tauri::command]
fn panel_resize(app: AppHandle, width: Option<f64>, height: Option<f64>) -> serde_json::Value {
    panel::resize(&app, width, height)
}

#[tauri::command]
fn panel_close(app: AppHandle) -> serde_json::Value {
    panel::hide(&app);
    serde_json::json!({ "ok": true })
}

/** "Fechar o WinCare" do mini painel (com confirmação na tela): sai de vez. */
#[tauri::command]
fn app_quit(app: AppHandle) {
    log::info("app", "Fechado pelo mini painel");
    app.exit(0);
}

#[tauri::command]
fn panel_escape(app: AppHandle) {
    panel::escape(&app);
}

#[tauri::command]
fn panel_open_app(app: AppHandle, bg: State<Arc<Background>>, to: String) -> serde_json::Value {
    panel::hide(&app);
    bg.open_app(Some(&to), None);
    serde_json::json!({ "ok": true })
}

/** Zoom da interface (a tela guarda o nível nas Configurações e manda aplicar). */
#[tauri::command]
fn set_zoom(window: tauri::WebviewWindow, factor: f64) {
    if factor.is_finite() {
        let _ = window.set_zoom(factor.clamp(0.8, 2.0));
    }
}

// Etapa 11: tela Inteligência, "PC lento" e encerrar processos
// (src/slow.rs, src/processes.rs, perfis de energia em src/system.rs).
#[tauri::command]
async fn slow_check(wmi: State<'_, Arc<wmi_info::WmiCache>>) -> Result<serde_json::Value, ()> {
    // Temperatura do processador: a leitura do monitor dos últimos 2 minutos.
    // A da placa de vídeo, se não houver leitura recente, vem do driver na hora.
    let recent = wmi.recent_temperatures(120_000);
    Ok(blocking(move || {
        let cpu = recent.and_then(|t| t.0).map(f64::from);
        let gpu = match recent {
            Some((_, gpu)) => gpu,
            None => gpu::read().temperature,
        };
        slow::run(cpu, gpu.map(f64::from))
    })
    .await)
}

#[tauri::command]
async fn slow_check_end_app(key: String) -> serde_json::Value {
    blocking(move || slow::end_app(&key)).await
}

#[tauri::command]
async fn end_process(pid: u32) -> serde_json::Value {
    blocking(move || processes::end_process(pid)).await
}

#[tauri::command]
async fn power_plan(action: String, profile: String) -> serde_json::Value {
    blocking(move || system::power_plan(&action, &profile)).await
}

// Aba Gamer (src/gamer.rs, src/fps.rs, src/gamer_checks.rs, src/games_library.rs).
#[tauri::command]
async fn gamer_state() -> serde_json::Value {
    blocking(gamer::state).await
}

#[tauri::command]
async fn gamer_overlay_state() -> serde_json::Value {
    blocking(gamer::overlay_state).await
}

#[tauri::command]
async fn gamer_sessions() -> serde_json::Value {
    blocking(gamer::sessions).await
}

#[tauri::command]
async fn gamer_clear_sessions() -> serde_json::Value {
    blocking(gamer::clear_sessions).await
}

#[tauri::command]
async fn gamer_set_game_mode(enabled: bool) -> serde_json::Value {
    blocking(move || gamer::set_game_mode(enabled)).await
}

#[tauri::command]
async fn gamer_set_settings(patch: serde_json::Value) -> serde_json::Value {
    blocking(move || gamer::set_settings(&patch)).await
}

#[tauri::command]
async fn gamer_mark_game(mark: bool, exe: Option<String>) -> serde_json::Value {
    blocking(move || gamer::mark_game(mark, exe.as_deref())).await
}

#[tauri::command]
async fn gamer_library() -> serde_json::Value {
    blocking(gamer::library).await
}

/** `online`: só quando a pessoa pede a consulta do driver ao fabricante. */
#[tauri::command]
async fn gamer_checks(online: Option<bool>) -> serde_json::Value {
    let online = online.unwrap_or(false);
    blocking(move || gamer::checks(online)).await
}

#[tauri::command]
async fn gamer_fix(id: String) -> serde_json::Value {
    blocking(move || gamer_checks::fix(&id)).await
}

#[tauri::command]
async fn gamer_ping() -> serde_json::Value {
    blocking(gamer::ping).await
}

// Etapa 10: telas Sistema e Redes (src/system.rs, src/network.rs).
#[tauri::command]
async fn security_status() -> serde_json::Value {
    blocking(system::security).await
}

#[tauri::command]
async fn problem_devices() -> serde_json::Value {
    blocking(system::problem_devices).await
}

#[tauri::command]
async fn browser_extensions() -> serde_json::Value {
    blocking(system::browser_extensions).await
}

#[tauri::command]
async fn battery_report() -> serde_json::Value {
    blocking(system::battery).await
}

#[tauri::command]
async fn open_battery_report(app: AppHandle) -> serde_json::Value {
    let dir = data_dir(&app);
    blocking(move || system::open_battery_report(&dir)).await
}

#[tauri::command]
async fn network_status() -> serde_json::Value {
    blocking(network::status).await
}

#[tauri::command]
async fn speed_test() -> serde_json::Value {
    blocking(network::speed_test).await
}

// Etapa 9: atualizar programas pelo winget (src/winget.rs).
#[tauri::command]
async fn program_updates() -> serde_json::Value {
    blocking(winget::list).await
}

#[tauri::command]
async fn program_update_enqueue(ids: Vec<String>) -> serde_json::Value {
    blocking(move || winget::enqueue(&ids)).await
}

#[tauri::command]
fn program_update_cancel() -> serde_json::Value {
    winget::cancel()
}

#[tauri::command]
fn program_update_state() -> serde_json::Value {
    winget::queue_state()
}

#[tauri::command]
fn program_update_dismiss() -> serde_json::Value {
    winget::dismiss()
}

#[tauri::command]
fn program_update_ignore(id: String, mode: String) -> serde_json::Value {
    winget::ignore(&id, &mode)
}

#[tauri::command]
fn program_update_restore(id: String) -> serde_json::Value {
    winget::restore(&id)
}

// Etapa 8: Histórico e Agendamento (src/history.rs, src/scheduler.rs).
/** Nota de saúde calculada pela tela: bandeja e média por dia do Histórico. */
#[tauri::command]
async fn record_health(score: f64) {
    blocking(move || serde_json::Value::Bool(history::record_health(score))).await;
}

#[tauri::command]
async fn maintenance_history() -> serde_json::Value {
    blocking(history::public_json).await
}

#[tauri::command]
async fn clear_maintenance_history() -> serde_json::Value {
    blocking(|| serde_json::json!({ "ok": history::clear() })).await
}

#[tauri::command]
async fn list_schedules(app: AppHandle) -> serde_json::Value {
    let dir = data_dir(&app);
    blocking(move || scheduler::list(&dir)).await
}

#[tauri::command]
async fn set_schedule(app: AppHandle, job: String, config: serde_json::Value) -> serde_json::Value {
    let dir = data_dir(&app);
    blocking(move || scheduler::set(&dir, &job, &config)).await
}

#[tauri::command]
async fn remove_schedule(job: String) -> serde_json::Value {
    blocking(move || scheduler::remove(&job)).await
}

#[tauri::command]
async fn run_schedule_now(job: String) -> serde_json::Value {
    blocking(move || scheduler::run_now(&job)).await
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    // Aberto pelo Agendador de Tarefas para uma rotina: sem janela.
    if let Some(code) = scheduler::run_job(&args) {
        std::process::exit(code);
    }
    // Aberto como administrador só para uma ferramenta da Limpeza (ex.: Prefetch).
    if let Some(code) = tools::run_elevated_tool(&args) {
        std::process::exit(code);
    }
    // Aberto como administrador só para apagar sobras de sistema: sem janela.
    if let Some(code) = programs::run_elevated_job(&args) {
        std::process::exit(code);
    }
    // Aberto pelo app antigo para trocar o exe: sem janela, só a troca.
    if let Some(apply) = updater::parse_apply_args(&args) {
        std::process::exit(updater::run_apply(apply));
    }
    let ok_file = updater::arg_value(&args, updater::OK_ARG)
        .map(std::path::PathBuf::from)
        .filter(|p| p.is_absolute());
    // Só para o teste de "versão nova que não abre" (tests/tauri/test-update.cjs).
    if ok_file.is_some() && std::env::var("WINCARE_UPDATE_SIMULATE_BROKEN").as_deref() == Ok("1") {
        std::process::exit(3);
    }
    let rolled_back = updater::arg_value(&args, updater::ROLLED_BACK_ARG);
    // Reaberto como administrador: a cópia anterior ainda está fechando.
    if let Some(pid) =
        updater::arg_value(&args, single::AFTER_PID_ARG).and_then(|v| v.parse::<u32>().ok())
    {
        single::wait_for_exit(pid, std::time::Duration::from_secs(10));
    }
    let hidden = args.iter().any(|a| a == "--hidden");
    let wmi = wmi_info::start();
    tauri::Builder::default()
        .manage(Metrics(Mutex::new(System::new().expect("sysinfo"))))
        .manage(wmi.clone())
        .manage(CpuTimes(Mutex::new(None)))
        .manage(UpdateSignals {
            ok_file: Mutex::new(ok_file),
            rolled_back: Mutex::new(rolled_back),
        })
        .invoke_handler(tauri::generate_handler![
            app_version,
            system_info,
            disks,
            top_processes,
            processes,
            cpu_breakdown,
            background::background_state,
            background::set_background_settings,
            background::check_alerts_now,
            background::snooze_alerts,
            background::test_notification,
            background::take_tray_command,
            background::set_locale,
            check_for_update,
            log_renderer,
            apply_update,
            open_release_page,
            list_startup,
            set_startup_enabled,
            cleaner_scan,
            cleaner_clean,
            list_programs,
            uninstall_program,
            scan_leftovers,
            remove_leftovers,
            run_tool,
            create_restore_point,
            restart_as_admin,
            is_elevated,
            optimize_memory,
            storage_forgotten,
            storage_trash,
            storage_reveal,
            storage_scan_start,
            storage_scan_status,
            storage_scan_cancel,
            storage_children,
            storage_find,
            storage_owners,
            storage_duplicates_start,
            storage_duplicates,
            storage_photos_start,
            storage_photos,
            storage_snapshots,
            storage_snapshot_save,
            storage_snapshot_delete,
            storage_snapshot_compare,
            disk_breakdown,
            disk_health,
            disk_usage,
            clear_disk_folder,
            record_health,
            maintenance_history,
            clear_maintenance_history,
            list_schedules,
            set_schedule,
            remove_schedule,
            run_schedule_now,
            program_updates,
            program_update_enqueue,
            program_update_cancel,
            program_update_state,
            program_update_dismiss,
            program_update_ignore,
            program_update_restore,
            security_status,
            problem_devices,
            browser_extensions,
            battery_report,
            open_battery_report,
            network_status,
            speed_test,
            slow_check,
            slow_check_end_app,
            end_process,
            power_plan,
            export_table,
            save_report_pdf,
            save_text_file,
            shortcuts_state,
            set_shortcuts,
            taskbar_state,
            taskbar_pin,
            power_state,
            power_schedule,
            power_cancel,
            boot_times,
            bluetooth,
            panel_expand,
            panel_close,
            panel_resize,
            panel_escape,
            panel_open_app,
            app_quit,
            gamer_state,
            gamer_overlay_state,
            gamer_sessions,
            gamer_clear_sessions,
            gamer_set_game_mode,
            gamer_set_settings,
            gamer_mark_game,
            gamer_library,
            gamer_checks,
            gamer_fix,
            gamer_ping,
            set_zoom,
        ])
        .setup(move |app| {
            let dir = data_dir(app.handle());
            log::init(&dir);
            // Uma cópia só: abrir de novo mostra a janela da que já está aberta.
            let handle = app.handle().clone();
            let first = single::claim(&dir, move || {
                let inner = handle.clone();
                let _ = handle.run_on_main_thread(move || {
                    panel::hide(&inner);
                    show_main(&inner);
                });
            });
            if !first {
                std::process::exit(0);
            }
            log::info(
                "app",
                format!("WinCare {} aberto", app.package_info().version),
            );
            identity::migrate_legacy_data(&dir);
            electron_data::prepare(&dir);
            // Exe instalado: "Abrir com o Windows", rotinas e atalhos que já
            // existem (do Electron ou da versão de teste) abrem este exe.
            // WINCARE_TEST_TAKEOVER: só para o teste automático (nomes "-Dev").
            if identity::takes_over() {
                let dir = dir.clone();
                std::thread::spawn(move || {
                    background::repair_open_at_login();
                    scheduler::repair_tasks(&dir);
                    shortcuts::repair();
                });
            }
            shortcuts::set_process_app_id();
            panel::start_release(app.handle());
            // WINCARE_TEST_OPEN_PANEL: só para o teste automático (vem do ambiente
            // de quem abriu o exe), no lugar de clicar no ícone da bandeja.
            if std::env::var_os("WINCARE_TEST_OPEN_PANEL").is_some() {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(3));
                    let inner = handle.clone();
                    let _ = handle.run_on_main_thread(move || panel::toggle(&inner, None));
                });
            }
            i18n::init(&dir);
            panel::init(&dir);
            // Histórico: a tela atualiza sozinha quando algo é registrado.
            let handle = app.handle().clone();
            history::init(
                &dir,
                Some(Box::new(move || {
                    background::emit(&handle, "historyChanged", serde_json::Value::Null)
                })),
            );
            // Menu, dica e ícone de verdade vêm do Background (refresh_tray).
            TrayIconBuilder::with_id("tray")
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("WinCare")
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| {
                    if let Some(bg) = app.try_state::<Arc<Background>>() {
                        bg.handle_menu(event.id.as_ref());
                    }
                })
                // Clique: mini painel; duplo clique: o app; mouse em cima: prepara o painel.
                .on_tray_icon_event(|tray, event| match event {
                    TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        position,
                        ..
                    } => panel::toggle(tray.app_handle(), Some((position.x, position.y))),
                    TrayIconEvent::DoubleClick {
                        button: MouseButton::Left,
                        ..
                    } => {
                        panel::hide(tray.app_handle());
                        show_main(tray.app_handle());
                    }
                    TrayIconEvent::Enter { .. } => panel::prepare(tray.app_handle()),
                    _ => {}
                })
                .build(app)?;
            // Atualizações de programas: a fila continua ao trocar de tela.
            let (h1, h3) = (app.handle().clone(), app.handle().clone());
            winget::init(
                &dir,
                winget::Hooks {
                    on_change: Box::new(move |state| {
                        background::emit(&h1, "programUpdateQueue", state)
                    }),
                    on_item_done: Box::new(|out| {
                        if let Some(event) = winget::history_event(out) {
                            history::record(event);
                        }
                    }),
                    on_finished: Box::new(move |state| {
                        let Some(summary) = state.get("summary").filter(|s| s.is_object()) else {
                            return;
                        };
                        let Some(bg) = h3.try_state::<Arc<Background>>() else {
                            return;
                        };
                        let failures: Vec<String> = summary["failures"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .map(|f| {
                                format!(
                                    "{}: {}",
                                    f["name"].as_str().unwrap_or(""),
                                    f["message"].as_str().unwrap_or("")
                                )
                            })
                            .collect();
                        let body = if failures.is_empty() {
                            i18n::t("Clique para ver os detalhes.")
                        } else {
                            failures.join("\n")
                        };
                        bg.notify_if_unseen(
                            &i18n::tf(
                                "Atualizações de programas: {title}",
                                &[("title", summary["title"].as_str().unwrap_or("").to_string())],
                            ),
                            &body,
                            "/programas",
                        );
                    }),
                },
            );
            gamer::init(app.handle().clone(), &dir);
            let bg = Background::start(app.handle().clone(), dir, hidden, wmi.clone());
            app.manage(bg.clone());
            bg.refresh_tray();

            if !hidden {
                show_main(app.handle());
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("falha ao iniciar o WinCare")
        .run(|app, event| {
            // Última janela fechada: fica na bandeja (opção ligada ou aberto com
            // o Windows) ou sai, como o Electron. Na bandeja o WebView2 já saiu
            // da memória; o ícone abre uma janela nova.
            if let tauri::RunEvent::Exit = event {
                gamer::shutdown();
                history::flush();
            }
            if let tauri::RunEvent::ExitRequested { api, code, .. } = event {
                if code.is_none() {
                    if let Some(bg) = app.try_state::<Arc<Background>>() {
                        if bg.keep_in_tray() {
                            api.prevent_exit();
                            bg.on_hidden_to_tray();
                        }
                    }
                }
            }
        });
}
