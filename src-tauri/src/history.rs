// Histórico de manutenção ("antes e depois"), como maintenance-history.cjs (Electron):
// o que o WinCare fez, quanto ajudou e a saúde média de cada dia.
//
// Arquivo: <dados>/maintenance-history.json, no mesmo formato do Electron. Só
// o processo do app (e a rotina agendada, que é outro processo) grava. Cada
// mudança lê o arquivo, altera e grava de novo: os dois escrevem no mesmo.
//
// Também aqui: o resumo semanal (weekly-report.cjs (Electron)).
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;

use serde_json::{json, Map, Value};

use crate::forgotten::now_ms;
use crate::i18n::{fmt_num, local_day, local_parts, t, tf, tn};

pub const FILE_NAME: &str = "maintenance-history.json";
const LEGACY_SCHEDULE_FILE: &str = "schedule-history.json";
/** Versão da conta da nota (HEALTH_MODEL em health.ts): dias de contas diferentes não se comparam. */
const HEALTH_MODEL: u64 = 2;
const FORMAT_VERSION: u64 = 1;

pub const MAX_EVENTS: usize = 1500;
const MAX_BYTES: usize = 512 * 1024;
pub const MAX_HEALTH_DAYS: usize = 400;
const MAX_TITLE: usize = 120;
const MAX_DETAIL: usize = 240;

/** Uma leitura de saúde a cada 5 min no máximo. */
const HEALTH_SAMPLE_GAP_MS: u64 = 5 * 60 * 1000;
/** A média do dia vai para o disco a cada 10 min (e ao fechar o app). */
const HEALTH_FLUSH_MS: u64 = 10 * 60 * 1000;

const KINDS: &[&str] = &[
    "cleanup",
    "uninstall",
    "repair",
    "check",
    "optimize",
    "safety",
];

/* ------------------------------ Validação ------------------------------ */

/** Espaços juntos, sem pontas, cortado em `max` letras com "…". */
fn clip(value: Option<&Value>, max: usize) -> String {
    let raw = match value {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    };
    let text = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.chars().count() > max {
        let mut cut: String = text.chars().take(max - 1).collect();
        cut.push('…');
        cut
    } else {
        text
    }
}

fn positive(value: Option<&Value>) -> Option<u64> {
    let n = value?.as_f64()?;
    (n.is_finite() && n > 0.0).then(|| n.round() as u64)
}

/** Valida um evento vindo de qualquer lugar (arquivo antigo, outra versão, rotina). */
pub fn sanitize_event(raw: &Value) -> Option<Value> {
    let ts = raw
        .get("ts")?
        .as_f64()
        .filter(|t| t.is_finite() && *t > 0.0)?;
    let kind = raw.get("kind")?.as_str().filter(|k| KINDS.contains(k))?;
    let title = clip(raw.get("title"), MAX_TITLE);
    if title.is_empty() {
        return None;
    }
    let ts = ts.round() as u64;
    let id = match raw.get("id") {
        Some(v) if !clip(Some(v), 60).is_empty() => clip(Some(v), 60),
        _ => ts.to_string(),
    };
    let action = match clip(raw.get("action"), 40) {
        a if a.is_empty() => kind.to_string(),
        a => a,
    };
    let source = match raw.get("source").and_then(Value::as_str) {
        Some("scheduled") => "scheduled",
        _ => "manual",
    };
    let mut event = Map::new();
    event.insert("id".into(), json!(id));
    event.insert("ts".into(), json!(ts));
    event.insert("kind".into(), json!(kind));
    event.insert("action".into(), json!(action));
    event.insert("title".into(), json!(title));
    event.insert(
        "ok".into(),
        json!(raw.get("ok") != Some(&Value::Bool(false))),
    );
    event.insert("source".into(), json!(source));
    let detail = clip(raw.get("detail"), MAX_DETAIL);
    if !detail.is_empty() {
        event.insert("detail".into(), json!(detail));
    }
    let subject = clip(raw.get("subject"), 80);
    if !subject.is_empty() {
        event.insert("subject".into(), json!(subject));
    }
    if let Some(freed) = positive(raw.get("freedBytes")) {
        event.insert("freedBytes".into(), json!(freed));
        if raw.get("estimated") == Some(&Value::Bool(true)) {
            event.insert("estimated".into(), json!(true));
        }
    }
    if let Some(ms) = positive(raw.get("durationMs")) {
        event.insert("durationMs".into(), json!(ms));
    }
    Some(Value::Object(event))
}

fn is_day(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b.iter()
            .enumerate()
            .all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
}

fn round1(x: f64) -> f64 {
    (x * 10.0).round() / 10.0
}

