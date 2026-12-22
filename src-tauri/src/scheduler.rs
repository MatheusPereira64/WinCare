// Tela Agendamento, como scheduler.cjs (Electron): rotinas no Agendador de
// Tarefas do Windows que abrem este exe sem janela (`--wincare-job=<rotina>`).
//
// Sem PowerShell e sem schtasks: a tarefa é registrada, lida, rodada e
// apagada pela API COM do Agendador (ITaskService). O XML da tarefa é o
// mesmo do Electron.
//
// Nomes das tarefas: "WinCare-Tauri-*" enquanto este app é uma prova de
// conceito, para não trocar as rotinas do WinCare (Electron) instalado.
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Value};
use windows::core::{Interface, BSTR};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::System::TaskScheduler::{
    IExecAction, IRegisteredTask, ITaskFolder, ITaskService, TaskScheduler, TASK_CREATE_OR_UPDATE,
    TASK_LOGON_INTERACTIVE_TOKEN,
};
use windows::Win32::System::Variant::VARIANT;

use crate::forgotten::now_ms;
use crate::history::{self, write_atomic};
use crate::i18n::{t, tf};
use crate::repair::{self, days_from_civil, iso};
use crate::tools::{self, ElevateError};
use crate::winshell;

pub const JOB_ARG: &str = "--wincare-job";
const CONFIG_ARG: &str = "--schedule-config";
const MAX_HISTORY: usize = 40;
/** Instalador em Downloads/Área de Trabalho há mais que isso entra na limpeza agendada. */
const INSTALLER_MIN_DAYS: u64 = 30;

pub struct Job {
    pub id: &'static str,
    task_name: &'static str,
    /** Nome da tarefa do exe de teste (identity::is_dev_build). */
    dev_task_name: &'static str,
    /** Verificação completa: privilégio máximo (o registro pede administrador). */
    admin: bool,
}

pub const JOBS: [Job; 2] = [
    Job {
        id: "cleanup",
        task_name: "WinCare-Limpeza",
        dev_task_name: "WinCare-Dev-Limpeza",
        admin: false,
    },
    Job {
        id: "full-check",
        task_name: "WinCare-Verificacao",
        dev_task_name: "WinCare-Dev-Verificacao",
        admin: true,
    },
];

fn job(id: &str) -> Option<&'static Job> {
    JOBS.iter().find(|j| j.id == id)
}

impl Job {
    /** Nome da tarefa no Agendador (o mesmo do Electron; "-Dev" no exe de teste). */
    pub fn name(&self) -> &'static str {
        crate::identity::task_name(self.task_name, self.dev_task_name)
    }

    fn label(&self) -> String {
        if self.id == "cleanup" {
            t("Limpeza agendada")
        } else {
            t("Verificação completa agendada")
        }
    }

    fn description(&self) -> String {
        if self.id == "cleanup" {
            t("WinCare: remove temporários antigos e caches de navegadores e apps fechados.")
        } else {
            t("WinCare: ponto de restauração, SFC, DISM e verificação de disco.")
        }
    }
}

/* ------------------------------ Configuração ------------------------------ */

#[derive(Clone, Debug, PartialEq)]
pub struct Config {
    pub frequency: &'static str,
    pub week_day: u32,
    pub month_day: u32,
    pub time: String,
    /** Limpeza: também manda para a Lixeira instaladores esquecidos (30+ dias). */
    pub include_installers: bool,
}

fn valid_time(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 5
        && b[2] == b':'
        && s[..2].parse::<u32>().is_ok_and(|h| h <= 23)
        && s[3..].parse::<u32>().is_ok_and(|m| m <= 59)
        && b.iter()
            .enumerate()
            .all(|(i, c)| i == 2 || c.is_ascii_digit())
}

/** Valida contra a lista fixa que a tela oferece: não há texto livre. */
pub fn normalize_config(raw: &Value) -> Config {
    let int = |key: &str| {
        raw.get(key)
            .and_then(Value::as_f64)
            .filter(|n| n.fract() == 0.0)
    };
    Config {
        frequency: match raw.get("frequency").and_then(Value::as_str) {
            Some("daily") => "daily",
            Some("monthly") => "monthly",
            _ => "weekly",
        },
        week_day: int("weekDay")
            .filter(|n| (0.0..=6.0).contains(n))
            .map(|n| n as u32)
            .unwrap_or(0),
        month_day: int("monthDay")
            .filter(|n| (1.0..=28.0).contains(n))
            .map(|n| n as u32)
            .unwrap_or(1),
        time: raw
            .get("time")
            .and_then(Value::as_str)
            .filter(|s| valid_time(s))
            .unwrap_or("12:00")
            .to_string(),
        include_installers: raw.get("includeInstallers") == Some(&Value::Bool(true)),
    }
}

