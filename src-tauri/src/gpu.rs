// Temperatura, uso e memória da placa de vídeo, como system-metrics.cjs (Electron):
// - NVIDIA: nvidia-smi (vem com o driver);
// - AMD: ADL PMLog (atiadlxx.dll, do driver), o mesmo que o Adrenalin e o
//   Gerenciador de Tarefas usam. O Electron chamava a DLL por um script do
//   PowerShell (collect-gpu.ps1); aqui é chamada direto.
// O Windows não informa temperatura de placa de vídeo sem o driver do fabricante.
// Memória total: o nvidia-smi informa; nas outras placas vem do registro do
// driver (HardwareInformation.qwMemorySize), que o Electron não lia.
use std::ffi::c_void;
use std::os::windows::process::CommandExt;
use std::sync::Mutex;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Reading {
    pub temperature: Option<u32>,
    pub usage: Option<u32>,
    pub memory_used_mb: Option<u64>,
    pub memory_total_mb: Option<u64>,
}

/* ------------------------------ NVIDIA ------------------------------ */

fn nvidia_smi() -> Option<std::path::PathBuf> {
    let program_files =
        std::env::var("ProgramFiles").unwrap_or_else(|_| "C:\\Program Files".into());
    let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
    [
        std::path::Path::new(&program_files).join("NVIDIA Corporation\\NVSMI\\nvidia-smi.exe"),
        std::path::Path::new(&system_root).join("System32\\nvidia-smi.exe"),
    ]
    .into_iter()
    .find(|p| p.is_file())
}

/** "NVIDIA GeForce RTX 3060, 12, 48, 1500, 12288" → leitura. */
pub fn parse_nvidia(text: &str) -> Option<Reading> {
    let line = text.lines().find(|l| !l.trim().is_empty())?;
    let parts: Vec<&str> = line.split(',').map(str::trim).collect();
    if parts.len() < 5 {
        return None;
    }
    let n = |s: &str| s.parse::<f64>().ok().filter(|v| v.is_finite());
    Some(Reading {
        usage: n(parts[1]).map(|v| v.clamp(0.0, 100.0).round() as u32),
        temperature: n(parts[2]).filter(|v| *v > 0.0).map(|v| v.round() as u32),
        memory_used_mb: n(parts[3]).map(|v| v.round() as u64),
        memory_total_mb: n(parts[4]).filter(|v| *v > 0.0).map(|v| v.round() as u64),
    })
}

