// Regras dos alertas em segundo plano: tradução direta de electron/alerts.cjs
// (mesmos limites, histerese, lembretes e textos). Puro: quem lê o sistema,
// mostra a notificação e monta a bandeja é src/background.rs.
use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::i18n::{fmt_num, gb_text, t, tf, weekday_time, GB};

const MINUTE: u64 = 60_000;
const HOUR: u64 = 60 * MINUTE;
const DAY: u64 = 24 * HOUR;

pub const ALERT_TYPES: [&str; 8] = [
    "diskHealth",
    "disk",
    "temperature",
    "defender",
    "windowsUpdate",
    "diskGrowth",
    "newProgram",
    "windowsUpdateBusy",
];

/* Limites (iguais ao THRESHOLDS do Electron). */
const DISK_FREE_BYTES: f64 = 10.0 * GB;
const DISK_USED_PCT: f64 = 95.0;
const DISK_CLEAR_FREE_BYTES: f64 = 12.0 * GB;
const DISK_CLEAR_USED_PCT: f64 = 93.0;
pub const TEMP_HOT_C: f64 = 90.0;
const TEMP_HOT_READINGS: u32 = 2;
const TEMP_CLEAR_C: f64 = 80.0;
const UPDATE_STALE_DAYS: i64 = 45;
const DISK_GROWTH_BYTES: f64 = GB;
const DISK_GROWTH_WINDOW_MS: u64 = 30 * MINUTE;
const WU_BUSY_PCT: f64 = 15.0;
const WU_BUSY_READINGS: u32 = 6;
const WU_CLEAR_PCT: f64 = 5.0;
const EVENT_HOLD_MS: u64 = 30 * MINUTE;
const DISK_HEALTH_CLEAR_READINGS: u32 = 3;

pub const MIN_GAP_MS: u64 = 10 * MINUTE;
pub const STARTUP_GRACE_MS: u64 = 2 * MINUTE;
pub const LOGIN_GRACE_MS: u64 = 5 * MINUTE;

/** De quanto em quanto tempo cada verificação roda. */
pub fn check_every_ms(kind: &str) -> u64 {
    match kind {
        "diskHealth" | "defender" => 30 * MINUTE,
        "disk" | "diskGrowth" => 5 * MINUTE,
        "temperature" | "windowsUpdateBusy" => 3 * MINUTE,
        "windowsUpdate" => 6 * HOUR,
        "newProgram" => 15 * MINUTE,
        _ => HOUR,
    }
}

/** Com o problema ainda ativo, lembra depois de… */
fn remind_ms(kind: &str) -> u64 {
    match kind {
        "temperature" => 2 * HOUR,
        "windowsUpdate" => 7 * DAY,
        _ => DAY,
    }
}

/** Problema que some e volta: novo aviso só depois de… */
fn rearm_ms(kind: &str) -> u64 {
    match kind {
        "disk" | "windowsUpdateBusy" => 6 * HOUR,
        "temperature" | "defender" => HOUR,
        "windowsUpdate" => 7 * DAY,
        _ => 0,
    }
}

/** Página do WinCare que resolve cada alerta. */
pub fn route(kind: &str) -> &'static str {
    match kind {
        "diskHealth" | "diskGrowth" => "/disco",
        "disk" => "/limpeza",
        "temperature" | "windowsUpdateBusy" => "/monitoramento",
        "newProgram" => "/programas",
        _ => "/",
    }
}

/** Estado salvo de cada alerta (mesmo formato do background.json do Electron). */
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AlertState {
    pub active: bool,
    pub since: u64,
    pub last_notified_at: u64,
    pub episode_notified: bool,
    pub streak: u32,
    pub detail: Value,
}

/** Resultado de uma regra. `None` (leitura falhou) mantém o estado anterior. */
#[derive(Debug)]
pub struct Eval {
    pub active: bool,
    pub fresh: bool,
    pub streak: u32,
    pub detail: Value,
}

/* ------------------------------ Leituras ------------------------------ */

pub struct DiskReading {
    pub drive: String,
    pub total: f64,
    pub free: f64,
}

pub struct TempReading {
    pub cpu: Option<f64>,
    pub gpu: Option<f64>,
}

pub struct DefenderReading {
    pub realtime: Option<bool>,
    pub others: Vec<String>,
}

