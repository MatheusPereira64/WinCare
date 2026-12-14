import { useCallback, useEffect, useId, useState, type KeyboardEvent } from "react";
import { Clock, Loader2, Minus, Plus, Power, PowerOff } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  cancelShutdown,
  describeShutdownTime,
  formatCountdown,
  formatDurationMinutes,
  MAX_SHUTDOWN_MIN,
  powerState,
  scheduleShutdown,
  validShutdownMinutes,
} from "@/lib/wincare/power";
import { ChoiceChips } from "./ChoiceChips";
import { Panel, PanelHeader } from "./Panel";

import { t } from "@/lib/i18n";

const PRESETS = [1, 15, 30, 60, 120, 180] as const;

/**
 * Desligar o PC daqui a um tempo escolhido (horas e minutos), com o horário
 * previsto, a contagem regressiva e como cancelar ou trocar. O Windows cumpre
 * o agendamento mesmo com o WinCare fechado.
 */
export function ShutdownScheduler() {
  const [hours, setHours] = useState(1);
  const [minutes, setMinutes] = useState(0);
  const [deadline, setDeadline] = useState<number | null>(null);
  const [busy, setBusy] = useState<"schedule" | "cancel" | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const total = hours * 60 + minutes;
  const valid = validShutdownMinutes(total);
  const active = deadline !== null && deadline > now;

  const sync = useCallback(() => {
    void powerState().then((s) => s.ok && setDeadline(s.deadline));
  }, []);

  // Estado guardado pelo app (o Windows não informa o horário); relido de tempos em tempos.
  useEffect(() => {
    sync();
    const timer = window.setInterval(sync, 30_000);
    window.addEventListener("focus", sync);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", sync);
    };
  }, [sync]);

  // Relógio da prévia e da contagem (1 s com agendamento, 20 s sem).
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), active ? 1000 : 20_000);
    return () => window.clearInterval(timer);
  }, [active]);

  const setTotal = (value: number) => {
    const clamped = Math.max(0, Math.min(MAX_SHUTDOWN_MIN, value));
    setHours(Math.floor(clamped / 60));
    setMinutes(clamped % 60);
  };

  const schedule = async () => {
    if (!valid) return;
    setBusy("schedule");
    try {
      const out = await scheduleShutdown(total);
      if (out.ok && out.deadline) {
        setDeadline(out.deadline);
        setNow(Date.now());
        toast.success(t("Desligamento agendado"), {
          description: t("O PC desliga {when}.", { when: describeShutdownTime(out.deadline) }),
        });
      } else {
        toast.error(t("Não foi possível agendar o desligamento."), { description: out.reason });
      }
    } finally {
      setBusy(null);
    }
  };

  const cancel = async () => {
    setBusy("cancel");
    try {
      const out = await cancelShutdown();
      if (out.ok) {
        setDeadline(null);
        toast.success(t("Desligamento cancelado"));
      } else {
        toast.error(t("Não foi possível cancelar o desligamento."), { description: out.reason });
      }
    } finally {
      setBusy(null);
    }
  };

  const preview = now + total * 60_000;

  return (
    <Panel>
      <PanelHeader
        icon={Power}
        title={t("Desligar o PC")}
        description={t(
          "Escolha em quanto tempo o Windows desliga. Na hora, os programas abertos são fechados: salve o que estiver fazendo.",
        )}
      />

      {active && deadline && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-2xl border border-primary/30 bg-primary/10 px-4 py-3"
        >
          <Clock aria-hidden className="size-5 shrink-0 text-primary" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold">
              {t("O PC desliga {when}", { when: describeShutdownTime(deadline, now) })}
            </p>
            <p className="text-xs text-muted-foreground">
              {t("Faltam")}{" "}
              <span
                className="font-semibold text-foreground tabular-nums"
                data-testid="shutdown-countdown"
              >
                {formatCountdown(deadline - now)}
              </span>
              {" · "}
              {t("Para trocar o horário, escolha outro tempo abaixo.")}
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="rounded-full"
            disabled={busy !== null}
            onClick={() => void cancel()}
          >
            {busy === "cancel" ? <Loader2 className="animate-spin" /> : <PowerOff />}
            {t("Cancelar desligamento")}
          </Button>
        </div>
      )}

      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground">{t("Rápido")}</span>
          <ChoiceChips
            label={t("Tempos prontos")}
            value={PRESETS.includes(total as (typeof PRESETS)[number]) ? total : -1}
            options={PRESETS.map((m) => ({ value: m, label: formatDurationMinutes(m) }))}
            onChange={(m) => setTotal(m)}
          />
        </div>

        <div className="flex flex-wrap items-end gap-x-6 gap-y-4">
          <Stepper
            label={t("Horas")}
            value={hours}
            min={0}
            max={24}
            step={1}
            unit="h"
            onChange={(h) => setTotal(h * 60 + (h >= 24 ? 0 : minutes))}
          />
          <Stepper
            label={t("Minutos")}
            value={minutes}
            min={0}
            max={55}
            step={5}
            unit="min"
            disabled={hours >= 24}
            onChange={(m) => setTotal(hours * 60 + m)}
          />
          <div className="min-w-0 flex-1 basis-56 space-y-2">
            <p className="text-sm" aria-live="polite">
              {valid ? (
                <>
                  {t("Em {duration}, o PC desliga", { duration: formatDurationMinutes(total) })}{" "}
                  <span className="font-semibold">{describeShutdownTime(preview, now)}</span>.
                </>
              ) : (
                <span className="text-muted-foreground">
                  {t("Escolha pelo menos 1 minuto (no máximo 24 horas).")}
                </span>
              )}
            </p>
            <Button
              type="button"
              className="rounded-full"
              disabled={!valid || busy !== null}
              onClick={() => void schedule()}
            >
              {busy === "schedule" ? <Loader2 className="animate-spin" /> : <Clock />}
              {active ? t("Trocar o horário") : t("Agendar desligamento")}
            </Button>
          </div>
        </div>
      </div>
    </Panel>
  );
}

