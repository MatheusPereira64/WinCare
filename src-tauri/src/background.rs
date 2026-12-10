// Segundo plano, como background.cjs (Electron): alertas, notificações do
// Windows, menu da bandeja, "manter na bandeja ao fechar" e "abrir com o
// Windows". As regras estão em src/alerts.rs.
//
// Diferença principal: o Electron lê Defender, Windows Update, saúde dos discos,
// programas instalados, temperatura e Windows Update pesando abrindo PowerShell
// (24–36 por hora na bandeja). Aqui tudo é lido pelo WMI, pelo registro e pela
// API do Windows, numa thread só, sem abrir processos.
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::{AppHandle, Manager};
use tauri_winrt_notification::{IconCrop, Toast};
use wmi::WMIConnection;

use crate::alerts::{self, AlertState, ALERT_TYPES};
use crate::history;
use crate::i18n::{self, fmt_num, gb_text, t, tf, tn};
use crate::updater;
use crate::wmi_info::{self, drive_letter, num, query, text, WmiCache};

const RUN_KEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const APPROVED_KEY: &str =
    "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run";

const TICK: Duration = Duration::from_secs(60);
const FIRST_CHECK: Duration = Duration::from_secs(20);
const FIRST_CHECK_HIDDEN: Duration = Duration::from_secs(60);
/** Temperatura lida pela tela há menos de 2 min: os alertas aproveitam. */
const RECENT_INFO_MS: u64 = 2 * 60_000;
/** Versão nova com o app aberto (mesmo ritmo do Electron): 30 min, depois a cada 6 h. */
const UPDATE_FIRST_CHECK: Duration = Duration::from_secs(30 * 60);
const UPDATE_EVERY: Duration = Duration::from_secs(6 * 60 * 60);
/** Resumo semanal: confere 5 min depois de abrir e a cada 30 min. */
const WEEKLY_FIRST_CHECK: Duration = Duration::from_secs(5 * 60);
const WEEKLY_EVERY: Duration = Duration::from_secs(30 * 60);

const NOTIFY_ICON: &[u8] = include_bytes!("../icons/icon-96.png");
const TRAY_ICON_32: &[u8] = include_bytes!("../icons/icon-32.png");

/** Rotas que a bandeja e as notificações podem abrir (nada vindo de fora). */
const ROUTES: [&str; 10] = [
    "/",
    "/limpeza",
    "/historico",
    "/configuracoes",
    "/monitoramento",
    "/disco",
    "/programas",
    "/sistema",
    "/redes",
    "/inteligencia",
];

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/* ------------------------------ Preferências ------------------------------ */

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Monitor {
    enabled: bool,
    types: BTreeMap<String, bool>,
}

