import {
  Activity,
  Brush,
  CalendarClock,
  Gamepad2,
  Gauge,
  HardDrive,
  History,
  House,
  Globe,
  PackageX,
  Rocket,
  ScrollText,
  Settings,
  SquareTerminal,
  Wrench,
} from "lucide-react";

import { t } from "@/lib/i18n";
export interface NavItem {
  title: string;
  url: string;
  icon: typeof House;
  /** Tecla do atalho Alt+N (código físico `DigitN`, funciona em ABNT2/US/AZERTY). */
  shortcut?: string;
}

/**
 * Menu principal, na ordem da barra lateral. Alt+1…8 seguem essa ordem e
 * Alt+0 abre as Configurações (mesma fonte para barra, atalhos e ajuda).
 */
export const NAV_ITEMS: NavItem[] = [
  {
    get title() {
      return t("Início");
    },
    url: "/",
    icon: House,
    shortcut: "1",
  },
  {
    get title() {
      return t("Limpeza");
    },
    url: "/limpeza",
    icon: Brush,
    shortcut: "2",
  },
  {
    get title() {
      return t("Programas");
    },
    url: "/programas",
    icon: PackageX,
    shortcut: "3",
  },
  {
    get title() {
      return t("Inicialização");
    },
    url: "/inicializacao",
    icon: Rocket,
    shortcut: "4",
  },
  {
    get title() {
      return t("Disco");
    },
    url: "/disco",
    icon: HardDrive,
    shortcut: "5",
  },
  {
    get title() {
      return t("Jogos");
    },
    url: "/gamer",
    icon: Gamepad2,
    shortcut: "6",
  },
  {
    get title() {
      return t("Ferramentas");
    },
    url: "/ferramentas",
    icon: Wrench,
    shortcut: "7",
  },
  {
    get title() {
      return t("Histórico");
    },
    url: "/historico",
    icon: History,
    shortcut: "8",
  },
];

/** Divisões da barra lateral, na mesma ordem de NAV_ITEMS (e dos atalhos). */
export const NAV_GROUPS: { label?: string; items: NavItem[] }[] = [
  { items: NAV_ITEMS.slice(0, 1) },
  {
    get label() {
      return t("Cuidar do PC");
    },
    items: NAV_ITEMS.slice(1, 5),
  },
  {
    get label() {
      return t("Mais recursos");
    },
    items: NAV_ITEMS.slice(5),
  },
];

/** Fica no rodapé da barra lateral. */
export const SETTINGS_ITEM: NavItem = {
  get title() {
    return t("Configurações");
  },
  url: "/configuracoes",
  icon: Settings,
  shortcut: "0",
};

/** Telas abertas pela página Ferramentas (fora do menu, com o caminho de volta no topo). */
export const TOOL_PAGES: (NavItem & { hint: string })[] = [
  {
    get title() {
      return t("Reparo");
    },
    get hint() {
      return t("O Windows trava, mostra erros ou não atualiza.");
    },
    url: "/reparo",
    icon: Wrench,
  },
  {
    get title() {
      return t("Internet");
    },
    get hint() {
      return t("A internet caiu, está lenta ou o Wi‑Fi não conecta.");
    },
    url: "/redes",
    icon: Globe,
  },
  {
    get title() {
      return t("Sistema");
    },
    get hint() {
      return t("Proteção, drivers, bateria e desligamento programado.");
    },
    url: "/sistema",
    icon: Gauge,
  },
  {
    get title() {
      return t("Monitoramento");
    },
    get hint() {
      return t("Processador, memória, temperatura e o que está aberto agora.");
    },
    url: "/monitoramento",
    icon: Activity,
  },
  {
    get title() {
      return t("Agendamento");
    },
    get hint() {
      return t("Limpeza e verificação sozinhas, no horário que você escolher.");
    },
    url: "/agendamento",
    icon: CalendarClock,
  },
  {
    get title() {
      return t("Logs");
    },
    get hint() {
      return t("Tudo o que o WinCare executou, com a resposta do Windows.");
    },
    url: "/logs",
    icon: ScrollText,
  },
];

/** Primeira tela do WinCare Admin Console. */
export const CONSOLE_ITEM: NavItem = {
  get title() {
    return t("Comandos");
  },
  url: "/console",
  icon: SquareTerminal,
};

const toolPages = (...urls: string[]) => TOOL_PAGES.filter((page) => urls.includes(page.url));

/** Como a página Ferramentas organiza as telas. */
export const TOOL_PAGE_GROUPS: { label: string; pages: typeof TOOL_PAGES }[] = [
  {
    get label() {
      return t("Resolver problemas");
    },
    pages: toolPages("/reparo", "/redes"),
  },
  {
    get label() {
      return t("Acompanhar o PC");
    },
    pages: toolPages("/sistema", "/monitoramento"),
  },
  {
    get label() {
      return t("Rotina e registros");
    },
    pages: toolPages("/agendamento", "/logs"),
  },
];

/** Menu do WinCare Admin Console. */
export const ADMIN_GROUPS: { label?: string; items: NavItem[] }[] = [
  { items: [CONSOLE_ITEM] },
  {
    get label() {
      return t("Acompanhar o PC");
    },
    items: toolPages("/sistema", "/monitoramento", "/logs"),
  },
  {
    get label() {
      return t("Reparar e automatizar");
    },
    items: toolPages("/reparo", "/redes", "/agendamento"),
  },
];

const ALL_PAGES: NavItem[] = [...NAV_ITEMS, SETTINGS_ITEM, ...TOOL_PAGES, CONSOLE_ITEM];

/** Todas as rotas que a bandeja e as notificações podem abrir. */
export const PAGE_URLS = new Set(ALL_PAGES.map((item) => item.url));

/** Título da página pela rota, no idioma atual. */
export const pageTitle = (pathname: string) =>
  ALL_PAGES.find((item) => item.url === pathname)?.title;

export const isToolPage = (pathname: string) => TOOL_PAGES.some((item) => item.url === pathname);

/** Item do menu que fica marcado: as telas de dentro marcam Ferramentas. */
export const activeNavUrl = (pathname: string) =>
  isToolPage(pathname) ? "/ferramentas" : pathname;

/** Páginas com atalho, na ordem 1…8 e depois 0. */
export const SHORTCUT_PAGES = [...NAV_ITEMS, SETTINGS_ITEM];

/** Rótulo legível do atalho de uma página ("Alt+1"). */
export const pageShortcutLabel = (item: NavItem) =>
  item.shortcut ? t("Alt+{shortcut}", { shortcut: item.shortcut }) : undefined;
