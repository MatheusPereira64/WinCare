// O que o WinCare em Electron guardava no armazenamento da página (tema, zoom,
// introdução já vista, idioma, testes de velocidade…), para o Tauri continuar de
// onde o Electron parou. A pasta de dados é a mesma (%APPDATA%\WinCare), mas o
// armazenamento da página do Electron fica num banco LevelDB do Chromium
// (<dados>\Local Storage\leveldb), que o WebView2 não lê.
//
// Só leitura, sem biblioteca nova: o registro (.log, escrito por último) e as
// tabelas (.ldb, com blocos comprimidos em Snappy). Vale a escrita mais nova de
// cada chave; chave apagada fica de fora. Qualquer arquivo estranho é ignorado.

use std::collections::HashMap;
use std::path::Path;

/** Origem da página no Electron (app://wincare/index.html). */
const ORIGIN: &[u8] = b"_app://wincare\x00";
const MAX_FILE: u64 = 64 * 1024 * 1024;
const MAX_VALUE: usize = 4 * 1024 * 1024;

/* ------------------------------ Snappy ------------------------------ */

fn varint(data: &[u8], at: &mut usize) -> Option<u64> {
    let mut value = 0u64;
    for shift in (0..64).step_by(7) {
        let byte = *data.get(*at)?;
        *at += 1;
        value |= u64::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Some(value);
        }
    }
    None
}

fn snappy(data: &[u8]) -> Option<Vec<u8>> {
    let mut at = 0;
    let len = varint(data, &mut at)? as usize;
    if len > 64 * 1024 * 1024 {
        return None;
    }
    let mut out = Vec::with_capacity(len);
    while at < data.len() {
        let tag = data[at];
        at += 1;
        let (copy_len, offset) = match tag & 3 {
            0 => {
                let mut n = usize::from(tag >> 2);
                if n >= 60 {
                    let bytes = n - 59;
                    n = 0;
                    for i in 0..bytes {
                        n |= usize::from(*data.get(at + i)?) << (8 * i);
                    }
                    at += bytes;
                }
                let n = n + 1;
                out.extend_from_slice(data.get(at..at + n)?);
                at += n;
                continue;
            }
            1 => {
                let offset = (usize::from(tag >> 5) << 8) | usize::from(*data.get(at)?);
                at += 1;
                (usize::from((tag >> 2) & 7) + 4, offset)
            }
            2 => {
                let b = data.get(at..at + 2)?;
                at += 2;
                (
                    usize::from(tag >> 2) + 1,
                    usize::from(u16::from_le_bytes([b[0], b[1]])),
                )
            }
            _ => {
                let b = data.get(at..at + 4)?;
                at += 4;
                (
                    usize::from(tag >> 2) + 1,
                    u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize,
                )
            }
        };
        if offset == 0 || offset > out.len() {
            return None;
        }
        // Cópia que pode se sobrepor (repetição): byte a byte.
        for _ in 0..copy_len {
            out.push(out[out.len() - offset]);
        }
    }
    (out.len() == len).then_some(out)
}

/* ------------------------------ LevelDB ------------------------------ */

/** Chave → (sequência, valor; None = apagada). */
type Entries = HashMap<Vec<u8>, (u64, Option<Vec<u8>>)>;

fn keep(entries: &mut Entries, key: Vec<u8>, seq: u64, value: Option<Vec<u8>>) {
    if !key.starts_with(ORIGIN) {
        return;
    }
    let newer = entries.get(&key).is_none_or(|(old, _)| seq >= *old);
    if newer {
        entries.insert(key, (seq, value));
    }
}

/** Um lote de escritas do registro: sequência, quantidade, e cada put/delete. */
fn write_batch(batch: &[u8], entries: &mut Entries) {
    if batch.len() < 12 {
        return;
    }
    let seq = u64::from_le_bytes(batch[0..8].try_into().unwrap());
    let count = u32::from_le_bytes(batch[8..12].try_into().unwrap());
    let mut at = 12;
    for i in 0..u64::from(count) {
        let Some(&kind) = batch.get(at) else { return };
        at += 1;
        let Some(key_len) = varint(batch, &mut at) else {
            return;
        };
        let Some(key) = batch.get(at..at + key_len as usize) else {
            return;
        };
        at += key_len as usize;
        let value = if kind == 1 {
            let Some(len) = varint(batch, &mut at) else {
                return;
            };
            let Some(v) = batch.get(at..at + len as usize) else {
                return;
            };
            at += len as usize;
            Some(v.to_vec())
        } else {
            None
        };
        keep(entries, key.to_vec(), seq + i, value);
    }
}

