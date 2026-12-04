/*
 * Saúde dos discos físicos.
 * - Sem admin: Get-PhysicalDisk (status geral do Windows) + letras de cada disco.
 * - Com admin (botão "Ver detalhes"): contadores SMART do Windows
 *   (Get-StorageReliabilityCounter: temperatura, desgaste, horas ligado,
 *   erros) e o aviso de falha prevista (MSStorageDriver_FailurePredictStatus).
 * - Cards por unidade (wincare:disks): modelo, tipo e status de cada letra pelo
 *   mesmo mapeamento letra → número do disco (Get-Partition), nunca pela ordem
 *   das listas (com vários discos, a ordem das letras não é a dos discos).
 * A avaliação (assessDisk) e o mapeamento (drivesForLetters) são puros e
 * testados em electron/tests/features.test.cjs.
 */
const { psAdminJson, psFileJson } = require("./powershell.cjs");

const { intlLocale, t } = require("./i18n.cjs");
/** Letras de cada disco, pela partição: $letters["<número do disco>"] = @("C:", ...). */
const LETTERS_SCRIPT = `
$letters = @{}
try {
  Get-Partition -ErrorAction Stop | Where-Object { $_.DriveLetter } | ForEach-Object {
    $k = [string]$_.DiskNumber
    if (-not $letters.ContainsKey($k)) { $letters[$k] = @() }
    $letters[$k] += "$($_.DriveLetter):"
  }
} catch {}
`;

const BASIC_SCRIPT = `${LETTERS_SCRIPT}
@(Get-PhysicalDisk | ForEach-Object {
  [pscustomobject]@{
    id = [string]$_.DeviceId
    model = [string]$_.FriendlyName
    media = [string]$_.MediaType
    bus = [string]$_.BusType
    health = [string]$_.HealthStatus
    operational = @($_.OperationalStatus | ForEach-Object { [string]$_ }) -join ', '
    sizeBytes = [double]$_.Size
    letters = @($letters[[string]$_.DeviceId])
  }
}) | ConvertTo-Json -Compress -Depth 3
`;

const DETAIL_SCRIPT = `
$counters = @(Get-PhysicalDisk | ForEach-Object {
  $d = $_
  try {
    $r = $d | Get-StorageReliabilityCounter -ErrorAction Stop
    [pscustomobject]@{
      id = [string]$d.DeviceId
      temperature = $r.Temperature
      temperatureMax = $r.TemperatureMax
      wear = $r.Wear
      powerOnHours = $r.PowerOnHours
      readErrors = $r.ReadErrorsUncorrected
      writeErrors = $r.WriteErrorsUncorrected
      startStops = $r.StartStopCycleCount
    }
  } catch { [pscustomobject]@{ id = [string]$d.DeviceId } }
})
$predict = 0
try {
  $predict = @(Get-CimInstance -Namespace root\\wmi -ClassName MSStorageDriver_FailurePredictStatus -ErrorAction Stop |
    Where-Object { $_.PredictFailure }).Count
} catch {}
[pscustomobject]@{ ok = $true; counters = $counters; predictFailures = $predict } | ConvertTo-Json -Compress -Depth 4
`;

const asList = (v) => (Array.isArray(v) ? v : v ? [v] : []);
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Último resultado com detalhes (fica até o app fechar: pedir UAC uma vez só). */
let lastDetail = null;

function normalizeBasic(raw) {
  return asList(raw).map((d) => {
    const media =
      /ssd/i.test(d.media) || /nvme/i.test(d.bus) ? "SSD" : /hdd/i.test(d.media) ? "HDD" : null;
    return {
      id: String(d.id ?? ""),
      model: String(d.model || t("Disco")).trim(),
      media,
      bus: d.bus ? String(d.bus) : null,
      health: String(d.health || "Unknown"),
      operational: d.operational ? String(d.operational) : null,
      sizeBytes: num(d.sizeBytes) ?? 0,
      letters: asList(d.letters)
        .map(String)
        .filter((l) => /^[A-Z]:$/.test(l)),
    };
  });
}

/*
 * Discos para os cards por unidade. Win32_DiskDrive lista todos os discos
 * (inclusive os que o Get-PhysicalDisk não mostra, como alguns RAID) e o
 * Index dele é o mesmo número do disco do Get-Partition e o DeviceId do
 * Get-PhysicalDisk, de onde vem o tipo (SSD/HDD) quando o Windows sabe.
 */
