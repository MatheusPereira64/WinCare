// Tela Reparo (e as ferramentas da tela Disco), como o `wincare:run` do
// main.cjs (Electron), mas sem cmd.exe: cada ferramenta do catálogo vira um
// programa fixo do Windows (System32) com argumentos fixos. A saída é lida ao
// vivo e mandada linha a linha para a tela.
//
// Como administrador, este exe abre a si mesmo (`--elevated-tool=<id>
// --output-file=<log>`) e grava as linhas no log, que o app lê enquanto roda
// (o Electron fazia o mesmo com um .cmd e arquivos de saída).
//
// Também aqui: ponto de restauração (SRSetRestorePoint, sem PowerShell).
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use wmi::WMIConnection;

use crate::i18n::{t, tf};
use crate::storage;
use crate::wmi_info::{num, query, text};

/** Ferramentas do catálogo que rodam aqui (ids do tools.ts). */
pub const REPAIR_TOOLS: &[&str] = &[
    "sfc",
    "dism-check",
    "dism-scan",
    "dism-restore",
    "chkdsk",
    "chkdsk-fix",
    "wu-cache",
    "optimize-drives",
    "smart",
    "disk-space",
];

const MAX_LINES: usize = 300;
const LONG_REPAIR: Duration = Duration::from_secs(30 * 60);
/** Linhas de andamento ("Verificação 45% concluída") no máximo a cada 3 s. */
const PROGRESS_EVERY: Duration = Duration::from_secs(3);
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub fn system32() -> PathBuf {
    use windows::Win32::System::SystemInformation::GetSystemDirectoryW;
    let mut buf = [0u16; 260];
    // SAFETY: buffer local do tamanho informado.
    let n = unsafe { GetSystemDirectoryW(Some(&mut buf)) } as usize;
    if n > 0 && n < buf.len() {
        PathBuf::from(String::from_utf16_lossy(&buf[..n]))
    } else {
        PathBuf::from("C:\\Windows\\System32")
    }
}

/* ------------------------------ Texto da saída ------------------------------ */

/** Texto em uma página de código do Windows (ANSI ou OEM). */
fn codepage(bytes: &[u8], ansi: bool) -> String {
    use windows::Win32::Globalization::{
        MultiByteToWideChar, CP_ACP, CP_OEMCP, MULTI_BYTE_TO_WIDE_CHAR_FLAGS,
    };
    let page = if ansi { CP_ACP } else { CP_OEMCP };
    if bytes.is_empty() {
        return String::new();
    }
    // SAFETY: tamanho calculado na 1ª chamada; buffer local.
    unsafe {
        let n = MultiByteToWideChar(page, MULTI_BYTE_TO_WIDE_CHAR_FLAGS(0), bytes, None);
        if n <= 0 {
            return String::from_utf8_lossy(bytes).into_owned();
        }
        let mut wide = vec![0u16; n as usize];
        MultiByteToWideChar(
            page,
            MULTI_BYTE_TO_WIDE_CHAR_FLAGS(0),
            bytes,
            Some(&mut wide),
        );
        String::from_utf16_lossy(&wide)
    }
}

/**
 * Página ANSI (1252) ou OEM (850)? No Windows em português o DISM e o defrag
 * escrevem em OEM (ç = 0x87, á = 0xA0) e o CHKDSK em ANSI (ç = 0xE7, á =
 * 0xE1). Bytes 0x80–0xA5 quase só aparecem em OEM; 0xE0–0xFF são as letras
 * acentuadas minúsculas da ANSI. None: só ASCII, ainda não dá para saber.
 */
fn looks_ansi(bytes: &[u8]) -> Option<bool> {
    if bytes.iter().any(|b| (0x80..=0xA5).contains(b)) {
        Some(false)
    } else if bytes.iter().any(|b| *b >= 0xE0) {
        Some(true)
    } else {
        None
    }
}

/**
 * SFC grava UTF-16 quando a saída é redirecionada; os outros usam uma página
 * de código do Windows. Decide pelo começo da saída.
 */
#[derive(Default)]
struct Decoder {
    utf16: Option<bool>,
    ansi: Option<bool>,
    pending: Vec<u8>,
}

