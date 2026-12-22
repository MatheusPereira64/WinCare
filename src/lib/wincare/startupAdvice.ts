import type { StartupAdvice, StartupImpact, StartupItem } from "./types";

import { t } from "@/lib/i18n";
interface Rule {
  match: RegExp;
  advice: StartupAdvice;
  impact?: StartupImpact;
  reason: string;
}

/** Primeira regra que casar vence — mantenha as essenciais no topo. */
const RULES: Rule[] = [
  {
    match: /securityhealth|windows defender|msmpeng|securityhealthsystray/i,
    advice: "keep",
    impact: "low",
    get reason() {
      return t("Proteção do Windows — mantenha ativo.");
    },
  },
  {
    match:
      /nvidia|nvcontainer|nvbackend|nvdisplay|amd.?catalyst|radeonadrenalin|igfx|intel.*(graphics|display)/i,
    advice: "keep",
    impact: "low",
    get reason() {
      return t("Driver de vídeo — necessário para o hardware.");
    },
  },
  {
    match: /realtek|rtkaud|synaptics|elan\s?touch|hid\s?device/i,
    advice: "keep",
    impact: "low",
    get reason() {
      return t("Driver de áudio ou painel tátil.");
    },
  },
  {
    match: /ctfmon|runtimebroker|explorer\.exe/i,
    advice: "keep",
    impact: "low",
    get reason() {
      return t("Componente do Windows.");
    },
  },
  {
    // A própria entrada "Abrir com o Windows" do WinCare (Configurações → Bandeja e alertas).
    match: /wincare/i,
    advice: "keep",
    impact: "low",
    get reason() {
      return t(
        "Abre o WinCare só na bandeja para avisar sobre disco, temperatura e segurança. Para tirar, use Configurações → Bandeja e alertas.",
      );
    },
  },
  {
    match: /discord/i,
    advice: "disable",
    impact: "high",
    get reason() {
      return t("O Discord costuma pesar na inicialização. Abra só quando for usar.");
    },
  },
  {
    match: /\bsteam\b/i,
    advice: "disable",
    impact: "high",
    get reason() {
      return t("A Steam costuma atrasar a inicialização. Abra quando for jogar.");
    },
  },
  {
    match: /epicgames|epic games launcher/i,
    advice: "disable",
    impact: "high",
    get reason() {
      return t("A Epic Games não precisa abrir com o Windows.");
    },
  },
  {
    match: /ubisoft|uplay|battle\.net|blizzard|eadesktop|origin\.exe|riotclient/i,
    advice: "disable",
    impact: "high",
    get reason() {
      return t("Loja de jogos — abra quando for jogar.");
    },
  },
  {
    match: /spotify/i,
    advice: "disable",
    impact: "high",
    get reason() {
      return t("O Spotify pode esperar; abra depois que o PC ligar.");
    },
  },
  {
    match: /adobe.*(gc|creative|update|arm|gcinvoker)|creative cloud/i,
    advice: "disable",
    impact: "high",
    get reason() {
      return t("O atualizador da Adobe costuma atrasar a inicialização.");
    },
  },
  {
    match: /skype|utorrent|bittorrent|ccleaner|iotune|yourphone/i,
    advice: "disable",
    impact: "medium",
    get reason() {
      return t("Não é essencial ao ligar o PC e costuma só ocupar memória.");
    },
  },
  {
    match: /onedrive/i,
    advice: "consider",
    impact: "medium",
    get reason() {
      return t("Só desative se você não usar a nuvem da Microsoft no dia a dia.");
    },
  },
  {
    match: /dropbox|googledrivesync|google drive|icloud/i,
    advice: "consider",
    impact: "medium",
    get reason() {
      return t(
        "Sincronização na nuvem: útil, mas atrasa a inicialização se você não precisar na hora.",
      );
    },
  },
  {
    match: /teams|ms-teams/i,
    advice: "consider",
    impact: "high",
    get reason() {
      return t("O Teams costuma pesar. Desative se não atender chamadas assim que ligar o PC.");
    },
  },
  {
    match: /slack|zoom/i,
    advice: "consider",
    impact: "medium",
    get reason() {
      return t("App de reunião/chat — abra quando for usar, se não precisar imediatamente.");
    },
  },
  {
    match: /java.*(update|sun)|jusched|apple.*itunes|ituneshelper/i,
    advice: "disable",
    impact: "medium",
    get reason() {
      return t("Atualizador em segundo plano. Não precisa iniciar com o Windows.");
    },
  },
];

export interface StartupRecommendation {
  id: string;
  name: string;
  advice: Exclude<StartupAdvice, "keep">;
  reason: string;
  impact: StartupImpact;
  memMb: number;
  requiresAdmin: boolean;
  iconDataUrl?: string;
}

export interface StartupDiagnosis {
  enabledCount: number;
  totalCount: number;
  highImpactEnabled: number;
  totalMemMb: number;
  load: "light" | "moderate" | "heavy";
  score: number;
  summary: string;
  recommendations: StartupRecommendation[];
}

function haystack(item: StartupItem) {
  return `${item.name} ${item.command} ${item.processName ?? ""}`;
}

function impactFromRam(memMb: number, running?: boolean): StartupImpact {
  if (memMb >= 150) return "high";
  if (memMb >= 60) return "medium";
  if (running) return "low";
  return "unknown";
}

