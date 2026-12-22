// Resto da tela Disco, sem PowerShell:
// - saúde dos discos físicos (disk-health.cjs (Electron)): status do Windows
//   pelo WMI (o mesmo do Get-PhysicalDisk); com "Ver detalhes", os contadores
//   SMART (Get-StorageReliabilityCounter) lidos como administrador por este
//   exe (`--elevated-tool=disk-health`);
// - pastas que costumam ocupar espaço e limpar as seguras (wincare:diskUsage e
//   wincare:clearDiskFolder do main.cjs (Electron));
// - "o que ocupa a unidade" (diskBreakdown do storage-explorer.cjs).
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::{json, Value};
use wmi::WMIConnection;

use crate::cleaner;
use crate::forgotten::now_ms;
use crate::i18n::{fmt_num, t, tf};
use crate::storage;
use crate::tools::{self, ElevateError};
use crate::winshell;
use crate::wmi_info::{drive_letter, num, query, text, Row};

/* ------------------------------ Saúde ------------------------------ */

const STORAGE_NS: &str = "ROOT\\Microsoft\\Windows\\Storage";

/** Último resultado com detalhes (fica até o app fechar: pedir UAC uma vez só). */
static LAST_DETAIL: Mutex<Option<Value>> = Mutex::new(None);

fn bus_name(code: i64) -> &'static str {
    match code {
        1 => "SCSI",
        2 => "ATAPI",
        3 => "ATA",
        4 => "1394",
        5 => "SSA",
        6 => "Fibre Channel",
        7 => "USB",
        8 => "RAID",
        9 => "iSCSI",
        10 => "SAS",
        11 => "SATA",
        12 => "SD",
        13 => "MMC",
        14 => "Virtual",
        15 => "File Backed Virtual",
        16 => "Storage Spaces",
        17 => "NVMe",
        18 => "SCM",
        19 => "UFS",
        _ => "Unknown",
    }
}

fn operational_name(code: i64) -> String {
    match code {
        2 => "OK".into(),
        3 => "Degraded".into(),
        5 => "Predictive Failure".into(),
        6 => "Error".into(),
        10 => "Stopped".into(),
        11 => "In Service".into(),
        13 => "Lost Communication".into(),
        0xD010 => "Online".into(),
        0xD012 => "No Media".into(),
        0xD013 => "Failed Media".into(),
        0xD014 => "Transient Error".into(),
        other => other.to_string(),
    }
}

fn health_name(code: Option<i64>) -> &'static str {
    match code {
        Some(0) => "Healthy",
        Some(1) => "Warning",
        Some(2) => "Unhealthy",
        _ => "Unknown",
    }
}

/** Letras de cada disco (número do disco → ["C:", …]), pela partição. */
fn letters_by_disk(con: &WMIConnection) -> HashMap<String, Vec<String>> {
    let mut out: HashMap<String, Vec<String>> = HashMap::new();
    for p in query(con, "SELECT DiskNumber, DriveLetter FROM MSFT_Partition") {
        let Some(c) = drive_letter(p.get("DriveLetter")) else {
            continue;
        };
        let disk = (num(p.get("DiskNumber")).unwrap_or(-1.0) as i64).to_string();
        out.entry(disk).or_default().push(format!("{c}:"));
    }
    out
}