const DRIVES_SCRIPT = `${LETTERS_SCRIPT}
$media = @{}
try {
  Get-PhysicalDisk -ErrorAction Stop | ForEach-Object {
    $media[[string]$_.DeviceId] = [pscustomobject]@{ media = [string]$_.MediaType; bus = [string]$_.BusType }
  }
} catch {}
@(Get-CimInstance Win32_DiskDrive -ErrorAction Stop | ForEach-Object {
  $k = [string]$_.Index
  [pscustomobject]@{
    id = $k
    model = [string]$_.Model
    status = [string]$_.Status
    media = [string]$media[$k].media
    bus = [string]$media[$k].bus
    letters = @($letters[$k])
  }
}) | ConvertTo-Json -Compress -Depth 3
`;

const cleanLetters = (v) =>
  asList(v)
    .map((l) => String(l).toUpperCase())
    .filter((l) => /^[A-Z]:$/.test(l));

function normalizeDrives(raw) {
  return asList(raw)
    .filter((d) => d && typeof d === "object")
    .map((d) => ({
      id: String(d.id ?? ""),
      model: String(d.model || "").trim(),
      status: String(d.status || "").trim(),
      media: String(d.media || ""),
      bus: String(d.bus || ""),
      letters: cleanLetters(d.letters),
    }));
}

/**
 * SSD/HDD pelo Windows (MediaType/BusType); sem isso, "SSD"/"NVMe" no nome do
 * modelo. Fora isso, não chuta (pendrive e disco virtual não são HDD).
 */
function driveType(drive) {
  if (/ssd/i.test(drive.media) || /nvme/i.test(drive.bus)) return "SSD";
  if (/hdd/i.test(drive.media)) return "HDD";
  if (/ssd|nvme/i.test(drive.model)) return "SSD";
  return null;
}

/**
 * Modelo, tipo e status de cada letra, pelo disco que contém a partição dela.
 * Letra sem disco conhecido (rede, disco virtual, leitura falhou) fica sem
 * modelo e sem status: nunca herda os dados de outro disco.
 * `smart`: status do Win32_DiskDrive ("OK", "Pred Fail"…) ou null se não lido.
 */
function drivesForLetters(letters, drives) {
  const list = normalizeDrives(drives);
  return letters.map((raw) => {
    const letter = `${String(raw).replace(/[:\\]/g, "").toUpperCase()}:`;
    const drive = list.find((d) => d.letters.includes(letter));
    if (!drive)
      return { letter, model: t("Unidade {letter}", { letter }), type: null, smart: null };
    const status = /^unknown$/i.test(drive.status) ? "" : drive.status;
    return {
      letter,
      model: drive.model || t("Unidade {letter}", { letter }),
      type: driveType(drive),
      smart: status || null,
    };
  });
}

/** Uma leitura por vez: Disco, Dashboard e bandeja pedem juntos ao abrir. */
let drivesInFlight = null;

function readDrives() {
  if (process.platform !== "win32") return Promise.resolve([]);
  if (!drivesInFlight) {
    drivesInFlight = psFileJson(DRIVES_SCRIPT, 30000)
      .then(normalizeDrives)
      .catch(() => [])
      .finally(() => {
        drivesInFlight = null;
      });
  }
  return drivesInFlight;
}

function mergeDetail(disks, detail) {
  if (!detail?.ok) return disks;
  const byId = new Map(asList(detail.counters).map((c) => [String(c.id), c]));
  return disks.map((d) => {
    const c = byId.get(d.id);
    if (!c) return d;
    return {
      ...d,
      smart: {
        temperature: num(c.temperature) || null, // 0 = sem sensor
        temperatureMax: num(c.temperatureMax) || null,
        wear: num(c.wear),
        powerOnHours: num(c.powerOnHours),
        readErrors: num(c.readErrors),
        writeErrors: num(c.writeErrors),
      },
    };
  });
}

/**
 * Avalia um disco: { level: "good" | "warn" | "bad" | "unknown", notes: [] }.
 * `predictFailure`: o Windows avisou que algum disco vai falhar.
 */