impl Default for Monitor {
    fn default() -> Self {
        Monitor {
            enabled: true,
            types: ALERT_TYPES.iter().map(|t| (t.to_string(), true)).collect(),
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Updates {
    enabled: bool,
    notified_version: String,
}

impl Default for Updates {
    fn default() -> Self {
        Updates {
            enabled: true,
            notified_version: String::new(),
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Weekly {
    enabled: bool,
    last_sent_at: u64,
}

impl Default for Weekly {
    fn default() -> Self {
        Weekly {
            enabled: true,
            last_sent_at: 0,
        }
    }
}

/** Mesmo formato do background.json do Electron. */
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Settings {
    close_to_tray: bool,
    monitor: Monitor,
    snooze_until: u64,
    tray_hint_shown: bool,
    last_notification_at: u64,
    updates: Updates,
    weekly_report: Weekly,
    alerts: BTreeMap<String, AlertState>,
}

impl Settings {
    fn enabled_types(&self) -> Vec<&'static str> {
        if !self.monitor.enabled {
            return vec![];
        }
        ALERT_TYPES
            .iter()
            .copied()
            .filter(|t| self.monitor.types.get(*t) != Some(&false))
            .collect()
    }
}

#[derive(Clone, Serialize)]
struct Check {
    at: u64,
    summary: String,
    ok: bool,
}

struct Inner {
    settings: Settings,
    readings: BTreeMap<&'static str, Check>,
    last_run: HashMap<&'static str, u64>,
    last_check_at: u64,
    /** Pedido da bandeja/notificação para a janela que ainda vai abrir. */
    pending: Option<Value>,
    /** Aviso de versão nova para a janela que ainda vai abrir. */
    pending_update: Option<Value>,
}

enum Job {
    Check {
        force: bool,
        reply: Option<Sender<()>>,
    },
    Restart,
}

pub struct Background {
    app: AppHandle,
    data_dir: PathBuf,
    launched_hidden: bool,
    started_at: u64,
    wmi: Arc<WmiCache>,
    inner: Mutex<Inner>,
    jobs: Mutex<Option<Sender<Job>>>,
}

/* ------------------------------ Leituras ------------------------------ */

#[link(name = "kernel32")]
extern "system" {
    fn GetDiskFreeSpaceExW(
        root: *const u16,
        avail: *mut u64,
        total: *mut u64,
        free: *mut u64,
    ) -> i32;
    fn GetLogicalDrives() -> u32;
}

/** (total, livre para o usuário) de uma unidade, sem abrir processos. */
fn drive_space(drive: &str) -> Option<(f64, f64)> {
    let root: Vec<u16> = format!("{drive}\\").encode_utf16().chain([0]).collect();
    let (mut avail, mut total, mut free) = (0u64, 0u64, 0u64);
    // SAFETY: caminho terminado em zero e três u64 na pilha.
    let ok = unsafe { GetDiskFreeSpaceExW(root.as_ptr(), &mut avail, &mut total, &mut free) };
    (ok != 0 && total > 0).then_some((total as f64, avail as f64))
}

fn system_drive() -> String {
    std::env::var("SystemDrive")
        .unwrap_or_else(|_| "C:".into())
        .to_uppercase()
}

/** Dias desde 1970 de uma data civil (algoritmo de Howard Hinnant). */
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn date_ms(iso: &str) -> Option<u64> {
    let mut it = iso.split('-').map(|p| p.parse::<i64>().ok());
    let (y, m, d) = (it.next()??, it.next()??, it.next()??);
    Some((days_from_civil(y, m, d) * 86_400_000).max(0) as u64)
}

/** Antivírus ligados além do Defender (Central de Segurança do Windows). */
fn other_antivirus() -> Vec<String> {
    let Ok(con) = WMIConnection::with_namespace_path("ROOT\\SecurityCenter2") else {
        return vec![];
    };
    query(
        &con,
        "SELECT displayName, productState FROM AntiVirusProduct",
    )
    .iter()
    .filter_map(|r| {
        let name = text(r.get("displayName"))?;
        let state = num(r.get("productState")).unwrap_or(0.0) as u64;
        (state & 0x1000 != 0 && !name.contains("Defender")).then_some(name)
    })
    .collect()
}

/** Discos físicos com o status do Windows (Get-PhysicalDisk, pelo WMI). */
fn physical_disks() -> Vec<alerts::PhysicalDisk> {
    let Ok(con) = WMIConnection::with_namespace_path("ROOT\\Microsoft\\Windows\\Storage") else {
        return vec![];
    };
    let mut letters: HashMap<String, Vec<String>> = HashMap::new();
    for p in query(&con, "SELECT DiskNumber, DriveLetter FROM MSFT_Partition") {
        let Some(c) = drive_letter(p.get("DriveLetter")) else {
            continue;
        };
        let disk = (num(p.get("DiskNumber")).unwrap_or(-1.0) as i64).to_string();
        letters.entry(disk).or_default().push(format!("{c}:"));
    }
    query(
        &con,
        "SELECT DeviceId, FriendlyName, HealthStatus FROM MSFT_PhysicalDisk",
    )
    .iter()
    .map(|d| {
        let id = text(d.get("DeviceId")).unwrap_or_default();
        // HealthStatus: 0 = Healthy, 1 = Warning, 2 = Unhealthy (como assessDisk).
        let level = match num(d.get("HealthStatus")).map(|v| v as i64) {
            Some(0) => "good",
            Some(1) => "warn",
            Some(2) => "bad",
            _ => "unknown",
        };
        alerts::PhysicalDisk {
            model: text(d.get("FriendlyName")).unwrap_or_else(|| t("Disco")),
            letters: letters.get(&id).cloned().unwrap_or_default(),
            id,
            level,
        }
    })
    .collect()
}

/** Programas instalados (as mesmas chaves do registro que o Electron lê). */
fn installed_programs() -> Vec<alerts::Program> {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    use winreg::RegKey;
    let roots = [
        (
            HKEY_LOCAL_MACHINE,
            "HKLM",
            "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
        ),
        (
            HKEY_LOCAL_MACHINE,
            "HKLM",
            "SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
        ),
        (
            HKEY_CURRENT_USER,
            "HKCU",
            "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
        ),
    ];
    let mut out = Vec::new();
    for (hive, label, path) in roots {
        let Ok(root) = RegKey::predef(hive).open_subkey(path) else {
            continue;
        };
        for name in root.enum_keys().flatten() {
            let Ok(key) = root.open_subkey(&name) else {
                continue;
            };
            let display: String = key.get_value("DisplayName").unwrap_or_default();
            let system: u32 = key.get_value("SystemComponent").unwrap_or(0);
            let parent: String = key.get_value("ParentKeyName").unwrap_or_default();
            if display.trim().is_empty() || system != 0 || !parent.is_empty() {
                continue;
            }
            out.push(alerts::Program {
                key: format!("{label}\\{path}\\{name}"),
                name: display.trim().to_string(),
            });
        }
    }
    out
}

const WU_NAMES: [&str; 3] = [
    "TiWorker.exe",
    "TrustedInstaller.exe",
    "MoUsoCoreWorker.exe",
];

/** Tempos de CPU do Windows Update na leitura anterior (pid → 100 ns). */
#[derive(Default)]
struct WuSample {
    at: Option<Instant>,
    cpu: HashMap<u32, f64>,
}

/** Uso de CPU do Windows Update desde a leitura anterior (a 1ª só prepara a base). */
fn windows_update_busy(
    cimv2: &WMIConnection,
    sample: &mut WuSample,
) -> Option<alerts::WuBusyReading> {
    let filter = WU_NAMES
        .iter()
        .map(|n| format!("Name = '{n}'"))
        .collect::<Vec<_>>()
        .join(" OR ");
    let rows = query(
        cimv2,
        &format!("SELECT ProcessId, Name, KernelModeTime, UserModeTime FROM Win32_Process WHERE {filter}"),
    );
    let now = Instant::now();
    let elapsed = sample.at.map(|at| now.duration_since(at).as_secs_f64());
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get()) as f64;
    let mut next = HashMap::new();
    let mut list: Vec<(String, Option<f64>)> = Vec::new();
    for r in rows {
        let pid = num(r.get("ProcessId")).unwrap_or(0.0) as u32;
        let cpu =
            num(r.get("KernelModeTime")).unwrap_or(0.0) + num(r.get("UserModeTime")).unwrap_or(0.0);
        let name = text(r.get("Name"))
            .unwrap_or_default()
            .trim_end_matches(".exe")
            .to_string();
        let pct = match (sample.cpu.get(&pid), elapsed) {
            (Some(prev), Some(secs)) if secs > 0.0 => {
                Some(((cpu - prev) / 1e7 / secs / cores * 100.0).clamp(0.0, 100.0))
            }
            _ => None,
        };
        next.insert(pid, cpu);
        list.push((name, pct));
    }
    sample.at = Some(now);
    sample.cpu = next;
    if list.is_empty() {
        return Some(alerts::WuBusyReading {
            cpu_pct: 0.0,
            name: None,
        });
    }
    if list.iter().all(|(_, p)| p.is_none()) {
        return None;
    }
    let top = list
        .iter()
        .max_by(|a, b| a.1.unwrap_or(0.0).total_cmp(&b.1.unwrap_or(0.0)))
        .map(|(n, _)| n.clone());
    Some(alerts::WuBusyReading {
        cpu_pct: list.iter().map(|(_, p)| p.unwrap_or(0.0)).sum(),
        name: top,
    })
}

/** O que cada verificação leu: a regra e o texto curto da tela de Configurações. */
enum Reading {
    Disk(alerts::DiskReading),
    Growth(alerts::DriveUsage),
    Temp(alerts::TempReading),
    Defender(alerts::DefenderReading),
    Update(Option<alerts::UpdateReading>),
    Programs(Vec<alerts::Program>),
    Busy(Option<alerts::WuBusyReading>),
    Health(Vec<alerts::PhysicalDisk>),
}

struct Readers<'a> {
    cimv2: Option<&'a WMIConnection>,
    wmi: &'a WmiCache,
    wu: WuSample,
}

impl Readers<'_> {
    fn read(&mut self, kind: &str) -> Option<Reading> {
        Some(match kind {
            "disk" => {
                let drive = system_drive();
                let (total, free) = drive_space(&drive)?;
                Reading::Disk(alerts::DiskReading { drive, total, free })
            }
            "diskGrowth" => {
                // SAFETY: sem parâmetros; devolve as letras em uso como bits.
                let mask = unsafe { GetLogicalDrives() };
                let drives = (2..26u8)
                    .filter(|i| mask & (1 << i) != 0)
                    .filter_map(|i| {
                        let drive = format!("{}:", (b'A' + i) as char);
                        drive_space(&drive).map(|(total, free)| (drive, total - free))
                    })
                    .collect();
                Reading::Growth(alerts::DriveUsage { drives })
            }
            "temperature" => {
                // Janela aberta: a tela já lê; senão uma consulta ao WMI.
                let (cpu, gpu) = match self.wmi.recent_temperatures(RECENT_INFO_MS) {
                    Some(v) => v,
                    None => (
                        self.cimv2.and_then(wmi_info::cpu_temperature),
                        crate::gpu::read().temperature,
                    ),
                };
                Reading::Temp(alerts::TempReading {
                    cpu: cpu.map(f64::from),
                    gpu: gpu.map(f64::from),
                })
            }
            "defender" => Reading::Defender(alerts::DefenderReading {
                realtime: wmi_info::defender_on(),
                others: other_antivirus(),
            }),
            "windowsUpdate" => Reading::Update(
                self.cimv2
                    .and_then(wmi_info::last_update)
                    .and_then(|d| date_ms(&d))
                    .map(|last_installed| alerts::UpdateReading { last_installed }),
            ),
            "newProgram" => Reading::Programs(installed_programs()),
            "windowsUpdateBusy" => Reading::Busy(windows_update_busy(self.cimv2?, &mut self.wu)),
            "diskHealth" => Reading::Health(physical_disks()),
            _ => return None,
        })
    }
}

fn evaluate(reading: &Reading, prev: &AlertState, now: u64) -> Option<alerts::Eval> {
    match reading {
        Reading::Disk(r) => alerts::evaluate_disk(r, prev.active),
        Reading::Growth(r) => alerts::evaluate_disk_growth(r, prev, now),
        Reading::Temp(r) => alerts::evaluate_temperature(r, prev),
        Reading::Defender(r) => alerts::evaluate_defender(r),
        Reading::Update(r) => r
            .as_ref()
            .and_then(|r| alerts::evaluate_windows_update(r, now)),
        Reading::Programs(r) => alerts::evaluate_new_program(r, prev, now),
        Reading::Busy(r) => r
            .as_ref()
            .and_then(|r| alerts::evaluate_windows_update_busy(r, prev)),
        Reading::Health(r) => alerts::evaluate_disk_health(r, prev),
    }
}

/** Texto curto do que foi lido (Configurações: "o que está sendo vigiado"). */
fn summarize(reading: Option<&Reading>, result: Option<&alerts::Eval>) -> String {
    let Some(reading) = reading else {
        return t("Não foi possível ler agora");
    };
    match reading {
        Reading::Health(disks) => {
            if disks.is_empty() {
                return t("Não foi possível ler agora");
            }
            if let Some(r) = result.filter(|r| r.active) {
                if r.streak > 0 {
                    return t(
                        "Sem problema na última leitura; o aviso some depois de mais algumas",
                    );
                }
                return alerts::describe("diskHealth", &r.detail).short;
            }
            let n = disks.len();
            let unknown = disks.iter().filter(|d| d.level == "unknown").count();
            tf(
                "{n} {v} no Windows{v2}",
                &[
                    ("n", n.to_string()),
                    (
                        "v",
                        if n == 1 {
                            t("disco sem problema")
                        } else {
                            t("discos sem problema")
                        },
                    ),
                    (
                        "v2",
                        if unknown > 0 {
                            tf(
                                " ({unknown} sem status)",
                                &[("unknown", unknown.to_string())],
                            )
                        } else {
                            String::new()
                        },
                    ),
                ],
            )
        }
        Reading::Disk(r) => tf(
            "{drive}: {gb} livres ({usedPct}% usado)",
            &[
                ("drive", r.drive.clone()),
                ("gb", gb_text(r.free)),
                (
                    "usedPct",
                    result
                        .and_then(|e| e.detail.get("usedPct").and_then(Value::as_f64))
                        .unwrap_or(0.0)
                        .round()
                        .to_string(),
                ),
            ],
        ),
        Reading::Temp(r) => {
            let mut parts = Vec::new();
            if let Some(c) = r.cpu {
                parts.push(format!("CPU {c} °C"));
            }
            if let Some(g) = r.gpu {
                parts.push(format!("GPU {g} °C"));
            }
            if parts.is_empty() {
                t("Sem sensor de temperatura disponível")
            } else {
                parts.join(" · ")
            }
        }
        Reading::Defender(r) => match r.realtime {
            Some(true) => t("Proteção em tempo real ligada"),
            Some(false) if !r.others.is_empty() => tf(
                "Defender desligado; protegido por {otherAntivirus}",
                &[("otherAntivirus", r.others.join(", "))],
            ),
            Some(false) => t("Proteção em tempo real desligada"),
            None => t("Não foi possível ler o Defender"),
        },
        Reading::Update(_) => match result {
            Some(e) => tn(
                e.detail
                    .get("days")
                    .and_then(Value::as_i64)
                    .unwrap_or(0)
                    .max(0) as u64,
                "Última atualização há {n} dia",
                "Última atualização há {n} dias",
            ),
            None => t("Não foi possível ler o Windows Update"),
        },
        Reading::Growth(r) => tf(
            "{length} {v} (aviso com +1 GB em 30 min)",
            &[
                ("length", r.drives.len().to_string()),
                (
                    "v",
                    if r.drives.len() == 1 {
                        t("unidade vigiada")
                    } else {
                        t("unidades vigiadas")
                    },
                ),
            ],
        ),
        Reading::Programs(list) => {
            if list.is_empty() {
                return t("Não foi possível ler agora");
            }
            tf(
                "{length} programas conhecidos",
                &[("length", fmt_num(list.len() as f64, 0))],
            )
        }
        Reading::Busy(r) => match r {
            None => t("Não foi possível ler agora"),
            Some(b) => match &b.name {
                Some(name) => tf(
                    "{name}: {cpuPct}% do processador agora",
                    &[
                        ("name", name.clone()),
                        ("cpuPct", b.cpu_pct.round().to_string()),
                    ],
                ),
                None => t("Windows Update parado"),
            },
        },
    }
}

/* ------------------------------ Background ------------------------------ */

impl Background {
    pub fn start(
        app: AppHandle,
        data_dir: PathBuf,
        launched_hidden: bool,
        wmi: Arc<WmiCache>,
    ) -> Arc<Background> {
        let settings = std::fs::read_to_string(data_dir.join("background.json"))
            .ok()
            .and_then(|raw| serde_json::from_str::<Settings>(&raw).ok())
            .unwrap_or_default();
        let bg = Arc::new(Background {
            app,
            data_dir,
            launched_hidden,
            started_at: now_ms(),
            wmi,
            inner: Mutex::new(Inner {
                settings,
                readings: BTreeMap::new(),
                last_run: HashMap::new(),
                last_check_at: 0,
                pending: None,
                pending_update: None,
            }),
            jobs: Mutex::new(None),
        });
        bg.ensure_notification_identity();
        let (tx, rx) = channel();
        *bg.jobs.lock().unwrap() = Some(tx);
        let worker = bg.clone();
        std::thread::spawn(move || worker.monitor_loop(rx));
        bg
    }

    fn save(&self, settings: &Settings) {
        let file = self.data_dir.join("background.json");
        let _ = std::fs::create_dir_all(&self.data_dir);
        let Ok(body) = serde_json::to_string_pretty(settings) else {
            return;
        };
        let tmp = file.with_extension("json.tmp");
        if std::fs::write(&tmp, &body).is_err() || std::fs::rename(&tmp, &file).is_err() {
            if let Err(e) = std::fs::write(&file, &body) {
                crate::log::warn("background", format!("Falha ao salvar: {e}"));
            }
        }
    }

    fn send(&self, job: Job) {
        if let Some(tx) = self.jobs.lock().unwrap().as_ref() {
            let _ = tx.send(job);
        }
    }

    /** Thread do monitor: uma conexão WMI só, um passo por minuto. */
    fn monitor_loop(self: Arc<Self>, rx: Receiver<Job>) {
        let cimv2 = WMIConnection::new().ok();
        let mut readers = Readers {
            cimv2: cimv2.as_ref(),
            wmi: &self.wmi,
            wu: WuSample::default(),
        };
        let first = if self.launched_hidden {
            FIRST_CHECK_HIDDEN
        } else {
            FIRST_CHECK
        };
        let mut next_tick = Instant::now() + first;
        let mut next_update = Instant::now() + UPDATE_FIRST_CHECK;
        let mut next_weekly = Instant::now() + WEEKLY_FIRST_CHECK;
        loop {
            if Instant::now() >= next_weekly {
                next_weekly = Instant::now() + WEEKLY_EVERY;
                self.check_weekly();
            }
            if Instant::now() >= next_update {
                next_update = Instant::now() + UPDATE_EVERY;
                // Rede pode demorar: fora da thread dos alertas.
                let bg = self.clone();
                std::thread::spawn(move || bg.check_update_in_background());
            }
            let wait = next_tick
                .min(next_update)
                .min(next_weekly)
                .saturating_duration_since(Instant::now());
            match rx.recv_timeout(wait) {
                Ok(Job::Check { force, reply }) => {
                    self.run_checks(&mut readers, force);
                    if let Some(reply) = reply {
                        let _ = reply.send(());
                    }
                }
                Ok(Job::Restart) => next_tick = Instant::now() + FIRST_CHECK,
                Err(RecvTimeoutError::Timeout) if Instant::now() >= next_tick => {
                    self.run_checks(&mut readers, false);
                    next_tick = Instant::now() + TICK;
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
        }
    }

    /** Segunda de manhã: notificação com a semana (clique → Histórico). */
    fn check_weekly(&self) {
        let now = now_ms();
        {
            let mut inner = self.inner.lock().unwrap();
            let weekly = &inner.settings.weekly_report;
            if !weekly.enabled || inner.settings.snooze_until > now {
                return;
            }
            let (due, mark) = history::is_digest_due(weekly.last_sent_at, now);
            if !due && !mark {
                return;
            }
            inner.settings.weekly_report.last_sent_at = now;
            self.save(&inner.settings);
            if mark {
                return;
            }
        }
        let digest = history::weekly_digest(&history::read(), now);
        if digest.has_data() {
            let (title, body) = history::describe_digest(&digest);
            self.show_notification(&title, &body, Some("/historico"));
        }
    }

    /** Roda as verificações que estão na hora (ou todas, com `force`). */
    fn run_checks(&self, readers: &mut Readers, force: bool) {
        // Modo Jogo: nada de alerta no meio da partida (o pedido da tela ainda roda).
        if !force && crate::gamer::game_mode_active() {
            return;
        }
        let now = now_ms();
        let due: Vec<&'static str> = {
            let inner = self.inner.lock().unwrap();
            inner
                .settings
                .enabled_types()
                .into_iter()
                .filter(|k| {
                    force
                        || inner
                            .last_run
                            .get(k)
                            .is_none_or(|at| now.saturating_sub(*at) >= alerts::check_every_ms(k))
                })
                .collect()
        };
        let before =
            serde_json::to_string(&self.inner.lock().unwrap().settings.alerts).unwrap_or_default();
        for kind in due {
            self.inner.lock().unwrap().last_run.insert(kind, now);
            let reading = readers.read(kind);
            let mut inner = self.inner.lock().unwrap();
            let prev = inner.settings.alerts.get(kind).cloned().unwrap_or_default();
            let result = reading.as_ref().and_then(|r| evaluate(r, &prev, now));
            let summary = summarize(reading.as_ref(), result.as_ref());
            let ok = result.is_some();
            let next = alerts::next_alert_state(&prev, result, now);
            inner.settings.alerts.insert(kind.to_string(), next);
            inner.readings.insert(
                kind,
                Check {
                    at: now,
                    summary,
                    ok,
                },
            );
        }
        let notified = {
            let mut inner = self.inner.lock().unwrap();
            inner.last_check_at = now;
            self.notify_due(&mut inner, now_ms())
        };
        {
            let inner = self.inner.lock().unwrap();
            let after = serde_json::to_string(&inner.settings.alerts).unwrap_or_default();
            if after != before || notified {
                self.save(&inner.settings);
            }
        }
        self.refresh_tray();
        self.emit_changed();
    }

    fn notify_due(&self, inner: &mut Inner, now: u64) -> bool {
        let enabled = inner.settings.enabled_types();
        let (due, _) = alerts::due_notifications(
            &inner.settings.alerts,
            &alerts::DueContext {
                now,
                enabled: &enabled,
                snooze_until: inner.settings.snooze_until,
                started_at: self.started_at,
                grace_ms: if self.launched_hidden {
                    alerts::LOGIN_GRACE_MS
                } else {
                    alerts::STARTUP_GRACE_MS
                },
                last_notification_at: inner.settings.last_notification_at,
            },
        );
        if due.is_empty() {
            return false;
        }
        for kind in &due {
            if let Some(a) = inner.settings.alerts.get_mut(*kind) {
                a.last_notified_at = now;
                a.episode_notified = true;
            }
        }
        // Com a janela em foco o painel de recomendações já mostra: não interrompe.
        if self.window_in_focus() {
            return true;
        }
        let notice = alerts::compose(&due, &inner.settings.alerts);
        if self.show_notification(&notice.title, &notice.body, Some(notice.route)) {
            inner.settings.last_notification_at = now;
        }
        true
    }

    fn window_in_focus(&self) -> bool {
        self.app.get_webview_window("main").is_some_and(|w| {
            w.is_visible().unwrap_or(false)
                && !w.is_minimized().unwrap_or(true)
                && w.is_focused().unwrap_or(false)
        })
    }

    /* ------------------------------ Notificações ------------------------------ */

    /** Notificação só se a janela não estiver na frente (senão a tela mostra). */
    pub fn notify_if_unseen(&self, title: &str, body: &str, route: &'static str) {
        if !self.window_in_focus() {
            self.show_notification(title, body, Some(route));
        }
    }

    fn icon_file(&self) -> PathBuf {
        notification_icon(&self.data_dir)
    }

    fn ensure_notification_identity(&self) {
        register_notification_identity(&self.data_dir);
    }

    /** Notificação do Windows; o clique abre o app na página `route`. */
    fn show_notification(&self, title: &str, body: &str, route: Option<&'static str>) -> bool {
        let app = self.app.clone();
        let route = route.map(str::to_string);
        Toast::new(crate::identity::app_id())
            .title(title)
            .text1(body)
            .icon(&self.icon_file(), IconCrop::Square, "")
            .on_activated(move |_| {
                if let Some(bg) = app.try_state::<Arc<Background>>() {
                    bg.open_app(route.as_deref(), None);
                }
                Ok(())
            })
            .show()
            .is_ok()
    }

    /* ------------------------------ Janela ------------------------------ */

    /** Abre (ou traz para a frente) a janela, numa página ou com um comando. */
    pub fn open_app(&self, to: Option<&str>, command: Option<Value>) {
        let route = to.filter(|r| ROUTES.contains(r)).map(str::to_string);
        let app = self.app.clone();
        if self.app.get_webview_window("main").is_none() {
            // A janela nova pede o comando pendente ao montar (takeTrayCommand).
            let pending =
                command.or_else(|| route.map(|to| json!({ "type": "navigate", "to": to })));
            self.inner.lock().unwrap().pending = pending;
            let _ = self.app.run_on_main_thread(move || crate::show_main(&app));
            return;
        }
        let _ = self.app.run_on_main_thread(move || {
            crate::show_main(&app);
            if let Some(bg) = app.try_state::<Arc<Background>>() {
                if let Some(to) = route {
                    bg.emit("trayCommand", json!({ "type": "navigate", "to": to }));
                }
                if let Some(command) = command {
                    bg.emit("trayCommand", command);
                }
            }
        });
    }

    /** Evento para a tela (a ponte entrega aos `onX` registrados). */
    fn emit(&self, channel: &str, payload: Value) {
        emit(&self.app, channel, payload);
    }

    /* ------------------------------ Versão nova ------------------------------ */

    /**
     * Com o app aberto (inclusive só na bandeja), avisa uma vez por versão:
     * janela em foco → aviso dentro do app; senão notificação do Windows.
     */
    fn check_update_in_background(&self) {
        {
            let inner = self.inner.lock().unwrap();
            if !inner.settings.updates.enabled || inner.settings.snooze_until > now_ms() {
                return;
            }
        }
        let info = updater::check_for_update(&self.app.package_info().version.to_string());
        let Some(latest) = info["latestVersion"].as_str().map(str::to_string) else {
            return;
        };
        if info["ok"] != json!(true) || info["updateAvailable"] != json!(true) {
            return;
        }
        {
            let mut inner = self.inner.lock().unwrap();
            if inner.settings.updates.notified_version == latest {
                return;
            }
            inner.settings.updates.notified_version = latest.clone();
            self.save(&inner.settings);
        }
        if self.window_in_focus() {
            self.prompt_update(info);
            return;
        }
        let app = self.app.clone();
        Toast::new(crate::identity::app_id())
            .title(&tf(
                "WinCare {latestVersion} disponível",
                &[("latestVersion", latest)],
            ))
            .text1(&t(
                "Clique para ver o que mudou e atualizar. Leva menos de um minuto.",
            ))
            .icon(&self.icon_file(), IconCrop::Square, "")
            .on_activated(move |_| {
                if let Some(bg) = app.try_state::<Arc<Background>>() {
                    bg.prompt_update(info.clone());
                }
                Ok(())
            })
            .show()
            .ok();
    }

    /** Abre o app no aviso de atualização (a janela nova recebe depois de carregar). */
    pub fn prompt_update(&self, info: Value) {
        if self.app.get_webview_window("main").is_some() {
            self.open_app(None, None);
            self.emit("updateAvailable", info);
        } else {
            self.inner.lock().unwrap().pending_update = Some(info);
            self.open_app(None, None);
        }
    }

    /** Janela terminou de carregar: entrega o aviso de versão nova pendente. */
    pub fn on_page_loaded(&self) {
        let Some(info) = self.inner.lock().unwrap().pending_update.take() else {
            return;
        };
        let app = self.app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(1500));
            emit(&app, "updateAvailable", info);
        });
    }

