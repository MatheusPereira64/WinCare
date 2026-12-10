// Atualizar programas pelo winget, como program-updates.cjs (Electron):
// - list: roda `winget upgrade` e lê a tabela (cabeçalho traduzido, então as
//   colunas saem da posição, não do nome, contando a largura na tela);
// - fila: só aceita ids da última lista (a tela manda só o id) e chama o
//   winget sem shell, em modo silencioso, um programa por vez, numa thread
//   que continua ao trocar de tela ou com a janela fechada na bandeja.
use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::forgotten::now_ms;
use crate::i18n::{t, tf, tn};

const LIST_TIMEOUT: Duration = Duration::from_secs(2 * 60);
const UPGRADE_TIMEOUT: Duration = Duration::from_secs(20 * 60);
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/** Mesmo filtro do Electron: /^[A-Za-z0-9][\w.+-]{0,127}$/ */
fn valid_id(id: &str) -> bool {
    let mut chars = id.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphanumeric())
        && id.len() <= 128
        && chars.all(|c| c.is_ascii_alphanumeric() || "_.+-".contains(c))
}

/* ------------------------------ Largura na tela ------------------------------ */

/*
 * O winget alinha a tabela pelo que o console desenha: chinês, japonês,
 * coreano e emojis ocupam 2 colunas (acentos combinados, 0). Faixas
 * "Wide"/"Fullwidth" do Unicode, as mesmas do Electron.
 */
const WIDE_RANGES: &[(u32, u32)] = &[
    (0x1100, 0x115f),
    (0x231a, 0x231b),
    (0x2329, 0x232a),
    (0x23e9, 0x23ec),
    (0x23f0, 0x23f0),
    (0x23f3, 0x23f3),
    (0x25fd, 0x25fe),
    (0x2614, 0x2615),
    (0x2648, 0x2653),
    (0x267f, 0x267f),
    (0x2693, 0x2693),
    (0x26a1, 0x26a1),
    (0x26aa, 0x26ab),
    (0x26bd, 0x26be),
    (0x26c4, 0x26c5),
    (0x26ce, 0x26ce),
    (0x26d4, 0x26d4),
    (0x26ea, 0x26ea),
    (0x26f2, 0x26f3),
    (0x26f5, 0x26f5),
    (0x26fa, 0x26fa),
    (0x26fd, 0x26fd),
    (0x2705, 0x2705),
    (0x270a, 0x270b),
    (0x2728, 0x2728),
    (0x274c, 0x274c),
    (0x274e, 0x274e),
    (0x2753, 0x2755),
    (0x2757, 0x2757),
    (0x2795, 0x2797),
    (0x27b0, 0x27b0),
    (0x27bf, 0x27bf),
    (0x2b1b, 0x2b1c),
    (0x2b50, 0x2b50),
    (0x2b55, 0x2b55),
    (0x2e80, 0x303e),
    (0x3041, 0x33ff),
    (0x3400, 0x4dbf),
    (0x4e00, 0x9fff),
    (0xa000, 0xa4cf),
    (0xa960, 0xa97f),
    (0xac00, 0xd7a3),
    (0xf900, 0xfaff),
    (0xfe10, 0xfe19),
    (0xfe30, 0xfe6f),
    (0xff00, 0xff60),
    (0xffe0, 0xffe6),
    (0x1f004, 0x1f004),
    (0x1f0cf, 0x1f0cf),
    (0x1f18e, 0x1f18e),
    (0x1f191, 0x1f19a),
    (0x1f200, 0x1f251),
    (0x1f300, 0x1f64f),
    (0x1f680, 0x1f6ff),
    (0x1f7e0, 0x1f7eb),
    (0x1f90c, 0x1f9ff),
    (0x1fa70, 0x1faff),
    (0x20000, 0x3fffd),
];

/** Acentos e marcas que se combinam com a letra anterior (largura 0). */
const COMBINING: &[(u32, u32)] = &[
    (0x0300, 0x036f),
    (0x0483, 0x0489),
    (0x0591, 0x05bd),
    (0x0610, 0x061a),
    (0x064b, 0x065f),
    (0x0900, 0x0903),
    (0x093a, 0x094f),
    (0x0e31, 0x0e31),
    (0x0e34, 0x0e3a),
    (0x0e47, 0x0e4e),
    (0x1ab0, 0x1aff),
    (0x1dc0, 0x1dff),
    (0x20d0, 0x20ff),
    (0x302a, 0x302f),
    (0x3099, 0x309a),
    (0xfe00, 0xfe0f),
    (0xfe20, 0xfe2f),
    (0xe0100, 0xe01ef),
];

