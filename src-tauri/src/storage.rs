// Explorador de armazenamento da tela Disco, como storage-explorer.cjs (Electron)
// e disk-scan-worker.cjs (Electron): mapa do disco (unidade inteira ou pasta
// escolhida), busca por filtros, dono do arquivo, duplicados por conteúdo e
// fotos parecidas.
//
// Segurança igual à do Electron: a tela só manda ids gerados aqui (pasta
// "s…-d…", arquivo "s…-f…", esquecido "g…") e escolhas de lista. Caminho nunca
// vem da tela; a pasta personalizada vem da janela "Selecionar pasta" aberta
// por este processo. Remover = Lixeira, e só fora das pastas do Windows e de
// programas (forgotten::is_user_deletable).
//
// A varredura roda numa thread; a tela consulta o andamento.
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::Instant;

use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use crate::forgotten::{self, category_of, is_user_deletable, modified_ms, now_ms};
use crate::i18n::{t, tf};
use crate::winshell;

const NONE: u32 = u32::MAX;
const MAX_CHILDREN: usize = 60;
const MAX_FIND_RESULTS: usize = 300;
const MAX_INDEXED_FILES: usize = 300_000;
const MAX_PHOTOS: usize = 4000;
const PARTIAL_BYTES: u64 = 64 * 1024;
const PROGRESS_MS: u128 = 250;
const DAY_MS: u64 = 24 * 60 * 60 * 1000;
const MB: u64 = 1024 * 1024;
const SNAPSHOT_DEPTH: usize = 4;
const SNAPSHOT_MIN_BYTES: u64 = 20 * MB;
/** Até 6 de 64 bits diferentes: mesma foto reeditada, redimensionada ou em sequência. */
const SIMILAR_MAX_DISTANCE: u32 = 6;

/* ------------------------------ Regras ------------------------------ */

const PHOTO_EXTS: &[&str] = &["jpg", "jpeg", "png", "bmp", "webp", "gif"];
const CATEGORY_IDS: &[&str] = &[
    "all",
    "video",
    "image",
    "audio",
    "document",
    "archive",
    "installer",
    "diskImage",
    "other",
];

fn is_photo(name: &str) -> bool {
    Path::new(name)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .is_some_and(|e| PHOTO_EXTS.contains(&e.as_str()))
}

/** Menores que 1 MB não entram no índice da busca (fotos a partir de 100 KB). */
fn should_index(name: &str, size: u64) -> bool {
    size >= MB || (size >= 100 * 1024 && is_photo(name))
}

/* ------------------------------ Estado ------------------------------ */

struct Dir {
    parent: u32,
    name: String,
    /** Bytes de tudo abaixo (depois de somar). */
    total: u64,
    /** Arquivos abaixo (depois de somar). */
    files: u64,
    /** Bytes dos arquivos direto nesta pasta. */
    direct: u64,
}

struct FileRec {
    dir: u32,
    name: String,
    size: u64,
    mtime: u64,
}

#[derive(Default)]
struct ScanData {
    dirs: Vec<Dir>,
    files: Vec<FileRec>,
    children: Vec<Vec<u32>>,
    files_by_dir: HashMap<u32, Vec<u32>>,
    removed: HashSet<u32>,
    skipped: u64,
    truncated: bool,
}

#[derive(Clone, Default)]
struct Progress {
    files: u64,
    dirs: u64,
    bytes: u64,
    current: String,
}

struct Scan {
    seq: u64,
    root: PathBuf,
    label: String,
    kind: &'static str,
    state: &'static str,
    started_at: u64,
    finished_at: u64,
    progress: Progress,
    error: Option<String>,
    data: Option<ScanData>,
    cancel: Arc<AtomicBool>,
}

struct DupJob {
    seq: u64,
    state: &'static str,
    progress: (u64, u64, u64),
    /** Grupos de índices de arquivo com o mesmo conteúdo. */
    groups: Vec<Vec<u32>>,
}

#[derive(Clone)]
struct PhotoHit {
    index: u32,
    hash: u64,
    thumbnail: String,
}

struct PhotoJob {
    seq: u64,
    state: &'static str,
    done: u64,
    total: u64,
    groups: Vec<Vec<PhotoHit>>,
}

struct State {
    seq: u64,
    scan: Option<Scan>,
    dup: Option<DupJob>,
    photos: Option<PhotoJob>,
}

static STATE: Mutex<State> = Mutex::new(State {
    seq: 0,
    scan: None,
    dup: None,
    photos: None,
});

fn lock() -> MutexGuard<'static, State> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

fn dir_id(seq: u64, i: u32) -> String {
    format!("s{seq}-d{i}")
}

fn file_id(seq: u64, i: u32) -> String {
    format!("s{seq}-f{i}")
}

/** "s3-d12" → ('d', 12) se for da análise atual (e existir). */
fn parse_id(scan: &Scan, id: &str) -> Option<(char, u32)> {
    let data = scan.data.as_ref()?;
    let (seq, rest) = id.strip_prefix('s')?.split_once('-')?;
    if seq.parse::<u64>().ok()? != scan.seq {
        return None;
    }
    let kind = rest.chars().next()?;
    let index: u32 = rest.get(1..)?.parse().ok()?;
    let ok = match kind {
        'd' => (index as usize) < data.dirs.len(),
        'f' => (index as usize) < data.files.len(),
        _ => false,
    };
    ok.then_some((kind, index))
}

fn dir_path(root: &Path, data: &ScanData, mut index: u32) -> PathBuf {
    let mut names = Vec::new();
    while index != 0 && index != NONE {
        let dir = &data.dirs[index as usize];
        names.push(dir.name.as_str());
        index = dir.parent;
    }
    let mut path = root.to_path_buf();
    for name in names.iter().rev() {
        path.push(name);
    }
    path
}

fn file_path(root: &Path, data: &ScanData, index: u32) -> PathBuf {
    let file = &data.files[index as usize];
    dir_path(root, data, file.dir).join(&file.name)
}

fn depth_of(data: &ScanData, mut index: u32) -> usize {
    let mut depth = 0;
    while index != 0 && index != NONE {
        depth += 1;
        index = data.dirs[index as usize].parent;
    }
    depth
}

