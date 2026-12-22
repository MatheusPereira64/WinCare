import { useEffect, useState } from "react";
import { History } from "lucide-react";

import { cn } from "@/lib/utils";
import { getNative } from "@/lib/wincare/bridge";
import { Panel, PanelHeader } from "./Panel";

import { intlLocale, t } from "@/lib/i18n";
type BootRecord = {
  ts: number;
  /** Do Windows começar a carregar até o login. */
  logonMs: number;
  /** Do login até os programas de inicialização terminarem de abrir. */
  readyMs: number | null;
};

export type BootTimes = {
  supported: boolean;
  boots: BootRecord[];
  lastChange?: { ts: number; action: string; subject: string | null } | null;
  comparison?: {
    beforeMs: number | null;
    afterMs: number | null;
    beforeCount: number;
    afterCount: number;
  } | null;
};

type BootBridge = { bootTimes?: () => Promise<BootTimes> };
const bridge = () => getNative() as (ReturnType<typeof getNative> & BootBridge) | null;

const DAY = 24 * 60 * 60 * 1000;

/** Dados de exemplo para o navegador (sem o app desktop). */
function demoBootTimes(now = Date.now()): BootTimes {
  const ready = [38, 41, 36, 44, 40, 71, 78, 69, 82, 75];
  const boots = ready.map((s, i) => ({
    ts: now - (i + 0.6) * DAY,
    logonMs: (11 + (i % 3)) * 1000,
    readyMs: s * 1000,
  }));
  const changeTs = now - 5.2 * DAY;
  return {
    supported: true,
    boots,
    lastChange: { ts: changeTs, action: "startup-disable", subject: "Steam" },
    comparison: { beforeMs: 75_000, afterMs: 39_800, beforeCount: 5, afterCount: 5 },
  };
}

/** "38 s" ou "1 min 26 s". */
export function formatDuration(ms: number) {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${total} s`;
  const rest = total % 60;
  return rest ? `${Math.floor(total / 60)} min ${rest} s` : `${total / 60} min`;
}

export const bootTotalMs = (boot: BootRecord) => boot.logonMs + (boot.readyMs ?? 0);

/** Quanto mudou depois da última mudança (negativo = mais rápido); null sem comparação. */
export function bootChangeMs({ comparison }: BootTimes) {
  if (!comparison || comparison.beforeMs === null || comparison.afterMs === null) return null;
  return comparison.afterMs - comparison.beforeMs;
}

const shortDate = (ts: number) =>
  new Date(ts).toLocaleDateString(intlLocale(), { day: "2-digit", month: "2-digit" });

/** undefined: lendo; null: o Windows não informou nenhum tempo. */
export function useBootTimes() {
  const [data, setData] = useState<BootTimes | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    const api = bridge();
    const load = api?.bootTimes
      ? api.bootTimes().catch(() => null)
      : Promise.resolve(api ? null : demoBootTimes());
    void load.then((d) => alive && setData(d?.supported && d.boots.length ? d : null));
    return () => {
      alive = false;
    };
  }, []);
  return data;
}

/** As últimas vezes que o PC ligou, dos registros do Windows, e o efeito da última mudança. */
export function BootTimesPanel({ data }: { data: BootTimes }) {
  const boots = [...data.boots].slice(0, 10).reverse(); // mais antigo à esquerda
  const max = Math.max(...boots.map(bootTotalMs), 1);
  const changeTs = data.lastChange?.ts ?? null;
  const cmp = data.comparison;

  return (
    <Panel data-wincare-boot-times className="animate-content-in">
      <PanelHeader
        icon={History}
        title={t("As últimas vezes que o PC ligou")}
        description={
          bootChangeMs(data) !== null && cmp
            ? t("Em média, {before} antes da sua última mudança e {after} depois.", {
                before: formatDuration(cmp.beforeMs!),
                after: formatDuration(cmp.afterMs!),
              })
            : changeTs
              ? t("Reinicie o PC algumas vezes para ver o efeito da sua última mudança.")
              : t("Tire um programa da lista e reinicie: a diferença aparece aqui.")
        }
      />
      <div>
        <div
          className="flex h-36 items-end gap-2"
          role="img"
          aria-label={t("Tempo para ligar, do mais antigo ao mais recente: {list}", {
            list: boots.map((b) => formatDuration(bootTotalMs(b))).join(", "),
          })}
        >
          {boots.map((b, i) => {
            const isChange =
              changeTs !== null && b.ts > changeTs && (i === 0 || boots[i - 1].ts <= changeTs);
            return (
              <div
                key={b.ts}
                className={cn(
                  "flex h-full flex-1 flex-col items-center justify-end",
                  isChange && "border-l-2 border-dashed border-foreground/40 pl-2",
                )}
                title={`${shortDate(b.ts)}: ${formatDuration(bootTotalMs(b))}`}
              >
                <span className="mb-1 text-[11px] font-medium whitespace-nowrap tabular-nums">
                  {Math.round(bootTotalMs(b) / 1000)} s
                </span>
                <div
                  className="w-full max-w-14 rounded-t-md bg-data-2"
                  style={{ height: `${((b.readyMs ?? 0) / max) * 80}%` }}
                />
                <div
                  className={cn(
                    "mt-0.5 w-full max-w-14 bg-data-1",
                    b.readyMs === null && "rounded-t-md",
                  )}
                  style={{ height: `${(b.logonMs / max) * 80}%` }}
                />
              </div>
            );
          })}
        </div>
        <div
          aria-hidden
          className="mt-1.5 flex gap-2 text-[11px] text-muted-foreground tabular-nums"
        >
          {boots.map((b) => (
            <span key={b.ts} className="flex-1 truncate text-center">
              {shortDate(b.ts)}
            </span>
          ))}
        </div>
        <p className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground">
          <span className="flex items-center gap-2">
            <span aria-hidden className="size-2.5 rounded-[3px] bg-data-1" /> {t("Windows")}
          </span>
          <span className="flex items-center gap-2">
            <span aria-hidden className="size-2.5 rounded-[3px] bg-data-2" />{" "}
            {t("Programas que abrem sozinhos")}
          </span>
          {changeTs !== null && (
            <span className="flex items-center gap-2">
              <span aria-hidden className="h-3.5 border-l-2 border-dashed border-foreground/40" />{" "}
              {t("Sua última mudança")}
            </span>
          )}
        </p>
      </div>
    </Panel>
  );
}