pub struct UpdateReading {
    /** Data da última atualização instalada (ms). */
    pub last_installed: u64,
}

pub struct WuBusyReading {
    pub cpu_pct: f64,
    pub name: Option<String>,
}

pub struct DriveUsage {
    pub drives: Vec<(String, f64)>,
}

pub struct Program {
    pub key: String,
    pub name: String,
}

pub struct PhysicalDisk {
    pub id: String,
    pub model: String,
    pub letters: Vec<String>,
    /** "good", "unknown", "warn" ou "bad" (como a tela Disco). */
    pub level: &'static str,
}

/* ------------------------------ Avaliação ------------------------------ */

fn f(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(0.0)
}

fn u(v: &Value, key: &str) -> u64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(0.0).max(0.0) as u64
}

fn s<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn arr<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    v.get(key)
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[])
}

pub fn evaluate_disk(r: &DiskReading, was_active: bool) -> Option<Eval> {
    if r.total <= 0.0 || r.free < 0.0 {
        return None;
    }
    let used_pct = (r.total - r.free) / r.total * 100.0;
    let trigger = r.free < DISK_FREE_BYTES || used_pct >= DISK_USED_PCT;
    let clear = r.free >= DISK_CLEAR_FREE_BYTES && used_pct < DISK_CLEAR_USED_PCT;
    Some(Eval {
        active: if was_active { !clear } else { trigger },
        fresh: false,
        streak: 0,
        detail: json!({ "drive": r.drive, "freeBytes": r.free, "usedPct": used_pct }),
    })
}

pub fn evaluate_temperature(r: &TempReading, prev: &AlertState) -> Option<Eval> {
    let values: Vec<f64> = [r.cpu, r.gpu]
        .into_iter()
        .flatten()
        .filter(|v| *v > 0.0)
        .collect();
    let max = values.iter().cloned().fold(f64::NAN, f64::max);
    if values.is_empty() {
        return None;
    }
    let source = if r.gpu == Some(max) && r.cpu != Some(max) {
        "GPU"
    } else {
        "CPU"
    };
    let hot = max >= TEMP_HOT_C;
    let streak = if hot { prev.streak + 1 } else { 0 };
    let mut active = prev.active;
    if !active && streak >= TEMP_HOT_READINGS {
        active = true;
    }
    if active && max < TEMP_CLEAR_C {
        active = false;
    }
    Some(Eval {
        active,
        fresh: false,
        streak,
        detail: json!({ "max": max, "source": source }),
    })
}

/** Defender desligado só é problema se nenhum outro antivírus estiver ligado. */
pub fn evaluate_defender(r: &DefenderReading) -> Option<Eval> {
    let realtime = r.realtime?;
    Some(Eval {
        active: !realtime && r.others.is_empty(),
        fresh: false,
        streak: 0,
        detail: json!({}),
    })
}

pub fn evaluate_windows_update(r: &UpdateReading, now: u64) -> Option<Eval> {
    let days = (now as i64 - r.last_installed as i64).div_euclid(DAY as i64);
    Some(Eval {
        active: days >= UPDATE_STALE_DAYS,
        fresh: false,
        streak: 0,
        detail: json!({ "days": days, "lastInstalled": r.last_installed }),
    })
}

pub fn evaluate_windows_update_busy(r: &WuBusyReading, prev: &AlertState) -> Option<Eval> {
    let busy = r.cpu_pct >= WU_BUSY_PCT;
    let streak = if busy { prev.streak + 1 } else { 0 };
    let mut active = prev.active;
    if !active && streak >= WU_BUSY_READINGS {
        active = true;
    }
    if active && r.cpu_pct < WU_CLEAR_PCT {
        active = false;
    }
    Some(Eval {
        active,
        fresh: false,
        streak,
        detail: json!({
            "cpuPct": r.cpu_pct.round(),
            "name": r.name.clone().unwrap_or_else(|| "TiWorker".into()),
        }),
    })
}

