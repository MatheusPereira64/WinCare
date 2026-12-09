// "Por que meu PC está lento agora?", como electron/slow-check.cjs: mede o
// sistema por ~15 s e devolve as causas em ordem de impacto, cada uma com uma
// ação sugerida. Sem PowerShell:
// - processos (sysinfo) no começo e no fim: % do processador e leitura/
//   gravação de cada um no período; memória privada de cada um
//   (Win32_PerfFormattedData_PerfProc_Process.WorkingSetPrivate, a coluna
//   "Memória" do Gerenciador de Tarefas);
// - a cada 2,5 s (WMI): ocupação de cada disco físico, paginação, memória
//   comprometida e velocidade do processador. A 1ª amostra dos contadores
//   "formatados" sai zerada e é descartada.
// O WinCare (e a janela dele) não entra na lista; o WmiPrvSE das consultas sai
// também do total do processador.
//
// aggregate e analyze são puras e testadas aqui (os mesmos casos do
// electron/tests/slow-check.test.cjs). "Encerrar tarefa" só aceita um app da
// última medição e confere o nome de cada PID antes de encerrar.
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use wmi::WMIConnection;

use crate::forgotten::now_ms;
use crate::i18n::{current, fmt_num, t, tf, Locale};
use crate::processes::{display_name, is_protected, is_self, key_of, terminate, KillError};
use crate::wmi_info::{num, query, text};

const SAMPLES: usize = 5;
const INTERVAL: Duration = Duration::from_millis(2500);
const MB: f64 = 1024.0 * 1024.0;
const GB: f64 = 1024.0 * MB;

/* ------------------------------ Nomes ------------------------------ */

/** Apps comuns: nome amigável quando o Windows não dá a descrição do arquivo. */
fn known_app(key: &str) -> Option<&'static str> {
    Some(match key {
        "chrome" => "Google Chrome",
        "msedge" => "Microsoft Edge",
        "firefox" => "Firefox",
        "brave" => "Brave",
        "opera" => "Opera",
        "vivaldi" => "Vivaldi",
        "discord" => "Discord",
        "spotify" => "Spotify",
        "teams" | "ms-teams" => "Microsoft Teams",
        "code" => "Visual Studio Code",
        "steam" | "steamwebhelper" => "Steam",
        "onedrive" => "OneDrive",
        "zoom" => "Zoom",
        "whatsapp" => "WhatsApp",
        "slack" => "Slack",
        "outlook" => "Outlook",
        "winword" => "Word",
        "excel" => "Excel",
        "powerpnt" => "PowerPoint",
        _ => return None,
    })
}

/** Processos do Windows que viram causa própria (sem "Encerrar"). */
const UPDATE: &[&str] = &[
    "tiworker",
    "trustedinstaller",
    "mousocoreworker",
    "wuauclt",
    "usoclient",
];
const ANTIVIRUS: &[&str] = &["msmpeng", "mpdefendercoreservice", "nissrv", "mssense"];
const INDEXER: &[&str] = &["searchindexer", "searchprotocolhost", "searchfilterhost"];

/** O que é cada processo do Windows que pode aparecer pesado (texto da causa). */
fn system_hint(key: &str) -> Option<String> {
    Some(t(match key {
        "svchost" => "Serviços do Windows (svchost)",
        "system" => "Núcleo do Windows e drivers (System)",
        "system interrupts" => "Interrupções de hardware (drivers)",
        "dwm" => "Desenho das janelas (dwm)",
        "memcompression" | "memory compression" => "Compressão de memória do Windows",
        "explorer" => "Explorador de Arquivos e barra de tarefas",
        "audiodg" => "Áudio do Windows",
        "csrss" => "Subsistema do Windows (csrss)",
        _ => return None,
    }))
}

/* ------------------------------ Medida ------------------------------ */

/** Um processo numa das fotos: tempo de CPU (s) e bytes lidos+gravados desde que abriu. */
#[derive(Clone, Debug)]
pub struct Snap {
    pub pid: u32,
    pub ppid: u32,
    pub name: String,
    pub cpu_sec: f64,
    pub io: f64,
    /** Memória privada (fallback quando o contador de memória não tem o PID). */
    pub mem: f64,
}

#[derive(Clone, Debug, Default)]
pub struct DiskSample {
    pub name: String,
    pub idle: f64,
    pub queue: f64,
    pub bytes: f64,
}

#[derive(Default)]
pub struct Raw {
    pub elapsed_sec: f64,
    pub s0: Vec<Snap>,
    pub s1: Vec<Snap>,
    /** pid → memória privada no fim. */
    pub ws: HashMap<u32, f64>,
    /** nome (minúsculo) → descrição do arquivo ("Google Chrome"). */
    pub desc: HashMap<String, String>,
    pub disks: Vec<Vec<DiskSample>>,
    /** (leituras de página/s, % de memória comprometida) */
    pub mem: Vec<(f64, f64)>,
    /** (% de desempenho, % da frequência máxima) */
    pub cpu: Vec<(f64, f64)>,
}

pub struct Ctx {
    pub cores: usize,
    pub self_pid: u32,
    pub cpu_total_pct: f64,
    pub total_mem: f64,
    pub avail_mem: f64,
    pub uptime_sec: Option<u64>,
    /** (letra, livre, total) */
    pub system_drive: Option<(String, f64, f64)>,
    pub cpu_temp: Option<f64>,
    pub gpu_temp: Option<f64>,
}

#[derive(Clone, Debug)]
pub struct Proc {
    pub pid: u32,
    pub key: String,
    pub name: String,
    pub cpu_pct: f64,
    pub io_bps: f64,
    pub mem_bytes: f64,
    pub description: String,
}

#[derive(Clone, Debug)]
pub struct Disk {
    pub letters: Vec<String>,
    pub busy_pct: f64,
    pub queue: f64,
    pub bytes_per_sec: f64,
}

pub struct Measure {
    pub duration_sec: f64,
    pub cpu_pct: f64,
    pub mem_pct: Option<f64>,
    pub total_mem: f64,
    pub page_reads_per_sec: Option<f64>,
    pub commit_pct: Option<f64>,
    pub cpu_speed_pct: Option<f64>,
    pub processes: Vec<Proc>,
    pub disks: Vec<Disk>,
    pub cpu_temp: Option<f64>,
    pub gpu_temp: Option<f64>,
    pub uptime_sec: Option<u64>,
    pub system_drive: Option<(String, f64, f64)>,
}