impl Decoder {
    fn push(&mut self, bytes: &[u8], last: bool) -> String {
        self.pending.extend_from_slice(bytes);
        if self.utf16.is_none() {
            if self.pending.starts_with(&[0xFF, 0xFE]) {
                self.pending.drain(..2);
                self.utf16 = Some(true);
            } else if self.pending.len() >= 16 || last {
                let sample = &self.pending[..self.pending.len().min(240)];
                let pairs = sample.len() / 2;
                let nuls = (1..sample.len())
                    .step_by(2)
                    .filter(|&i| sample[i] == 0)
                    .count();
                self.utf16 = Some(pairs > 0 && nuls * 100 > pairs * 65);
            } else {
                return String::new();
            }
        }
        let out = if self.utf16 == Some(true) {
            let even = self.pending.len() / 2 * 2;
            let units: Vec<u16> = self.pending[..even]
                .chunks(2)
                .map(|c| u16::from_le_bytes([c[0], c[1]]))
                .collect();
            self.pending.drain(..even);
            String::from_utf16_lossy(&units)
        } else {
            match std::str::from_utf8(&self.pending) {
                Ok(s) => {
                    let s = s.to_string();
                    self.pending.clear();
                    s
                }
                // Caractere UTF-8 cortado no fim do pedaço: espera o resto.
                Err(e) if e.error_len().is_none() && !last => {
                    let valid = e.valid_up_to();
                    let s = String::from_utf8_lossy(&self.pending[..valid]).into_owned();
                    self.pending.drain(..valid);
                    s
                }
                Err(_) => {
                    if self.ansi.is_none() {
                        self.ansi = looks_ansi(&self.pending);
                    }
                    let s = codepage(&self.pending, self.ansi == Some(true));
                    self.pending.clear();
                    s
                }
            }
        };
        out.replace('\0', "")
    }
}

/**
 * Corta em linhas. `\r` sozinho é a mesma linha sendo reescrita (andamento do
 * SFC/DISM/defrag): vira linha no máximo a cada 3 s, para a tela mostrar que
 * está andando sem encher o log.
 */
#[derive(Default)]
struct Lines {
    buf: String,
    cr: bool,
    progress_at: Option<Instant>,
    progress: String,
}

impl Lines {
    fn feed(&mut self, text: &str, out: &mut dyn FnMut(&str)) {
        for c in text.chars() {
            if self.cr && c != '\n' {
                let segment = std::mem::take(&mut self.buf);
                let segment = segment.trim();
                let due = self
                    .progress_at
                    .is_none_or(|at| at.elapsed() >= PROGRESS_EVERY);
                if !segment.is_empty() && due && segment != self.progress {
                    self.progress_at = Some(Instant::now());
                    self.progress = segment.to_string();
                    out(segment);
                }
            }
            self.cr = c == '\r';
            match c {
                '\r' => {}
                '\n' => self.end_line(out),
                c => self.buf.push(c),
            }
        }
    }

    fn end_line(&mut self, out: &mut dyn FnMut(&str)) {
        let line = std::mem::take(&mut self.buf);
        let line = line.trim();
        if !line.is_empty() && line != self.progress {
            out(line);
        }
        self.progress.clear();
    }

    fn finish(&mut self, out: &mut dyn FnMut(&str)) {
        self.end_line(out);
    }
}

/* ------------------------------ Rodar e ler ao vivo ------------------------------ */

/** Linhas para a tela, com limite (como o MAX_STREAM_LINES do Electron). */
struct Sink<'a> {
    out: &'a mut dyn FnMut(&str),
    sent: usize,
    last: String,
}

impl Sink<'_> {
    fn line(&mut self, line: &str) {
        self.last = line.to_string();
        if self.sent < MAX_LINES {
            (self.out)(line);
        } else if self.sent == MAX_LINES {
            (self.out)(&t(
                "[... saida truncada para manter a interface responsiva ...]",
            ));
        }
        self.sent += 1;
    }
}

/**
 * Roda o programa sem janela, manda cada linha de saída para `out` enquanto
 * roda e devolve (código, resultado). Passou do tempo: encerra o programa.
 */