    fn emit_changed(&self) {
        self.emit("backgroundChanged", self.public_state());
    }

    /** Fechar a janela só esconde: com a opção ligada ou se o app abriu com o Windows. */
    pub fn keep_in_tray(&self) -> bool {
        self.launched_hidden || self.inner.lock().unwrap().settings.close_to_tray
    }

    /** Primeira vez que a janela some para a bandeja: explica onde o app ficou. */
    pub fn on_hidden_to_tray(&self) {
        let mut inner = self.inner.lock().unwrap();
        if inner.settings.tray_hint_shown {
            return;
        }
        inner.settings.tray_hint_shown = true;
        self.save(&inner.settings);
        drop(inner);
        self.show_notification(
            &t("O WinCare continua na bandeja"),
            &t("Ele avisa se algo importante acontecer. Para fechar de vez, clique com o botão direito no ícone e escolha Sair."),
            None,
        );
    }

    /* ------------------------------ Bandeja ------------------------------ */

    fn active(&self, settings: &Settings) -> Vec<(alerts::Active, Value)> {
        let enabled = settings.enabled_types();
        ALERT_TYPES
            .iter()
            .copied()
            .filter(|k| enabled.contains(k))
            .filter_map(|kind| {
                let a = settings.alerts.get(kind).filter(|a| a.active)?;
                let text = alerts::describe(kind, &a.detail);
                Some((
                    alerts::Active {
                        kind,
                        short: text.short.clone(),
                    },
                    json!({
                        "type": kind,
                        "since": a.since,
                        "route": alerts::route(kind),
                        "title": text.title,
                        "body": text.body,
                        "short": text.short,
                    }),
                ))
            })
            .collect()
    }