fn avg(list: &[f64]) -> Option<f64> {
    (!list.is_empty()).then(|| list.iter().sum::<f64>() / list.len() as f64)
}

fn round(n: f64, digits: i32) -> f64 {
    let f = 10f64.powi(digits);
    (n * f).round() / f
}

/** "0 C:" → ["C:"] (letras das unidades do disco físico). */
fn drive_letters(name: &str) -> Vec<String> {
    let chars: Vec<char> = name.chars().collect();
    chars
        .windows(2)
        .filter(|w| w[0].is_ascii_alphabetic() && w[1] == ':')
        .map(|w| format!("{}:", w[0]))
        .collect()
}

type DiskAcc = (Vec<f64>, Vec<f64>, Vec<f64>);

/** Fotos e amostras → medida pronta para a análise. */
pub fn aggregate(raw: &Raw, ctx: &Ctx) -> Measure {
    let elapsed = raw.elapsed_sec.max(1.0);
    let cores = ctx.cores.max(1) as f64;
    let s0: HashMap<u32, &Snap> = raw.s0.iter().map(|p| (p.pid, p)).collect();

    // O próprio WinCare e o que ele abriu (a janela, WebView2): fora da lista.
    let mut own: HashSet<u32> = HashSet::from([ctx.self_pid]);
    let mut grew = true;
    while grew {
        grew = false;
        for p in &raw.s1 {
            if !own.contains(&p.pid) && own.contains(&p.ppid) && p.pid != p.ppid {
                own.insert(p.pid);
                grew = true;
            }
        }
    }

    let mut overhead = 0.0;
    let mut processes = Vec::new();
    for p in &raw.s1 {
        let Some(before) = s0.get(&p.pid) else {
            continue; // abriu no meio
        };
        let key = key_of(&p.name);
        if p.pid == 0 || key_of(&before.name) != key {
            continue; // PID reaproveitado
        }
        if key == "system idle process" || key == "idle" {
            continue;
        }
        let cpu_pct = ((p.cpu_sec - before.cpu_sec) / elapsed / cores).max(0.0) * 100.0;
        // As consultas da medição rodam no WmiPrvSE.
        if key == "wmiprvse" {
            overhead += cpu_pct;
            continue;
        }
        if own.contains(&p.pid) {
            continue;
        }
        processes.push(Proc {
            pid: p.pid,
            name: display_name(&p.name),
            cpu_pct,
            io_bps: (p.io - before.io).max(0.0) / elapsed,
            mem_bytes: raw
                .ws
                .get(&p.pid)
                .copied()
                .filter(|v| *v > 0.0)
                .unwrap_or(p.mem),
            description: raw
                .desc
                .get(&key)
                .map(|d| d.trim().to_string())
                .unwrap_or_default(),
            key,
        });
    }

    // Perf "formatado": a 1ª amostra vem zerada (sem base) e é descartada.
    // nome → (ocupado, fila, bytes/s) de cada amostra
    let mut by_disk: Vec<(String, DiskAcc)> = Vec::new();
    for sample in raw.disks.iter().skip(1) {
        for d in sample {
            if d.name.is_empty() {
                continue;
            }
            let idx = match by_disk.iter().position(|(n, ..)| *n == d.name) {
                Some(i) => i,
                None => {
                    by_disk.push((d.name.clone(), (vec![], vec![], vec![])));
                    by_disk.len() - 1
                }
            };
            let acc = &mut by_disk[idx].1;
            acc.0.push((100.0 - d.idle).clamp(0.0, 100.0));
            acc.1.push(d.queue);
            acc.2.push(d.bytes);
        }
    }
    let disks = by_disk
        .into_iter()
        .map(|(name, (busy, queue, bytes))| Disk {
            letters: drive_letters(&name),
            busy_pct: round(avg(&busy).unwrap_or(0.0), 0),
            queue: round(avg(&queue).unwrap_or(0.0), 1),
            bytes_per_sec: avg(&bytes).unwrap_or(0.0),
        })
        .collect();
    let mem: Vec<(f64, f64)> = raw.mem.iter().skip(1).copied().collect();
    let cpu_perf: Vec<f64> = raw
        .cpu
        .iter()
        .skip(1)
        .filter(|(perf, max)| *perf > 0.0 || *max > 0.0)
        .map(|(perf, max)| if *perf > 0.0 { *perf } else { *max })
        .collect();

    Measure {
        duration_sec: round(elapsed, 0),
        cpu_pct: round((ctx.cpu_total_pct - overhead).max(0.0), 0),
        mem_pct: (ctx.total_mem > 0.0)
            .then(|| round((ctx.total_mem - ctx.avail_mem) / ctx.total_mem * 100.0, 0)),
        total_mem: ctx.total_mem,
        page_reads_per_sec: avg(&mem.iter().map(|m| m.0).collect::<Vec<_>>()).map(|v| round(v, 0)),
        commit_pct: avg(&mem.iter().map(|m| m.1).collect::<Vec<_>>()).map(|v| round(v, 0)),
        cpu_speed_pct: avg(&cpu_perf).map(|v| round(v, 0)),
        processes,
        disks,
        cpu_temp: ctx.cpu_temp,
        gpu_temp: ctx.gpu_temp,
        uptime_sec: ctx.uptime_sec,
        system_drive: ctx.system_drive.clone(),
    }
}

/* ------------------------------ Análise ------------------------------ */

fn pct_text(n: f64) -> String {
    format!("{}%", n.round() as i64)
}

fn decimal_sep() -> char {
    if matches!(current(), Locale::En) {
        '.'
    } else {
        ','
    }
}

/** "6,1 GB", "4,0 GB", "12 GB", "850 MB" (como o toLocaleString do Electron). */
fn gb_text(bytes: f64) -> String {
    if bytes >= GB {
        let v = bytes / GB;
        if bytes >= 10.0 * GB {
            format!("{} GB", fmt_num(v, 1))
        } else {
            format!("{:.1} GB", v).replace('.', &decimal_sep().to_string())
        }
    } else {
        format!("{} MB", fmt_num((bytes / MB).round(), 0))
    }
}

