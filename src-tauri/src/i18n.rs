// Idioma do processo principal (bandeja e notificações), como
// i18n.cjs (Electron): o texto em português é a chave e as traduções vêm dos
// mesmos catálogos da interface (locales/*.json, embutidos no exe).
//
// Só o catálogo do idioma atual fica carregado, e ele aponta direto para o
// texto embutido no exe (sem copiar as frases para a memória).
use std::borrow::Cow;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const EN: &str = include_str!("../../locales/en.json");
const ES: &str = include_str!("../../locales/es.json");

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Locale {
    Pt,
    En,
    Es,
}

impl Locale {
    pub fn id(self) -> &'static str {
        match self {
            Locale::Pt => "pt-BR",
            Locale::En => "en",
            Locale::Es => "es",
        }
    }

    pub fn parse(value: &str) -> Option<Locale> {
        match value {
            "pt-BR" => Some(Locale::Pt),
            "en" => Some(Locale::En),
            "es" => Some(Locale::Es),
            _ => None,
        }
    }
}

type Catalog = HashMap<Cow<'static, str>, Cow<'static, str>>;

struct State {
    locale: Locale,
    catalog: Option<Catalog>,
    file: Option<PathBuf>,
}

// Nos testes, cada thread (cada teste) tem o seu idioma: o teste de idioma
// troca para inglês sem mudar o texto que os outros testes, em paralelo, conferem.
#[cfg(test)]
fn state() -> &'static Mutex<State> {
    thread_local! {
        static STATE: &'static Mutex<State> = Box::leak(Box::new(Mutex::new(State {
            locale: Locale::Pt,
            catalog: None,
            file: None,
        })));
    }
    STATE.with(|s| *s)
}

#[cfg(not(test))]
fn state() -> &'static Mutex<State> {
    use std::sync::OnceLock;
    static STATE: OnceLock<Mutex<State>> = OnceLock::new();
    STATE.get_or_init(|| {
        Mutex::new(State {
            locale: Locale::Pt,
            catalog: None,
            file: None,
        })
    })
}

fn load_catalog(locale: Locale) -> Option<Catalog> {
    let raw = match locale {
        Locale::Pt => return None,
        Locale::En => EN,
        Locale::Es => ES,
    };
    serde_json::from_str(raw).ok()
}

fn set_current(locale: Locale) {
    let mut s = state().lock().unwrap();
    if s.locale != locale || (locale != Locale::Pt && s.catalog.is_none()) {
        s.catalog = load_catalog(locale);
        s.locale = locale;
    }
}

pub fn current() -> Locale {
    state().lock().unwrap().locale
}

#[link(name = "kernel32")]
extern "system" {
    fn GetUserDefaultLocaleName(name: *mut u16, len: i32) -> i32;
}

/** Idioma do Windows ("pt-BR", "es-MX"…) → um dos três; o resto vira inglês. */
fn windows_locale() -> Locale {
    let mut buf = [0u16; 85];
    // SAFETY: buffer na pilha do tamanho informado (LOCALE_NAME_MAX_LENGTH).
    let len = unsafe { GetUserDefaultLocaleName(buf.as_mut_ptr(), buf.len() as i32) };
    let tag = String::from_utf16_lossy(&buf[..(len.max(1) - 1) as usize]).to_lowercase();
    match tag.split(['-', '_']).next().unwrap_or("") {
        "pt" => Locale::Pt,
        "es" => Locale::Es,
        _ => Locale::En,
    }
}

/** Lê o idioma salvo (locale.json); sem escolha, usa o do Windows e salva. */
pub fn init(data_dir: &Path) -> Locale {
    let file = data_dir.join("locale.json");
    let saved = std::fs::read_to_string(&file)
        .ok()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .and_then(|v| {
            v.get("locale")
                .and_then(|l| l.as_str())
                .and_then(Locale::parse)
        });
    state().lock().unwrap().file = Some(file);
    match saved {
        Some(locale) => set_current(locale),
        None => {
            let locale = windows_locale();
            set_current(locale);
            save(locale, true);
        }
    }
    current()
}

fn save(locale: Locale, detected: bool) {
    let Some(file) = state().lock().unwrap().file.clone() else {
        return;
    };
    if let Some(dir) = file.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let body = serde_json::json!({ "locale": locale.id(), "detected": detected });
    let _ = std::fs::write(file, body.to_string());
}

/** A tela trocou o idioma. */
pub fn set_locale(value: &str) -> bool {
    let Some(locale) = Locale::parse(value) else {
        return false;
    };
    set_current(locale);
    save(locale, false);
    true
}