fn sanitize_health_day(raw: &Value) -> Option<Value> {
    let day = raw.get("day")?.as_str().filter(|d| is_day(d))?;
    let avg = raw.get("avg")?.as_f64().filter(|a| a.is_finite())?;
    let n = raw.get("n")?.as_f64().filter(|n| n.is_finite())?.round();
    if n < 1.0 {
        return None;
    }
    let avg = round1(avg.clamp(0.0, 100.0));
    let bound = |key: &str| {
        raw.get(key)
            .and_then(Value::as_f64)
            .filter(|x| x.is_finite())
            .map(|x| x.clamp(0.0, 100.0).round())
            .unwrap_or(avg.round())
    };
    let mut out =
        json!({ "day": day, "avg": avg, "min": bound("min"), "max": bound("max"), "n": n as u64 });
    if let Some(model) = raw.get("model").and_then(Value::as_u64) {
        out["model"] = json!(model);
    }
    Some(out)
}

#[derive(Default)]
pub struct Data {
    pub events: Vec<Value>,
    pub health: Vec<Value>,
}

impl Data {
    fn to_json(&self) -> Value {
        json!({ "version": FORMAT_VERSION, "events": self.events, "health": self.health })
    }
}

/** Dia medido com a conta atual da nota (os antigos ficam no arquivo, sem aparecer). */
fn current_model(day: &Value) -> bool {
    day["model"].as_u64() == Some(HEALTH_MODEL)
}

fn ts_of(e: &Value) -> u64 {
    e["ts"].as_u64().unwrap_or(0)
}

fn day_of(h: &Value) -> &str {
    h["day"].as_str().unwrap_or("")
}

pub fn normalize(raw: &Value) -> Data {
    let mut data = Data::default();
    let mut seen = std::collections::HashSet::new();
    for item in raw["events"].as_array().into_iter().flatten() {
        if let Some(event) = sanitize_event(item) {
            if seen.insert(event["id"].as_str().unwrap_or("").to_string()) {
                data.events.push(event);
            }
        }
    }
    data.events.sort_by_key(|e| std::cmp::Reverse(ts_of(e)));
    let mut days = std::collections::BTreeMap::new();
    for item in raw["health"].as_array().into_iter().flatten() {
        if let Some(day) = sanitize_health_day(item) {
            days.insert(day_of(&day).to_string(), day);
        }
    }
    data.health = days.into_values().collect();
    data
}

/** Corta o mais antigo até caber nos limites (quantidade e tamanho em bytes). */
pub fn enforce_limits(data: &mut Data) -> String {
    data.events.truncate(MAX_EVENTS);
    if data.health.len() > MAX_HEALTH_DAYS {
        data.health.drain(..data.health.len() - MAX_HEALTH_DAYS);
    }
    let mut text = data.to_json().to_string();
    while text.len() > MAX_BYTES && !data.events.is_empty() {
        let drop = (data.events.len() as f64 * 0.05).ceil().max(1.0) as usize;
        data.events.truncate(data.events.len().saturating_sub(drop));
        text = data.to_json().to_string();
    }
    text
}

/* ------------------------------ Arquivo ------------------------------ */

/** Rotinas que já rodaram antes do histórico (schedule-history.json). */
fn events_from_schedule_history(rows: &Value) -> Vec<Value> {
    rows.as_array()
        .into_iter()
        .flatten()
        .filter_map(|row| {
            let ts = parse_iso_ms(row["startedAt"].as_str()?)?;
            let finished = row["finishedAt"].as_str().and_then(parse_iso_ms);
            let cleanup = row["job"] == "cleanup";
            sanitize_event(&json!({
                "id": format!("sched-{}", row["id"].as_str().map(str::to_string).unwrap_or_else(|| ts.to_string())),
                "ts": ts,
                "kind": if cleanup { "cleanup" } else { "repair" },
                "action": if cleanup { "scheduled-cleanup" } else { "scheduled-full-check" },
                "title": if cleanup { t("Limpeza agendada") } else { t("Verificação completa agendada") },
                "detail": row["summary"],
                "ok": row["ok"] != false,
                "source": "scheduled",
                "freedBytes": row["freedBytes"],
                "durationMs": finished.map(|f| f.saturating_sub(ts)),
            }))
        })
        .collect()
}

/** "2026-12-09T14:30:05.123Z" → ms (só UTC, o formato que este app grava). */
pub fn parse_iso_ms(s: &str) -> Option<u64> {
    let n = |a: usize, b: usize| s.get(a..b)?.parse::<i64>().ok();
    let days = crate::repair::days_from_civil(n(0, 4)?, n(5, 7)?, n(8, 10)?);
    let secs = ((days * 24 + n(11, 13)?) * 60 + n(14, 16)?) * 60 + n(17, 19)?;
    let millis = n(20, 23).unwrap_or(0);
    u64::try_from(secs * 1000 + millis).ok()
}