fn mbps_text(bps: f64) -> String {
    let digits = if bps >= 10.0 * MB { 0 } else { 1 };
    tf(
        "{toLocaleString} MB/s",
        &[("toLocaleString", fmt_num(bps / MB, digits))],
    )
}

fn level_of(score: f64) -> &'static str {
    if score >= 50.0 {
        "high"
    } else if score >= 25.0 {
        "medium"
    } else {
        "low"
    }
}

#[derive(Clone, Debug)]
pub struct App {
    pub key: String,
    pub name: String,
    pub pids: Vec<u32>,
    pub cpu_pct: f64,
    pub io_bps: f64,
    pub mem_bytes: f64,
    pub count: usize,
    pub system: bool,
    pub endable: bool,
}

/** Junta os processos do mesmo programa (o Chrome abre dezenas). */
pub fn group_apps(processes: &[Proc]) -> Vec<App> {
    let mut groups: Vec<(App, String)> = Vec::new();
    for p in processes {
        let idx = match groups.iter().position(|(g, _)| g.key == p.key) {
            Some(i) => i,
            None => {
                groups.push((
                    App {
                        key: p.key.clone(),
                        name: String::new(),
                        pids: vec![],
                        cpu_pct: 0.0,
                        io_bps: 0.0,
                        mem_bytes: 0.0,
                        count: 0,
                        system: [UPDATE, ANTIVIRUS, INDEXER]
                            .iter()
                            .any(|list| list.contains(&p.key.as_str())),
                        endable: !is_protected(&p.key),
                    },
                    p.name.clone(),
                ));
                groups.len() - 1
            }
        };
        let g = &mut groups[idx].0;
        g.pids.push(p.pid);
        g.cpu_pct += p.cpu_pct;
        g.io_bps += p.io_bps;
        g.mem_bytes += p.mem_bytes;
        if g.name.is_empty() {
            g.name = if !p.description.is_empty() {
                p.description.clone()
            } else {
                known_app(&p.key).unwrap_or("").to_string()
            };
        }
    }
    groups
        .into_iter()
        .map(|(mut g, fallback)| {
            if g.name.is_empty() {
                g.name = known_app(&g.key).map(str::to_string).unwrap_or(fallback);
            }
            g.count = g.pids.len();
            g
        })
        .collect()
}

fn end_action(app: &App) -> Value {
    json!({
        "type": "end-app",
        "key": app.key,
        "label": t("Encerrar tarefa"),
        "appName": app.name,
        "count": app.count,
    })
}

fn open_update() -> Value {
    json!({ "type": "open", "target": "start ms-settings:windowsupdate", "label": t("Ver Windows Update") })
}

fn join(parts: &[String]) -> String {
    parts
        .iter()
        .filter(|s| !s.is_empty())
        .cloned()
        .collect::<Vec<_>>()
        .join(" ")
}

