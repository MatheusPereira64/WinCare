import { useEffect, useState, type ComponentType } from "react";
import { Link } from "@tanstack/react-router";
import { CircleAlert, Cpu, HardDrive, MemoryStick } from "lucide-react";

import { cn } from "@/lib/utils";
import { getNative, isNative } from "@/lib/wincare/bridge";
import { formatGb } from "@/lib/wincare/format";
import { TONE_FILL, TONE_TEXT, usageTone } from "@/lib/wincare/tone";
import { isSystemInfoLoading, useLatestSystemInfo } from "@/lib/wincare/useSystem";

import { t } from "@/lib/i18n";

const clamp = (v: number) => Math.min(100, Math.max(0, Math.round(v)));

/** Rodapé de todas as telas: memória, processador e disco agora. */
export function StatusBar() {
  const info = useLatestSystemInfo();
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    void getNative()?.getAppVersion?.().then(setVersion);
  }, []);
  const loading = isSystemInfoLoading(info);
  const memory = clamp(info.memoryUsage);
  const cpu = clamp(info.cpuUsage);
  const disk = clamp(info.diskUsage);
  const busy = [
    { percent: memory, text: t("Memória quase cheia") },
    { percent: cpu, text: t("Processador no limite") },
    { percent: disk, text: t("Disco quase cheio") },
  ].find((item) => usageTone(item.percent) === "danger");

  return (
    <footer
      aria-label={t("Seu PC agora")}
      data-wincare-status-bar
      className="@container/status flex h-9 shrink-0 items-center gap-1 border-t border-border/50 bg-sidebar px-2 text-xs sm:px-3"
    >
      <span className="hidden shrink-0 px-2 text-muted-foreground @3xl/status:inline">
        {isNative() ? `WinCare ${version ? `v${version}` : ""}` : t("Modo demonstração")}
      </span>
      {loading ? (
        <span className="px-2 text-muted-foreground">{t("Lendo o seu PC…")}</span>
      ) : (
        <>
          <Meter
            to="/monitoramento"
            icon={MemoryStick}
            color="bg-data-2"
            label={t("Memória")}
            percent={memory}
            value={
              typeof info.memoryUsedGb === "number"
                ? t("{memoryUsedGb} de {memoryTotalGb} GB", {
                    memoryUsedGb: formatGb(info.memoryUsedGb),
                    memoryTotalGb: info.memoryTotalGb,
                  })
                : `${memory}%`
            }
          />
          <Meter
            to="/monitoramento"
            icon={Cpu}
            color="bg-data-5"
            label={t("Processador")}
            percent={cpu}
            value={`${cpu}%`}
          />
          <Meter
            to="/disco"
            icon={HardDrive}
            color="bg-data-1"
            label={t("Disco C:")}
            percent={disk}
            value={t("{free} GB livres", {
              free: Math.round(info.diskTotalGb * (1 - info.diskUsage / 100)),
            })}
          />
          {busy && (
            <p
              className={cn(
                "ml-auto hidden items-center gap-1.5 px-2 font-medium whitespace-nowrap @2xl/status:flex",
                TONE_TEXT.danger,
              )}
            >
              <CircleAlert aria-hidden className="size-3.5" />
              {busy.text}
            </p>
          )}
        </>
      )}
    </footer>
  );
}

function Meter({
  to,
  icon: Icon,
  color,
  label,
  value,
  percent,
}: {
  to: string;
  icon: ComponentType<{ className?: string }>;
  color: string;
  label: string;
  value: string;
  percent: number;
}) {
  const tone = usageTone(percent);
  return (
    <Link
      to={to}
      title={t("{label}: {percent}% em uso", { label, percent })}
      className="flex h-7 items-center gap-2 rounded-md px-2 whitespace-nowrap text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
    >
      <span aria-hidden className="@xl/status:hidden">
        <Icon className="size-3.5" />
      </span>
      <span className="sr-only @xl/status:not-sr-only">{label}</span>
      <span className="font-medium text-foreground tabular-nums">{value}</span>
      <span
        aria-hidden
        className="hidden h-1.5 w-14 overflow-hidden rounded-full bg-foreground/10 @4xl/status:block"
      >
        <span
          className={cn(
            "block h-full rounded-full transition-[width] duration-500",
            tone === "primary" ? color : TONE_FILL[tone],
          )}
          style={{ width: `${percent}%` }}
        />
      </span>
    </Link>
  );
}
