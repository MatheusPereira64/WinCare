// Mini painel da bandeja, como tray-panel.cjs (Electron): janela pequena ao lado
// do relógio, aberta com um clique no ícone do WinCare. É a mesma interface
// (rota #/painel) numa janela sem moldura e transparente; os dados vêm das
// mesmas chamadas do app. Some ao perder o foco.
//
// Memória: a janela é criada quando o mouse passa sobre o ícone (o clique já a
// encontra carregada) e sai da memória depois de 10 min escondida.
//
// Tamanho: o usuário pode diminuir o painel (arrastando a borda de cima ou da
// esquerda, pelo botão "compacto" ou pelas setas do teclado). Vai do mínimo até
// o tamanho padrão e fica guardado em panel.json, na pasta de dados.
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder,
    WindowEvent,
};

pub const LABEL: &str = "panel";
const CARD_WIDTH: f64 = 392.0;
const GAP: f64 = 14.0;
const MARGIN: f64 = 12.0;
const MAX_HEIGHT: f64 = 720.0;
const MIN_WIDTH: f64 = 300.0;
const MIN_HEIGHT: f64 = 320.0;
const RELEASE_AFTER: Duration = Duration::from_secs(10 * 60);

#[derive(Default)]
struct State {
    expanded: bool,
    /** Onde o ícone foi clicado (escolhe o monitor). */
    anchor: Option<(f64, f64)>,
    hidden_at: Option<Instant>,
    /** A página já desenhou (mostrar antes disso pisca um quadro vazio). */
    ready: bool,
    show_when_ready: bool,
    /** Tamanho escolhido (largura do cartão e altura, em px da tela), ou o padrão. */
    size: Option<(f64, f64)>,
    size_file: Option<PathBuf>,
}

static STATE: Mutex<Option<State>> = Mutex::new(None);

fn with_state<R>(f: impl FnOnce(&mut State) -> R) -> R {
    f(STATE.lock().unwrap().get_or_insert_with(State::default))
}

/** Evento só para a página do painel. */
fn emit(app: &AppHandle, channel: &str, payload: Value) {
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.eval(format!(
            "window.__wincareEmit && window.__wincareEmit({}, {})",
            json!(channel),
            payload
        ));
    }
}

/** Canto inferior direito da área útil do monitor do ícone (barra embaixo/à direita). */
fn bounds(app: &AppHandle) -> Option<(PhysicalPosition<i32>, PhysicalSize<u32>)> {
    let (anchor, expanded, size) = with_state(|s| (s.anchor, s.expanded, s.size));
    let (card, wanted_height) = size.unwrap_or((CARD_WIDTH, MAX_HEIGHT));
    let (x, y) = anchor.or_else(|| app.cursor_position().ok().map(|p| (p.x, p.y)))?;
    let monitor = app
        .monitor_from_point(x, y)
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten())?;
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let width = (if expanded { card * 2.0 + GAP } else { card }) * scale;
    let height = (wanted_height * scale).min(area.size.height as f64 - 2.0 * MARGIN * scale);
    let x = area.position.x as f64 + area.size.width as f64 - width - MARGIN * scale;
    let y = area.position.y as f64 + area.size.height as f64 - height - MARGIN * scale;
    Some((
        PhysicalPosition::new(x.round() as i32, y.round() as i32),
        PhysicalSize::new(width.round() as u32, height.round() as u32),
    ))
}

fn place(app: &AppHandle) {
    if let (Some(w), Some((pos, size))) = (app.get_webview_window(LABEL), bounds(app)) {
        let _ = w.set_size(size);
        let _ = w.set_position(pos);
    }
}

fn create(app: &AppHandle) {
    if app.get_webview_window(LABEL).is_some() {
        return;
    }
    with_state(|s| s.ready = false);
    let script = format!(
        "window.__WINCARE_LOCALE__ = {};\nwindow.__WINCARE_PANEL__ = true;\n\
         if (!location.hash || location.hash === \"#\" || location.hash === \"#/\") history.replaceState(history.state, \"\", \"#/painel\");\n{}{}",
        json!(crate::i18n::current().id()),
        crate::electron_data::take_script(),
        crate::BRIDGE
    );
    let built = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html".into()))
        .title("WinCare")
        .inner_size(CARD_WIDTH, MAX_HEIGHT)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .minimizable(false)
        .maximizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .visible(false)
        .focused(false)
        .initialization_script(&script)
        .on_page_load(|window, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                let show = with_state(|s| {
                    s.ready = true;
                    std::mem::take(&mut s.show_when_ready)
                });
                if show {
                    reveal(window.app_handle());
                }
            }
        })
        .build();
    let Ok(window) = built else {
        return;
    };
    let app = app.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Focused(false) => {
            if std::env::var("WINCARE_DEVTOOLS").as_deref() != Ok("1") {
                hide(&app);
            }
        }
        WindowEvent::Destroyed => with_state(|s| {
            s.ready = false;
            s.show_when_ready = false;
        }),
        _ => {}
    });
}

fn reveal(app: &AppHandle) {
    let Some(w) = app.get_webview_window(LABEL) else {
        return;
    };
    place(app);
    let _ = w.show();
    let _ = w.set_focus();
    emit(app, "panelVisibility", json!(true));
}

pub fn hide(app: &AppHandle) {
    with_state(|s| s.show_when_ready = false);
    let Some(w) = app.get_webview_window(LABEL) else {
        return;
    };
    if !w.is_visible().unwrap_or(false) {
        return;
    }
    with_state(|s| s.hidden_at = Some(Instant::now()));
    let _ = w.hide();
    emit(app, "panelVisibility", json!(false));
}