impl Config {
    fn to_json(&self) -> Value {
        json!({
            "frequency": self.frequency,
            "weekDay": self.week_day,
            "monthDay": self.month_day,
            "time": self.time,
            "includeInstallers": self.include_installers,
        })
    }

    /** Para o processo administrador: "weekly,0,1,12:00,0" (só valores já validados). */
    fn to_arg(&self) -> String {
        format!(
            "{},{},{},{},{}",
            self.frequency,
            self.week_day,
            self.month_day,
            self.time,
            u8::from(self.include_installers)
        )
    }

    fn from_arg(arg: &str) -> Config {
        let p: Vec<&str> = arg.split(',').collect();
        let get = |i: usize| p.get(i).copied().unwrap_or("");
        normalize_config(&json!({
            "frequency": get(0),
            "weekDay": get(1).parse::<u32>().ok(),
            "monthDay": get(2).parse::<u32>().ok(),
            "time": get(3),
            "includeInstallers": get(4) == "1",
        }))
    }
}

/* ------------------------------ XML da tarefa ------------------------------ */

fn xml_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

/** Próximo horário da rotina a partir de agora (hora local, sem fuso). */
pub fn next_start_boundary(config: &Config, now: &crate::i18n::LocalTime) -> String {
    let hours: u32 = config.time[..2].parse().unwrap_or(12);
    let minutes: u32 = config.time[3..].parse().unwrap_or(0);
    let mut days = days_from_civil(now.year, now.month as i64, now.day as i64);
    if (hours, minutes) <= (now.hour, now.minute) {
        days += 1;
    }
    let date = &iso(days * 86_400_000)[..10];
    format!("{date}T{hours:02}:{minutes:02}:00")
}

const WEEK_DAYS: [&str; 7] = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
];
const MONTHS: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];

fn schedule_element(config: &Config) -> String {
    match config.frequency {
        "daily" => "<ScheduleByDay><DaysInterval>1</DaysInterval></ScheduleByDay>".into(),
        "weekly" => format!(
            "<ScheduleByWeek><WeeksInterval>1</WeeksInterval><DaysOfWeek><{} /></DaysOfWeek></ScheduleByWeek>",
            WEEK_DAYS[config.week_day as usize % 7]
        ),
        _ => format!(
            "<ScheduleByMonth><DaysOfMonth><Day>{}</Day></DaysOfMonth><Months>{}</Months></ScheduleByMonth>",
            config.month_day,
            MONTHS.iter().map(|m| format!("<{m} />")).collect::<String>()
        ),
    }
}

fn task_user_id() -> String {
    let var = |n: &str| std::env::var(n).ok().filter(|v| !v.is_empty());
    match (var("USERDOMAIN"), var("USERNAME")) {
        (Some(domain), Some(user)) => format!("{domain}\\{user}"),
        (_, Some(user)) => user,
        _ => String::new(),
    }
}

pub fn build_task_xml(job: &Job, config: &Config, exe: &Path, user: &str, start: &str) -> String {
    let cwd = exe.parent().unwrap_or(Path::new("")).to_string_lossy();
    let run_level = if job.admin {
        "HighestAvailable"
    } else {
        "LeastPrivilege"
    };
    format!(
        r#"<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Author>WinCare</Author>
    <Description>{description}</Description>
  </RegistrationInfo>
  <Triggers>
    <CalendarTrigger>
      <StartBoundary>{start}</StartBoundary>
      <Enabled>true</Enabled>
      {schedule}
    </CalendarTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>{user}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>{run_level}</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>true</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT3H</ExecutionTimeLimit>
    <Priority>7</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>{command}</Command>
      <Arguments>{arguments}</Arguments>
      <WorkingDirectory>{cwd}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
"#,
        description = xml_escape(&job.description()),
        schedule = schedule_element(config),
        user = xml_escape(user),
        command = xml_escape(&exe.to_string_lossy()),
        arguments = xml_escape(&format!("{JOB_ARG}={}", job.id)),
        cwd = xml_escape(&cwd),
    )
}

