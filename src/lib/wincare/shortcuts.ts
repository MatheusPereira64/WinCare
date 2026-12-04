import { SHORTCUT_PAGES } from "./navigation";

import { t } from "@/lib/i18n";
export interface Shortcut {
  keys: string[][];
  action: string;
}

/** Lista única: diálogo de ajuda (? / F1) e página de Configurações. */
export function shortcutSections(): { title: string; items: Shortcut[] }[] {
  return [
    {
      title: t("Páginas"),
      items: SHORTCUT_PAGES.map((page) => ({
        keys: [["Alt", page.shortcut!]],
        action: page.title,
      })),
    },
    {
      title: t("Geral"),
      items: [
        { keys: [["?"], ["F1"]], action: t("Mostrar os atalhos de teclado") },
        {
          keys: [["Ctrl", "K"]],
          action: t("Pesquisar ferramenta (Reparo, Limpeza, Disco, Sistema, Redes)"),
        },
        { keys: [["Ctrl", "B"]], action: t("Mostrar ou recolher a barra lateral") },
        { keys: [["Alt", "T"]], action: t("Ir para as notificações") },
        { keys: [["Esc"]], action: t("Fechar diálogo ou barra lateral aberta por cima") },
      ],
    },
    {
      title: t("Navegar com o teclado"),
      items: [
        { keys: [["Tab"], ["Shift", "Tab"]], action: t("Próximo / controle anterior") },
        {
          keys: [
            ["←", "→"],
            ["Home", "End"],
          ],
          action: t("Trocar a opção em grupos de escolha e abas"),
        },
        { keys: [[t("Enter")], [t("Espaço")]], action: t("Ativar botão, link ou interruptor") },
      ],
    },
    {
      title: t("Zoom"),
      items: [
        { keys: [["Ctrl", "+"]], action: t("Aumentar o zoom") },
        { keys: [["Ctrl", "−"]], action: t("Diminuir o zoom") },
        { keys: [["Ctrl", "0"]], action: t("Zoom padrão (100%)") },
      ],
    },
  ];
}

/* Abrir a ajuda de qualquer lugar (barra superior, Configurações, menu do app). */
const openListeners = new Set<() => void>();

export function openShortcutsHelp() {
  openListeners.forEach((listener) => listener());
}

/** Registra quem mostra o diálogo; retorna a função para cancelar. */
export function onOpenShortcutsHelp(listener: () => void) {
  openListeners.add(listener);
  return () => {
    openListeners.delete(listener);
  };
}