/** Causas da lentidão em ordem de impacto e o resumo da medição. */
pub fn analyze(m: &Measure) -> Value {
    let mut causes: Vec<(f64, Value)> = Vec::new();
    let mut add =
        |id: String, kind: &str, score: f64, title: String, detail: String, action: Value| {
            causes.push((
                score,
                json!({
                    "id": id, "kind": kind, "score": score, "impact": level_of(score),
                    "title": title, "detail": detail, "action": action,
                }),
            ));
        };
    let apps = group_apps(&m.processes);
    let user_apps: Vec<&App> = apps.iter().filter(|a| a.endable && !a.system).collect();
    let cpu = m.cpu_pct;
    let mem = m.mem_pct.unwrap_or(0.0);
    let ram = m.total_mem;

    /* Processador: programas que mais usam. */
    let cpu_busy = if cpu >= 70.0 {
        1.3
    } else if cpu >= 40.0 {
        1.0
    } else {
        0.6
    };
    for app in &user_apps {
        if app.cpu_pct < 10.0 || (app.cpu_pct < 15.0 && cpu < 60.0) {
            continue;
        }
        add(
            format!("cpu:{}", app.key),
            "cpu",
            (app.cpu_pct * cpu_busy).min(100.0),
            tf(
                "{name} está usando {pctText} do processador",
                &[
                    ("name", app.name.clone()),
                    ("pctText", pct_text(app.cpu_pct)),
                ],
            ),
            join(&[
                if app.count > 1 {
                    tf(
                        "Soma de {count} processos.",
                        &[("count", app.count.to_string())],
                    )
                } else {
                    String::new()
                },
                if cpu >= 70.0 {
                    tf(
                        "O processador está {pctText} ocupado: o resto do PC fica esperando.",
                        &[("pctText", pct_text(cpu))],
                    )
                } else {
                    t("Se você não está usando esse programa agora, fechá-lo deixa o PC mais leve.")
                },
            ]),
            end_action(app),
        );
    }

    /* Memória: pouca memória livre faz o Windows usar o disco no lugar dela. */
    let page_reads = m.page_reads_per_sec.unwrap_or(0.0);
    let pressure =
        mem >= 85.0 || m.commit_pct.unwrap_or(0.0) >= 90.0 || (page_reads >= 50.0 && mem >= 70.0);
    let mut mem_apps_bytes = 0.0;
    if ram > 0.0 {
        for app in &user_apps {
            let share = app.mem_bytes / ram * 100.0;
            let big = app.mem_bytes >= 1.5 * GB || share >= 10.0;
            if !big || (!pressure && share < 35.0) {
                continue;
            }
            mem_apps_bytes += app.mem_bytes;
            add(
                format!("mem:{}", app.key),
                "memory",
                (share * if pressure { 1.6 } else { 0.8 } + if pressure { 15.0 } else { 0.0 })
                    .min(100.0),
                tf(
                    "{name} está usando {gbText} de memória",
                    &[
                        ("name", app.name.clone()),
                        ("gbText", gb_text(app.mem_bytes)),
                    ],
                ),
                join(&[
                    if app.count > 1 {
                        tf(
                            "Soma de {count} processos; é {pctText} da memória do PC.",
                            &[
                                ("count", app.count.to_string()),
                                ("pctText", pct_text(share)),
                            ],
                        )
                    } else {
                        tf(
                            "É {pctText} da memória do PC.",
                            &[("pctText", pct_text(share))],
                        )
                    },
                    if pressure {
                        tf(
                            "A memória está {pctText} ocupada: o Windows passa a usar o disco no lugar dela e tudo fica lento.",
                            &[("pctText", pct_text(mem))],
                        )
                    } else {
                        String::new()
                    },
                ]),
                end_action(app),
            );
        }
    }
    if pressure {
        let explained = mem_apps_bytes / ram.max(1.0);
        add(
            "memory".into(),
            "memory",
            (((mem - 70.0) * 2.5).max(20.0) * if explained >= 0.3 { 0.6 } else { 1.0 }).min(100.0),
            tf(
                "Memória quase cheia: {pctText} em uso",
                &[("pctText", pct_text(mem))],
            ),
            if page_reads >= 50.0 {
                t("O Windows está buscando no disco o que não coube na memória, e isso deixa tudo lento. Feche programas que não está usando.")
            } else {
                t("Com pouca memória livre, abrir e alternar programas fica lento. Feche programas que não está usando.")
            },
            json!({ "type": "optimize-memory", "label": t("Otimizar memória") }),
        );
    }

    /* Disco: ocupado quase o tempo todo (e quem mais lê e grava). */
    let by_busy = |list: &mut Vec<&Disk>| {
        list.sort_by(|a, b| b.busy_pct.partial_cmp(&a.busy_pct).unwrap());
    };
    // 100% sem dado nenhum é leitura falha.
    let mut real: Vec<&Disk> = m
        .disks
        .iter()
        .filter(|d| d.bytes_per_sec >= MB || d.queue >= 1.0)
        .collect();
    by_busy(&mut real);
    let busiest = real.first().copied();
    if let Some(disk) = busiest.filter(|d| d.busy_pct >= 70.0) {
        let label = if disk.letters.is_empty() {
            t("Um disco")
        } else {
            tf("Disco {letters}", &[("letters", disk.letters.join(" "))])
        };
        let who = apps
            .iter()
            .max_by(|a, b| a.io_bps.partial_cmp(&b.io_bps).unwrap())
            .filter(|a| a.io_bps >= 5.0 * MB);
        let action = match who {
            Some(w) if w.endable && !w.system => end_action(w),
            Some(w) if UPDATE.contains(&w.key.as_str()) => open_update(),
            _ => Value::Null,
        };
        add(
            "disk".into(),
            "disk",
            (disk.busy_pct * 0.8 + (disk.queue * 5.0).min(20.0)).min(100.0),
            tf(
                "{label} ocupado {pctText} do tempo",
                &[("label", label), ("pctText", pct_text(disk.busy_pct))],
            ),
            join(&[
                t("Com o disco sempre ocupado, abrir programas e arquivos demora."),
                who.map(|w| {
                    tf(
                        "Quem mais lê e grava agora: {name} ({mbpsText}).",
                        &[("name", w.name.clone()), ("mbpsText", mbps_text(w.io_bps))],
                    )
                })
                .unwrap_or_default(),
            ]),
            action,
        );
    }

    /* Windows Update, antivírus e indexação: trabalho do Windows que passa sozinho. */
    let sys = |group: &[&str]| {
        apps.iter()
            .filter(|a| group.contains(&a.key.as_str()))
            .fold((0.0, 0.0), |acc, a| (acc.0 + a.cpu_pct, acc.1 + a.io_bps))
    };
    let (up_cpu, up_io) = sys(UPDATE);
    if up_cpu >= 5.0 || up_io >= 2.0 * MB {
        add(
            "windows-update".into(),
            "update",
            (up_cpu * 1.5 + (up_io / MB) * 2.0).clamp(20.0, 90.0),
            t("O Windows Update está instalando atualizações"),
            tf(
                "Usa {pctText} do processador{v}. É passageiro: deixe terminar e reinicie quando ele pedir.",
                &[
                    ("pctText", pct_text(up_cpu)),
                    (
                        "v",
                        if up_io >= MB {
                            tf(" e {mbpsText} do disco", &[("mbpsText", mbps_text(up_io))])
                        } else {
                            String::new()
                        },
                    ),
                ],
            ),
            open_update(),
        );
    }
    let (av_cpu, _) = sys(ANTIVIRUS);
    if av_cpu >= 10.0 {
        add(
            "antivirus".into(),
            "antivirus",
            (av_cpu * 1.2).min(80.0),
            t("O antivírus do Windows está verificando arquivos"),
            tf(
                "Usa {pctText} do processador. Costuma terminar sozinho em alguns minutos; não desligue a proteção por isso.",
                &[("pctText", pct_text(av_cpu))],
            ),
            Value::Null,
        );
    }
    let (ix_cpu, ix_io) = sys(INDEXER);
    if ix_cpu >= 10.0 || ix_io >= 5.0 * MB {
        add(
            "indexer".into(),
            "indexer",
            ix_cpu.clamp(15.0, 60.0),
            t("A busca do Windows está indexando arquivos"),
            tf(
                "Usa {pctText} do processador. Acontece depois de copiar muitos arquivos e passa sozinho.",
                &[("pctText", pct_text(ix_cpu))],
            ),
            Value::Null,
        );
    }
    for app in &apps {
        if app.endable || app.system || app.cpu_pct < 20.0 {
            continue;
        }
        add(
            format!("system:{}", app.key),
            "cpu",
            app.cpu_pct.min(70.0),
            tf(
                "{SYSTEM_HINTS} está usando {pctText} do processador",
                &[
                    ("SYSTEM_HINTS", system_hint(&app.key).unwrap_or_else(|| app.name.clone())),
                    ("pctText", pct_text(app.cpu_pct)),
                ],
            ),
            t("É um processo do Windows e não deve ser encerrado. Costuma passar sozinho; se continuar, reiniciar o PC resolve."),
            Value::Null,
        );
    }

    /* Temperatura e velocidade do processador. */
    let mut hot: Vec<(String, f64)> = [
        (t("Processador"), m.cpu_temp),
        (t("Placa de vídeo"), m.gpu_temp),
    ]
    .into_iter()
    .filter_map(|(part, temp)| temp.filter(|t| *t >= 85.0).map(|t| (part, t)))
    .collect();
    hot.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap());
    if let Some((part, temp)) = hot.into_iter().next() {
        add(
            "temperature".into(),
            "temperature",
            if temp >= 95.0 {
                80.0
            } else if temp >= 90.0 {
                60.0
            } else {
                35.0
            },
            tf(
                "{part} a {temp} °C",
                &[("part", part), ("temp", (temp.round() as i64).to_string())],
            ),
            t("Quente demais, ele reduz a velocidade para se proteger. Deixe as saídas de ar livres e limpe a poeira."),
            json!({ "type": "route", "to": "/monitoramento", "label": t("Ver temperatura") }),
        );
    }
    if let Some(speed) = m.cpu_speed_pct.filter(|s| *s < 60.0 && cpu >= 30.0) {
        add(
            "cpu-speed".into(),
            "throttle",
            ((60.0 - speed) * 1.5 + 20.0).min(70.0),
            tf(
                "O processador está rodando a {pctText} da velocidade",
                &[("pctText", pct_text(speed))],
            ),
            t("Mesmo com trabalho a fazer. Costuma ser o modo de economia de energia, a bateria no fim ou calor."),
            json!({ "type": "open", "target": "start ms-settings:powersleep", "label": t("Opções de energia") }),
        );
    }

    /* Fatores de fundo: disco do sistema cheio e PC sem reiniciar há dias. */
    if let Some((drive, free, total)) = m.system_drive.as_ref().filter(|d| d.2 > 0.0) {
        let free_pct = free / total * 100.0;
        if *free < 10.0 * GB || free_pct < 8.0 {
            add(
                "disk-full".into(),
                "storage",
                if *free < 5.0 * GB { 45.0 } else { 30.0 },
                tf(
                    "Disco {drive} quase cheio: {gbText} livres",
                    &[("drive", drive.clone()), ("gbText", gb_text(*free))],
                ),
                t("Sem espaço, o Windows não tem onde pôr o que não cabe na memória e as atualizações falham."),
                json!({ "type": "route", "to": "/limpeza", "label": t("Liberar espaço") }),
            );
        }
    }
    let days = m.uptime_sec.unwrap_or(0) / 86400;
    if days >= 7 {
        add(
            "uptime".into(),
            "uptime",
            (8.0 + days as f64 / 2.0).min(20.0),
            tf("PC ligado há {days} dias sem reiniciar", &[("days", days.to_string())]),
            t("Programas que vazam memória e atualizações pela metade se acumulam. Reiniciar (não só desligar a tela) limpa isso."),
            Value::Null,
        );
    }

    // Ordem estável pelo impacto (como o sort do JavaScript).
    causes.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap());
    let top_disk = busiest.or_else(|| {
        m.disks
            .iter()
            .max_by(|a, b| a.busy_pct.partial_cmp(&b.busy_pct).unwrap())
    });
    json!({
        "causes": causes.into_iter().take(8).map(|(_, c)| c).collect::<Vec<_>>(),
        "summary": {
            "cpuPct": m.cpu_pct,
            "memPct": m.mem_pct,
            "diskBusyPct": top_disk.map(|d| d.busy_pct),
            "diskLabel": top_disk.filter(|d| !d.letters.is_empty()).map(|d| d.letters.join(" ")),
            "cpuTemp": m.cpu_temp,
            "gpuTemp": m.gpu_temp,
            "durationSec": m.duration_sec,
        },
    })
}

