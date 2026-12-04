/**
 * O que é cada processo do Windows que costuma aparecer no topo da lista —
 * em português e sem jargão. Usado na lista de processos e no assistente do
 * Windows Update.
 */
import { t } from "@/lib/i18n";

const HINTS: Record<string, string> = {
  get tiworker() {
    return t("Windows Update instalando atualizações");
  },
  get trustedinstaller() {
    return t("Windows Update instalando componentes");
  },
  get mousocoreworker() {
    return t("Windows Update procurando e baixando atualizações");
  },
  get usoclient() {
    return t("Windows Update");
  },
  get wuauclt() {
    return t("Windows Update");
  },
  get msmpeng() {
    return t("Antivírus do Windows (Defender) verificando arquivos");
  },
  get mpdefendercoreservice() {
    return t("Antivírus do Windows (Defender)");
  },
  get searchindexer() {
    return t("Indexação da busca do Windows");
  },
  get searchprotocolhost() {
    return t("Indexação da busca do Windows");
  },
  get compattelrunner() {
    return t("Telemetria de compatibilidade do Windows");
  },
  get dwm() {
    return t("Desenho das janelas e efeitos visuais");
  },
  get explorer() {
    return t("Explorador e barra de tarefas");
  },
  get svchost() {
    return t("Serviços do Windows");
  },
  get "system interrupts"() {
    return t("Interrupções de hardware (drivers)");
  },
  get memcompression() {
    return t("Compressão de memória do Windows");
  },
  get audiodg() {
    return t("Áudio do Windows");
  },
  get wmiprvse() {
    return t("Consultas de sistema (WMI)");
  },
  get onedrive() {
    return t("Sincronização do OneDrive");
  },
  get wincare() {
    return t("Este app");
  },
};

export function processHint(name: string): string | null {
  const key = name.toLowerCase().replace(/\.exe$/, "");
  return HINTS[key] ?? null;
}

/** Processos que indicam o Windows Update trabalhando. */
const WINDOWS_UPDATE_PROCESSES = ["tiworker", "trustedinstaller", "mousocoreworker"];

export const isWindowsUpdateProcess = (name: string) =>
  WINDOWS_UPDATE_PROCESSES.includes(name.toLowerCase().replace(/\.exe$/, ""));