pub fn run_streaming(
    exe: &Path,
    args: &[&str],
    stdin: Option<&str>,
    timeout: Duration,
    out: &mut dyn FnMut(&str),
) -> (i32, String) {
    use std::os::windows::process::CommandExt;
    let mut child = match Command::new(exe)
        .args(args)
        .stdin(if stdin.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
    {
        Ok(c) => c,
        Err(e) => return (1, e.to_string()),
    };
    if let (Some(text), Some(mut input)) = (stdin, child.stdin.take()) {
        let _ = input.write_all(text.as_bytes());
    }
    let (tx, rx) = mpsc::channel::<(usize, Vec<u8>)>();
    let readers: Vec<Box<dyn Read + Send>> = [
        child
            .stdout
            .take()
            .map(|s| Box::new(s) as Box<dyn Read + Send>),
        child
            .stderr
            .take()
            .map(|s| Box::new(s) as Box<dyn Read + Send>),
    ]
    .into_iter()
    .flatten()
    .collect();
    for (tag, mut reader) in readers.into_iter().enumerate() {
        let tx = tx.clone();
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 || tx.send((tag, buf[..n].to_vec())).is_err() {
                    break;
                }
            }
        });
    }
    drop(tx);
    let mut sink = Sink {
        out,
        sent: 0,
        last: String::new(),
    };
    let mut decoders = [Decoder::default(), Decoder::default()];
    let mut lines = [Lines::default(), Lines::default()];
    let started = Instant::now();
    loop {
        match rx.recv_timeout(Duration::from_millis(200)) {
            Ok((tag, bytes)) => {
                let text = decoders[tag].push(&bytes, false);
                lines[tag].feed(&text, &mut |l| sink.line(l));
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
        if started.elapsed() > timeout {
            let _ = child.kill();
            let secs = timeout.as_secs().to_string();
            sink.line(&tf(
                "[Tempo limite de {limitMs}s atingido — comando encerrado.]",
                &[("limitMs", secs.clone())],
            ));
            return (
                1,
                tf(
                    "Comando encerrado após {limitMs} segundos.",
                    &[("limitMs", secs)],
                ),
            );
        }
    }
    for tag in 0..2 {
        let text = decoders[tag].push(&[], true);
        lines[tag].feed(&text, &mut |l| sink.line(l));
        lines[tag].finish(&mut |l| sink.line(l));
    }
    let code = child.wait().ok().and_then(|s| s.code()).unwrap_or(1);
    let result = if !sink.last.is_empty() {
        sink.last.clone()
    } else if code == 0 {
        t("Comando concluído com êxito.")
    } else {
        tf(
            "O comando terminou com o código {code}.",
            &[("code", code.to_string())],
        )
    };
    (code, result)
}

/* ------------------------------ Ferramentas ------------------------------ */

/** Letra de "sim" do CHKDSK no idioma do Windows ("Agendar para a próxima reinicialização? (S/N)"). */
fn yes_letter() -> &'static str {
    use windows::Win32::Globalization::GetUserDefaultUILanguage;
    // SAFETY: sem argumentos.
    match unsafe { GetUserDefaultUILanguage() } & 0x3ff {
        0x16 | 0x0a | 0x10 => "S", // português, espanhol, italiano
        0x0c => "O",               // francês
        0x07 | 0x13 => "J",        // alemão, holandês
        _ => "Y",
    }
}

fn service(action: &str, name: &str, out: &mut dyn FnMut(&str)) -> i32 {
    let net = system32().join("net.exe");
    run_streaming(&net, &[action, name], None, Duration::from_secs(120), out).0
}

/**
 * Para o Windows Update, apaga SoftwareDistribution e catroot2 e liga de novo.
 * Também para o cryptsvc, que segura o catroot2 (no Electron o `rd` falhava
 * com ele ligado).
 */