/* ------------------------------ Unidades ------------------------------ */

/** Unidades com espaço medido: (letra, total, livre). */
pub fn drives() -> Vec<(char, u64, u64)> {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetLogicalDrives};
    // SAFETY: sem argumentos.
    let mask = unsafe { GetLogicalDrives() };
    let mut out = Vec::new();
    for (bit, letter) in ('C'..='Z').enumerate() {
        if mask & (1 << (bit + 2)) == 0 {
            continue;
        }
        let root: Vec<u16> = format!("{letter}:\\").encode_utf16().chain([0]).collect();
        let (mut free, mut total) = (0u64, 0u64);
        // SAFETY: caminho terminado em zero; saídas locais.
        let ok = unsafe {
            GetDiskFreeSpaceExW(
                PCWSTR(root.as_ptr()),
                Some(&mut free),
                Some(&mut total),
                None,
            )
        }
        .is_ok();
        if ok && total > 0 {
            out.push((letter, total, free));
        }
    }
    out
}

fn drives_json() -> Value {
    Value::Array(
        drives()
            .into_iter()
            .map(|(letter, total, free)| {
                json!({ "letter": letter.to_string(), "totalBytes": total, "freeBytes": free })
            })
            .collect(),
    )
}

/* ------------------------------ Varredura ------------------------------ */

/** Threads lendo pastas ao mesmo tempo (SSD/NVMe respondem bem a várias leituras). */
const WALK_THREADS: usize = 8;

/**
 * Percorre pastas em várias threads: `work(pasta)` lê uma pasta e devolve as
 * subpastas a visitar. Termina quando a fila esvazia e ninguém mais está lendo
 * (ou com `cancel`).
 */
pub fn parallel_dirs<T: Send>(
    start: Vec<T>,
    cancel: &AtomicBool,
    work: &(dyn Fn(T) -> Vec<T> + Sync),
) {
    let queue = Mutex::new((start, 0usize));
    let wake = Condvar::new();
    std::thread::scope(|scope| {
        for _ in 0..WALK_THREADS {
            scope.spawn(|| loop {
                let item = {
                    let mut q = queue.lock().unwrap_or_else(|e| e.into_inner());
                    loop {
                        if cancel.load(Ordering::Relaxed) {
                            wake.notify_all();
                            return;
                        }
                        if let Some(item) = q.0.pop() {
                            q.1 += 1;
                            break item;
                        }
                        if q.1 == 0 {
                            wake.notify_all();
                            return;
                        }
                        q = wake.wait(q).unwrap_or_else(|e| e.into_inner());
                    }
                };
                let more = work(item);
                let mut q = queue.lock().unwrap_or_else(|e| e.into_inner());
                q.1 -= 1;
                let finished = q.1 == 0 && q.0.is_empty() && more.is_empty();
                q.0.extend(more);
                if finished || !q.0.is_empty() {
                    wake.notify_all();
                }
            });
        }
    });
}

/** O que uma thread achou numa pasta (juntado à árvore de uma vez só). */
struct Listing {
    dirs: Vec<(String, PathBuf)>,
    files: Vec<(String, u64, u64)>,
    failed: u64,
}

fn list_dir(path: &Path) -> Option<Listing> {
    let entries = fs::read_dir(path).ok()?;
    let mut out = Listing {
        dirs: Vec::new(),
        files: Vec::new(),
        failed: 0,
    };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if kind.is_dir() {
            out.dirs.push((name, entry.path()));
        } else if kind.is_file() {
            match entry.metadata() {
                Ok(meta) => out.files.push((name, meta.len(), modified_ms(&meta))),
                Err(_) => out.failed += 1,
            }
        }
    }
    Some(out)
}

/** Árvore de pastas com tamanho total + índice dos arquivos grandes (sem seguir junções). */
fn walk(root: &Path, cancel: &AtomicBool, report: &(dyn Fn(Progress) + Sync)) -> ScanData {
    let mut data = ScanData::default();
    data.dirs.push(Dir {
        parent: NONE,
        name: root.to_string_lossy().into_owned(),
        total: 0,
        files: 0,
        direct: 0,
    });
    // (árvore, arquivos, bytes, último aviso de andamento)
    let shared = Mutex::new((data, 0u64, 0u64, Instant::now()));
    parallel_dirs(vec![(0u32, root.to_path_buf())], cancel, &|(
        index,
        path,
    ): (
        u32,
        PathBuf,
    )| {
        let listing = list_dir(&path);
        let mut guard = shared.lock().unwrap_or_else(|e| e.into_inner());
        let (data, file_count, bytes, last) = &mut *guard;
        let Some(listing) = listing else {
            data.skipped += 1;
            return Vec::new();
        };
        data.skipped += listing.failed;
        let mut next = Vec::with_capacity(listing.dirs.len());
        for (name, child) in listing.dirs {
            data.dirs.push(Dir {
                parent: index,
                name,
                total: 0,
                files: 0,
                direct: 0,
            });
            next.push(((data.dirs.len() - 1) as u32, child));
        }
        for (name, size, mtime) in listing.files {
            *file_count += 1;
            *bytes += size;
            let dir = &mut data.dirs[index as usize];
            dir.direct += size;
            dir.files += 1;
            if data.files.len() < MAX_INDEXED_FILES && should_index(&name, size) {
                data.files.push(FileRec {
                    dir: index,
                    name,
                    size,
                    mtime,
                });
            }
        }
        if last.elapsed().as_millis() >= PROGRESS_MS {
            *last = Instant::now();
            report(Progress {
                files: *file_count,
                dirs: data.dirs.len() as u64,
                bytes: *bytes,
                current: path.to_string_lossy().into_owned(),
            });
        }
        next
    });
    let (mut data, file_count, bytes, _) = shared.into_inner().unwrap_or_else(|e| e.into_inner());
    // Filhos sempre vêm depois do pai: somar de trás para frente fecha os totais.
    for dir in &mut data.dirs {
        dir.total = dir.direct;
    }
    for i in (1..data.dirs.len()).rev() {
        let (total, files, parent) = {
            let d = &data.dirs[i];
            (d.total, d.files, d.parent as usize)
        };
        data.dirs[parent].total += total;
        data.dirs[parent].files += files;
    }
    data.children = vec![Vec::new(); data.dirs.len()];
    for i in 1..data.dirs.len() {
        let parent = data.dirs[i].parent as usize;
        data.children[parent].push(i as u32);
    }
    for (i, file) in data.files.iter().enumerate() {
        data.files_by_dir
            .entry(file.dir)
            .or_default()
            .push(i as u32);
    }
    data.truncated = data.files.len() >= MAX_INDEXED_FILES;
    report(Progress {
        files: file_count,
        dirs: data.dirs.len() as u64,
        bytes,
        current: root.to_string_lossy().into_owned(),
    });
    data
}