fn in_ranges(cp: u32, ranges: &[(u32, u32)]) -> bool {
    ranges
        .binary_search_by(|(lo, hi)| {
            if cp < *lo {
                std::cmp::Ordering::Greater
            } else if cp > *hi {
                std::cmp::Ordering::Less
            } else {
                std::cmp::Ordering::Equal
            }
        })
        .is_ok()
}

/** Colunas que um caractere ocupa no console: 0, 1 ou 2. */
fn char_width(c: char) -> usize {
    let cp = c as u32;
    if matches!(cp, 0x200b | 0x200c | 0x200d | 0x2060 | 0xfeff) || in_ranges(cp, COMBINING) {
        0
    } else if in_ranges(cp, WIDE_RANGES) {
        2
    } else {
        1
    }
}

/**
 * Pedaço da linha entre duas colunas da tela. Cada caractere fica na célula
 * em que começa; acentos combinados acompanham o caractere anterior.
 */
fn slice_columns(line: &str, from: usize, to: usize) -> String {
    let (mut col, mut out, mut inside) = (0usize, String::new(), false);
    for c in line.chars() {
        let w = char_width(c);
        if w == 0 {
            if inside {
                out.push(c);
            }
            continue;
        }
        if col >= to {
            break;
        }
        inside = col >= from;
        if inside {
            out.push(c);
        }
        col += w;
    }
    out
}

/** Início de cada coluna (em colunas da tela): palavras separadas por 2+ espaços. */
fn column_starts(header: &str) -> Vec<usize> {
    let mut starts = Vec::new();
    let mut col = 0usize;
    let mut spaces = 2usize; // começo da linha conta como separador
    let mut prev_space = true;
    for c in header.chars() {
        if c == ' ' {
            spaces += 1;
            prev_space = true;
        } else {
            if prev_space && spaces >= 2 {
                starts.push(col);
            }
            spaces = 0;
            prev_space = false;
        }
        col += char_width(c);
    }
    starts
}

/** Tira o "spinner" do winget (\r, -, \, |, /) antes do texto da linha. */
fn clean_line(line: &str) -> &str {
    let text = line.trim_end();
    match text.rfind('\r') {
        Some(i) => &text[i + 1..],
        None => text,
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Item {
    pub id: String,
    pub name: String,
    pub version: Option<String>,
    pub available: String,
    pub source: Option<String>,
}

impl Item {
    fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "name": self.name,
            "version": self.version,
            "available": self.available,
            "source": self.source,
        })
    }

    fn public(&self) -> Value {
        json!({ "id": self.id, "name": self.name, "available": self.available })
    }
}

/**
 * Lê a primeira tabela de `winget upgrade`: (programas, nomes pulados).
 * Pulados: id cortado pelo winget com "…" ou ilegível; nunca entram na lista
 * que pode ser atualizada.
 */
pub fn parse_table(text: &str) -> (Vec<Item>, Vec<String>) {
    let lines: Vec<&str> = text.split('\n').map(clean_line).collect();
    let Some(dashes) = lines.iter().position(|l| {
        let l = l.trim();
        l.len() >= 20 && l.chars().all(|c| c == '-')
    }) else {
        return (Vec::new(), Vec::new());
    };
    if dashes < 1 {
        return (Vec::new(), Vec::new());
    }
    // Restos do spinner antes do cabeçalho viram espaço (mantém as colunas).
    let raw = lines[dashes - 1];
    let lead = raw
        .chars()
        .take_while(|c| c.is_whitespace() || "\\|/-".contains(*c))
        .count();
    let header = format!(
        "{}{}",
        " ".repeat(lead),
        raw.chars().skip(lead).collect::<String>()
    );
    let starts = column_starts(&header);
    if starts.len() < 4 {
        return (Vec::new(), Vec::new());
    }
    let cell = |line: &str, i: usize| {
        let to = starts.get(i + 1).copied().unwrap_or(usize::MAX);
        slice_columns(line, starts[i], to).trim().to_string()
    };
    let (mut items, mut skipped) = (Vec::new(), Vec::new());
    for line in &lines[dashes + 1..] {
        if line.trim().is_empty() {
            break;
        }
        let name = cell(line, 0);
        let id = cell(line, 1);
        let available = cell(line, 3);
        // Rodapé ("42 atualizações disponíveis.") não chega às colunas de versão.
        if name.is_empty() || available.is_empty() {
            continue;
        }
        let name = name.trim_end_matches('…').trim().to_string();
        if id.is_empty() || id.contains('…') || !valid_id(&id) {
            skipped.push(name);
            continue;
        }
        let version = cell(line, 2);
        items.push(Item {
            id,
            name,
            version: (!version.is_empty()).then_some(version),
            available,
            source: if starts.len() > 4 {
                Some(cell(line, 4)).filter(|s| !s.is_empty())
            } else {
                None
            },
        });
    }
    (items, skipped)
}

