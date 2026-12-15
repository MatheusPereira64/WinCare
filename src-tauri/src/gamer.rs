// Aba Gamer: monitor de jogos que roda junto com o app.
//
// - FPS e tempo de quadro do jogo pelos eventos do Windows (src/fps.rs);
// - jogo = exe dentro da pasta de um jogo instalado (src/games_library.rs), app
//   em tela cheia que não é navegador/player, ou um app que o usuário marcou;
// - sessão: do primeiro quadro até o jogo fechar (ou 2 min sem quadros). Guarda
//   o resumo em gamer\sessions.json e avisa no fim, nunca durante a partida;
// - Modo Jogo: plano de energia de alto desempenho, memória otimizada e rotinas
//   do WinCare pausadas; ao desligar (ou ao fechar o jogo) tudo volta;
// - mini painel de FPS sobre o jogo (janela transparente que não recebe clique
//   nem foco; funciona em tela cheia sem borda ou janela).
//
// Custo: a medição só roda com uma destas ligadas (sessões automáticas, mini
// painel ou a aba aberta). Os eventos chegam agrupados a cada segundo; a
// placa de vídeo é lida a cada 3 s só com um jogo aberto ou a aba na tela.
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
use tauri::{AppHandle, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder};
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Gdi::{
    EnumDisplaySettingsW, GetMonitorInfoW, MonitorFromWindow, DEVMODEW, ENUM_CURRENT_SETTINGS,
    MONITORINFO, MONITORINFOEXW, MONITOR_DEFAULTTONEAREST,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId,
    SetWindowLongPtrW, ShowWindow, GWL_EXSTYLE, SW_SHOWNOACTIVATE, WS_EX_NOACTIVATE,
    WS_EX_TOOLWINDOW,
};

use crate::fps::{self, FrameStats, Tracker};
use crate::games_library::{self, Game};
use crate::i18n::{t, tf};

const SESSION_NAME: &str = "WinCare-FPS";
const OVERLAY: &str = "game-overlay";
/** Sessão menor que isto não é guardada (abriu e fechou, tela de erro). */
const MIN_SESSION: Duration = Duration::from_secs(60);
/** Sem quadros por este tempo: a partida acabou (jogo minimizado, menu parado). */
const IDLE_END: Duration = Duration::from_secs(120);
const MAX_SESSIONS: usize = 300;
const FRAME_WINDOW: usize = 240;
const FPS_HISTORY: usize = 120;
/** Quadros por segundo para considerar que um app está desenhando de verdade. */
const MIN_FRAMES_PER_TICK: usize = 15;
/** Histograma do tempo de quadro: faixas de 0,5 ms até 250 ms. */
const HIST_STEP: f64 = 0.5;
const HIST_BINS: usize = 500;

/* ------------------------------ Configurações ------------------------------ */

#[derive(Clone, Debug, PartialEq)]
pub struct Settings {
    pub auto_sessions: bool,
    pub overlay: bool,
    pub alerts: bool,
    pub auto_game_mode: bool,
    /** Exes (só o nome, minúsculo) que o usuário marcou como jogo. */
    pub custom_games: Vec<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            auto_sessions: true,
            overlay: false,
            alerts: true,
            auto_game_mode: false,
            custom_games: vec![],
        }
    }
}

impl Settings {
    pub fn from_json(v: &Value) -> Settings {
        let d = Settings::default();
        let flag = |key: &str, default: bool| v[key].as_bool().unwrap_or(default);
        Settings {
            auto_sessions: flag("autoSessions", d.auto_sessions),
            overlay: flag("overlay", d.overlay),
            alerts: flag("alerts", d.alerts),
            auto_game_mode: flag("autoGameMode", d.auto_game_mode),
            custom_games: v["customGames"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .map(|s| s.trim().to_lowercase())
                .filter(|s| valid_exe_name(s))
                .take(50)
                .collect(),
        }
    }

    pub fn to_json(&self) -> Value {
        json!({
            "autoSessions": self.auto_sessions,
            "overlay": self.overlay,
            "alerts": self.alerts,
            "autoGameMode": self.auto_game_mode,
            "customGames": self.custom_games,
        })
    }

    /** Só as chaves conhecidas, só booleanos (a lista de jogos tem comando próprio). */
    pub fn apply_patch(&mut self, patch: &Value) {
        let set = |key: &str, field: &mut bool| {
            if let Some(b) = patch[key].as_bool() {
                *field = b;
            }
        };
        set("autoSessions", &mut self.auto_sessions);
        set("overlay", &mut self.overlay);
        set("alerts", &mut self.alerts);
        set("autoGameMode", &mut self.auto_game_mode);
    }
}

fn valid_exe_name(s: &str) -> bool {
    s.len() <= 120
        && s.ends_with(".exe")
        && !s.contains(['\\', '/', ':'])
        && !s.trim_end_matches(".exe").is_empty()
}

/** Apps que ficam em tela cheia mas não são jogos (navegadores, players, launchers). */
const NOT_GAMES: &[&str] = &[
    "applicationframehost.exe",
    "brave.exe",
    "chrome.exe",
    "discord.exe",
    "epicgameslauncher.exe",
    "explorer.exe",
    "firefox.exe",
    "lockapp.exe",
    "mpc-hc64.exe",
    "mpv.exe",
    "msedge.exe",
    "msedgewebview2.exe",
    "obs64.exe",
    "opera.exe",
    "opera_gx.exe",
    "potplayermini64.exe",
    "powerpnt.exe",
    "searchhost.exe",
    "shellexperiencehost.exe",
    "spotify.exe",
    "startmenuexperiencehost.exe",
    "steamwebhelper.exe",
    "systemsettings.exe",
    "teams.exe",
    "textinputhost.exe",
    "vivaldi.exe",
    "vlc.exe",
    "wincare.exe",
    "zoom.exe",
];

pub fn exe_name(path: &str) -> String {
    path.rsplit(['\\', '/'])
        .next()
        .unwrap_or(path)
        .to_lowercase()
}

/** É jogo? Pasta de jogo instalado, marcado pelo usuário, ou tela cheia que não é app comum. */
pub fn is_game(exe: &str, in_library: bool, fullscreen: bool, custom: &[String]) -> bool {
    let name = exe_name(exe);
    if custom.contains(&name) {
        return true;
    }
    if NOT_GAMES.contains(&name.as_str()) {
        return false;
    }
    in_library || fullscreen
}

/* ------------------------------ Contas puras ------------------------------ */

/**
 * O que está segurando o FPS: "cap" (no limite da tela/V-Sync), "gpu" (placa
 * de vídeo no máximo) ou "cpu" (placa folgada e um núcleo do processador no talo).
 */
pub fn bottleneck(
    fps: f64,
    gpu_usage: Option<u32>,
    max_core: Option<f32>,
    refresh_hz: Option<u32>,
) -> Option<&'static str> {
    if let Some(hz) = refresh_hz.filter(|h| *h > 0) {
        let hz = hz as f64;
        if fps >= hz * 0.97 && fps <= hz * 1.03 {
            return Some("cap");
        }
    }
    let gpu = gpu_usage?;
    if gpu >= 95 {
        return Some("gpu");
    }
    if gpu < 85 && max_core.is_some_and(|c| c >= 90.0) {
        return Some("cpu");
    }
    None
}