fn public_scan(st: &State) -> Value {
    let Some(scan) = st.scan.as_ref() else {
        return json!({ "ok": true, "state": "idle", "drives": drives_json() });
    };
    let mut out = json!({
        "ok": true,
        "state": scan.state,
        "kind": scan.kind,
        "root": scan.root.to_string_lossy(),
        "label": scan.label,
        "startedAt": scan.started_at,
        "finishedAt": scan.finished_at,
        "progress": {
            "files": scan.progress.files,
            "dirs": scan.progress.dirs,
            "bytes": scan.progress.bytes,
            "current": scan.progress.current,
        },
        "error": scan.error,
        "drives": drives_json(),
    });
    if let (Some(data), "done") = (scan.data.as_ref(), scan.state) {
        let root = &data.dirs[0];
        out["rootId"] = json!(dir_id(scan.seq, 0));
        out["totalBytes"] = json!(root.total);
        out["fileCount"] = json!(root.files);
        out["dirCount"] = json!(data.dirs.len());
        out["skipped"] = json!(data.skipped);
        out["truncated"] = json!(data.truncated);
    }
    out
}

pub fn status() -> Value {
    public_scan(&lock())
}

/**
 * Começa a análise. `folder` vem da janela "Selecionar pasta" (aberta pelo
 * main.rs) e só é usada com target "folder".
 */
pub fn start_scan(target: &str, drive: &str, folder: Option<PathBuf>) -> Value {
    let (root, kind) = if target == "folder" {
        match folder {
            Some(f) => (f, "folder"),
            None => return json!({ "ok": false, "reason": "cancelled" }),
        }
    } else {
        let letter = drive.trim().to_uppercase();
        let valid = letter.len() == 1
            && drives()
                .iter()
                .any(|(l, _, _)| l.to_string() == letter && *l >= 'C');
        if !valid {
            return json!({ "ok": false, "reason": t("Unidade inválida.") });
        }
        (PathBuf::from(format!("{letter}:\\")), "drive")
    };
    let label = if kind == "drive" {
        tf(
            "Unidade {root}",
            &[("root", root.to_string_lossy()[..2].to_string())],
        )
    } else {
        root.file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| root.to_string_lossy().into_owned())
    };
    let cancel = Arc::new(AtomicBool::new(false));
    let seq = {
        let mut st = lock();
        if let Some(old) = &st.scan {
            old.cancel.store(true, Ordering::Relaxed);
        }
        st.dup = None;
        st.photos = None;
        st.seq += 1;
        st.scan = Some(Scan {
            seq: st.seq,
            root: root.clone(),
            label,
            kind,
            state: "scanning",
            started_at: now_ms(),
            finished_at: 0,
            progress: Progress {
                current: root.to_string_lossy().into_owned(),
                ..Default::default()
            },
            error: None,
            data: None,
            cancel: cancel.clone(),
        });
        st.seq
    };
    let spawned = std::thread::Builder::new()
        .name("wincare-disk-scan".into())
        .spawn(move || {
            let data = walk(&root, &cancel, &|p| {
                if let Some(s) = lock().scan.as_mut().filter(|s| s.seq == seq) {
                    s.progress = p;
                }
            });
            if cancel.load(Ordering::Relaxed) {
                return;
            }
            if let Some(s) = lock().scan.as_mut().filter(|s| s.seq == seq) {
                s.data = Some(data);
                s.state = "done";
                s.finished_at = now_ms();
            }
        });
    if let Err(e) = spawned {
        if let Some(s) = lock().scan.as_mut() {
            s.state = "error";
            s.error = Some(e.to_string());
        }
    }
    public_scan(&lock())
}

pub fn cancel_scan() -> Value {
    if let Some(scan) = lock().scan.as_mut() {
        scan.cancel.store(true, Ordering::Relaxed);
        if scan.state == "scanning" {
            scan.state = "cancelled";
        }
    }
    json!({ "ok": true })
}

/* ------------------------------ Árvore ------------------------------ */

fn no_scan() -> Value {
    json!({ "ok": false, "reason": t("Nenhuma análise concluída.") })
}

