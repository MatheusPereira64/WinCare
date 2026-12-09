// Mini painel da bandeja, como electron/tray-panel.cjs: janela pequena ao lado
// do relógio, aberta com um clique no ícone do WinCare. É a mesma interface
// (rota #/painel) numa janela sem moldura e transparente; os dados vêm das
// mesmas chamadas do app. Some ao perder o foco.
//
// Memória: a janela é criada quando o mouse passa sobre o ícone (o clique já a
// encontra carregada) e sai da memória depois de 10 min escondida.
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
    let (anchor, expanded) = with_state(|s| (s.anchor, s.expanded));
    let (x, y) = anchor.or_else(|| app.cursor_position().ok().map(|p| (p.x, p.y)))?;
    let monitor = app
        .monitor_from_point(x, y)
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten())?;
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let width = (if expanded {
        CARD_WIDTH * 2.0 + GAP
    } else {
        CARD_WIDTH
    }) * scale;
    let height = (MAX_HEIGHT * scale).min(area.size.height as f64 - 2.0 * MARGIN * scale);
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
         if (!location.hash || location.hash === \"#\" || location.hash === \"#/\") history.replaceState(history.state, \"\", \"#/painel\");\n{}",
        json!(crate::i18n::current().id()),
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