/* ------------------------------ Agendador (COM) ------------------------------ */

const E_ACCESSDENIED: i32 = 0x8007_0005_u32 as i32;
const NOT_FOUND: i32 = 0x8007_0002_u32 as i32;

fn root_folder() -> windows::core::Result<ITaskFolder> {
    // SAFETY: COM nesta thread (já iniciado de outro modo também serve).
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let service: ITaskService = CoCreateInstance(&TaskScheduler, None, CLSCTX_INPROC_SERVER)?;
        let empty = VARIANT::default();
        service.Connect(&empty, &empty, &empty, &empty)?;
        service.GetFolder(&BSTR::from("\\"))
    }
}

fn get_task(name: &str) -> Option<IRegisteredTask> {
    // SAFETY: chamadas COM com BSTR local.
    unsafe { root_folder().ok()?.GetTask(&BSTR::from(name)).ok() }
}

/** Data OLE (dias desde 30/12/1899, hora local) → "2026-12-10T12:00:00" local; antes de 2000 = nunca. */
fn ole_to_local(date: f64) -> Option<String> {
    if !date.is_finite() || date < 36_526.0 {
        return None;
    }
    let ms = ((date - 25_569.0) * 86_400.0).round() as i64 * 1000;
    Some(iso(ms)[..19].to_string())
}

struct TaskInfo {
    next_run: Option<String>,
    last_run: Option<String>,
    command: String,
}

fn task_info(name: &str) -> Option<TaskInfo> {
    let task = get_task(name)?;
    // SAFETY: interfaces COM válidas; BSTR de saída local.
    unsafe {
        let command = task
            .Definition()
            .and_then(|d| d.Actions())
            .and_then(|a| a.get_Item(1))
            .and_then(|a| a.cast::<IExecAction>())
            .and_then(|exec| {
                let mut path = BSTR::new();
                exec.Path(&mut path).map(|_| path.to_string())
            })
            .unwrap_or_default();
        Some(TaskInfo {
            next_run: task.NextRunTime().ok().and_then(ole_to_local),
            last_run: task.LastRunTime().ok().and_then(ole_to_local),
            command,
        })
    }
}

fn register(job: &Job, config: &Config) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let now = crate::i18n::local_parts(now_ms()).ok_or_else(|| t("Falha ao agendar."))?;
    let xml = build_task_xml(
        job,
        config,
        &exe,
        &task_user_id(),
        &next_start_boundary(config, &now),
    );
    let folder = root_folder().map_err(|e| e.message())?;
    let empty = VARIANT::default();
    // SAFETY: BSTRs locais; VARIANT vazio = usuário atual, sem senha.
    unsafe {
        folder.RegisterTask(
            &BSTR::from(job.name()),
            &BSTR::from(xml),
            TASK_CREATE_OR_UPDATE.0,
            &empty,
            &empty,
            TASK_LOGON_INTERACTIVE_TOKEN,
            &empty,
        )
    }
    .map(|_| ())
    .map_err(|e| e.message())
}

fn delete(job: &Job) -> windows::core::Result<()> {
    let folder = root_folder()?;
    // SAFETY: BSTR local.
    match unsafe { folder.DeleteTask(&BSTR::from(job.name()), 0) } {
        Err(e) if e.code().0 == NOT_FOUND => Ok(()),
        other => other,
    }
}

/** Nomes da versão de teste do Tauri (antes da troca), para migrar. */
const LEGACY_TASKS: [(&str, &str); 2] = [
    ("cleanup", "WinCare-Tauri-Limpeza"),
    ("full-check", "WinCare-Tauri-Verificacao"),
];

/** A tarefa precisa ser registrada de novo para abrir este exe? */
fn needs_repoint(command: &str, exe: &Path) -> bool {
    let command = command.trim().trim_matches('"');
    !command.is_empty() && !command.eq_ignore_ascii_case(&exe.to_string_lossy())
}

/**
 * Na abertura (exe instalado): as rotinas que já existem passam a abrir este
 * exe. Cobre o WinCare em Electron em outra pasta e as tarefas da versão de
 * teste do Tauri. Mantém a configuração (schedules.json) e não cria rotina
 * nova. A verificação completa (privilégio máximo) só muda como administrador.
 */