function enrichStartupItem(item: StartupItem): StartupItem {
  const mem = Math.max(0, Math.round(item.memMb ?? 0));
  const rule = RULES.find((r) => r.match.test(haystack(item)));
  // Medido neste PC (memória em uso agora) vale mais que a fama do programa.
  const measured = !!item.running && mem > 0;
  let impact: StartupImpact =
    rule?.impact && (!measured || rule.advice === "keep")
      ? rule.impact
      : impactFromRam(mem, item.running);
  let advice: StartupAdvice = rule?.advice ?? "consider";
  let reason = rule?.reason ?? "";

  if (!rule) {
    if (item.location === "hklm-run" || item.requiresAdmin) {
      advice = "keep";
      reason = t("Entrada do sistema. Só altere se souber o que o programa faz.");
      if (impact === "unknown") impact = "low";
    } else if (mem >= 150) {
      advice = "disable";
      reason = t(
        "Está usando cerca de {mem} MB de RAM. Desative no boot e abra só quando precisar.",
        { mem },
      );
    } else if (mem >= 60) {
      advice = "consider";
      reason = t("Usa cerca de {mem} MB agora. Se não precisar logo após ligar o PC, desative.", {
        mem,
      });
    } else if (item.enabled) {
      advice = "consider";
      reason = t("Não é essencial do Windows. Desative se não usar esse programa todo dia.");
    } else {
      advice = "keep";
      reason = t("Já está desativado.");
    }
  } else if (impact === "unknown") {
    impact = impactFromRam(mem, item.running);
  }

  return {
    ...item,
    memMb: mem,
    impact,
    impactMeasured: measured,
    recommendation: advice,
    recommendationReason: reason,
  };
}

export function enrichStartupItems(items: StartupItem[]): StartupItem[] {
  return items.map(enrichStartupItem);
}

export function diagnoseStartup(items: StartupItem[]): StartupDiagnosis {
  const enriched = enrichStartupItems(items);
  const enabled = enriched.filter((i) => i.enabled);
  const highImpactEnabled = enabled.filter((i) => i.impact === "high").length;
  const mediumImpactEnabled = enabled.filter((i) => i.impact === "medium").length;
  const totalMemMb = enabled.reduce((sum, i) => sum + (i.memMb ?? 0), 0);

  let score = 100;
  score -= highImpactEnabled * 12;
  score -= mediumImpactEnabled * 5;
  score -= Math.max(0, enabled.length - 4) * 3;
  score -= Math.min(20, Math.round(totalMemMb / 50));
  score = Math.min(100, Math.max(0, score));

  const load: StartupDiagnosis["load"] =
    highImpactEnabled >= 3 || totalMemMb >= 800 || enabled.length >= 12
      ? "heavy"
      : highImpactEnabled >= 1 || totalMemMb >= 300 || enabled.length >= 7
        ? "moderate"
        : "light";

  const summary =
    enabled.length === 0
      ? t("Nenhum programa abre com o Windows. A inicialização deve estar rápida.")
      : load === "heavy"
        ? t(
            "{length} programas abrem com o Windows, {highImpactEnabled} que pesam ou costumam pesar (cerca de {totalMemMb} MB de memória). Desative os pesados para o PC ligar mais rápido.",
            { length: enabled.length, highImpactEnabled, totalMemMb },
          )
        : load === "moderate"
          ? t(
              "{length} programas abrem com o Windows (cerca de {totalMemMb} MB). Alguns podem atrasar a inicialização — veja as sugestões abaixo.",
              { length: enabled.length, totalMemMb },
            )
          : t("Inicialização leve: {length} {v} e cerca de {totalMemMb} MB em uso.", {
              length: enabled.length,
              v: enabled.length === 1 ? t("programa ativo") : t("programas ativos"),
              totalMemMb,
            });

  const recommendations: StartupRecommendation[] = enabled
    .filter((i) => i.recommendation === "disable" || i.recommendation === "consider")
    .map((i) => ({
      id: i.id,
      name: i.name,
      advice: i.recommendation as Exclude<StartupAdvice, "keep">,
      reason: i.recommendationReason || t("Pode atrasar a inicialização."),
      impact: i.impact ?? "unknown",
      memMb: i.memMb ?? 0,
      requiresAdmin: i.location === "hklm-run" || !!i.requiresAdmin,
      iconDataUrl: i.iconDataUrl,
    }))
    .sort((a, b) => {
      const rank = { disable: 0, consider: 1 };
      if (rank[a.advice] !== rank[b.advice]) return rank[a.advice] - rank[b.advice];
      return b.memMb - a.memMb;
    });

  return {
    enabledCount: enabled.length,
    totalCount: enriched.length,
    highImpactEnabled,
    totalMemMb,
    load,
    score,
    summary,
    recommendations,
  };
}

/** Selo da lista: só fala em impacto quando foi medido aqui. */
export function impactText(item: Pick<StartupItem, "impact" | "impactMeasured">) {
  if (!item.impact || item.impact === "unknown") return null;
  if (item.impactMeasured)
    return t("Impacto {toLowerCase}", { toLowerCase: IMPACT_LABEL[item.impact].toLowerCase() });
  return item.impact === "low" ? null : t("Costuma pesar");
}

export const IMPACT_LABEL: Record<StartupImpact, string> = {
  get high() {
    return t("Alto");
  },
  get medium() {
    return t("Médio");
  },
  get low() {
    return t("Baixo");
  },
  unknown: "—",
};

export const LOAD_LABEL: Record<StartupDiagnosis["load"], string> = {
  get light() {
    return t("Leve");
  },
  get moderate() {
    return t("Moderada");
  },
  get heavy() {
    return t("Pesada");
  },
};