fn basic_disks() -> Option<Vec<Value>> {
    let con = WMIConnection::with_namespace_path(STORAGE_NS).ok()?;
    let letters = letters_by_disk(&con);
    let rows = query(
        &con,
        "SELECT DeviceId, FriendlyName, MediaType, BusType, HealthStatus, OperationalStatus, Size FROM MSFT_PhysicalDisk",
    );
    Some(
        rows.iter()
            .map(|d| {
                let id = text(d.get("DeviceId")).unwrap_or_default();
                let media_code = num(d.get("MediaType")).map(|v| v as i64);
                let bus_code = num(d.get("BusType")).map(|v| v as i64).unwrap_or(0);
                let media = match media_code {
                    Some(4) => Some("SSD"),
                    _ if bus_code == 17 => Some("SSD"),
                    Some(3) => Some("HDD"),
                    _ => None,
                };
                let operational: Vec<String> = match d.get("OperationalStatus") {
                    Some(wmi::Variant::Array(items)) => items
                        .iter()
                        .filter_map(|v| num(Some(v)))
                        .map(|v| operational_name(v as i64))
                        .collect(),
                    other => num(other)
                        .map(|v| vec![operational_name(v as i64)])
                        .unwrap_or_default(),
                };
                json!({
                    "id": id,
                    "model": text(d.get("FriendlyName")).unwrap_or_else(|| t("Disco")),
                    "media": media,
                    "bus": (bus_code != 0).then(|| bus_name(bus_code)),
                    "health": health_name(num(d.get("HealthStatus")).map(|v| v as i64)),
                    "operational": (!operational.is_empty()).then(|| operational.join(", ")),
                    "sizeBytes": num(d.get("Size")).unwrap_or(0.0),
                    "letters": letters.get(&id).cloned().unwrap_or_default(),
                })
            })
            .collect(),
    )
}

/** Modelo e status do Windows (Win32_DiskDrive) de cada letra, guardados por 1 min. */
/** "C:" → (modelo, status SMART do Windows). */
pub type DriveModels = HashMap<String, (String, Option<String>)>;

static DRIVE_MODELS: Mutex<Option<(u64, DriveModels)>> = Mutex::new(None);

/**
 * "C:" → (modelo, status SMART do Windows) pelo disco que contém a partição,
 * nunca pela ordem das listas (como drivesForLetters do Electron). Letra sem
 * disco conhecido fica de fora.
 */
pub fn drive_models() -> DriveModels {
    if let Some((at, map)) = DRIVE_MODELS.lock().unwrap().as_ref() {
        if now_ms().saturating_sub(*at) < 60_000 {
            return map.clone();
        }
    }
    let mut out = HashMap::new();
    if let (Ok(storage), Ok(cimv2)) = (
        WMIConnection::with_namespace_path(STORAGE_NS),
        WMIConnection::new(),
    ) {
        let letters = letters_by_disk(&storage);
        for d in query(&cimv2, "SELECT Index, Model, Status FROM Win32_DiskDrive") {
            let index = (num(d.get("Index")).unwrap_or(-1.0) as i64).to_string();
            let model = text(d.get("Model")).unwrap_or_default();
            let status = text(d.get("Status")).filter(|s| !s.eq_ignore_ascii_case("unknown"));
            for letter in letters.get(&index).into_iter().flatten() {
                out.insert(letter.clone(), (model.clone(), status.clone()));
            }
        }
    }
    *DRIVE_MODELS.lock().unwrap() = Some((now_ms(), out.clone()));
    out
}

/**
 * Contadores SMART e aviso de falha prevista (precisa de administrador). É o
 * que o modo `--elevated-tool=disk-health` grava.
 */
pub fn read_details() -> Value {
    let Ok(con) = WMIConnection::with_namespace_path(STORAGE_NS) else {
        return json!({ "ok": false });
    };
    let field = |r: &Row, k: &str| num(r.get(k));
    let counters: Vec<Value> = query(
        &con,
        "SELECT DeviceId, Temperature, TemperatureMax, Wear, PowerOnHours, ReadErrorsUncorrected, WriteErrorsUncorrected FROM MSFT_StorageReliabilityCounter",
    )
    .iter()
    .map(|r| {
        json!({
            "id": text(r.get("DeviceId")).unwrap_or_default(),
            "temperature": field(r, "Temperature"),
            "temperatureMax": field(r, "TemperatureMax"),
            "wear": field(r, "Wear"),
            "powerOnHours": field(r, "PowerOnHours"),
            "readErrors": field(r, "ReadErrorsUncorrected"),
            "writeErrors": field(r, "WriteErrorsUncorrected"),
        })
    })
    .collect();
    let predict = WMIConnection::with_namespace_path("ROOT\\WMI")
        .map(|c| {
            query(
                &c,
                "SELECT PredictFailure FROM MSStorageDriver_FailurePredictStatus",
            )
            .iter()
            .filter(|r| matches!(r.get("PredictFailure"), Some(wmi::Variant::Bool(true))))
            .count()
        })
        .unwrap_or(0);
    json!({ "ok": true, "counters": counters, "predictFailures": predict })
}