/** Engasgo: quadro bem mais lento que a média recente (e acima de 33 ms). */
pub fn is_stutter(frame_ms: f64, recent_avg_ms: f64) -> bool {
    recent_avg_ms > 0.0 && frame_ms > 33.4 && frame_ms > recent_avg_ms * 2.5
}

fn hist_bin(ms: f64) -> usize {
    ((ms / HIST_STEP) as usize).min(HIST_BINS)
}

/** Percentil do tempo de quadro pelo histograma (ms, no topo da faixa). */
pub fn hist_percentile(hist: &[u64], p: f64) -> f64 {
    let total: u64 = hist.iter().sum();
    if total == 0 {
        return 0.0;
    }
    let target = ((p / 100.0) * total as f64).ceil() as u64;
    let mut seen = 0;
    for (i, n) in hist.iter().enumerate() {
        seen += n;
        if seen >= target.max(1) {
            return (i + 1) as f64 * HIST_STEP;
        }
    }
    hist.len() as f64 * HIST_STEP
}

/** Avisos do fim da partida (ids; a tela e a notificação explicam). */
pub fn session_alerts(s: &Value) -> Vec<&'static str> {
    let mut out = Vec::new();
    let n = |k: &str| s[k].as_f64();
    if n("gpuTempMax").is_some_and(|t| t >= 85.0) {
        out.push("gpu-hot");
    }
    if n("cpuTempMax").is_some_and(|t| t >= 90.0) {
        out.push("cpu-hot");
    }
    if let (Some(stutters), Some(minutes)) = (n("stutters"), n("minutes")) {
        if minutes > 0.0 && stutters / minutes >= 3.0 {
            out.push("stutters");
        }
    }
    if n("vramMaxPct").is_some_and(|v| v >= 95.0) {
        out.push("vram-full");
    }
    out
}

fn round1(x: f64) -> f64 {
    (x * 10.0).round() / 10.0
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/* ------------------------------ Janela em foco ------------------------------ */

struct Foreground {
    pid: u32,
    fullscreen: bool,
    /** Monitor ("\\.\DISPLAY1") e o canto dele em px. */
    device: String,
    origin: (i32, i32),
}

fn foreground() -> Option<Foreground> {
    // SAFETY: só consultas de janela/monitor com estruturas na pilha.
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.0.is_null() {
            return None;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid as *mut u32));
        let mut rect = RECT::default();
        GetWindowRect(hwnd, &mut rect).ok()?;
        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let mut info = MONITORINFOEXW {
            monitorInfo: MONITORINFO {
                cbSize: std::mem::size_of::<MONITORINFOEXW>() as u32,
                ..Default::default()
            },
            ..Default::default()
        };
        let have = GetMonitorInfoW(
            monitor,
            &mut info as *mut MONITORINFOEXW as *mut MONITORINFO,
        )
        .as_bool();
        let m = info.monitorInfo.rcMonitor;
        let fullscreen = have
            && rect.left <= m.left
            && rect.top <= m.top
            && rect.right >= m.right
            && rect.bottom >= m.bottom;
        let end = info.szDevice.iter().position(|c| *c == 0).unwrap_or(0);
        Some(Foreground {
            pid,
            fullscreen,
            device: String::from_utf16_lossy(&info.szDevice[..end]),
            origin: (m.left, m.top),
        })
    }
}

fn current_refresh(device: &str) -> Option<u32> {
    if device.is_empty() {
        return None;
    }
    let name: Vec<u16> = device.encode_utf16().chain([0]).collect();
    let mut dm = DEVMODEW {
        dmSize: std::mem::size_of::<DEVMODEW>() as u16,
        ..Default::default()
    };
    // SAFETY: nome terminado em zero e DEVMODEW com dmSize.
    unsafe {
        EnumDisplaySettingsW(
            windows::core::PCWSTR(name.as_ptr()),
            ENUM_CURRENT_SETTINGS,
            &mut dm,
        )
    }
    .as_bool()
    .then_some(dm.dmDisplayFrequency)
    .filter(|hz| *hz > 1)
}

/* ------------------------------ Temperatura da CPU ------------------------------ */

/**
 * A "zona térmica" do Windows não é a temperatura do processador. A real só
 * com driver de kernel, que o WinCare não instala: usa a leitura do
 * LibreHardwareMonitor (ou OpenHardwareMonitor) quando ele está aberto.
 */
fn cpu_temperature() -> Option<f64> {
    for ns in ["ROOT\\LibreHardwareMonitor", "ROOT\\OpenHardwareMonitor"] {
        let Ok(con) = wmi::WMIConnection::with_namespace_path(ns) else {
            continue;
        };
        let rows = crate::wmi_info::query(
            &con,
            "SELECT Name, Value, Parent FROM Sensor WHERE SensorType='Temperature'",
        );
        let cpu: Vec<(String, f64)> = rows
            .iter()
            .filter(|r| {
                crate::wmi_info::text(r.get("Parent"))
                    .is_some_and(|p| p.to_lowercase().contains("cpu"))
            })
            .filter_map(|r| {
                Some((
                    crate::wmi_info::text(r.get("Name"))?,
                    crate::wmi_info::num(r.get("Value"))?,
                ))
            })
            .filter(|(_, v)| *v > 5.0 && *v < 130.0)
            .collect();
        let preferred = cpu.iter().find(|(name, _)| {
            let n = name.to_lowercase();
            n.contains("package") || n.contains("tctl") || n.contains("tdie")
        });
        if let Some((_, v)) = preferred {
            return Some(*v);
        }
        if let Some(max) = cpu.iter().map(|(_, v)| *v).reduce(f64::max) {
            return Some(max);
        }
    }
    None
}

/* ------------------------------ Sessão em andamento ------------------------------ */

struct Session {
    pid: u32,
    game_id: Option<String>,
    name: String,
    store: Option<&'static str>,
    exe: String,
    origin: (i32, i32),
    refresh_hz: Option<u32>,
    started_ms: u64,
    started: Instant,
    last_frame: Instant,
    frames: u64,
    total_ms: f64,
    hist: Vec<u64>,
    ema_ms: f64,
    stutters: u32,
    frame_window: VecDeque<f64>,
    fps_history: VecDeque<f64>,
    last_stats: Option<FrameStats>,
    gpu_temp_max: Option<f64>,
    gpu_usage_sum: f64,
    gpu_samples: u32,
    vram_max_pct: Option<f64>,
    cpu_temp_max: Option<f64>,
    game_mode: bool,
    bottlenecks: HashMap<&'static str, u32>,
    bottleneck: Option<&'static str>,
    cpu_game: Option<f64>,
    ram_game_mb: Option<u64>,
}