pub fn repair_tasks(dir: &Path) {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let admin = winshell::is_admin();
    for job in JOBS.iter() {
        let legacy = LEGACY_TASKS
            .iter()
            .find(|(id, _)| *id == job.id)
            .map(|(_, name)| *name)
            .filter(|name| crate::identity::migrates_legacy() && get_task(name).is_some());
        let current = task_info(job.name());
        let repoint = legacy.is_some()
            || current
                .as_ref()
                .is_some_and(|info| needs_repoint(&info.command, &exe));
        if !repoint {
            continue;
        }
        if job.admin && !admin {
            crate::log::warn(
                "scheduler",
                format!(
                    "{}: precisa de administrador para apontar para este exe",
                    job.name()
                ),
            );
            continue;
        }
        match register(job, &stored_config(dir, job.id)) {
            Ok(()) => {
                crate::log::info("scheduler", format!("{} aponta para este exe", job.name()));
                if let Some(name) = legacy {
                    if let Ok(folder) = root_folder() {
                        // SAFETY: BSTR local.
                        let _ = unsafe { folder.DeleteTask(&BSTR::from(name), 0) };
                    }
                }
            }
            Err(e) => crate::log::warn("scheduler", format!("{}: {e}", job.name())),
        }
    }
}

/* ------------------------------ Pedidos da tela ------------------------------ */

fn config_file(dir: &Path) -> PathBuf {
    dir.join("schedules.json")
}

fn history_file(dir: &Path) -> PathBuf {
    dir.join("schedule-history.json")
}

fn read_json(file: &Path) -> Value {
    fs::read(file)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or(Value::Null)
}

fn stored_config(dir: &Path, job: &str) -> Config {
    normalize_config(&read_json(&config_file(dir))[job])
}

fn schedule_history(dir: &Path) -> Vec<Value> {
    read_json(&history_file(dir))
        .as_array()
        .cloned()
        .unwrap_or_default()
}

