/**
 * Números na interface seguem o pt-BR: vírgula decimal ("15,4 GB"), ponto de
 * milhar ("6.214 arquivos"). Use estas funções em vez de `toFixed`.
 */
import { intlLocale, t, tn } from "@/lib/i18n";

export function formatDecimal(value: number, digits = 1) {
  if (!Number.isFinite(value)) return "—";
  return value.toLocaleString(intlLocale(), {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

/** Gigabytes com uma casa ("15,4"), sem a unidade. */
export const formatGb = (value: number) => formatDecimal(value, 1);

const DAY_MS = 24 * 60 * 60 * 1000;

/** "hoje", "há 3 dias", "há 5 meses", "há 2 anos" — para datas de arquivos e de uso. */
export function formatAge(timestamp: number, now = Date.now()) {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "—";
  const days = Math.floor((now - timestamp) / DAY_MS);
  if (days <= 0) return t("hoje");
  if (days === 1) return t("ontem");
  if (days < 30) return t("há {days} dias", { days });
  const months = Math.floor(days / 30.44);
  if (months < 12) return t("há {period}", { period: tn(months, "{n} mês", "{n} meses") });
  const years = Math.floor(days / 365.25);
  return t("há {period}", { period: tn(years, "{n} ano", "{n} anos") });
}

/** Velocidade de rede: "850 KB/s", "12,4 MB/s". */
export function formatRate(bytesPerSecond: number | null | undefined) {
  if (bytesPerSecond === null || bytesPerSecond === undefined || !Number.isFinite(bytesPerSecond)) {
    return "—";
  }
  if (bytesPerSecond >= 1024 ** 2) return `${formatDecimal(bytesPerSecond / 1024 ** 2, 1)} MB/s`;
  if (bytesPerSecond >= 1024) return `${Math.round(bytesPerSecond / 1024)} KB/s`;
  return `${Math.round(bytesPerSecond)} B/s`;
}
