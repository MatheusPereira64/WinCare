import { useMemo, useState } from "react";
import {
  CheckCircle2,
  CircleAlert,
  ShieldAlert,
  Puzzle,
  RefreshCw,
  ShieldCheck,
  ShieldHalf,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { openWindowsTarget } from "@/lib/wincare/bridge";

import {
  browserExtensions,
  securityStatus,
  type BrowserExtension,
  type SecurityStatus,
} from "@/lib/wincare/systemTools";
import { useResource } from "@/lib/wincare/useResource";
import { ChoiceChips } from "./ChoiceChips";
import { TONE_SOFT } from "@/lib/wincare/tone";
import { ListPanel, Panel, PanelHeader } from "./Panel";
import { EmptyState, LoadingState, ResourceView } from "./States";
import { StatusBadge } from "./StatusBadge";

import { t, tn } from "@/lib/i18n";
interface Check {
  id: string;
  label: string;
  ok: boolean | null;
  detail: string;
  /** Página do Windows que resolve (só abre; não muda nada sozinho). */
  open?: string;
}

/** Itens da proteção a partir da leitura do Windows (puro, fácil de testar na tela). */
function buildChecks(s: SecurityStatus): Check[] {
  const checks: Check[] = [];
  const thirdParty = s.otherAntivirus.filter((a) => a.enabled);
  if (s.defender) {
    const protectedByOther = !s.defender.realtime && thirdParty.length > 0;
    checks.push({
      id: "realtime",
      label: t("Proteção em tempo real"),
      ok: s.defender.realtime || protectedByOther,
      detail: s.defender.realtime
        ? t("Microsoft Defender ligado")
        : protectedByOther
          ? t("Feita por {join}", { join: thirdParty.map((a) => a.name).join(", ") })
          : t("Desligada: arquivos novos não são verificados"),
      open: "start windowsdefender://threat",
    });
    if (s.defender.realtime) {
      checks.push({
        id: "signatures",
        label: t("Definições de vírus"),
        ok: s.defender.signatureAgeDays <= 3,
        detail:
          s.defender.signatureAgeDays <= 0
            ? t("Atualizadas hoje")
            : t("Atualizadas há {plural}", {
                plural: tn(s.defender.signatureAgeDays, "{n} dia", "{n} dias"),
              }),
        open: "start windowsdefender://threat",
      });
      checks.push({
        id: "tamper",
        label: t("Proteção contra adulteração"),
        ok: s.defender.tamper,
        detail: s.defender.tamper
          ? t("Impede que programas desliguem o Defender")
          : t("Desligada: outro programa pode desativar o Defender"),
        open: "start windowsdefender://threatsettings",
      });
      if (s.defender.quickScanAgeDays !== null) {
        checks.push({
          id: "scan",
          label: t("Última verificação"),
          ok: s.defender.quickScanAgeDays <= 14,
          detail:
            s.defender.quickScanAgeDays <= 0
              ? t("Hoje")
              : t("Há {plural}", {
                  plural: tn(s.defender.quickScanAgeDays, "{n} dia", "{n} dias"),
                }),
          open: "start windowsdefender://threat",
        });
      }
    }
  } else if (thirdParty.length) {
    checks.push({
      id: "realtime",
      label: t("Antivírus"),
      ok: true,
      detail: thirdParty.map((a) => a.name).join(", "),
    });
  }
  for (const profile of s.firewall) {
    checks.push({
      id: `fw-${profile.id}`,
      label: t("Firewall · {name}", { name: profile.name }),
      ok: profile.enabled,
      detail: profile.enabled ? t("Ligado") : t("Desligado: conexões de fora não são filtradas"),
      open: "start windowsdefender://network",
    });
  }
  if (s.uacEnabled !== null) {
    checks.push({
      id: "uac",
      label: t("Controle de Conta de Usuário (UAC)"),
      ok: s.uacEnabled,
      detail: s.uacEnabled
        ? t("Pede confirmação antes de mudanças de administrador")
        : t("Desligado: programas viram administrador sem perguntar"),
      open: "start useraccountcontrolsettings",
    });
  }
  if (s.smartScreen) {
    const on = !/^off$/i.test(s.smartScreen);
    checks.push({
      id: "smartscreen",
      label: t("SmartScreen para apps e arquivos"),
      ok: on,
      detail: on ? t("Avisa antes de abrir programas desconhecidos") : t("Desligado"),
      open: "start windowsdefender://appbrowser",
    });
  }
  return checks;
}

const LEVEL: Record<
  BrowserExtension["level"],
  { label: string; tone: "danger" | "warning" | "neutral" }
> = {
  high: {
    get label() {
      return t("Acesso amplo + dados pessoais");
    },
    tone: "danger",
  },
  medium: {
    get label() {
      return t("Acesso amplo");
    },
    tone: "warning",
  },
  low: {
    get label() {
      return t("Acesso limitado");
    },
    tone: "neutral",
  },
};

/** Seu PC está protegido? As defesas do próprio Windows. Só lê; os botões abrem a tela certa. */
export function ProtectionHero() {
  const security = useResource(securityStatus, {
    errorMessage: t("Não foi possível ler a proteção do Windows."),
  });
  const checks = useMemo(
    () => (security.data?.ok ? buildChecks(security.data) : []),
    [security.data],
  );
  const problems = checks.filter((c) => c.ok === false);
  const on = checks.length - problems.length;
  // Sem resposta sobre o antivírus, não dá para dizer que está protegido.
  const unknown = !checks.some((c) => c.id === "realtime");
  const alert = problems.length > 0 || unknown;
  const Icon = alert ? ShieldAlert : ShieldCheck;

  return (
    <Panel
      data-wincare-protection
      className={cn(
        "bg-none transition-colors duration-500 @2xl/main:p-8",
        !security.data?.ok ? "bg-card" : alert ? "bg-tint-warning" : "bg-tint-success",
      )}
    >
      <ResourceView
        resource={security}
        errorTitle={t("Não foi possível ler a proteção")}
        loading={<LoadingState label={t("Conferindo a proteção do Windows…")} rows={3} />}
      >
        {(data) =>
          !data.ok ? (
            <EmptyState icon={ShieldHalf} title={t("Indisponível")} description={data.reason} />
          ) : (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center gap-x-8 gap-y-5">
                <span
                  aria-hidden
                  className={cn(
                    "flex size-24 shrink-0 items-center justify-center rounded-full",
                    TONE_SOFT[alert ? "warning" : "success"],
                  )}
                >
                  <Icon className="size-12" />
                </span>
                <div className="min-w-0 flex-1 basis-64">
                  <h2 className="text-2xl font-semibold tracking-tight text-balance @xl/main:text-3xl">
                    {problems.length
                      ? tn(
                          problems.length,
                          "{n} defesa precisa de atenção",
                          "{n} defesas precisam de atenção",
                        )
                      : unknown
                        ? t("Não deu para confirmar o seu antivírus")
                        : t("Seu PC está protegido")}
                  </h2>
                  <p className="mt-1.5 text-base text-muted-foreground">
                    {t("{on} de {total} defesas do Windows em ordem.", {
                      on,
                      total: checks.length,
                    })}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  className="rounded-full"
                  disabled={security.refreshing}
                  onClick={() => void security.reload()}
                >
                  <RefreshCw className={security.refreshing ? "animate-spin" : undefined} />
                  {t("Conferir de novo")}
                </Button>
              </div>
              {problems.length > 0 && (
                <CheckList label={t("Defesas para resolver")} checks={problems} />
              )}
              {on > 0 && (
                <details>
                  <summary className="cursor-pointer text-sm text-muted-foreground select-none">
                    {t("O que está em ordem")}
                  </summary>
                  <div className="mt-3">
                    <CheckList
                      label={t("Itens de proteção")}
                      checks={checks.filter((c) => c.ok !== false)}
                    />
                  </div>
                </details>
              )}
            </div>
          )
        }
      </ResourceView>
    </Panel>
  );
}

function CheckList({ label, checks }: { label: string; checks: Check[] }) {
  return (
    <ul className="grid gap-2 @4xl/main:grid-cols-2" aria-label={label}>
      {checks.map((check) => (
        <li
          key={check.id}
          className="flex items-center gap-3 rounded-xl border border-border/50 bg-card/60 px-3 py-2.5"
        >
          {check.ok === false ? (
            <CircleAlert aria-hidden className="size-5 shrink-0 text-warning" />
          ) : (
            <CheckCircle2 aria-hidden className="size-5 shrink-0 text-success" />
          )}
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium">{check.label}</p>
            <p className="text-xs text-muted-foreground">{check.detail}</p>
          </div>
          {check.open && check.ok === false && (
            <Button
              type="button"
              size="sm"
              className="shrink-0 rounded-full"
              onClick={() => void openWindowsTarget(check.open!)}
            >
              {t("Resolver")}
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Extensões de navegador com acesso amplo. Só lê. */
export function ExtensionsCard() {
  const extensions = useResource(browserExtensions, {
    errorMessage: t("Não foi possível ler as extensões dos navegadores."),
    delayMs: 300,
  });
  const [extFilter, setExtFilter] = useState<"review" | "all">("review");

  const extList = useMemo(() => {
    const all = extensions.data ?? [];
    return extFilter === "review" ? all.filter((e) => e.level !== "low") : all;
  }, [extensions.data, extFilter]);

  return (
    <Panel>
      <PanelHeader
        icon={Puzzle}
        title={t("Extensões de navegador")}
        description={t("Conhece todas? As desta lista podem ver o que você faz nos sites.")}
      />
      <ChoiceChips
        label={t("Quais extensões mostrar")}
        value={extFilter}
        options={[
          { value: "review", label: t("Para revisar") },
          { value: "all", label: t("Todas") },
        ]}
        onChange={setExtFilter}
      />
      <ResourceView
        resource={extensions}
        errorTitle={t("Não foi possível ler as extensões")}
        loading={<LoadingState label={t("Lendo Chrome, Edge, Brave e Firefox…")} rows={3} />}
      >
        {() =>
          extList.length === 0 ? (
            <EmptyState
              icon={Puzzle}
              title={
                extFilter === "review" ? t("Nada para revisar") : t("Nenhuma extensão encontrada")
              }
              description={t("Nenhuma extensão pode ver tudo o que você faz.")}
            />
          ) : (
            <ListPanel label={t("Extensões")} className="max-h-[420px] overflow-y-auto">
              {extList.map((ext) => (
                <li key={ext.id} className="space-y-1 px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="min-w-0 truncate text-sm font-medium" title={ext.name}>
                      {ext.name}
                    </p>
                    <StatusBadge tone={LEVEL[ext.level].tone}>{LEVEL[ext.level].label}</StatusBadge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {ext.browser}
                    {ext.profile !== t("Padrão") &&
                      t(" · perfil {profile}", { profile: ext.profile })}{" "}
                    {t("· v{version}", { version: ext.version })}
                    {ext.enabled === false && t(" · desativada")}
                  </p>
                  {ext.reasons.length > 0 && (
                    <details className="text-xs">
                      <summary className="cursor-pointer text-muted-foreground select-none">
                        {t("O que ela pode fazer")}
                      </summary>
                      <p className="mt-1">{ext.reasons.join(", ")}.</p>
                    </details>
                  )}
                </li>
              ))}
            </ListPanel>
          )
        }
      </ResourceView>
      <p className="text-xs text-muted-foreground">
        {t(
          "Para remover, abra a página de extensões do navegador (chrome://extensions, edge://extensions ou about:addons).",
        )}
      </p>
    </Panel>
  );
}