/** Rotinas, quando rodam e as últimas execuções (`listSchedules`). */
pub fn list(dir: &Path) -> Value {
    let exe = std::env::current_exe()
        .map(|p| p.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let items: Vec<Value> = JOBS
        .iter()
        .map(|j| {
            let info = task_info(j.name());
            json!({
                "job": j.id,
                "enabled": info.is_some(),
                "config": stored_config(dir, j.id).to_json(),
                "requiresAdmin": j.admin,
                "nextRun": info.as_ref().and_then(|i| i.next_run.clone()),
                "lastRun": info.as_ref().and_then(|i| i.last_run.clone()),
                // Exe portátil: se a pasta mudar, a tarefa aponta para o exe antigo.
                "stale": info.as_ref().is_some_and(|i| i.command.to_lowercase() != exe),
            })
        })
        .collect();
    json!({ "ok": true, "items": items, "history": schedule_history(dir) })
}

fn fail(reason: String) -> Value {
    json!({ "ok": false, "reason": reason })
}

fn cancelled() -> Value {
    fail(t("Permissão de administrador negada ou cancelada."))
}

/** Pede ao exe como administrador o passo `id` (registrar ou apagar). */
fn elevated(id: &str, extra: &str) -> Value {
    match tools::elevated_streaming(id, extra, Duration::from_secs(60), &mut |_| {}) {
        Ok(v) => v,
        Err(ElevateError::Cancelled) => cancelled(),
        Err(ElevateError::Failed) => fail(t("Falha ao executar com privilégios elevados.")),
    }
}

/** Agenda (ou troca o horário de) uma rotina. */
pub fn set(dir: &Path, job_id: &str, raw: &Value) -> Value {
    let Some(job) = job(job_id) else {
        return fail(t("Rotina desconhecida."));
    };
    let config = normalize_config(raw);
    // Tarefa com privilégio máximo só pode ser registrada por um processo administrador.
    let out = if job.admin && !winshell::is_admin() {
        elevated(
            &format!("schedule-set-{}", job.id),
            &format!("{CONFIG_ARG}={}", config.to_arg()),
        )
    } else {
        match register(job, &config) {
            Ok(()) => json!({ "ok": true }),
            Err(reason) => fail(reason),
        }
    };
    if out["ok"] != true {
        return out;
    }
    let mut stored = read_json(&config_file(dir));
    if !stored.is_object() {
        stored = json!({});
    }
    stored[job.id] = config.to_json();
    write_atomic(
        &config_file(dir),
        &serde_json::to_string_pretty(&stored).unwrap_or_default(),
    );
    json!({ "ok": true })
}

pub fn remove(job_id: &str) -> Value {
    let Some(job) = job(job_id) else {
        return fail(t("Rotina desconhecida."));
    };
    match delete(job) {
        Ok(()) => json!({ "ok": true }),
        Err(e) if e.code().0 == E_ACCESSDENIED && !winshell::is_admin() => {
            elevated(&format!("schedule-remove-{}", job.id), "")
        }
        Err(e) => fail(e.message()),
    }
}

pub fn run_now(job_id: &str) -> Value {
    let Some(job) = job(job_id) else {
        return fail(t("Rotina desconhecida."));
    };
    let Some(task) = get_task(job.name()) else {
        return fail(t("Rotina não agendada."));
    };
    // SAFETY: tarefa COM válida; sem parâmetros.
    match unsafe { task.Run(&VARIANT::default()) } {
        Ok(_) => json!({ "ok": true }),
        Err(e) => fail(e.message()),
    }
}

/** Passos como administrador (`--elevated-tool=schedule-…`). */
pub fn run_elevated(id: &str, args: &[String]) -> Option<Value> {
    if let Some(job_id) = id.strip_prefix("schedule-set-") {
        let job = job(job_id)?;
        let prefix = format!("{CONFIG_ARG}=");
        let config = Config::from_arg(
            args.iter()
                .find_map(|a| a.strip_prefix(&prefix))
                .unwrap_or("")
                .trim_matches('"'),
        );
        return Some(match register(job, &config) {
            Ok(()) => json!({ "ok": true }),
            Err(reason) => fail(reason),
        });
    }
    let job = job(id.strip_prefix("schedule-remove-")?)?;
    Some(match delete(job) {
        Ok(()) => json!({ "ok": true }),
        Err(e) => fail(e.message()),
    })
}

/* ------------------------------ Rotina sem janela ------------------------------ */

/** Pasta de dados sem o Tauri aberto (a mesma do app e do Electron). */
pub fn default_data_dir() -> PathBuf {
    crate::identity::data_dir()
}

fn known_folder(id: &windows::core::GUID) -> Option<PathBuf> {
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::UI::Shell::{SHGetKnownFolderPath, KF_FLAG_DEFAULT};
    // SAFETY: o texto devolvido é liberado com CoTaskMemFree.
    unsafe {
        let p = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None).ok()?;
        let path = p.to_string().ok().map(PathBuf::from);
        CoTaskMemFree(Some(p.0 as *const _));
        path
    }
}

struct Outcome {
    ok: bool,
    summary: String,
    steps: Vec<Value>,
    freed: u64,
}

fn step(name: String, ok: bool, detail: Option<String>) -> Value {
    match detail {
        Some(d) => json!({ "name": name, "ok": ok, "detail": d }),
        None => json!({ "name": name, "ok": ok }),
    }
}

/** Instaladores esquecidos há 30+ dias → Lixeira (recuperável). */
fn trash_old_installers(dry_run: bool) -> (u64, u64) {
    use windows::Win32::UI::Shell::{FOLDERID_Desktop, FOLDERID_Downloads};
    let found = crate::forgotten::scan(
        "1y",
        known_folder(&FOLDERID_Downloads),
        known_folder(&FOLDERID_Desktop),
    );
    let cutoff = now_ms().saturating_sub(INSTALLER_MIN_DAYS * 24 * 60 * 60 * 1000);
    let ids: Vec<String> = found["installers"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|i| i["modifiedAt"].as_u64().is_some_and(|m| m <= cutoff))
        .filter_map(|i| i["id"].as_str().map(str::to_string))
        .collect();
    if ids.is_empty() || dry_run {
        return (0, 0);
    }
    let out = crate::storage::trash(&ids);
    (
        out["removed"].as_u64().unwrap_or(0),
        out["freedBytes"].as_u64().unwrap_or(0),
    )
}

