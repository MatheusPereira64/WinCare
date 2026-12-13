// Fixar o WinCare na barra de tarefas (introdução). O próprio Windows pergunta
// ao usuário (TaskbarManager.RequestPinCurrentAppAsync): o app nunca fixa
// sozinho. Para apps sem pacote (como o WinCare), o Windows exige um atalho no
// Menu Iniciar com o mesmo AppUserModelID do processo (shortcuts.rs) e libera a
// API a partir do Windows 11 com a KB5074105 (builds 26100/26200.7705).
// Sem suporte: a tela explica como fixar pelo clique com o botão direito.
//
// Menu Iniciar: o Windows não tem pedido equivalente para apps sem pacote; a
// tela cria o atalho (aparece na lista de apps) e explica o "Fixar em Iniciar".

use serde_json::{json, Value};
use windows::UI::Shell::{ITaskbarManagerDesktopAppSupportStatics, TaskbarManager};
use windows_future::IAsyncOperation;

/** A barra de tarefas deste Windows atende app desktop? */
fn manager() -> Option<TaskbarManager> {
    // Sem essa interface, o TaskbarManager não funciona em app desktop.
    windows::core::factory::<TaskbarManager, ITaskbarManagerDesktopAppSupportStatics>().ok()?;
    let manager = TaskbarManager::GetDefault().ok()?;
    manager.IsSupported().unwrap_or(false).then_some(manager)
}

/**
 * Já fixado? E o Windows aceita o pedido agora? O Windows só libera o pedido
 * com o atalho no Menu Iniciar e o app em primeiro plano (a tela pergunta de
 * novo depois de criar o atalho). Depois de fixado, ele deixa de liberar.
 */
pub fn state() -> Value {
    crate::winshell::com_init();
    let Some(manager) = manager() else {
        return json!({ "ok": true, "supported": false, "pinned": false });
    };
    let pinned = manager
        .IsCurrentAppPinnedAsync()
        .and_then(|op| op.join())
        .unwrap_or(false);
    let allowed = manager.IsPinningAllowed().unwrap_or(false);
    json!({ "ok": true, "supported": pinned || allowed, "pinned": pinned })
}

/**
 * Começa o pedido. Precisa rodar na thread da janela, com o app em primeiro
 * plano (o clique do usuário); a resposta vem depois, em `finish`.
 */
pub fn start() -> Option<IAsyncOperation<bool>> {
    manager()?.RequestPinCurrentAppAsync().ok()
}

/** Espera o usuário responder à pergunta do Windows. */
pub fn finish(request: Option<IAsyncOperation<bool>>) -> Value {
    let Some(request) = request else {
        return json!({ "ok": false, "supported": false, "pinned": false });
    };
    match request.join() {
        Ok(pinned) => {
            crate::log::info("taskbar", format!("Pedido de fixar respondido: {pinned}"));
            json!({ "ok": true, "supported": true, "pinned": pinned })
        }
        Err(e) => {
            crate::log::error(
                "taskbar",
                format!("Falha ao fixar na barra de tarefas: {e}"),
            );
            json!({ "ok": false, "supported": true, "pinned": false })
        }
    }
}

#[cfg(test)]
mod tests {
    /// Só lê (não pede nada): `cargo test -- --ignored barra_de_verdade --nocapture`.
    #[test]
    #[ignore]
    fn barra_de_verdade() {
        println!("{}", super::state());
    }
}
