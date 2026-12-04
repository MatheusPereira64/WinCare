import { useMemo, useState } from "react";
import {
  CheckCircle2,
  CircleAlert,
  ExternalLink,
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

/**
 * Proteção: consulta as defesas do próprio Windows (Defender, firewall, UAC,
 * SmartScreen) e mostra extensões de navegador com permissões amplas. Só lê;
 * os botões abrem a tela do Windows certa para você decidir.
 */
export function SecurityOverview() {
  const security = useResource(securityStatus, {
    errorMessage: t("Não foi possível ler a proteção do Windows."),
  });
  const extensions = useResource(browserExtensions, {
    errorMessage: t("Não foi possível ler as extensões dos navegadores."),
    delayMs: 300,
  });
  const [extFilter, setExtFilter] = useState<"review" | "all">("review");

  const checks = useMemo(
    () => (security.data?.ok ? buildChecks(security.data) : []),
    [security.data],
  );
  const problems = checks.filter((c) => c.ok === false).length;

  const extList = useMemo(() => {
    const all = extensions.data ?? [];
    return extFilter === "review" ? all.filter((e) => e.level !== "low") : all;
  }, [extensions.data, extFilter]);

  return (
    <div className="grid gap-4 @5xl/main:grid-cols-2">
      <Panel>
        <PanelHeader
          icon={problems ? ShieldHalf : ShieldCheck}
          tone={problems ? "warning" : "success"}
          title={t("Proteção do Windows")}
          badges={
            security.status === "ready" && (
              <StatusBadge tone={problems ? "warning" : "success"}>
                {problems
                  ? tn(problems, "{n} ponto de atenção", "{n} pontos de atenção")
                  : t("Tudo ligado")}
              </StatusBadge>
            )
          }
          description={t("Consulta as defesas do próprio Windows. Nada é alterado daqui.")}
          actions={
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="rounded-full"
              disabled={security.refreshing}
              onClick={() => void security.reload()}
            >
              <RefreshCw className={security.refreshing ? "animate-spin" : undefined} />{" "}
              {t("Verificar")}
            </Button>
          }
        />
        <ResourceView
          resource={security}
          errorTitle={t("Não foi possível ler a proteção")}
          loading={<LoadingState label={t("Consultando Defender, firewall e UAC…")} rows={4} />}
        >
          {(data) =>
            !data.ok ? (
              <EmptyState icon={ShieldHalf} title={t("Indisponível")} description={data.reason} />
            ) : (
              <ul className="space-y-2" aria-label={t("Itens de proteção")}>
                {checks.map((check) => (
                  <li
                    key={check.id}
                    className={cn(
                      "flex items-center gap-3 rounded-xl border px-3 py-2.5",
                      check.ok === false
                        ? "border-warning/40 bg-warning/5"
                        : "border-border/50 bg-card/50",
                    )}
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
                        variant="outline"
                        className="shrink-0 rounded-full"
                        onClick={() => void openWindowsTarget(check.open!)}
                      >
                        <ExternalLink /> {t("Abrir")}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )
          }
        </ResourceView>
      </Panel>

      <Panel>
        <PanelHeader
          icon={Puzzle}
          title={t("Extensões de navegador")}
          description={t(
            "Extensões que leem todos os sites ou dados pessoais. Vale revisar as que você não reconhece.",
          )}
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
                description={t("Nenhuma extensão instalada pede acesso amplo.")}
              />
            ) : (
              <ListPanel label={t("Extensões")} className="max-h-[420px] overflow-y-auto">
                {extList.map((ext) => (
                  <li key={ext.id} className="space-y-1 px-4 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="min-w-0 truncate text-sm font-medium" title={ext.name}>
                        {ext.name}
                      </p>
                      <StatusBadge tone={LEVEL[ext.level].tone}>
                        {LEVEL[ext.level].label}
                      </StatusBadge>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {ext.browser}
                      {ext.profile !== t("Padrão") &&
                        t(" · perfil {profile}", { profile: ext.profile })}{" "}
                      {t("· v{version}", { version: ext.version })}
                      {ext.enabled === false && t(" · desativada")}
                    </p>
                    {ext.reasons.length > 0 && (
                      <p className="text-xs">
                        <span className="text-muted-foreground">{t("Pode:")} </span>
                        {ext.reasons.join(", ")}.
                      </p>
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
    </div>
  );
}