/* ------------------------------ Rodar o winget ------------------------------ */

struct WingetOut {
    code: i32,
    missing: bool,
    timed_out: bool,
    stdout: String,
}

/**
 * O winget (ou, só em teste, o programa de `WINCARE_TEST_WINGET`, que quem
 * abre o exe define; a tela não tem como mudar).
 */
fn winget_program() -> PathBuf {
    std::env::var_os("WINCARE_TEST_WINGET")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("winget"))
}

fn run_winget(args: &[&str], timeout: Duration) -> WingetOut {
    use std::os::windows::process::CommandExt;
    let spawned = Command::new(winget_program())
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
    let mut child = match spawned {
        Ok(c) => c,
        Err(e) => {
            return WingetOut {
                code: -1,
                missing: e.kind() == std::io::ErrorKind::NotFound,
                timed_out: false,
                stdout: String::new(),
            }
        }
    };
    let mut pipe = child.stdout.take();
    let reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(p) = pipe.as_mut() {
            let _ = p.read_to_end(&mut buf);
        }
        buf
    });
    let started = Instant::now();
    let (code, timed_out) = loop {
        match child.try_wait() {
            Ok(Some(status)) => break (status.code().unwrap_or(-1), false),
            Ok(None) if started.elapsed() > timeout => {
                let _ = child.kill();
                let _ = child.wait();
                break (-1, true);
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(200)),
            Err(_) => break (-1, false),
        }
    };
    let bytes = reader.join().unwrap_or_default();
    WingetOut {
        code,
        missing: false,
        timed_out,
        stdout: String::from_utf8_lossy(&bytes).into_owned(),
    }
}

/*
 * Códigos de saída do winget que valem mensagem própria (HRESULTs 0x8A15xxxx,
 * tabela oficial do winget-cli). Mesmos textos do Electron.
 */
const WINGET_CODES: &[(u32, &str)] = &[
    (
        0x8a150008,
        "Não foi possível baixar o instalador. Confira a internet e tente de novo.",
    ),
    (
        0x8a150011,
        "O instalador baixado não confere com o que o winget esperava e foi descartado por segurança. Tente de novo mais tarde.",
    ),
    (0x8a150019, "Precisa de permissão de administrador."),
    (
        0x8a15002b,
        "O winget não achou uma atualização que sirva para este PC. O programa pode já estar na versão mais nova.",
    ),
    (
        0x8a150056,
        "Este instalador não roda como administrador. Abra o WinCare sem “Executar como administrador” e tente de novo.",
    ),
    (0x8a150101, "O programa está aberto. Feche-o e tente de novo."),
    (
        0x8a150102,
        "Outra instalação está em andamento. Tente de novo quando ela terminar.",
    ),
    (
        0x8a150103,
        "Um arquivo do programa está em uso. Feche o programa e tente de novo.",
    ),
    (0x8a150105, "Falta espaço em disco para a atualização."),
    (
        0x8a150107,
        "A atualização precisa de internet. Conecte-se e tente de novo.",
    ),
    (0x8a150109, "Reinicie o PC para concluir a atualização."),
    (0x8a15010a, "Reinicie o PC e tente de novo."),
    (0x8a15010b, "O PC vai reiniciar para concluir a atualização."),
    (0x8a15010c, "A atualização foi cancelada."),
    (
        0x8a15010e,
        "Já existe uma versão mais nova deste programa instalada.",
    ),
    (
        0x8a15010f,
        "As políticas da organização bloqueiam esta instalação.",
    ),
    (
        0x8a150111,
        "Outro programa está usando este. Feche-o e tente de novo.",
    ),
];