    /** Menu, dica e ícone (com ponto âmbar quando há alerta) da bandeja. */
    pub fn refresh_tray(&self) {
        let (entries, tooltip, alerting) = {
            let inner = self.inner.lock().unwrap();
            let active: Vec<alerts::Active> = self
                .active(&inner.settings)
                .into_iter()
                .map(|(a, _)| a)
                .collect();
            (
                alerts::tray_menu(
                    &active,
                    inner.settings.monitor.enabled,
                    inner.settings.snooze_until,
                    now_ms(),
                    inner.last_check_at,
                ),
                alerts::tray_tooltip(&active),
                !active.is_empty(),
            )
        };
        let app = self.app.clone();
        let _ = self.app.run_on_main_thread(move || {
            let Some(tray) = app.tray_by_id("tray") else {
                return;
            };
            if let Ok(menu) = build_menu(&app, &entries) {
                let _ = tray.set_menu(Some(menu));
            }
            let _ = tray.set_tooltip(Some(tooltip));
            let icon = if alerting {
                alert_icon()
            } else {
                app.default_window_icon().cloned()
            };
            if let Some(icon) = icon {
                let _ = tray.set_icon(Some(icon));
            }
        });
    }

    /** Clique num item do menu da bandeja. */
    pub fn handle_menu(&self, id: &str) {
        match id {
            "open" => self.open_app(None, None),
            "quick-checkup" => self.open_app(None, Some(json!({ "type": "quick-checkup" }))),
            "toggle-monitor" => {
                let enabled = self.inner.lock().unwrap().settings.monitor.enabled;
                self.update_settings(&json!({ "monitorEnabled": !enabled }));
            }
            "snooze" => self.snooze(24.0),
            "unsnooze" => self.snooze(0.0),
            "quit" => self.app.exit(0),
            other => {
                if let Some(to) = other.strip_prefix("open:") {
                    self.open_app(Some(to), None);
                }
            }
        }
    }

