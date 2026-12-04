/*
 * Dispositivos com problema: os que o Gerenciador de Dispositivos mostra com o
 * triângulo amarelo. Lê o código de erro do Windows (ConfigManagerErrorCode do
 * Win32_PnPEntity, sem administrador) e explica em português o que ele quer
 * dizer e o que fazer. Só lê: os botões da tela abrem o Gerenciador de
 * Dispositivos e o Windows Update.
 *
 * Os textos seguem a lista oficial "Códigos de erro do Gerenciador de
 * Dispositivos" da Microsoft. describeDevices é puro e testado em
 * electron/tests/features.test.cjs.
 */
const { psFileJson } = require("./powershell.cjs");

const { intlLocale, t } = require("./i18n.cjs");
/*
 * Present = $false: dispositivo lembrado pelo Windows mas desconectado (pendrive
 * de ontem) — não é problema. Name vazio é comum em dispositivo sem driver.
 */
const SCRIPT = `
$ErrorActionPreference = 'Stop'
@(Get-CimInstance Win32_PnPEntity -Filter "ConfigManagerErrorCode <> 0" | ForEach-Object {
  [pscustomobject]@{
    id = [string]$_.PNPDeviceID
    name = [string]$_.Name
    description = [string]$_.Description
    cls = [string]$_.PNPClass
    manufacturer = [string]$_.Manufacturer
    code = [int]$_.ConfigManagerErrorCode
    present = $_.Present
  }
}) | ConvertTo-Json -Compress -Depth 3
`;

/**
 * O que fazer, por tipo de solução (a tela mostra o botão certo):
 * driver → Windows Update (atualizações opcionais) / site do fabricante;
 * restart → reiniciar; hardware → conexão, BIOS; manager → Gerenciador de Dispositivos.
 */
const FIX_TEXT = {
  get driver() {
    return t(
      "Procure um driver novo em Windows Update → Opções avançadas → Atualizações opcionais ou no site do fabricante.",
    );
  },
  get reinstall() {
    return t(
      "No Gerenciador de Dispositivos, clique com o botão direito no dispositivo → Desinstalar dispositivo e reinicie o PC: o Windows instala de novo.",
    );
  },
  get restart() {
    return t("Reinicie o PC.");
  },
  get reconnect() {
    return t(
      "Se for um aparelho externo (USB, Bluetooth), desconecte e conecte de novo. Se continuar, atualize o driver.",
    );
  },
  get firmware() {
    return t("Atualize o BIOS/UEFI pelo site do fabricante do PC ou da placa-mãe.");
  },
  get resources() {
    return t(
      "Abra o dispositivo no Gerenciador de Dispositivos (aba Recursos) ou atualize o BIOS/UEFI; outro dispositivo pode estar usando os mesmos recursos.",
    );
  },
  get enable() {
    return t(
      "Se quiser usar, clique com o botão direito no Gerenciador de Dispositivos → Habilitar dispositivo.",
    );
  },
};

/**
 * Código do Windows → { reason, fix, level }. level: "error" (não funciona),
 * "warning" (resolve reiniciando), "info" (escolha do usuário).
 */