fn merge_detail(disks: &mut [Value], detail: &Value) {
    let Some(counters) = detail["counters"].as_array() else {
        return;
    };
    for disk in disks.iter_mut() {
        let Some(c) = counters.iter().find(|c| c["id"] == disk["id"]) else {
            continue;
        };
        // 0 = sem sensor.
        let nonzero = |v: &Value| v.as_f64().filter(|n| *n > 0.0);
        disk["smart"] = json!({
            "temperature": nonzero(&c["temperature"]),
            "temperatureMax": nonzero(&c["temperatureMax"]),
            "wear": c["wear"].as_f64(),
            "powerOnHours": c["powerOnHours"].as_f64(),
            "readErrors": c["readErrors"].as_f64(),
            "writeErrors": c["writeErrors"].as_f64(),
        });
    }
}

/** { level: good | warn | bad | unknown, notes } (assessDisk do Electron). */
pub fn assess(disk: &Value, predict_failure: bool) -> Value {
    let rank = |l: &str| match l {
        "warn" => 1,
        "bad" => 2,
        _ => 0,
    };
    let mut level = "good";
    let mut notes: Vec<Value> = Vec::new();
    let mut raise = |level: &mut &str, to: &'static str, text: String| {
        if rank(to) > rank(level) {
            *level = to;
        }
        notes.push(json!({ "level": to, "text": text }));
    };
    let health = disk["health"].as_str().unwrap_or("").to_lowercase();
    match health.as_str() {
        "unhealthy" => raise(
            &mut level,
            "bad",
            t("O Windows marcou este disco como com defeito. Faça backup agora."),
        ),
        "warning" => raise(
            &mut level,
            "warn",
            t("O Windows encontrou problemas neste disco. Faça backup e acompanhe."),
        ),
        "healthy" => {}
        _ => level = "unknown",
    }
    if predict_failure {
        raise(
            &mut level,
            "bad",
            t("O autodiagnóstico (SMART) prevê falha em um disco. Faça backup agora."),
        );
    }
    let s = &disk["smart"];
    let hdd = disk["media"] == "HDD";
    if s.is_object() {
        if let Some(wear) = s["wear"].as_f64().filter(|_| !hdd) {
            let w = fmt_num(wear, 0);
            if wear >= 90.0 {
                raise(
                    &mut level,
                    "bad",
                    tf(
                        "SSD com {wear}% da vida útil usada. Planeje a troca.",
                        &[("wear", w)],
                    ),
                );
            } else if wear >= 70.0 {
                raise(
                    &mut level,
                    "warn",
                    tf("SSD com {wear}% da vida útil usada.", &[("wear", w)]),
                );
            }
        }
        if let Some(temp) = s["temperature"].as_f64() {
            if temp >= if hdd { 55.0 } else { 70.0 } {
                raise(
                    &mut level,
                    "warn",
                    tf(
                        "Temperatura alta ({temperature} °C). Verifique a ventilação do PC.",
                        &[("temperature", fmt_num(temp, 0))],
                    ),
                );
            }
        }
        let errors =
            s["readErrors"].as_f64().unwrap_or(0.0) + s["writeErrors"].as_f64().unwrap_or(0.0);
        if errors > 0.0 {
            let what = if errors == 1.0 {
                t("erro de leitura/gravação não corrigido")
            } else {
                t("erros de leitura/gravação não corrigidos")
            };
            raise(
                &mut level,
                if errors >= 10.0 { "bad" } else { "warn" },
                format!("{} {what}.", fmt_num(errors, 0)),
            );
        }
        if hdd && s["powerOnHours"].as_f64().unwrap_or(0.0) >= 40_000.0 {
            raise(
                &mut level,
                "warn",
                t("HD com mais de 40 mil horas ligado: já é um disco antigo."),
            );
        }
    }
    json!({ "level": level, "notes": notes })
}

