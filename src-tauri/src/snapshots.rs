// Análises salvas da tela Disco ("o que cresceu desde a última vez"), como a
// parte de análises de storage-explorer.cjs (Electron) e compareSnapshots de
// file-rules.cjs. (Electron) Mesmo formato de arquivo do Electron:
// <dados>/disk-snapshots/<createdAt>.json com { id, root, label, createdAt,
// totalBytes, fileCount, entries: { caminho: bytes } }.
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::forgotten::now_ms;
use crate::i18n::t;
use crate::storage;

const MAX_SNAPSHOTS: usize = 30;
const DIFF_LIMIT: usize = 15;
const DIFF_MIN_DELTA: i64 = 50 * 1024 * 1024;

fn dir(data_dir: &Path) -> PathBuf {
    data_dir.join("disk-snapshots")
}

/** Id = data em ms (10 a 16 dígitos): nada de caminho vindo da tela. */
fn valid_id(id: &str) -> bool {
    (10..=16).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit())
}

fn read(data_dir: &Path, id: &str) -> Option<Value> {
    if !valid_id(id) {
        return None;
    }
    let bytes = fs::read(dir(data_dir).join(format!("{id}.json"))).ok()?;
    serde_json::from_slice::<Value>(&bytes)
        .ok()
        .filter(|v| v.is_object())
}

fn meta(snapshot: &Value) -> Value {
    let mut out = snapshot.clone();
    if let Some(obj) = out.as_object_mut() {
        obj.remove("entries");
    }
    out
}

fn all(data_dir: &Path) -> Vec<Value> {
    let mut items: Vec<Value> = fs::read_dir(dir(data_dir))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            read(data_dir, name.strip_suffix(".json")?)
        })
        .map(|s| meta(&s))
        .collect();
    items.sort_by_key(|s| std::cmp::Reverse(s["createdAt"].as_u64().unwrap_or(0)));
    items
}

pub fn list(data_dir: &Path) -> Value {
    json!({ "ok": true, "items": all(data_dir) })
}

pub fn save(data_dir: &Path) -> Value {
    let Some(mut snapshot) = storage::current_snapshot() else {
        return json!({ "ok": false, "reason": t("Nenhuma análise concluída para salvar.") });
    };
    let created = now_ms();
    snapshot["id"] = json!(created.to_string());
    snapshot["createdAt"] = json!(created);
    let folder = dir(data_dir);
    let written = fs::create_dir_all(&folder)
        .and_then(|_| fs::write(folder.join(format!("{created}.json")), snapshot.to_string()));
    if let Err(e) = written {
        return json!({ "ok": false, "reason": e.to_string() });
    }
    for old in all(data_dir).iter().skip(MAX_SNAPSHOTS) {
        if let Some(id) = old["id"].as_str().filter(|id| valid_id(id)) {
            let _ = fs::remove_file(folder.join(format!("{id}.json")));
        }
    }
    json!({ "ok": true, "snapshot": meta(&snapshot) })
}

pub fn delete(data_dir: &Path, id: &str) -> Value {
    if read(data_dir, id).is_none() {
        return json!({ "ok": false, "reason": t("Análise não encontrada.") });
    }
    match fs::remove_file(dir(data_dir).join(format!("{id}.json"))) {
        Ok(()) => json!({ "ok": true }),
        Err(e) => json!({ "ok": false, "reason": e.to_string() }),
    }
}

fn is_inside(child: &str, parent: &str) -> bool {
    child == parent
        || child.starts_with(&if parent.ends_with('\\') {
            parent.to_string()
        } else {
            format!("{parent}\\")
        })
}

/**
 * Pastas que mais cresceram e mais diminuíram entre duas análises, sem
 * repetir pai e filho com a mesma variação (fica o caminho mais fundo).
 */
