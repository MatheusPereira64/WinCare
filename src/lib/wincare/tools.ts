import type { Tool, ToolCategory } from "./types";

import { t } from "@/lib/i18n";
export const TOOLS: Tool[] = [
  // ---------------- Reparo ----------------
  {
    id: "restore-point",
    get name() {
      return t("Criar ponto de restauração");
    },
    get description() {
      return t(
        "Salva o estado atual do Windows para você poder voltar atrás. O Windows permite um ponto a cada 24 horas.",
      );
    },
    command: "Checkpoint-Computer",
    commandPreview: "Checkpoint-Computer -RestorePointType MODIFY_SETTINGS",
    nativeAction: "restore-point",
    category: "repair",
    risk: "safe",
    requiresAdmin: true,
    estimate: 60000,
    timeoutMs: 300000,
  },
  {
    id: "rstrui",
    get name() {
      return t("Restaurar o sistema");
    },
    get description() {
      return t("Abre o assistente do Windows para voltar a um ponto de restauração.");
    },
    command: "rstrui",
    category: "repair",
    risk: "warning",
    launcher: true,
    estimate: 1200,
  },
  {
    id: "system-protection",
    get name() {
      return t("Proteção do Sistema");
    },
    get description() {
      return t("Ativa ou desativa os pontos de restauração por unidade.");
    },
    command: "SystemPropertiesProtection",
    category: "repair",
    risk: "safe",
    launcher: true,
    estimate: 1200,
  },
  {
    id: "sfc",
    get name() {
      return t("Consertar arquivos do Windows");
    },
    get description() {
      return t(
        "Confere os arquivos do Windows e troca os danificados por cópias boas. Leva de 10 a 30 minutos.",
      );
    },
    command: "sfc /scannow",
    category: "repair",
    risk: "safe",
    requiresAdmin: true,
    estimate: 900000,
    timeoutMs: 1_800_000,
  },
  {
    id: "dism-check",
    get name() {
      return t("Ver se o Windows está danificado");
    },
    get description() {
      return t("Resposta rápida, em cerca de um minuto. Só olha, não altera nada.");
    },
    command: "DISM /Online /Cleanup-Image /CheckHealth",
    category: "repair",
    risk: "safe",
    requiresAdmin: true,
    estimate: 60000,
    timeoutMs: 1_800_000,
  },
  {
    id: "dism-scan",
    get name() {
      return t("Procurar danos no Windows inteiro");
    },
    get description() {
      return t("Busca mais completa, de vários minutos. Só olha, não altera nada.");
    },
    command: "DISM /Online /Cleanup-Image /ScanHealth",
    category: "repair",
    risk: "safe",
    requiresAdmin: true,
    estimate: 600000,
    timeoutMs: 1_800_000,
  },
  {
    id: "dism-restore",
    get name() {
      return t("Reparar o Windows pela internet");
    },
    get description() {
      return t(
        "Baixa da Microsoft as partes danificadas do Windows e troca. Leva de 15 a 30 minutos.",
      );
    },
    command: "DISM /Online /Cleanup-Image /RestoreHealth",
    category: "repair",
    risk: "warning",
    requiresAdmin: true,
    requiresConfirmation: true,
    restorePoint: true,
    estimate: 1_200_000,
    timeoutMs: 1_800_000,
  },
  {
    id: "chkdsk",
    get name() {
      return t("Procurar erros no disco");
    },
    get description() {
      return t("Confere o disco C: sem alterar nada. Pode demorar em discos grandes.");
    },
    command: "chkdsk C:",
    category: "repair",
    risk: "safe",
    estimate: 300000,
    timeoutMs: 1_800_000,
  },
  {
    id: "chkdsk-fix",
    get name() {
      return t("Corrigir erros no disco");
    },
    get description() {
      return t("Conserta os erros do disco C:. Normalmente roda ao reiniciar o computador.");
    },
    command: "chkdsk C: /f",
    category: "repair",
    risk: "advanced",
    requiresAdmin: true,
    requiresConfirmation: true,
    restorePoint: true,
    estimate: 120000,
    timeoutMs: 1_800_000,
  },
  {
    id: "wu-cache",
    get name() {
      return t("Destravar o Windows Update");
    },
    get description() {
      return t(
        "Apaga downloads presos das atualizações e religa o serviço. Depois, procure atualizações de novo.",
      );
    },
    command:
      'net stop wuauserv && net stop bits && rd /s /q "%windir%\\SoftwareDistribution" && rd /s /q "%windir%\\System32\\catroot2" && net start wuauserv && net start bits',
    category: "repair",
    risk: "warning",
    requiresAdmin: true,
    requiresConfirmation: true,
    estimate: 15000,
  },

  // ---------------- Limpeza ----------------
  {
    id: "temp",
    get name() {
      return t("Limpar arquivos temporários");
    },
    get description() {
      return t(
        "Remove temporários com mais de 24 horas. Arquivos recentes ou em uso são mantidos.",
      );
    },
    command:
      "powershell -NoProfile -ExecutionPolicy Bypass -Command \"$dirs = @($env:TEMP, (Join-Path $env:WINDIR 'Temp')); function Measure-Temp { ($dirs | ForEach-Object { Get-ChildItem -LiteralPath $_ -Recurse -Force -File -ErrorAction SilentlyContinue } | Measure-Object -Property Length -Sum).Sum }; $before = Measure-Temp; $dirs | ForEach-Object { Get-ChildItem -LiteralPath $_ -Force -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue }; $after = Measure-Temp; Write-Output ('Temporarios limpos: ' + [math]::Round(($before - $after) / 1MB, 1) + ' MB liberados.')\"",
    commandPreview: "powershell … remove o conteúdo de %TEMP% e %WINDIR%\\Temp",
    category: "cleanup",
    risk: "safe",
    requiresConfirmation: true,
    estimate: 9000,
    timeoutMs: 180000,
  },
  {
    id: "prefetch",
    get name() {
      return t("Limpar Prefetch");
    },
    get description() {
      return t(
        "Apaga os arquivos de pré-carregamento. O Windows recria conforme você usa os programas.",
      );
    },
    command:
      "powershell -NoProfile -ExecutionPolicy Bypass -Command \"Get-ChildItem -LiteralPath (Join-Path $env:WINDIR 'Prefetch') -Force -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue; Write-Output 'Prefetch limpo.'\"",
    commandPreview: "powershell … remove o conteúdo de %WINDIR%\\Prefetch",
    category: "cleanup",
    risk: "warning",
    requiresAdmin: true,
    requiresConfirmation: true,
    estimate: 5000,
  },
  {
    id: "icon-cache",
    get name() {
      return t("Consertar ícones e miniaturas");
    },
    get description() {
      return t(
        "Refaz as imagens quebradas das pastas e da área de trabalho. A barra de tarefas some por alguns segundos.",
      );
    },
    command:
      "powershell -NoProfile -ExecutionPolicy Bypass -Command \"Stop-Process -Name explorer -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 1; Get-ChildItem -LiteralPath (Join-Path $env:LOCALAPPDATA 'Microsoft\\Windows\\Explorer') -Filter *.db -Force -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue; Start-Process explorer; Write-Output 'Cache de icones recriado.'\"",
    commandPreview: "powershell … reinicia o Explorer e recria o cache de ícones",
    category: "cleanup",
    risk: "warning",
    requiresConfirmation: true,
    estimate: 6000,
  },
  {
    id: "cleanmgr",
    get name() {
      return t("Abrir Limpeza de Disco");
    },
    get description() {
      return t("Abre a ferramenta nativa cleanmgr para escolher o que remover.");
    },
    command: "cleanmgr",
    category: "cleanup",
    risk: "safe",
    launcher: true,
    estimate: 1500,
  },

  // ---------------- Sistema ----------------
  {
    id: "devmgmt",
    get name() {
      return t("Gerenciador de Dispositivos");
    },
    get description() {
      return t("Drivers e hardware instalados.");
    },
    command: "devmgmt.msc",
    category: "system",
    risk: "safe",
    launcher: true,
    estimate: 1200,
  },
  {
    id: "diskmgmt",
    get name() {
      return t("Gerenciamento de Disco");
    },
    get description() {
      return t("Partições, volumes e letras de unidade.");
    },
    command: "diskmgmt.msc",
    category: "system",
    risk: "warning",
    launcher: true,
    estimate: 1200,
  },
  {
    id: "services",
    get name() {
      return t("Serviços");
    },
    get description() {
      return t("Serviços do Windows e seu tipo de inicialização.");
    },
    command: "services.msc",
    category: "system",
    risk: "warning",
    launcher: true,
    estimate: 1200,
  },
  {
    id: "regedit",
    get name() {
      return t("Editor de Registro");
    },
    get description() {
      return t("Alterações incorretas aqui podem impedir o Windows de iniciar.");
    },
    command: "regedit",
    category: "system",
    risk: "advanced",
    requiresConfirmation: true,
    launcher: true,
    estimate: 1200,
  },
  {
    id: "eventvwr",
    get name() {
      return t("Visualizador de Eventos");
    },
    get description() {
      return t("Logs de erros, avisos e travamentos do sistema.");
    },
    command: "eventvwr",
    category: "system",
    risk: "safe",
    launcher: true,
    estimate: 1200,
  },
  {
    id: "taskmgr",
    get name() {
      return t("Gerenciador de Tarefas");
    },
    get description() {
      return t("Processos, desempenho e programas de inicialização.");
    },
    command: "taskmgr",
    category: "system",
    risk: "safe",
    launcher: true,
    estimate: 1000,
  },
  {
    id: "control",
    get name() {
      return t("Painel de Controle");
    },
    get description() {
      return t("Painel de Controle clássico do Windows.");
    },
    command: "control",
    category: "system",
    risk: "safe",
    launcher: true,
    estimate: 1000,
  },
  {
    id: "ms-settings",
    get name() {
      return t("Configurações");
    },
    get description() {
      return t("Aplicativo Configurações do Windows 11.");
    },
    command: "start ms-settings:",
    category: "system",
    risk: "safe",
    launcher: true,
    estimate: 1000,
  },
  {
    id: "shutdown-1",
    get name() {
      return t("Desligar em 1 minuto");
    },
    get description() {
      return t("Agenda o desligamento do Windows em 60 segundos (shutdown /s /t 60).");
    },
    command: "shutdown /s /t 60",
    category: "system",
    risk: "advanced",
    requiresConfirmation: true,
    estimate: 2000,
  },
  {
    id: "shutdown-5",
    get name() {
      return t("Desligar em 5 minutos");
    },
    get description() {
      return t("Agenda o desligamento do Windows em 5 minutos (shutdown /s /t 300).");
    },
    command: "shutdown /s /t 300",
    category: "system",
    risk: "advanced",
    requiresConfirmation: true,
    estimate: 2000,
  },
  {
    id: "shutdown-15",
    get name() {
      return t("Desligar em 15 minutos");
    },
    get description() {
      return t("Agenda o desligamento do Windows em 15 minutos (shutdown /s /t 900).");
    },
    command: "shutdown /s /t 900",
    category: "system",
    risk: "advanced",
    requiresConfirmation: true,
    estimate: 2000,
  },
  {
    id: "shutdown-60",
    get name() {
      return t("Desligar em 1 hora");
    },
    get description() {
      return t("Agenda o desligamento do Windows em 60 minutos (shutdown /s /t 3600).");
    },
    command: "shutdown /s /t 3600",
    category: "system",
    risk: "advanced",
    requiresConfirmation: true,
    estimate: 2000,
  },
  {
    id: "shutdown-abort",
    get name() {
      return t("Cancelar desligamento");
    },
    get description() {
      return t("Cancela um desligamento ou reinício já agendado (shutdown /a).");
    },
    command: "shutdown /a",
    category: "system",
    risk: "safe",
    estimate: 1500,
  },

  // ---------------- Disco / integridade ----------------
  {
    id: "smart",
    get name() {
      return t("Ver se os discos têm defeito");
    },
    get description() {
      return t("Pergunta a cada disco se ele encontrou problemas em si mesmo.");
    },
    command:
      "powershell -NoProfile -ExecutionPolicy Bypass -Command \"Get-CimInstance Win32_DiskDrive | Select-Object Model, Status, @{N='SizeGB';E={[math]::Round($_.Size / 1GB)}} | Format-Table -AutoSize | Out-String -Width 120\"",
    commandPreview: "Get-CimInstance Win32_DiskDrive",
    category: "disk",
    risk: "safe",
    estimate: 5000,
  },
  {
    id: "disk-space",
    get name() {
      return t("Espaço livre por unidade");
    },
    get description() {
      return t("Lista as unidades com espaço livre e total.");
    },
    command:
      "powershell -NoProfile -ExecutionPolicy Bypass -Command \"Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID, @{N='LivreGB';E={[math]::Round($_.FreeSpace / 1GB, 1)}}, @{N='TotalGB';E={[math]::Round($_.Size / 1GB, 1)}} | Format-Table -AutoSize | Out-String -Width 120\"",
    commandPreview: "Get-CimInstance Win32_LogicalDisk",
    category: "disk",
    risk: "safe",
    estimate: 4000,
  },
  {
    id: "optimize-drives",
    get name() {
      return t("Otimizar unidades");
    },
    get description() {
      return t(
        "Roda a otimização do Windows em todas as unidades: TRIM nos SSDs e desfragmentação nos HDs. Pode levar alguns minutos.",
      );
    },
    command: "defrag /C /O /U /V",
    commandPreview: "defrag /C /O (todas as unidades)",
    category: "disk",
    risk: "safe",
    requiresAdmin: true,
    estimate: 180000,
    timeoutMs: 1_800_000,
  },

  // ---------------- Redes ----------------
  // Destinos fixos (sem campo de host livre — no Electron, input nativo travava a UI).
  {
    id: "ping-google",
    get name() {
      return t("Testar a conexão com a internet");
    },
    get description() {
      return t("Mostra se a internet responde e quanto demora.");
    },
    command: "ping -n 4 -w 2000 8.8.8.8",
    category: "network",
    risk: "safe",
    estimate: 9000,
    timeoutMs: 15000,
  },
  {
    id: "ping-cloudflare",
    get name() {
      return t("Testar a conexão por outro servidor");
    },
    get description() {
      return t("Confirma se a falha é da sua internet ou só do primeiro servidor.");
    },
    command: "ping -n 4 -w 2000 1.1.1.1",
    category: "network",
    risk: "safe",
    estimate: 9000,
    timeoutMs: 15000,
  },
  {
    id: "dns-google",
    get name() {
      return t("Testar se os sites são encontrados");
    },
    get description() {
      return t("Útil quando a internet funciona, mas os sites não abrem.");
    },
    command: "nslookup google.com",
    category: "network",
    risk: "safe",
    estimate: 4000,
    timeoutMs: 10000,
  },
  {
    id: "dns-cloudflare",
    get name() {
      return t("Testar se outro site é encontrado");
    },
    get description() {
      return t("Repete o teste anterior com outro endereço.");
    },
    command: "nslookup cloudflare.com",
    category: "network",
    risk: "safe",
    estimate: 4000,
    timeoutMs: 10000,
  },
  {
    id: "tracert-google",
    get name() {
      return t("Ver o caminho até um site");
    },
    get description() {
      return t("Mostra por onde a conexão passa e onde ela para. Leva cerca de 30 segundos.");
    },
    command: "tracert -h 12 -w 1500 -d google.com",
    category: "network",
    risk: "safe",
    estimate: 35000,
    timeoutMs: 90000,
  },
  {
    id: "ipconfig-all",
    get name() {
      return t("Ver os dados de rede deste PC");
    },
    get description() {
      return t("Endereços e adaptadores, úteis para passar ao suporte da internet.");
    },
    command: "ipconfig /all",
    category: "network",
    risk: "safe",
    estimate: 4000,
    timeoutMs: 15000,
  },
  {
    id: "flushdns",
    get name() {
      return t("Esquecer endereços antigos de sites");
    },
    get description() {
      return t("Resolve quando um site abre no celular e não neste PC. Rápido e sem risco.");
    },
    command: "ipconfig /flushdns",
    category: "network",
    risk: "safe",
    estimate: 3000,
  },
  {
    id: "renew-ip",
    get name() {
      return t("Reconectar ao roteador");
    },
    get description() {
      return t("Pede um endereço novo ao roteador. A internet cai por alguns segundos.");
    },
    command: "ipconfig /release && ipconfig /renew",
    category: "network",
    risk: "warning",
    requiresConfirmation: true,
    estimate: 12000,
    timeoutMs: 90000,
  },
  {
    id: "winsock",
    get name() {
      return t("Restaurar as conexões dos programas");
    },
    get description() {
      return t("Volta ao padrão a forma como os programas usam a rede. Reinicie o PC depois.");
    },
    command: "netsh winsock reset",
    category: "network",
    risk: "warning",
    requiresAdmin: true,
    requiresConfirmation: true,
    restorePoint: true,
    estimate: 5000,
  },
  {
    id: "tcpip",
    get name() {
      return t("Restaurar a rede do Windows");
    },
    get description() {
      return t(
        "Último recurso: volta a rede ao padrão, inclusive endereço fixo. Reinicie o PC depois.",
      );
    },
    command: "netsh int ip reset",
    category: "network",
    risk: "advanced",
    requiresAdmin: true,
    requiresConfirmation: true,
    restorePoint: true,
    estimate: 6000,
  },
  {
    id: "speedtest",
    get name() {
      return t("Medir a velocidade da internet");
    },
    get description() {
      return t("Baixa um arquivo pequeno e estima a velocidade de download.");
    },
    command:
      "powershell -NoProfile -ExecutionPolicy Bypass -Command \"$ErrorActionPreference='Stop'; $sw=[Diagnostics.Stopwatch]::StartNew(); Invoke-WebRequest -Uri 'https://speed.cloudflare.com/__down?bytes=1048576' -UseBasicParsing | Out-Null; $sw.Stop(); $s=$sw.Elapsed.TotalSeconds; $mb=[math]::Round(8/$s,1); Write-Output ('Download: ' + $mb + ' Mbps em ' + [math]::Round($s,1) + 's')\"",
    commandPreview: "powershell … download de teste Cloudflare (1 MB)",
    category: "network",
    risk: "safe",
    estimate: 15000,
    timeoutMs: 45000,
  },
  {
    id: "wifi-profiles",
    get name() {
      return t("Ver redes Wi‑Fi salvas");
    },
    get description() {
      return t("Lista as redes que este PC já conhece. Não mostra senhas.");
    },
    command: "netsh wlan show profiles",
    category: "network",
    risk: "safe",
    estimate: 4000,
    timeoutMs: 15000,
  },
  {
    id: "wifi-interfaces",
    get name() {
      return t("Ver o sinal do Wi‑Fi");
    },
    get description() {
      return t("Mostra a rede conectada, a força do sinal e o canal.");
    },
    command: "netsh wlan show interfaces",
    category: "network",
    risk: "safe",
    estimate: 4000,
    timeoutMs: 15000,
  },
];