fn fill(text: &str, vars: &[(&str, String)]) -> String {
    let mut out = String::with_capacity(text.len() + 16);
    let mut rest = text;
    while let Some(start) = rest.find('{') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        match after.find('}') {
            Some(end)
                if after[..end]
                    .chars()
                    .all(|c| c.is_alphanumeric() || c == '_') =>
            {
                let key = &after[..end];
                match vars.iter().find(|(k, _)| *k == key) {
                    Some((_, v)) => out.push_str(v),
                    None => {
                        out.push('{');
                        out.push_str(key);
                        out.push('}');
                    }
                }
                rest = &after[end + 1..];
            }
            _ => {
                out.push('{');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

/** Frase no idioma atual. */
pub fn t(source: &str) -> String {
    tf(source, &[])
}

/** Frase com variáveis: `tf("Disco {drive}", &[("drive", "C:".into())])`. */
pub fn tf(source: &str, vars: &[(&str, String)]) -> String {
    let s = state().lock().unwrap();
    let text = s
        .catalog
        .as_ref()
        .and_then(|c| c.get(source))
        .map(|v| v.as_ref())
        .unwrap_or(source);
    fill(text, vars)
}

/** Singular/plural com {n} formatado. */
pub fn tn(n: u64, one: &str, many: &str) -> String {
    tf(
        if n == 1 { one } else { many },
        &[("n", fmt_num(n as f64, 0))],
    )
}

/**
 * Número como o `toLocaleString` do Electron: até `max_frac` casas, sem zeros
 * no fim, separador de milhar (o espanhol só agrupa a partir de 5 dígitos).
 */
pub fn fmt_num(value: f64, max_frac: usize) -> String {
    let locale = current();
    let (group, decimal) = match locale {
        Locale::En => (',', '.'),
        _ => ('.', ','),
    };
    let factor = 10f64.powi(max_frac as i32);
    let rounded = (value.abs() * factor).round() / factor;
    let mut text = format!("{rounded:.max_frac$}");
    if text.contains('.') {
        text = text.trim_end_matches('0').trim_end_matches('.').to_string();
    }
    let (int, frac) = match text.split_once('.') {
        Some((i, f)) => (i.to_string(), Some(f.to_string())),
        None => (text, None),
    };
    let min_grouping = if locale == Locale::Es { 5 } else { 4 };
    let mut grouped = String::new();
    if int.len() >= min_grouping {
        for (i, c) in int.chars().enumerate() {
            if i > 0 && (int.len() - i) % 3 == 0 {
                grouped.push(group);
            }
            grouped.push(c);
        }
    } else {
        grouped = int;
    }
    let sign = if value < 0.0 && rounded > 0.0 {
        "-"
    } else {
        ""
    };
    match frac {
        Some(f) => format!("{sign}{grouped}{decimal}{f}"),
        None => format!("{sign}{grouped}"),
    }
}

pub const GB: f64 = 1024.0 * 1024.0 * 1024.0;

/** "12,5 GB" */
pub fn gb_text(bytes: f64) -> String {
    format!("{} GB", fmt_num((bytes / GB * 10.0).round() / 10.0, 1))
}

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct SystemTime {
    year: u16,
    month: u16,
    day_of_week: u16,
    day: u16,
    hour: u16,
    minute: u16,
    second: u16,
    millis: u16,
}

#[link(name = "kernel32")]
extern "system" {
    fn FileTimeToSystemTime(ft: *const u64, st: *mut SystemTime) -> i32;
    fn SystemTimeToTzSpecificLocalTime(
        tz: *const u8,
        utc: *const SystemTime,
        local: *mut SystemTime,
    ) -> i32;
}

/** Data/hora local (dia da semana, hora, minuto) de um instante em ms. */
fn local_time(ms: u64) -> Option<SystemTime> {
    let ft: u64 = ms * 10_000 + 116_444_736_000_000_000;
    let (mut utc, mut local) = (SystemTime::default(), SystemTime::default());
    // SAFETY: ponteiros para valores na pilha; tz nulo = fuso atual do Windows.
    unsafe {
        if FileTimeToSystemTime(&ft, &mut utc) == 0 {
            return None;
        }
        if SystemTimeToTzSpecificLocalTime(std::ptr::null(), &utc, &mut local) == 0 {
            return None;
        }
    }
    Some(local)
}

/** Data e hora locais de um instante em ms (fuso atual do Windows). */
pub struct LocalTime {
    pub year: i64,
    pub month: u32,
    pub day: u32,
    /** 0 = domingo. */
    pub weekday: u32,
    pub hour: u32,
    pub minute: u32,
}

pub fn local_parts(ms: u64) -> Option<LocalTime> {
    let st = local_time(ms)?;
    Some(LocalTime {
        year: st.year as i64,
        month: st.month as u32,
        day: st.day as u32,
        weekday: st.day_of_week as u32 % 7,
        hour: st.hour as u32,
        minute: st.minute as u32,
    })
}

/** Idioma no formato do Intl ("pt-BR", "en-US", "es-ES"), como o intlLocale do Electron. */
pub fn intl_locale() -> &'static str {
    match current() {
        Locale::Pt => "pt-BR",
        Locale::En => "en-US",
        Locale::Es => "es-ES",
    }
}

/** "09/12/2026, 14:03:22" / "12/9/2026, 2:03:22 PM" / "9/12/2026, 14:03:22" (toLocaleString). */
pub fn date_time(ms: u64) -> String {
    let Some(st) = local_time(ms) else {
        return String::new();
    };
    match current() {
        Locale::Pt => format!(
            "{:02}/{:02}/{}, {:02}:{:02}:{:02}",
            st.day, st.month, st.year, st.hour, st.minute, st.second
        ),
        Locale::Es => format!(
            "{}/{}/{}, {:02}:{:02}:{:02}",
            st.day, st.month, st.year, st.hour, st.minute, st.second
        ),
        Locale::En => {
            let h12 = match st.hour % 12 {
                0 => 12,
                h => h,
            };
            let ampm = if st.hour < 12 { "AM" } else { "PM" };
            format!(
                "{}/{}/{}, {}:{:02}:{:02} {ampm}",
                st.month, st.day, st.year, h12, st.minute, st.second
            )
        }
    }
}

/** "2026-11-16" → "16/11/2026" / "11/16/2026" / "16/11/2026". */
pub fn short_date(iso: &str) -> String {
    let mut it = iso.split('-');
    let (Some(y), Some(m), Some(d)) = (it.next(), it.next(), it.next()) else {
        return iso.to_string();
    };
    match current() {
        Locale::En => format!("{m}/{d}/{y}"),
        _ => format!("{d}/{m}/{y}"),
    }
}

/** Dia local "2026-11-03": a média diária segue o calendário do usuário. */
pub fn local_day(ms: u64) -> String {
    local_parts(ms)
        .map(|l| format!("{:04}-{:02}-{:02}", l.year, l.month, l.day))
        .unwrap_or_default()
}

/** "seg., 14:30" / "Mon 2:30 PM" / "lun, 14:30" (como o Intl do Electron). */
pub fn weekday_time(ms: u64) -> String {
    let Some(st) = local_time(ms) else {
        return String::new();
    };
    let day = st.day_of_week as usize % 7;
    match current() {
        Locale::Pt => {
            const D: [&str; 7] = ["dom.", "seg.", "ter.", "qua.", "qui.", "sex.", "sáb."];
            format!("{}, {:02}:{:02}", D[day], st.hour, st.minute)
        }
        Locale::Es => {
            const D: [&str; 7] = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
            format!("{}, {:02}:{:02}", D[day], st.hour, st.minute)
        }
        Locale::En => {
            const D: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
            let h12 = match st.hour % 12 {
                0 => 12,
                h => h,
            };
            let ampm = if st.hour < 12 { "AM" } else { "PM" };
            format!("{} {}:{:02} {}", D[day], h12, st.minute, ampm)
        }
    }
}

#[cfg(test)]
pub(crate) fn set_for_test(locale: Locale) {
    set_current(locale);
}

#[cfg(test)]
mod tests {
    use super::*;

    // Um teste só: o idioma é global.
    #[test]
    fn traducao_e_numeros() {
        set_for_test(Locale::Pt);
        assert_eq!(
            tf("Disco {drive} quase cheio", &[("drive", "C:".into())]),
            "Disco C: quase cheio"
        );
        assert_eq!(fmt_num(12.5, 1), "12,5");
        assert_eq!(fmt_num(12.0, 1), "12");
        assert_eq!(fmt_num(1234.0, 0), "1.234");
        set_for_test(Locale::En);
        assert_eq!(
            tf("Disco {drive} quase cheio", &[("drive", "C:".into())]),
            "Disk C: almost full"
        );
        assert_eq!(fmt_num(1234.56, 1), "1,234.6");
        set_for_test(Locale::Es);
        assert_eq!(fmt_num(1234.0, 0), "1234");
        assert_eq!(fmt_num(12345.0, 0), "12.345");
        set_for_test(Locale::Pt);
    }
}