/** Salto no uso das unidades (base de até 30 min por unidade). */
pub fn evaluate_disk_growth(r: &DriveUsage, prev: &AlertState, now: u64) -> Option<Eval> {
    if r.drives.is_empty() {
        return None;
    }
    let old = &prev.detail;
    let mut baselines: Map<String, Value> = old
        .get("baselines")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let mut grown = Vec::new();
    for (drive, used) in &r.drives {
        let base = baselines.get(drive).cloned();
        if let Some(base) = base.filter(|b| now.saturating_sub(u(b, "at")) <= DISK_GROWTH_WINDOW_MS)
        {
            let delta = used - f(&base, "bytes");
            if delta >= DISK_GROWTH_BYTES {
                grown.push(json!({ "drive": drive, "bytes": delta }));
                baselines.insert(drive.clone(), json!({ "bytes": used, "at": now }));
            } else if delta < 0.0 {
                baselines.insert(drive.clone(), json!({ "bytes": used, "at": now }));
            }
            continue;
        }
        baselines.insert(drive.clone(), json!({ "bytes": used, "at": now }));
    }
    let fresh = !grown.is_empty();
    let holding =
        !fresh && prev.active && now.saturating_sub(u(old, "triggeredAt")) < EVENT_HOLD_MS;
    Some(Eval {
        active: fresh || holding,
        fresh,
        streak: 0,
        detail: json!({
            "baselines": baselines,
            "grown": if fresh { Value::Array(grown) } else { old.get("grown").cloned().unwrap_or(json!([])) },
            "triggeredAt": if fresh { now } else { u(old, "triggeredAt") },
        }),
    })
}

/** Programa instalado desde a última leitura (a primeira só aprende a lista). */
pub fn evaluate_new_program(programs: &[Program], prev: &AlertState, now: u64) -> Option<Eval> {
    if programs.is_empty() {
        return None;
    }
    let old = &prev.detail;
    let keys: Vec<String> = programs.iter().map(|p| p.key.to_lowercase()).collect();
    let Some(known) = old.get("known").and_then(Value::as_array) else {
        return Some(Eval {
            active: false,
            fresh: false,
            streak: 0,
            detail: json!({ "known": keys, "names": [], "triggeredAt": 0 }),
        });
    };
    let known: std::collections::HashSet<&str> = known.iter().filter_map(Value::as_str).collect();
    let added: Vec<&Program> = programs
        .iter()
        .filter(|p| !known.contains(p.key.to_lowercase().as_str()))
        .collect();
    let fresh = !added.is_empty();
    let holding =
        !fresh && prev.active && now.saturating_sub(u(old, "triggeredAt")) < EVENT_HOLD_MS;
    Some(Eval {
        active: fresh || holding,
        fresh,
        streak: 0,
        detail: json!({
            "known": keys,
            "names": if fresh {
                json!(added.iter().take(5).map(|p| p.name.clone()).collect::<Vec<_>>())
            } else {
                old.get("names").cloned().unwrap_or(json!([]))
            },
            "triggeredAt": if fresh { now } else { u(old, "triggeredAt") },
        }),
    })
}

fn level_rank(level: &str) -> u8 {
    match level {
        "warn" => 1,
        "bad" => 2,
        _ => 0,
    }
}

/** Saúde dos discos pelo status do Windows (sem administrador). */
pub fn evaluate_disk_health(disks: &[PhysicalDisk], prev: &AlertState) -> Option<Eval> {
    if disks.is_empty() {
        return None;
    }
    let old = &prev.detail;
    let cleared = Eval {
        active: false,
        fresh: false,
        streak: 0,
        detail: json!({ "disks": [], "worst": {} }),
    };
    let mut flagged: Vec<&PhysicalDisk> = disks
        .iter()
        .filter(|d| d.level == "warn" || d.level == "bad")
        .collect();
    flagged.sort_by_key(|d| std::cmp::Reverse(level_rank(d.level)));
    if flagged.is_empty() {
        if !prev.active {
            return Some(cleared);
        }
        let healthy = prev.streak + 1;
        if healthy >= DISK_HEALTH_CLEAR_READINGS {
            return Some(cleared);
        }
        return Some(Eval {
            active: true,
            fresh: false,
            streak: healthy,
            detail: json!({
                "disks": old.get("disks").cloned().unwrap_or(json!([])),
                "worst": old.get("worst").cloned().unwrap_or(json!({})),
            }),
        });
    }
    let mut worst: Map<String, Value> = if prev.active {
        old.get("worst")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default()
    } else {
        Map::new()
    };
    let mut fresh = false;
    let mut list = Vec::new();
    for d in &flagged {
        let key = format!("{}|{}", d.id, d.model);
        let seen = worst
            .get(&key)
            .and_then(Value::as_str)
            .map_or(0, level_rank);
        if level_rank(d.level) > seen {
            if prev.active {
                fresh = true;
            }
            worst.insert(key.clone(), json!(d.level));
        }
        list.push(json!({ "key": key, "model": d.model, "letters": d.letters, "level": d.level }));
    }
    Some(Eval {
        active: true,
        fresh,
        streak: 0,
        detail: json!({ "disks": list, "worst": worst }),
    })
}