    /* ------------------------------ Estado ------------------------------ */

    fn snooze(&self, hours: f64) {
        {
            let mut inner = self.inner.lock().unwrap();
            inner.settings.snooze_until = if hours > 0.0 {
                now_ms() + (hours * 3_600_000.0) as u64
            } else {
                0
            };
            self.save(&inner.settings);
        }
        self.refresh_tray();
        self.emit_changed();
    }

    pub fn public_state(&self) -> Value {
        let inner = self.inner.lock().unwrap();
        let s = &inner.settings;
        let now = now_ms();
        let checks: serde_json::Map<String, Value> = ALERT_TYPES
            .iter()
            .map(|k| {
                (
                    k.to_string(),
                    inner.readings.get(k).map_or(Value::Null, |c| {
                        serde_json::to_value(c).unwrap_or(Value::Null)
                    }),
                )
            })
            .collect();
        let types: serde_json::Map<String, Value> = ALERT_TYPES
            .iter()
            .map(|k| {
                (
                    k.to_string(),
                    json!(s.monitor.types.get(*k) != Some(&false)),
                )
            })
            .collect();
        let active: Vec<Value> = self.active(s).into_iter().map(|(_, v)| v).collect();
        json!({
            "ok": true,
            "supported": { "tray": true, "notifications": true, "openAtLogin": true },
            "closeToTray": s.close_to_tray,
            "weeklyReport": s.weekly_report.enabled,
            "openAtLogin": login_item_state(),
            "launchedHidden": self.launched_hidden,
            "monitor": {
                "enabled": s.monitor.enabled,
                "types": types,
                "snoozeUntil": if s.snooze_until > now { s.snooze_until } else { 0 },
                "lastCheckAt": inner.last_check_at,
                "checks": checks,
                "active": active,
            },
        })
    }

