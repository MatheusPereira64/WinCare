// Atualizador, como updater.cjs (Electron) + update-apply.cjs, para um exe só:
//
// 1) consulta os releases do GitHub e escolhe o mais novo (estável primeiro);
// 2) baixa o WinCare-Tauri-Windows-x64.exe do release (progresso na tela) e
//    confere o tamanho e o SHA-256 que o GitHub publica para o arquivo;
// 3) abre o exe NOVO com --apply-update e fecha este app;
// 4) o exe novo espera este fechar, guarda o atual como <exe>.old, se copia no
//    lugar e abre a versão nova, que avisa quando a janela carregou;
// 5) sem o aviso em 60 s: fecha a versão nova, devolve o <exe>.old e abre a
//    versão anterior avisando que a atualização voltou.
//
// Diferente do Electron não há ZIP para extrair (nem PowerShell) nem
// "atualização pequena": o exe inteiro tem ~11 MB.
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::i18n::{t, tf};

const OWNER: &str = "MatheusPereira64";
const REPO: &str = "WinCare";
pub const ASSET_NAME: &str = "WinCare-Windows-x64.exe";
const USER_AGENT: &str = "WinCare-Updater";

const APPLY_ARG: &str = "--apply-update";
pub const OK_ARG: &str = "--update-ok-file";
pub const ROLLED_BACK_ARG: &str = "--update-rolled-back";
const WAIT_EXIT: Duration = Duration::from_secs(30);
const COPY_ATTEMPTS: u32 = 20;
const COPY_RETRY: Duration = Duration::from_millis(750);
/** Quanto a versão nova tem para abrir antes de voltarmos para a anterior. */
const STARTUP_OK: Duration = Duration::from_secs(60);

fn releases_page() -> String {
    format!("https://github.com/{OWNER}/{REPO}/releases")
}

/* ------------------------------ Versões ------------------------------ */

fn strip_version(tag: &str) -> &str {
    tag.trim().trim_start_matches(['v', 'V'])
}

/** SemVer simples (1.2.3): negativo, zero ou positivo, como compareVersions. */
pub fn compare_versions(a: &str, b: &str) -> std::cmp::Ordering {
    let parts = |v: &str| -> Vec<u64> {
        strip_version(v)
            .split(['.', '+', '-'])
            .map(|p| {
                p.chars()
                    .take_while(char::is_ascii_digit)
                    .collect::<String>()
                    .parse()
                    .unwrap_or(0)
            })
            .collect()
    };
    let (pa, pb) = (parts(a), parts(b));
    for i in 0..pa.len().max(pb.len()) {
        let (x, y) = (pa.get(i).unwrap_or(&0), pb.get(i).unwrap_or(&0));
        if x != y {
            return x.cmp(y);
        }
    }
    std::cmp::Ordering::Equal
}

/** Release publicado mais novo (sem rascunhos; estável antes de pré-lançamento). */
fn pick_best_release(list: &[Value]) -> Option<&Value> {
    let published: Vec<&Value> = list
        .iter()
        .filter(|r| r.get("draft").and_then(Value::as_bool) != Some(true))
        .filter(|r| r.get("tag_name").and_then(Value::as_str).is_some())
        .collect();
    let stable: Vec<&Value> = published
        .iter()
        .copied()
        .filter(|r| r.get("prerelease").and_then(Value::as_bool) != Some(true))
        .collect();
    let pool = if stable.is_empty() { published } else { stable };
    pool.into_iter().max_by(|a, b| {
        compare_versions(
            a["tag_name"].as_str().unwrap_or(""),
            b["tag_name"].as_str().unwrap_or(""),
        )
    })
}

/** Rodando de target\debug ou target\release (desenvolvimento): sem trocar o exe. */
fn is_dev_build() -> bool {
    crate::identity::is_dev_build()
}