pub fn children(id: Option<&str>) -> Value {
    let st = lock();
    let Some(scan) = st.scan.as_ref() else {
        return no_scan();
    };
    let Some(data) = scan.data.as_ref() else {
        return no_scan();
    };
    let index = match id.filter(|s| !s.is_empty()) {
        None => 0,
        Some(id) => match parse_id(scan, id) {
            Some(('d', i)) => i,
            _ => return json!({ "ok": false, "reason": t("Pasta não encontrada.") }),
        },
    };
    let mut breadcrumb = Vec::new();
    let mut i = index;
    loop {
        let name = if i == 0 {
            scan.label.clone()
        } else {
            data.dirs[i as usize].name.clone()
        };
        breadcrumb.push(json!({ "id": dir_id(scan.seq, i), "name": name }));
        if i == 0 || data.dirs[i as usize].parent == NONE {
            break;
        }
        i = data.dirs[i as usize].parent;
    }
    breadcrumb.reverse();

    let mut items: Vec<(u64, Value)> = Vec::new();
    for &child in &data.children[index as usize] {
        let dir = &data.dirs[child as usize];
        if dir.total == 0 {
            continue;
        }
        items.push((
            dir.total,
            json!({
                "id": dir_id(scan.seq, child),
                "kind": "dir",
                "name": dir.name,
                "sizeBytes": dir.total,
                "fileCount": dir.files,
            }),
        ));
    }
    let mut listed = 0u64;
    for &fi in data.files_by_dir.get(&index).into_iter().flatten() {
        if data.removed.contains(&fi) {
            continue;
        }
        let file = &data.files[fi as usize];
        listed += file.size;
        items.push((
            file.size,
            json!({
                "id": file_id(scan.seq, fi),
                "kind": "file",
                "name": file.name,
                "sizeBytes": file.size,
                "modifiedAt": file.mtime,
                "category": category_of(&file.name),
            }),
        ));
    }
    items.sort_by_key(|(size, _)| std::cmp::Reverse(*size));
    let hidden: u64 = items.iter().skip(MAX_CHILDREN).map(|(s, _)| s).sum();
    let mut shown: Vec<Value> = items
        .into_iter()
        .take(MAX_CHILDREN)
        .map(|(_, v)| v)
        .collect();
    // Arquivos pequenos (fora do índice) direto nesta pasta + o que não coube.
    let small = data.dirs[index as usize].direct.saturating_sub(listed);
    let rest = small + hidden;
    if rest > 0 {
        shown.push(json!({
            "id": format!("{}-rest", dir_id(scan.seq, index)),
            "kind": "rest",
            "name": if hidden > 0 { t("Outros itens") } else { t("Arquivos pequenos") },
            "sizeBytes": rest,
        }));
    }
    let dir = &data.dirs[index as usize];
    json!({
        "ok": true,
        "node": {
            "id": dir_id(scan.seq, index),
            "name": if index == 0 { scan.label.clone() } else { dir.name.clone() },
            "path": dir_path(&scan.root, data, index).to_string_lossy(),
            "sizeBytes": dir.total,
            "fileCount": dir.files,
        },
        "breadcrumb": breadcrumb,
        "children": shown,
    })
}

/* ------------------------------ Busca ------------------------------ */

pub fn find(category: &str, size: &str, age: &str, sort: &str) -> Value {
    let st = lock();
    let Some(scan) = st.scan.as_ref() else {
        return no_scan();
    };
    let Some(data) = scan.data.as_ref() else {
        return no_scan();
    };
    let cat = if CATEGORY_IDS.contains(&category) {
        category
    } else {
        "all"
    };
    let min_bytes = match size {
        "10mb" => 10 * MB,
        "100mb" => 100 * MB,
        "500mb" => 500 * MB,
        "1gb" => 1024 * MB,
        "5gb" => 5 * 1024 * MB,
        _ => 0,
    };
    let min_days = match age {
        "30d" => 30,
        "180d" => 180,
        "1y" => 365,
        "2y" => 730,
        _ => 0,
    };
    let cutoff = now_ms().saturating_sub(min_days * DAY_MS);
    let mut matches: Vec<u32> = Vec::new();
    let mut total_bytes = 0u64;
    for (i, file) in data.files.iter().enumerate() {
        if data.removed.contains(&(i as u32)) || file.size < min_bytes {
            continue;
        }
        if min_days > 0 && file.mtime > cutoff {
            continue;
        }
        if cat != "all" && category_of(&file.name) != cat {
            continue;
        }
        matches.push(i as u32);
        total_bytes += file.size;
    }
    let f = |i: &u32| &data.files[*i as usize];
    if sort == "oldest" {
        matches.sort_by_key(|i| f(i).mtime);
    } else {
        matches.sort_by_key(|i| std::cmp::Reverse(f(i).size));
    }
    let items: Vec<Value> = matches
        .iter()
        .take(MAX_FIND_RESULTS)
        .map(|&i| {
            let file = f(&i);
            let full = file_path(&scan.root, data, i)
                .to_string_lossy()
                .into_owned();
            json!({
                "id": file_id(scan.seq, i),
                "name": file.name,
                "deletable": is_user_deletable(&full),
                "path": full,
                "sizeBytes": file.size,
                "modifiedAt": file.mtime,
                "category": category_of(&file.name),
            })
        })
        .collect();
    json!({ "ok": true, "total": matches.len(), "totalBytes": total_bytes, "items": items })
}

/** Dono (conta do Windows) de cada arquivo da lista. */
pub fn owners(ids: &[String]) -> Value {
    let targets: Vec<(String, PathBuf)> = {
        let st = lock();
        let Some(scan) = st.scan.as_ref() else {
            return json!({ "ok": false, "reason": t("Nada para consultar.") });
        };
        let Some(data) = scan.data.as_ref() else {
            return json!({ "ok": false, "reason": t("Nada para consultar.") });
        };
        ids.iter()
            .take(MAX_FIND_RESULTS)
            .filter_map(|id| match parse_id(scan, id) {
                Some(('f', i)) => Some((id.clone(), file_path(&scan.root, data, i))),
                _ => None,
            })
            .collect()
    };
    let mut owners = Map::new();
    for (id, path) in targets {
        if let Some(owner) = winshell::file_owner(&path) {
            owners.insert(id, json!(owner));
        }
    }
    json!({ "ok": true, "owners": owners })
}

/* ------------------------------ Abrir / Lixeira ------------------------------ */

enum Target {
    Dir(PathBuf),
    /** Arquivo; `scan` = (análise, índice) quando veio do mapa. */
    File {
        path: PathBuf,
        scan: Option<(u64, u32)>,
        forgotten: bool,
    },
}

fn resolve(id: &str) -> Option<Target> {
    if id.starts_with('g') {
        return forgotten::lookup(id).map(|path| Target::File {
            path,
            scan: None,
            forgotten: true,
        });
    }
    let st = lock();
    let scan = st.scan.as_ref()?;
    let data = scan.data.as_ref()?;
    match parse_id(scan, id)? {
        ('d', i) => Some(Target::Dir(dir_path(&scan.root, data, i))),
        (_, i) => Some(Target::File {
            path: file_path(&scan.root, data, i),
            scan: Some((scan.seq, i)),
            forgotten: false,
        }),
    }
}

pub fn reveal(id: &str) -> Value {
    let ok = match resolve(id) {
        None => return json!({ "ok": false, "reason": t("Item não encontrado.") }),
        Some(Target::Dir(path)) => winshell::shell_open(&path.to_string_lossy()),
        Some(Target::File { path, .. }) => winshell::reveal(&path),
    };
    json!({ "ok": ok })
}