/** O programa foi atualizado; só falta reiniciar (o winget não sai com 0). */
fn done_needs_restart(code: i32) -> bool {
    matches!(code as u32, 0x8a150109 | 0x8a15010b)
}

pub fn describe_code(code: i32) -> String {
    match WINGET_CODES.iter().find(|(c, _)| *c == code as u32) {
        Some((_, text)) => t(text),
        None => {
            let v = if code < 0 {
                format!("0x{:08X}", code as u32)
            } else {
                code.to_string()
            };
            tf("O winget terminou com o código {v}.", &[("v", v)])
        }
    }
}

/* ------------------------------ Estado ------------------------------ */

#[derive(Clone)]
struct Ignored {
    name: String,
    /** "version": só a versão oferecida agora; "all": todas. */
    mode: &'static str,
    version: Option<String>,
    at: u64,
}

#[derive(Clone)]
struct QueueResult {
    item: Item,
    status: &'static str,
    message: Option<String>,
    restart: bool,
}

#[derive(Default)]
struct State {
    data_dir: Option<PathBuf>,
    ignored: BTreeMap<String, Ignored>,
    parsed: Vec<Item>,
    skipped: Vec<String>,
    listed_at: u64,
    /** Ids que podem ser atualizados (a última lista sem os ignorados). */
    known: Vec<Item>,
    busy: bool,
    pending: Vec<Item>,
    current: Option<Item>,
    results: Vec<QueueResult>,
    started_at: u64,
    finished_at: u64,
}

static STATE: Mutex<Option<State>> = Mutex::new(None);

/** O que a fila avisa: mudança (tela), programa concluído (histórico), fim (notificação). */
pub struct Hooks {
    pub on_change: Box<dyn Fn(Value) + Send + Sync>,
    pub on_item_done: Box<dyn Fn(&Value) + Send + Sync>,
    pub on_finished: Box<dyn Fn(&Value) + Send + Sync>,
}

static HOOKS: Mutex<Option<Hooks>> = Mutex::new(None);

fn with_state<T>(f: impl FnOnce(&mut State) -> T) -> T {
    let mut guard = STATE.lock().unwrap();
    f(guard.get_or_insert_with(State::default))
}

fn ignored_file(dir: &Path) -> PathBuf {
    dir.join("program-updates-ignored.json")
}

/** Lê os ignorados salvos (valem depois de reiniciar) e liga os avisos da fila. */
pub fn init(data_dir: &Path, hooks: Hooks) {
    let raw: Value = std::fs::read(ignored_file(data_dir))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or(Value::Null);
    let mut ignored = BTreeMap::new();
    for (id, entry) in raw["items"].as_object().into_iter().flatten() {
        let mode = match entry["mode"].as_str() {
            Some("version") => "version",
            Some("all") => "all",
            _ => continue,
        };
        if !valid_id(id) {
            continue;
        }
        let text = |v: &Value, max: usize| -> String {
            v.as_str().unwrap_or("").chars().take(max).collect()
        };
        ignored.insert(
            id.clone(),
            Ignored {
                name: match text(&entry["name"], 200) {
                    n if n.is_empty() => id.clone(),
                    n => n,
                },
                mode,
                version: (mode == "version").then(|| text(&entry["version"], 80)),
                at: entry["at"].as_u64().unwrap_or(0),
            },
        );
    }
    with_state(|s| {
        s.data_dir = Some(data_dir.to_path_buf());
        s.ignored = ignored;
    });
    *HOOKS.lock().unwrap() = Some(hooks);
}

fn save_ignored(s: &State) {
    let Some(dir) = &s.data_dir else { return };
    let items: serde_json::Map<String, Value> = s
        .ignored
        .iter()
        .map(|(id, r)| {
            (
                id.clone(),
                json!({ "name": r.name, "mode": r.mode, "version": r.version, "at": r.at }),
            )
        })
        .collect();
    crate::history::write_atomic(
        &ignored_file(dir),
        &json!({ "version": 1, "items": items }).to_string(),
    );
}