fn with_assessment(mut disks: Vec<Value>) -> Value {
    let last = LAST_DETAIL.lock().unwrap().clone();
    if let Some(detail) = &last {
        merge_detail(&mut disks, detail);
    }
    let predict = last
        .as_ref()
        .and_then(|d| d["predictFailures"].as_u64())
        .unwrap_or(0)
        > 0;
    for disk in disks.iter_mut() {
        disk["assessment"] = assess(disk, predict);
    }
    json!({
        "ok": true,
        "hasDetails": last.is_some(),
        "predictFailure": predict,
        "disks": disks,
    })
}

pub fn health(details: bool) -> Value {
    let Some(disks) = basic_disks() else {
        return json!({ "ok": false, "reason": "read-failed", "disks": [] });
    };
    if details {
        let detail = if winshell::is_admin() {
            Ok(read_details())
        } else {
            tools::elevated_json("disk-health", Duration::from_secs(60))
        };
        match detail {
            Ok(d) if d["ok"] == true => *LAST_DETAIL.lock().unwrap() = Some(d),
            // Mantém o que já tinha e diz o motivo: UAC recusado ou leitura que falhou.
            Err(ElevateError::Cancelled) => {
                let mut out = with_assessment(disks);
                out["cancelled"] = json!(true);
                return out;
            }
            _ => {
                let mut out = with_assessment(disks);
                out["detailsFailed"] = json!(true);
                return out;
            }
        }
    }
    with_assessment(disks)
}

/* ------------------------------ Pastas que ocupam espaço ------------------------------ */

fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

/** Pasta de cada item "limpável" (a tela só manda o id). */
fn clearable_path(id: &str) -> Option<PathBuf> {
    match id {
        "temp-user" => env_path("TEMP"),
        "temp-win" => env_path("WINDIR").map(|w| w.join("Temp")),
        "inet-cache" => env_path("LOCALAPPDATA").map(|l| l.join("Microsoft\\Windows\\INetCache")),
        _ => None,
    }
}

