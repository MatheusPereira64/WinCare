// Tempo de inicialização do Windows, como boot-times.cjs (Electron), lido dos
// logs de eventos (sem administrador). O Electron usava Get-WinEvent no
// PowerShell; aqui é a mesma consulta pela API do log de eventos:
//  - System / Kernel-General 12: o Windows começou a carregar;
//  - System / Winlogon 7001: o usuário entrou (login);
//  - Shell-Core/Operational 9706: terminou de abrir os programas das chaves
//    Run (a fase que os programas de inicialização deixam lenta).
// Compara os boots antes e depois da última mudança na tela Inicialização
// (gravada no histórico como startup-enable/startup-disable).
use serde_json::{json, Value};
use windows::core::HSTRING;
use windows::Win32::System::EventLog::{
    EvtClose, EvtCreateRenderContext, EvtNext, EvtQuery, EvtQueryChannelPath, EvtRender,
    EvtRenderContextSystem, EvtRenderEventValues, EvtSystemTimeCreated, EVT_HANDLE, EVT_VARIANT,
};

const MINUTE: u64 = 60 * 1000;
const DAY: u64 = 24 * 60 * MINUTE;
/** Mais que isso entre ligar e o login = PC ficou parado na tela de bloqueio. */
const MAX_TO_LOGON: u64 = 10 * MINUTE;
/** Janela depois do login para os programas de inicialização terminarem. */
const MAX_TO_READY: u64 = 15 * MINUTE;
const LOOKBACK_DAYS: u64 = 60;
const MAX_BOOTS: usize = 20;
/** Quantos boots de cada lado entram na média antes/depois. */
const COMPARE_BOOTS: usize = 5;

#[derive(Clone, Debug, PartialEq)]
pub struct Boot {
    pub ts: u64,
    pub logon_ms: u64,
    pub ready_ms: Option<u64>,
}

/** Junta os três tipos de evento em boots, o mais recente primeiro. */
pub fn pair_boots(mut boots: Vec<u64>, mut logons: Vec<u64>, mut ready: Vec<u64>) -> Vec<Boot> {
    for list in [&mut boots, &mut logons, &mut ready] {
        list.retain(|t| *t > 0);
        list.sort_unstable();
    }
    let mut out = Vec::new();
    for (i, &ts) in boots.iter().enumerate() {
        let next = boots.get(i + 1).copied().unwrap_or(u64::MAX);
        let Some(&logon) = logons
            .iter()
            .find(|&&t| t > ts && t < next && t - ts <= MAX_TO_LOGON)
        else {
            continue;
        };
        let done = ready
            .iter()
            .rev()
            .find(|&&t| t > logon && t < next && t - logon <= MAX_TO_READY);
        out.push(Boot {
            ts,
            logon_ms: logon - ts,
            ready_ms: done.map(|d| d - logon),
        });
    }
    out.reverse();
    out.truncate(MAX_BOOTS);
    out
}

/** Última mudança na Inicialização feita pelo WinCare (histórico). */
pub fn last_startup_change(events: &[Value]) -> Option<Value> {
    events
        .iter()
        .filter(|e| e["ok"] != json!(false))
        .filter(|e| matches!(e["action"].as_str(), Some("startup-disable" | "startup-enable")))
        .fold(None::<&Value>, |best, e| match best {
            Some(b) if e["ts"].as_u64() <= b["ts"].as_u64() => Some(b),
            _ => Some(e),
        })
        .map(|e| {
            json!({
                "ts": e["ts"],
                "action": e["action"],
                "subject": e.get("subject").filter(|s| !s.is_null() && s.as_str() != Some("")).cloned().unwrap_or(Value::Null),
            })
        })
}

fn avg(list: &[u64]) -> Value {
    if list.is_empty() {
        Value::Null
    } else {
        json!((list.iter().sum::<u64>() as f64 / list.len() as f64).round() as u64)
    }
}

/** Médias (em ms) dos boots antes e depois da mudança. */
pub fn compare_boots(boots: &[Boot], change_ts: u64) -> Value {
    let with_ready: Vec<&Boot> = boots.iter().filter(|b| b.ready_ms.is_some()).collect();
    let after: Vec<u64> = with_ready
        .iter()
        .filter(|b| b.ts > change_ts)
        .take(COMPARE_BOOTS)
        .filter_map(|b| b.ready_ms)
        .collect();
    let before: Vec<u64> = with_ready
        .iter()
        .filter(|b| b.ts <= change_ts)
        .take(COMPARE_BOOTS)
        .filter_map(|b| b.ready_ms)
        .collect();
    json!({
        "beforeMs": avg(&before),
        "afterMs": avg(&after),
        "beforeCount": before.len(),
        "afterCount": after.len(),
    })
}

/* ------------------------------ Log de eventos ------------------------------ */

/** FILETIME (100 ns desde 1601) → ms desde 1970. */
fn filetime_ms(ft: u64) -> u64 {
    (ft / 10_000).saturating_sub(11_644_473_600_000)
}

