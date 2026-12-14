import { formatDecimal } from "./format";
import type { DiskDrive } from "./types";

/** A partir daqui a unidade aparece em alerta; perto de encher, em vermelho. */
export const DRIVE_WARN_PCT = 80;
export const DRIVE_FULL_PCT = 90;

export interface DriveUsage {
  letter: string;
  model: string;
  type: DiskDrive["type"];
  totalGb: number;
  freeGb: number;
  usedGb: number;
  /** 0–100, com uma casa (a barra usa o valor exato; o texto, arredondado). */
  usedPct: number;
  level: "ok" | "warn" | "full";
}

/** Espaço usado de cada unidade, sem números negativos nem acima de 100%. */
export function driveUsage(disk: DiskDrive): DriveUsage {
  const total = Math.max(0, disk.totalGb);
  const free = Math.min(total, Math.max(0, disk.freeGb));
  const used = total - free;
  const usedPct = total > 0 ? Math.round((used / total) * 1000) / 10 : 0;
  return {
    letter: disk.letter,
    model: disk.model,
    type: disk.type,
    totalGb: total,
    freeGb: free,
    usedGb: used,
    usedPct,
    level: usedPct >= DRIVE_FULL_PCT ? "full" : usedPct >= DRIVE_WARN_PCT ? "warn" : "ok",
  };
}

/** "512 MB", "118,9 GB", "1,86 TB" (GB aqui é 1024³, como o Windows mostra). */
export function formatCapacity(gb: number) {
  if (!Number.isFinite(gb) || gb <= 0) return "0 GB";
  if (gb < 1) return `${Math.max(1, Math.round(gb * 1024))} MB`;
  if (gb >= 1024) return `${formatDecimal(gb / 1024, 2)} TB`;
  return `${formatDecimal(gb, gb >= 100 ? 0 : 1)} GB`;
}