/** Estado do alerta depois de uma leitura (episódio novo quando o problema aparece). */
pub fn next_alert_state(prev: &AlertState, result: Option<Eval>, now: u64) -> AlertState {
    let Some(r) = result else {
        return prev.clone();
    };
    let mut next = AlertState {
        active: r.active,
        since: 0,
        last_notified_at: prev.last_notified_at,
        episode_notified: false,
        streak: r.streak,
        detail: r.detail,
    };
    if r.active && (!prev.active || r.fresh) {
        next.since = now;
    } else if r.active {
        next.since = if prev.since > 0 { prev.since } else { now };
        next.episode_notified = prev.episode_notified;
    }
    next
}

/* ------------------------------ Textos ------------------------------ */

pub struct Text {
    pub title: String,
    pub body: String,
    pub short: String,
}

fn disk_name(d: &Value) -> String {
    let model = match s(d, "model") {
        "" => t("Disco"),
        m => m.to_string(),
    };
    let letters: Vec<&str> = arr(d, "letters").iter().filter_map(Value::as_str).collect();
    if letters.is_empty() {
        model
    } else {
        format!("{model} ({})", letters.join(" "))
    }
}

pub fn describe(kind: &str, detail: &Value) -> Text {
    let pct = |n: f64| format!("{}%", n.round());
    match kind {
        "diskHealth" => {
            let disks = arr(detail, "disks");
            let bad = disks.iter().any(|d| s(d, "level") == "bad");
            let advice = if bad {
                t("Copie seus arquivos importantes para outro lugar agora.")
            } else {
                t("Faça backup dos seus arquivos e veja os detalhes em Disco.")
            };
            if disks.len() > 1 {
                let list = disks
                    .iter()
                    .map(|d| {
                        let status = if s(d, "level") == "bad" {
                            t("risco de falha")
                        } else {
                            t("atenção")
                        };
                        format!("{}: {status}", disk_name(d))
                    })
                    .collect::<Vec<_>>()
                    .join("; ");
                let length = disks.len().to_string();
                return Text {
                    title: if bad {
                        tf(
                            "{length} discos com problema, um pode estar falhando",
                            &[("length", length.clone())],
                        )
                    } else {
                        tf(
                            "{length} discos precisam de atenção",
                            &[("length", length.clone())],
                        )
                    },
                    body: tf(
                        "O Windows encontrou problemas em {list}. {advice}",
                        &[("list", list), ("advice", advice)],
                    ),
                    short: tf("{length} discos com problema", &[("length", length)]),
                };
            }
            let empty = json!({});
            let d = disks.first().unwrap_or(&empty);
            let letters: Vec<&str> = arr(d, "letters").iter().filter_map(Value::as_str).collect();
            let label = if !letters.is_empty() {
                tf("Disco {letters}", &[("letters", letters.join(" "))])
            } else if !s(d, "model").is_empty() {
                s(d, "model").to_string()
            } else {
                t("Disco")
            };
            if bad {
                Text {
                    title: t("Um disco pode estar falhando"),
                    body: tf(
                        "O Windows marcou {diskName} como com defeito. {advice}",
                        &[("diskName", disk_name(d)), ("advice", advice)],
                    ),
                    short: tf("{label} com risco de falha", &[("label", label)]),
                }
            } else {
                Text {
                    title: t("Um disco precisa de atenção"),
                    body: tf(
                        "O Windows encontrou problemas em {diskName}. {advice}",
                        &[("diskName", disk_name(d)), ("advice", advice)],
                    ),
                    short: tf("{label} precisa de atenção", &[("label", label)]),
                }
            }
        }
        "disk" => {
            let drive = match s(detail, "drive") {
                "" => "C:".to_string(),
                d => d.to_string(),
            };
            let free = gb_text(f(detail, "freeBytes"));
            Text {
                title: tf("Disco {drive} quase cheio", &[("drive", drive.clone())]),
                body: tf(
                    "Restam {gbText} livres ({pct} usado). Com pouco espaço o Windows fica lento e as atualizações falham.",
                    &[("gbText", free.clone()), ("pct", pct(f(detail, "usedPct")))],
                ),
                short: tf(
                    "Disco {drive} quase cheio ({gbText} livres)",
                    &[("drive", drive), ("gbText", free)],
                ),
            }
        }
        "temperature" => {
            let source = match s(detail, "source") {
                "" => "CPU".to_string(),
                v => v.to_string(),
            };
            let max = (f(detail, "max").round() as i64).to_string();
            Text {
                title: tf(
                    "Temperatura alta: {source} a {max} °C",
                    &[("source", source.clone()), ("max", max.clone())],
                ),
                body: tf(
                    "Acima de {tempHotC} °C há alguns minutos. Verifique a ventilação e a poeira e feche programas pesados.",
                    &[("tempHotC", (TEMP_HOT_C as i64).to_string())],
                ),
                short: tf("{source} a {max} °C", &[("source", source), ("max", max)]),
            }
        }
        "defender" => Text {
            title: t("Proteção em tempo real desligada"),
            body: t("O Windows Defender está desligado e nenhum outro antivírus está ativo."),
            short: t("Antivírus desligado"),
        },
        "windowsUpdate" => {
            let days = (f(detail, "days") as i64).to_string();
            Text {
                title: tf("Windows sem atualizar há {days} dias", &[("days", days.clone())]),
                body: t("Atualizações corrigem falhas de segurança. Abra o Windows Update para ficar em dia."),
                short: tf("Windows sem atualizar há {days} dias", &[("days", days)]),
            }
        }
        "diskGrowth" => {
            let grown = arr(detail, "grown");
            let first_drive = grown
                .first()
                .map(|g| s(g, "drive"))
                .filter(|d| !d.is_empty())
                .unwrap_or("C:");
            let first_bytes = grown.first().map(|g| f(g, "bytes")).unwrap_or(0.0);
            let drives: Vec<&str> = grown.iter().map(|g| s(g, "drive")).collect();
            let where_ = if drives.is_empty() {
                first_drive.to_string()
            } else {
                drives.join(", ")
            };
            Text {
                title: tf(
                    "Disco {where} cresceu {gbText} em pouco tempo",
                    &[("where", where_.clone()), ("gbText", gb_text(first_bytes))],
                ),
                body: t("Pode ser um download ou uma instalação grande, ou algo enchendo o disco. Veja no mapa do disco o que cresceu."),
                short: tf(
                    "Disco {where} cresceu {gbText}",
                    &[("where", where_), ("gbText", gb_text(first_bytes))],
                ),
            }
        }
        "windowsUpdateBusy" => {
            let name = match s(detail, "name") {
                "" => t("TiWorker"),
                n => n.to_string(),
            };
            let cpu = (f(detail, "cpuPct") as i64).to_string();
            Text {
                title: t("O Windows Update está pesando o PC"),
                body: tf(
                    "{name} usa {cpuPct}% do processador há uns 20 minutos. É normal ao instalar atualizações; se passar de 1 hora, o WinCare mostra como destravar.",
                    &[("name", name), ("cpuPct", cpu.clone())],
                ),
                short: tf("Windows Update usando {cpuPct}% da CPU", &[("cpuPct", cpu)]),
            }
        }
        "newProgram" => {
            let names: Vec<&str> = arr(detail, "names")
                .iter()
                .filter_map(Value::as_str)
                .collect();
            let label = if names.len() > 1 {
                tf(
                    "{names} e mais {length}",
                    &[
                        ("names", names[0].to_string()),
                        ("length", (names.len() - 1).to_string()),
                    ],
                )
            } else {
                names
                    .first()
                    .map(|n| n.to_string())
                    .unwrap_or_else(|| t("Um programa"))
            };
            Text {
                title: if names.len() > 1 {
                    t("Programas novos instalados")
                } else {
                    t("Programa novo instalado")
                },
                body: tf(
                    "{label} foi instalado neste PC. Se não foi você, revise em Programas.",
                    &[("label", label.clone())],
                ),
                short: tf("{label} instalado", &[("label", label)]),
            }
        }
        _ => Text {
            title: "WinCare".into(),
            body: String::new(),
            short: String::new(),
        },
    }
}

