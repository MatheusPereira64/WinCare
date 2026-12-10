// Arquivo de log, como logger.cjs (Electron): <dados>/logs/wincare.log, uma linha
// por evento ("[2026-12-09T14:03:22.000Z] [WARN] [updater] mensagem").
//
// Só avisos e erros de verdade (falhas que a tela engole), para ajudar quando
// alguém relata um problema. Diferente do Electron, o arquivo não cresce sem
// fim: passando de 1 MB, vira wincare.old.log e começa outro.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_BYTES: u64 = 1024 * 1024;
/** Linhas da interface por minuto, no máximo (um erro em laço não enche o disco). */
const RENDERER_PER_MINUTE: u32 = 30;
const MAX_MESSAGE: usize = 500;

static FILE: Mutex<Option<PathBuf>> = Mutex::new(None);
static RENDERER: Mutex<(u64, u32)> = Mutex::new((0, 0));

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/** Uma linha só e curta: quebras viram espaço, o excesso vira "…". */
fn clean(message: &str) -> String {
    let flat: String = message
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let flat = flat.trim();
    if flat.chars().count() > MAX_MESSAGE {
        format!("{}…", flat.chars().take(MAX_MESSAGE).collect::<String>())
    } else {
        flat.to_string()
    }
}

fn line(ms: i64, level: &str, scope: &str, message: &str) -> String {
    format!(
        "[{}] [{level}] [{}] {}",
        crate::repair::iso(ms),
        clean(scope),
        clean(message)
    )
}

pub fn path() -> Option<PathBuf> {
    FILE.lock().ok()?.clone()
}

/** Liga o log na pasta de dados e grava os pânicos do Rust nele. */
pub fn init(data_dir: &Path) {
    let dir = data_dir.join("logs");
    if fs::create_dir_all(&dir).is_err() {
        return;
    }
    if let Ok(mut file) = FILE.lock() {
        *file = Some(dir.join("wincare.log"));
    }
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let place = info
            .location()
            .map(|l| format!(" ({}:{})", l.file(), l.line()))
            .unwrap_or_default();
        let what = info
            .payload()
            .downcast_ref::<&str>()
            .map(|s| s.to_string())
            .or_else(|| info.payload().downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "pânico".into());
        write("ERROR", "panic", &format!("{what}{place}"));
        previous(info);
    }));
}

fn write(level: &str, scope: &str, message: &str) {
    let Some(file) = path() else { return };
    let text = format!("{}\n", line(now_ms(), level, scope, message));
    // Uma thread por vez mexe no arquivo (a trava também cobre a troca de arquivo).
    let Ok(_guard) = FILE.lock() else { return };
    if fs::metadata(&file).map(|m| m.len()).unwrap_or(0) > MAX_BYTES {
        let _ = fs::rename(&file, file.with_file_name("wincare.old.log"));
    }
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&file) {
        let _ = f.write_all(text.as_bytes());
    }
}

pub fn info(scope: &str, message: impl AsRef<str>) {
    write("INFO", scope, message.as_ref());
}

pub fn warn(scope: &str, message: impl AsRef<str>) {
    write("WARN", scope, message.as_ref());
}

pub fn error(scope: &str, message: impl AsRef<str>) {
    write("ERROR", scope, message.as_ref());
}

/** Erros e avisos da interface (como o console-message do Electron), com limite por minuto. */
pub fn renderer(level: &str, message: &str) {
    let minute = (now_ms() / 60_000) as u64;
    {
        let Ok(mut count) = RENDERER.lock() else {
            return;
        };
        if count.0 != minute {
            *count = (minute, 0);
        }
        if count.1 >= RENDERER_PER_MINUTE {
            return;
        }
        count.1 += 1;
    }
    let level = if level == "error" { "ERROR" } else { "WARN" };
    write(level, "renderer", message);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linha_igual_a_do_electron() {
        assert_eq!(
            line(1_796_774_400_000, "WARN", "updater", "sem\r\nrelease"),
            "[2026-12-09T00:00:00.000Z] [WARN] [updater] sem  release"
        );
        let long = "x".repeat(600);
        assert_eq!(clean(&long).chars().count(), MAX_MESSAGE + 1);
    }
}