/** Desconta o arquivo removido da pasta e de todas as acima (o mapa atualiza). */
fn subtract_from_tree(data: &mut ScanData, index: u32) {
    if !data.removed.insert(index) {
        return;
    }
    let (dir, size) = {
        let f = &data.files[index as usize];
        (f.dir, f.size)
    };
    let d = &mut data.dirs[dir as usize];
    d.direct = d.direct.saturating_sub(size);
    let mut i = dir;
    while i != NONE {
        let d = &mut data.dirs[i as usize];
        d.total = d.total.saturating_sub(size);
        d.files = d.files.saturating_sub(1);
        i = d.parent;
    }
}

/** Lixeira (recuperável). Ids do mapa, da busca, duplicados, fotos ou esquecidos. */
pub fn trash(ids: &[String]) -> Value {
    if ids.is_empty() {
        return json!({ "ok": false, "reason": t("Nada selecionado.") });
    }
    let (mut removed, mut freed) = (0u64, 0u64);
    let mut failed = Vec::new();
    for id in ids.iter().take(2000) {
        let Some(Target::File {
            path,
            scan,
            forgotten: from_forgotten,
        }) = resolve(id)
        else {
            failed.push(json!({ "id": id, "name": "?", "reason": t("Item não encontrado.") }));
            continue;
        };
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        if !is_user_deletable(&path.to_string_lossy()) {
            failed.push(json!({
                "id": id,
                "name": name,
                "reason": t("Arquivo de sistema ou de programa: o WinCare não remove."),
            }));
            continue;
        }
        let meta = fs::symlink_metadata(&path);
        let result = match &meta {
            Ok(m) if m.is_file() => winshell::trash(&path),
            Ok(_) => Err(t("Não é um arquivo.")),
            Err(e) => Err(e.to_string()),
        };
        match result {
            Ok(()) => {
                removed += 1;
                freed += meta.map(|m| m.len()).unwrap_or(0);
                if from_forgotten {
                    forgotten::forget(id);
                }
                if let Some((seq, index)) = scan {
                    let mut st = lock();
                    if let Some(data) = st
                        .scan
                        .as_mut()
                        .filter(|s| s.seq == seq)
                        .and_then(|s| s.data.as_mut())
                    {
                        subtract_from_tree(data, index);
                    }
                }
            }
            Err(reason) => failed.push(json!({ "id": id, "name": name, "reason": reason })),
        }
    }
    json!({
        "ok": removed > 0 || failed.is_empty(),
        "removed": removed,
        "freedBytes": freed,
        "failed": failed,
    })
}

/* ------------------------------ Duplicados ------------------------------ */

fn need_scan() -> Value {
    json!({ "ok": false, "reason": t("Analise uma unidade ou pasta primeiro.") })
}

/** Começo + fim do arquivo: separa quase todos os "mesmo tamanho, conteúdo diferente". */
fn partial_hash(path: &Path, size: u64) -> std::io::Result<[u8; 32]> {
    let mut file = fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; PARTIAL_BYTES.min(size) as usize];
    file.read_exact(&mut buf)?;
    hasher.update(&buf);
    if size > PARTIAL_BYTES * 2 {
        file.seek(SeekFrom::Start(size - PARTIAL_BYTES))?;
        let mut tail = vec![0u8; PARTIAL_BYTES as usize];
        file.read_exact(&mut tail)?;
        hasher.update(&tail);
    }
    Ok(hasher.finalize().into())
}

fn full_hash(path: &Path, alive: &dyn Fn() -> bool) -> std::io::Result<[u8; 32]> {
    let mut file = fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1024 * 1024];
    loop {
        if !alive() {
            return Err(std::io::Error::other("cancelado"));
        }
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize().into())
}

/** Agrupa por chave, na ordem em que aparecem; o que falhar (arquivo sumiu ou travado) fica de fora. */
fn group_by<T, K: std::hash::Hash + Eq>(
    items: Vec<T>,
    mut key: impl FnMut(&T) -> Option<K>,
) -> Vec<Vec<T>> {
    let mut slots: HashMap<K, usize> = HashMap::new();
    let mut groups: Vec<Vec<T>> = Vec::new();
    for item in items {
        let Some(k) = key(&item) else { continue };
        let slot = *slots.entry(k).or_insert_with(|| {
            groups.push(Vec::new());
            groups.len() - 1
        });
        groups[slot].push(item);
    }
    groups.retain(|g| g.len() > 1);
    groups
}

struct Candidate {
    index: u32,
    path: PathBuf,
    size: u64,
}

/** Mesmo tamanho → hash do começo/fim → hash completo. */
fn hash_duplicates(
    files: Vec<Candidate>,
    report: &dyn Fn(u64, u64, u64) -> bool,
) -> Option<Vec<Vec<u32>>> {
    let by_size = group_by(files, |f| Some(f.size));
    let total: u64 = by_size.iter().map(|g| g.len() as u64).sum();
    let (mut done, mut bytes) = (0u64, 0u64);
    let mut groups = Vec::new();
    for same_size in by_size {
        let mut alive = true;
        let by_partial = group_by(same_size, |f| {
            done += 1;
            alive = alive && report(done, total, bytes);
            if !alive {
                return None;
            }
            partial_hash(&f.path, f.size).ok()
        });
        if !alive {
            return None;
        }
        for candidates in by_partial {
            // Arquivo pequeno: o hash parcial já leu tudo.
            let identical = if candidates[0].size <= PARTIAL_BYTES * 2 {
                vec![candidates]
            } else {
                group_by(candidates, |f| {
                    bytes += f.size;
                    alive = alive && report(done, total, bytes);
                    if !alive {
                        return None;
                    }
                    full_hash(&f.path, &|| report(done, total, bytes)).ok()
                })
            };
            if !alive {
                return None;
            }
            groups.extend(
                identical
                    .into_iter()
                    .map(|g| g.into_iter().map(|f| f.index).collect()),
            );
        }
    }
    report(total, total, bytes);
    Some(groups)
}