/** Grava em arquivo temporário e troca: app fechado no meio não deixa JSON pela metade. */
pub fn write_atomic(file: &Path, text: &str) {
    if let Some(dir) = file.parent() {
        let _ = fs::create_dir_all(dir);
    }
    let tmp = file.with_extension(format!("json.{}.tmp", std::process::id()));
    if fs::write(&tmp, text).is_err() || fs::rename(&tmp, file).is_err() {
        // Antivírus ou indexador segurando o arquivo: grava direto.
        let _ = fs::write(file, text);
        let _ = fs::remove_file(&tmp);
    }
}

struct Pending {
    day: String,
    sum: f64,
    n: u64,
    min: f64,
    max: f64,
    since: u64,
}

struct Store {
    dir: PathBuf,
    pending: Option<Pending>,
    last_sample_at: u64,
    counter: u32,
    on_change: Option<Box<dyn Fn() + Send>>,
}

/** u32::MAX = a tela ainda não calculou. */
static LAST_HEALTH: AtomicU32 = AtomicU32::new(u32::MAX);
static STORE: Mutex<Option<Store>> = Mutex::new(None);

/** Abre o histórico na pasta de dados; `on_change` avisa a tela. */
pub fn init(dir: &Path, on_change: Option<Box<dyn Fn() + Send>>) {
    *STORE.lock().unwrap() = Some(Store {
        dir: dir.to_path_buf(),
        pending: None,
        last_sample_at: 0,
        counter: 0,
        on_change,
    });
}

impl Store {
    fn file(&self) -> PathBuf {
        self.dir.join(FILE_NAME)
    }

    fn load(&self) -> Data {
        match fs::read(self.file()) {
            Ok(bytes) => normalize(&serde_json::from_slice(&bytes).unwrap_or(Value::Null)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                // Primeira vez: traz as rotinas agendadas que já rodaram.
                let legacy = fs::read(self.dir.join(LEGACY_SCHEDULE_FILE))
                    .ok()
                    .and_then(|b| serde_json::from_slice(&b).ok())
                    .unwrap_or(Value::Null);
                let mut data = Data {
                    events: events_from_schedule_history(&legacy),
                    health: Vec::new(),
                };
                data.events.sort_by_key(|e| std::cmp::Reverse(ts_of(e)));
                data
            }
            Err(_) => Data::default(),
        }
    }

    fn mutate(&mut self, change: impl FnOnce(&mut Data)) {
        let mut data = self.load();
        change(&mut data);
        write_atomic(&self.file(), &enforce_limits(&mut data));
        if let Some(cb) = &self.on_change {
            cb();
        }
    }

    fn flush(&mut self) {
        if let Some(sample) = self.pending.take() {
            self.mutate(|data| merge_health(&mut data.health, &sample));
        }
    }
}

fn merge_health(list: &mut Vec<Value>, s: &Pending) {
    // O dia da troca de conta recomeça: misturar as duas daria um número sem sentido.
    list.retain(|d| day_of(d) != s.day || current_model(d));
    match list.iter().position(|d| day_of(d) == s.day) {
        None => {
            list.push(json!({
                "day": s.day,
                "model": HEALTH_MODEL,
                "avg": round1(s.sum / s.n as f64),
                "min": s.min,
                "max": s.max,
                "n": s.n,
            }));
            list.sort_by(|a, b| day_of(a).cmp(day_of(b)));
        }
        Some(i) => {
            let cur = &list[i];
            let (avg, cn) = (
                cur["avg"].as_f64().unwrap_or(0.0),
                cur["n"].as_u64().unwrap_or(0),
            );
            let n = cn + s.n;
            list[i] = json!({
                "day": s.day,
                "model": HEALTH_MODEL,
                "avg": round1((avg * cn as f64 + s.sum) / n as f64),
                "min": cur["min"].as_f64().unwrap_or(s.min).min(s.min),
                "max": cur["max"].as_f64().unwrap_or(s.max).max(s.max),
                "n": n,
            });
        }
    }
}

fn base36(mut n: u64) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut out = Vec::new();
    loop {
        out.push(DIGITS[(n % 36) as usize]);
        n /= 36;
        if n == 0 {
            break;
        }
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default()
}

