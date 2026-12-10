// FPS pelos eventos de apresentação de quadros do Windows (ETW), do mesmo jeito
// que o PresentMon e a Xbox Game Bar: nada é injetado no jogo (anticheat não
// reclama) e não há driver.
//
// Provedores: Microsoft-Windows-DXGI (DirectX 10 a 12, e Vulkan/OpenGL quando o
// driver apresenta pela DXGI) e Microsoft-Windows-D3D9 (DirectX 9). Cada
// Present_Start é um quadro do jogo; o tempo entre dois deles é o tempo de quadro.
//
// Permissão: o Windows só deixa abrir uma sessão ETW a administradores e ao
// grupo "Usuários de log de desempenho" (S-1-5-32-559).
use std::collections::HashMap;

use windows::core::{GUID, PCWSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, ERROR_SUCCESS, WIN32_ERROR};
use windows::Win32::System::Diagnostics::Etw::{
    CloseTrace, ControlTraceW, EnableTraceEx2, OpenTraceW, ProcessTrace, StartTraceW,
    CONTROLTRACE_HANDLE, EVENT_CONTROL_CODE_ENABLE_PROVIDER, EVENT_HEADER_FLAG_64_BIT_HEADER,
    EVENT_RECORD, EVENT_TRACE_CONTROL_STOP, EVENT_TRACE_LOGFILEW, EVENT_TRACE_PROPERTIES,
    EVENT_TRACE_REAL_TIME_MODE, PROCESSTRACE_HANDLE, PROCESS_TRACE_MODE_EVENT_RECORD,
    PROCESS_TRACE_MODE_REAL_TIME, TRACE_LEVEL_INFORMATION, WNODE_FLAG_TRACED_GUID,
};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};

/** Microsoft-Windows-DXGI. */
pub const DXGI: GUID = GUID::from_u128(0xCA11C036_0102_4A2D_A6AD_F03CFED5D3C9);
/** Microsoft-Windows-D3D9. */
pub const D3D9: GUID = GUID::from_u128(0x783ACA0A_790E_4D7F_8451_AA850511C6B9);
const DXGI_PRESENT_START: u16 = 42;
const D3D9_PRESENT_START: u16 = 1;
/** Palavra-chave "Events" dos dois provedores (só as chamadas, sem objetos). */
const KEYWORD_EVENTS: u64 = 0x2;
/** DXGI_PRESENT_TEST: o jogo só pergunta se pode apresentar, não é um quadro. */
const DXGI_PRESENT_TEST: u32 = 0x1;
/** Pausa maior que isto não é tempo de quadro (jogo minimizado, tela de carregamento). */
const MAX_FRAME_MS: f64 = 1000.0;

const ERROR_ALREADY_EXISTS: u32 = 183;

/** Um quadro apresentado. */
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Present {
    pub pid: u32,
    /** Cadeia de troca (o mesmo processo pode ter mais de uma janela que desenha). */
    pub swapchain: u64,
    /** Momento do quadro, em ms (relógio de alta precisão do Windows). */
    pub time_ms: f64,
}

/** Lê o ponteiro da cadeia de troca e as flags do Present_Start (DXGI ou D3D9). */
pub fn parse_present(
    provider: &GUID,
    event_id: u16,
    header_flags: u16,
    pid: u32,
    time_ms: f64,
    data: &[u8],
) -> Option<Present> {
    let dxgi = *provider == DXGI && event_id == DXGI_PRESENT_START;
    let d3d9 = *provider == D3D9 && event_id == D3D9_PRESENT_START;
    if !dxgi && !d3d9 {
        return None;
    }
    let pointer = if u32::from(header_flags) & EVENT_HEADER_FLAG_64_BIT_HEADER != 0 {
        8
    } else {
        4
    };
    let swapchain = match pointer {
        8 => u64::from_le_bytes(data.get(..8)?.try_into().ok()?),
        _ => u64::from(u32::from_le_bytes(data.get(..4)?.try_into().ok()?)),
    };
    let flags = u32::from_le_bytes(data.get(pointer..pointer + 4)?.try_into().ok()?);
    if dxgi && flags & DXGI_PRESENT_TEST != 0 {
        return None;
    }
    Some(Present {
        pid,
        swapchain,
        time_ms,
    })
}

/* ------------------------------ Estatística ------------------------------ */