fn clear_windows_update(out: &mut dyn FnMut(&str)) -> (i32, String) {
    let sys = system32();
    let windir = sys.parent().map(Path::to_path_buf).unwrap_or_default();
    let services = ["wuauserv", "bits", "cryptsvc"];
    for name in services {
        service("stop", name, out);
    }
    let mut failed = Vec::new();
    for dir in [windir.join("SoftwareDistribution"), sys.join("catroot2")] {
        out(&tf(
            "Apagando {path}…",
            &[("path", dir.to_string_lossy().into_owned())],
        ));
        match fs::remove_dir_all(&dir) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => {
                let msg = format!("{}: {e}", dir.to_string_lossy());
                out(&msg);
                failed.push(msg);
            }
        }
    }
    for name in services.iter().rev() {
        service("start", name, out);
    }
    if failed.is_empty() {
        (0, t("Cache do Windows Update limpo."))
    } else {
        (1, failed.join(" · "))
    }
}

/** Status SMART de cada disco (o mesmo do Get-CimInstance Win32_DiskDrive). */
fn smart_table(out: &mut dyn FnMut(&str)) -> (i32, String) {
    let Ok(con) = WMIConnection::new() else {
        return (1, t("Sem resposta do Windows."));
    };
    let rows = query(&con, "SELECT Model, Status, Size FROM Win32_DiskDrive");
    out(&format!(
        "{:<44} {:<10} {:>10}",
        t("Modelo"),
        "Status",
        "GB"
    ));
    for r in &rows {
        out(&format!(
            "{:<44} {:<10} {:>10}",
            text(r.get("Model")).unwrap_or_default(),
            text(r.get("Status")).unwrap_or_default(),
            (num(r.get("Size")).unwrap_or(0.0) / 1_073_741_824.0).round()
        ));
    }
    let bad = rows
        .iter()
        .filter(|r| text(r.get("Status")).is_some_and(|s| !s.eq_ignore_ascii_case("OK")))
        .count();
    let result = if bad == 0 {
        tf(
            "{n} disco(s) com status OK.",
            &[("n", rows.len().to_string())],
        )
    } else {
        tf(
            "{n} disco(s) com problema no status SMART.",
            &[("n", bad.to_string())],
        )
    };
    (0, result)
}

/** Espaço livre e total das unidades fixas. */
fn disk_space_table(out: &mut dyn FnMut(&str)) -> (i32, String) {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::GetDriveTypeW;
    const DRIVE_FIXED: u32 = 3;
    let gb = |b: u64| format!("{:.1}", b as f64 / 1_073_741_824.0);
    out(&format!(
        "{:<8} {:>12} {:>12}",
        t("Unidade"),
        t("Livre (GB)"),
        t("Total (GB)")
    ));
    let mut count = 0;
    for (letter, total, free) in storage::drives() {
        let root: Vec<u16> = format!("{letter}:\\").encode_utf16().chain([0]).collect();
        // SAFETY: caminho terminado em zero.
        if unsafe { GetDriveTypeW(PCWSTR(root.as_ptr())) } != DRIVE_FIXED {
            continue;
        }
        count += 1;
        out(&format!(
            "{:<8} {:>12} {:>12}",
            format!("{letter}:"),
            gb(free),
            gb(total)
        ));
    }
    (
        0,
        tf("{n} unidade(s) listadas.", &[("n", count.to_string())]),
    )
}

/** Roda a ferramenta `id` aqui mesmo (já como administrador, se ela pedir). */
pub fn run_tool(id: &str, out: &mut dyn FnMut(&str)) -> (i32, String) {
    let sys = system32();
    let dism = sys.join("Dism.exe");
    let image = |step: &'static str| ["/Online", "/Cleanup-Image", step];
    match id {
        "sfc" => run_streaming(&sys.join("sfc.exe"), &["/scannow"], None, LONG_REPAIR, out),
        "dism-check" => run_streaming(&dism, &image("/CheckHealth"), None, LONG_REPAIR, out),
        "dism-scan" => run_streaming(&dism, &image("/ScanHealth"), None, LONG_REPAIR, out),
        "dism-restore" => run_streaming(&dism, &image("/RestoreHealth"), None, LONG_REPAIR, out),
        "chkdsk" => run_streaming(&sys.join("chkdsk.exe"), &["C:"], None, LONG_REPAIR, out),
        "chkdsk-fix" => {
            // C: está em uso: o CHKDSK pergunta se agenda para a próxima reinicialização.
            let answer = format!("{}\r\n", yes_letter());
            run_streaming(
                &sys.join("chkdsk.exe"),
                &["C:", "/f"],
                Some(&answer),
                LONG_REPAIR,
                out,
            )
        }
        "optimize-drives" => run_streaming(
            &sys.join("defrag.exe"),
            &["/C", "/O", "/U", "/V"],
            None,
            LONG_REPAIR,
            out,
        ),
        "wu-cache" => clear_windows_update(out),
        "smart" => smart_table(out),
        "disk-space" => disk_space_table(out),
        _ => (1, t("Ferramenta desconhecida.")),
    }
}