/** Agrupamento visual de cada página; o que não estiver listado cai em "Outras". */
/** Ferramentas que a tela já mostra num card próprio: ficam fora da lista "Outras". */
export const SHOWN_ELSEWHERE = new Set([
  "speedtest", // a tela Internet já mede no topo
  "temp", // está na lista da Limpeza, com tamanho e confirmação
  "shutdown-1",
  "shutdown-5",
  "shutdown-15",
  "shutdown-60",
  "shutdown-abort",
]);

export const TOOL_GROUPS: Partial<
  Record<
    ToolCategory,
    { label: string; hint?: string; ids: string[]; compact?: boolean; advanced?: boolean }[]
  >
> = {
  repair: [
    {
      get label() {
        return t("O Windows trava ou mostra erros");
      },
      get hint() {
        return t("Tente nesta ordem.");
      },
      ids: ["dism-check", "sfc", "dism-restore"],
    },
    {
      get label() {
        return t("O Windows não atualiza");
      },
      ids: ["wu-cache"],
    },
    {
      get label() {
        return t("O disco pode estar com erro");
      },
      get hint() {
        return t("Procure primeiro. Corrija só se aparecer algum erro.");
      },
      ids: ["chkdsk", "chkdsk-fix"],
    },
    {
      get label() {
        return t("Quero poder voltar atrás");
      },
      get hint() {
        return t("Crie um ponto antes de mudanças grandes e volte atrás se algo der errado.");
      },
      compact: true,
      ids: ["restore-point", "rstrui", "system-protection"],
    },
    {
      get label() {
        return t("Avançado");
      },
      advanced: true,
      ids: ["dism-scan"],
    },
  ],
  cleanup: [
    {
      get label() {
        return t("Outras limpezas");
      },
      ids: ["icon-cache", "cleanmgr"],
    },
    {
      get label() {
        return t("Avançado");
      },
      get hint() {
        return t(
          "Raramente ajuda: o Windows refaz esses arquivos e os programas abrem mais devagar até lá.",
        );
      },
      advanced: true,
      ids: ["prefetch"],
    },
  ],
  system: [
    // Energia: o desligamento agendado tem card próprio (ShutdownScheduler), com
    // tempo escolhido, contagem e cancelar; os atalhos shutdown-* seguem no catálogo
    // (busca, favoritos) mas não aparecem de novo na tela (ver SHOWN_ELSEWHERE).
    {
      get label() {
        return t("Avançado: atalhos do Windows");
      },
      get hint() {
        return t("Abrem programas do próprio Windows, para quem já sabe usá-los.");
      },
      compact: true,
      advanced: true,
      ids: [
        "devmgmt",
        "diskmgmt",
        "services",
        "taskmgr",
        "eventvwr",
        "regedit",
        "control",
        "ms-settings",
      ],
    },
  ],
  network: [
    {
      get label() {
        return t("A internet está lenta ou cai");
      },
      get hint() {
        return t("Só testam: não alteram nada.");
      },
      ids: ["ping-google", "tracert-google"],
    },
    {
      get label() {
        return t("A internet parou de funcionar");
      },
      get hint() {
        return t("Tente nesta ordem e teste a internet depois de cada um.");
      },
      ids: ["flushdns", "renew-ip", "winsock", "tcpip"],
    },
    {
      get label() {
        return t("O Wi‑Fi está ruim");
      },
      ids: ["wifi-interfaces", "wifi-profiles"],
    },
    {
      get label() {
        return t("Avançado: outros testes");
      },
      get hint() {
        return t("Úteis quando o suporte da internet pedir.");
      },
      advanced: true,
      ids: ["ping-cloudflare", "dns-google", "dns-cloudflare", "ipconfig-all"],
    },
  ],
};

export const FULL_CHECK_IDS = ["sfc", "dism-check", "dism-scan", "dism-restore", "chkdsk"];

export const getTool = (id: string) => TOOLS.find((t) => t.id === id);

export function getCommandPreview(tool: Tool) {
  return tool.commandPreview ?? tool.command;
}

/** Substitui o último token do comando quando a ferramenta aceita um parâmetro (host, minutos…). */
export function resolveCommand(tool: Tool, target?: string): string {
  const raw = target?.trim();
  if (!raw || !tool.input) return tool.command;

  const factor = tool.input.toCommandFactor ?? 1;
  const n = Number(raw.replace(",", "."));
  const value =
    Number.isFinite(n) && factor !== 1 ? String(Math.max(0, Math.round(n * factor))) : raw;

  return tool.command.replace(/[^ ]+$/, value);
}

export const RISK_LABEL: Record<string, string> = {
  get safe() {
    return t("Seguro");
  },
  get warning() {
    return t("Atenção");
  },
  get advanced() {
    return t("Avançado");
  },
};