    /** Muda preferências vindas da tela de Configurações ou da bandeja. */
    pub fn update_settings(&self, patch: &Value) -> Value {
        let restart = {
            let mut inner = self.inner.lock().unwrap();
            let s = &mut inner.settings;
            let flag = |key: &str| patch.get(key).and_then(Value::as_bool);
            if let Some(v) = flag("closeToTray") {
                s.close_to_tray = v;
            }
            if let Some(v) = flag("openAtLogin") {
                set_open_at_login(v);
            }
            if let Some(v) = flag("checkUpdates") {
                s.updates.enabled = v;
            }
            if let Some(v) = flag("weeklyReport") {
                s.weekly_report.enabled = v;
            }
            let mut restart = false;
            if let Some(v) = flag("monitorEnabled").filter(|v| *v != s.monitor.enabled) {
                s.monitor.enabled = v;
                restart = v;
            }
            if let Some(types) = patch.get("types").and_then(Value::as_object) {
                for kind in ALERT_TYPES {
                    if let Some(v) = types.get(kind).and_then(Value::as_bool) {
                        s.monitor.types.insert(kind.to_string(), v);
                    }
                }
            }
            self.save(s);
            restart
        };
        if restart {
            self.send(Job::Restart);
        }
        self.refresh_tray();
        self.emit_changed();
        self.public_state()
    }

