import { createFileRoute } from "@tanstack/react-router";
import {
  Keyboard,
  Minus,
  Monitor,
  Palette,
  Plus,
  Settings,
  Sparkles,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  ZoomIn,
} from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { BackgroundSettings } from "@/components/wincare/BackgroundSettings";
import { ChoiceChips } from "@/components/wincare/ChoiceChips";
import { KeyCombo, ShortcutTable } from "@/components/wincare/KeyboardShortcuts";
import { openShortcutsHelp, shortcutSections } from "@/lib/wincare/shortcuts";
import { AppearanceSettings } from "@/components/wincare/AppearanceSettings";
import { LanguagePicker } from "@/components/wincare/LanguagePicker";
import { PageHeader } from "@/components/wincare/PageHeader";
import { ShortcutSettings } from "@/components/wincare/ShortcutSettings";
import { PreferenceSwitches } from "@/components/wincare/Preferences";
import { Panel, PanelHeader } from "@/components/wincare/Panel";
import { StatusBadge } from "@/components/wincare/StatusBadge";
import { UpdateCard } from "@/components/wincare/UpdateCard";
import { openTarget, SETTINGS_TABS, useTarget, type SettingsTab } from "@/lib/wincare/appSearch";
import { handleRovingKeyDown } from "@/lib/wincare/roving";
import { actions, useStore } from "@/lib/wincare/store";
import { isNative, getNative } from "@/lib/wincare/bridge";
import { useAdmin } from "@/lib/wincare/useAdmin";
import { formatZoom, MAX_ZOOM, MIN_ZOOM, ZOOM_LEVELS } from "@/lib/wincare/zoom";

import { t } from "@/lib/i18n";
export const Route = createFileRoute("/configuracoes")({
  head: () => ({
    meta: [
      { title: t("Configurações do WinCare | Tema e segurança") },
      {
        name: "description",
        content: t(
          "Ajuste tema claro/escuro, zoom da interface, confirmação de comandos críticos, verificação automática ao iniciar e veja os atalhos.",
        ),
      },
      { property: "og:title", content: t("Configurações do WinCare") },
      {
        property: "og:description",
        content: t("Tema, segurança e automação da central de manutenção."),
      },
    ],
  }),
  component: SettingsPage,
});

const ZOOM_OPTIONS = ZOOM_LEVELS.map((value) => ({ value, label: formatZoom(value) }));

function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
      {children}
    </kbd>
  );
}

