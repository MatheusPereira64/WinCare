import { Link, useRouterState } from "@tanstack/react-router";

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import {
  activeNavUrl,
  ADMIN_GROUPS,
  NAV_GROUPS,
  pageShortcutLabel,
  SETTINGS_ITEM,
  type NavItem,
} from "@/lib/wincare/navigation";
import { useWorkspace } from "@/lib/wincare/workspace";

import { t } from "@/lib/i18n";
export function AppSidebar() {
  const { state, setOpenMobile, isMobile, openOverlay, setOpenOverlay } = useSidebar();
  const collapsed = state === "collapsed";
  const path = useRouterState({ select: (r) => r.location.pathname });
  const admin = useWorkspace() === "admin";
  const active = admin ? path : activeNavUrl(path);
  const onNavigate = () => {
    if (isMobile) setOpenMobile(false);
    if (openOverlay) setOpenOverlay(false);
  };
  return (
    <Sidebar
      collapsible="icon"
      role="navigation"
      aria-label={t("Navegação principal")}
      // Entre a barra de cima e a de baixo, que vão de ponta a ponta.
      className="top-14 bottom-9 h-auto short:top-12"
    >
      {/* Recolhida em janela baixa (1024×640 a 125%), os ícones cabem sem rolar. */}
      <SidebarContent className="pt-3 short:pt-1.5 short:group-data-[collapsible=icon]:gap-1">
        {(admin ? ADMIN_GROUPS : NAV_GROUPS).map((group, i) => (
          <NavList
            key={i}
            label={group.label}
            items={group.items}
            active={active}
            collapsed={collapsed}
            onNavigate={onNavigate}
          />
        ))}
      </SidebarContent>

      <SidebarFooter className="border-t border-sidebar-border px-0 pt-1 pb-2">
        <NavList
          items={[SETTINGS_ITEM]}
          active={active}
          collapsed={collapsed}
          onNavigate={onNavigate}
        />
      </SidebarFooter>
    </Sidebar>
  );
}

function NavList({
  label,
  items,
  active: activeUrl,
  collapsed,
  onNavigate,
}: {
  /** Nome da divisão; recolhida (ou em janela baixa) vira só uma linha. */
  label?: string;
  items: NavItem[];
  active: string;
  collapsed: boolean;
  onNavigate: () => void;
}) {
  return (
    <SidebarGroup className="py-1 short:py-0">
      {label && (
        <>
          <div
            aria-hidden
            className={cn("mx-2 mb-1.5 border-t border-sidebar-border", !collapsed && "short:mb-1")}
          />
          <p
            className={
              collapsed
                ? "sr-only"
                : "px-2 pt-1 pb-1.5 text-[11px] font-medium text-muted-foreground short:hidden"
            }
          >
            {label}
          </p>
        </>
      )}
      <SidebarGroupContent>
        <SidebarMenu aria-label={label} className="short:group-data-[collapsible=icon]:gap-0.5">
          {items.map((item) => {
            const active = activeUrl === item.url;
            const shortcut = pageShortcutLabel(item);
            return (
              <SidebarMenuItem key={item.url}>
                {/*
                  Sem Tooltip Radix — no Electron o portal do tooltip
                  trava cliques da sidebar (hover / modo ícone).
                  title nativo só quando recolhida.
                */}
                <SidebarMenuButton
                  asChild
                  isActive={active}
                  className={cn(
                    "rounded-md border-l-2 short:group-data-[collapsible=icon]:!h-7",
                    active
                      ? "border-l-primary bg-primary/15 font-medium text-primary data-[active=true]:bg-primary/15 data-[active=true]:text-primary forced-colors:border-l-[Highlight]"
                      : "border-l-transparent forced-colors:border-l-[Canvas]",
                  )}
                >
                  <Link
                    to={item.url}
                    title={
                      collapsed
                        ? [item.title, shortcut && `(${shortcut})`].filter(Boolean).join(" ")
                        : undefined
                    }
                    aria-keyshortcuts={shortcut}
                    className="flex items-center gap-2.5"
                    onClick={onNavigate}
                  >
                    <item.icon className="size-4" />
                    {/* Recolhida, o nome continua no DOM para o Narrador. */}
                    <span className={collapsed ? "sr-only" : undefined}>{item.title}</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
            );
          })}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}