/** Registra um evento (o resultado real da ação). Registrar nunca derruba a ação. */
pub fn record(input: Value) -> Option<Value> {
    let mut guard = STORE.lock().unwrap();
    let store = guard.as_mut()?;
    let ts = now_ms();
    store.counter = (store.counter + 1) % 1000;
    let mut raw = input;
    raw["ts"] = json!(ts);
    raw["id"] = json!(format!(
        "{}-{}-{}",
        base36(ts),
        base36(std::process::id() as u64),
        store.counter
    ));
    let event = sanitize_event(&raw)?;
    let copy = event.clone();
    store.mutate(|data| data.events.insert(0, copy));
    Some(event)
}

/** Última nota recebida da tela (null antes da primeira). */
pub fn last_health() -> Option<u32> {
    match LAST_HEALTH.load(Ordering::Relaxed) {
        u32::MAX => None,
        score => Some(score),
    }
}

/** Nota de saúde (0–100); vira média, mínimo e máximo por dia. */
pub fn record_health(score: f64) -> bool {
    if !score.is_finite() || !(0.0..=100.0).contains(&score) {
        return false;
    }
    LAST_HEALTH.store(score.round() as u32, Ordering::Relaxed);
    let mut guard = STORE.lock().unwrap();
    let Some(store) = guard.as_mut() else {
        return false;
    };
    let ts = now_ms();
    if store.last_sample_at > 0 && ts - store.last_sample_at < HEALTH_SAMPLE_GAP_MS {
        return false;
    }
    let first = store.last_sample_at == 0;
    store.last_sample_at = ts;
    let day = local_day(ts);
    if store.pending.as_ref().is_some_and(|p| p.day != day) {
        store.flush();
    }
    let rounded = score.round();
    let pending = store.pending.get_or_insert(Pending {
        day,
        sum: 0.0,
        n: 0,
        min: rounded,
        max: rounded,
        since: ts,
    });
    pending.sum += score;
    pending.n += 1;
    pending.min = pending.min.min(rounded);
    pending.max = pending.max.max(rounded);
    // A primeira leitura da sessão já vai para o disco: a tela mostra a saúde de hoje.
    if first || ts - pending.since >= HEALTH_FLUSH_MS {
        store.flush();
    }
    true
}

/** Histórico para a tela (com a média de hoje ainda não gravada). */
pub fn read() -> Data {
    let guard = STORE.lock().unwrap();
    let Some(store) = guard.as_ref() else {
        return Data::default();
    };
    let mut data = store.load();
    if let Some(p) = &store.pending {
        merge_health(&mut data.health, p);
    }
    data
}

pub fn clear() -> bool {
    let mut guard = STORE.lock().unwrap();
    let Some(store) = guard.as_mut() else {
        return false;
    };
    store.pending = None;
    write_atomic(&store.file(), &Data::default().to_json().to_string());
    if let Some(cb) = &store.on_change {
        cb();
    }
    true
}

/** Grava a média pendente (ao fechar o app). */
pub fn flush() {
    if let Some(store) = STORE.lock().unwrap().as_mut() {
        store.flush();
    }
}

/** Resposta de `maintenanceHistory`. */
pub fn public_json() -> Value {
    let data = read();
    json!({
        "ok": true,
        "version": FORMAT_VERSION,
        "events": data.events,
        "health": data.health.iter().filter(|d| current_model(d)).collect::<Vec<_>>(),
        "limits": { "maxEvents": MAX_EVENTS, "maxHealthDays": MAX_HEALTH_DAYS },
    })
}

/* ------------------------------ O que cada ação registra ------------------------------ */

/** Lista curta para o detalhe: "Chrome, Discord e mais 2". */
pub fn short_list(names: &[String]) -> String {
    let mut list: Vec<&String> = Vec::new();
    for n in names.iter().filter(|n| !n.is_empty()) {
        if !list.contains(&n) {
            list.push(n);
        }
    }
    if list.len() <= 3 {
        return list
            .iter()
            .map(|s| s.as_str())
            .collect::<Vec<_>>()
            .join(", ");
    }
    tf(
        "{join} e mais {length}",
        &[
            (
                "join",
                list[..3]
                    .iter()
                    .map(|s| s.as_str())
                    .collect::<Vec<_>>()
                    .join(", "),
            ),
            ("length", (list.len() - 3).to_string()),
        ],
    )
}

