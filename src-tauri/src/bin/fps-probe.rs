// Ferramenta de teste do leitor de FPS (src/fps.rs): mostra, a cada segundo, os
// processos que estão apresentando quadros e, no fim, quanto o medidor gastou.
//
//   cargo run --release --bin fps-probe -- 15
#[path = "../fps.rs"]
#[allow(dead_code)]
mod fps;

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

fn cpu_seconds() -> f64 {
    use windows::Win32::Foundation::FILETIME;
    use windows::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes};
    let (mut a, mut b, mut k, mut u) = (
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
    );
    // SAFETY: o processo atual e quatro FILETIME na pilha.
    let _ = unsafe { GetProcessTimes(GetCurrentProcess(), &mut a, &mut b, &mut k, &mut u) };
    let ticks = |f: FILETIME| ((f.dwHighDateTime as u64) << 32 | f.dwLowDateTime as u64) as f64;
    (ticks(k) + ticks(u)) / 1e7
}

fn main() {
    let seconds: u64 = std::env::args()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(10);
    let tracker = Arc::new(Mutex::new(fps::Tracker::default()));
    let sink = tracker.clone();
    let live = match fps::Live::start("WinCare-FPS-Probe", move |p| sink.lock().unwrap().push(p)) {
        Ok(live) => live,
        Err(code) => {
            eprintln!("Não abriu a sessão ETW (erro {code}). 5 = sem permissão.");
            std::process::exit(1);
        }
    };
    let (start, cpu0) = (Instant::now(), cpu_seconds());
    let mut names = std::collections::HashMap::new();
    for second in 1..=seconds {
        std::thread::sleep(Duration::from_secs(1));
        let drained = tracker.lock().unwrap().drain();
        let mut rows: Vec<(u32, fps::FrameStats)> = drained
            .into_iter()
            .filter_map(|(pid, f)| fps::frame_stats(&f).map(|s| (pid, s)))
            .collect();
        rows.sort_by_key(|r| std::cmp::Reverse(r.1.frames));
        let line: Vec<String> = rows
            .iter()
            .take(4)
            .map(|(pid, s)| {
                let name = names
                    .entry(*pid)
                    .or_insert_with(|| {
                        fps::process_path(*pid)
                            .and_then(|p| p.rsplit('\\').next().map(str::to_string))
                            .unwrap_or_else(|| format!("pid {pid}"))
                    })
                    .clone();
                format!(
                    "{name}: {:.0} fps (média {:.1} ms, 1% low {:.0}, pior {:.0} ms, {} quadros)",
                    s.fps, s.avg_ms, s.low1_fps, s.max_ms, s.frames
                )
            })
            .collect();
        println!(
            "[{second:>2}s] {}",
            if line.is_empty() {
                "nenhum quadro".into()
            } else {
                line.join(" | ")
            }
        );
    }
    let wall = start.elapsed().as_secs_f64();
    let cpu = cpu_seconds() - cpu0;
    drop(live);
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get()) as f64;
    println!(
        "CPU do medidor: {:.2}% de um núcleo ({:.3}% do PC com {cores} núcleos)",
        cpu / wall * 100.0,
        cpu / wall / cores * 100.0
    );
}