/** Arquivo .log: blocos de 32 KB com registros (inteiro, começo, meio, fim). */
fn read_log(data: &[u8], entries: &mut Entries) {
    const BLOCK: usize = 32 * 1024;
    let mut record = Vec::new();
    let mut at = 0;
    while at + 7 <= data.len() {
        let left = BLOCK - at % BLOCK;
        if left < 7 {
            at += left;
            continue;
        }
        let len = usize::from(u16::from_le_bytes([data[at + 4], data[at + 5]]));
        let kind = data[at + 6];
        let Some(part) = data.get(at + 7..at + 7 + len) else {
            return;
        };
        at += 7 + len;
        match kind {
            1 => write_batch(part, entries),
            2 => record = part.to_vec(),
            3 => record.extend_from_slice(part),
            4 => {
                record.extend_from_slice(part);
                write_batch(&record, entries);
                record.clear();
            }
            _ => {}
        }
    }
}

/** Bloco de uma tabela (descomprimido se preciso). */
fn table_block(file: &[u8], offset: u64, size: u64) -> Option<Vec<u8>> {
    let start = offset as usize;
    let end = start.checked_add(size as usize)?;
    let raw = file.get(start..end)?;
    match file.get(end)? {
        0 => Some(raw.to_vec()),
        1 => snappy(raw),
        _ => None,
    }
}

/** Entradas (chave, valor) de um bloco, com o prefixo compartilhado das chaves. */
fn block_entries(block: &[u8]) -> Vec<(Vec<u8>, Vec<u8>)> {
    let mut out = Vec::new();
    if block.len() < 4 {
        return out;
    }
    let restarts = u32::from_le_bytes(block[block.len() - 4..].try_into().unwrap()) as usize;
    let Some(limit) = block.len().checked_sub(4 + restarts * 4) else {
        return out;
    };
    let mut key: Vec<u8> = Vec::new();
    let mut at = 0;
    while at < limit {
        let (Some(shared), Some(own), Some(value_len)) = (
            varint(block, &mut at),
            varint(block, &mut at),
            varint(block, &mut at),
        ) else {
            break;
        };
        if shared as usize > key.len() {
            break;
        }
        key.truncate(shared as usize);
        let Some(delta) = block.get(at..at + own as usize) else {
            break;
        };
        key.extend_from_slice(delta);
        at += own as usize;
        let Some(value) = block.get(at..at + value_len as usize) else {
            break;
        };
        at += value_len as usize;
        out.push((key.clone(), value.to_vec()));
    }
    out
}

/** Arquivo .ldb: rodapé → índice → blocos de dados (chave interna = chave + sequência). */
fn read_table(file: &[u8], entries: &mut Entries) {
    const MAGIC: u64 = 0xdb47_7524_8b80_fb57;
    if file.len() < 48 {
        return;
    }
    let footer = &file[file.len() - 48..];
    if u64::from_le_bytes(footer[40..48].try_into().unwrap()) != MAGIC {
        return;
    }
    let mut at = 0;
    let _meta = (varint(footer, &mut at), varint(footer, &mut at));
    let (Some(index_offset), Some(index_size)) = (varint(footer, &mut at), varint(footer, &mut at))
    else {
        return;
    };
    let Some(index) = table_block(file, index_offset, index_size) else {
        return;
    };
    for (_, handle) in block_entries(&index) {
        let mut h = 0;
        let (Some(offset), Some(size)) = (varint(&handle, &mut h), varint(&handle, &mut h)) else {
            continue;
        };
        let Some(block) = table_block(file, offset, size) else {
            continue;
        };
        for (internal, value) in block_entries(&block) {
            let Some(split) = internal.len().checked_sub(8) else {
                continue;
            };
            let trailer = u64::from_le_bytes(internal[split..].try_into().unwrap());
            let value = (trailer & 0xff == 1).then_some(value);
            keep(entries, internal[..split].to_vec(), trailer >> 8, value);
        }
    }
}

/** Texto do Chromium: 1 = Latin-1 (um byte por letra), 0 = UTF-16. */
fn decode(data: &[u8]) -> Option<String> {
    let (&kind, rest) = data.split_first()?;
    match kind {
        1 => Some(rest.iter().map(|&b| char::from(b)).collect()),
        0 if rest.len() % 2 == 0 => {
            let units: Vec<u16> = rest
                .as_chunks::<2>()
                .0
                .iter()
                .map(|c| u16::from_le_bytes(*c))
                .collect();
            String::from_utf16(&units).ok()
        }
        _ => None,
    }
}