fn is_ignored(s: &State, item: &Item) -> bool {
    s.ignored
        .get(&item.id)
        .is_some_and(|r| r.mode == "all" || r.version.as_deref() == Some(item.available.as_str()))
}

/** A última lista com os ignorados aplicados (e o que está escondido). */
fn current_list(s: &mut State) -> Value {
    // Versão ignorada que já tem uma mais nova: a regra não vale mais.
    let stale: Vec<String> = s
        .parsed
        .iter()
        .filter(|i| {
            s.ignored.get(&i.id).is_some_and(|r| {
                r.mode == "version" && r.version.as_deref() != Some(i.available.as_str())
            })
        })
        .map(|i| i.id.clone())
        .collect();
    if !stale.is_empty() {
        for id in &stale {
            s.ignored.remove(id);
        }
        save_ignored(s);
    }
    let items: Vec<Item> = s
        .parsed
        .iter()
        .filter(|i| !is_ignored(s, i))
        .cloned()
        .collect();
    s.known = items.clone();
    let mut ignored: Vec<Value> = s
        .ignored
        .iter()
        .map(|(id, r)| {
            json!({
                "id": id,
                "name": r.name,
                "mode": r.mode,
                "version": r.version,
                "available": s.parsed.iter().find(|i| &i.id == id).map(|i| i.available.clone()),
            })
        })
        .collect();
    ignored.sort_by_key(|v| v["name"].as_str().unwrap_or("").to_lowercase());
    json!({
        "items": items.iter().map(Item::to_json).collect::<Vec<_>>(),
        "ignored": ignored,
        "skipped": s.skipped.len(),
        "skippedNames": s.skipped.iter().take(20).collect::<Vec<_>>(),
        "at": s.listed_at,
    })
}

fn merge(mut base: Value, extra: Value) -> Value {
    if let (Some(b), Some(e)) = (base.as_object_mut(), extra.as_object()) {
        for (k, v) in e {
            b.insert(k.clone(), v.clone());
        }
    }
    base
}

/** Programas com atualização (`programUpdates`). */
pub fn list() -> Value {
    // Com a fila rodando, não roda outro winget ao mesmo tempo: devolve a última lista.
    if with_state(|s| s.busy) {
        return with_state(|s| merge(json!({ "ok": true, "busy": true }), current_list(s)));
    }
    let out = run_winget(
        &[
            "upgrade",
            "--accept-source-agreements",
            "--disable-interactivity",
        ],
        LIST_TIMEOUT,
    );
    if out.missing {
        return json!({ "ok": false, "reason": "no-winget", "items": [] });
    }
    let (items, skipped) = parse_table(&out.stdout);
    if items.is_empty() && skipped.is_empty() && out.code != 0 {
        return json!({ "ok": false, "reason": "winget-failed", "items": [] });
    }
    with_state(|s| {
        s.parsed = items;
        s.skipped = skipped;
        s.listed_at = now_ms();
        merge(json!({ "ok": true }), current_list(s))
    })
}

/** Ignora a versão oferecida agora ("version") ou todas ("all"). */
pub fn ignore(id: &str, mode: &str) -> Value {
    let (out, queue_changed) = with_state(|s| {
        let item = s.parsed.iter().find(|i| i.id == id).cloned();
        let mode = match mode {
            "all" => Some("all"),
            "version" => Some("version"),
            _ => None,
        };
        let (Some(item), Some(mode)) = (item, mode) else {
            return (
                merge(
                    json!({ "ok": false, "reason": "unknown-id" }),
                    current_list(s),
                ),
                false,
            );
        };
        if s.current.as_ref().is_some_and(|c| c.id == item.id) {
            return (
                merge(
                    json!({ "ok": false, "reason": "updating" }),
                    current_list(s),
                ),
                false,
            );
        }
        s.ignored.insert(
            item.id.clone(),
            Ignored {
                name: item.name.clone(),
                mode,
                version: (mode == "version").then(|| item.available.clone()),
                at: now_ms(),
            },
        );
        save_ignored(s);
        // Se estava na fila, sai dela.
        let before = s.pending.len();
        s.pending.retain(|p| p.id != item.id);
        let changed = s.pending.len() != before;
        (merge(json!({ "ok": true }), current_list(s)), changed)
    });
    if queue_changed {
        changed();
    }
    out
}