/* ------------------------------ Ponto de restauração ------------------------------ */

/** Só letras, números e pontuação simples: a descrição aparece no Restaurar Sistema. */
pub fn sanitize_description(value: &str) -> String {
    let clean: String = value
        .chars()
        .filter(|c| c.is_alphanumeric() || " .,_()/-".contains(*c))
        .take(48)
        .collect();
    let clean = clean.trim().to_string();
    if clean.is_empty() {
        "manutenção".into()
    } else {
        clean
    }
}

/** Dias desde 1970-01-01 (calendário civil). */
pub fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/** "20261209143000.000000-000" (data do WMI, UTC) → ms desde 1970. */
fn wmi_time_ms(s: &str) -> Option<i64> {
    let n = |a: usize, b: usize| s.get(a..b)?.parse::<i64>().ok();
    let days = days_from_civil(n(0, 4)?, n(4, 6)?, n(6, 8)?);
    Some(((days * 24 + n(8, 10)?) * 60 + n(10, 12)?) * 60_000 + n(12, 14)? * 1000)
}

pub fn iso(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000);
    let rest = ms.rem_euclid(86_400_000) / 1000;
    // Inverso de days_from_civil.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.000Z",
        rest / 3600,
        rest / 60 % 60,
        rest % 60
    )
}

/** Ponto mais recente: (número, criado em ms). */
fn latest_point() -> Option<(i64, i64)> {
    let con = WMIConnection::with_namespace_path("ROOT\\default").ok()?;
    query(
        &con,
        "SELECT SequenceNumber, CreationTime FROM SystemRestore",
    )
    .iter()
    .filter_map(|r| {
        Some((
            num(r.get("SequenceNumber"))? as i64,
            wmi_time_ms(&text(r.get("CreationTime"))?)?,
        ))
    })
    .max_by_key(|(seq, _)| *seq)
}

fn now_ms() -> i64 {
    crate::forgotten::now_ms() as i64
}

/**
 * Cria o ponto (precisa de administrador). O Windows deixa um a cada 24 h e
 * ignora os outros sem erro: compara o mais recente antes e depois, e aceita
 * um ponto de menos de 24 h (como o Electron).
 */