/* ------------------------------ Quando avisar ------------------------------ */

pub struct DueContext<'a> {
    pub now: u64,
    pub enabled: &'a [&'static str],
    pub snooze_until: u64,
    pub started_at: u64,
    pub grace_ms: u64,
    pub last_notification_at: u64,
}

/** Quais alertas ativos viram notificação agora (e por quê nada sai). */
pub fn due_notifications(
    alerts: &BTreeMap<String, AlertState>,
    ctx: &DueContext,
) -> (Vec<&'static str>, &'static str) {
    if ctx.now.saturating_sub(ctx.started_at) < ctx.grace_ms {
        return (vec![], "grace");
    }
    if ctx.snooze_until > ctx.now {
        return (vec![], "snoozed");
    }
    if ctx.last_notification_at > 0 && ctx.now.saturating_sub(ctx.last_notification_at) < MIN_GAP_MS
    {
        return (vec![], "gap");
    }
    let mut due = Vec::new();
    for kind in ALERT_TYPES {
        let Some(a) = alerts.get(kind) else { continue };
        if !a.active || !ctx.enabled.contains(&kind) {
            continue;
        }
        let wait = if a.episode_notified {
            remind_ms(kind)
        } else {
            rearm_ms(kind)
        };
        if a.last_notified_at == 0 || ctx.now.saturating_sub(a.last_notified_at) >= wait {
            due.push(kind);
        }
    }
    let reason = if due.is_empty() { "nothing" } else { "due" };
    (due, reason)
}