/* ------------------------------ Medição ------------------------------ */

fn snapshot(sys: &mut sysinfo::System) -> Vec<Snap> {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, UpdateKind};
    sys.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing()
            .with_cpu()
            .with_disk_usage()
            .with_memory()
            .with_exe(UpdateKind::OnlyIfNotSet),
    );
    sys.processes()
        .values()
        .map(|p| {
            let io = p.disk_usage();
            Snap {
                pid: p.pid().as_u32(),
                ppid: p.parent().map(|x| x.as_u32()).unwrap_or(0),
                name: p.name().to_string_lossy().into_owned(),
                cpu_sec: p.accumulated_cpu_time() as f64 / 1000.0,
                io: (io.total_read_bytes + io.total_written_bytes) as f64,
                mem: p.virtual_memory() as f64,
            }
        })
        .collect()
}

fn disk_sample(con: &WMIConnection) -> Vec<DiskSample> {
    query(
        con,
        "SELECT Name, PercentIdleTime, CurrentDiskQueueLength, DiskBytesPersec FROM Win32_PerfFormattedData_PerfDisk_PhysicalDisk",
    )
    .iter()
    .filter_map(|r| {
        let name = text(r.get("Name"))?;
        (name != "_Total").then(|| DiskSample {
            name,
            idle: num(r.get("PercentIdleTime")).unwrap_or(0.0),
            queue: num(r.get("CurrentDiskQueueLength")).unwrap_or(0.0),
            bytes: num(r.get("DiskBytesPersec")).unwrap_or(0.0),
        })
    })
    .collect()
}

/** Descrição do arquivo do programa ("Google Chrome"), como a coluna do Gerenciador de Tarefas. */
fn file_description(exe: &std::path::Path) -> Option<String> {
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::Storage::FileSystem::{
        GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW,
    };
    let path = HSTRING::from(exe.as_os_str());
    // SAFETY: buffers locais do tamanho que o Windows informa.
    unsafe {
        let size = GetFileVersionInfoSizeW(PCWSTR(path.as_ptr()), None);
        if size == 0 {
            return None;
        }
        let mut data = vec![0u8; size as usize];
        GetFileVersionInfoW(PCWSTR(path.as_ptr()), None, size, data.as_mut_ptr() as _).ok()?;
        let mut ptr = std::ptr::null_mut();
        let mut len = 0u32;
        let translation = HSTRING::from("\\VarFileInfo\\Translation");
        let pairs: Vec<(u16, u16)> = if VerQueryValueW(
            data.as_ptr() as _,
            PCWSTR(translation.as_ptr()),
            &mut ptr,
            &mut len,
        )
        .as_bool()
            && len >= 4
        {
            std::slice::from_raw_parts(ptr as *const u16, (len / 2) as usize)
                .chunks(2)
                .filter(|c| c.len() == 2)
                .map(|c| (c[0], c[1]))
                .collect()
        } else {
            vec![(0x0409, 0x04b0)]
        };
        for (lang, cp) in pairs {
            let key = HSTRING::from(format!(
                "\\StringFileInfo\\{lang:04x}{cp:04x}\\FileDescription"
            ));
            if VerQueryValueW(data.as_ptr() as _, PCWSTR(key.as_ptr()), &mut ptr, &mut len)
                .as_bool()
                && len > 1
            {
                let s = std::slice::from_raw_parts(ptr as *const u16, len as usize);
                let end = s.iter().position(|&c| c == 0).unwrap_or(s.len());
                let text = String::from_utf16_lossy(&s[..end]).trim().to_string();
                if !text.is_empty() {
                    return Some(text);
                }
            }
        }
        None
    }
}