pub fn create_restore_point(description: &str) -> Value {
    use windows::Win32::System::Restore::{
        SRSetRestorePointW, BEGIN_SYSTEM_CHANGE, END_SYSTEM_CHANGE, MODIFY_SETTINGS,
        RESTOREPOINTINFOW, STATEMGRSTATUS,
    };
    let before = latest_point();
    // A estrutura é "packed": monta o texto fora dela.
    let mut text16 = [0u16; 256];
    let desc = format!("WinCare - {}", sanitize_description(description));
    for (slot, unit) in text16.iter_mut().zip(desc.encode_utf16().take(255)) {
        *slot = unit;
    }
    let mut info = RESTOREPOINTINFOW {
        dwEventType: BEGIN_SYSTEM_CHANGE,
        dwRestorePtType: MODIFY_SETTINGS,
        llSequenceNumber: 0,
        szDescription: text16,
    };
    let mut status = STATEMGRSTATUS::default();
    // SAFETY: estruturas locais preenchidas acima.
    let ok = unsafe { SRSetRestorePointW(&info, &mut status) }.as_bool();
    if !ok {
        // 1058 = serviço desativado (Proteção do Sistema desligada).
        let code = { status.nStatus };
        let message = if code.0 == 1058 {
            t("A Proteção do Sistema parece estar desativada.")
        } else {
            windows::core::Error::from(code.to_hresult()).message()
        };
        return json!({ "ok": false, "status": "failed", "message": message });
    }
    info.dwEventType = END_SYSTEM_CHANGE;
    info.llSequenceNumber = status.llSequenceNumber;
    let mut end = STATEMGRSTATUS::default();
    // SAFETY: idem; fecha o ponto aberto acima.
    let _ = unsafe { SRSetRestorePointW(&info, &mut end) };
    match latest_point() {
        None => json!({
            "ok": false,
            "status": "failed",
            "message": t("A Proteção do Sistema parece estar desativada."),
        }),
        Some((seq, at)) if before.is_none_or(|(old, _)| seq > old) => json!({
            "ok": true,
            "status": "created",
            "createdAt": iso(at),
            "message": t("Ponto de restauração criado."),
        }),
        Some((_, at)) if now_ms() - at < 24 * 3_600_000 => json!({
            "ok": true,
            "status": "recent",
            "createdAt": iso(at),
            "message": t("Já existe um ponto de restauração das últimas 24 horas."),
        }),
        Some(_) => json!({
            "ok": false,
            "status": "failed",
            "message": t("O Windows não criou o ponto de restauração."),
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lines_of(chunks: &[&[u8]]) -> Vec<String> {
        let (mut dec, mut lines) = (Decoder::default(), Lines::default());
        let mut out = Vec::new();
        for c in chunks {
            let text = dec.push(c, false);
            lines.feed(&text, &mut |l| out.push(l.to_string()));
        }
        let text = dec.push(&[], true);
        lines.feed(&text, &mut |l| out.push(l.to_string()));
        lines.finish(&mut |l| out.push(l.to_string()));
        out
    }

    #[test]
    fn utf16_do_sfc() {
        let text = "Iniciando verificação.\r\nVerificação 5% concluída.\rVerificação 100% concluída.\r\nFim\r\n";
        let bytes: Vec<u8> = text.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        let (a, b) = bytes.split_at(33); // corta no meio de um caractere
        let out = lines_of(&[a, b]);
        assert_eq!(out[0], "Iniciando verificação.");
        assert_eq!(out[1], "Verificação 5% concluída.");
        assert_eq!(out.last().unwrap(), "Fim");
        assert!(out.contains(&"Verificação 100% concluída.".to_string()));
    }

    #[test]
    fn utf8_cortado_e_andamento_limitado() {
        let text = "ação 1%\ração 2%\ração 3%\r\nok\n";
        let bytes = text.as_bytes();
        let out = lines_of(&[&bytes[..2], &bytes[2..]]);
        // 1% sai na hora; 2% é engolido (menos de 3 s); 3% fecha a linha.
        assert_eq!(out, ["ação 1%", "ação 3%", "ok"]);
    }

    #[test]
    fn pagina_ansi_ou_oem() {
        // "você não" em ANSI 1252 (CHKDSK) e "operações" em OEM 850 (DISM).
        let ansi = lines_of(&[b"voc\xEA n\xE3o\r\n"]);
        let oem = lines_of(&[b"opera\x87\xE4es\r\n"]);
        if unsafe { windows::Win32::Globalization::GetACP() } == 1252 {
            assert_eq!(ansi, ["você não"]);
        }
        if unsafe { windows::Win32::Globalization::GetOEMCP() } == 850 {
            assert_eq!(oem, ["operações"]);
        }
    }

    #[test]
    fn descricao_e_datas() {
        assert_eq!(
            sanitize_description("antes de \"remover\" <x>; rm"),
            "antes de remover x rm"
        );
        assert_eq!(sanitize_description("   "), "manutenção");
        let ms = wmi_time_ms("20261209143005.000000-000").unwrap();
        assert_eq!(iso(ms), "2026-12-09T14:30:05.000Z");
        assert_eq!(iso(0), "1970-01-01T00:00:00.000Z");
    }

    #[test]
    fn saida_de_programa_ao_vivo() {
        let cmd = system32().join("cmd.exe");
        let mut lines = Vec::new();
        let (code, result) = run_streaming(
            &cmd,
            &["/c", "echo um&& echo dois&& exit 3"],
            None,
            Duration::from_secs(20),
            &mut |l| lines.push(l.to_string()),
        );
        assert_eq!(lines, ["um", "dois"]);
        assert_eq!((code, result.as_str()), (3, "dois"));
    }
}