function assessDisk(disk, { predictFailure = false } = {}) {
  const notes = [];
  let level = "good";
  const raise = (to, note) => {
    const rank = { good: 0, unknown: 0, warn: 1, bad: 2 };
    if (rank[to] > rank[level]) level = to;
    notes.push({ level: to, text: note });
  };
  const health = String(disk.health || "").toLowerCase();
  if (health === "unhealthy") {
    raise("bad", t("O Windows marcou este disco como com defeito. Faça backup agora."));
  } else if (health === "warning") {
    raise("warn", t("O Windows encontrou problemas neste disco. Faça backup e acompanhe."));
  } else if (health !== "healthy") {
    level = "unknown";
  }
  if (predictFailure) {
    raise("bad", t("O autodiagnóstico (SMART) prevê falha em um disco. Faça backup agora."));
  }
  const s = disk.smart;
  if (s) {
    if (disk.media !== "HDD" && s.wear !== null && s.wear !== undefined) {
      if (s.wear >= 90)
        raise("bad", t("SSD com {wear}% da vida útil usada. Planeje a troca.", { wear: s.wear }));
      else if (s.wear >= 70)
        raise("warn", t("SSD com {wear}% da vida útil usada.", { wear: s.wear }));
    }
    if (s.temperature) {
      const hot = disk.media === "HDD" ? 55 : 70;
      if (s.temperature >= hot) {
        raise(
          "warn",
          t("Temperatura alta ({temperature} °C). Verifique a ventilação do PC.", {
            temperature: s.temperature,
          }),
        );
      }
    }
    const errors = (s.readErrors || 0) + (s.writeErrors || 0);
    if (errors > 0) {
      raise(
        errors >= 10 ? "bad" : "warn",
        `${errors.toLocaleString(intlLocale())} ${errors === 1 ? t("erro de leitura/gravação não corrigido") : t("erros de leitura/gravação não corrigidos")}.`,
      );
    }
    if (disk.media === "HDD" && s.powerOnHours >= 40000) {
      raise("warn", t("HD com mais de 40 mil horas ligado: já é um disco antigo."));
    }
  }
  return { level, notes };
}

async function diskHealth({ details = false } = {}) {
  if (process.platform !== "win32") return { ok: false, reason: "not-windows", disks: [] };
  let disks = [];
  try {
    disks = normalizeBasic(await psFileJson(BASIC_SCRIPT, 30000));
  } catch {
    return { ok: false, reason: "read-failed", disks: [] };
  }
  if (details) {
    const detail = await psAdminJson(DETAIL_SCRIPT, 60000).catch(() => null);
    if (detail?.ok) lastDetail = detail;
    else {
      // Mantém o que já tinha e diz o motivo: UAC recusado ou leitura que falhou
      // (script elevado sem saída, tempo esgotado) — antes o botão só não fazia nada.
      const out = withAssessment(mergeDetail(disks, lastDetail));
      return detail?.reason === "cancelled"
        ? { ...out, cancelled: true }
        : { ...out, detailsFailed: true };
    }
  }
  return withAssessment(mergeDetail(disks, lastDetail));
}

/**
 * Só o status que o próprio Windows dá a cada disco (Get-PhysicalDisk), sem
 * administrador e sem os contadores SMART: é o que o alerta em segundo plano
 * vigia. null quando a leitura falha ou não lista nenhum disco (não dá para
 * afirmar nada).
 */
async function readBasicHealth() {
  if (process.platform !== "win32") return null;
  const disks = normalizeBasic(await psFileJson(BASIC_SCRIPT, 30000));
  if (!disks.length) return null;
  return {
    disks: disks.map((d) => ({
      id: d.id,
      model: d.model,
      letters: d.letters,
      health: d.health,
      level: assessDisk(d).level,
    })),
  };
}

function withAssessment(disks) {
  const predictFailure = (lastDetail?.predictFailures || 0) > 0;
  return {
    ok: true,
    hasDetails: !!lastDetail,
    predictFailure,
    disks: disks.map((d) => ({ ...d, assessment: assessDisk(d, { predictFailure }) })),
  };
}

module.exports = {
  assessDisk,
  diskHealth,
  drivesForLetters,
  mergeDetail,
  normalizeBasic,
  readBasicHealth,
  readDrives,
};