fn collect(entries: Entries) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = entries
        .into_iter()
        .filter_map(|(key, (_, value))| {
            let value = value?;
            if value.len() > MAX_VALUE {
                return None;
            }
            Some((decode(&key[ORIGIN.len()..])?, decode(&value)?))
        })
        .collect();
    out.sort();
    out
}

/** Armazenamento da página do Electron (chave → valor), ou vazio se não houver. */
pub fn local_storage(data_dir: &Path) -> Vec<(String, String)> {
    let dir = data_dir.join("Local Storage").join("leveldb");
    let Ok(list) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut files: Vec<_> = list
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.metadata()
                .is_ok_and(|m| m.is_file() && m.len() <= MAX_FILE)
                && matches!(p.extension().and_then(|e| e.to_str()), Some("ldb" | "log"))
        })
        .collect();
    files.sort();
    let mut entries = Entries::new();
    for file in files {
        let Ok(data) = std::fs::read(&file) else {
            continue;
        };
        if file.extension().and_then(|e| e.to_str()) == Some("log") {
            read_log(&data, &mut entries);
        } else {
            read_table(&data, &mut entries);
        }
    }
    collect(entries)
}

/**
 * Trecho de script que copia o armazenamento do Electron para a página, uma vez
 * só e sem passar por cima do que o Tauri já guardou. Vazio sem dados.
 */
pub fn import_script(data_dir: &Path) -> String {
    let items = local_storage(data_dir);
    if items.is_empty() {
        return String::new();
    }
    let data: serde_json::Map<String, serde_json::Value> = items
        .into_iter()
        .map(|(k, v)| (k, serde_json::Value::String(v)))
        .collect();
    format!(
        "(() => {{ try {{ const s = window.localStorage; if (s.getItem(\"wincare-electron-imported\")) return; \
         const data = {}; for (const [k, v] of Object.entries(data)) if (s.getItem(k) === null) s.setItem(k, v); \
         s.setItem(\"wincare-electron-imported\", \"1\"); }} catch {{}} }})();\n",
        serde_json::Value::Object(data)
    )
}

/** Script de importação esperando a primeira janela (e a pasta para o marcador). */
static PENDING: std::sync::Mutex<Option<(String, std::path::PathBuf)>> =
    std::sync::Mutex::new(None);

const MARKER: &str = "electron-storage-imported.txt";

/** Na abertura: lê o armazenamento do Electron, se ainda não foi importado. */
pub fn prepare(data_dir: &Path) {
    let marker = data_dir.join(MARKER);
    if marker.exists() {
        return;
    }
    let script = import_script(data_dir);
    if script.is_empty() {
        let _ = std::fs::write(&marker, "0");
        return;
    }
    crate::log::info("app", "Configurações da tela do Electron encontradas");
    if let Ok(mut pending) = PENDING.lock() {
        *pending = Some((script, marker));
    }
}