fn mem_status() -> (f64, f64) {
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut status = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    // SAFETY: estrutura com dwLength preenchido.
    let _ = unsafe { GlobalMemoryStatusEx(&mut status) };
    (status.ullTotalPhys as f64, status.ullAvailPhys as f64)
}

fn system_drive() -> Option<(String, f64, f64)> {
    use windows::core::HSTRING;
    use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let drive = std::env::var("SystemDrive")
        .unwrap_or_else(|_| "C:".into())
        .to_uppercase();
    let (mut free, mut total) = (0u64, 0u64);
    // SAFETY: ponteiros para variáveis locais.
    unsafe {
        GetDiskFreeSpaceExW(
            &HSTRING::from(format!("{drive}\\")),
            Some(&mut free),
            Some(&mut total),
            None,
        )
    }
    .ok()?;
    Some((drive, free as f64, total as f64))
}

/** Apps da última medição que a tela pode pedir para encerrar: key → (nome, pids). */
type AppPids = HashMap<String, (String, Vec<u32>)>;
static LAST_APPS: Mutex<Option<AppPids>> = Mutex::new(None);
static RUNNING: Mutex<()> = Mutex::new(());

/** Mede por ~15 s e analisa. Temperaturas: a última leitura do monitor, se houver. */
pub fn run(cpu_temp: Option<f64>, gpu_temp: Option<f64>) -> Value {
    // Um por vez: um segundo pedido espera a medição em andamento.
    let _running = RUNNING.lock().unwrap();
    let Ok(con) = WMIConnection::new() else {
        return json!({ "ok": false, "reason": "read-failed", "causes": [] });
    };
    let Ok(mut sys) = sysinfo::System::new() else {
        return json!({ "ok": false, "reason": "read-failed", "causes": [] });
    };
    let c0 = crate::system_times();
    let t0 = Instant::now();
    let s0 = snapshot(&mut sys);
    let mut raw = Raw::default();
    for _ in 0..SAMPLES {
        std::thread::sleep(INTERVAL);
        raw.disks.push(disk_sample(&con));
        let m = query(
            &con,
            "SELECT PageReadsPersec, PercentCommittedBytesInUse FROM Win32_PerfFormattedData_PerfOS_Memory",
        );
        if let Some(m) = m.first() {
            raw.mem.push((
                num(m.get("PageReadsPersec")).unwrap_or(0.0),
                num(m.get("PercentCommittedBytesInUse")).unwrap_or(0.0),
            ));
        }
        let c = query(
            &con,
            "SELECT PercentProcessorPerformance, PercentofMaximumFrequency FROM Win32_PerfFormattedData_Counters_ProcessorInformation WHERE Name='_Total'",
        );
        if let Some(c) = c.first() {
            raw.cpu.push((
                num(c.get("PercentProcessorPerformance")).unwrap_or(0.0),
                num(c.get("PercentofMaximumFrequency")).unwrap_or(0.0),
            ));
        }
    }
    let s1 = snapshot(&mut sys);
    raw.elapsed_sec = t0.elapsed().as_secs_f64();
    let c1 = crate::system_times();
    raw.ws = query(
        &con,
        "SELECT IDProcess, WorkingSetPrivate FROM Win32_PerfFormattedData_PerfProc_Process",
    )
    .iter()
    .filter_map(|r| {
        let pid = num(r.get("IDProcess"))? as u32;
        (pid > 0).then(|| (pid, num(r.get("WorkingSetPrivate")).unwrap_or(0.0)))
    })
    .collect();
    // Nome amigável só dos que podem virar causa.
    let before: HashMap<u32, &Snap> = s0.iter().map(|p| (p.pid, p)).collect();
    for p in &s1 {
        let Some(b) = before.get(&p.pid) else {
            continue;
        };
        let key = key_of(&p.name);
        if raw.desc.contains_key(&key) {
            continue;
        }
        let candidate = p.cpu_sec - b.cpu_sec >= 0.5
            || p.io - b.io >= 20.0 * MB
            || raw.ws.get(&p.pid).copied().unwrap_or(0.0) >= 150.0 * MB;
        if !candidate {
            continue;
        }
        if let Some(d) = sys
            .process(sysinfo::Pid::from_u32(p.pid))
            .and_then(|x| x.exe())
            .and_then(file_description)
        {
            raw.desc.insert(key, d);
        }
    }
    raw.s0 = s0;
    raw.s1 = s1;
    let cpu_total_pct = match (c0, c1) {
        (Some((i0, k0, u0)), Some((i1, k1, u1))) => {
            let total = (k1.saturating_sub(k0) + u1.saturating_sub(u0)) as f64;
            if total > 0.0 {
                (1.0 - i1.saturating_sub(i0) as f64 / total) * 100.0
            } else {
                0.0
            }
        }
        _ => 0.0,
    };
    let (total_mem, avail_mem) = mem_status();
    let measure = aggregate(
        &raw,
        &Ctx {
            cores: std::thread::available_parallelism().map_or(1, |n| n.get()),
            self_pid: std::process::id(),
            cpu_total_pct,
            total_mem,
            avail_mem,
            uptime_sec: sysinfo::System::uptime().ok(),
            system_drive: system_drive(),
            cpu_temp,
            gpu_temp,
        },
    );
    let result = analyze(&measure);
    *LAST_APPS.lock().unwrap() = Some(
        group_apps(&measure.processes)
            .into_iter()
            .filter(|a| a.endable && !a.system)
            .map(|a| (a.key, (a.name, a.pids)))
            .collect(),
    );
    let mut out = json!({ "ok": true, "at": now_ms() });
    if let (Some(o), Value::Object(r)) = (out.as_object_mut(), result) {
        o.extend(r);
    }
    out
}