impl Session {
    fn push_frames(&mut self, frames: &[f64]) {
        for &ms in frames {
            if self.ema_ms > 0.0 && is_stutter(ms, self.ema_ms) {
                self.stutters += 1;
            }
            self.ema_ms = if self.ema_ms == 0.0 {
                ms
            } else {
                self.ema_ms * 0.95 + ms * 0.05
            };
            self.frames += 1;
            self.total_ms += ms;
            self.hist[hist_bin(ms)] += 1;
            if self.frame_window.len() == FRAME_WINDOW {
                self.frame_window.pop_front();
            }
            self.frame_window.push_back(ms);
        }
        if let Some(stats) = fps::frame_stats(frames) {
            if self.fps_history.len() == FPS_HISTORY {
                self.fps_history.pop_front();
            }
            self.fps_history.push_back(stats.fps);
            self.last_stats = Some(stats);
            self.last_frame = Instant::now();
        }
    }

    fn summary(&self) -> Value {
        let minutes = self.started.elapsed().as_secs_f64() / 60.0;
        let avg_ms = if self.frames > 0 {
            self.total_ms / self.frames as f64
        } else {
            0.0
        };
        let p99 = hist_percentile(&self.hist, 99.0);
        let bottleneck = self
            .bottlenecks
            .iter()
            .max_by_key(|(_, n)| **n)
            .filter(|(_, n)| **n as f64 >= minutes * 60.0 * 0.3)
            .map(|(k, _)| *k);
        let mut s = json!({
            "id": format!("{}-{}", self.started_ms, self.pid),
            "gameId": self.game_id,
            "name": self.name,
            "store": self.store,
            "exe": exe_name(&self.exe),
            "startedAt": self.started_ms,
            "endedAt": now_ms(),
            "minutes": round1(minutes),
            "avgFps": if avg_ms > 0.0 { round1(1000.0 / avg_ms) } else { 0.0 },
            "low1Fps": if p99 > 0.0 { round1(1000.0 / p99) } else { 0.0 },
            "stutters": self.stutters,
            "gpuTempMax": self.gpu_temp_max,
            "gpuUsageAvg": (self.gpu_samples > 0).then(|| (self.gpu_usage_sum / self.gpu_samples as f64).round()),
            "vramMaxPct": self.vram_max_pct.map(f64::round),
            "cpuTempMax": self.cpu_temp_max.map(f64::round),
            "gameMode": self.game_mode,
            "bottleneck": bottleneck,
        });
        let alerts = session_alerts(&s);
        s["alerts"] = json!(alerts);
        s
    }
}

/* ------------------------------ Monitor ------------------------------ */

#[derive(Default)]
struct GameModeState {
    active: bool,
    since: u64,
    previous_plan: Option<String>,
    /** Ligado sozinho com o jogo: desliga quando a partida acaba. */
    by_session: bool,
}

struct Inner {
    settings: Settings,
    permission: &'static str,
    live: Option<fps::Live>,
    last_try: Option<Instant>,
    viewed_at: Option<Instant>,
    session: Option<Session>,
    /** Último app (que não é o WinCare) desenhando em primeiro plano. */
    focus: Option<Value>,
    game_mode: GameModeState,
    gpu: crate::gpu::Reading,
    gpu_at: Option<Instant>,
    cpu_temp: Option<f64>,
    cpu_temp_at: Option<Instant>,
    cpu_total: Option<f64>,
    overlay_open: bool,
}

pub struct Monitor {
    app: AppHandle,
    dir: PathBuf,
    tracker: Arc<Mutex<Tracker>>,
    inner: Mutex<Inner>,
    library: Mutex<Option<(Instant, Arc<Vec<Game>>)>>,
    /** Ícone de cada jogo (nome do exe → PNG data URL), guardado em icons.json. */
    icons: Mutex<Option<serde_json::Map<String, Value>>>,
}

/** Quantos ícones de jogo ficam guardados (os mais antigos saem). */
const MAX_ICONS: usize = 300;

/** Exe com esse nome dentro da pasta do jogo (até 3 níveis), para achar o ícone. */
fn find_exe(dir: &Path, file: &str, depth: u32) -> Option<PathBuf> {
    let entries = std::fs::read_dir(dir).ok()?;
    let mut subdirs = Vec::new();
    for e in entries.flatten() {
        let path = e.path();
        let Ok(kind) = e.file_type() else { continue };
        if kind.is_file() && e.file_name().to_string_lossy().to_lowercase() == file {
            return Some(path);
        }
        if kind.is_dir() && !kind.is_symlink() {
            subdirs.push(path);
        }
    }
    if depth == 0 {
        return None;
    }
    subdirs
        .iter()
        .take(64)
        .find_map(|d| find_exe(d, file, depth - 1))
}

static MONITOR: OnceLock<Arc<Monitor>> = OnceLock::new();

/** App saindo: o monitor não liga o ETW de novo nem começa partida. */
static CLOSING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn monitor() -> Option<&'static Arc<Monitor>> {
    MONITOR.get()
}

fn read_json(file: &Path) -> Value {
    std::fs::read_to_string(file)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(Value::Null)
}

fn write_json(file: &Path, value: &Value) {
    if let Some(parent) = file.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    crate::history::write_atomic(file, &value.to_string());
}

fn dir_of(data_dir: &Path) -> PathBuf {
    data_dir.join("gamer")
}

/** Rotina do Agendador: não roda com o Modo Jogo ligado (lido do arquivo). */
pub fn game_mode_on_disk(data_dir: &Path) -> bool {
    read_json(&dir_of(data_dir).join("state.json"))["gameMode"]["active"] == true
}

/** Alertas e rotinas do WinCare ficam parados com o Modo Jogo ligado. */
pub fn game_mode_active() -> bool {
    monitor().is_some_and(|m| m.inner.lock().unwrap().game_mode.active)
}

