import {
  Activity,
  Brain,
  Brush,
  CalendarClock,
  Gamepad2,
  Gauge,
  HardDrive,
  History,
  LayoutDashboard,
  Network,
  PackageX,
  Rocket,
  ScrollText,
  Settings,
  Wrench,
} from "lucide-react";

import { t } from "@/lib/i18n";
export interface NavItem {
  title: string;
  url: string;
  icon: typeof LayoutDashboard;
  /** Tecla do atalho Alt+N (código físico `DigitN`, funciona em ABNT2/US/AZERTY). */
  shortcut?: string;
}

/**
 * Páginas na ordem da barra lateral. Alt+1…9 seguem essa ordem e
 * Alt+0 abre as Configurações (mesma fonte para barra, atalhos e ajuda).
 */
export const NAV_GROUPS: { label: string; items: NavItem[] }[] = [
  {
    get label() {
      return t("Visão geral");
    },
    items: [
      {
        get title() {
          return t("Dashboard");
        },
        url: "/",
        icon: LayoutDashboard,
        shortcut: "1",
      },
      {
        get title() {
          return t("Monitoramento");
        },
        url: "/monitoramento",
        icon: Activity,
        shortcut: "2",
      },
      {
        get title() {
          return t("Inteligência");
        },
        url: "/inteligencia",
        icon: Brain,
        shortcut: "3",
      },
    ],
  },
  {
    get label() {
      return t("Manutenção");
    },
    items: [
      {
        get title() {
          return t("Reparo");
        },
        url: "/reparo",
        icon: Wrench,
        shortcut: "4",
      },
      {
        get title() {
          return t("Limpeza");
        },
        url: "/limpeza",
        icon: Brush,
        shortcut: "5",
      },
      {
        get title() {
          return t("Programas");
        },
        url: "/programas",
        icon: PackageX,
        shortcut: "6",
      },
      {
        get title() {
          return t("Disco");
        },
        url: "/disco",
        icon: HardDrive,
        shortcut: "7",
      },
      {
        get title() {
          return t("Inicialização");
        },
        url: "/inicializacao",
        icon: Rocket,
        shortcut: "8",
      },
      {
        get title() {
          return t("Agendamento");
        },
        url: "/agendamento",
        icon: CalendarClock,
        shortcut: "9",
      },
    ],
  },
  {
    get label() {
      return t("Sistema");
    },
    items: [
      {
        get title() {
          return t("Sistema");
        },
        url: "/sistema",
        icon: Gauge,
      },
      {
        get title() {
          return t("Redes");
        },
        url: "/redes",
        icon: Network,
      },
      {
        get title() {
          return t("Gamer");
        },
        url: "/gamer",
        icon: Gamepad2,
      },
    ],
  },
  {
    get label() {
      return t("Registro");
    },
    items: [
      {
        get title() {
          return t("Histórico");
        },
        url: "/historico",
        icon: History,
      },
      {
        get title() {
          return t("Logs");
        },
        url: "/logs",
        icon: ScrollText,
      },
      {
        get title() {
          return t("Configurações");
        },
        url: "/configuracoes",
        icon: Settings,
        shortcut: "0",
      },
    ],
  },
];

const NAV_ITEMS = NAV_GROUPS.flatMap((group) => group.items);

/** Título da página pela rota, no idioma atual. */
export const pageTitle = (pathname: string) =>
  NAV_ITEMS.find((item) => item.url === pathname)?.title;

/** Páginas com atalho, na ordem 1…9 e depois 0. */
export const SHORTCUT_PAGES = NAV_ITEMS.filter((item) => item.shortcut).sort(
  (a, b) => (Number(a.shortcut) || 10) - (Number(b.shortcut) || 10),
);

/** Rótulo legível do atalho de uma página ("Alt+1"). */
export const pageShortcutLabel = (item: NavItem) =>
  item.shortcut ? t("Alt+{shortcut}", { shortcut: item.shortcut }) : undefined;