/**
 * "Encerrar tarefa" de uma causa: todos os processos do app na medição, como
 * no Gerenciador de Tarefas. Confere o nome de cada PID na hora e nunca
 * encerra processos do Windows.
 */
pub fn end_app(key: &str) -> Value {
    let app = LAST_APPS
        .lock()
        .unwrap()
        .as_ref()
        .and_then(|m| m.get(key).cloned());
    let Some((name, pids)) = app.filter(|_| !is_protected(key)) else {
        return json!({ "ok": false, "reason": t("Esse programa não está na última medição. Meça de novo.") });
    };
    let forget = || {
        if let Some(m) = LAST_APPS.lock().unwrap().as_mut() {
            m.remove(key);
        }
    };
    let alive: Vec<u32> = pids
        .into_iter()
        .filter(|p| *p > 4 && !is_self(*p))
        .filter(|p| crate::processes::current_name(*p).is_some_and(|n| key_of(&n) == key))
        .collect();
    if alive.is_empty() {
        forget();
        return json!({ "ok": true, "name": name, "ended": 0, "alreadyClosed": true });
    }
    let (mut ended, mut denied) = (0, 0);
    for pid in alive {
        match terminate(pid) {
            Ok(()) | Err(KillError::Gone) => ended += 1, // fechou junto com o principal
            Err(KillError::Denied) => denied += 1,
            Err(KillError::Failed) => {}
        }
    }
    forget();
    if ended == 0 && denied > 0 {
        return json!({
            "ok": false,
            "name": name,
            "reason": tf(
                "{name} roda como administrador. Reabra o WinCare como administrador para encerrá-lo.",
                &[("name", name.clone())],
            ),
        });
    }
    json!({ "ok": true, "name": name, "ended": ended, "denied": denied })
}

#[cfg(test)]
mod tests {
    use super::*;

    const ELAPSED: f64 = 12.5;
    const CORES: usize = 8;
    const SELF: u32 = 42;

    /** Fotos: (pid, pai, nome, % da máquina no período, bytes lidos+gravados no período). */
    fn snaps(rows: &[(u32, u32, &str, f64, f64)]) -> (Vec<Snap>, Vec<Snap>) {
        let snap = |&(pid, ppid, name, cpu, io): &(u32, u32, &str, f64, f64), end: bool| Snap {
            pid,
            ppid,
            name: name.into(),
            cpu_sec: 100.0
                + if end {
                    cpu / 100.0 * CORES as f64 * ELAPSED
                } else {
                    0.0
                },
            io: 5e8 + if end { io } else { 0.0 },
            mem: 50.0 * MB,
        };
        (
            rows.iter().map(|r| snap(r, false)).collect(),
            rows.iter().map(|r| snap(r, true)).collect(),
        )
    }

    /** Disco: a 1ª amostra vem zerada (idle 0 = "100% ocupado"). */
    fn perf(busy: f64, bytes: f64, queue: f64) -> Vec<Vec<DiskSample>> {
        let d = |idle: f64, queue: f64, bytes: f64| DiskSample {
            name: "0 C:".into(),
            idle,
            queue,
            bytes,
        };
        let mut out = vec![vec![d(0.0, 0.0, 0.0)]];
        out.extend((0..4).map(|_| vec![d(100.0 - busy, queue, bytes)]));
        out
    }

    fn ctx() -> Ctx {
        Ctx {
            cores: CORES,
            self_pid: SELF,
            cpu_total_pct: 12.0,
            total_mem: 16.0 * GB,
            avail_mem: 9.0 * GB,
            uptime_sec: Some(2 * 86400),
            system_drive: Some(("C:".into(), 200.0 * GB, 500.0 * GB)),
            cpu_temp: Some(55.0),
            gpu_temp: None,
        }
    }

    fn raw(
        rows: &[(u32, u32, &str, f64, f64)],
        ws: &[(u32, f64)],
        desc: &[(&str, &str)],
        disks: Vec<Vec<DiskSample>>,
    ) -> Raw {
        let (s0, s1) = snaps(rows);
        Raw {
            elapsed_sec: ELAPSED,
            s0,
            s1,
            ws: ws.iter().copied().collect(),
            desc: desc
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
            disks,
            mem: std::iter::once((0.0, 0.0))
                .chain(std::iter::repeat_n((2.0, 40.0), 4))
                .collect(),
            cpu: std::iter::once((0.0, 0.0))
                .chain(std::iter::repeat_n((98.0, 100.0), 4))
                .collect(),
        }
    }

    fn ids(v: &Value) -> Vec<String> {
        v["causes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["id"].as_str().unwrap().to_string())
            .collect()
    }

    fn cause<'a>(v: &'a Value, id: &str) -> &'a Value {
        v["causes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["id"] == id)
            .unwrap()
    }