    pub fn take_pending(&self) -> Option<Value> {
        self.inner.lock().unwrap().pending.take()
    }

    /** Idioma trocado na tela: menu e dica da bandeja no idioma novo. */
    pub fn locale_changed(&self) {
        self.refresh_tray();
        self.emit_changed();
    }
}

/** Evento para a tela (a ponte entrega aos `onX` registrados). */
fn notification_icon(data_dir: &std::path::Path) -> PathBuf {
    data_dir.join("notification-icon.png")
}

/**
 * Exe solto (sem instalador): o Windows só mostra a notificação de um
 * AppUserModelID registrado. Mesmo truque do Electron: nome e ícone em
 * HKCU\Software\Classes\AppUserModelId (sem administrador).
 */
fn register_notification_identity(data_dir: &std::path::Path) {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    let icon = notification_icon(data_dir);
    let _ = std::fs::create_dir_all(data_dir);
    if std::fs::read(&icon).ok().as_deref() != Some(NOTIFY_ICON) {
        let _ = std::fs::write(&icon, NOTIFY_ICON);
    }
    if let Ok((key, _)) = RegKey::predef(HKEY_CURRENT_USER).create_subkey(format!(
        "Software\\Classes\\AppUserModelId\\{}",
        crate::identity::app_id()
    )) {
        let _ = key.set_value("DisplayName", &crate::identity::APP_NAME);
        let _ = key.set_value("IconUri", &icon.to_string_lossy().to_string());
    }
}

/** Notificação sem o app aberto (rotina agendada); o clique não abre nada. */
pub fn notify_without_app(data_dir: &std::path::Path, title: &str, body: &str) -> bool {
    register_notification_identity(data_dir);
    Toast::new(crate::identity::app_id())
        .title(title)
        .text1(body)
        .icon(&notification_icon(data_dir), IconCrop::Square, "")
        .show()
        .is_ok()
}

pub fn emit(app: &AppHandle, channel: &str, payload: Value) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.eval(format!(
            "window.__wincareEmit && window.__wincareEmit({}, {})",
            json!(channel),
            payload
        ));
    }
}

fn build_menu(app: &AppHandle, entries: &[alerts::MenuEntry]) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    for entry in entries {
        match entry {
            alerts::MenuEntry::Item { id, label } => {
                menu.append(&MenuItem::with_id(app, id, label, true, None::<&str>)?)?
            }
            alerts::MenuEntry::Disabled(label) => {
                menu.append(&MenuItem::new(app, label, false, None::<&str>)?)?
            }
            alerts::MenuEntry::Check { id, label, checked } => menu.append(
                &CheckMenuItem::with_id(app, id, label, true, *checked, None::<&str>)?,
            )?,
            alerts::MenuEntry::Separator => menu.append(&PredefinedMenuItem::separator(app)?)?,
        }
    }
    Ok(menu)
}