/** (id, nome, pasta, pode limpar, dica) */
type UsageRow = (&'static str, String, Option<PathBuf>, bool, Option<String>);

pub fn usage(downloads: Option<PathBuf>) -> Value {
    let local = env_path("LOCALAPPDATA");
    let windir = env_path("WINDIR");
    let rows: Vec<UsageRow> = vec![
        (
            "temp-user",
            t("Temporários do usuário"),
            clearable_path("temp-user"),
            true,
            Some("%TEMP%".into()),
        ),
        (
            "temp-win",
            t("Temp do Windows"),
            clearable_path("temp-win"),
            true,
            Some("C:\\Windows\\Temp".into()),
        ),
        (
            "downloads",
            "Downloads".into(),
            downloads,
            false,
            Some(t("Revise manualmente antes de apagar")),
        ),
        (
            "recycle",
            t("Lixeira"),
            None,
            true,
            Some(t("Itens na Lixeira")),
        ),
        (
            "inet-cache",
            t("Cache do Internet Explorer/Edge legado"),
            clearable_path("inet-cache"),
            true,
            None,
        ),
        (
            "thumb-cache",
            t("Cache de miniaturas"),
            local
                .as_ref()
                .map(|l| l.join("Microsoft\\Windows\\Explorer")),
            false,
            Some(t("Use Limpar cache do Windows na aba Limpeza")),
        ),
        (
            "wu-download",
            t("Download do Windows Update"),
            windir.map(|w| w.join("SoftwareDistribution\\Download")),
            false,
            Some(t("Use “Destravar o Windows Update”, em Reparo")),
        ),
    ];
    Value::Array(
        rows.into_iter()
            .map(|(id, label, path, clearable, hint)| {
                // Temporários recentes ficam: quanto a limpeza libera de verdade.
                // Uma passada só: a pasta pode ter centenas de milhares de arquivos.
                let cutoff = id.starts_with("temp-").then(cleaner::temp_cutoff);
                let (size, older) = match path.as_deref() {
                    _ if id == "recycle" => (winshell::recycle_bin_size(), 0),
                    Some(folder) => folder_size(folder, cutoff),
                    None => (0, 0),
                };
                let cleanable = path.as_ref().and(cutoff).map(|_| older);
                json!({
                    "id": id,
                    "label": label,
                    "cleanableBytes": cleanable,
                    "path": if id == "recycle" { "RecycleBin".to_string() } else {
                        path.map(|p| p.to_string_lossy().into_owned()).unwrap_or_default()
                    },
                    "sizeBytes": size,
                    "clearable": clearable,
                    "hint": hint,
                })
            })
            .collect(),
    )
}

/** Limpa só as pastas seguras (temporários, cache de internet) ou esvazia a Lixeira. */
pub fn clear_folder(id: &str) -> Value {
    if id == "recycle" {
        let before = winshell::recycle_bin_size();
        return if winshell::empty_recycle_bin() || winshell::recycle_bin_size() == 0 {
            json!({ "ok": true, "freedBytes": before })
        } else {
            json!({ "ok": false, "reason": t("Falha ao limpar pasta.") })
        };
    }
    let Some(path) = clearable_path(id) else {
        return json!({ "ok": false, "reason": t("Esta pasta não pode ser limpa automaticamente.") });
    };
    let cutoff = id.starts_with("temp-").then(cleaner::temp_cutoff);
    let removed = cleaner::remove_paths(&[path], cutoff, false);
    json!({ "ok": true, "freedBytes": removed.freed })
}

/* ------------------------------ O que ocupa a unidade ------------------------------ */

/** Pastas do usuário (vêm do Tauri: valem mesmo se foram movidas). */
#[derive(Clone, Default)]
pub struct UserDirs {
    pub desktop: Option<PathBuf>,
    pub downloads: Option<PathBuf>,
    pub documents: Option<PathBuf>,
    pub pictures: Option<PathBuf>,
    pub videos: Option<PathBuf>,
    pub music: Option<PathBuf>,
}

const BREAKDOWN_TTL_MS: u64 = 10 * 60 * 1000;
const CATEGORY_COUNT: usize = 9;

#[derive(Clone)]
struct Breakdown {
    state: &'static str,
    at: u64,
    previous_at: u64,
    sizes: Option<BTreeMap<String, u64>>,
    progress: Option<(usize, usize)>,
    error: Option<String>,
}

static BREAKDOWNS: Mutex<Option<HashMap<char, Breakdown>>> = Mutex::new(None);

fn breakdown_file(data_dir: &Path) -> PathBuf {
    data_dir.join("disk-breakdown.json")
}

/** Último resultado salvo: a tela abre com números na hora e atualiza em segundo plano. */
fn load_saved(data_dir: &Path, letter: char) -> Option<Breakdown> {
    let all: Value = serde_json::from_slice(&fs::read(breakdown_file(data_dir)).ok()?).ok()?;
    let saved = &all[letter.to_string()];
    let at = saved["at"].as_u64()?;
    let sizes = saved["sizes"]
        .as_object()?
        .iter()
        .map(|(k, v)| (k.clone(), v.as_f64().unwrap_or(0.0) as u64))
        .collect();
    Some(Breakdown {
        state: "done",
        at,
        previous_at: 0,
        sizes: Some(sizes),
        progress: None,
        error: None,
    })
}

fn save(data_dir: &Path, letter: char, job: &Breakdown) {
    let mut all: Value = fs::read(breakdown_file(data_dir))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}));
    all[letter.to_string()] = json!({ "at": job.at, "sizes": job.sizes });
    let _ = fs::write(breakdown_file(data_dir), all.to_string());
}

/** Pastas de cada categoria, só as que existem nesta unidade. */
fn categories(letter: char, dirs: &UserDirs) -> Vec<(&'static str, Vec<PathBuf>)> {
    let drive = format!("{letter}:").to_uppercase();
    let on_drive = |p: &Option<PathBuf>| {
        p.clone()
            .filter(|p| p.to_string_lossy().to_uppercase().starts_with(&drive) && p.exists())
    };
    let local_programs = env_path("LOCALAPPDATA").map(|l| l.join("Programs"));
    let list: Vec<(&'static str, Vec<Option<PathBuf>>)> = vec![
        (
            "apps",
            vec![
                env_path("ProgramFiles"),
                env_path("ProgramFiles(x86)"),
                local_programs,
            ],
        ),
        ("system", vec![env_path("WINDIR")]),
        ("desktop", vec![dirs.desktop.clone()]),
        ("downloads", vec![dirs.downloads.clone()]),
        ("documents", vec![dirs.documents.clone()]),
        ("pictures", vec![dirs.pictures.clone()]),
        ("videos", vec![dirs.videos.clone()]),
        ("music", vec![dirs.music.clone()]),
        (
            "recycle",
            vec![Some(PathBuf::from(format!("{drive}\\$Recycle.Bin")))],
        ),
    ];
    list.into_iter()
        .map(|(id, paths)| {
            let mut found: Vec<PathBuf> = Vec::new();
            for p in paths.iter().filter_map(on_drive) {
                let key = p.to_string_lossy().to_lowercase();
                if !found
                    .iter()
                    .any(|f| f.to_string_lossy().to_lowercase() == key)
                {
                    found.push(p);
                }
            }
            (id, found)
        })
        .collect()
}