const CODES = {
  1: {
    get reason() {
      return t("O dispositivo não está configurado corretamente.");
    },
    fix: "driver",
  },
  3: {
    get reason() {
      return t("O driver pode estar corrompido, ou o PC ficou sem memória ao carregá-lo.");
    },
    fix: "reinstall",
  },
  9: {
    get reason() {
      return t("O firmware do PC informou recursos inválidos para o dispositivo.");
    },
    fix: "firmware",
  },
  10: {
    get reason() {
      return t("O dispositivo não conseguiu iniciar.");
    },
    fix: "driver",
  },
  12: {
    get reason() {
      return t("Não há recursos livres suficientes para o dispositivo.");
    },
    fix: "resources",
  },
  14: {
    get reason() {
      return t("O dispositivo só volta a funcionar depois de reiniciar o PC.");
    },
    fix: "restart",
    level: "warning",
  },
  16: {
    get reason() {
      return t("O Windows não identificou todos os recursos que o dispositivo usa.");
    },
    fix: "resources",
  },
  18: {
    get reason() {
      return t("Os drivers do dispositivo precisam ser reinstalados.");
    },
    fix: "reinstall",
  },
  19: {
    get reason() {
      return t("As informações do dispositivo no Registro estão incompletas ou danificadas.");
    },
    fix: "reinstall",
  },
  21: {
    get reason() {
      return t("O Windows está removendo o dispositivo.");
    },
    fix: "restart",
    level: "warning",
  },
  22: {
    get reason() {
      return t("O dispositivo está desativado.");
    },
    fix: "enable",
    level: "info",
  },
  24: {
    get reason() {
      return t("O dispositivo não está presente, não funciona direito ou faltam drivers.");
    },
    fix: "reconnect",
  },
  28: {
    get reason() {
      return t("Os drivers do dispositivo não estão instalados.");
    },
    fix: "driver",
  },
  29: {
    get reason() {
      return t(
        "O firmware do PC não deu ao dispositivo os recursos de que ele precisa (pode estar desligado no BIOS/UEFI).",
      );
    },
    fix: "firmware",
  },
  31: {
    get reason() {
      return t("O Windows não conseguiu carregar os drivers do dispositivo.");
    },
    fix: "driver",
  },
  32: {
    get reason() {
      return t("O serviço do driver do dispositivo está desativado.");
    },
    fix: "reinstall",
  },
  33: {
    get reason() {
      return t("O Windows não consegue determinar quais recursos o dispositivo precisa.");
    },
    fix: "resources",
  },
  34: {
    get reason() {
      return t("O Windows não consegue determinar as configurações do dispositivo.");
    },
    fix: "resources",
  },
  35: {
    get reason() {
      return t("O firmware do PC não tem as informações do dispositivo.");
    },
    fix: "firmware",
  },
  36: {
    get reason() {
      return t("O dispositivo pede uma interrupção configurada de outro jeito.");
    },
    fix: "firmware",
  },
  37: {
    get reason() {
      return t("O Windows não conseguiu iniciar o driver do dispositivo.");
    },
    fix: "reinstall",
  },
  38: {
    get reason() {
      return t("Uma cópia anterior do driver ainda está na memória.");
    },
    fix: "restart",
    level: "warning",
  },
  39: {
    get reason() {
      return t("O driver está corrompido ou faltando.");
    },
    fix: "reinstall",
  },
  40: {
    get reason() {
      return t("Faltam informações do driver no Registro.");
    },
    fix: "reinstall",
  },
  41: {
    get reason() {
      return t("O driver carregou, mas o Windows não encontrou o aparelho.");
    },
    fix: "reconnect",
  },
  42: {
    get reason() {
      return t("O Windows encontrou um dispositivo duplicado.");
    },
    fix: "restart",
    level: "warning",
  },
  43: {
    get reason() {
      return t("O Windows parou o dispositivo porque ele informou problemas.");
    },
    fix: "reconnect",
  },
  44: {
    get reason() {
      return t("Um programa ou serviço desligou o dispositivo.");
    },
    fix: "restart",
    level: "warning",
  },
  46: {
    get reason() {
      return t("O Windows está desligando e não consegue acessar o dispositivo.");
    },
    fix: "restart",
    level: "warning",
  },
  47: {
    get reason() {
      return t("O dispositivo foi preparado para remoção segura.");
    },
    fix: "reconnect",
    level: "warning",
  },
  48: {
    get reason() {
      return t("O Windows bloqueou o driver porque ele tem problemas conhecidos.");
    },
    fix: "driver",
  },
  49: {
    get reason() {
      return t("O Registro do sistema passou do tamanho máximo e novos dispositivos não iniciam.");
    },
    fix: "restart",
  },
  50: {
    get reason() {
      return t("O Windows não conseguiu aplicar todas as configurações do dispositivo.");
    },
    fix: "driver",
  },
  51: {
    get reason() {
      return t("O dispositivo está esperando outro dispositivo iniciar.");
    },
    fix: "restart",
    level: "warning",
  },
  52: {
    get reason() {
      return t("O Windows não conseguiu verificar a assinatura digital do driver.");
    },
    fix: "driver",
  },
  53: {
    get reason() {
      return t("O dispositivo está reservado para o depurador do Windows.");
    },
    fix: "restart",
  },
  54: {
    get reason() {
      return t("O dispositivo falhou e está sendo reiniciado.");
    },
    fix: "restart",
    level: "warning",
  },
  56: {
    get reason() {
      return t("O Windows ainda está configurando o dispositivo.");
    },
    fix: "restart",
    level: "warning",
  },
};