pub struct Notice {
    pub title: String,
    pub body: String,
    pub route: &'static str,
}

/** Uma notificação para um ou vários alertas. */
pub fn compose(kinds: &[&'static str], alerts: &BTreeMap<String, AlertState>) -> Notice {
    let detail = |k: &str| {
        alerts
            .get(k)
            .map(|a| a.detail.clone())
            .unwrap_or(Value::Null)
    };
    if let [kind] = kinds {
        let text = describe(kind, &detail(kind));
        return Notice {
            title: text.title,
            body: text.body,
            route: route(kind),
        };
    }
    let lines: Vec<String> = kinds
        .iter()
        .map(|k| format!("• {}", describe(k, &detail(k)).short))
        .collect();
    Notice {
        title: tf(
            "{length} problemas precisam de atenção",
            &[("length", kinds.len().to_string())],
        ),
        body: lines.join("\n"),
        route: "/",
    }
}

/* ------------------------------ Bandeja ------------------------------ */

pub struct Active {
    pub kind: &'static str,
    pub short: String,
}

/** Item do menu da bandeja; `id` vazio = desabilitado. */
pub enum MenuEntry {
    Item {
        id: String,
        label: String,
    },
    Disabled(String),
    Check {
        id: String,
        label: String,
        checked: bool,
    },
    Separator,
}

pub fn tray_menu(
    active: &[Active],
    monitor_enabled: bool,
    snooze_until: u64,
    now: u64,
    last_check_at: u64,
) -> Vec<MenuEntry> {
    use MenuEntry::*;
    let mut items = vec![
        Item {
            id: "open".into(),
            label: t("Abrir o WinCare"),
        },
        Separator,
    ];
    if !monitor_enabled {
        items.push(Disabled(t("Alertas desligados")));
    } else if !active.is_empty() {
        for a in active {
            items.push(Item {
                id: format!("open:{}", route(a.kind)),
                label: format!("⚠ {}", a.short),
            });
        }
    } else if last_check_at > 0 {
        items.push(Disabled(t("Nenhum problema encontrado")));
    } else {
        items.push(Disabled(t("Verificando em segundo plano…")));
    }
    items.push(Separator);
    items.push(Item {
        id: "quick-checkup".into(),
        label: t("Checkup rápido"),
    });
    for (to, label) in [
        ("/limpeza", "Liberar espaço"),
        ("/historico", "Histórico"),
        ("/configuracoes", "Configurações"),
    ] {
        items.push(Item {
            id: format!("open:{to}"),
            label: t(label),
        });
    }
    items.push(Separator);
    items.push(Check {
        id: "toggle-monitor".into(),
        label: t("Avisar sobre problemas"),
        checked: monitor_enabled,
    });
    if monitor_enabled {
        if snooze_until > now {
            items.push(Item {
                id: "unsnooze".into(),
                label: tf(
                    "Silenciado até {until} — reativar",
                    &[("until", weekday_time(snooze_until))],
                ),
            });
        } else {
            items.push(Item {
                id: "snooze".into(),
                label: t("Silenciar por 24 horas"),
            });
        }
    }
    items.push(Separator);
    items.push(Item {
        id: "quit".into(),
        label: t("Sair do WinCare"),
    });
    items
}

pub fn tray_tooltip(active: &[Active]) -> String {
    match active {
        [] => "WinCare".into(),
        [one] => format!("WinCare — {}", one.short),
        many => tf(
            "WinCare — {n} alertas",
            &[("n", fmt_num(many.len() as f64, 0))],
        ),
    }
}

/** Ponto âmbar com anel escuro no canto do ícone (bitmap RGBA quadrado). */
pub fn paint_alert_dot(rgba: &mut [u8], size: u32) {
    let size_f = size as f64;
    let radius = size_f * 0.23;
    let ring = (size_f * 0.06).max(1.0);
    let c = size_f - radius - ring;
    for y in 0..size {
        for x in 0..size {
            let d = ((x as f64 + 0.5 - c).powi(2) + (y as f64 + 0.5 - c).powi(2)).sqrt();
            if d > radius + ring {
                continue;
            }
            let i = ((y * size + x) * 4) as usize;
            let (r, g, b) = if d > radius {
                (17, 24, 39)
            } else {
                (245, 158, 11)
            };
            rgba[i..i + 4].copy_from_slice(&[r, g, b, 255]);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 1_800_000_000_000;

    fn st(active: bool) -> AlertState {
        AlertState {
            active,
            ..Default::default()
        }
    }

    #[test]
    fn disco_com_histerese() {
        let r = |free_gb: f64| DiskReading {
            drive: "C:".into(),
            total: 100.0 * GB,
            free: free_gb * GB,
        };
        assert!(evaluate_disk(&r(9.0), false).unwrap().active);
        assert!(!evaluate_disk(&r(11.0), false).unwrap().active);
        // Ligado: só desliga com 12 GB livres.
        assert!(evaluate_disk(&r(11.0), true).unwrap().active);
        assert!(!evaluate_disk(&r(40.0), true).unwrap().active);
    }

    #[test]
    fn temperatura_precisa_de_duas_leituras() {
        let hot = TempReading {
            cpu: Some(92.0),
            gpu: None,
        };
        let first = next_alert_state(&st(false), evaluate_temperature(&hot, &st(false)), NOW);
        assert!(!first.active);
        let second = next_alert_state(&first, evaluate_temperature(&hot, &first), NOW);
        assert!(second.active);
        let warm = TempReading {
            cpu: Some(85.0),
            gpu: None,
        };
        assert!(evaluate_temperature(&warm, &second).unwrap().active);
        let cool = TempReading {
            cpu: Some(70.0),
            gpu: None,
        };
        assert!(!evaluate_temperature(&cool, &second).unwrap().active);
        assert!(evaluate_temperature(
            &TempReading {
                cpu: None,
                gpu: None
            },
            &second
        )
        .is_none());
    }

    #[test]
    fn defender_com_outro_antivirus_nao_avisa() {
        let off = DefenderReading {
            realtime: Some(false),
            others: vec![],
        };
        assert!(evaluate_defender(&off).unwrap().active);
        let other = DefenderReading {
            realtime: Some(false),
            others: vec!["Avast".into()],
        };
        assert!(!evaluate_defender(&other).unwrap().active);
        assert!(evaluate_defender(&DefenderReading {
            realtime: None,
            others: vec![]
        })
        .is_none());
    }

    #[test]
    fn windows_update_atrasado() {
        let r = UpdateReading {
            last_installed: NOW - 50 * DAY,
        };
        let e = evaluate_windows_update(&r, NOW).unwrap();
        assert!(e.active);
        assert_eq!(e.detail["days"], 50);
        let recent = UpdateReading {
            last_installed: NOW - 3 * DAY,
        };
        assert!(!evaluate_windows_update(&recent, NOW).unwrap().active);
    }

    #[test]
    fn salto_no_disco() {
        let first = evaluate_disk_growth(
            &DriveUsage {
                drives: vec![("C:".into(), 100.0 * GB)],
            },
            &st(false),
            NOW,
        )
        .unwrap();
        assert!(!first.active);
        let prev = next_alert_state(&st(false), Some(first), NOW);
        let jump = evaluate_disk_growth(
            &DriveUsage {
                drives: vec![("C:".into(), 102.0 * GB)],
            },
            &prev,
            NOW + 5 * MINUTE,
        )
        .unwrap();
        assert!(jump.active && jump.fresh);
        assert_eq!(
            describe("diskGrowth", &jump.detail).short.contains("C:"),
            true
        );
    }

    #[test]
    fn programa_novo() {
        let list = |names: &[&str]| -> Vec<Program> {
            names
                .iter()
                .map(|n| Program {
                    key: format!("k\\{n}"),
                    name: n.to_string(),
                })
                .collect()
        };
        let learn = evaluate_new_program(&list(&["A", "B"]), &st(false), NOW).unwrap();
        assert!(!learn.active);
        let prev = next_alert_state(&st(false), Some(learn), NOW);
        let added = evaluate_new_program(&list(&["A", "B", "C"]), &prev, NOW + MINUTE).unwrap();
        assert!(added.active && added.fresh);
        assert_eq!(added.detail["names"], json!(["C"]));
    }

    #[test]
    fn disco_falhando_avisa_de_novo_se_piorar() {
        let disk = |level: &'static str| PhysicalDisk {
            id: "0".into(),
            model: "SSD".into(),
            letters: vec!["C:".into()],
            level,
        };
        let warn = evaluate_disk_health(&[disk("warn")], &st(false)).unwrap();
        assert!(warn.active);
        let prev = next_alert_state(&st(false), Some(warn), NOW);
        let bad = evaluate_disk_health(&[disk("bad")], &prev).unwrap();
        assert!(bad.fresh);
        // Some só depois de 3 leituras boas.
        let mut s = next_alert_state(&prev, Some(bad), NOW);
        for _ in 0..2 {
            let r = evaluate_disk_health(&[disk("good")], &s).unwrap();
            assert!(r.active);
            s = next_alert_state(&s, Some(r), NOW);
        }
        assert!(!evaluate_disk_health(&[disk("good")], &s).unwrap().active);
    }

    #[test]
    fn quando_avisar() {
        let mut alerts = BTreeMap::new();
        alerts.insert(
            "disk".to_string(),
            AlertState {
                active: true,
                since: NOW,
                ..Default::default()
            },
        );
        let enabled = ALERT_TYPES;
        let ctx = |started_at: u64, snooze: u64, last: u64| DueContext {
            now: NOW,
            enabled: &enabled,
            snooze_until: snooze,
            started_at,
            grace_ms: STARTUP_GRACE_MS,
            last_notification_at: last,
        };
        assert_eq!(
            due_notifications(&alerts, &ctx(NOW - MINUTE, 0, 0)).1,
            "grace"
        );
        assert_eq!(
            due_notifications(&alerts, &ctx(0, NOW + HOUR, 0)).1,
            "snoozed"
        );
        assert_eq!(
            due_notifications(&alerts, &ctx(0, 0, NOW - MINUTE)).1,
            "gap"
        );
        assert_eq!(due_notifications(&alerts, &ctx(0, 0, 0)).0, vec!["disk"]);
        // Já avisado: lembra só depois de um dia.
        alerts.get_mut("disk").unwrap().episode_notified = true;
        alerts.get_mut("disk").unwrap().last_notified_at = NOW - HOUR;
        assert!(due_notifications(&alerts, &ctx(0, 0, 0)).0.is_empty());
    }

    #[test]
    fn ponto_de_alerta_no_canto() {
        let mut px = vec![0u8; 32 * 32 * 4];
        paint_alert_dot(&mut px, 32);
        let at = |x: usize, y: usize| &px[(y * 32 + x) * 4..(y * 32 + x) * 4 + 4];
        assert_eq!(at(0, 0), &[0, 0, 0, 0]);
        assert_eq!(at(24, 24), &[245, 158, 11, 255]);
    }
}