/**
 * Soma de todos os arquivos abaixo (sem seguir junções), em várias threads, e
 * quanto disso foi modificado até `cutoff_ms`.
 */
fn folder_size(root: &Path, cutoff_ms: Option<u64>) -> (u64, u64) {
    let total = AtomicU64::new(0);
    let older = AtomicU64::new(0);
    storage::parallel_dirs(
        vec![root.to_path_buf()],
        &AtomicBool::new(false),
        &|dir: PathBuf| {
            let mut next = Vec::new();
            let Ok(entries) = fs::read_dir(&dir) else {
                return next;
            };
            let mut sum = 0u64;
            let mut old = 0u64;
            for entry in entries.flatten() {
                let Ok(kind) = entry.file_type() else {
                    continue;
                };
                if kind.is_symlink() {
                    continue;
                }
                if kind.is_dir() {
                    next.push(entry.path());
                } else if let Ok(meta) = entry.metadata() {
                    sum += meta.len();
                    if cutoff_ms.is_some_and(|c| crate::forgotten::modified_ms(&meta) <= c) {
                        old += meta.len();
                    }
                }
            }
            total.fetch_add(sum, Ordering::Relaxed);
            older.fetch_add(old, Ordering::Relaxed);
            next
        },
    );
    (total.into_inner(), older.into_inner())
}

fn with_jobs<R>(f: impl FnOnce(&mut HashMap<char, Breakdown>) -> R) -> R {
    let mut guard = BREAKDOWNS.lock().unwrap_or_else(|e| e.into_inner());
    f(guard.get_or_insert_with(HashMap::new))
}

/**
 * Quanto cada categoria ocupa (aplicativos, Windows, pastas do usuário,
 * Lixeira); o resto do espaço usado vira "Outros". Mede numa thread e guarda
 * por 10 minutos; a tela consulta até ficar pronto.
 */
