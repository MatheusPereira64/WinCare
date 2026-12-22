import { HEALTH_MODEL } from "./health";
import { diagnoseStartup, enrichStartupItems } from "./startupAdvice";
import type { DiskUsageFolder, StartupItem, SystemInfo, TopProcess } from "./types";

import { intlLocale, t } from "@/lib/i18n";
import { defenderText } from "./systemText";
export type ProfileId = "balanced" | "gaming" | "work" | "battery";

export interface HealthSample {
  ts: number;
  /** Versão da conta da nota (HEALTH_MODEL); ausente = conta antiga. */
  model?: number;
  health: number;
  cpu: number;
  ram: number;
  disk: number;
  gpu: number | null;
  cpuTemp: number | null;
}

export interface SystemSnapshot {
  id: string;
  ts: number;
  label: string;
  /** Versão da conta da nota (HEALTH_MODEL); ausente = conta antiga. */
  model?: number;
  health: number;
  cpu: number;
  ram: number;
  disk: number;
  gpu: number | null;
  startupEnabled: number;
  startupMemMb: number;
  defender: string;
  topProcess?: string;
}

export interface StartupWatchItem {
  id: string;
  name: string;
  firstSeen: number;
  enabled: boolean;
}

export interface GamingSession {
  id: string;
  game: string;
  startedAt: number;
  endedAt?: number;
  samples: number;
  avgCpu: number;
  avgGpu: number | null;
  avgRam: number;
  maxCpu: number;
  maxGpu: number | null;
}

export interface StorageFileHit {
  path: string;
  name: string;
  sizeBytes: number;
}

export interface DuplicateGroup {
  name: string;
  sizeBytes: number;
  paths: string[];
}

export interface StorageScan {
  at: number;
  largeFiles: StorageFileHit[];
  duplicates: DuplicateGroup[];
  visited: number;
  diskUsedPct?: number;
}

export type AppPath =
  | "/"
  | "/monitoramento"
  | "/reparo"
  | "/limpeza"
  | "/disco"
  | "/inicializacao"
  | "/sistema"
  | "/redes"
  | "/inteligencia"
  | "/agendamento";

export interface SymptomDef {
  id: string;
  title: string;
  hint: string;
}

export interface PowerPlanInfo {
  guid: string;
  name: string;
  active: boolean;
}

export interface Finding {
  id: string;
  tone: "ok" | "warn" | "bad";
  title: string;
  detail: string;
  href?: AppPath;
  action?: string;
}

export const SYMPTOMS: SymptomDef[] = [
  {
    id: "slow",
    get title() {
      return t("Meu PC está lento");
    },
    get hint() {
      return t("RAM, CPU, inicialização e disco");
    },
  },
  {
    id: "stutter",
    get title() {
      return t("Meu jogo está travando");
    },
    get hint() {
      return t("GPU, RAM, overlays e disco");
    },
  },
  {
    id: "hot",
    get title() {
      return t("O PC esquenta demais");
    },
    get hint() {
      return t("Temperatura de CPU e GPU");
    },
  },
  {
    id: "space",
    get title() {
      return t("Acabou o espaço");
    },
    get hint() {
      return t("Disco C: e pastas grandes");
    },
  },
  {
    id: "boot",
    get title() {
      return t("Demora para ligar");
    },
    get hint() {
      return t("Programas na inicialização");
    },
  },
  {
    id: "net",
    get title() {
      return t("A internet está ruim");
    },
    get hint() {
      return t("DNS, ping e pilha de rede");
    },
  },
];

export const PROFILE_META: Record<ProfileId, { title: string; detail: string; planHint: string }> =
  {
    balanced: {
      get title() {
        return t("Equilibrado");
      },
      get detail() {
        return t("Uso misto: desempenho e consumo no meio-termo do Windows.");
      },
      get planHint() {
        return t("Plano Equilibrado");
      },
    },
    gaming: {
      get title() {
        return t("Jogos");
      },
      get detail() {
        return t("Prioriza desempenho: plano de alto desempenho e monitoramento da sessão.");
      },
      get planHint() {
        return t("Alto desempenho");
      },
    },
    work: {
      get title() {
        return t("Trabalho");
      },
      get detail() {
        return t("Estável para escritório: plano equilibrado e menos distrações de launchers.");
      },
      get planHint() {
        return t("Plano Equilibrado");
      },
    },
    battery: {
      get title() {
        return t("Bateria");
      },
      get detail() {
        return t("Economia de energia para notebook: reduz desempenho em troca de autonomia.");
      },
      get planHint() {
        return t("Economia de energia");
      },
    },
  };