fn is_guid(s: &str) -> bool {
    s.len() == 36
        && s.chars().enumerate().all(|(i, c)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                c == '-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
}

impl Monitor {
    fn save_settings(&self, settings: &Settings) {
        write_json(&self.dir.join("settings.json"), &settings.to_json());
    }

    fn save_state(&self, gm: &GameModeState) {
        write_json(
            &self.dir.join("state.json"),
            &json!({ "gameMode": {
                "active": gm.active,
                "since": gm.since,
                "previousPlan": gm.previous_plan,
                "bySession": gm.by_session,
            }}),
        );
    }

    fn with_icons<R>(&self, f: impl FnOnce(&mut serde_json::Map<String, Value>) -> R) -> R {
        let mut icons = self.icons.lock().unwrap();
        let map = icons.get_or_insert_with(|| {
            read_json(&self.dir.join("icons.json"))
                .as_object()
                .cloned()
                .unwrap_or_default()
        });
        f(map)
    }

    fn icon_for(&self, exe_file: &str) -> Option<String> {
        self.with_icons(|m| m.get(exe_file).and_then(Value::as_str).map(str::to_string))
    }

    /** Guarda o ícone do exe do jogo (uma vez por nome de exe). */
    fn remember_icon(&self, exe_path: &Path) -> Option<String> {
        let key = exe_name(&exe_path.to_string_lossy());
        if let Some(hit) = self.icon_for(&key) {
            return Some(hit);
        }
        crate::winshell::com_init();
        let icon = crate::winshell::file_icon(exe_path)?;
        let saved = self.with_icons(|m| {
            if m.len() >= MAX_ICONS {
                if let Some(first) = m.keys().next().cloned() {
                    m.remove(&first);
                }
            }
            m.insert(key, json!(icon));
            Value::Object(m.clone())
        });
        write_json(&self.dir.join("icons.json"), &saved);
        Some(icon)
    }

    /** Ícone de uma partida: guardado, ou achado na pasta do jogo da biblioteca. */
    fn session_icon(&self, item: &Value) -> Option<String> {
        let file = item["exe"].as_str()?;
        if let Some(hit) = self.icon_for(file) {
            return Some(hit);
        }
        let id = item["gameId"].as_str()?;
        let library = self.library();
        let game = library.iter().find(|g| g.id == id)?;
        let exe = find_exe(Path::new(&game.install_dir), file, 3)?;
        self.remember_icon(&exe)
    }

    fn library(&self) -> Arc<Vec<Game>> {
        let mut cache = self.library.lock().unwrap();
        if let Some((at, games)) = cache.as_ref() {
            if at.elapsed() < Duration::from_secs(600) {
                return games.clone();
            }
        }
        let games = Arc::new(games_library::scan());
        *cache = Some((Instant::now(), games.clone()));
        games
    }

    /** Liga ou desliga a sessão ETW conforme o que precisa dela. */
    fn ensure_live(&self, inner: &mut Inner) {
        // Conferido com a trava: um tick que esperava por ela não reabre o ETW.
        if CLOSING.load(std::sync::atomic::Ordering::SeqCst) {
            inner.live = None;
            return;
        }
        let viewed = inner
            .viewed_at
            .is_some_and(|at| at.elapsed() < Duration::from_secs(10));
        let wanted = inner.settings.auto_sessions || inner.settings.overlay || viewed;
        if !wanted {
            if inner.live.take().is_some() {
                crate::log::info("gamer", "Medição de FPS parada");
            }
            inner.permission = if inner.permission == "denied" {
                "denied"
            } else {
                "off"
            };
            return;
        }
        if inner.live.is_some() {
            return;
        }
        // Sem permissão: tenta de novo só de minuto em minuto.
        if inner
            .last_try
            .is_some_and(|at| at.elapsed() < Duration::from_secs(60))
            && inner.permission != "off"
        {
            return;
        }
        inner.last_try = Some(Instant::now());
        let tracker = self.tracker.clone();
        match fps::Live::start(SESSION_NAME, move |p| tracker.lock().unwrap().push(p)) {
            Ok(live) => {
                inner.live = Some(live);
                inner.permission = "ok";
                crate::log::info("gamer", "Medição de FPS ligada");
            }
            Err(5) => {
                inner.permission = "denied";
                crate::log::warn("gamer", "Sem permissão para medir FPS (ETW)");
            }
            Err(code) => {
                inner.permission = "error";
                crate::log::warn("gamer", format!("Medição de FPS não abriu (erro {code})"));
            }
        }
    }

    fn tick(&self, sys: &mut System) {
        if CLOSING.load(std::sync::atomic::Ordering::SeqCst) {
            return;
        }
        let drained = {
            let mut tracker = self.tracker.lock().unwrap();
            let drained = tracker.drain();
            tracker.forget_idle(15_000.0);
            drained
        };
        let fg = foreground();
        let self_pid = std::process::id();
        let mut inner = self.inner.lock().unwrap();
        self.ensure_live(&mut inner);
        if inner.live.is_none() {
            let ended = inner.session.take();
            if let Some(session) = ended {
                drop(inner);
                self.finish(session);
                inner = self.inner.lock().unwrap();
            }
            inner.focus = None;
            self.sync_overlay(&mut inner);
            return;
        }

        // App em primeiro plano que está desenhando (não o próprio WinCare).
        if let Some(fg) = fg.as_ref().filter(|f| f.pid != self_pid && f.pid != 0) {
            let frames = drained.get(&fg.pid).map_or(0, Vec::len);
            let in_session = inner.session.as_ref().is_some_and(|s| s.pid == fg.pid);
            if frames >= MIN_FRAMES_PER_TICK && !in_session {
                if let Some(exe) = fps::process_path(fg.pid) {
                    let library = self.library();
                    let game = games_library::find_by_exe(&library, &exe).cloned();
                    let game_like = is_game(
                        &exe,
                        game.is_some(),
                        fg.fullscreen,
                        &inner.settings.custom_games,
                    );
                    let stats = fps::frame_stats(&drained[&fg.pid]);
                    inner.focus = Some(json!({
                        "pid": fg.pid,
                        "exe": exe_name(&exe),
                        "name": game.as_ref().map_or_else(|| exe_name(&exe), |g| g.name.clone()),
                        "fps": stats.map(|s| s.fps.round()),
                        "isGame": game_like,
                    }));
                    if game_like && inner.session.is_none() {
                        self.remember_icon(Path::new(&exe));
                        let session = self.start_session(&mut inner, fg, exe, game);
                        inner.session = Some(session);
                    }
                }
            }
        }

        // Mede a sessão (o jogo continua contando em segundo plano: alt+tab).
        let (gpu_due, temp_due) = (
            inner
                .gpu_at
                .is_none_or(|at| at.elapsed() >= Duration::from_secs(3)),
            inner
                .cpu_temp_at
                .is_none_or(|at| at.elapsed() >= Duration::from_secs(5)),
        );
        let viewed = inner
            .viewed_at
            .is_some_and(|at| at.elapsed() < Duration::from_secs(10));
        let busy = inner.session.is_some() || viewed;
        if busy && gpu_due {
            inner.gpu_at = Some(Instant::now());
            drop(inner);
            let reading = crate::gpu::read();
            inner = self.inner.lock().unwrap();
            inner.gpu = reading;
        }
        if inner.session.is_some() && temp_due {
            inner.cpu_temp_at = Some(Instant::now());
            drop(inner);
            let temp = cpu_temperature();
            inner = self.inner.lock().unwrap();
            inner.cpu_temp = temp;
        }
        let mut max_core = None;
        if busy {
            sys.refresh_cpu_usage();
            inner.cpu_total = Some(sys.global_cpu_usage() as f64);
            max_core = sys.cpus().iter().map(|c| c.usage()).reduce(f32::max);
        }

        let mut end_now = false;
        let gpu = inner.gpu.clone();
        let cpu_temp = inner.cpu_temp;
        let game_mode = inner.game_mode.active;
        if let Some(session) = inner.session.as_mut() {
            if let Some(frames) = drained.get(&session.pid) {
                session.push_frames(frames);
            }
            session.game_mode |= game_mode;
            if let Some(temp) = gpu.temperature {
                session.gpu_temp_max = Some(session.gpu_temp_max.unwrap_or(0.0).max(temp as f64));
            }
            if let Some(usage) = gpu.usage {
                session.gpu_usage_sum += usage as f64;
                session.gpu_samples += 1;
            }
            if let (Some(used), Some(total)) = (gpu.memory_used_mb, gpu.memory_total_mb) {
                if total > 0 {
                    let pct = used as f64 / total as f64 * 100.0;
                    session.vram_max_pct = Some(session.vram_max_pct.unwrap_or(0.0).max(pct));
                }
            }
            if let Some(temp) = cpu_temp {
                session.cpu_temp_max = Some(session.cpu_temp_max.unwrap_or(0.0).max(temp));
            }
            let pid = Pid::from_u32(session.pid);
            sys.refresh_processes_specifics(
                ProcessesToUpdate::Some(&[pid]),
                true,
                ProcessRefreshKind::nothing().with_cpu().with_memory(),
            );
            let alive = sys.process(pid).is_some();
            if let Some(p) = sys.process(pid) {
                let cores = sys.cpus().len().max(1) as f64;
                session.cpu_game = Some(round1(p.cpu_usage() as f64 / cores));
                session.ram_game_mb = Some(p.memory() / (1024 * 1024));
            }
            if let Some(stats) = session.last_stats.as_ref() {
                if session.last_frame.elapsed() < Duration::from_secs(3) {
                    session.bottleneck =
                        bottleneck(stats.fps, gpu.usage, max_core, session.refresh_hz);
                    if let Some(b) = session.bottleneck {
                        *session.bottlenecks.entry(b).or_default() += 1;
                    }
                }
            }
            end_now = !alive || session.last_frame.elapsed() >= IDLE_END;
        }
        let ended = if end_now { inner.session.take() } else { None };
        if let Some(session) = ended {
            drop(inner);
            self.finish(session);
            inner = self.inner.lock().unwrap();
        }
        self.sync_overlay(&mut inner);
    }

    fn start_session(
        &self,
        inner: &mut Inner,
        fg: &Foreground,
        exe: String,
        game: Option<Game>,
    ) -> Session {
        let name = game.as_ref().map_or_else(
            || {
                let file = exe.rsplit('\\').next().unwrap_or(&exe);
                file.trim_end_matches(".exe")
                    .trim_end_matches(".EXE")
                    .to_string()
            },
            |g| g.name.clone(),
        );
        crate::log::info("gamer", format!("Jogo aberto: {name}"));
        if inner.settings.auto_game_mode && !inner.game_mode.active {
            self.enable_game_mode(inner, true);
        }
        Session {
            pid: fg.pid,
            game_id: game.as_ref().map(|g| g.id.clone()),
            store: game.as_ref().map(|g| g.store),
            name,
            exe,
            origin: fg.origin,
            refresh_hz: current_refresh(&fg.device),
            started_ms: now_ms(),
            started: Instant::now(),
            last_frame: Instant::now(),
            frames: 0,
            total_ms: 0.0,
            hist: vec![0; HIST_BINS + 1],
            ema_ms: 0.0,
            stutters: 0,
            frame_window: VecDeque::with_capacity(FRAME_WINDOW),
            fps_history: VecDeque::with_capacity(FPS_HISTORY),
            last_stats: None,
            gpu_temp_max: None,
            gpu_usage_sum: 0.0,
            gpu_samples: 0,
            vram_max_pct: None,
            cpu_temp_max: None,
            game_mode: inner.game_mode.active,
            bottlenecks: HashMap::new(),
            bottleneck: None,
            cpu_game: None,
            ram_game_mb: None,
        }
    }

    /** Fim da partida: guarda, avisa e devolve o Modo Jogo se foi ligado com ela. */
    fn finish(&self, session: Session) {
        self.finish_with(session, true);
    }

    /** `notify` falso ao sair do app: guarda a partida sem notificação. */
    fn finish_with(&self, session: Session, notify: bool) {
        let summary = session.summary();
        crate::log::info(
            "gamer",
            format!(
                "Jogo fechado: {} ({} min, {} FPS médio)",
                session.name, summary["minutes"], summary["avgFps"]
            ),
        );
        let (alerts_on, by_session) = {
            let inner = self.inner.lock().unwrap();
            (inner.settings.alerts, inner.game_mode.by_session)
        };
        if by_session {
            let mut inner = self.inner.lock().unwrap();
            self.disable_game_mode(&mut inner);
        }
        if session.started.elapsed() < MIN_SESSION || session.frames < 100 {
            return;
        }
        let file = self.dir.join("sessions.json");
        let mut list: Vec<Value> = read_json(&file).as_array().cloned().unwrap_or_default();
        list.push(summary.clone());
        if list.len() > MAX_SESSIONS {
            list.drain(..list.len() - MAX_SESSIONS);
        }
        write_json(&file, &Value::Array(list));
        if alerts_on && notify {
            let (title, body) = describe_session(&summary);
            if let Some(bg) = self.app.try_state::<Arc<crate::background::Background>>() {
                bg.notify_if_unseen(&title, &body, "/gamer");
            }
        }
    }

    fn enable_game_mode(&self, inner: &mut Inner, by_session: bool) -> Value {
        if inner.game_mode.active {
            return json!({ "ok": true });
        }
        let previous = crate::system::power_plan("list", "")["active"]["guid"]
            .as_str()
            .map(str::to_string);
        let power = crate::system::power_plan("set", "gaming");
        inner.game_mode = GameModeState {
            active: true,
            since: now_ms(),
            previous_plan: previous,
            by_session,
        };
        self.save_state(&inner.game_mode);
        crate::log::info("gamer", "Modo Jogo ligado");
        json!({ "ok": true, "power": power["ok"] == true })
    }

    fn disable_game_mode(&self, inner: &mut Inner) {
        if !inner.game_mode.active {
            return;
        }
        if let Some(prev) = inner.game_mode.previous_plan.take().filter(|g| is_guid(g)) {
            crate::system::powercfg(&["/setactive", &prev], Duration::from_secs(12));
        }
        inner.game_mode = GameModeState::default();
        self.save_state(&inner.game_mode);
        crate::log::info("gamer", "Modo Jogo desligado: plano de energia de volta");
    }

    /* ------------------------------ Mini painel sobre o jogo ------------------------------ */

    fn sync_overlay(&self, inner: &mut Inner) {
        let target = inner
            .session
            .as_ref()
            .filter(|s| s.last_frame.elapsed() < Duration::from_secs(10))
            .map(|s| s.origin);
        let want = inner.settings.overlay && target.is_some();
        if want == inner.overlay_open {
            return;
        }
        inner.overlay_open = want;
        let app = self.app.clone();
        let _ = self.app.run_on_main_thread(move || {
            if want {
                open_overlay(&app, target.unwrap_or((0, 0)));
            } else if let Some(w) = app.get_webview_window(OVERLAY) {
                let _ = w.close();
            }
        });
    }

    fn snapshot(&self) -> Value {
        let inner = self.inner.lock().unwrap();
        let game = inner.session.as_ref().map(|s| {
            let stats = s.last_stats.as_ref();
            let p99 = hist_percentile(&s.hist, 99.0);
            let session_low1 = (p99 > 0.0).then(|| (1000.0 / p99).round());
            json!({
                "pid": s.pid,
                "name": s.name,
                "store": s.store,
                "exe": exe_name(&s.exe),
                "icon": self.icon_for(&exe_name(&s.exe)),
                "startedAt": s.started_ms,
                "seconds": s.started.elapsed().as_secs(),
                "fps": stats.map(|x| x.fps.round()),
                "avgMs": stats.map(|x| round1(x.avg_ms)),
                "low1Fps": stats.map(|x| x.low1_fps.round()),
                "maxMs": stats.map(|x| round1(x.max_ms)),
                "sessionLow1Fps": session_low1,
                "sessionAvgFps": (s.frames > 0).then(|| (1000.0 / (s.total_ms / s.frames as f64)).round()),
                "frameTimes": s.frame_window.iter().map(|ms| round1(*ms)).collect::<Vec<_>>(),
                "fpsHistory": s.fps_history.iter().map(|f| f.round()).collect::<Vec<_>>(),
                "stutters": s.stutters,
                "bottleneck": s.bottleneck,
                "refreshHz": s.refresh_hz,
                "idle": s.last_frame.elapsed() >= Duration::from_secs(3),
                "cpuGame": s.cpu_game,
                "ramGameMb": s.ram_game_mb,
            })
        });
        json!({
            "ok": true,
            "permission": inner.permission,
            "measuring": inner.live.is_some(),
            "game": game,
            "focus": if inner.session.is_some() { Value::Null } else { inner.focus.clone().unwrap_or(Value::Null) },
            "gpu": {
                "usage": inner.gpu.usage,
                "temperature": inner.gpu.temperature,
                "memoryUsedMb": inner.gpu.memory_used_mb,
                "memoryTotalMb": inner.gpu.memory_total_mb,
            },
            "cpu": {
                "usage": inner.cpu_total.map(f64::round),
                "temperature": inner.cpu_temp.map(f64::round),
            },
            "gameMode": {
                "active": inner.game_mode.active,
                "since": inner.game_mode.since,
                "bySession": inner.game_mode.by_session,
            },
            "settings": inner.settings.to_json(),
        })
    }
}

/** Título e texto da notificação do fim da partida. */
pub fn describe_session(s: &Value) -> (String, String) {
    let title = tf(
        "{game}: {fps} FPS em média",
        &[
            ("game", s["name"].as_str().unwrap_or("").to_string()),
            ("fps", format!("{:.0}", s["avgFps"].as_f64().unwrap_or(0.0))),
        ],
    );
    let mut parts = vec![tf(
        "{min} min de jogo, 1% low de {low} FPS",
        &[
            (
                "min",
                format!("{:.0}", s["minutes"].as_f64().unwrap_or(0.0).max(1.0)),
            ),
            (
                "low",
                format!("{:.0}", s["low1Fps"].as_f64().unwrap_or(0.0)),
            ),
        ],
    )];
    for alert in s["alerts"].as_array().into_iter().flatten() {
        let text = match alert.as_str() {
            Some("gpu-hot") => tf(
                "A placa de vídeo chegou a {n} °C.",
                &[(
                    "n",
                    format!("{:.0}", s["gpuTempMax"].as_f64().unwrap_or(0.0)),
                )],
            ),
            Some("cpu-hot") => tf(
                "O processador chegou a {n} °C.",
                &[(
                    "n",
                    format!("{:.0}", s["cpuTempMax"].as_f64().unwrap_or(0.0)),
                )],
            ),
            Some("stutters") => t("Muitos engasgos durante a partida."),
            Some("vram-full") => t("A memória da placa de vídeo encheu."),
            _ => continue,
        };
        parts.push(text);
    }
    (title, parts.join(" "))
}

fn open_overlay(app: &AppHandle, origin: (i32, i32)) {
    if app.get_webview_window(OVERLAY).is_some() {
        return;
    }
    let script = format!(
        "window.__WINCARE_LOCALE__ = {};\nwindow.__WINCARE_OVERLAY__ = true;\n\
         if (location.hash !== \"#/overlay-jogo\") history.replaceState(history.state, \"\", \"#/overlay-jogo\");\n{}",
        json!(crate::i18n::current().id()),
        crate::BRIDGE
    );
    let built = WebviewWindowBuilder::new(app, OVERLAY, WebviewUrl::App("index.html".into()))
        .title("WinCare FPS")
        .inner_size(300.0, 44.0)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .minimizable(false)
        .maximizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .visible(false)
        .focused(false)
        .initialization_script(&script)
        .build();
    let Ok(window) = built else {
        return;
    };
    let _ = window.set_ignore_cursor_events(true);
    let _ = window.set_position(PhysicalPosition::new(origin.0 + 16, origin.1 + 16));
    // Nunca pega o foco do jogo (um jogo em tela cheia que perde o foco minimiza).
    if let Ok(raw) = window.hwnd() {
        let hwnd = HWND(raw.0 as *mut _);
        // SAFETY: janela recém-criada por este processo.
        unsafe {
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            SetWindowLongPtrW(
                hwnd,
                GWL_EXSTYLE,
                ex | WS_EX_NOACTIVATE.0 as isize | WS_EX_TOOLWINDOW.0 as isize,
            );
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        }
    } else {
        let _ = window.show();
    }
}

/* ------------------------------ Início ------------------------------ */

pub fn init(app: AppHandle, data_dir: &Path) {
    let dir = dir_of(data_dir);
    let settings = Settings::from_json(&read_json(&dir.join("settings.json")));
    let monitor = Arc::new(Monitor {
        app,
        dir: dir.clone(),
        tracker: Arc::new(Mutex::new(Tracker::default())),
        inner: Mutex::new(Inner {
            settings,
            permission: "off",
            live: None,
            last_try: None,
            viewed_at: None,
            session: None,
            focus: None,
            game_mode: GameModeState::default(),
            gpu: crate::gpu::Reading::default(),
            gpu_at: None,
            cpu_temp: None,
            cpu_temp_at: None,
            cpu_total: None,
            overlay_open: false,
        }),
        library: Mutex::new(None),
        icons: Mutex::new(None),
    });
    // O app fechou com o Modo Jogo ligado: devolve o plano de energia.
    let saved = read_json(&dir.join("state.json"));
    if saved["gameMode"]["active"] == true {
        let mut inner = monitor.inner.lock().unwrap();
        inner.game_mode = GameModeState {
            active: true,
            since: saved["gameMode"]["since"].as_u64().unwrap_or(0),
            previous_plan: saved["gameMode"]["previousPlan"]
                .as_str()
                .map(str::to_string),
            by_session: false,
        };
        monitor.disable_game_mode(&mut inner);
    }
    if MONITOR.set(monitor.clone()).is_err() {
        return;
    }
    let _ = std::thread::Builder::new()
        .name("gamer".into())
        .spawn(move || {
            // A biblioteca demora um pouco (vários discos): fora do primeiro segundo.
            monitor.library();
            let Ok(mut sys) = System::new() else {
                return;
            };
            loop {
                std::thread::sleep(Duration::from_secs(1));
                monitor.tick(&mut sys);
            }
        });
}

/**
 * Saída do app (RunEvent::Exit). A sessão ETW sobreviveria ao processo, então
 * fecha aqui; a partida aberta é guardada e o Modo Jogo devolve o plano de
 * energia na hora, sem esperar o próximo início do WinCare. Se o processo for
 * derrubado, o próximo início fecha a sessão velha e devolve o plano.
 */
pub fn shutdown() {
    CLOSING.store(true, std::sync::atomic::Ordering::SeqCst);
    let Some(m) = monitor() else {
        return;
    };
    let (live, session) = {
        let mut inner = m.inner.lock().unwrap();
        (inner.live.take(), inner.session.take())
    };
    drop(live);
    if let Some(session) = session {
        m.finish_with(session, false);
    }
    let mut inner = m.inner.lock().unwrap();
    m.disable_game_mode(&mut inner);
}

/* ------------------------------ Comandos ------------------------------ */

fn unavailable() -> Value {
    json!({ "ok": false, "reason": t("O monitor de jogos ainda está abrindo.") })
}

/** Estado ao vivo (a aba e o mini painel pedem a cada segundo). */
pub fn state() -> Value {
    let Some(m) = monitor() else {
        return unavailable();
    };
    m.inner.lock().unwrap().viewed_at = Some(Instant::now());
    m.snapshot()
}

/** Leitura do mini painel sobre o jogo: não conta como aba aberta. */
pub fn overlay_state() -> Value {
    monitor().map_or_else(unavailable, |m| m.snapshot())
}

pub fn sessions() -> Value {
    let Some(m) = monitor() else {
        return unavailable();
    };
    let list = read_json(&m.dir.join("sessions.json"));
    let mut items: Vec<Value> = list.as_array().cloned().unwrap_or_default();
    items.reverse();
    // Ícone de cada jogo (procurado uma vez por jogo, não por partida).
    let mut seen: HashMap<String, Option<String>> = HashMap::new();
    for item in &mut items {
        let key = item["exe"].as_str().unwrap_or("").to_string();
        let icon = match seen.get(&key) {
            Some(icon) => icon.clone(),
            None => {
                let icon = m.session_icon(item);
                seen.insert(key, icon.clone());
                icon
            }
        };
        item["icon"] = json!(icon);
    }
    json!({ "ok": true, "items": items })
}

pub fn clear_sessions() -> Value {
    let Some(m) = monitor() else {
        return unavailable();
    };
    write_json(&m.dir.join("sessions.json"), &json!([]));
    json!({ "ok": true })
}

pub fn set_game_mode(on: bool) -> Value {
    let Some(m) = monitor() else {
        return unavailable();
    };
    let mut out = {
        let mut inner = m.inner.lock().unwrap();
        if on {
            m.enable_game_mode(&mut inner, false)
        } else {
            m.disable_game_mode(&mut inner);
            json!({ "ok": true })
        }
    };
    if on {
        let memory = crate::tools::optimize_memory();
        crate::history::note_memory(&memory);
        out["memory"] = memory;
    }
    out["state"] = m.snapshot();
    out
}

pub fn set_settings(patch: &Value) -> Value {
    let Some(m) = monitor() else {
        return unavailable();
    };
    let mut inner = m.inner.lock().unwrap();
    inner.settings.apply_patch(patch);
    m.save_settings(&inner.settings);
    // Mudou o que precisa da medição: tenta abrir de novo já.
    inner.last_try = None;
    drop(inner);
    m.snapshot()
}

/** Marca o último app em foco como jogo (ou desmarca um da lista). */
pub fn mark_game(mark: bool, exe: Option<&str>) -> Value {
    let Some(m) = monitor() else {
        return unavailable();
    };
    let mut inner = m.inner.lock().unwrap();
    if mark {
        let Some(name) = inner
            .focus
            .as_ref()
            .and_then(|f| f["exe"].as_str())
            .map(str::to_string)
        else {
            return json!({ "ok": false, "reason": t("Abra o jogo antes de marcar.") });
        };
        if !valid_exe_name(&name) || name == "wincare.exe" {
            return json!({ "ok": false, "reason": t("Este app não pode ser marcado.") });
        }
        if !inner.settings.custom_games.contains(&name) {
            inner.settings.custom_games.push(name);
            inner.settings.custom_games.truncate(50);
        }
    } else {
        let Some(name) = exe.map(str::to_lowercase) else {
            return json!({ "ok": false, "reason": t("Ajuste desconhecido.") });
        };
        inner.settings.custom_games.retain(|g| *g != name);
    }
    m.save_settings(&inner.settings);
    drop(inner);
    m.snapshot()
}

pub fn library() -> Value {
    let Some(m) = monitor() else {
        return unavailable();
    };
    let games = m.library();
    json!({ "ok": true, "items": games.iter().map(Game::to_json).collect::<Vec<_>>() })
}

pub fn checks(online: bool) -> Value {
    let dirs: Vec<String> = monitor()
        .map(|m| m.library().iter().map(|g| g.install_dir.clone()).collect())
        .unwrap_or_default();
    crate::gamer_checks::checks(&dirs, online)
}

/* ------------------------------ Ping ------------------------------ */

/** Regiões de servidores (AWS, onde muitos jogos hospedam partidas). */
const REGIONS: &[(&str, &str)] = &[
    ("sa-east-1", "São Paulo"),
    ("us-east-1", "EUA (Virgínia)"),
    ("us-west-1", "EUA (Califórnia)"),
    ("eu-central-1", "Europa (Frankfurt)"),
    ("ap-northeast-1", "Japão (Tóquio)"),
    ("ap-southeast-2", "Austrália (Sydney)"),
];

/**
 * Tempo para abrir uma conexão com o servidor (ida e volta), o melhor de 3.
 * Sem ICMP (bloqueado em muitas redes); a conexão é fechada logo em seguida.
 */
fn connect_ms(host: &str) -> Option<f64> {
    use std::net::{TcpStream, ToSocketAddrs};
    let addr = format!("{host}:443").to_socket_addrs().ok()?.next()?;
    let mut best: Option<f64> = None;
    for _ in 0..3 {
        let start = Instant::now();
        if TcpStream::connect_timeout(&addr, Duration::from_secs(2)).is_ok() {
            let ms = start.elapsed().as_secs_f64() * 1000.0;
            best = Some(best.map_or(ms, |b: f64| b.min(ms)));
        }
    }
    best
}

pub fn ping() -> Value {
    let handles: Vec<_> = REGIONS
        .iter()
        .map(|(id, _)| {
            let host = format!("dynamodb.{id}.amazonaws.com");
            std::thread::spawn(move || connect_ms(&host))
        })
        .collect();
    let items: Vec<Value> = REGIONS
        .iter()
        .zip(handles)
        .map(|((id, label), h)| {
            let ms = h.join().ok().flatten();
            json!({ "id": id, "region": t(label), "ms": ms.map(|m| m.round()) })
        })
        .collect();
    json!({ "ok": items.iter().any(|i| !i["ms"].is_null()), "at": now_ms(), "items": items })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Jogos instalados de verdade: `cargo test -- --ignored icone_de_verdade --nocapture`.
    #[test]
    #[ignore]
    fn icone_de_verdade() {
        crate::winshell::com_init();
        for g in games_library::scan().iter().take(5) {
            let exe = std::fs::read_dir(&g.install_dir).ok().and_then(|it| {
                it.flatten()
                    .map(|e| e.file_name().to_string_lossy().to_lowercase())
                    .find(|n| n.ends_with(".exe") && !n.starts_with("unins"))
            });
            let found = exe
                .as_deref()
                .and_then(|f| find_exe(Path::new(&g.install_dir), f, 3));
            let icon = found.as_deref().and_then(crate::winshell::file_icon);
            println!(
                "{} | {:?} | ícone: {} bytes",
                g.name,
                exe,
                icon.map_or(0, |i| i.len())
            );
        }
    }

    #[test]
    fn acha_o_exe_do_jogo_na_pasta() {
        let dir = std::env::temp_dir().join(format!("wincare-find-exe-{}", std::process::id()));
        let deep = dir.join("Binaries").join("Win64");
        std::fs::create_dir_all(&deep).unwrap();
        std::fs::write(deep.join("Jogo.exe"), b"x").unwrap();
        std::fs::write(dir.join("unins000.exe"), b"x").unwrap();
        assert_eq!(find_exe(&dir, "jogo.exe", 3), Some(deep.join("Jogo.exe")));
        assert_eq!(find_exe(&dir, "jogo.exe", 1), None, "fundo demais");
        assert_eq!(find_exe(&dir, "outro.exe", 3), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn quem_e_jogo() {
        assert!(is_game("D:\\Jogos\\cs2.exe", true, false, &[]));
        assert!(is_game("C:\\x\\game.exe", false, true, &[]));
        assert!(!is_game("C:\\x\\game.exe", false, false, &[]));
        assert!(!is_game(
            "C:\\Program Files\\Google\\chrome.exe",
            false,
            true,
            &[]
        ));
        assert!(!is_game("C:\\Apps\\VLC\\vlc.exe", true, true, &[]));
        assert!(is_game(
            "C:\\x\\javaw.exe",
            false,
            false,
            &["javaw.exe".into()]
        ));
    }

    #[test]
    fn gargalo() {
        assert_eq!(
            bottleneck(143.0, Some(60), Some(50.0), Some(144)),
            Some("cap")
        );
        assert_eq!(
            bottleneck(90.0, Some(99), Some(50.0), Some(144)),
            Some("gpu")
        );
        assert_eq!(
            bottleneck(90.0, Some(60), Some(98.0), Some(144)),
            Some("cpu")
        );
        assert_eq!(bottleneck(90.0, Some(80), Some(60.0), Some(144)), None);
        assert_eq!(bottleneck(90.0, None, Some(99.0), None), None);
    }

    #[test]
    fn engasgos_e_percentil() {
        assert!(is_stutter(60.0, 16.7));
        assert!(!is_stutter(30.0, 10.0));
        assert!(!is_stutter(40.0, 33.0));
        let mut hist = vec![0u64; HIST_BINS + 1];
        hist[hist_bin(10.0)] += 99;
        hist[hist_bin(50.0)] += 1;
        assert_eq!(hist_percentile(&hist, 50.0), 10.5);
        assert_eq!(hist_percentile(&hist, 100.0), 50.5);
        assert_eq!(hist_bin(9999.0), HIST_BINS);
    }

    #[test]
    fn sessao_resumo_e_avisos() {
        let s = json!({ "gpuTempMax": 87.0, "stutters": 40, "minutes": 10.0, "vramMaxPct": 70.0 });
        assert_eq!(session_alerts(&s), vec!["gpu-hot", "stutters"]);
        let mut s = json!({ "name": "Jogo", "avgFps": 120.4, "minutes": 32.0, "low1Fps": 80.0 });
        s["alerts"] = json!(["vram-full"]);
        let (title, body) = describe_session(&s);
        assert!(title.contains("Jogo") && title.contains("120"));
        assert!(body.contains("32") && body.contains("80"));
    }

    #[test]
    fn configuracoes_validadas() {
        let s = Settings::from_json(&json!({
            "overlay": true,
            "customGames": ["Javaw.exe", "C:\\x\\y.exe", "nada", ".exe"]
        }));
        assert!(s.overlay && s.auto_sessions);
        assert_eq!(s.custom_games, vec!["javaw.exe"]);
        let mut s2 = s.clone();
        s2.apply_patch(&json!({ "alerts": false, "customGames": ["x.exe"], "overlay": "sim" }));
        assert!(!s2.alerts && s2.overlay);
        assert_eq!(s2.custom_games, s.custom_games);
        assert!(is_guid("381b4222-f694-41f0-9685-ff5bb260df2e"));
        assert!(!is_guid("381b4222-f694-41f0-9685-ff5bb260df2"));
        assert!(!is_guid("381b4222;f694-41f0-9685-ff5bb260df2e"));
    }
}