fn release_to_info(release: &Value, current: &str) -> Value {
    let tag = release["tag_name"].as_str().unwrap_or("");
    let latest = strip_version(tag).to_string();
    let asset = release["assets"]
        .as_array()
        .and_then(|list| list.iter().find(|a| a["name"].as_str() == Some(ASSET_NAME)));
    let download = asset.and_then(|a| a["browser_download_url"].as_str());
    let html = release["html_url"]
        .as_str()
        .filter(|u| u.starts_with(&format!("https://github.com/{OWNER}/{REPO}/")))
        .map(str::to_string)
        .unwrap_or_else(releases_page);
    let packaged = !is_dev_build();
    json!({
        "ok": true,
        "currentVersion": current,
        "latestVersion": latest,
        "updateAvailable": compare_versions(current, &latest).is_lt(),
        "releaseName": release["name"].as_str().filter(|n| !n.is_empty()).map(str::to_string).unwrap_or_else(|| format!("WinCare {tag}")),
        "releaseNotes": release["body"].as_str().map(|b| b.chars().take(4000).collect::<String>()).unwrap_or_default(),
        "htmlUrl": html,
        "downloadUrl": download,
        "assetName": asset.map(|_| ASSET_NAME),
        "assetSize": asset.and_then(|a| a["size"].as_u64()),
        "canAutoUpdate": packaged && download.is_some(),
        "packaged": packaged,
    })
}

fn unavailable(current: &str, reason: &str, message: String) -> Value {
    crate::log::warn("updater", format!("Verificação: {reason} {message}"));
    json!({
        "ok": false,
        "currentVersion": current,
        "latestVersion": "",
        "updateAvailable": false,
        "canAutoUpdate": false,
        "packaged": !is_dev_build(),
        "htmlUrl": releases_page(),
        "reason": reason,
        "message": message,
    })
}

/* ------------------------------ HTTP ------------------------------ */

pub(crate) fn agent() -> ureq::Agent {
    use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
    ureq::Agent::config_builder()
        // HTTPS pelo Windows (schannel e os certificados do sistema).
        .tls_config(
            TlsConfig::builder()
                .provider(TlsProvider::NativeTls)
                .root_certs(RootCerts::PlatformVerifier)
                .build(),
        )
        .http_status_as_error(false)
        .timeout_connect(Some(Duration::from_secs(15)))
        .timeout_recv_response(Some(Duration::from_secs(30)))
        .user_agent(USER_AGENT)
        .build()
        .new_agent()
}

/**
 * Lista de releases: GitHub, ou WINCARE_UPDATE_FEED (só endereço local, para o
 * teste de atualização de tests/tauri/test-update.cjs) no mesmo formato.
 */
fn releases_url() -> String {
    if let Ok(feed) = std::env::var("WINCARE_UPDATE_FEED") {
        if feed.starts_with("http://127.0.0.1:") || feed.starts_with("http://localhost:") {
            return feed;
        }
    }
    format!("https://api.github.com/repos/{OWNER}/{REPO}/releases?per_page=15")
}

fn fetch_releases() -> Result<Vec<Value>, (u16, String)> {
    let mut req = agent()
        .get(&releases_url())
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28");
    // Token opcional (repo privado ou limite de consultas). Nunca embutido no exe.
    if let Ok(token) =
        std::env::var("WINCARE_GITHUB_TOKEN").or_else(|_| std::env::var("GITHUB_TOKEN"))
    {
        req = req.header("Authorization", &format!("Bearer {token}"));
    }
    let mut res = req.call().map_err(|e| (0, e.to_string()))?;
    let status = res.status().as_u16();
    let body = res
        .body_mut()
        .read_to_string()
        .map_err(|e| (status, e.to_string()))?;
    if status >= 400 {
        return Err((status, body.chars().take(200).collect()));
    }
    serde_json::from_str(&body).map_err(|e| (status, e.to_string()))
}

pub fn check_for_update(current: &str) -> Value {
    match fetch_releases() {
        Ok(list) => match pick_best_release(&list) {
            Some(release) => release_to_info(release, current),
            None => unavailable(
                current,
                "not-found",
                t("Nenhum release publicado encontrado (repo privado, ainda sem release, ou só draft)."),
            ),
        },
        Err((404, _)) => unavailable(
            current,
            "not-found",
            t("Não foi possível consultar releases. Se o repositório for privado, torne-o público ou defina WINCARE_GITHUB_TOKEN. Confira também se o release já foi publicado."),
        ),
        Err((401 | 403, _)) => unavailable(
            current,
            "auth",
            t("Sem permissão para ler releases do GitHub. Use um token com acesso de leitura ou deixe o repositório público."),
        ),
        Err((_, message)) => unavailable(current, "failed", message),
    }
}