/** Ferramenta do catálogo (por id) → evento; None se não for manutenção. */
fn tool_rule(id: &str) -> Option<(&'static str, String)> {
    Some(match id {
        "sfc" => (
            "repair",
            t("Arquivos do sistema verificados e reparados (SFC)"),
        ),
        "dism-restore" => ("repair", t("Imagem do Windows restaurada (DISM)")),
        "dism-scan" => ("check", t("Imagem do Windows verificada (DISM ScanHealth)")),
        "dism-check" => ("check", t("Verificação rápida da imagem do Windows (DISM)")),
        "chkdsk-fix" => ("repair", t("Correção do disco agendada (CHKDSK)")),
        "chkdsk" => ("check", t("Disco verificado (CHKDSK)")),
        "wu-cache" => ("repair", t("Cache do Windows Update limpo")),
        "temp" => ("cleanup", t("Arquivos temporários limpos")),
        "prefetch" => ("cleanup", t("Prefetch limpo")),
        "icon-cache" => ("repair", t("Cache de ícones e miniaturas recriado")),
        "optimize-drives" => ("optimize", t("Unidades otimizadas (TRIM/desfragmentação)")),
        "flushdns" => ("repair", t("Cache de DNS limpo")),
        "renew-ip" => ("repair", t("Endereço IP renovado")),
        "winsock" => ("repair", t("Winsock redefinido")),
        "tcpip" => ("repair", t("Protocolo TCP/IP redefinido")),
        _ => return None,
    })
}

/** UAC recusado: nada foi feito, não é uma manutenção que falhou. */
pub fn is_cancelled(result: &str) -> bool {
    let lower = result.to_lowercase();
    result == t("Permissão de administrador negada ou cancelada.")
        || lower.contains("negada ou cancelada")
        || lower.contains("cancelado pelo usu")
        || lower.contains("cancelada pelo usu")
}

/** Evento de uma ferramenta do catálogo que rodou (ou None). */
pub fn event_for_tool(
    id: &str,
    code: i32,
    result: &str,
    freed: u64,
    duration_ms: u64,
) -> Option<Value> {
    let (kind, title) = tool_rule(id)?;
    if code != 0 && is_cancelled(result) {
        return None;
    }
    let ok = code == 0;
    Some(json!({
        "kind": kind,
        "action": id,
        "title": title,
        "ok": ok,
        "detail": if ok { Value::Null } else { json!(result) },
        "freedBytes": if ok && id == "temp" && freed > 0 { json!(freed) } else { Value::Null },
        "durationMs": duration_ms,
        "source": "manual",
    }))
}

pub fn record_tool(id: &str, code: i32, result: &str, freed: u64, duration_ms: u64) {
    if let Some(event) = event_for_tool(id, code, result, freed, duration_ms) {
        record(event);
    }
}

/* ------------------------------ Outras ações ------------------------------ */
// O resultado real de cada ação (como o HISTORY de native-actions.cjs (Electron)).

pub fn note_cleaner(out: &Value) {
    let freed = out["freedBytes"].as_u64().unwrap_or(0);
    let removed = out["removed"].as_u64().unwrap_or(0);
    if freed == 0 && removed == 0 {
        return;
    }
    let apps: Vec<String> = out["apps"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|a| a.as_str().map(str::to_string))
        .collect();
    let detail: Vec<String> = [
        short_list(&apps),
        if removed > 0 {
            tn(removed, "{n} arquivo", "{n} arquivos")
        } else {
            String::new()
        },
    ]
    .into_iter()
    .filter(|s| !s.is_empty())
    .collect();
    record(json!({
        "kind": "cleanup",
        "action": "cleaner",
        "title": t("Arquivos desnecessários limpos"),
        "detail": detail.join(" · "),
        "freedBytes": freed,
        "ok": true,
    }));
}

pub fn note_uninstall(out: &Value) {
    // Cancelado ou ainda instalado: nada foi removido.
    if out["stillInstalled"] == true || out["ok"] == false {
        return;
    }
    let name = out["programName"]
        .as_str()
        .filter(|n| !n.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| t("Programa"));
    record(json!({
        "kind": "uninstall",
        "action": "uninstall",
        "title": tf("{name} desinstalado", &[("name", name.clone())]),
        "subject": out["programName"],
        // Tamanho informado pelo próprio programa no registro: é uma estimativa.
        "freedBytes": out["sizeBytes"],
        "estimated": true,
        "ok": true,
    }));
}

pub fn note_leftovers(out: &Value) {
    let removed = out["removed"].as_u64().unwrap_or(0);
    if removed == 0 {
        return;
    }
    let failed = out["failed"].as_array().map_or(0, Vec::len) as u64;
    let mut detail = tn(removed, "{n} item removido", "{n} itens removidos");
    if failed > 0 {
        detail.push_str(&format!(" · {}", tn(failed, "{n} falhou", "{n} falharam")));
    }
    let title = match out["programName"].as_str().filter(|n| !n.is_empty()) {
        Some(name) => tf(
            "Sobras de {programName} removidas",
            &[("programName", name.to_string())],
        ),
        None => t("Sobras de programa removidas"),
    };
    record(json!({
        "kind": "cleanup",
        "action": "leftovers",
        "title": title,
        "subject": out["programName"],
        "detail": detail,
        "freedBytes": out["freedBytes"],
        "ok": true,
    }));
}