/** Volta a mostrar um programa ignorado. */
pub fn restore(id: &str) -> Value {
    with_state(|s| {
        if s.ignored.remove(id).is_none() {
            return merge(
                json!({ "ok": false, "reason": "unknown-id" }),
                current_list(s),
            );
        }
        save_ignored(s);
        merge(json!({ "ok": true }), current_list(s))
    })
}

/* ------------------------------ Fila ------------------------------ */

/** Resumo do lote: "5 atualizados, 1 falhou" + o motivo de cada falha. */
fn summarize(results: &[QueueResult]) -> Value {
    let count = |status: &str| results.iter().filter(|r| r.status == status).count() as u64;
    let (updated, failed, cancelled) = (count("updated"), count("failed"), count("cancelled"));
    let mut parts = Vec::new();
    if updated > 0 {
        parts.push(tn(updated, "{n} atualizado", "{n} atualizados"));
    }
    if failed > 0 {
        parts.push(tn(failed, "{n} falhou", "{n} falharam"));
    }
    if cancelled > 0 {
        parts.push(tn(cancelled, "{n} cancelado", "{n} cancelados"));
    }
    let failures: Vec<Value> = results
        .iter()
        .filter(|r| r.status == "failed")
        .map(|r| json!({ "id": r.item.id, "name": r.item.name, "message": r.message }))
        .collect();
    let restart = results.iter().any(|r| r.status == "updated" && r.restart);
    let title = if parts.is_empty() {
        t("Nada foi atualizado")
    } else {
        parts.join(", ")
    };
    let mut lines = vec![title.clone()];
    lines.extend(
        results
            .iter()
            .filter(|r| r.status == "failed")
            .map(|r| format!("{}: {}", r.item.name, r.message.clone().unwrap_or_default())),
    );
    if restart {
        lines.push(t("Reinicie o PC para concluir algumas atualizações."));
    }
    json!({
        "updated": updated,
        "failed": failed,
        "cancelled": cancelled,
        "restartRequired": restart,
        "title": title,
        "text": lines.join("\n"),
        "failures": failures,
    })
}

fn queue_state_of(s: &State) -> Value {
    let running = s.current.is_some() || !s.pending.is_empty();
    let finished = !running && !s.results.is_empty();
    json!({
        "running": running,
        "current": s.current.as_ref().map(Item::public),
        "pending": s.pending.iter().map(Item::public).collect::<Vec<_>>(),
        "results": s.results.iter().map(|r| merge(r.item.public(), json!({
            "status": r.status,
            "message": r.message,
            "restartRequired": r.restart,
        }))).collect::<Vec<_>>(),
        "total": s.results.len() + s.pending.len() + usize::from(s.current.is_some()),
        "startedAt": (s.started_at > 0).then_some(s.started_at),
        "finishedAt": finished.then_some(s.finished_at),
        "summary": if finished { summarize(&s.results) } else { Value::Null },
    })
}

pub fn queue_state() -> Value {
    with_state(|s| queue_state_of(s))
}

fn changed() {
    let state = queue_state();
    if let Some(h) = HOOKS.lock().unwrap().as_ref() {
        (h.on_change)(state);
    }
}

/** Roda o winget para um programa da lista (argumentos fixos; o id vem da lista). */
fn upgrade_one(item: &Item) -> Value {
    let out = run_winget(
        &[
            "upgrade",
            "--id",
            &item.id,
            "--exact",
            "--silent",
            "--accept-package-agreements",
            "--accept-source-agreements",
            "--disable-interactivity",
        ],
        UPGRADE_TIMEOUT,
    );
    if out.code == 0 || done_needs_restart(out.code) {
        with_state(|s| {
            s.known.retain(|i| i.id != item.id);
            s.parsed.retain(|i| i.id != item.id);
        });
        let mut v =
            json!({ "ok": true, "id": item.id, "name": item.name, "version": item.available });
        if out.code != 0 {
            v["restartRequired"] = json!(true);
            v["message"] = json!(describe_code(out.code));
        }
        return v;
    }
    json!({
        "ok": false,
        "id": item.id,
        "name": item.name,
        "reason": if out.timed_out { "timeout" } else { "winget-failed" },
        "code": out.code,
        "message": if out.timed_out {
            t("A atualização passou de 20 minutos e foi interrompida.")
        } else {
            describe_code(out.code)
        },
    })
}