/** Horários (ms) dos eventos de um canal que batem com a consulta XPath. */
fn event_times(channel: &str, xpath: &str) -> Vec<u64> {
    let mut out = Vec::new();
    // SAFETY: handles da API do log de eventos, fechados aqui.
    unsafe {
        let Ok(query) = EvtQuery(
            None,
            &HSTRING::from(channel),
            &HSTRING::from(xpath),
            EvtQueryChannelPath.0,
        ) else {
            return out;
        };
        let Ok(context) = EvtCreateRenderContext(None, EvtRenderContextSystem.0) else {
            let _ = EvtClose(query);
            return out;
        };
        let mut buf: Vec<u64> = vec![0; 512]; // alinhado para EVT_VARIANT
        loop {
            let mut handles = [0isize; 64];
            let mut got = 0u32;
            if EvtNext(query, &mut handles, 5000, 0, &mut got).is_err() || got == 0 {
                break;
            }
            for &h in &handles[..got as usize] {
                let event = EVT_HANDLE(h);
                let (mut used, mut count) = (0u32, 0u32);
                let size = (buf.len() * 8) as u32;
                if EvtRender(
                    Some(context),
                    event,
                    EvtRenderEventValues.0,
                    size,
                    Some(buf.as_mut_ptr() as *mut _),
                    &mut used,
                    &mut count,
                )
                .is_ok()
                    && (EvtSystemTimeCreated.0 as u32) < count
                {
                    let values = buf.as_ptr() as *const EVT_VARIANT;
                    let ft = (*values.add(EvtSystemTimeCreated.0 as usize))
                        .Anonymous
                        .FileTimeVal;
                    out.push(filetime_ms(ft));
                }
                let _ = EvtClose(event);
            }
        }
        let _ = EvtClose(context);
        let _ = EvtClose(query);
    }
    out
}

fn query(provider: Option<&str>, id: u32) -> String {
    let lookback = LOOKBACK_DAYS * DAY;
    let provider = provider
        .map(|p| format!("Provider[@Name='{p}'] and "))
        .unwrap_or_default();
    format!(
        "*[System[{provider}EventID={id} and TimeCreated[timediff(@SystemTime) <= {lookback}]]]"
    )
}

/** Boots dos últimos 60 dias e a comparação com a última mudança na Inicialização. */
pub fn read(now: u64, events: &[Value]) -> Value {
    let boots = event_times(
        "System",
        &query(Some("Microsoft-Windows-Kernel-General"), 12),
    );
    let logons = event_times("System", &query(Some("Microsoft-Windows-Winlogon"), 7001));
    let ready = event_times(
        "Microsoft-Windows-Shell-Core/Operational",
        &query(None, 9706),
    );
    let boots: Vec<Boot> = pair_boots(boots, logons, ready)
        .into_iter()
        .filter(|b| b.ts >= now.saturating_sub(LOOKBACK_DAYS * DAY))
        .collect();
    let change = last_startup_change(events);
    let comparison = change
        .as_ref()
        .and_then(|c| c["ts"].as_u64())
        .map_or(Value::Null, |ts| compare_boots(&boots, ts));
    json!({
        "supported": true,
        "boots": boots
            .iter()
            .map(|b| json!({ "ts": b.ts, "logonMs": b.logon_ms, "readyMs": b.ready_ms }))
            .collect::<Vec<_>>(),
        "lastChange": change,
        "comparison": comparison,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const T0: u64 = 1_800_000_000_000;
    const S: u64 = 1000;

    #[test]
    fn junta_boot_login_e_programas() {
        let b1 = T0;
        let b2 = T0 + DAY;
        let b3 = T0 + 2 * DAY; // parado na tela de bloqueio: login 30 min depois
        let boots = pair_boots(
            vec![b2, b1, b3, 0],
            vec![b1 + 20 * S, b2 + 25 * S, b3 + 30 * MINUTE],
            vec![b1 + 50 * S, b1 + 80 * S, b2 + 20 * MINUTE],
        );
        assert_eq!(
            boots,
            vec![
                Boot {
                    ts: b2,
                    logon_ms: 25 * S,
                    ready_ms: None
                },
                Boot {
                    ts: b1,
                    logon_ms: 20 * S,
                    ready_ms: Some(60 * S)
                },
            ]
        );
    }

    #[test]
    fn antes_e_depois_da_mudanca() {
        let events = [
            json!({ "ts": T0 + 5, "action": "startup-disable", "ok": false, "subject": "X" }),
            json!({ "ts": T0 + 3, "action": "startup-disable", "ok": true, "subject": "Spotify" }),
            json!({ "ts": T0 + 1, "action": "startup-enable", "subject": "" }),
            json!({ "ts": T0 + 9, "action": "cleaner" }),
        ];
        let change = last_startup_change(&events).unwrap();
        assert_eq!(
            change,
            json!({ "ts": T0 + 3, "action": "startup-disable", "subject": "Spotify" })
        );
        assert_eq!(last_startup_change(&[]), None);

        let boots: Vec<Boot> = (0..8)
            .rev()
            .map(|i| Boot {
                ts: T0 + i * DAY,
                logon_ms: 20 * S,
                ready_ms: if i == 6 {
                    None
                } else {
                    Some(if i >= 4 { 30 * S } else { 60 * S })
                },
            })
            .collect();
        let cmp = compare_boots(&boots, T0 + 3 * DAY + 1);
        assert_eq!(
            cmp,
            json!({ "beforeMs": 60_000, "afterMs": 30_000, "beforeCount": 4, "afterCount": 3 })
        );
        assert_eq!(filetime_ms(116_444_736_000_000_000), 0);
    }
}
