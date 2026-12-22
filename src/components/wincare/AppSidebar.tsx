import { useEffect, useState } from "react";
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
import { getNative, isNative } from "@/lib/wincare/bridge";
import {
  activeNavUrl,
  NAV_ITEMS,
  pageShortcutLabel,
  SETTINGS_ITEM,
  type NavItem,
} from "@/lib/wincare/navigation";
import appLogo from "@/assets/wincare-icon.png";

import { t } from "@/lib/i18n";
export function AppSidebar() {
  const { state, setOpenMobile, isMobile, openOverlay, setOpenOverlay } = useSidebar();
  const collapsed = state === "collapsed";
  const path = useRouterState({ select: (r) => r.location.pathname });
  const active = activeNavUrl(path);
  const onNavigate = () => {
    if (isMobile) setOpenMobile(false);
    if (openOverlay) setOpenOverlay(false);
  };
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    void getNative()?.getAppVersion?.().then(setVersion);
  }, []);

  return (
    <Sidebar collapsible="icon" role="navigation" aria-label={t("Navegação principal")}>
      {/* Recolhida em janela baixa (1024×640 a 125%), os ícones cabem sem rolar. */}
      <SidebarContent className="pt-4 short:pt-2.5 short:group-data-[collapsible=icon]:gap-1">
        <div
          className={
            collapsed
              ? "mb-3 flex items-center justify-center short:mb-2"
              : "mb-3 flex items-center gap-2.5 px-3"
          }
        >
          <img
            src={appLogo}
            // Expandida, o nome já aparece ao lado: a imagem é decorativa.
            alt={collapsed ? "WinCare" : ""}
            width={36}
            height={36}
            className={`${collapsed ? "size-8" : "size-9"} shrink-0 rounded-xl object-cover glow-ring shadow-sm`}
            draggable={false}
          />
          {!collapsed && (
            <div className="leading-tight">
              <p className="text-sm font-semibold tracking-tight">WinCare</p>
              <p className="text-[11px] text-muted-foreground">{t("Central de manutenção")}</p>
            </div>
          )}
        </div>

        <NavList items={NAV_ITEMS} active={active} collapsed={collapsed} onNavigate={onNavigate} />
      </SidebarContent>

      <SidebarFooter className="px-0 pb-2">
        <NavList
          items={[SETTINGS_ITEM]}
          active={active}
          collapsed={collapsed}
          onNavigate={onNavigate}
        />
        {!collapsed && (
          <p className="px-4 text-[11px] text-muted-foreground short:hidden">
            {isNative() ? `WinCare ${version ? `v${version}` : ""}` : t("Modo demonstração")}
          </p>
        )}
      </SidebarFooter>
    </Sidebar>
  );
}

function NavList({
  items,
  active: activeUrl,
  collapsed,
  onNavigate,
}: {
  items: NavItem[];
  active: string;
  collapsed: boolean;
  onNavigate: () => void;
}) {
  return (
    <SidebarGroup className="py-1 short:py-0">
      <SidebarGroupContent>
        <SidebarMenu className="short:group-data-[collapsible=icon]:gap-0.5">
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
                    "rounded-lg border-l-2 short:group-data-[collapsible=icon]:!h-7",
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