fn run_queue() {
    loop {
        let next = with_state(|s| {
            if s.pending.is_empty() {
                None
            } else {
                let item = s.pending.remove(0);
                s.current = Some(item.clone());
                Some(item)
            }
        });
        let Some(item) = next else { break };
        changed();
        let out = upgrade_one(&item);
        with_state(|s| {
            s.results.push(QueueResult {
                item: item.clone(),
                status: if out["ok"] == true {
                    "updated"
                } else {
                    "failed"
                },
                message: out["message"].as_str().map(str::to_string),
                restart: out["restartRequired"] == true,
            });
            s.current = None;
        });
        if let Some(h) = HOOKS.lock().unwrap().as_ref() {
            (h.on_item_done)(&out);
        }
    }
    with_state(|s| {
        s.busy = false;
        s.current = None;
        s.finished_at = now_ms();
    });
    changed();
    let state = queue_state();
    if let Some(h) = HOOKS.lock().unwrap().as_ref() {
        (h.on_finished)(&state);
    }
}

/**
 * Põe programas na fila. Só ids da última lista do winget; os outros voltam
 * em `rejected`. Repetidos são ignorados.
 */
pub fn enqueue(ids: &[String]) -> Value {
    let (rejected, start) = with_state(|s| {
        if s.current.is_none() && s.pending.is_empty() {
            // Lote novo: o resumo anterior sai.
            s.results.clear();
            s.started_at = now_ms();
            s.finished_at = 0;
        }
        let mut taken: Vec<String> = s.pending.iter().map(|p| p.id.clone()).collect();
        taken.extend(s.current.iter().map(|c| c.id.clone()));
        taken.extend(
            s.results
                .iter()
                .filter(|r| r.status != "cancelled")
                .map(|r| r.item.id.clone()),
        );
        let mut rejected = Vec::new();
        for id in ids {
            let Some(item) = s.known.iter().find(|i| &i.id == id).cloned() else {
                rejected.push(id.chars().take(140).collect::<String>());
                continue;
            };
            if taken.contains(id) {
                continue;
            }
            taken.push(id.clone());
            s.pending.push(item);
        }
        let start = !s.busy && !s.pending.is_empty();
        if start {
            s.busy = true;
        }
        (rejected, start)
    });
    changed();
    if start {
        std::thread::spawn(run_queue);
    }
    let mut out = merge(
        json!({ "ok": rejected.is_empty(), "rejected": rejected }),
        queue_state(),
    );
    if !rejected.is_empty() {
        out["message"] = json!(t("Atualize a lista e tente de novo."));
    }
    out
}

/** Cancela os que ainda esperam; o que está instalando agora termina. */
pub fn cancel() -> Value {
    let cancelled = with_state(|s| {
        let pending: Vec<Item> = std::mem::take(&mut s.pending);
        for item in &pending {
            s.results.push(QueueResult {
                item: item.clone(),
                status: "cancelled",
                message: None,
                restart: false,
            });
        }
        if s.current.is_none() {
            s.finished_at = now_ms();
        }
        pending.len()
    });
    changed();
    merge(json!({ "ok": true, "cancelled": cancelled }), queue_state())
}

/** A tela fechou o resumo do último lote. */
pub fn dismiss() -> Value {
    with_state(|s| {
        if s.current.is_none() && s.pending.is_empty() {
            s.results.clear();
            s.started_at = 0;
            s.finished_at = 0;
        }
    });
    changed();
    queue_state()
}