/** SHA-256 que o GitHub publica para o arquivo ("sha256:…"), se houver. */
fn asset_digest(release: &Value) -> Option<String> {
    release["assets"]
        .as_array()?
        .iter()
        .find(|a| a["name"].as_str() == Some(ASSET_NAME))?["digest"]
        .as_str()?
        .strip_prefix("sha256:")
        .map(str::to_lowercase)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/** Baixa `url` em `dest`, conferindo tamanho e SHA-256; `progress(recebido, total)`. */
fn download(
    url: &str,
    dest: &Path,
    expected_size: Option<u64>,
    expected_sha: Option<&str>,
    progress: &dyn Fn(u64, u64),
) -> Result<(), String> {
    let mut res = agent().get(url).call().map_err(|e| e.to_string())?;
    let status = res.status().as_u16();
    if status >= 400 {
        return Err(tf(
            "Falha no download (HTTP {statusCode}).",
            &[("statusCode", status.to_string())],
        ));
    }
    let total = res
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok())
        .or(expected_size)
        .unwrap_or(0);
    let mut reader = res
        .body_mut()
        .with_config()
        .limit(512 * 1024 * 1024)
        .reader();
    let mut file = fs::File::create(dest).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    let mut received = 0u64;
    let mut last = Instant::now();
    loop {
        let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        hasher.update(&buf[..n]);
        received += n as u64;
        if last.elapsed() > Duration::from_millis(150) {
            progress(received, total);
            last = Instant::now();
        }
    }
    file.flush().map_err(|e| e.to_string())?;
    drop(file);
    let fail = |msg: String| {
        let _ = fs::remove_file(dest);
        Err(msg)
    };
    if expected_size.is_some_and(|size| size != received) {
        return fail(t("O arquivo baixado está incompleto."));
    }
    if let Some(expected) = expected_sha {
        if hex(&hasher.finalize()) != expected {
            return fail(t(
                "O arquivo baixado não confere com o publicado no release.",
            ));
        }
    }
    // Um exe do Windows começa com "MZ".
    let mut head = [0u8; 2];
    if fs::File::open(dest)
        .and_then(|mut f| f.read_exact(&mut head))
        .is_err()
        || &head != b"MZ"
    {
        return fail(t("O arquivo baixado não é um programa do Windows."));
    }
    Ok(())
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

/**
 * Botão "Atualizar agora": baixa e abre o exe novo para trocar este. Devolve o
 * resultado para a tela; com `ok` o app fecha logo depois (quem chama fecha).
 */
pub fn download_and_apply(current: &str, progress: &dyn Fn(Value)) -> (Value, Option<PathBuf>) {
    if is_dev_build() {
        return (
            json!({
                "ok": false,
                "reason": "auto-update-unavailable",
                "message": t("Atualização automática só está disponível no app instalado (ZIP). Em desenvolvimento, baixe o release manualmente."),
            }),
            None,
        );
    }
    progress(json!({ "phase": "check", "percent": 0 }));
    let release = match fetch_releases() {
        Ok(list) => pick_best_release(&list).cloned(),
        Err(_) => None,
    };
    let Some(release) = release else {
        return (check_for_update(current), None);
    };
    let info = release_to_info(&release, current);
    if info["updateAvailable"] != json!(true) {
        return (
            json!({ "ok": false, "reason": "up-to-date", "message": t("Você já está na versão mais recente."), "info": info }),
            None,
        );
    }
    let Some(url) = info["downloadUrl"].as_str() else {
        return (
            json!({
                "ok": false,
                "reason": "missing-asset",
                "message": tf("Release encontrado, mas o arquivo {ASSET_NAME} não está disponível.", &[("ASSET_NAME", ASSET_NAME.into())]),
                "info": info,
            }),
            None,
        );
    };
    let work = std::env::temp_dir().join(format!("wincare-tauri-update-{}", now_ms()));
    let new_exe = work.join(ASSET_NAME);
    let result = fs::create_dir_all(&work).map_err(|e| e.to_string()).and_then(|_| {
        progress(json!({ "phase": "download", "percent": 1 }));
        download(
            url,
            &new_exe,
            info["assetSize"].as_u64(),
            asset_digest(&release).as_deref(),
            &|received, total| {
                if let Some(percent) = (received * 100).checked_div(total) {
                    progress(json!({ "phase": "download", "percent": percent.min(99), "received": received, "total": total }));
                }
            },
        )
    });
    if let Err(message) = result {
        let _ = fs::remove_dir_all(&work);
        return (
            json!({ "ok": false, "reason": "failed", "message": message }),
            None,
        );
    }
    progress(json!({ "phase": "apply", "percent": 100 }));
    let latest = info["latestVersion"].as_str().unwrap_or("").to_string();
    (
        json!({
            "ok": true,
            "reason": "applying",
            "message": tf("Atualizando para {latestVersion}. O WinCare vai fechar e reabrir.", &[("latestVersion", latest)]),
            "info": info,
            "logFile": work.join("apply.log").to_string_lossy(),
        }),
        Some(new_exe),
    )
}

/** Abre o exe novo em modo de troca (ele espera este processo fechar). */
pub fn launch_apply(new_exe: &Path) -> std::io::Result<()> {
    let install = std::env::current_exe()?;
    let log = new_exe.with_file_name("apply.log");
    Command::new(new_exe)
        .arg(APPLY_ARG)
        .arg(format!("--install-path={}", install.display()))
        .arg(format!("--old-pid={}", std::process::id()))
        .arg(format!("--log-file={}", log.display()))
        .spawn()
        .map(|_| ())
}

/* ------------------------------ Troca do exe ------------------------------ */

pub struct ApplyArgs {
    install: PathBuf,
    pid: u32,
    log: PathBuf,
    /** Pasta do WinCare em Electron que está sendo substituído (`--install-dir`). */
    electron_dir: Option<PathBuf>,
}

/**
 * Arquivos do WinCare em Electron (a pasta do app empacotado). Depois que o
 * WinCare em Tauri abre no lugar dele, só estes nomes são apagados: nada que
 * o usuário tenha posto na pasta.
 */
const ELECTRON_FILES: [&str; 18] = [
    "LICENSE",
    "LICENSES.chromium.html",
    "chrome_100_percent.pak",
    "chrome_200_percent.pak",
    "d3dcompiler_47.dll",
    "dxcompiler.dll",
    "dxil.dll",
    "ffmpeg.dll",
    "icudtl.dat",
    "libEGL.dll",
    "libGLESv2.dll",
    "resources.pak",
    "snapshot_blob.bin",
    "v8_context_snapshot.bin",
    "version",
    "vk_swiftshader.dll",
    "vk_swiftshader_icd.json",
    "vulkan-1.dll",
];
const ELECTRON_DIRS: [&str; 2] = ["locales", "resources"];

/** Apaga o que sobrou do Electron (o exe já é o do Tauri). */
fn remove_electron_files(dir: &Path, log: &mut dyn FnMut(String)) {
    let mut removed = 0;
    for name in ELECTRON_FILES {
        if fs::remove_file(dir.join(name)).is_ok() {
            removed += 1;
        }
    }
    for name in ELECTRON_DIRS {
        if fs::remove_dir_all(dir.join(name)).is_ok() {
            removed += 1;
        }
    }
    log(format!("Arquivos do Electron removidos: {removed}."));
}

/** Argumentos do modo de troca (None se o exe não foi aberto para isso). */
pub fn parse_apply_args(args: &[String]) -> Option<ApplyArgs> {
    if !args.iter().any(|a| a == APPLY_ARG) {
        return None;
    }
    let value = |name: &str| {
        let prefix = format!("--{name}=");
        args.iter()
            .find_map(|a| a.strip_prefix(&prefix).map(str::to_string))
            .unwrap_or_default()
    };
    // O atualizador do Electron manda a pasta do app (`--install-dir`): o
    // WinCare em Tauri entra no lugar do WinCare.exe dela.
    let electron_dir = Some(PathBuf::from(value("install-dir"))).filter(|d| d.is_absolute());
    let install = match &electron_dir {
        Some(dir) if value("install-path").is_empty() => dir.join("WinCare.exe"),
        _ => PathBuf::from(value("install-path")),
    };
    if !install.is_absolute() || install.extension().and_then(|e| e.to_str()) != Some("exe") {
        return None;
    }
    let log = match value("log-file") {
        l if Path::new(&l).is_absolute() => PathBuf::from(l),
        _ => std::env::temp_dir().join(format!("wincare-apply-{}.log", now_ms())),
    };
    Some(ApplyArgs {
        install,
        pid: value("old-pid").parse().unwrap_or(0),
        log,
        electron_dir: electron_dir.filter(|_| value("install-path").is_empty()),
    })
}

/** Valor de `--nome=valor` (só caminho absoluto para o arquivo de sinal). */
pub fn arg_value(args: &[String], name: &str) -> Option<String> {
    let prefix = format!("{name}=");
    args.iter()
        .find_map(|a| a.strip_prefix(&prefix).map(str::to_string))
}

#[link(name = "kernel32")]
extern "system" {
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> isize;
    fn WaitForSingleObject(handle: isize, ms: u32) -> u32;
    fn TerminateProcess(handle: isize, code: u32) -> i32;
    fn CloseHandle(handle: isize) -> i32;
}

const SYNCHRONIZE: u32 = 0x0010_0000;
const PROCESS_TERMINATE: u32 = 0x0001;
const WAIT_OBJECT_0: u32 = 0;

/** Espera o processo fechar; passou do limite, encerra à força. */
fn wait_for_exit(pid: u32, timeout: Duration, log: &mut dyn FnMut(String)) {
    if pid == 0 {
        return;
    }
    // SAFETY: handle de processo aberto e fechado aqui; 0 = processo já saiu.
    unsafe {
        let h = OpenProcess(SYNCHRONIZE | PROCESS_TERMINATE, 0, pid);
        if h == 0 {
            return;
        }
        if WaitForSingleObject(h, timeout.as_millis() as u32) != WAIT_OBJECT_0 {
            log(format!(
                "O WinCare antigo (PID {pid}) não fechou: encerrando à força."
            ));
            TerminateProcess(h, 1);
            WaitForSingleObject(h, 5000);
        }
        CloseHandle(h);
    }
}

/** Tenta de novo enquanto o arquivo estiver em uso (antivírus, app saindo). */
fn retry(
    what: &str,
    log: &mut dyn FnMut(String),
    mut op: impl FnMut() -> std::io::Result<()>,
) -> bool {
    for i in 1..=COPY_ATTEMPTS {
        match op() {
            Ok(()) => return true,
            Err(e) => {
                log(format!(
                    "{what}: tentativa {i}/{COPY_ATTEMPTS} falhou ({e})."
                ));
                std::thread::sleep(COPY_RETRY);
            }
        }
    }
    false
}

fn kill_tree(pid: u32) {
    // /T fecha também os processos do WebView2 da versão que não abriu.
    let _ = Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .status();
}

fn ok_wait() -> Duration {
    // WINCARE_UPDATE_OK_WAIT_MS: só para o teste de "versão nova que não abre".
    std::env::var("WINCARE_UPDATE_OK_WAIT_MS")
        .ok()
        .and_then(|v| v.parse().ok())
        .filter(|ms| (3000..=120_000).contains(ms))
        .map(Duration::from_millis)
        .unwrap_or(STARTUP_OK)
}

/** Roda a troca como o exe novo. Devolve o código de saída. */
pub fn run_apply(args: ApplyArgs) -> i32 {
    let mut lines: Vec<String> = Vec::new();
    let log_path = args.log.clone();
    let mut log = move |line: String| {
        lines.push(line);
        let _ = fs::write(&log_path, lines.join("\r\n"));
    };
    let Ok(source) = std::env::current_exe() else {
        return 1;
    };
    let install = args.install;
    let backup = install.with_extension("exe.old");
    let version = env!("CARGO_PKG_VERSION");
    log(format!(
        "Atualizando {} com {}.",
        install.display(),
        source.display()
    ));

    wait_for_exit(args.pid, WAIT_EXIT, &mut log);

    // Cópia de segurança: o exe atual vira <exe>.old (rename, sem copiar).
    let _ = fs::remove_file(&backup);
    if install.exists()
        && !retry("Cópia de segurança", &mut log, || {
            fs::rename(&install, &backup)
        })
    {
        log("Não foi possível guardar a versão atual; atualização cancelada.".into());
        let _ = Command::new(&install).spawn();
        return 1;
    }
    if !retry("Cópia da versão nova", &mut log, || {
        fs::copy(&source, &install).map(|_| ())
    }) {
        log("Cópia falhou; voltando para a versão anterior.".into());
        let _ = fs::remove_file(&install);
        let _ = fs::rename(&backup, &install);
        let _ = Command::new(&install)
            .arg(format!("{ROLLED_BACK_ARG}={version}"))
            .spawn();
        return 1;
    }
    log("Versão nova copiada.".into());

    // Abre a versão nova e espera o sinal de que a janela carregou.
    let ok_file = source.with_file_name("update-ok.txt");
    let _ = fs::remove_file(&ok_file);
    let child = Command::new(&install)
        .arg(format!("{OK_ARG}={}", ok_file.display()))
        .spawn();
    let pid = child.as_ref().map(|c| c.id()).unwrap_or(0);
    let wait = ok_wait();
    let started = Instant::now();
    while started.elapsed() < wait && !ok_file.exists() {
        std::thread::sleep(Duration::from_millis(500));
    }
    if ok_file.exists() {
        log(format!("Versão {version} abriu. Atualização concluída."));
        let _ = retry("Limpeza da cópia de segurança", &mut log, || {
            fs::remove_file(&backup)
        });
        if let Some(dir) = &args.electron_dir {
            remove_electron_files(dir, &mut log);
        }
        return 0;
    }

    log(format!(
        "A versão nova não abriu em {} s; voltando para a anterior.",
        wait.as_secs()
    ));
    kill_tree(pid);
    std::thread::sleep(Duration::from_millis(1000));
    let restored = retry("Restauração", &mut log, || {
        if install.exists() {
            fs::remove_file(&install)?;
        }
        fs::rename(&backup, &install)
    });
    log(if restored {
        "Versão anterior restaurada.".into()
    } else {
        "Falha ao restaurar a versão anterior.".into()
    });
    let _ = Command::new(&install)
        .arg(format!("{ROLLED_BACK_ARG}={version}"))
        .spawn();
    2
}

/* ------------------------------ Avisos ------------------------------ */

#[link(name = "user32")]
extern "system" {
    fn MessageBoxW(hwnd: isize, text: *const u16, caption: *const u16, kind: u32) -> i32;
}

#[link(name = "shell32")]
extern "system" {
    fn ShellExecuteW(
        hwnd: isize,
        op: *const u16,
        file: *const u16,
        params: *const u16,
        dir: *const u16,
        show: i32,
    ) -> isize;
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}

/** "A atualização voltou" (o Electron mostra a mesma mensagem). Não bloqueia. */
pub fn show_rolled_back(failed_version: String) {
    crate::log::warn("updater", format!("Atualização desfeita: {failed_version}"));
    std::thread::spawn(move || {
        let title = t("Atualização desfeita");
        let text = format!(
            "{}\n\n{}",
            tf(
                "A versão {updateRolledBack} não abriu corretamente neste PC.",
                &[("updateRolledBack", failed_version.chars().take(40).collect())],
            ),
            t("O WinCare voltou sozinho para a versão anterior e seus dados não foram afetados. Tente de novo mais tarde ou baixe o ZIP da página de releases."),
        );
        // SAFETY: textos terminados em zero; MB_ICONWARNING | MB_SETFOREGROUND.
        unsafe {
            MessageBoxW(
                0,
                wide(&text).as_ptr(),
                wide(&title).as_ptr(),
                0x30 | 0x10000,
            )
        };
    });
}

/** Abre a página de releases no navegador padrão (só endereços do repositório). */
pub fn open_release_page(url: &str) -> bool {
    let url = if url.starts_with(&format!("https://github.com/{OWNER}/{REPO}/")) {
        url.to_string()
    } else {
        releases_page()
    };
    // SAFETY: textos terminados em zero; SW_SHOWNORMAL.
    unsafe {
        ShellExecuteW(
            0,
            wide("open").as_ptr(),
            wide(&url).as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        ) > 32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versoes() {
        use std::cmp::Ordering::*;
        assert_eq!(compare_versions("1.3.0", "v1.3.1"), Less);
        assert_eq!(compare_versions("1.10.0", "1.9.9"), Greater);
        assert_eq!(compare_versions("v1.3", "1.3.0"), Equal);
    }

    #[test]
    fn escolhe_o_release_estavel_mais_novo() {
        let list = vec![
            json!({ "tag_name": "v1.4.0", "prerelease": true }),
            json!({ "tag_name": "v1.3.1" }),
            json!({ "tag_name": "v1.5.0", "draft": true }),
            json!({ "tag_name": "v1.2.9" }),
        ];
        assert_eq!(pick_best_release(&list).unwrap()["tag_name"], "v1.3.1");
        let only_pre = vec![json!({ "tag_name": "v2.0.0-beta", "prerelease": true })];
        assert_eq!(
            pick_best_release(&only_pre).unwrap()["tag_name"],
            "v2.0.0-beta"
        );
    }

    #[test]
    fn release_sem_o_exe_do_tauri() {
        let release = json!({
            "tag_name": "v9.0.0",
            "html_url": "https://evil.example/x",
            "assets": [{ "name": "WinCare-Windows-x64.zip", "browser_download_url": "https://x/zip" }],
        });
        let info = release_to_info(&release, "1.3.0");
        assert_eq!(info["updateAvailable"], true);
        assert_eq!(info["canAutoUpdate"], false);
        assert!(info["downloadUrl"].is_null());
        // Link de outro site não vira o botão "ver no GitHub".
        assert_eq!(info["htmlUrl"], releases_page());
    }

    #[test]
    fn argumentos_da_troca() {
        let args: Vec<String> = [
            "x.exe",
            "--apply-update",
            "--install-path=C:\\Apps\\WinCare.exe",
            "--old-pid=42",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        let a = parse_apply_args(&args).unwrap();
        assert_eq!(a.pid, 42);
        assert_eq!(a.install, PathBuf::from("C:\\Apps\\WinCare.exe"));
        let relative: Vec<String> = ["x.exe", "--apply-update", "--install-path=WinCare.exe"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert!(parse_apply_args(&relative).is_none());
        assert!(a.electron_dir.is_none());
    }

    #[test]
    fn troca_pedida_pelo_electron() {
        let args: Vec<String> = [
            "WinCare.exe",
            "--apply-update",
            r"--install-dir=C:\Users\x\AppData\Local\WinCare",
            "--old-pid=7",
            r"--log-file=C:\Temp\a.log",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        let a = parse_apply_args(&args).unwrap();
        let dir = PathBuf::from(r"C:\Users\x\AppData\Local\WinCare");
        assert_eq!(a.install, dir.join("WinCare.exe"));
        assert_eq!(a.electron_dir, Some(dir));
        assert_eq!(a.pid, 7);
        assert_eq!(a.log, PathBuf::from(r"C:\Temp\a.log"));
    }

    #[test]
    fn apaga_so_arquivos_do_electron() {
        let dir = std::env::temp_dir().join(format!("wincare-electron-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("resources")).unwrap();
        std::fs::create_dir_all(dir.join("locales")).unwrap();
        for f in [
            r"resources\app.asar",
            r"locales\pt-BR.pak",
            "ffmpeg.dll",
            "icudtl.dat",
            "WinCare.exe",
            "meu.txt",
        ] {
            std::fs::write(dir.join(f), "x").unwrap();
        }
        remove_electron_files(&dir, &mut |_| {});
        assert!(!dir.join("resources").exists());
        assert!(!dir.join("locales").exists());
        assert!(!dir.join("ffmpeg.dll").exists());
        assert!(dir.join("WinCare.exe").exists());
        assert!(dir.join("meu.txt").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