pub fn note_memory(out: &Value) {
    let freed = out["freedMb"].as_f64().unwrap_or(0.0);
    if out["ok"] != true || freed <= 0.0 {
        return;
    }
    record(json!({
        "kind": "optimize",
        "action": "memory",
        "title": t("Memória otimizada"),
        "detail": tf(
            "{toLocaleString} MB de RAM liberados",
            &[("toLocaleString", fmt_num(freed.round(), 0))],
        ),
    }));
}

/** "hkcu-run:Discord" → "Discord"; "startup-folder:C:\…\App.lnk" → "App". */
pub fn startup_name(id: &str) -> String {
    let raw = ["hkcu-run:", "hklm-run:", "startup-folder:"]
        .iter()
        .find_map(|p| id.strip_prefix(p))
        .unwrap_or(id);
    let base = raw.rsplit(['\\', '/']).next().unwrap_or(raw);
    let strip = |s: &str, suffix: &str| {
        if s.to_lowercase().ends_with(suffix) {
            s[..s.len() - suffix.len()].to_string()
        } else {
            s.to_string()
        }
    };
    let name = strip(&strip(base, ".disabled"), ".lnk");
    if name.is_empty() {
        t("Programa")
    } else {
        name
    }
}

pub fn note_startup(id: &str, enabled: bool, out: &Value) {
    if out["ok"] != true {
        return;
    }
    let name = startup_name(id);
    record(json!({
        "kind": "optimize",
        "action": if enabled { "startup-enable" } else { "startup-disable" },
        "subject": name,
        "title": if enabled {
            tf("{name} voltou a abrir com o Windows", &[("name", name.clone())])
        } else {
            tf("{name} não abre mais com o Windows", &[("name", name.clone())])
        },
    }));
}

pub fn note_disk_folder(id: &str, out: &Value) {
    if out["ok"] != true {
        return;
    }
    let title = match id {
        "temp-user" => t("Temporários do usuário limpos"),
        "temp-win" => t("Temporários do Windows limpos"),
        "recycle" => t("Lixeira esvaziada"),
        "inet-cache" => t("Cache de internet limpo"),
        _ => return,
    };
    record(json!({
        "kind": "cleanup",
        "action": format!("folder-{id}"),
        "title": title,
        "freedBytes": out["freedBytes"],
    }));
}

/** Arquivos enviados para a Lixeira pela tela Disco ou Limpeza. */
pub fn note_trash(source: &str, out: &Value) {
    let removed = out["removed"].as_u64().unwrap_or(0);
    if removed == 0 {
        return;
    }
    let (action, title) = match source {
        "duplicates" => (
            "trash-duplicates",
            t("Cópias duplicadas enviadas para a Lixeira"),
        ),
        "photos" => ("trash-photos", t("Fotos parecidas enviadas para a Lixeira")),
        "forgotten" => (
            "trash-forgotten",
            t("Arquivos esquecidos enviados para a Lixeira"),
        ),
        _ => ("trash-files", t("Arquivos enviados para a Lixeira")),
    };
    record(json!({
        "kind": "cleanup",
        "action": action,
        "title": title,
        "detail": tn(
            removed,
            "{n} arquivo · recuperável pela Lixeira",
            "{n} arquivos · recuperável pela Lixeira",
        ),
        "freedBytes": out["freedBytes"],
        "ok": true,
    }));
}

/* ------------------------------ Resumo semanal ------------------------------ */

const DAY: u64 = 24 * 60 * 60 * 1000;
const WEEK: u64 = 7 * DAY;

#[derive(Debug, PartialEq)]
pub struct Range {
    pub freed_bytes: u64,
    pub maintenance: u64,
    pub programs_removed: u64,
    pub health_avg: Option<i64>,
}

fn summarize_range(data: &Data, from: u64, to: u64, day_of_ms: &dyn Fn(u64) -> String) -> Range {
    let events: Vec<&Value> = data
        .events
        .iter()
        .filter(|e| ts_of(e) >= from && ts_of(e) < to && e["ok"] == true)
        .collect();
    let (from_day, to_day) = (day_of_ms(from), day_of_ms(to - 1));
    let health: Vec<f64> = data
        .health
        .iter()
        .filter(|h| current_model(h))
        .filter(|h| day_of(h) >= from_day.as_str() && day_of(h) <= to_day.as_str())
        .filter_map(|h| h["avg"].as_f64())
        .collect();
    Range {
        freed_bytes: events.iter().filter_map(|e| e["freedBytes"].as_u64()).sum(),
        maintenance: events.iter().filter(|e| e["kind"] != "safety").count() as u64,
        programs_removed: events.iter().filter(|e| e["kind"] == "uninstall").count() as u64,
        health_avg: (!health.is_empty())
            .then(|| (health.iter().sum::<f64>() / health.len() as f64).round() as i64),
    }
}

