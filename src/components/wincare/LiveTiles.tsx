import type { ComponentType } from "react";
import { Cpu, HardDrive, MemoryStick, Thermometer } from "lucide-react";

import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { formatGb } from "@/lib/wincare/format";
import { TONE_FILL, TONE_TEXT, usageTone, type Tone } from "@/lib/wincare/tone";
import type { SystemInfo } from "@/lib/wincare/types";
import { useLiveSamples } from "@/lib/wincare/useLiveSamples";
import { AreaChart } from "./AreaChart";
import { Panel } from "./Panel";

import { t } from "@/lib/i18n";

const clamp = (v: number) => Math.min(100, Math.max(0, Math.round(v)));

/** "Tranquilo" e não só "22%": a palavra diz se o número é bom. */
function usageWord(tone: Tone) {
  if (tone === "danger") return t("No limite");
  if (tone === "warning") return t("Trabalhando bastante");
  return t("Tranquilo");
}

function heat(celsius: number): { tone: Tone; word: string } {
  if (celsius >= 90) return { tone: "danger", word: t("Muito quente") };
  if (celsius >= 80) return { tone: "warning", word: t("Quente") };
  return { tone: "primary", word: t("Normal") };
}

/** Início: como o PC está agora, com o desenho dos últimos 2 minutos. */
export function LiveTiles({ info, loading }: { info: SystemInfo; loading: boolean }) {
  const samples = useLiveSamples(info, loading);
  const cpu = clamp(info.cpuUsage);
  const memory = clamp(info.memoryUsage);
  const disk = clamp(info.diskUsage);
  const temperature = typeof info.cpuTemperature === "number" ? info.cpuTemperature : null;
  const hot = temperature === null ? null : heat(temperature);

  return (
    <ul
      aria-label={t("Seu PC agora")}
      className={cn(
        "grid gap-4 @md/main:grid-cols-2",
        hot ? "@4xl/main:grid-cols-4" : "@4xl/main:grid-cols-3",
      )}
    >
      <Tile
        icon={Cpu}
        color="text-data-5"
        label={t("Processador")}
        value={`${cpu}%`}
        word={usageWord(usageTone(cpu))}
        tone={usageTone(cpu)}
        loading={loading}
        values={samples.map((s) => s.cpu)}
      />
      <Tile
        icon={MemoryStick}
        color="text-data-2"
        label={t("Memória")}
        value={`${memory}%`}
        word={
          typeof info.memoryUsedGb === "number"
            ? t("{memoryUsedGb} de {memoryTotalGb} GB", {
                memoryUsedGb: formatGb(info.memoryUsedGb),
                memoryTotalGb: info.memoryTotalGb,
              })
            : usageWord(usageTone(memory))
        }
        tone={usageTone(memory)}
        loading={loading}
        values={samples.map((s) => s.memory)}
      />
      <Tile
        icon={HardDrive}
        color="text-data-1"
        label={t("Disco C:")}
        value={t("{n}% usado", { n: disk })}
        word={t("{free} GB livres", {
          free: Math.round(info.diskTotalGb * (1 - info.diskUsage / 100)),
        })}
        tone={usageTone(disk)}
        loading={loading}
        bar={disk}
      />
      {hot && temperature !== null && (
        <Tile
          icon={Thermometer}
          color="text-data-3"
          label={t("Temperatura")}
          value={`${temperature} °C`}
          word={hot.word}
          tone={hot.tone}
          loading={loading}
          values={samples.flatMap((s) => (s.temperature === null ? [] : [s.temperature]))}
        />
      )}
    </ul>
  );
}

function Tile({
  icon: Icon,
  color,
  label,
  value,
  word,
  tone,
  loading,
  values,
  bar,
}: {
  icon: ComponentType<{ className?: string }>;
  color: string;
  label: string;
  value: string;
  word: string;
  tone: Tone;
  loading: boolean;
  values?: number[];
  /** O disco quase não muda em 2 minutos: barra no lugar da linha. */
  bar?: number;
}) {
  return (
    <li>
      <Panel padding="sm" className="h-full gap-3 overflow-hidden">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <span aria-hidden className={color}>
            <Icon className="size-4.5" />
          </span>
          {label}
        </div>
        {loading ? (
          <Skeleton aria-hidden className="h-8 w-20 rounded-lg" />
        ) : (
          <div>
            <p className="text-3xl leading-none font-semibold tracking-tight tabular-nums">
              {value}
            </p>
            <p
              className={cn(
                "mt-1.5 text-sm",
                tone === "primary" ? "text-muted-foreground" : TONE_TEXT[tone],
              )}
            >
              {word}
            </p>
          </div>
        )}
        {bar === undefined ? (
          <AreaChart
            grid={false}
            className="mt-auto h-12"
            series={[
              {
                values: values?.length === 1 ? [values[0], values[0]] : (values ?? []),
                className: color,
              },
            ]}
          />
        ) : (
          <div aria-hidden className="mt-auto flex h-12 items-center">
            <div className="h-3 w-full overflow-hidden rounded-full bg-foreground/10">
              <div
                className={cn(
                  "h-full rounded-full transition-[width] duration-500",
                  tone === "primary" ? "bg-data-1" : TONE_FILL[tone],
                )}
                style={{ width: `${bar}%` }}
              />
            </div>
          </div>
        )}
      </Panel>
    </li>
  );
}