pub fn start_duplicates(min_size: &str) -> Value {
    let min = match min_size {
        "10mb" => 10 * MB,
        "100mb" => 100 * MB,
        _ => MB,
    };
    let (seq, files) = {
        let mut st = lock();
        let Some(scan) = st.scan.as_ref() else {
            return need_scan();
        };
        let Some(data) = scan.data.as_ref() else {
            return need_scan();
        };
        let seq = scan.seq;
        if st
            .dup
            .as_ref()
            .is_some_and(|j| j.seq == seq && j.state == "running")
        {
            return with_ok(public_duplicates(&st));
        }
        let mut by_size: HashMap<u64, Vec<u32>> = HashMap::new();
        for (i, file) in data.files.iter().enumerate() {
            if file.size >= min && !data.removed.contains(&(i as u32)) {
                by_size.entry(file.size).or_default().push(i as u32);
            }
        }
        let mut files = Vec::new();
        for list in by_size.values().filter(|l| l.len() > 1) {
            for &i in list {
                let path = file_path(&scan.root, data, i);
                if is_user_deletable(&path.to_string_lossy()) {
                    files.push(Candidate {
                        index: i,
                        path,
                        size: data.files[i as usize].size,
                    });
                }
            }
        }
        st.dup = Some(DupJob {
            seq,
            state: "running",
            progress: (0, files.len() as u64, 0),
            groups: Vec::new(),
        });
        (seq, files)
    };
    let _ = std::thread::Builder::new()
        .name("wincare-duplicates".into())
        .spawn(move || {
            let report = |done: u64, total: u64, bytes: u64| -> bool {
                let mut st = lock();
                let same_scan = st.scan.as_ref().is_some_and(|s| s.seq == seq);
                match st.dup.as_mut().filter(|j| j.seq == seq && same_scan) {
                    Some(job) => {
                        job.progress = (done, total, bytes);
                        true
                    }
                    None => false,
                }
            };
            let groups = hash_duplicates(files, &report);
            if let (Some(groups), Some(job)) =
                (groups, lock().dup.as_mut().filter(|j| j.seq == seq))
            {
                job.groups = groups;
                job.state = "done";
            }
        });
    with_ok(public_duplicates(&lock()))
}

fn with_ok(mut v: Value) -> Value {
    v["ok"] = json!(true);
    v
}

fn public_duplicates(st: &State) -> Value {
    let (Some(scan), Some(job)) = (st.scan.as_ref(), st.dup.as_ref()) else {
        return json!({ "state": "idle", "groups": [] });
    };
    if job.seq != scan.seq {
        return json!({ "state": "idle", "groups": [] });
    }
    let (done, total, bytes) = job.progress;
    let progress = json!({ "done": done, "total": total, "bytes": bytes });
    let Some(data) = scan.data.as_ref().filter(|_| job.state == "done") else {
        return json!({ "state": job.state, "progress": progress, "groups": [] });
    };
    let mut groups: Vec<(u64, Value)> = job
        .groups
        .iter()
        .filter_map(|ids| {
            let alive: Vec<u32> = ids
                .iter()
                .copied()
                .filter(|i| !data.removed.contains(i))
                .collect();
            if alive.len() < 2 {
                return None;
            }
            let size = data.files[alive[0] as usize].size;
            let wasted = size * (alive.len() as u64 - 1);
            let files: Vec<Value> = alive
                .iter()
                .map(|&i| {
                    let f = &data.files[i as usize];
                    json!({
                        "id": file_id(scan.seq, i),
                        "name": f.name,
                        "path": file_path(&scan.root, data, i).to_string_lossy(),
                        "modifiedAt": f.mtime,
                    })
                })
                .collect();
            Some((
                wasted,
                json!({
                    "id": format!("g-{}", file_id(scan.seq, ids[0])),
                    "sizeBytes": size,
                    "wastedBytes": wasted,
                    "files": files,
                }),
            ))
        })
        .collect();
    groups.sort_by_key(|(w, _)| std::cmp::Reverse(*w));
    groups.truncate(200);
    let wasted: u64 = groups.iter().map(|(w, _)| w).sum();
    json!({
        "state": "done",
        "progress": progress,
        "groups": groups.into_iter().map(|(_, g)| g).collect::<Vec<_>>(),
        "wastedBytes": wasted,
    })
}

pub fn duplicates() -> Value {
    public_duplicates(&lock())
}

/* ------------------------------ Fotos parecidas ------------------------------ */

/** Redução por média de área (RGBA → RGBA). */
fn resize(src: &[u8], w: u32, h: u32, nw: u32, nh: u32) -> Vec<u8> {
    let mut out = vec![0u8; (nw * nh * 4) as usize];
    for y in 0..nh {
        let (y0, y1) = (y * h / nh, ((y + 1) * h / nh).max(y * h / nh + 1).min(h));
        for x in 0..nw {
            let (x0, x1) = (x * w / nw, ((x + 1) * w / nw).max(x * w / nw + 1).min(w));
            let mut sum = [0u64; 4];
            let mut n = 0u64;
            for sy in y0..y1 {
                for sx in x0..x1 {
                    let p = ((sy * w + sx) * 4) as usize;
                    for c in 0..4 {
                        sum[c] += src[p + c] as u64;
                    }
                    n += 1;
                }
            }
            let o = ((y * nw + x) * 4) as usize;
            for c in 0..4 {
                out[o + c] = (sum[c] / n.max(1)) as u8;
            }
        }
    }
    out
}

/**
 * dHash de 64 bits a partir de RGBA 9×8: cada bit diz se o pixel é mais claro
 * que o vizinho da direita (mesma ordem de bits do Electron).
 */
fn difference_hash(rgba9x8: &[u8]) -> u64 {
    let gray: Vec<f64> = rgba9x8
        .chunks(4)
        .map(|p| 0.299 * p[0] as f64 + 0.587 * p[1] as f64 + 0.114 * p[2] as f64)
        .collect();
    let mut hash = 0u64;
    for y in 0..8 {
        for x in 0..8 {
            let bit = gray[y * 9 + x] > gray[y * 9 + x + 1];
            hash = (hash << 1) | bit as u64;
        }
    }
    hash
}

