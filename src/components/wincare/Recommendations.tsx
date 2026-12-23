import { useId, useRef, useState, type ComponentType } from "react";
import { Link } from "@tanstack/react-router";
import {
  BatteryWarning,
  BellOff,
  CircleAlert,
  Cpu,
  ExternalLink,
  HardDrive,
  Lightbulb,
  MemoryStick,
  RefreshCw,
  Rocket,
  RotateCcw,
  ShieldAlert,
  Thermometer,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { isNative, openWindowsTarget } from "@/lib/wincare/bridge";
import {
  SEVERITY_LABEL,
  type Recommendation,
  type RecommendationDismissal,
  type RecommendationSeverity,
} from "@/lib/wincare/recommendations";
import { actions } from "@/lib/wincare/store";
import type { Tone } from "@/lib/wincare/tone";
import { IconChip } from "./IconChip";
import { StatusBadge } from "./StatusBadge";

import { t } from "@/lib/i18n";
const SEVERITY_META: Record<
  RecommendationSeverity,
  { icon: ComponentType<{ className?: string }>; tone: Tone }
> = {
  critical: { icon: CircleAlert, tone: "danger" },
  warning: { icon: TriangleAlert, tone: "warning" },
  tip: { icon: Lightbulb, tone: "primary" },
};

/** O ícone diz do que se trata; a cor e o selo dizem a gravidade. */
function subjectIcon(rec: Recommendation) {
  if (rec.id === "smart" || rec.id.startsWith("disk-")) return HardDrive;
  if (rec.id.startsWith("boot-")) return Rocket;
  switch (rec.id) {
    case "defender":
      return ShieldAlert;
    case "windows-update":
      return RefreshCw;
    case "temp-files":
      return Trash2;
    case "battery-worn":
      return BatteryWarning;
    case "ram-high":
      return MemoryStick;
    case "cpu-load":
      return Cpu;
    case "thermals":
      return Thermometer;
    default:
      return SEVERITY_META[rec.severity].icon;
  }
}

export function RecommendationIcon({ rec, size }: { rec: Recommendation; size?: "sm" | "md" }) {
  return <IconChip icon={subjectIcon(rec)} tone={SEVERITY_META[rec.severity].tone} size={size} />;
}

const DAY_MS = 86_400_000;

/** Leva o foco ao título do card (quando o item focado some da lista). */
export function focusHeading(headingId: string) {
  const heading = document.getElementById(headingId);
  if (!heading) return;
  heading.setAttribute("tabindex", "-1");
  heading.focus({ preventScroll: true });
}

function dismissalLabel(d: RecommendationDismissal, now = Date.now()) {
  if (d.until === null) return t("Ignorada");
  const days = Math.max(1, Math.ceil((d.until - now) / DAY_MS));
  return days === 1 ? t("Volta amanhã") : t("Volta em {days} dias", { days });
}

export function RecommendationItem({
  rec,
  onGone,
}: {
  rec: Recommendation;
  onGone: (nextFocus: HTMLElement | null) => void;
}) {
  const [choosing, setChoosing] = useState(false);
  const itemRef = useRef<HTMLLIElement>(null);
  const snoozeRef = useRef<HTMLButtonElement>(null);
  const optionsId = useId();
  const meta = SEVERITY_META[rec.severity];

  const dismiss = (mode: 1 | 7 | "ignore") => {
    // Foco vai para o próximo item (ou o título do card), não se perde no <body>.
    const next =
      (
        itemRef.current?.nextElementSibling ?? itemRef.current?.previousElementSibling
      )?.querySelector<HTMLElement>("a, button") ?? null;
    if (mode === "ignore") actions.ignoreRecommendation(rec.id);
    else actions.snoozeRecommendation(rec.id, mode);
    toast.success(
      mode === "ignore"
        ? t("“{title}” foi ignorada", { title: rec.title })
        : t("“{title}” adiada por {v}", {
            title: rec.title,
            v: mode === 1 ? t("1 dia") : t("7 dias"),
          }),
      {
        description:
          mode === "ignore" ? t("Restaure quando quiser no fim da lista do Início.") : undefined,
        action: { label: t("Desfazer"), onClick: () => actions.restoreRecommendation(rec.id) },
      },
    );
    requestAnimationFrame(() => onGone(next));
  };

  return (
    <li
      ref={itemRef}
      className="flex flex-wrap items-start gap-x-3 gap-y-2 py-3 first:pt-0 last:pb-0"
    >
      <RecommendationIcon rec={rec} />
      <div className="min-w-0 flex-1 basis-56">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="text-sm font-medium">{rec.title}</p>
          <StatusBadge tone={meta.tone}>{SEVERITY_LABEL[rec.severity]}</StatusBadge>
        </div>
        <p className="mt-0.5 text-sm text-muted-foreground">{rec.detail}</p>
        {choosing && (
          <div
            id={optionsId}
            role="group"
            aria-label={t("Esconder “{title}”", { title: rec.title })}
            className="mt-2 flex flex-wrap items-center gap-1.5"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                setChoosing(false);
                snoozeRef.current?.focus();
              }
            }}
          >
            <span className="text-xs text-muted-foreground">{t("Esconder por:")}</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 rounded-full"
              onClick={() => dismiss(1)}
            >
              {t("1 dia")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 rounded-full"
              onClick={() => dismiss(7)}
            >
              {t("7 dias")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 rounded-full"
              onClick={() => dismiss("ignore")}
            >
              {t("Ignorar")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-8 rounded-full"
              onClick={() => {
                setChoosing(false);
                snoozeRef.current?.focus();
              }}
            >
              {t("Cancelar")}
            </Button>
          </div>
        )}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        <RecommendationActionButton rec={rec} />
        <Button
          ref={snoozeRef}
          type="button"
          size="sm"
          variant="ghost"
          className="rounded-full text-muted-foreground"
          aria-expanded={choosing}
          aria-controls={choosing ? optionsId : undefined}
          aria-label={t("Adiar {title}", { title: rec.title })}
          title={t("Adiar ou ignorar")}
          onClick={() => {
            setChoosing((v) => !v);
            // Abre e já põe o foco na primeira opção.
            if (!choosing)
              requestAnimationFrame(() =>
                document.getElementById(optionsId)?.querySelector("button")?.focus(),
              );
          }}
        >
          <BellOff />
          <span className="sr-only">{t("Adiar")}</span>
        </Button>
      </div>
    </li>
  );
}

export function RecommendationActionButton({ rec }: { rec: Recommendation }) {
  const { label, to, command } = rec.action;
  if (to) {
    return (
      <Button asChild size="sm" variant="secondary" className="rounded-full">
        <Link to={to}>{label}</Link>
      </Button>
    );
  }
  return (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      className="rounded-full"
      onClick={() => {
        if (!command) return;
        if (!isNative()) {
          toast.info(t("Disponível no app desktop"), {
            description: t("No modo demonstração as configurações do Windows não abrem."),
          });
          return;
        }
        void openWindowsTarget(command);
      }}
    >
      <ExternalLink />
      {label}
    </Button>
  );
}

export function HiddenRecommendations({
  items,
}: {
  items: (Recommendation & { dismissal: RecommendationDismissal })[];
}) {
  return (
    <details className="surface-inset group px-4 py-3">
      <summary className="cursor-pointer text-sm font-medium select-none">
        {t("Adiadas e ignoradas ({length})", { length: items.length })}
      </summary>
      <ul className="mt-2 divide-y divide-border/60">
        {items.map((rec) => (
          <li key={rec.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
            <div className="min-w-0 flex-1 basis-48">
              <p className="text-sm">{rec.title}</p>
              <p className="text-xs text-muted-foreground">{dismissalLabel(rec.dismissal)}</p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="rounded-full"
              aria-label={t("Restaurar {title}", { title: rec.title })}
              onClick={() => {
                actions.restoreRecommendation(rec.id);
                toast.success(t("“{title}” voltou para a lista", { title: rec.title }));
              }}
            >
              <RotateCcw /> {t("Restaurar")}
            </Button>
          </li>
        ))}
      </ul>
    </details>
  );
}