/** Ícone da bandeja com o ponto de alerta (desenhado uma vez). */
fn alert_icon() -> Option<Image<'static>> {
    static ICON: std::sync::OnceLock<Option<Image<'static>>> = std::sync::OnceLock::new();
    ICON.get_or_init(|| {
        let base = Image::from_bytes(TRAY_ICON_32).ok()?;
        let (w, h) = (base.width(), base.height());
        let mut rgba = base.rgba().to_vec();
        alerts::paint_alert_dot(&mut rgba, w.min(h));
        Some(Image::new_owned(rgba, w, h))
    })
    .clone()
}

/* ------------------------------ Abrir com o Windows ------------------------------ */

fn login_command() -> String {
    let exe = std::env::current_exe().unwrap_or_default();
    format!("\"{}\" --hidden", exe.display())
}

fn login_item_state() -> Value {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let enabled = hkcu
        .open_subkey(RUN_KEY)
        .and_then(|k| k.get_value::<String, _>(crate::identity::login_item_name()))
        .is_ok();
    // Desativado em Configurações → Aplicativos → Inicialização: 1º byte ímpar.
    let blocked = enabled
        && hkcu
            .open_subkey(APPROVED_KEY)
            .and_then(|k| k.get_raw_value(crate::identity::login_item_name()))
            .is_ok_and(|v| v.bytes.first().is_some_and(|b| b % 2 == 1));
    json!({ "supported": true, "enabled": enabled, "blockedByWindows": blocked })
}

fn set_open_at_login(enabled: bool) {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_SET_VALUE};
    use winreg::RegKey;
    let Ok(key) = RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(RUN_KEY, KEY_SET_VALUE)
    else {
        return;
    };
    let _ = if enabled {
        key.set_value(crate::identity::login_item_name(), &login_command())
    } else {
        key.delete_value(crate::identity::login_item_name())
    };
}

/**
 * Na abertura (exe instalado): "Abrir com o Windows" aponta para este exe.
 * Cobre quem veio do Electron com o app em outra pasta e quem usou a versão de
 * teste do Tauri (nome "WinCare-Tauri"). Não liga nada que estava desligado.
 */
pub fn repair_open_at_login() {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE};
    use winreg::RegKey;
    let Ok(key) = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(RUN_KEY, KEY_QUERY_VALUE | KEY_SET_VALUE)
    else {
        return;
    };
    let name = crate::identity::login_item_name();
    let legacy = crate::identity::migrates_legacy()
        && key
            .get_value::<String, _>(crate::identity::LEGACY_LOGIN_ITEM)
            .is_ok();
    let current = key.get_value::<String, _>(name).ok();
    let wanted = login_command();
    let stale = current
        .as_ref()
        .is_some_and(|c| !c.eq_ignore_ascii_case(&wanted));
    if (legacy || stale) && key.set_value(name, &wanted).is_ok() {
        crate::log::info("background", "Abrir com o Windows apontado para este exe");
    }
    if legacy {
        let _ = key.delete_value(crate::identity::LEGACY_LOGIN_ITEM);
    }
}

/* ------------------------------ Comandos ------------------------------ */

type Bg<'a> = tauri::State<'a, Arc<Background>>;

#[tauri::command]
pub fn background_state(bg: Bg) -> Value {
    bg.public_state()
}

#[tauri::command]
pub fn set_background_settings(bg: Bg, patch: Value) -> Value {
    bg.update_settings(&patch)
}

/** Roda todas as verificações agora (na thread do monitor) e devolve o estado. */
#[tauri::command]
pub async fn check_alerts_now(bg: Bg<'_>) -> Result<Value, ()> {
    let (tx, rx) = channel();
    bg.send(Job::Check {
        force: true,
        reply: Some(tx),
    });
    let _ = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(120)))
        .await;
    Ok(bg.public_state())
}

#[tauri::command]
pub fn snooze_alerts(bg: Bg, hours: f64) -> Value {
    let hours = if hours.is_finite() && hours > 0.0 {
        hours.min(24.0 * 7.0)
    } else {
        0.0
    };
    bg.snooze(hours);
    bg.public_state()
}

#[tauri::command]
pub fn test_notification(bg: Bg) -> Value {
    json!({
        "ok": bg.show_notification(
            &t("Notificação de teste do WinCare"),
            &t("É assim que o WinCare avisa quando algo importante acontecer. Clique para abrir."),
            Some("/configuracoes"),
        )
    })
}

#[tauri::command]
pub fn take_tray_command(bg: Bg) -> Option<Value> {
    bg.take_pending()
}

#[tauri::command]
pub fn set_locale(bg: Bg, locale: String) -> Value {
    let ok = i18n::set_locale(&locale);
    if ok {
        bg.locale_changed();
    }
    json!({ "ok": ok })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn data_em_ms() {
        assert_eq!(date_ms("1970-01-02"), Some(86_400_000));
        assert_eq!(date_ms("2026-12-08"), Some(1_796_688_000_000));
        assert_eq!(date_ms("lixo"), None);
    }

    #[test]
    fn preferencias_do_electron() {
        // Arquivo do Electron (campos a mais ou a menos) vira as mesmas preferências.
        let s: Settings = serde_json::from_str(
            r#"{"closeToTray":true,"monitor":{"enabled":true,"types":{"disk":false}},"alerts":{"disk":{"active":true,"since":5,"detail":{"drive":"C:"}}},"extra":1}"#,
        )
        .unwrap();
        assert!(s.close_to_tray);
        assert!(!s.enabled_types().contains(&"disk"));
        assert!(s.enabled_types().contains(&"temperature"));
        assert!(s.alerts["disk"].active);
        assert!(Settings::default().monitor.enabled);
    }

    #[test]
    fn icone_com_ponto_de_alerta() {
        let icon = alert_icon().expect("PNG da bandeja");
        assert_eq!((icon.width(), icon.height()), (32, 32));
        let px = |x: u32, y: u32| icon.rgba()[((y * 32 + x) * 4) as usize..][..4].to_vec();
        assert_eq!(px(24, 24), vec![245, 158, 11, 255]);
    }
}