fn read_nvidia() -> Option<Reading> {
    let exe = nvidia_smi()?;
    let out = std::process::Command::new(exe)
        .args([
            "--query-gpu=name,utilization.gpu,temperature.gpu,memory.used,memory.total",
            "--format=csv,noheader,nounits",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    parse_nvidia(&String::from_utf8_lossy(&out.stdout))
        .filter(|r| r.temperature.is_some() || r.usage.is_some())
}

/* ------------------------------ AMD (ADL) ------------------------------ */

const ADL_PMLOG_MAX_SENSORS: usize = 256;
const PMLOG_TEMPERATURE_EDGE: usize = 8;
const PMLOG_INFO_ACTIVITY_GFX: usize = 17;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct SensorData {
    supported: i32,
    value: i32,
}

#[repr(C)]
struct PmLogData {
    size: i32,
    sensors: [SensorData; ADL_PMLOG_MAX_SENSORS],
}

type AllocFn = extern "C" fn(i32) -> *mut c_void;
type CreateFn = unsafe extern "C" fn(AllocFn, i32, *mut *mut c_void) -> i32;
type QueryFn = unsafe extern "C" fn(*mut c_void, i32, *mut PmLogData) -> i32;

extern "C" {
    fn malloc(size: usize) -> *mut c_void;
}

/** O ADL pede memória por este callback (como o Marshal.AllocHGlobal do script). */
extern "C" fn adl_alloc(size: i32) -> *mut c_void {
    // SAFETY: malloc do C; o ADL só usa o bloco devolvido.
    unsafe { malloc(size.max(1) as usize) }
}

struct Adl {
    context: usize,
    query: QueryFn,
}

/** Contexto do ADL aberto uma vez (None = PC sem driver da AMD). */
static ADL: Mutex<Option<Option<Adl>>> = Mutex::new(None);

fn open_adl() -> Option<Adl> {
    use windows::core::{s, HSTRING};
    use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
    let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
    let dll = std::path::Path::new(&system_root).join("System32\\atiadlxx.dll");
    if !dll.is_file() {
        return None;
    }
    // SAFETY: DLL do driver da AMD, carregada pelo caminho completo; as
    // assinaturas são as do ADL SDK (as mesmas do collect-gpu.ps1).
    unsafe {
        let lib = LoadLibraryW(&HSTRING::from(dll.as_os_str())).ok()?;
        let create: CreateFn =
            std::mem::transmute(GetProcAddress(lib, s!("ADL2_Main_Control_Create"))?);
        let query: QueryFn =
            std::mem::transmute(GetProcAddress(lib, s!("ADL2_New_QueryPMLogData_Get"))?);
        let mut context = std::ptr::null_mut();
        if create(adl_alloc, 1, &mut context) != 0 || context.is_null() {
            return None;
        }
        Some(Adl {
            context: context as usize,
            query,
        })
    }
}

/** Temperatura e uso da 1ª placa AMD que informa temperatura (a dedicada). */
fn read_amd() -> Option<Reading> {
    let mut guard = ADL.lock().unwrap();
    let adl = guard.get_or_insert_with(open_adl).as_ref()?;
    let mut out = Reading::default();
    for index in 0..16 {
        let mut data = PmLogData {
            size: std::mem::size_of::<PmLogData>() as i32,
            sensors: [SensorData::default(); ADL_PMLOG_MAX_SENSORS],
        };
        // SAFETY: contexto válido; estrutura do tamanho que o ADL espera.
        if unsafe { (adl.query)(adl.context as *mut c_void, index, &mut data) } != 0 {
            continue;
        }
        let edge = data.sensors[PMLOG_TEMPERATURE_EDGE];
        let gfx = data.sensors[PMLOG_INFO_ACTIVITY_GFX];
        if gfx.supported != 0 && (0..=100).contains(&gfx.value) {
            out.usage = Some(gfx.value as u32);
        }
        if edge.supported != 0 && edge.value > 0 && edge.value < 130 {
            out.temperature = Some(edge.value as u32);
            break;
        }
    }
    (out.temperature.is_some() || out.usage.is_some()).then_some(out)
}

/* ------------------------------ Memória total ------------------------------ */

/** Maior memória dedicada informada pelos drivers de vídeo (MB). */
pub fn memory_total_mb() -> Option<u64> {
    use winreg::enums::HKEY_LOCAL_MACHINE;
    let class = winreg::RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey(
            "SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}",
        )
        .ok()?;
    class
        .enum_keys()
        .flatten()
        .filter(|k| k.len() == 4 && k.chars().all(|c| c.is_ascii_digit()))
        .filter_map(|k| class.open_subkey(k).ok())
        .filter_map(|k| {
            k.get_value::<u64, _>("HardwareInformation.qwMemorySize")
                .ok()
        })
        .max()
        .filter(|b| *b > 0)
        .map(|b| b / (1024 * 1024))
}

/** Leitura do driver da placa de vídeo: NVIDIA primeiro, depois AMD (como o Electron). */
pub fn read() -> Reading {
    read_nvidia().or_else(read_amd).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saida_do_nvidia_smi() {
        let r = parse_nvidia("NVIDIA GeForce RTX 3060, 12, 48, 1500, 12288\r\n").unwrap();
        assert_eq!(
            r,
            Reading {
                temperature: Some(48),
                usage: Some(12),
                memory_used_mb: Some(1500),
                memory_total_mb: Some(12288)
            }
        );
        let na = parse_nvidia("NVIDIA T400, [N/A], [N/A], 300, 4096").unwrap();
        assert_eq!((na.usage, na.temperature), (None, None));
        assert!(parse_nvidia("").is_none());
        assert_eq!(std::mem::size_of::<PmLogData>(), 4 + 256 * 8);
    }
}