/**
 * Agrupa fotos parecidas (união por proximidade). Imagens chapadas (hash todo
 * 0 ou todo 1: telas pretas, fundos lisos) não entram.
 */
fn group_similar(items: Vec<PhotoHit>) -> Vec<Vec<PhotoHit>> {
    let valid: Vec<PhotoHit> = items
        .into_iter()
        .filter(|p| p.hash != 0 && p.hash != u64::MAX)
        .collect();
    let mut parent: Vec<usize> = (0..valid.len()).collect();
    fn find(parent: &mut [usize], i: usize) -> usize {
        let mut root = i;
        while parent[root] != root {
            root = parent[root];
        }
        let mut j = i;
        while parent[j] != root {
            let next = parent[j];
            parent[j] = root;
            j = next;
        }
        root
    }
    for i in 0..valid.len() {
        for j in i + 1..valid.len() {
            if (valid[i].hash ^ valid[j].hash).count_ones() <= SIMILAR_MAX_DISTANCE {
                let (ri, rj) = (find(&mut parent, i), find(&mut parent, j));
                parent[rj] = ri;
            }
        }
    }
    let roots: Vec<usize> = (0..valid.len()).map(|i| find(&mut parent, i)).collect();
    let mut slots: HashMap<usize, usize> = HashMap::new();
    let mut groups: Vec<Vec<PhotoHit>> = Vec::new();
    for (item, root) in valid.into_iter().zip(roots) {
        let slot = *slots.entry(root).or_insert_with(|| {
            groups.push(Vec::new());
            groups.len() - 1
        });
        groups[slot].push(item);
    }
    groups.retain(|g| g.len() > 1);
    groups
}

fn hash_photo(path: &Path) -> Option<(u64, String)> {
    let (w, h, rgba) = winshell::thumbnail(path, 128)?;
    if w == 0 || h == 0 {
        return None;
    }
    let hash = difference_hash(&resize(&rgba, w, h, 9, 8));
    let (tw, th) = if w > 96 {
        (96, (h * 96 / w).max(1))
    } else {
        (w, h)
    };
    let small = resize(&rgba, w, h, tw, th);
    Some((hash, winshell::rgba_png_data_url(tw, th, &small)?))
}

pub fn start_photos() -> Value {
    let (seq, list) = {
        let mut st = lock();
        let Some(scan) = st.scan.as_ref() else {
            return need_scan();
        };
        let Some(data) = scan.data.as_ref() else {
            return need_scan();
        };
        let seq = scan.seq;
        if st
            .photos
            .as_ref()
            .is_some_and(|j| j.seq == seq && j.state == "running")
        {
            return with_ok(public_photos(&st));
        }
        let mut candidates: Vec<u32> = (0..data.files.len() as u32)
            .filter(|i| !data.removed.contains(i) && is_photo(&data.files[*i as usize].name))
            .collect();
        // As mais recentes primeiro: é onde costumam estar as sequências de fotos.
        candidates.sort_by_key(|i| std::cmp::Reverse(data.files[*i as usize].mtime));
        let list: Vec<(u32, PathBuf)> = candidates
            .into_iter()
            .take(MAX_PHOTOS)
            .map(|i| (i, file_path(&scan.root, data, i)))
            .filter(|(_, p)| is_user_deletable(&p.to_string_lossy()))
            .collect();
        st.photos = Some(PhotoJob {
            seq,
            state: "running",
            done: 0,
            total: list.len() as u64,
            groups: Vec::new(),
        });
        (seq, list)
    };
    let _ = std::thread::Builder::new()
        .name("wincare-photos".into())
        .spawn(move || {
            let list = Arc::new(list);
            let next = Arc::new(AtomicUsize::new(0));
            let hits = Arc::new(Mutex::new(Vec::<PhotoHit>::new()));
            let alive = move || {
                let st = lock();
                st.scan.as_ref().is_some_and(|s| s.seq == seq)
                    && st.photos.as_ref().is_some_and(|j| j.seq == seq)
            };
            let workers: Vec<_> = (0..4)
                .filter_map(|_| {
                    let (list, next, hits) = (list.clone(), next.clone(), hits.clone());
                    std::thread::Builder::new()
                        .spawn(move || {
                            winshell::com_init();
                            loop {
                                let i = next.fetch_add(1, Ordering::Relaxed);
                                let Some((index, path)) = list.get(i) else {
                                    break;
                                };
                                if !alive() {
                                    break;
                                }
                                if let Some((hash, thumbnail)) = hash_photo(path) {
                                    if let Ok(mut h) = hits.lock() {
                                        h.push(PhotoHit {
                                            index: *index,
                                            hash,
                                            thumbnail,
                                        });
                                    }
                                }
                                if let Some(job) = lock().photos.as_mut().filter(|j| j.seq == seq) {
                                    job.done += 1;
                                }
                            }
                        })
                        .ok()
                })
                .collect();
            for w in workers {
                let _ = w.join();
            }
            if !alive() {
                return;
            }
            let mut found = hits.lock().map(|h| h.clone()).unwrap_or_default();
            // Mesma ordem da lista (mais recentes primeiro), não a de quem terminou antes.
            let order: HashMap<u32, usize> =
                list.iter().enumerate().map(|(n, (i, _))| (*i, n)).collect();
            found.sort_by_key(|p| order.get(&p.index).copied().unwrap_or(usize::MAX));
            let mut groups = group_similar(found);
            groups.truncate(150);
            if let Some(job) = lock().photos.as_mut().filter(|j| j.seq == seq) {
                job.groups = groups;
                job.done = job.total;
                job.state = "done";
            }
        });
    with_ok(public_photos(&lock()))
}