    #[test]
    fn pc_lento_na_ordem_do_impacto() {
        let r = raw(
            &[
                (0, 0, "System Idle Process", 700.0, 0.0),
                (SELF, 1, "wincare-tauri-poc.exe", 3.0, 0.0),
                (43, SELF, "msedgewebview2.exe", 2.0, 0.0), // a janela do próprio app
                (44, 43, "msedgewebview2.exe", 1.0, 0.0),
                (600, 700, "WmiPrvSE.exe", 4.0, 0.0),
                (100, 1, "chrome.exe", 12.0, 0.0),
                (101, 100, "chrome.exe", 5.0, 0.0),
                (102, 100, "chrome.exe", 3.0, 0.0),
                (200, 1, "Code.exe", 2.0, 0.0),
                (300, 1, "MsMpEng.exe", 12.0, 0.0),
                (400, 1, "TiWorker.exe", 8.0, 100.0 * MB),
                (800, 1, "svchost.exe", 25.0, 0.0),
            ],
            &[
                (100, 3.5 * GB),
                (101, 2.0 * GB),
                (102, 0.6 * GB),
                (200, 0.9 * GB),
            ],
            &[("chrome", "Google Chrome")],
            perf(90.0, 30.0 * MB, 2.0),
        );
        let mut c = ctx();
        c.cpu_total_pct = 85.0;
        c.avail_mem = 1.3 * GB;
        c.uptime_sec = Some(9 * 86400);
        c.cpu_temp = Some(72.0);
        let mut m = aggregate(&r, &c);
        m.page_reads_per_sec = Some(120.0);

        // O WMI (4%) sai do total; o WinCare e a janela dele saem da lista.
        assert_eq!(m.cpu_pct, 81.0);
        let keys: Vec<&str> = m.processes.iter().map(|p| p.key.as_str()).collect();
        assert!(!keys.iter().any(|k| [
            "wmiprvse",
            "wincare-tauri-poc",
            "msedgewebview2",
            "system idle process"
        ]
        .contains(k)));
        assert_eq!(
            m.disks[0].busy_pct, 90.0,
            "a 1ª amostra zerada foi descartada"
        );

        let out = analyze(&m);
        assert_eq!(
            ids(&out),
            [
                "disk",
                "mem:chrome",
                "memory",
                "windows-update",
                "cpu:chrome",
                "system:svchost",
                "antivirus",
                "uptime"
            ]
        );
        let chrome = cause(&out, "mem:chrome");
        assert_eq!(
            chrome["title"],
            "Google Chrome está usando 6,1 GB de memória"
        );
        assert_eq!(chrome["impact"], "high");
        assert!(chrome["detail"]
            .as_str()
            .unwrap()
            .contains("Soma de 3 processos; é 38% da memória do PC"));
        assert_eq!(
            chrome["action"],
            json!({ "type": "end-app", "key": "chrome", "label": "Encerrar tarefa", "appName": "Google Chrome", "count": 3 })
        );
        let disk = cause(&out, "disk");
        assert_eq!(disk["title"], "Disco C: ocupado 90% do tempo");
        assert!(disk["detail"]
            .as_str()
            .unwrap()
            .contains("TiWorker (8 MB/s)"));
        assert_eq!(disk["action"]["target"], "start ms-settings:windowsupdate");
        assert_eq!(
            cause(&out, "cpu:chrome")["title"],
            "Google Chrome está usando 20% do processador"
        );
        let svchost = cause(&out, "system:svchost");
        assert!(svchost["title"]
            .as_str()
            .unwrap()
            .starts_with("Serviços do Windows (svchost)"));
        assert_eq!(svchost["action"], Value::Null);
        assert_eq!(cause(&out, "memory")["action"]["type"], "optimize-memory");
        let s = &out["summary"];
        assert_eq!(
            (
                s["cpuPct"].as_f64(),
                s["memPct"].as_f64(),
                s["diskBusyPct"].as_f64(),
                s["diskLabel"].as_str()
            ),
            (Some(81.0), Some(92.0), Some(90.0), Some("C:"))
        );
    }

    #[test]
    fn pc_tranquilo_sem_causa_inventada() {
        let r = raw(
            &[
                (100, 1, "chrome.exe", 1.0, 0.0),
                (200, 1, "Code.exe", 2.0, 0.0),
                (800, 1, "svchost.exe", 1.0, 0.0),
            ],
            &[(100, 1.2 * GB), (200, 0.5 * GB)],
            &[],
            perf(5.0, MB / 2.0, 0.0),
        );
        assert!(analyze(&aggregate(&r, &ctx()))["causes"]
            .as_array()
            .unwrap()
            .is_empty());
    }

    #[test]
    fn leituras_estranhas_e_pid_reaproveitado() {
        let mut r = raw(
            &[(100, 1, "chrome.exe", 50.0, 0.0)],
            &[],
            &[],
            perf(100.0, 0.0, 0.0),
        );
        r.s1[0].name = "game.exe".into(); // outro programa ganhou o mesmo PID
        r.mem.clear();
        r.cpu.clear();
        let mut c = ctx();
        c.cpu_total_pct = 10.0;
        c.avail_mem = 8.0 * GB;
        let m = aggregate(&r, &c);
        assert!(m.processes.is_empty());
        assert_eq!(m.cpu_speed_pct, None);
        // Disco "100% ocupado" sem ler nem gravar nada: contador com defeito.
        assert!(analyze(&m)["causes"].as_array().unwrap().is_empty());
    }

    #[test]
    fn quente_lento_disco_cheio_e_app_grande() {
        let r = raw(
            &[(100, 1, "Photoshop.exe", 45.0, 0.0)],
            &[(100, 7.0 * GB)],
            &[("photoshop", "Adobe Photoshop 2026")],
            perf(5.0, MB / 2.0, 0.0),
        );
        let mut c = ctx();
        c.cpu_total_pct = 60.0;
        c.cpu_temp = Some(96.0);
        c.gpu_temp = Some(70.0);
        c.system_drive = Some(("C:".into(), 4.0 * GB, 250.0 * GB));
        let mut m = aggregate(&r, &c);
        m.cpu_speed_pct = Some(38.0);
        let out = analyze(&m);
        let list = ids(&out);
        assert!(list.contains(&"cpu:photoshop".to_string()));
        // 7 GB de 16 (44%) aparece mesmo com memória sobrando.
        assert!(list.contains(&"mem:photoshop".to_string()));
        assert!(
            !list.contains(&"memory".to_string()),
            "memória não está cheia"
        );
        let temp = cause(&out, "temperature");
        assert_eq!(temp["title"], "Processador a 96 °C");
        assert_eq!(temp["impact"], "high");
        assert_eq!(
            cause(&out, "cpu-speed")["action"]["target"],
            "start ms-settings:powersleep"
        );
        let full = cause(&out, "disk-full");
        assert_eq!(full["title"], "Disco C: quase cheio: 4,0 GB livres");
        assert_eq!(full["action"]["to"], "/limpeza");
        let scores: Vec<f64> = out["causes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["score"].as_f64().unwrap())
            .collect();
        assert!(scores.windows(2).all(|w| w[0] >= w[1]));
        assert_eq!(drive_letters("1 D: E:"), ["D:", "E:"]);
        assert_eq!(gb_text(850.0 * MB), "850 MB");
        assert_eq!(gb_text(12.0 * GB), "12 GB");
    }
}