/** Para o script de abertura da primeira janela (vazio depois disso). */
pub fn take_script() -> String {
    let Some((script, marker)) = PENDING.lock().ok().and_then(|mut p| p.take()) else {
        return String::new();
    };
    let _ = std::fs::write(marker, "1");
    script
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put_varint(out: &mut Vec<u8>, mut v: u64) {
        while v >= 0x80 {
            out.push((v as u8) | 0x80);
            v >>= 7;
        }
        out.push(v as u8);
    }

    fn key(name: &str) -> Vec<u8> {
        let mut k = ORIGIN.to_vec();
        k.push(1);
        k.extend_from_slice(name.as_bytes());
        k
    }

    fn latin1(text: &str) -> Vec<u8> {
        let mut v = vec![1];
        v.extend(text.chars().map(|c| c as u8));
        v
    }

    fn batch(seq: u64, items: &[(Vec<u8>, Option<Vec<u8>>)]) -> Vec<u8> {
        let mut b = seq.to_le_bytes().to_vec();
        b.extend((items.len() as u32).to_le_bytes());
        for (k, v) in items {
            b.push(u8::from(v.is_some()));
            put_varint(&mut b, k.len() as u64);
            b.extend(k);
            if let Some(v) = v {
                put_varint(&mut b, v.len() as u64);
                b.extend(v);
            }
        }
        b
    }

    fn record(kind: u8, data: &[u8]) -> Vec<u8> {
        let mut r = vec![0, 0, 0, 0];
        r.extend((data.len() as u16).to_le_bytes());
        r.push(kind);
        r.extend(data);
        r
    }

    #[test]
    fn snappy_literal_e_copia() {
        // "abcabcabcd": literal "abc", cópia de 6 a 3 para trás, literal "d".
        let data = [10, 0x08, b'a', b'b', b'c', 0x09, 3, 0x00, b'd'];
        assert_eq!(snappy(&data).unwrap(), b"abcabcabcd");
        assert!(snappy(&[5, 0x00, b'a']).is_none()); // tamanho não bate
        assert!(snappy(&[4, 0x05, 9]).is_none()); // cópia antes do começo
    }

    #[test]
    fn registro_vale_a_escrita_mais_nova() {
        let mut log = record(
            1,
            &batch(
                1,
                &[
                    (key("wincare-state"), Some(latin1("{\"zoom\":1}"))),
                    (key("apagar"), Some(latin1("x"))),
                    (b"META:app://wincare".to_vec(), Some(vec![1, 2])),
                ],
            ),
        );
        // Lote em dois pedaços (começo e fim).
        let second = batch(
            10,
            &[
                (key("wincare-state"), Some(latin1("{\"zoom\":1.25}"))),
                (key("apagar"), None),
            ],
        );
        let (a, b) = second.split_at(7);
        log.extend(record(2, a));
        log.extend(record(4, b));
        let mut entries = Entries::new();
        read_log(&log, &mut entries);
        assert_eq!(
            collect(entries),
            [("wincare-state".to_string(), "{\"zoom\":1.25}".to_string())]
        );
    }

    #[test]
    fn tabela_com_bloco_comprimido() {
        // Bloco de dados com duas chaves (a segunda reaproveita o prefixo da primeira).
        let k1 = [
            key("wincare-locale"),
            5u64.wrapping_shl(8).wrapping_add(1).to_le_bytes().to_vec(),
        ]
        .concat();
        let k2 = [key("wincare-state"), (6u64 << 8 | 1).to_le_bytes().to_vec()].concat();
        let v1 = latin1("en");
        let v2 = [
            vec![0u8],
            "olá".encode_utf16().flat_map(u16::to_le_bytes).collect(),
        ]
        .concat();
        let shared = k1.iter().zip(&k2).take_while(|(a, b)| a == b).count();
        let mut block = Vec::new();
        for (sh, k, v) in [(0, &k1, &v1), (shared, &k2, &v2)] {
            put_varint(&mut block, sh as u64);
            put_varint(&mut block, (k.len() - sh) as u64);
            put_varint(&mut block, v.len() as u64);
            block.extend(&k[sh..]);
            block.extend(v);
        }
        block.extend(0u32.to_le_bytes());
        block.extend(1u32.to_le_bytes());
        // "Comprimido" em Snappy só com literais.
        let mut compressed = Vec::new();
        put_varint(&mut compressed, block.len() as u64);
        for chunk in block.chunks(60) {
            compressed.push(((chunk.len() - 1) as u8) << 2);
            compressed.extend(chunk);
        }
        let mut file = compressed.clone();
        file.push(1);
        file.extend([0; 4]);
        // Índice (sem compressão) apontando para o bloco.
        let mut handle = Vec::new();
        put_varint(&mut handle, 0);
        put_varint(&mut handle, compressed.len() as u64);
        let mut index = Vec::new();
        put_varint(&mut index, 0);
        put_varint(&mut index, 1);
        put_varint(&mut index, handle.len() as u64);
        index.push(b'z');
        index.extend(&handle);
        index.extend(0u32.to_le_bytes());
        index.extend(1u32.to_le_bytes());
        let index_offset = file.len();
        file.extend(&index);
        file.push(0);
        file.extend([0; 4]);
        let mut footer = Vec::new();
        put_varint(&mut footer, 0);
        put_varint(&mut footer, 0);
        put_varint(&mut footer, index_offset as u64);
        put_varint(&mut footer, index.len() as u64);
        footer.resize(40, 0);
        footer.extend(0xdb47_7524_8b80_fb57u64.to_le_bytes());
        file.extend(footer);

        let mut entries = Entries::new();
        read_table(&file, &mut entries);
        assert_eq!(
            collect(entries),
            [
                ("wincare-locale".to_string(), "en".to_string()),
                ("wincare-state".to_string(), "olá".to_string()),
            ]
        );
    }

    #[test]
    fn sem_pasta_do_electron() {
        let dir = std::env::temp_dir().join(format!("wincare-sem-electron-{}", std::process::id()));
        assert!(local_storage(&dir).is_empty());
        assert_eq!(import_script(&dir), "");
    }
}