/**
 * Número com − e + (sem campo de texto). O valor também é um "spinbutton":
 * setas sobem e descem, Page Up/Down andam mais, Home/End vão aos limites.
 */
function Stepper({
  label,
  value,
  min,
  max,
  step,
  unit,
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  disabled?: boolean;
  onChange: (value: number) => void;
}) {
  const id = useId();
  // Os minutos andam de 5 em 5, mas um valor solto (ex.: 1 min) volta ao múltiplo.
  const down = () => onChange(Math.max(min, value % step ? value - (value % step) : value - step));
  const up = () => onChange(Math.min(max, value - (value % step) + step));
  const onKeyDown = (e: KeyboardEvent) => {
    const keys: Record<string, () => void> = {
      ArrowUp: up,
      ArrowRight: up,
      ArrowDown: down,
      ArrowLeft: down,
      PageUp: () => onChange(Math.min(max, value + step * 3)),
      PageDown: () => onChange(Math.max(min, value - step * 3)),
      Home: () => onChange(min),
      End: () => onChange(max),
    };
    const action = keys[e.key];
    if (action && !disabled) {
      e.preventDefault();
      action();
    }
  };
  return (
    <div className="space-y-1.5">
      <span id={id} className="block text-xs font-medium text-muted-foreground">
        {label}
      </span>
      <div className="flex items-center gap-1.5">
        <Button
          type="button"
          size="icon"
          variant="outline"
          className="size-9 rounded-full"
          aria-label={t("Menos ({label})", { label })}
          disabled={disabled || value <= min}
          onClick={down}
        >
          <Minus />
        </Button>
        <div
          role="spinbutton"
          tabIndex={disabled ? -1 : 0}
          aria-labelledby={id}
          aria-valuenow={value}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuetext={`${value} ${unit}`}
          aria-disabled={disabled || undefined}
          onKeyDown={onKeyDown}
          className={cn(
            "surface-inset flex h-10 min-w-16 items-baseline justify-center gap-1 rounded-xl px-3 pt-2 text-xl font-semibold tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring",
            disabled && "opacity-50",
          )}
        >
          {String(value).padStart(2, "0")}
          <span className="text-xs font-medium text-muted-foreground">{unit}</span>
        </div>
        <Button
          type="button"
          size="icon"
          variant="outline"
          className="size-9 rounded-full"
          aria-label={t("Mais ({label})", { label })}
          disabled={disabled || value >= max}
          onClick={up}
        >
          <Plus />
        </Button>
      </div>
    </div>
  );
}