#[derive(Clone, Debug, PartialEq)]
pub struct FrameStats {
    pub frames: usize,
    /** FPS médio no período (1000 / tempo de quadro médio). */
    pub fps: f64,
    pub avg_ms: f64,
    /** 99% dos quadros ficaram abaixo disto. */
    pub p99_ms: f64,
    /** "1% low": o FPS dos quadros mais lentos (1000 / p99). */
    pub low1_fps: f64,
    pub max_ms: f64,
}

/** Percentil (0 a 100) de uma lista já ordenada. */
pub fn percentile(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let rank = ((p / 100.0) * sorted.len() as f64).ceil() as usize;
    sorted[rank.clamp(1, sorted.len()) - 1]
}

/** Resumo dos tempos de quadro (ms). Precisa de pelo menos 2 quadros. */
pub fn frame_stats(frame_ms: &[f64]) -> Option<FrameStats> {
    if frame_ms.len() < 2 {
        return None;
    }
    let total: f64 = frame_ms.iter().sum();
    if total <= 0.0 {
        return None;
    }
    let mut sorted = frame_ms.to_vec();
    sorted.sort_by(f64::total_cmp);
    let avg_ms = total / frame_ms.len() as f64;
    let p99_ms = percentile(&sorted, 99.0);
    Some(FrameStats {
        frames: frame_ms.len(),
        fps: 1000.0 / avg_ms,
        avg_ms,
        p99_ms,
        low1_fps: if p99_ms > 0.0 { 1000.0 / p99_ms } else { 0.0 },
        max_ms: *sorted.last().unwrap_or(&0.0),
    })
}

/**
 * Junta os quadros que chegam por processo. `drain` devolve os tempos de quadro
 * desde a última chamada, da cadeia de troca que mais desenhou em cada processo
 * (a janela do jogo, não um menu ou um overlay).
 */
#[derive(Default)]
pub struct Tracker {
    last: HashMap<(u32, u64), f64>,
    frames: HashMap<(u32, u64), Vec<f64>>,
    latest: f64,
}

impl Tracker {
    pub fn push(&mut self, p: Present) {
        self.latest = self.latest.max(p.time_ms);
        let key = (p.pid, p.swapchain);
        if let Some(prev) = self.last.insert(key, p.time_ms) {
            let delta = p.time_ms - prev;
            if delta > 0.0 && delta <= MAX_FRAME_MS {
                self.frames.entry(key).or_default().push(delta);
            }
        }
    }

    /** Tempos de quadro (ms) por processo desde a última chamada. */
    pub fn drain(&mut self) -> HashMap<u32, Vec<f64>> {
        let mut best: HashMap<u32, Vec<f64>> = HashMap::new();
        for ((pid, _), frames) in self.frames.drain() {
            let slot = best.entry(pid).or_default();
            if frames.len() > slot.len() {
                *slot = frames;
            }
        }
        best
    }

    /** Esquece processos que pararam de desenhar há `ms` (não cresce para sempre). */
    pub fn forget_idle(&mut self, ms: f64) {
        let limit = self.latest - ms;
        self.last.retain(|_, last| *last >= limit);
    }
}

/* ------------------------------ Sessão ETW ------------------------------ */

struct Context {
    /** Ticks por ms do relógio da sessão (QueryPerformanceCounter). */
    ticks_per_ms: f64,
    sink: Box<dyn Fn(Present) + Send + Sync>,
}