const GAME_PROCESS_RE =
  /\b(cs2|csgo|valorant|league of legends|leagueclient|fortniteclient|rocketleague|gta5|gtav|rdr2|minecraft|javaw|overwatch|apexlegends|cod\.exe|modernwarfare|warzone|eldenring|cyberpunk|dota2|pubg|rainbowsix|destiny2|wow|wowclassic|starfield|palworld|helldivers|thefinals|robloxplayer|genshin|zenlesszonezero)\b/i;

const OVERLAY_RE = /\b(discord|overwolf|nvidia share|rtss|msi afterburner|steamwebhelper)\b/i;

export function sampleFromSystem(info: SystemInfo, health: number): HealthSample {
  return {
    ts: Date.now(),
    model: HEALTH_MODEL,
    health,
    cpu: Math.round(info.cpuUsage || 0),
    ram: Math.round(info.memoryUsage || 0),
    disk: Math.round(info.diskUsage || 0),
    gpu: typeof info.gpuUsage === "number" ? Math.round(info.gpuUsage) : null,
    cpuTemp: typeof info.cpuTemperature === "number" ? info.cpuTemperature : null,
  };
}

export function snapshotFromState(
  info: SystemInfo,
  health: number,
  startup: StartupItem[],
  top?: TopProcess[],
  label?: string,
): SystemSnapshot {
  const enabled = enrichStartupItems(startup).filter((i) => i.enabled);
  const mem = enabled.reduce((s, i) => s + (i.memMb ?? 0), 0);
  return {
    id: `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    ts: Date.now(),
    label:
      label ||
      t("Captura {toLocaleString}", { toLocaleString: new Date().toLocaleString(intlLocale()) }),
    model: HEALTH_MODEL,
    health,
    cpu: Math.round(info.cpuUsage || 0),
    ram: Math.round(info.memoryUsage || 0),
    disk: Math.round(info.diskUsage || 0),
    gpu: typeof info.gpuUsage === "number" ? Math.round(info.gpuUsage) : null,
    startupEnabled: enabled.length,
    startupMemMb: mem,
    defender: defenderText(info),
    topProcess: top?.[0]?.name,
  };
}

export function detectGameProcess(processes: TopProcess[], gpuUsage: number | null | undefined) {
  const named = processes.find((p) => GAME_PROCESS_RE.test(p.name));
  if (named) return named.name;
  if ((gpuUsage ?? 0) >= 45) {
    const heavy = processes.find(
      (p) =>
        p.cpu > 12 &&
        !/^(dwm|csrss|system|idle|explorer|wincare|chrome|msedge|code|discord|steam)$/i.test(
          p.name,
        ),
    );
    if (heavy) return heavy.name;
  }
  return null;
}

export function sessionNote(session: GamingSession) {
  if (session.avgRam >= 85) return t("RAM alta durante o jogo — feche o navegador e overlays.");
  if ((session.maxGpu ?? 0) >= 95) return t("GPU no limite. Reduza qualidade ou limite FPS.");
  if (session.avgCpu >= 80) return t("CPU saturada. Feche apps em segundo plano.");
  if (session.samples >= 4) return t("Sessão estável. Sem gargalo evidente nos sensores.");
  return t("Amostra curta — jogue uns minutos com o WinCare aberto para um relatório melhor.");
}

export function diagnoseSymptom(
  id: string,
  ctx: {
    info: SystemInfo;
    startup: StartupItem[];
    folders?: DiskUsageFolder[];
    processes?: TopProcess[];
  },
): Finding[] {
  const { info, startup, folders = [], processes = [] } = ctx;
  const diagnosis = diagnoseStartup(startup);
  const findings: Finding[] = [];

  const pushLoad = () => {
    findings.push({
      id: "ram",
      tone: info.memoryUsage >= 85 ? "bad" : info.memoryUsage >= 72 ? "warn" : "ok",
      title: t("Memória em {memoryUsage}%", { memoryUsage: info.memoryUsage }),
      detail:
        info.memoryUsage >= 85
          ? t("Memória saturada — o Windows começa a usar disco (swap) e tudo fica lento.")
          : t("Uso de memória dentro do aceitável."),
      href: "/monitoramento",
      action: t("Ver processos"),
    });
    findings.push({
      id: "cpu",
      tone: info.cpuUsage >= 85 ? "bad" : info.cpuUsage >= 70 ? "warn" : "ok",
      title: t("CPU em {cpuUsage}%", { cpuUsage: info.cpuUsage }),
      detail:
        info.cpuUsage >= 85
          ? t("Processador ocupado. Feche o que não estiver usando.")
          : t("CPU sem saturação no momento."),
      href: "/monitoramento",
    });
  };

  if (id === "slow") {
    pushLoad();
    findings.push({
      id: "boot",
      tone: diagnosis.load === "heavy" ? "bad" : diagnosis.load === "moderate" ? "warn" : "ok",
      title: t("Inicialização {v}", {
        v:
          diagnosis.load === "heavy"
            ? t("pesada")
            : diagnosis.load === "moderate"
              ? t("moderada")
              : t("leve"),
      }),
      detail: diagnosis.summary,
      href: "/inicializacao",
      action: t("Revisar inicialização"),
    });
    findings.push({
      id: "disk",
      tone: info.diskUsage >= 90 ? "bad" : info.diskUsage >= 80 ? "warn" : "ok",
      title: t("Disco C: {diskUsage}% usado", { diskUsage: info.diskUsage }),
      detail:
        info.diskUsage >= 80
          ? t("Pouco espaço deixa o sistema lento, principalmente em HDD.")
          : t("Espaço em disco suficiente."),
      href: "/disco",
      action: t("Analisar disco"),
    });
  }

  if (id === "stutter") {
    findings.push({
      id: "gpu",
      tone: (info.gpuUsage ?? 0) >= 95 ? "warn" : "ok",
      title:
        typeof info.gpuUsage === "number"
          ? t("GPU em {gpuUsage}%", { gpuUsage: info.gpuUsage })
          : t("GPU sem leitura"),
      detail:
        (info.gpuUsage ?? 0) >= 95
          ? t(
              "Placa de vídeo no teto. Baixe qualidade gráfica ou ative gerador de quadros com cuidado.",
            )
          : t("GPU não parece saturada neste instante — abra o jogo com o WinCare ao fundo."),
      href: "/inteligencia",
      action: t("Perfil Jogos"),
    });
    findings.push({
      id: "vram-ram",
      tone: info.memoryUsage >= 88 ? "bad" : "ok",
      title: t("RAM em {memoryUsage}%", { memoryUsage: info.memoryUsage }),
      detail: t("Jogos travam quando a memória acaba e o Windows pagina no disco."),
      href: "/monitoramento",
    });
    const overlay = processes.find((p) => OVERLAY_RE.test(p.name));
    findings.push({
      id: "overlay",
      tone: overlay ? "warn" : "ok",
      title: overlay
        ? t("Sobreposição (overlay) ativa: {name}", { name: overlay.name })
        : t("Nenhuma sobreposição pesada agora"),
      detail: overlay
        ? t(
            "Discord, Afterburner e as sobreposições da NVIDIA podem causar travadas. Teste desligando.",
          )
        : t("Nenhuma sobreposição conhecida entre os processos que mais usam recursos."),
    });
    findings.push({
      id: "disk-game",
      tone: info.diskUsage >= 92 ? "bad" : "ok",
      title: t("Disco {diskUsage}% usado", { diskUsage: info.diskUsage }),
      detail: t("Disco cheio aumenta as travadas ao carregar texturas e shaders."),
      href: "/disco",
    });
  }

  if (id === "hot") {
    const cpuT = info.cpuTemperature;
    const gpuT = info.gpuTemperature;
    findings.push({
      id: "cpu-temp",
      tone: (cpuT ?? 0) >= 85 ? "bad" : (cpuT ?? 0) >= 75 ? "warn" : cpuT == null ? "warn" : "ok",
      title: cpuT == null ? t("Temperatura da CPU indisponível") : t("CPU {cpuT} °C", { cpuT }),
      detail:
        (cpuT ?? 0) >= 85
          ? t("Acima de 85 °C com carga. Limpe o cooler e evite superfície macia no notebook.")
          : t("Sem superaquecimento evidente de CPU."),
      href: "/monitoramento",
    });
    findings.push({
      id: "gpu-temp",
      tone: (gpuT ?? 0) >= 85 ? "bad" : (gpuT ?? 0) >= 78 ? "warn" : gpuT == null ? "warn" : "ok",
      title: gpuT == null ? t("Temperatura da GPU indisponível") : t("GPU {gpuT} °C", { gpuT }),
      detail: t(
        "Em jogos, 70–80 °C é comum; acima de 85 °C vale revisar pasta térmica e fluxo de ar.",
      ),
      href: "/monitoramento",
    });
    findings.push({
      id: "power",
      tone: "ok",
      title: t("Plano de energia"),
      detail: t(
        "Em notebook, Alto desempenho esquenta mais. Use Bateria se estiver longe da tomada.",
      ),
      href: "/inteligencia",
      action: t("Ver perfis"),
    });
  }

  if (id === "space") {
    findings.push({
      id: "c-drive",
      tone: info.diskUsage >= 90 ? "bad" : info.diskUsage >= 80 ? "warn" : "ok",
      title: t("C: {diskUsage}% usado ({diskTotalGb} GB)", {
        diskUsage: info.diskUsage,
        diskTotalGb: info.diskTotalGb,
      }),
      detail: t(
        "O Windows precisa de alguns GB livres para hibernação, updates e arquivo de paginação.",
      ),
      href: "/disco",
    });
    const big = [...folders].sort((a, b) => b.sizeBytes - a.sizeBytes)[0];
    if (big) {
      findings.push({
        id: "folder",
        tone: big.sizeBytes >= 2_000_000_000 ? "warn" : "ok",
        title: t("{label} é a pasta mais pesada da análise rápida", { label: big.label }),
        detail: t("Use a inteligência de armazenamento para arquivos grandes e duplicados."),
        href: "/disco",
        action: t("Ver arquivos"),
      });
    }
    findings.push({
      id: "cleanup",
      tone: "ok",
      title: t("Limpeza segura"),
      detail: t("Temp do usuário e Lixeira podem ser esvaziados sem desinstalar programas."),
      href: "/limpeza",
      action: t("Abrir limpeza"),
    });
  }

  if (id === "boot") {
    findings.push({
      id: "count",
      tone: diagnosis.enabledCount >= 10 ? "bad" : diagnosis.enabledCount >= 6 ? "warn" : "ok",
      title: t("{enabledCount} programas abrem com o Windows", {
        enabledCount: diagnosis.enabledCount,
      }),
      detail: diagnosis.summary,
      href: "/inicializacao",
      action: t("Revisar inicialização"),
    });
    const disable = diagnosis.recommendations.filter((r) => r.advice === "disable");
    findings.push({
      id: "suggest",
      tone: disable.length ? "warn" : "ok",
      title: disable.length
        ? t("{length} sugeridos para desativar", { length: disable.length })
        : t("Nenhum programa pesado na inicialização"),
      detail: disable.length
        ? disable.map((d) => d.name).join(", ")
        : t("Os itens ativos parecem essenciais ou leves."),
      href: "/inicializacao",
    });
  }

  if (id === "net") {
    findings.push({
      id: "dns",
      tone: "ok",
      title: t("Teste DNS e ping"),
      detail: t("Rode Ping e DNS na aba Redes para ver perda de pacotes e latência real."),
      href: "/redes",
      action: t("Testar rede"),
    });
    findings.push({
      id: "flush",
      tone: "ok",
      title: t("Cache DNS"),
      detail: t("Se sites abrem em um dispositivo e não neste PC, limpe o cache DNS."),
      href: "/redes",
    });
    findings.push({
      id: "reset",
      tone: "warn",
      title: t("Reset da pilha (último recurso)"),
      detail: t("Winsock / TCP-IP resolvem falhas graves, mas podem pedir reinício."),
      href: "/redes",
    });
  }

  return findings;
}

/** A nota da captura; null quando veio da conta antiga, que não se compara. */
export function snapshotHealth(snap: SystemSnapshot): number | null {
  return snap.model === HEALTH_MODEL ? snap.health : null;
}

export function diffSnapshots(a: SystemSnapshot, b: SystemSnapshot) {
  const row = (
    label: string,
    before: number | string,
    after: number | string,
    better?: "up" | "down",
  ) => {
    const n1 = typeof before === "number" ? before : null;
    const n2 = typeof after === "number" ? after : null;
    let delta: number | null = null;
    let tone: "up" | "down" | "flat" = "flat";
    if (n1 != null && n2 != null) {
      delta = n2 - n1;
      if (delta === 0) tone = "flat";
      else if (better === "up") tone = delta > 0 ? "up" : "down";
      else if (better === "down") tone = delta < 0 ? "up" : "down";
    }
    return { label, before, after, delta, tone };
  };

  return [
    row(t("Saúde"), snapshotHealth(a) ?? "—", snapshotHealth(b) ?? "—", "up"),
    row("CPU %", a.cpu, b.cpu, "down"),
    row(t("Memória %"), a.ram, b.ram, "down"),
    row(t("Disco %"), a.disk, b.disk, "down"),
    row("GPU %", a.gpu ?? "—", b.gpu ?? "—", "down"),
    row(t("Programas na inicialização"), a.startupEnabled, b.startupEnabled, "down"),
    row(t("Memória da inicialização (MB)"), a.startupMemMb, b.startupMemMb, "down"),
  ];
}

export function detectStartupChanges(
  current: StartupItem[],
  known: StartupWatchItem[],
): { added: StartupWatchItem[]; removed: StartupWatchItem[] } {
  const now = Date.now();
  const knownMap = new Map(known.map((k) => [k.id, k]));
  const currentEnabled = current.filter((i) => i.enabled);
  const added = currentEnabled
    .filter((i) => !knownMap.has(i.id))
    .map((i) => ({ id: i.id, name: i.name, firstSeen: now, enabled: true }));
  const currentIds = new Set(current.map((i) => i.id));
  const removed = known.filter((k) => k.enabled && !currentIds.has(k.id));
  return { added, removed };
}

export function mergeStartupWatch(
  current: StartupItem[],
  known: StartupWatchItem[],
): StartupWatchItem[] {
  const now = Date.now();
  const map = new Map(known.map((k) => [k.id, k]));
  for (const item of current) {
    const prev = map.get(item.id);
    if (prev) {
      map.set(item.id, { ...prev, name: item.name, enabled: item.enabled });
    } else {
      map.set(item.id, { id: item.id, name: item.name, firstSeen: now, enabled: item.enabled });
    }
  }
  return [...map.values()];
}

export function seedHealthHistory(now = Date.now()): HealthSample[] {
  const out: HealthSample[] = [];
  for (let i = 23; i >= 0; i--) {
    const ts = now - i * 15 * 60 * 1000;
    const wave = Math.sin(i / 4) * 6;
    out.push({
      ts,
      model: HEALTH_MODEL,
      // Os temporários foram limpos no meio do período.
      health: i > 10 ? 61 : 65,
      cpu: Math.round(22 + Math.abs(wave) * 2),
      ram: Math.round(44 + wave * 0.6),
      disk: 72,
      gpu: Math.round(16 + Math.abs(wave)),
      cpuTemp: Math.round(48 + Math.abs(wave) * 0.4),
    });
  }
  return out;
}
