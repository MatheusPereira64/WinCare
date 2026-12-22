import { useEffect, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Download, Loader2, Package, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { getNative } from "@/lib/wincare/bridge";
import { diskBreakdown, type DiskBreakdown, type DiskCategory } from "@/lib/wincare/explorer";
import { formatAge, formatDecimal } from "@/lib/wincare/format";
import { formatBytes } from "@/lib/wincare/report";
import { invalidateSystemData } from "@/lib/wincare/systemData";
import { usageTone } from "@/lib/wincare/tone";
import { useDiskList } from "@/lib/wincare/useSystem";
import { ChoiceChips } from "./ChoiceChips";
import { ConfirmModal } from "./ConfirmModal";
import { Gauge } from "./Gauge";
import { IconChip } from "./IconChip";
import { Panel } from "./Panel";
import { DATA_FILL, DATA_REST, SegmentBar, type Segment } from "./SegmentBar";

import { t } from "@/lib/i18n";

/**
 * As partes do disco, em ordem fixa (a cor segue a parte). Pastas parecidas
 * andam juntas: seis partes dá para ler, dez não.
 */
const PARTS: { id: string; label: () => string; from: DiskCategory[] }[] = [
  { id: "apps", label: () => t("Programas"), from: ["apps"] },
  { id: "media", label: () => t("Fotos, vídeos e músicas"), from: ["pictures", "videos", "music"] },
  { id: "system", label: () => t("Windows"), from: ["system"] },
  { id: "downloads", label: () => t("Downloads"), from: ["downloads"] },
  {
    id: "documents",
    label: () => t("Documentos e Área de Trabalho"),
    from: ["documents", "desktop"],
  },
  { id: "recycle", label: () => t("Lixeira"), from: ["recycle"] },
];

function toSegments(data: DiskBreakdown): Segment[] {
  const parts = PARTS.map((part, i) => {
    const value = part.from.reduce((n, id) => n + (data.sizes[id] ?? 0), 0);
    return {
      id: part.id,
      label: part.label(),
      value,
      text: formatBytes(value),
      className: DATA_FILL[i] as string,
    };
  });
  const other = data.otherBytes ?? 0;
  return [
    ...parts,
    {
      id: "other",
      label: t("Outros"),
      value: other,
      text: formatBytes(other),
      className: DATA_REST,
    },
  ].filter((s) => s.value > 0);
}

const GB = 1024 ** 3;
const gbText = (bytes: number) => formatDecimal(bytes / GB, bytes >= 100 * GB ? 0 : 1);

const SPACE = {
  primary: {
    tint: "bg-tint-data-2",
    color: "var(--data-2)",
    title: () => t("Ainda há bom espaço"),
  },
  warning: {
    tint: "bg-tint-warning",
    color: "var(--warning)",
    title: () => t("O disco está enchendo"),
  },
  danger: {
    tint: "bg-tint-danger",
    color: "var(--destructive)",
    title: () => t("O disco está quase cheio"),
  },
} as const;

/**
 * Disco: quanto resta, o que ocupa o espaço e onde ganhar mais. Os nomes
 * técnicos (modelo, tipo, SMART) ficam nos cartões abaixo.
 */
export function DiskDashboard() {
  const { disks } = useDiskList();
  const letters = useMemo(
    () => disks.map((d) => d.letter.replace(/[:\\]/g, "").toUpperCase()),
    [disks],
  );
  const [drive, setDrive] = useState("C");
  const [data, setData] = useState<DiskBreakdown | null>(null);
  // false até a 1ª resposta da medição: rosca e lista em esqueleto.
  const [loaded, setLoaded] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const [emptying, setEmptying] = useState(false);

  useEffect(() => {
    if (letters.length && !letters.includes(drive)) setDrive(letters[0]);
  }, [letters, drive]);

  // Consulta e, enquanto mede, atualiza a cada 1,5 s (as fatias vão aparecendo).
  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    const tick = async (force: boolean) => {
      const out = await diskBreakdown(drive, force).catch(() => null);
      if (!alive) return;
      setLoaded(true);
      if (!out) return;
      setData(out.ok ? out : null);
      if (out.ok && out.state === "running")
        timer = window.setTimeout(() => void tick(false), 1500);
    };
    void tick(refresh > 0);
    return () => {
      alive = false;
      if (timer) window.clearTimeout(timer);
    };
  }, [drive, refresh]);

  const segments = useMemo(() => (data ? toSegments(data) : []), [data]);

  const emptyRecycle = async () => {
    setConfirm(false);
    setEmptying(true);
    try {
      const native = getNative();
      const out = native
        ? await native.clearDiskFolder("recycle")
        : { ok: true, freedBytes: data?.sizes.recycle };
      if (out.ok) {
        toast.success(t("Lixeira esvaziada."), {
          description: out.freedBytes
            ? t("{size} liberados.", { size: formatBytes(out.freedBytes) })
            : undefined,
        });
        invalidateSystemData();
        setRefresh((n) => n + 1);
      } else toast.error(t("Não foi possível esvaziar a Lixeira."), { description: out.reason });
    } finally {
      setEmptying(false);
    }
  };

  const running = data?.state === "running";
  // Sem nenhuma parte ainda (1ª resposta ou medição em andamento): esqueleto.
  const measuring = !loaded || (running && segments.length === 0);
  const recycleBytes = data?.sizes.recycle ?? 0;
  const downloadBytes = data?.sizes.downloads ?? 0;
  const appBytes = data?.sizes.apps ?? 0;
  const usedPct = data ? Math.round((data.usedBytes / Math.max(1, data.totalBytes)) * 100) : 0;
  const tone = usageTone(usedPct);
  const space = SPACE[tone === "warning" || tone === "danger" ? tone : "primary"];
  // Só com todas as pastas medidas dá para dizer qual ocupa mais.
  const biggest =
    running && !data?.at
      ? null
      : segments
          .filter((s) => s.id !== "other")
          .reduce<Segment | null>((max, s) => (!max || s.value > max.value ? s : max), null);

  return (
    <div className="space-y-4" data-wincare-disk>
      <Panel
        className={cn(
          "bg-none transition-colors duration-500 @2xl/main:p-8",
          data ? space.tint : "bg-card",
        )}
      >
        <div className="flex flex-col items-center gap-x-12 gap-y-6 @2xl/main:flex-row">
          {data ? (
            <Gauge
              value={usedPct}
              color={space.color}
              main={`${gbText(data.freeBytes)} GB`}
              detail={t("livres de {total} GB", { total: gbText(data.totalBytes) })}
              label={t("{gbText} GB livres de {gbText2} GB", {
                gbText: gbText(data.freeBytes),
                gbText2: gbText(data.totalBytes),
              })}
            />
          ) : loaded ? null : (
            <Skeleton aria-hidden className="h-30 w-56 rounded-t-full" />
          )}
          <div className="w-full min-w-0 flex-1 space-y-4">
            <div>
              <h2 className="text-2xl font-semibold tracking-tight text-balance @xl/main:text-3xl">
                {data
                  ? space.title()
                  : loaded
                    ? t("Não deu para medir este disco")
                    : t("Medindo o disco…")}
              </h2>
              {biggest && (
                <p className="mt-1.5 text-base text-muted-foreground">
                  {t("O que mais ocupa: {part}, com {size}.", {
                    part: biggest.label,
                    size: biggest.text,
                  })}
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {letters.length > 1 && (
                <ChoiceChips
                  label={t("Unidade")}
                  value={drive}
                  options={letters.map((l) => ({ value: l, label: `${l}:` }))}
                  onChange={(next) => {
                    // Os números são da outra unidade: some com eles até medir esta.
                    setData(null);
                    setLoaded(false);
                    setDrive(next);
                  }}
                />
              )}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="rounded-full"
                disabled={running}
                onClick={() => setRefresh((n) => n + 1)}
              >
                {running ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                {running ? t("Medindo…") : t("Medir de novo")}
              </Button>
            </div>
          </div>
        </div>
      </Panel>

      <Panel>
        <h2 className="text-lg font-semibold tracking-tight">{t("O que ocupa o seu disco")}</h2>
        {measuring ? (
          <div aria-hidden className="space-y-3">
            <Skeleton className="h-6 w-full rounded-lg" />
            <Skeleton delay={90} className="h-4 w-2/3 rounded-md" />
          </div>
        ) : segments.length ? (
          <SegmentBar
            label={t("O que ocupa a unidade")}
            segments={segments}
            total={data?.totalBytes}
          />
        ) : (
          <p className="text-sm text-muted-foreground">{t("Sem dados ainda.")}</p>
        )}
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {running
            ? t("Medindo pastas ({done} de {total})… {v}", {
                done: data?.progress?.done ?? 0,
                total: data?.progress?.total ?? 9,
                v: data?.at
                  ? t("Números da medição anterior enquanto isso.")
                  : t("Unidades com muitos jogos podem levar alguns minutos."),
              })
            : data?.at
              ? t("Medido {at}. O espaço vazio da barra é o que está livre.", {
                  at: formatAge(data.at),
                })
              : ""}
        </p>
      </Panel>

      {(recycleBytes > 0 || downloadBytes > 0 || appBytes > 0) && (
        <Panel>
          <h2 className="text-lg font-semibold tracking-tight">{t("Onde ganhar espaço")}</h2>
          <ul className="divide-y divide-border/60">
            {recycleBytes > 0 && (
              <GainRow
                icon={Trash2}
                color="bg-data-6/15 text-data-6"
                title={t("Lixeira")}
                size={formatBytes(recycleBytes)}
                hint={t("Arquivos que você já apagou")}
                action={
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    className="rounded-full"
                    disabled={emptying}
                    onClick={() => setConfirm(true)}
                  >
                    {emptying && <Loader2 className="animate-spin" />}
                    {t("Esvaziar Lixeira")}
                  </Button>
                }
              />
            )}
            {downloadBytes > 0 && (
              <GainRow
                icon={Download}
                color="bg-data-4/15 text-data-4"
                title={t("Downloads")}
                size={formatBytes(downloadBytes)}
                hint={t("Veja os antigos e escolha o que apagar")}
                action={
                  <Button asChild size="sm" variant="secondary" className="rounded-full">
                    <Link to="/limpeza">{t("Escolher")}</Link>
                  </Button>
                }
              />
            )}
            {appBytes > 0 && (
              <GainRow
                icon={Package}
                color="bg-data-1/15 text-data-1"
                title={t("Programas")}
                size={formatBytes(appBytes)}
                hint={t("Desinstale os que você não usa")}
                action={
                  <Button asChild size="sm" variant="secondary" className="rounded-full">
                    <Link to="/programas">{t("Ver programas")}</Link>
                  </Button>
                }
              />
            )}
          </ul>
        </Panel>
      )}

      <ConfirmModal
        open={confirm}
        title={t("Esvaziar a Lixeira?")}
        confirmLabel={t("Esvaziar")}
        destructive
        onConfirm={() => void emptyRecycle()}
        onCancel={() => setConfirm(false)}
      >
        <p className="text-sm text-muted-foreground">
          {t(
            "{recycleBytes} na Lixeira serão apagados de vez. Depois disso não dá para restaurar esses arquivos.",
            { recycleBytes: formatBytes(recycleBytes) },
          )}
        </p>
      </ConfirmModal>
    </div>
  );
}

function GainRow({
  icon,
  color,
  title,
  size,
  hint,
  action,
}: {
  icon: ComponentType<{ className?: string }>;
  color: string;
  title: string;
  size: string;
  hint: string;
  action: ReactNode;
}) {
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0">
      <IconChip icon={icon} className={color} />
      <div className="min-w-0 flex-1 basis-48">
        <p className="font-medium">
          {title} <span className="ml-1 tabular-nums">{size}</span>
        </p>
        <p className="text-sm text-muted-foreground">{hint}</p>
      </div>
      {action}
    </li>
  );
}