fn cleanup_job(dir: &Path, dry_run: bool) -> Outcome {
    let totals = crate::cleaner::scheduled_cleanup(dry_run);
    let mut steps = vec![step(t("Temporários e caches"), true, None)];
    let mut summary = tf(
        "{removed} arquivos removidos, {skipped} mantidos (recentes ou em uso).",
        &[
            ("removed", totals.removed.to_string()),
            ("skipped", totals.skipped.to_string()),
        ],
    );
    let mut freed = totals.freed;
    if stored_config(dir, "cleanup").include_installers {
        let (removed, bytes) = trash_old_installers(dry_run);
        freed += bytes;
        steps.push(step(
            t("Instaladores esquecidos"),
            true,
            Some(tf(
                "{removed} na Lixeira",
                &[("removed", removed.to_string())],
            )),
        ));
        if removed > 0 {
            summary.push_str(&tf(
                " {removed} instaladores antigos foram para a Lixeira.",
                &[("removed", removed.to_string())],
            ));
        }
    }
    Outcome {
        ok: true,
        summary,
        steps,
        freed,
    }
}

const FULL_CHECK_STEPS: [(&str, &str); 5] = [
    ("sfc", "Consertar arquivos do Windows"),
    ("dism-check", "Ver se o Windows está danificado"),
    ("dism-scan", "Procurar danos no Windows inteiro"),
    ("dism-restore", "Reparar o Windows pela internet"),
    ("chkdsk", "Procurar erros no disco"),
];

fn full_check_job(dry_run: bool) -> Outcome {
    if dry_run {
        return Outcome {
            ok: true,
            summary: t("Execução de teste: nenhum comando foi executado."),
            steps: FULL_CHECK_STEPS
                .iter()
                .map(|(_, name)| step(t(name), true, None))
                .collect(),
            freed: 0,
        };
    }
    let restore = repair::create_restore_point(&t("verificação agendada"));
    let message = restore["message"].as_str().unwrap_or("").to_string();
    let mut steps = vec![step(
        t("Ponto de restauração"),
        restore["ok"] == true,
        Some(message.clone()),
    )];
    // Sem ponto de restauração os reparos não rodam sem ninguém olhando.
    if restore["ok"] != true {
        let reason = if message.is_empty() {
            t("sem ponto de restauração.")
        } else {
            message
        };
        return Outcome {
            ok: false,
            summary: tf(
                "Verificação não executada: {message}",
                &[("message", reason)],
            ),
            steps,
            freed: 0,
        };
    }
    for (id, name) in FULL_CHECK_STEPS {
        let (code, _) = repair::run_tool(id, &mut |_| {});
        steps.push(step(
            t(name),
            code == 0,
            (code != 0).then(|| tf("Código {code}", &[("code", code.to_string())])),
        ));
    }
    let failures = steps.iter().filter(|s| s["ok"] != true).count();
    Outcome {
        ok: failures == 0,
        summary: if failures > 0 {
            tf(
                "{failures} etapa(s) com erro. Abra o WinCare para detalhes.",
                &[("failures", failures.to_string())],
            )
        } else {
            t("Todas as etapas concluídas.")
        },
        steps,
        freed: 0,
    }
}

/**
 * Modo sem janela: o Agendador abre o exe com `--wincare-job=<rotina>`.
 * `WINCARE_JOB_DRY_RUN=1`: só conta, não apaga nem repara (teste).
 */