function SettingsPage() {
  const { settings: tab } = useTarget();
  const setTab = (settings: SettingsTab) => openTarget({ settings });
  const zoom = useStore((s) => s.zoom);
  const { native, elevated, restartAsAdmin } = useAdmin();

  const handleRestartAsAdmin = async () => {
    const out = await restartAsAdmin();
    if (out.ok && out.reason === "already-elevated") {
      toast.info(t("O WinCare já está em modo administrador."));
      return;
    }
    if (out.ok) {
      toast.info(t("Reabrindo como administrador…"));
      return;
    }
    toast.error(t("Não foi possível pedir permissão de administrador."), {
      description: out.reason,
    });
  };

  return (
    <div className="max-w-5xl space-y-6">
      <PageHeader
        icon={Settings}
        title={t("Configurações")}
        subtitle={t("Preferências salvas localmente neste computador.")}
      />

      <div className="grid items-start gap-6 @3xl/main:grid-cols-[13rem_1fr]">
        <div
          role="tablist"
          aria-label={t("Seções das Configurações")}
          className="flex flex-wrap gap-1 @3xl/main:sticky @3xl/main:top-0 @3xl/main:flex-col"
          onKeyDown={(e) => handleRovingKeyDown(e, "[role=tab]")}
        >
          {SETTINGS_TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={`settings-tab-${item.id}`}
              aria-selected={tab === item.id}
              aria-controls="settings-panel"
              tabIndex={tab === item.id ? 0 : -1}
              className={cn(
                "flex items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                tab === item.id
                  ? "bg-primary/15 font-medium text-primary"
                  : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
              )}
              onClick={() => setTab(item.id)}
            >
              <item.icon aria-hidden className="size-4 shrink-0" />
              {item.label}
            </button>
          ))}
        </div>

        <div
          role="tabpanel"
          id="settings-panel"
          aria-labelledby={`settings-tab-${tab}`}
          className="min-w-0 space-y-6"
        >
          {tab === "general" && (
            <>
              <Panel padding="lg" className="gap-3">
                <LanguagePicker />
              </Panel>
              <Panel padding="lg" className="gap-5">
                <PanelHeader icon={ShieldAlert} size="sm" title={t("Segurança e avisos")} />
                <PreferenceSwitches keys={["confirmCritical", "autoRestorePoint"]} />
              </Panel>
              <ShortcutSettings />
              <Panel padding="lg">
                <PanelHeader
                  icon={Sparkles}
                  size="sm"
                  title={t("Introdução")}
                  description={t(
                    "Mostra de novo os 5 passos da primeira execução: o que o WinCare faz e nunca faz, preferências, atalhos, limpeza semanal e modo administrador.",
                  )}
                  actions={
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => actions.setOnboardingDone(false)}
                    >
                      {t("Rever a introdução")}
                    </Button>
                  }
                />
              </Panel>
            </>
          )}
          {tab === "appearance" && (
            <>
              <Panel padding="lg" className="gap-5">
                <PanelHeader
                  icon={Palette}
                  size="sm"
                  title={t("Aparência")}
                  description={t(
                    "Temas, cores e layout do WinCare. As mudanças valem na hora e ficam salvas.",
                  )}
                />

                <AppearanceSettings />

                <div className="space-y-3" data-wincare-zoom-setting>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      <ZoomIn className="mt-0.5 size-5 shrink-0 text-primary" />
                      <div className="min-w-0">
                        <Label id="zoom-label">{t("Tamanho da interface")}</Label>
                        <p id="zoom-desc" className="text-sm text-muted-foreground">
                          {t(
                            "Aumenta ou diminui textos e controles. As telas se reorganizam para caber na janela, útil em notebooks com escala de 125% ou 150%.",
                          )}
                        </p>
                      </div>
                    </div>
                    <div
                      role="group"
                      aria-labelledby="zoom-label"
                      aria-describedby="zoom-desc"
                      className="ml-8 flex shrink-0 items-center gap-1"
                    >
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        className="size-8 rounded-full"
                        aria-label={t("Diminuir zoom")}
                        disabled={!native || zoom <= MIN_ZOOM}
                        onClick={() => actions.stepZoom("out")}
                      >
                        <Minus />
                      </Button>
                      <span
                        className="w-14 text-center text-sm font-semibold tabular-nums"
                        aria-live="polite"
                      >
                        {formatZoom(zoom)}
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        className="size-8 rounded-full"
                        aria-label={t("Aumentar zoom")}
                        disabled={!native || zoom >= MAX_ZOOM}
                        onClick={() => actions.stepZoom("in")}
                      >
                        <Plus />
                      </Button>
                    </div>
                  </div>
                  <ChoiceChips
                    label={t("Nível de zoom")}
                    value={zoom}
                    options={ZOOM_OPTIONS}
                    disabled={!native}
                    onChange={actions.setZoom}
                    className="pl-8"
                  />
                  <p className="pl-8 text-xs leading-relaxed text-muted-foreground">
                    {native ? (
                      <>
                        <Kbd>{t("Ctrl")}</Kbd> + <Kbd>+</Kbd> {t("aumenta,")} <Kbd>{t("Ctrl")}</Kbd>{" "}
                        + <Kbd>−</Kbd> {t("diminui e")}
                        <Kbd>{t("Ctrl")}</Kbd> + <Kbd>0</Kbd> {t("volta para 100%.")}{" "}
                        <Kbd>{t("Ctrl")}</Kbd>{" "}
                        {t("+ roda do mouse também funciona. O nível fica salvo neste computador.")}
                      </>
                    ) : (
                      t(
                        "No navegador, use o zoom do próprio navegador (Ctrl + / Ctrl −). No app desktop o nível escolhido fica salvo aqui.",
                      )
                    )}
                  </p>
                </div>
              </Panel>
            </>
          )}
          {tab === "background" && (
            <>
              <BackgroundSettings />
            </>
          )}
          {tab === "updates" && <UpdateCard />}
          {tab === "keyboard" && (
            <Panel padding="lg" className="gap-3">
              <PanelHeader
                icon={Keyboard}
                size="sm"
                title={t("Atalhos de teclado")}
                actions={
                  <Button type="button" variant="secondary" size="sm" onClick={openShortcutsHelp}>
                    {t("Ver todos")} <KeyCombo combos={[["?"]]} />
                  </Button>
                }
              />
              <p className="text-sm text-muted-foreground">
                {t(
                  "Todo o WinCare funciona só com o teclado e com o Narrador do Windows. Pressione",
                )}{" "}
                <KeyCombo combos={[["?"]]} /> {t("ou")} <KeyCombo combos={[["F1"]]} />{" "}
                {t("em qualquer tela para ver esta lista.")}
              </p>
              <div className="grid gap-x-8 gap-y-4 @2xl/main:grid-cols-2">
                {shortcutSections()
                  .filter((section) => section.title !== "Zoom" || native)
                  .map((section) => (
                    <ShortcutTable
                      key={section.title}
                      title={section.title}
                      items={section.items}
                    />
                  ))}
              </div>
            </Panel>
          )}
          {tab === "advanced" && (
            <>
              <Panel padding="lg">
                <PanelHeader
                  icon={ShieldCheck}
                  size="sm"
                  title={t("Permissão de administrador")}
                  badges={
                    native && (
                      <StatusBadge tone={elevated ? "success" : "warning"}>
                        {elevated
                          ? t("Executando como administrador")
                          : t("Executando como usuário padrão")}
                      </StatusBadge>
                    )
                  }
                />
                {native ? (
                  <>
                    <p className="text-sm text-muted-foreground">
                      {t(
                        "Ferramentas como SFC, DISM e Prefetch precisam de permissão de administrador. Você pode reabrir o WinCare como administrador (sem confirmar a cada comando) ou aprovar o pedido do Windows só quando usar uma dessas ferramentas.",
                      )}
                    </p>
                    {elevated === false && (
                      <Button className="w-fit" onClick={() => void handleRestartAsAdmin()}>
                        <ShieldCheck className="size-4" /> {t("Reabrir como administrador")}
                      </Button>
                    )}
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {t("Disponível só no app desktop. No navegador os comandos são simulados.")}
                  </p>
                )}
              </Panel>
              <Panel padding="lg">
                <PanelHeader
                  icon={Trash2}
                  size="sm"
                  title={t("Dados locais")}
                  description={t(
                    "Apaga o histórico de execuções salvo neste computador. Use se alguma ferramenta ficou presa em “Executando…”.",
                  )}
                />
                <Button
                  variant="secondary"
                  className="w-fit"
                  onClick={async () => {
                    actions.clearPersistedState();
                    const native = getNative();
                    if (native?.clearStorage) {
                      await native.clearStorage();
                    }
                    toast.success(t("Histórico local apagado"));
                    window.location.reload();
                  }}
                >
                  <Trash2 className="size-4" /> {t("Limpar histórico local")}
                </Button>
                <p className="text-xs text-muted-foreground">
                  {t("Também no menu do app (tecla")} <strong>{t("Alt")}</strong>):{" "}
                  <strong>{t("WinCare → Limpar histórico local")}</strong>.
                </p>
              </Panel>
              <Panel padding="lg" className="gap-2">
                <PanelHeader
                  icon={Monitor}
                  size="sm"
                  title={t("Modo de execução")}
                  badges={
                    <StatusBadge tone="primary">
                      {isNative() ? t("App desktop (Windows)") : t("Demonstração (navegador)")}
                    </StatusBadge>
                  }
                  description={t(
                    "No navegador os comandos são simulados com saídas realistas. No app desktop, cada botão executa o comando real no Windows e pede permissão de administrador quando necessário.",
                  )}
                />
              </Panel>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