pub struct Digest {
    pub week: Range,
    pub previous: Range,
}

impl Digest {
    pub fn has_data(&self) -> bool {
        self.week.maintenance > 0 || self.week.health_avg.is_some()
    }
}

/** Esta semana × a anterior. */
pub fn weekly_digest_with(data: &Data, now: u64, day_of_ms: &dyn Fn(u64) -> String) -> Digest {
    Digest {
        week: summarize_range(data, now - WEEK, now + 1, day_of_ms),
        previous: summarize_range(data, now - 2 * WEEK, now - WEEK, day_of_ms),
    }
}

pub fn weekly_digest(data: &Data, now: u64) -> Digest {
    weekly_digest_with(data, now, &|ms| local_day(ms))
}

/** Título e texto da notificação. */
pub fn describe_digest(d: &Digest) -> (String, String) {
    let mut parts = Vec::new();
    let gb = |bytes: u64| format!("{} GB", fmt_num(round1(bytes as f64 / 1_073_741_824.0), 1));
    if d.week.freed_bytes >= 50 * 1024 * 1024 {
        parts.push(tf("{size} liberados", &[("size", gb(d.week.freed_bytes))]));
    }
    if d.week.maintenance > 0 {
        parts.push(tn(d.week.maintenance, "{n} manutenção", "{n} manutenções"));
    }
    if d.week.programs_removed > 0 {
        parts.push(tn(
            d.week.programs_removed,
            "{n} programa removido",
            "{n} programas removidos",
        ));
    }
    if let Some(avg) = d.week.health_avg {
        let mut health = tf(
            "saúde média {healthAvg}%",
            &[("healthAvg", avg.to_string())],
        );
        if let Some(prev) = d.previous.health_avg.filter(|p| *p != avg) {
            let delta = avg - prev;
            health.push_str(&tf(
                " ({delta} vs. semana passada)",
                &[(
                    "delta",
                    format!("{}{}", if delta > 0 { "+" } else { "−" }, delta.abs()),
                )],
            ));
        }
        parts.push(health);
    }
    let body = if parts.is_empty() {
        t("Semana tranquila: nada precisou de manutenção.")
    } else {
        tf(
            "{parts}. Clique para ver os detalhes.",
            &[("parts", parts.join(" · "))],
        )
    };
    (t("Seu resumo da semana no WinCare"), body)
}

/**
 * Hora de mandar? Na segunda a partir das 9 h (ou se já passaram 8 dias). A
 * primeira vez só marca o início: não avisa logo depois de instalar.
 * Devolve (mandar, só marcar).
 */