pub fn breakdown(drive: &str, refresh: bool, dirs: UserDirs, data_dir: &Path) -> Value {
    let Some(letter) = drive.trim().chars().next().map(|c| c.to_ascii_uppercase()) else {
        return json!({ "ok": false, "reason": t("Unidade inválida.") });
    };
    let Some((_, total, free)) = storage::drives().into_iter().find(|(l, _, _)| *l == letter)
    else {
        return json!({ "ok": false, "reason": t("Unidade inválida.") });
    };
    let used = total.saturating_sub(free);
    let start = with_jobs(|jobs| {
        if let std::collections::hash_map::Entry::Vacant(slot) = jobs.entry(letter) {
            if let Some(saved) = load_saved(data_dir, letter) {
                slot.insert(saved);
            }
        }
        let current = jobs.get(&letter).cloned();
        let running = current.as_ref().is_some_and(|c| c.state == "running");
        let fresh = current
            .as_ref()
            .is_some_and(|c| c.state == "done" && now_ms().saturating_sub(c.at) < BREAKDOWN_TTL_MS);
        let start = !running && (current.is_none() || !fresh || refresh);
        if start {
            jobs.insert(
                letter,
                Breakdown {
                    state: "running",
                    at: now_ms(),
                    previous_at: current.as_ref().map(|c| c.at).unwrap_or(0),
                    sizes: current.and_then(|c| c.sizes),
                    progress: None,
                    error: None,
                },
            );
        }
        start
    });
    if start {
        let cats = categories(letter, &dirs);
        let data_dir = data_dir.to_path_buf();
        let spawned = std::thread::Builder::new()
            .name("wincare-disk-breakdown".into())
            .spawn(move || {
                let count = cats.len();
                let mut sizes: BTreeMap<String, u64> = BTreeMap::new();
                for (i, (id, paths)) in cats.into_iter().enumerate() {
                    with_jobs(|jobs| {
                        if let Some(job) = jobs.get_mut(&letter) {
                            job.progress = Some((i, count));
                            // Categorias já medidas substituem as do resultado anterior.
                            let merged = job.sizes.get_or_insert_with(BTreeMap::new);
                            merged.extend(sizes.clone());
                        }
                    });
                    sizes.insert(
                        id.to_string(),
                        paths.iter().map(|p| folder_size(p, None).0).sum(),
                    );
                }
                with_jobs(|jobs| {
                    if let Some(job) = jobs.get_mut(&letter) {
                        job.sizes = Some(sizes);
                        job.state = "done";
                        job.at = now_ms();
                        job.progress = None;
                        save(&data_dir, letter, job);
                    }
                });
            });
        if let Err(e) = spawned {
            with_jobs(|jobs| {
                if let Some(job) = jobs.get_mut(&letter) {
                    job.state = "error";
                    job.error = Some(e.to_string());
                }
            });
        }
    }
    let job = with_jobs(|jobs| jobs.get(&letter).cloned());
    let Some(job) = job else {
        return json!({ "ok": false, "reason": t("Unidade inválida.") });
    };
    let sizes = job.sizes.clone().unwrap_or_default();
    let known: u64 = sizes.values().sum();
    json!({
        "ok": true,
        "drive": letter.to_string(),
        "state": job.state,
        "at": if job.state == "running" { job.previous_at } else { job.at },
        "progress": job.progress.map(|(done, total)| json!({ "done": done, "total": total })),
        "error": job.error,
        "totalBytes": total,
        "freeBytes": free,
        "usedBytes": used,
        "sizes": sizes,
        // "Outros" só faz sentido com todas as categorias medidas (atual ou anterior).
        "otherBytes": (sizes.len() >= CATEGORY_COUNT).then(|| used.saturating_sub(known)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn avaliacao_do_disco() {
        let ok = assess(&json!({ "health": "Healthy", "media": "SSD" }), false);
        assert_eq!(ok["level"], "good");
        let worn = assess(
            &json!({ "health": "Healthy", "media": "SSD", "smart": { "wear": 92.0, "temperature": 40.0 } }),
            false,
        );
        assert_eq!(worn["level"], "bad");
        let hot_hdd = assess(
            &json!({ "health": "Healthy", "media": "HDD", "smart": { "temperature": 56.0, "wear": 99.0 } }),
            false,
        );
        assert_eq!(hot_hdd["level"], "warn", "desgaste não vale para HD");
        assert_eq!(
            assess(&json!({ "health": "Unknown" }), false)["level"],
            "unknown"
        );
        assert_eq!(
            assess(&json!({ "health": "Healthy" }), true)["level"],
            "bad"
        );
    }

    #[test]
    fn so_pastas_seguras_sao_limpas() {
        assert!(clearable_path("downloads").is_none());
        assert!(clearable_path("C:\\Windows").is_none());
        assert_eq!(clear_folder("thumb-cache")["ok"], false);
    }

    #[test]
    fn soma_de_pasta() {
        let dir = std::env::temp_dir().join(format!("wincare-disk-{}", std::process::id()));
        fs::create_dir_all(dir.join("sub")).unwrap();
        fs::write(dir.join("a"), [0u8; 100]).unwrap();
        fs::write(dir.join("sub\\b"), [0u8; 50]).unwrap();
        assert_eq!(folder_size(&dir, None), (150, 0));
        // Corte no passado: nada é antigo; no futuro: tudo é.
        assert_eq!(folder_size(&dir, Some(0)), (150, 0));
        assert_eq!(folder_size(&dir, Some(u64::MAX)), (150, 150));
        let _ = fs::remove_dir_all(dir);
    }
}