pub fn run_job(args: &[String]) -> Option<i32> {
    let prefix = format!("{JOB_ARG}=");
    let id = args.iter().find_map(|a| a.strip_prefix(&prefix))?;
    let Some(job) = job(id) else {
        return Some(1);
    };
    let dir = default_data_dir();
    // Modo Jogo ligado: a rotina fica para a próxima vez (não pesa no jogo).
    if crate::gamer::game_mode_on_disk(&dir) {
        return Some(0);
    }
    crate::i18n::init(&dir);
    history::init(&dir, None);
    let dry_run = std::env::var("WINCARE_JOB_DRY_RUN").as_deref() == Ok("1");
    let started = now_ms();
    let outcome = if job.id == "cleanup" {
        cleanup_job(&dir, dry_run)
    } else {
        full_check_job(dry_run)
    };
    let finished = now_ms();
    // Teste (dry run) não mexeu em nada: não conta como manutenção.
    if !dry_run {
        history::record(json!({
            "kind": if job.id == "cleanup" { "cleanup" } else { "repair" },
            "action": format!("scheduled-{}", job.id),
            "title": job.label(),
            "detail": outcome.summary,
            "ok": outcome.ok,
            "source": "scheduled",
            "freedBytes": outcome.freed,
            "durationMs": finished - started,
        }));
    }
    let mut rows = schedule_history(&dir);
    rows.insert(
        0,
        json!({
            "id": format!("{}-{finished}", job.id),
            "job": job.id,
            "label": job.label(),
            "startedAt": iso(started as i64),
            "finishedAt": iso(finished as i64),
            "ok": outcome.ok,
            "summary": outcome.summary,
            "steps": outcome.steps,
            "freedBytes": outcome.freed,
        }),
    );
    rows.truncate(MAX_HISTORY);
    write_atomic(
        &history_file(&dir),
        &serde_json::to_string_pretty(&rows).unwrap_or_default(),
    );
    if !dry_run {
        let title = tf("WinCare: {label}", &[("label", job.label())]);
        if crate::background::notify_without_app(&dir, &title, &outcome.summary) {
            std::thread::sleep(Duration::from_secs(4));
        }
    }
    Some(if outcome.ok { 0 } else { 1 })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rotina_de_outro_exe_e_reapontada() {
        let exe = Path::new(r"C:\Apps\WinCare\WinCare.exe");
        assert!(!needs_repoint(r"C:\apps\wincare\WINCARE.exe", exe));
        assert!(!needs_repoint(r#""C:\Apps\WinCare\WinCare.exe""#, exe));
        assert!(needs_repoint(r"C:\Old\WinCare.exe", exe));
        assert!(!needs_repoint("", exe));
    }

    #[test]
    fn configuracao_so_da_lista() {
        let c = normalize_config(
            &json!({ "frequency": "monthly", "weekDay": 9, "monthDay": 31, "time": "25:00", "includeInstallers": "sim" }),
        );
        assert_eq!(
            c,
            Config {
                frequency: "monthly",
                week_day: 0,
                month_day: 1,
                time: "12:00".into(),
                include_installers: false
            }
        );
        let c = normalize_config(
            &json!({ "frequency": "daily", "weekDay": 3, "monthDay": 15, "time": "07:45", "includeInstallers": true }),
        );
        assert_eq!(
            (
                c.week_day,
                c.month_day,
                c.time.as_str(),
                c.include_installers
            ),
            (3, 15, "07:45", true)
        );
        assert_eq!(Config::from_arg(&c.to_arg()), c);
        assert_eq!(Config::from_arg("x\"; rm,99,0,1:2,1").frequency, "weekly");
    }

    #[test]
    fn xml_e_proximo_horario() {
        let now = crate::i18n::LocalTime {
            year: 2026,
            month: 12,
            day: 31,
            weekday: 4,
            hour: 13,
            minute: 0,
        };
        let mut c = normalize_config(&json!({ "time": "12:00" }));
        assert_eq!(next_start_boundary(&c, &now), "2027-01-01T12:00:00");
        c.time = "18:30".into();
        assert_eq!(next_start_boundary(&c, &now), "2026-12-31T18:30:00");
        let xml = build_task_xml(
            &JOBS[1],
            &c,
            Path::new("C:\\A & B\\wincare.exe"),
            "PC\\u",
            "2026-12-31T18:30:00",
        );
        assert!(xml.contains("<RunLevel>HighestAvailable</RunLevel>"));
        assert!(xml.contains("<Command>C:\\A &amp; B\\wincare.exe</Command>"));
        assert!(xml.contains("<Arguments>--wincare-job=full-check</Arguments>"));
        assert!(xml.contains("<WorkingDirectory>C:\\A &amp; B</WorkingDirectory>"));
        assert!(xml.contains("<Sunday />"));
        c.frequency = "monthly";
        c.month_day = 15;
        assert!(
            build_task_xml(&JOBS[0], &c, Path::new("x.exe"), "u", "s").contains("<Day>15</Day>")
        );
    }

    #[test]
    fn data_ole() {
        assert_eq!(
            ole_to_local(46_365.5).as_deref(),
            Some("2026-12-09T12:00:00")
        );
        assert_eq!(ole_to_local(0.0), None);
    }
}