pub fn is_digest_due(last_sent_at: u64, now: u64) -> (bool, bool) {
    if last_sent_at == 0 {
        return (false, true);
    }
    let elapsed = now.saturating_sub(last_sent_at);
    if elapsed >= 8 * DAY {
        return (true, false);
    }
    let monday_morning = local_parts(now).is_some_and(|l| l.weekday == 1 && l.hour >= 9);
    (elapsed >= 6 * DAY && monday_morning, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn valida_eventos_e_saude() {
        let raw = json!({
            "events": [
                { "ts": 1000, "kind": "cleanup", "title": "  Limpo   agora ", "freedBytes": 10, "estimated": true, "source": "x" },
                { "ts": 2000, "kind": "hack", "title": "x" },
                { "ts": 3000, "kind": "repair", "title": "" },
                { "id": "1000", "ts": 4000, "kind": "repair", "title": "repetido" },
                { "ts": 5000, "kind": "safety", "title": "T".repeat(300), "ok": false, "durationMs": -5 }
            ],
            "health": [
                { "day": "2026-12-02", "avg": 150, "n": 2 },
                { "day": "../x", "avg": 50, "n": 1 },
                { "day": "2026-12-01", "avg": 70.26, "min": 60, "max": 80, "n": 3 }
            ]
        });
        let data = normalize(&raw);
        assert_eq!(data.events.len(), 2);
        assert_eq!(data.events[0]["kind"], "safety");
        assert_eq!(data.events[0]["ok"], false);
        assert_eq!(
            data.events[0]["title"].as_str().unwrap().chars().count(),
            MAX_TITLE
        );
        assert!(data.events[0].get("durationMs").is_none());
        assert_eq!(data.events[1]["title"], "Limpo agora");
        assert_eq!(data.events[1]["source"], "manual");
        assert_eq!(data.events[1]["estimated"], true);
        assert_eq!(data.health.len(), 2);
        assert_eq!(data.health[0]["day"], "2026-12-01");
        assert_eq!(data.health[0]["avg"], 70.3);
        assert_eq!(data.health[1]["avg"], 100.0);
        assert_eq!(data.health[1]["min"], 100.0);
    }

    #[test]
    fn limite_de_tamanho() {
        let mut data = Data::default();
        for i in 0..2000u64 {
            data.events.push(json!({ "id": i.to_string(), "ts": i, "kind": "cleanup", "title": "x".repeat(100), "detail": "y".repeat(200) }));
        }
        let text = enforce_limits(&mut data);
        assert!(text.len() <= MAX_BYTES);
        assert!(data.events.len() < MAX_EVENTS);
    }

    #[test]
    fn rotinas_antigas_e_datas() {
        assert_eq!(parse_iso_ms("1970-01-01T00:00:01.500Z"), Some(1500));
        let rows = json!([{ "id": "cleanup-1", "job": "cleanup", "startedAt": "2026-12-01T10:00:00.000Z", "finishedAt": "2026-12-01T10:00:05.000Z", "ok": true, "summary": "3 arquivos", "freedBytes": 99 }]);
        let events = events_from_schedule_history(&rows);
        assert_eq!(events[0]["id"], "sched-cleanup-1");
        assert_eq!(events[0]["source"], "scheduled");
        assert_eq!(events[0]["durationMs"], 5000);
        assert_eq!(events[0]["freedBytes"], 99);
    }

    #[test]
    fn ferramentas_viram_eventos() {
        let e = event_for_tool("temp", 0, "ok", 2048, 10).unwrap();
        assert_eq!(
            (e["kind"].as_str(), e["freedBytes"].as_u64()),
            (Some("cleanup"), Some(2048))
        );
        let failed = event_for_tool("sfc", 2, "Erro X", 0, 10).unwrap();
        assert_eq!(
            (failed["ok"].as_bool(), failed["detail"].as_str()),
            (Some(false), Some("Erro X"))
        );
        assert!(event_for_tool(
            "sfc",
            1,
            "Permissão de administrador negada ou cancelada.",
            0,
            1
        )
        .is_none());
        assert!(event_for_tool("smart", 0, "ok", 0, 1).is_none());
        assert!(event_for_tool("disk-space", 0, "ok", 0, 1).is_none());
    }

    #[test]
    fn nome_na_inicializacao() {
        assert_eq!(startup_name("hkcu-run:Discord"), "Discord");
        assert_eq!(
            startup_name("startup-folder:C:\\Users\\x\\App.lnk.disabled"),
            "App"
        );
        assert_eq!(startup_name("startup-folder:"), "Programa");
    }

    #[test]
    fn resumo_da_semana() {
        let now = 100 * DAY;
        let day = |ms: u64| format!("d{:03}", ms / DAY);
        let mut data = Data::default();
        let ev = |ts: u64, kind: &str, freed: u64, ok: bool| json!({ "ts": ts, "kind": kind, "freedBytes": freed, "ok": ok });
        data.events = vec![
            ev(now - DAY, "cleanup", 60 * 1024 * 1024, true),
            ev(now - 2 * DAY, "uninstall", 0, true),
            ev(now - 3 * DAY, "safety", 0, true),
            ev(now - 3 * DAY, "repair", 0, false),
            ev(now - 10 * DAY, "cleanup", 0, true),
        ];
        data.health = vec![
            json!({ "day": day(now - 12 * DAY), "avg": 10.0 }), // conta antiga: fica de fora
            json!({ "day": day(now - 9 * DAY), "avg": 70.0, "model": HEALTH_MODEL }),
            json!({ "day": day(now - 2 * DAY), "avg": 80.0, "model": HEALTH_MODEL }),
        ];
        let d = weekly_digest_with(&data, now, &day);
        assert_eq!(
            d.week,
            Range {
                freed_bytes: 60 * 1024 * 1024,
                maintenance: 2,
                programs_removed: 1,
                health_avg: Some(80)
            }
        );
        assert_eq!(d.previous.maintenance, 1);
        assert_eq!(d.previous.health_avg, Some(70));
        assert!(d.has_data());
        assert_eq!(is_digest_due(0, now), (false, true));
        assert_eq!(is_digest_due(now - 9 * DAY, now), (true, false));
        assert!(!is_digest_due(now - DAY, now).0);
    }
}