fn show(app: &AppHandle, anchor: Option<(f64, f64)>) {
    create(app);
    let ready = with_state(|s| {
        s.anchor = anchor;
        s.expanded = false;
        s.hidden_at = None;
        if !s.ready {
            s.show_when_ready = true;
        }
        s.ready
    });
    if ready {
        reveal(app);
    }
}

/**
 * Janela principal minimizada: o WinCare vira o mini painel no canto da tela
 * do mouse (onde estava o botão de minimizar). Como pelo ícone, some ao perder
 * o foco e volta pelo ícone da bandeja; "Abrir WinCare" restaura a janela.
 */
pub fn open_from_minimize(app: &AppHandle) {
    show(app, None);
}

/** Clique no ícone: abre ou fecha (o clique que tirou o foco já escondeu). */
pub fn toggle(app: &AppHandle, anchor: Option<(f64, f64)>) {
    let visible = app
        .get_webview_window(LABEL)
        .is_some_and(|w| w.is_visible().unwrap_or(false));
    if visible || with_state(|s| s.show_when_ready) {
        hide(app);
        return;
    }
    // O próprio clique no ícone tira o foco do painel: não reabrir no mesmo clique.
    if with_state(|s| {
        s.hidden_at
            .is_some_and(|t| t.elapsed() < Duration::from_millis(250))
    }) {
        return;
    }
    show(app, anchor);
}

/** Mouse sobre o ícone: cria o painel escondido para o clique abrir na hora. */
pub fn prepare(app: &AppHandle) {
    if app.get_webview_window(LABEL).is_some() {
        return;
    }
    create(app);
    // Criado e nunca aberto também sai da memória depois do tempo.
    with_state(|s| s.hidden_at = Some(Instant::now()));
}

pub fn set_expanded(app: &AppHandle, value: bool) -> Value {
    with_state(|s| s.expanded = value);
    place(app);
    json!({ "ok": true, "expanded": value })
}

/** Pedido da tela → tamanho válido (do mínimo ao padrão); qualquer outra coisa = padrão. */
fn clamp_size(width: Option<f64>, height: Option<f64>) -> Option<(f64, f64)> {
    let (w, h) = (width?, height?);
    if !w.is_finite() || !h.is_finite() {
        return None;
    }
    Some((
        w.clamp(MIN_WIDTH, CARD_WIDTH).round(),
        h.clamp(MIN_HEIGHT, MAX_HEIGHT).round(),
    ))
}

/** Lê o tamanho guardado (panel.json na pasta de dados). */
pub fn init(data_dir: &Path) {
    let file = data_dir.join("panel.json");
    let size = std::fs::read_to_string(&file)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|v| clamp_size(v["width"].as_f64(), v["height"].as_f64()));
    with_state(|s| {
        s.size = size;
        s.size_file = Some(file);
    });
}

/** Novo tamanho (sem largura e altura volta ao padrão); devolve o que valeu. */
pub fn resize(app: &AppHandle, width: Option<f64>, height: Option<f64>) -> Value {
    let size = clamp_size(width, height);
    let file = with_state(|s| {
        s.size = size;
        s.size_file.clone()
    });
    if let Some(file) = file {
        let saved = match size {
            Some((w, h)) => std::fs::write(&file, json!({ "width": w, "height": h }).to_string()),
            None => std::fs::remove_file(&file).or_else(|e| {
                if e.kind() == std::io::ErrorKind::NotFound {
                    Ok(())
                } else {
                    Err(e)
                }
            }),
        };
        if let Err(e) = saved {
            crate::log::warn("panel", format!("Salvar tamanho: {e}"));
        }
    }
    place(app);
    let (card, wanted) = size.unwrap_or((CARD_WIDTH, MAX_HEIGHT));
    // A altura de verdade pode ser menor (tela baixa).
    let height = app
        .get_webview_window(LABEL)
        .and_then(|w| Some((w.inner_size().ok()?, w.scale_factor().ok()?)))
        .map(|(s, scale)| (s.height as f64 / scale).round())
        .unwrap_or(wanted);
    json!({ "ok": true, "width": card, "height": height })
}

/** Esc: fecha o detalhe aberto; sem detalhe, esconde o painel. */
pub fn escape(app: &AppHandle) {
    if with_state(|s| s.expanded) {
        set_expanded(app, false);
    } else {
        hide(app);
    }
}

/** Libera o painel escondido há 10 min (o processo da interface sai da memória). */
pub fn start_release(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(30));
        let Some(w) = app.get_webview_window(LABEL) else {
            continue;
        };
        let idle = with_state(|s| {
            !s.show_when_ready && s.hidden_at.is_some_and(|t| t.elapsed() >= RELEASE_AFTER)
        });
        if idle && !w.is_visible().unwrap_or(true) {
            let _ = w.destroy();
            with_state(|s| s.hidden_at = None);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tamanho_do_minimo_ao_padrao() {
        assert_eq!(clamp_size(Some(330.4), Some(500.0)), Some((330.0, 500.0)));
        assert_eq!(clamp_size(Some(10.0), Some(10.0)), Some((300.0, 320.0)));
        assert_eq!(clamp_size(Some(9999.0), Some(9999.0)), Some((392.0, 720.0)));
        assert_eq!(clamp_size(None, Some(400.0)), None);
        assert_eq!(clamp_size(Some(f64::NAN), Some(400.0)), None);
        assert_eq!(clamp_size(Some(f64::INFINITY), Some(400.0)), None);
    }
}
