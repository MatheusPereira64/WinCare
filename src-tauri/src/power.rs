// Desligamento agendado (tela Sistema → Energia). Usa o próprio agendador do
// Windows (`shutdown /s /t <segundos>`): o PC desliga na hora certa mesmo com o
// WinCare fechado. O Windows não informa quando um desligamento vai acontecer,
// então o horário fica guardado em <dados>\shutdown.json para a tela mostrar a
// contagem; ao cancelar (aqui ou pelos atalhos de 1/5/15/60 min) ele é apagado.

use std::path::PathBuf;
use std::time::Duration;

use serde_json::{json, Value};

use crate::forgotten::now_ms;
use crate::i18n::t;
use crate::repair::{run_streaming, system32};

/** Menor e maior espera aceitas: 1 minuto a 24 horas. */
pub const MIN_SECS: u64 = 60;
pub const MAX_SECS: u64 = 24 * 60 * 60;

/** "Nenhum desligamento em andamento" (shutdown /a sem nada agendado). */
const ERROR_NO_SHUTDOWN_IN_PROGRESS: i32 = 1116;

fn state_file() -> PathBuf {
    crate::identity::data_dir().join("shutdown.json")
}

fn shutdown_exe(args: &[&str]) -> i32 {
    let mut ignore = |_: &str| {};
    run_streaming(
        &system32().join("shutdown.exe"),
        args,
        None,
        Duration::from_secs(30),
        &mut ignore,
    )
    .0
}

/** Guarda quando o PC vai desligar (depois de o Windows aceitar o agendamento). */
pub fn remember(secs: u64) -> u64 {
    let deadline = now_ms() + secs * 1000;
    let _ = std::fs::create_dir_all(crate::identity::data_dir());
    let _ = std::fs::write(state_file(), json!({ "deadline": deadline }).to_string());
    deadline
}

pub fn forget() {
    let _ = std::fs::remove_file(state_file());
}

/** Horário guardado, se ainda está no futuro (o que passou é apagado). */
fn deadline() -> Option<u64> {
    let text = std::fs::read_to_string(state_file()).ok()?;
    let at = serde_json::from_str::<Value>(&text).ok()?["deadline"].as_u64()?;
    if at > now_ms() {
        Some(at)
    } else {
        forget();
        None
    }
}

pub fn state() -> Value {
    json!({ "ok": true, "deadline": deadline() })
}

/** Segundos aceitos (inteiros, entre 1 minuto e 24 horas). */
pub fn valid_secs(secs: u64) -> bool {
    (MIN_SECS..=MAX_SECS).contains(&secs)
}

/**
 * Agenda (ou troca) o desligamento: cancela o que houver e agenda de novo, para
 * o horário mostrado ser sempre o que o Windows vai cumprir.
 */
pub fn schedule(secs: u64) -> Value {
    if !valid_secs(secs) {
        return json!({ "ok": false, "reason": t("Escolha um tempo entre 1 minuto e 24 horas.") });
    }
    shutdown_exe(&["/a"]);
    let wait = secs.to_string();
    let note = t("Desligamento agendado pelo WinCare.");
    let code = shutdown_exe(&["/s", "/t", &wait, "/c", &note]);
    if code != 0 {
        forget();
        crate::log::error("power", format!("shutdown /s /t {secs}: código {code}"));
        return json!({ "ok": false, "reason": t("O Windows não aceitou o agendamento.") });
    }
    let deadline = remember(secs);
    crate::log::info(
        "power",
        format!("Desligamento agendado para daqui a {secs} s"),
    );
    json!({ "ok": true, "deadline": deadline })
}

pub fn cancel() -> Value {
    let code = shutdown_exe(&["/a"]);
    let had = deadline().is_some();
    forget();
    if code == 0 || code == ERROR_NO_SHUTDOWN_IN_PROGRESS {
        crate::log::info("power", "Desligamento cancelado");
        json!({ "ok": true, "wasScheduled": code == 0 || had })
    } else {
        json!({ "ok": false, "reason": t("Não foi possível cancelar o desligamento.") })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn so_aceita_de_1_minuto_a_24_horas() {
        assert!(!valid_secs(0));
        assert!(!valid_secs(59));
        assert!(valid_secs(60));
        assert!(valid_secs(4 * 3600 + 30 * 60));
        assert!(valid_secs(24 * 3600));
        assert!(!valid_secs(24 * 3600 + 1));
    }

    #[test]
    fn tempo_invalido_nao_chama_o_windows() {
        let out = schedule(5);
        assert_eq!(out["ok"], false);
    }
}