/** Categoria do Windows (PNPClass) em português. */
const CLASS_NAME = {
  get audioendpoint() {
    return t("Som");
  },
  get media() {
    return t("Som e vídeo");
  },
  get battery() {
    return t("Bateria");
  },
  get biometric() {
    return t("Biometria");
  },
  bluetooth: "Bluetooth",
  get camera() {
    return t("Câmera");
  },
  get cdrom() {
    return t("Unidade de CD/DVD");
  },
  get computer() {
    return t("Computador");
  },
  get diskdrive() {
    return t("Disco");
  },
  get display() {
    return t("Placa de vídeo");
  },
  firmware: "Firmware",
  get hdc() {
    return t("Controlador de disco");
  },
  get scsiadapter() {
    return t("Controlador de disco");
  },
  get hidclass() {
    return t("Dispositivo de entrada");
  },
  get image() {
    return t("Câmera ou scanner");
  },
  get keyboard() {
    return t("Teclado");
  },
  monitor: "Monitor",
  mouse: "Mouse",
  get net() {
    return t("Rede");
  },
  get ports() {
    return t("Portas (COM e LPT)");
  },
  get printer() {
    return t("Impressora");
  },
  get printqueue() {
    return t("Impressora");
  },
  get processor() {
    return t("Processador");
  },
  get securitydevices() {
    return t("Segurança (TPM)");
  },
  sensor: "Sensor",
  get smartcardreader() {
    return t("Leitor de cartão");
  },
  get softwaredevice() {
    return t("Dispositivo de software");
  },
  get softwarecomponent() {
    return t("Componente de software");
  },
  get system() {
    return t("Dispositivo do sistema");
  },
  usb: "USB",
  usbdevice: "USB",
  get wpd() {
    return t("Dispositivo portátil");
  },
  volume: "Volume",
};

const LEVEL_RANK = { error: 0, warning: 1, info: 2 };

/**
 * Lista pronta para a tela: desconectados saem; o resto com motivo e o que
 * fazer em português, os que não funcionam primeiro.
 */
function describeDevices(raw) {
  const list = (Array.isArray(raw) ? raw : raw ? [raw] : []).filter(
    (d) => d && typeof d === "object",
  );
  return list
    .filter((d) => d.present !== false && Number(d.code) !== 45)
    .map((d) => {
      const code = Number(d.code) || 0;
      const known = CODES[code];
      const fix = known?.fix || "reinstall";
      const cls = String(d.cls || "").trim();
      return {
        id: String(d.id || ""),
        name: String(d.name || d.description || "").trim() || t("Dispositivo desconhecido"),
        category: CLASS_NAME[cls.toLowerCase()] || (cls ? cls : t("Sem categoria")),
        manufacturer: String(d.manufacturer || "").trim() || null,
        code,
        level: known?.level || "error",
        reason: known?.reason || t("O Windows informou um problema com este dispositivo."),
        fix,
        advice: FIX_TEXT[fix],
      };
    })
    .sort(
      (a, b) =>
        LEVEL_RANK[a.level] - LEVEL_RANK[b.level] ||
        a.category.localeCompare(b.category, intlLocale()) ||
        a.name.localeCompare(b.name, intlLocale()),
    );
}

async function problemDevices() {
  if (process.platform !== "win32") return { ok: false, reason: "not-windows", items: [] };
  try {
    return { ok: true, at: Date.now(), items: describeDevices(await psFileJson(SCRIPT, 30000)) };
  } catch {
    return { ok: false, reason: "read-failed", items: [] };
  }
}

module.exports = { CODES, describeDevices, problemDevices };