/** O que o programa atualizado (ou não) deixa no Histórico. */
pub fn history_event(out: &Value) -> Option<Value> {
    let name = out["name"].as_str().filter(|n| !n.is_empty())?;
    if matches!(out["reason"].as_str(), Some("unknown-id" | "busy")) {
        return None;
    }
    let ok = out["ok"] == true;
    let detail = if ok {
        let parts: Vec<String> = [
            out["version"]
                .as_str()
                .map(|v| tf("Versão {version}", &[("version", v.to_string())])),
            (out["restartRequired"] == true)
                .then(|| out["message"].as_str().unwrap_or("").to_string()),
        ]
        .into_iter()
        .flatten()
        .filter(|s| !s.is_empty())
        .collect();
        (!parts.is_empty()).then(|| parts.join(". "))
    } else {
        out["message"].as_str().map(str::to_string)
    };
    Some(json!({
        "kind": "optimize",
        "action": "program-update",
        "title": if ok {
            tf("{name} atualizado", &[("name", name.to_string())])
        } else {
            tf("{name} não foi atualizado", &[("name", name.to_string())])
        },
        "subject": name,
        "detail": detail,
        "ok": ok,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    const TABLE: &str = "   - \r   \\ \rNome                    ID                     Versão   Disponível  Origem\r\n-----------------------------------------------------------------------------\r\nGoogle Chrome           Google.Chrome          120.0    121.0       winget\r\n微信 WeChat             Tencent.WeChat         3.9      3.9.8       winget\r\nCafe\u{301} Tool               Cafe.Tool              1.0      1.1         winget\r\nPrograma muito comprid… Programa.Muito.Compri… 1.0      2.0         winget\r\nSem versão              Sem.Versao             < 1.0    2.0         winget\r\n2 atualizações disponíveis.\r\n\r\nOs pacotes a seguir têm um pino:\r\n";

    #[test]
    fn le_a_tabela_do_winget() {
        // 微信 ocupa 4 colunas na tela, mas só 2 caracteres; o acento combinado, 0.
        let (items, skipped) = parse_table(TABLE);
        let ids: Vec<&str> = items.iter().map(|i| i.id.as_str()).collect();
        assert_eq!(
            ids,
            ["Google.Chrome", "Tencent.WeChat", "Cafe.Tool", "Sem.Versao"]
        );
        assert_eq!(items[0].version.as_deref(), Some("120.0"));
        assert_eq!(items[0].available, "121.0");
        assert_eq!(items[0].source.as_deref(), Some("winget"));
        assert_eq!(items[1].name, "微信 WeChat");
        assert_eq!(items[1].available, "3.9.8");
        assert_eq!(items[2].name, "Cafe\u{301} Tool");
        assert_eq!(items[3].version.as_deref(), Some("< 1.0"));
        assert_eq!(skipped, ["Programa muito comprid"]);
        assert_eq!(parse_table("nada aqui"), (vec![], vec![]));
    }

    #[test]
    fn ids_e_codigos() {
        assert!(valid_id("Google.Chrome"));
        assert!(valid_id("Notepad++.Notepad++"));
        assert!(!valid_id("--force"));
        assert!(!valid_id("a b"));
        assert!(!valid_id("x&calc"));
        assert_eq!(
            describe_code(0x8a150101_u32 as i32),
            "O programa está aberto. Feche-o e tente de novo."
        );
        assert_eq!(
            describe_code(0x8a15ffff_u32 as i32),
            "O winget terminou com o código 0x8A15FFFF."
        );
        assert_eq!(describe_code(5), "O winget terminou com o código 5.");
        assert!(done_needs_restart(0x8a150109_u32 as i32));
    }

    #[test]
    fn resumo_e_historico() {
        let item = |id: &str| Item {
            id: id.into(),
            name: id.into(),
            version: None,
            available: "2".into(),
            source: None,
        };
        let r = |id: &str, status: &'static str, restart: bool| QueueResult {
            item: item(id),
            status,
            message: (status == "failed").then(|| "aberto".to_string()),
            restart,
        };
        let s = summarize(&[
            r("A", "updated", true),
            r("B", "failed", false),
            r("C", "cancelled", false),
        ]);
        assert_eq!(s["title"], "1 atualizado, 1 falhou, 1 cancelado");
        assert_eq!(s["restartRequired"], true);
        assert!(s["text"].as_str().unwrap().contains("B: aberto"));
        let ok = history_event(&json!({ "ok": true, "name": "Chrome", "version": "121" })).unwrap();
        assert_eq!(
            (ok["title"].as_str(), ok["detail"].as_str()),
            (Some("Chrome atualizado"), Some("Versão 121"))
        );
        let failed =
            history_event(&json!({ "ok": false, "name": "Chrome", "message": "aberto" })).unwrap();
        assert_eq!(failed["ok"], false);
        assert!(history_event(&json!({ "ok": false, "name": "X", "reason": "busy" })).is_none());
    }
}