pub fn diff(before: &Map<String, Value>, after: &Map<String, Value>) -> (Vec<Value>, Vec<Value>) {
    let mut keys: Vec<&String> = before.keys().chain(after.keys()).collect();
    keys.sort();
    keys.dedup();
    let size =
        |m: &Map<String, Value>, k: &str| m.get(k).and_then(Value::as_f64).unwrap_or(0.0) as i64;
    let rows: Vec<(String, i64, i64, i64)> = keys
        .into_iter()
        .map(|k| {
            let (a, b) = (size(before, k), size(after, k));
            (k.clone(), a, b, b - a)
        })
        .filter(|r| r.3.abs() >= DIFF_MIN_DELTA)
        .collect();
    let pruned: Vec<&(String, i64, i64, i64)> = rows
        .iter()
        .filter(|row| {
            !rows.iter().any(|other| {
                !std::ptr::eq(*row, other)
                    && is_inside(&other.0.to_lowercase(), &row.0.to_lowercase())
                    && other.3.signum() == row.3.signum()
                    && other.3.abs() as f64 >= row.3.abs() as f64 * 0.9
            })
        })
        .collect();
    let to_json = |r: &&(String, i64, i64, i64)| json!({ "path": r.0, "before": r.1, "after": r.2, "delta": r.3 });
    let mut grew: Vec<_> = pruned.iter().filter(|r| r.3 > 0).collect();
    grew.sort_by_key(|r| std::cmp::Reverse(r.3));
    let mut shrank: Vec<_> = pruned.iter().filter(|r| r.3 < 0).collect();
    shrank.sort_by_key(|r| r.3);
    (
        grew.into_iter().take(DIFF_LIMIT).map(&to_json).collect(),
        shrank.into_iter().take(DIFF_LIMIT).map(&to_json).collect(),
    )
}

/** Compara duas análises salvas, ou uma salva com a atual (`b: "current"`). */
pub fn compare(data_dir: &Path, a: &str, b: &str) -> Value {
    let Some(mut before) = read(data_dir, a) else {
        return json!({ "ok": false, "reason": t("Escolha uma análise salva.") });
    };
    let after = if b == "current" {
        match storage::current_snapshot() {
            Some(mut s) => {
                s["id"] = json!("current");
                s
            }
            None => {
                return json!({ "ok": false, "reason": t("Faça uma análise nova para comparar.") })
            }
        }
    } else {
        match read(data_dir, b) {
            Some(s) => s,
            None => return json!({ "ok": false, "reason": t("Escolha a segunda análise.") }),
        }
    };
    let mut after = after;
    let created = |s: &Value| s["createdAt"].as_u64().unwrap_or(0);
    if created(&before) > created(&after) {
        std::mem::swap(&mut before, &mut after);
    }
    let empty = Map::new();
    let (grew, shrank) = diff(
        before["entries"].as_object().unwrap_or(&empty),
        after["entries"].as_object().unwrap_or(&empty),
    );
    let root = |s: &Value| s["root"].as_str().unwrap_or("").to_lowercase();
    let total = |s: &Value| s["totalBytes"].as_f64().unwrap_or(0.0) as i64;
    json!({
        "ok": true,
        "sameRoot": root(&before) == root(&after),
        "deltaBytes": total(&after) - total(&before),
        "before": meta(&before),
        "after": meta(&after),
        "grew": grew,
        "shrank": shrank,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diferenca_fica_com_a_pasta_mais_funda() {
        const MB: i64 = 1024 * 1024;
        let before = json!({ "C:\\": 1000 * MB, "C:\\Users": 500 * MB, "C:\\Users\\x\\Videos": 100 * MB, "C:\\Jogos": 300 * MB });
        let after = json!({ "C:\\": 1300 * MB, "C:\\Users": 800 * MB, "C:\\Users\\x\\Videos": 400 * MB, "C:\\Jogos": 200 * MB });
        let (grew, shrank) = diff(before.as_object().unwrap(), after.as_object().unwrap());
        let paths: Vec<&str> = grew.iter().map(|r| r["path"].as_str().unwrap()).collect();
        assert_eq!(paths, ["C:\\Users\\x\\Videos"]);
        assert_eq!(shrank[0]["path"], "C:\\Jogos");
        assert_eq!(shrank[0]["delta"], -100 * MB);
    }

    #[test]
    fn id_so_numero() {
        assert!(valid_id("1733700000000"));
        assert!(!valid_id("..\\..\\x"));
        assert!(!valid_id("123"));
    }
}