fn public_photos(st: &State) -> Value {
    let (Some(scan), Some(job)) = (st.scan.as_ref(), st.photos.as_ref()) else {
        return json!({ "state": "idle", "groups": [] });
    };
    if job.seq != scan.seq {
        return json!({ "state": "idle", "groups": [] });
    }
    let progress = json!({ "done": job.done, "total": job.total });
    let Some(data) = scan.data.as_ref().filter(|_| job.state == "done") else {
        return json!({ "state": job.state, "progress": progress, "groups": [] });
    };
    let groups: Vec<Value> = job
        .groups
        .iter()
        .filter_map(|group| {
            let photos: Vec<Value> = group
                .iter()
                .filter(|p| !data.removed.contains(&p.index))
                .map(|p| {
                    let f = &data.files[p.index as usize];
                    json!({
                        "id": file_id(scan.seq, p.index),
                        "name": f.name,
                        "path": file_path(&scan.root, data, p.index).to_string_lossy(),
                        "sizeBytes": f.size,
                        "modifiedAt": f.mtime,
                        "thumbnail": p.thumbnail,
                    })
                })
                .collect();
            (photos.len() > 1).then(|| {
                json!({ "id": format!("p-{}", file_id(scan.seq, group[0].index)), "photos": photos })
            })
        })
        .collect();
    json!({ "state": "done", "progress": progress, "groups": groups })
}

pub fn photos() -> Value {
    public_photos(&lock())
}

/* ------------------------------ Para as análises salvas ------------------------------ */

/**
 * A análise atual no formato salvo (snapshots.rs): pastas até 4 níveis abaixo
 * da raiz com 20 MB ou mais, o suficiente para achar o que cresceu.
 */
pub fn current_snapshot() -> Option<Value> {
    let st = lock();
    let scan = st.scan.as_ref()?;
    let data = scan.data.as_ref()?;
    let mut entries = Map::new();
    for (i, dir) in data.dirs.iter().enumerate() {
        if dir.total < SNAPSHOT_MIN_BYTES || depth_of(data, i as u32) > SNAPSHOT_DEPTH {
            continue;
        }
        entries.insert(
            dir_path(&scan.root, data, i as u32)
                .to_string_lossy()
                .into_owned(),
            json!(dir.total),
        );
    }
    Some(json!({
        "root": scan.root.to_string_lossy(),
        "label": scan.label,
        "createdAt": scan.finished_at,
        "totalBytes": data.dirs[0].total,
        "fileCount": data.dirs[0].files,
        "entries": entries,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("wincare-storage-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn arvore_soma_tamanhos_e_indexa_grandes() {
        let root = tmp("walk");
        fs::create_dir_all(root.join("a\\b")).unwrap();
        fs::write(root.join("pequeno.txt"), vec![0u8; 10]).unwrap();
        fs::write(root.join("a\\grande.bin"), vec![0u8; 2 * MB as usize]).unwrap();
        fs::write(root.join("a\\b\\foto.jpg"), vec![0u8; 200 * 1024]).unwrap();
        let data = walk(&root, &AtomicBool::new(false), &|_| {});
        assert_eq!(data.dirs[0].total, 10 + 2 * MB + 200 * 1024);
        assert_eq!(data.dirs[0].files, 3);
        assert_eq!(data.files.len(), 2, "só o grande e a foto entram no índice");
        let a = data.children[0][0];
        assert_eq!(data.dirs[a as usize].name, "a");
        assert_eq!(
            dir_path(&root, &data, data.children[a as usize][0]),
            root.join("a\\b")
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn duplicados_por_conteudo() {
        let root = tmp("dup");
        let big = |b: u8| {
            let mut v = vec![7u8; 300 * 1024];
            v[150 * 1024] = b; // muda só o meio: o hash parcial não vê
            v
        };
        fs::write(root.join("a.bin"), big(1)).unwrap();
        fs::write(root.join("b.bin"), big(1)).unwrap();
        fs::write(root.join("c.bin"), big(2)).unwrap();
        fs::write(root.join("d.txt"), b"iguais").unwrap();
        fs::write(root.join("e.txt"), b"iguais").unwrap();
        let files = ["a.bin", "b.bin", "c.bin", "d.txt", "e.txt"]
            .iter()
            .enumerate()
            .map(|(i, n)| Candidate {
                index: i as u32,
                path: root.join(n),
                size: fs::metadata(root.join(n)).unwrap().len(),
            })
            .collect();
        let groups = hash_duplicates(files, &|_, _, _| true).unwrap();
        assert_eq!(groups, vec![vec![0, 1], vec![3, 4]]);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn fotos_parecidas() {
        let hit = |index, hash| PhotoHit {
            index,
            hash,
            thumbnail: String::new(),
        };
        let groups = group_similar(vec![
            hit(1, 0xF0F0_F0F0_F0F0_F0F0),
            hit(2, 0xF0F0_F0F0_F0F0_F0F3), // 2 bits de diferença
            hit(3, 0x0F0F_0F0F_0F0F_0F0F),
            hit(4, 0),
            hit(5, 0),
        ]);
        assert_eq!(groups.len(), 1);
        assert_eq!(
            groups[0].iter().map(|p| p.index).collect::<Vec<_>>(),
            [1, 2]
        );
        // Gradiente da esquerda (claro) para a direita (escuro): todo bit 1.
        let mut px = Vec::new();
        for _ in 0..8 {
            for x in 0..9u8 {
                px.extend([255 - x * 20, 255 - x * 20, 255 - x * 20, 255]);
            }
        }
        assert_eq!(difference_hash(&px), u64::MAX);
        assert_eq!(
            resize(&[10, 20, 30, 255].repeat(4), 2, 2, 1, 1),
            [10, 20, 30, 255]
        );
    }

    #[test]
    fn ids_de_outra_analise_nao_valem() {
        let scan = Scan {
            seq: 3,
            root: PathBuf::from("C:\\"),
            label: String::new(),
            kind: "drive",
            state: "done",
            started_at: 0,
            finished_at: 0,
            progress: Progress::default(),
            error: None,
            data: Some(ScanData {
                dirs: vec![Dir {
                    parent: NONE,
                    name: "C:\\".into(),
                    total: 0,
                    files: 0,
                    direct: 0,
                }],
                ..Default::default()
            }),
            cancel: Arc::new(AtomicBool::new(false)),
        };
        assert_eq!(parse_id(&scan, "s3-d0"), Some(('d', 0)));
        assert_eq!(parse_id(&scan, "s2-d0"), None);
        assert_eq!(parse_id(&scan, "s3-d1"), None);
        assert_eq!(parse_id(&scan, "s3-f0"), None);
        assert_eq!(parse_id(&scan, "C:\\Windows"), None);
    }
}