unsafe extern "system" fn on_event(record: *mut EVENT_RECORD) {
    // SAFETY: o Windows passa um registro válido durante a chamada; o contexto é
    // o Box criado em `Live::start`, solto só depois que ProcessTrace termina.
    let Some(r) = (unsafe { record.as_ref() }) else {
        return;
    };
    let Some(ctx) = (unsafe { (r.UserContext as *const Context).as_ref() }) else {
        return;
    };
    let data: &[u8] = if r.UserData.is_null() || r.UserDataLength == 0 {
        &[]
    } else {
        // SAFETY: UserData tem UserDataLength bytes durante a chamada.
        unsafe { std::slice::from_raw_parts(r.UserData as *const u8, r.UserDataLength as usize) }
    };
    let h = &r.EventHeader;
    let time_ms = h.TimeStamp as f64 / ctx.ticks_per_ms;
    if let Some(present) = parse_present(
        &h.ProviderId,
        h.EventDescriptor.Id,
        h.Flags,
        h.ProcessId,
        time_ms,
        data,
    ) {
        (ctx.sink)(present);
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

/** EVENT_TRACE_PROPERTIES com espaço para o nome da sessão logo depois. */
fn properties(name_len: usize) -> Vec<u64> {
    let base = std::mem::size_of::<EVENT_TRACE_PROPERTIES>();
    let total = base + name_len * 2;
    let mut buf = vec![0u64; total.div_ceil(8)];
    let p = buf.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES;
    // SAFETY: o buffer tem `total` bytes, alinhado a 8, e começa com a estrutura.
    unsafe {
        (*p).Wnode.BufferSize = total as u32;
        (*p).Wnode.Flags = WNODE_FLAG_TRACED_GUID;
        // 1 = QueryPerformanceCounter: precisão de microssegundos.
        (*p).Wnode.ClientContext = 1;
        (*p).LogFileMode = EVENT_TRACE_REAL_TIME_MODE;
        // Entrega a cada segundo mesmo com poucos eventos (painel ao vivo).
        (*p).FlushTimer = 1;
        (*p).LoggerNameOffset = base as u32;
    }
    buf
}

fn stop_session(name: &[u16], handle: CONTROLTRACE_HANDLE) -> WIN32_ERROR {
    let mut props = properties(name.len());
    // SAFETY: nome terminado em zero; buffer de propriedades do tamanho certo.
    unsafe {
        ControlTraceW(
            handle,
            PCWSTR(name.as_ptr()),
            props.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES,
            EVENT_TRACE_CONTROL_STOP,
        )
    }
}

/** Sessão ETW em tempo real; para ao sair de escopo. */
pub struct Live {
    name: Vec<u16>,
    handle: CONTROLTRACE_HANDLE,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Live {
    /**
     * Abre a sessão `session` e chama `sink` a cada quadro, numa thread própria.
     * Erro: o código do Windows (5 = sem permissão).
     */
    pub fn start(
        session: &str,
        sink: impl Fn(Present) + Send + Sync + 'static,
    ) -> Result<Live, u32> {
        let mut name = wide(session);
        // Sessão que ficou de uma execução que caiu: fecha antes.
        let _ = stop_session(&name, CONTROLTRACE_HANDLE::default());
        let mut props = properties(name.len());
        let mut handle = CONTROLTRACE_HANDLE::default();
        // SAFETY: nome terminado em zero e buffer de propriedades válido.
        let started = unsafe {
            StartTraceW(
                &mut handle,
                PCWSTR(name.as_ptr()),
                props.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES,
            )
        };
        if started != ERROR_SUCCESS {
            return Err(if started.0 == ERROR_ALREADY_EXISTS {
                ERROR_ALREADY_EXISTS
            } else {
                started.0
            });
        }
        for provider in [DXGI, D3D9] {
            // SAFETY: sessão aberta e GUID na pilha.
            let enabled = unsafe {
                EnableTraceEx2(
                    handle,
                    &provider,
                    EVENT_CONTROL_CODE_ENABLE_PROVIDER.0,
                    TRACE_LEVEL_INFORMATION as u8,
                    KEYWORD_EVENTS,
                    0,
                    0,
                    None,
                )
            };
            if enabled != ERROR_SUCCESS {
                let _ = stop_session(&name, handle);
                return Err(enabled.0);
            }
        }
        let context = Box::into_raw(Box::new(Context {
            ticks_per_ms: 0.0,
            sink: Box::new(sink),
        }));
        let mut logfile = EVENT_TRACE_LOGFILEW {
            LoggerName: PWSTR(name.as_mut_ptr()),
            Context: context as *mut _,
            ..Default::default()
        };
        logfile.Anonymous1.ProcessTraceMode =
            PROCESS_TRACE_MODE_REAL_TIME | PROCESS_TRACE_MODE_EVENT_RECORD;
        logfile.Anonymous2.EventRecordCallback = Some(on_event);
        // SAFETY: estrutura preenchida acima; o nome vive em `name` (no Live).
        let trace = unsafe { OpenTraceW(&mut logfile) };
        if trace.Value == u64::MAX || trace.Value == 0 {
            let _ = stop_session(&name, handle);
            // SAFETY: ninguém mais usa o contexto (ProcessTrace não rodou).
            drop(unsafe { Box::from_raw(context) });
            // SAFETY: só lê o último erro desta thread.
            return Err(unsafe { windows::Win32::Foundation::GetLastError() }.0);
        }
        let freq = logfile.LogfileHeader.PerfFreq;
        // SAFETY: ProcessTrace ainda não começou: ninguém lê o contexto agora.
        unsafe {
            (*context).ticks_per_ms = if freq > 0 {
                freq as f64 / 1000.0
            } else {
                10_000.0
            };
        }
        let context_addr = context as usize;
        let thread = std::thread::Builder::new()
            .name("fps-etw".into())
            .spawn(move || {
                let handles = [PROCESSTRACE_HANDLE { Value: trace.Value }];
                // SAFETY: bloqueia até a sessão parar; depois fecha e solta o contexto.
                unsafe {
                    let _ = ProcessTrace(&handles, None, None);
                    let _ = CloseTrace(handles[0]);
                    drop(Box::from_raw(context_addr as *mut Context));
                }
            })
            .map_err(|_| {
                let _ = stop_session(&name, handle);
                0u32
            })?;
        Ok(Live {
            name,
            handle,
            thread: Some(thread),
        })
    }
}

impl Drop for Live {
    fn drop(&mut self) {
        let _ = stop_session(&self.name, self.handle);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/** Caminho do exe de um processo ("C:\Jogos\x\jogo.exe"). */
pub fn process_path(pid: u32) -> Option<String> {
    // SAFETY: só consulta; o handle é fechado logo depois.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            PWSTR(buf.as_mut_ptr()),
            &mut len,
        );
        let _ = CloseHandle(handle);
        ok.ok()?;
        Some(String::from_utf16_lossy(&buf[..len as usize]))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn payload(pointer: u64, flags: u32, wide_ptr: bool) -> Vec<u8> {
        let mut v = if wide_ptr {
            pointer.to_le_bytes().to_vec()
        } else {
            (pointer as u32).to_le_bytes().to_vec()
        };
        v.extend(flags.to_le_bytes());
        v.extend(1i32.to_le_bytes());
        v
    }

    #[test]
    fn le_present_dxgi_e_d3d9() {
        let flag64 = EVENT_HEADER_FLAG_64_BIT_HEADER as u16;
        let p = parse_present(&DXGI, 42, flag64, 7, 10.0, &payload(0xABCD, 0, true)).unwrap();
        assert_eq!((p.pid, p.swapchain, p.time_ms), (7, 0xABCD, 10.0));
        // Processo de 32 bits: ponteiro de 4 bytes.
        let p = parse_present(&D3D9, 1, 0, 8, 5.0, &payload(0x1234, 0, false)).unwrap();
        assert_eq!(p.swapchain, 0x1234);
        // Present de teste não é quadro; outro evento também não.
        assert!(parse_present(&DXGI, 42, flag64, 7, 1.0, &payload(1, 1, true)).is_none());
        assert!(parse_present(&DXGI, 43, flag64, 7, 1.0, &payload(1, 0, true)).is_none());
        assert!(parse_present(&D3D9, 42, flag64, 7, 1.0, &payload(1, 0, true)).is_none());
        // Dados curtos: ignora sem quebrar.
        assert!(parse_present(&DXGI, 42, flag64, 7, 1.0, &[1, 2, 3]).is_none());
    }

    #[test]
    fn estatistica_dos_quadros() {
        // 99 quadros de 10 ms e 1 de 50 ms.
        let mut frames = vec![10.0; 99];
        frames.push(50.0);
        let s = frame_stats(&frames).unwrap();
        assert_eq!(s.frames, 100);
        assert!((s.avg_ms - 10.4).abs() < 1e-9);
        assert!((s.fps - 1000.0 / 10.4).abs() < 1e-9);
        assert_eq!(s.p99_ms, 10.0);
        assert_eq!(s.max_ms, 50.0);
        assert!(frame_stats(&[16.0]).is_none());
        assert_eq!(percentile(&[1.0, 2.0, 3.0, 4.0], 50.0), 2.0);
        assert_eq!(percentile(&[1.0, 2.0, 3.0, 4.0], 100.0), 4.0);
    }

    #[test]
    fn tracker_escolhe_a_janela_que_mais_desenha() {
        let mut t = Tracker::default();
        let at = |pid, swapchain, time_ms| Present {
            pid,
            swapchain,
            time_ms,
        };
        for i in 0..10 {
            t.push(at(1, 100, i as f64 * 16.0));
        }
        t.push(at(1, 200, 0.0));
        t.push(at(1, 200, 500.0));
        // Pausa longa (tela de carregamento) não entra.
        t.push(at(2, 1, 0.0));
        t.push(at(2, 1, 5000.0));
        let drained = t.drain();
        assert_eq!(drained[&1].len(), 9);
        assert!(drained[&1].iter().all(|ms| *ms == 16.0));
        assert!(!drained.contains_key(&2));
        assert!(t.drain().is_empty());
        t.forget_idle(4000.0);
        assert_eq!(t.last.len(), 1);
    }
}
