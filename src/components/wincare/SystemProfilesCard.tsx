import { useEffect, useId, useRef, useState } from "react";
import { Battery, Briefcase, Gamepad2, Gauge, Loader2, Scale } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { getNative, isNative, type PowerPlanInfo } from "@/lib/wincare/bridge";
import { PROFILE_META, type ProfileId } from "@/lib/wincare/intelligence";
import { intelActions, useIntel } from "@/lib/wincare/intelligenceStore";

import { unlockUi } from "@/lib/wincare/unlockUi";
import { Panel, PanelHeader } from "./Panel";

import { t } from "@/lib/i18n";
const ICONS: Record<ProfileId, typeof Gamepad2> = {
  balanced: Scale,
  gaming: Gamepad2,
  work: Briefcase,
  battery: Battery,
};

/** Plano do Windows de cada perfil (os mesmos GUIDs de src-tauri/src/system.rs). */
const PLAN: Record<ProfileId, string> = {
  balanced: "381b4222-f694-41f0-9685-ff5bb260df2e",
  work: "381b4222-f694-41f0-9685-ff5bb260df2e",
  gaming: "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c",
  battery: "a1841308-3541-4fab-bc81-f71556f20b4a",
};

/** O perfil do plano em uso: o último escolhido aqui, se o plano ainda for o dele. */
function profileOf(guid: string | undefined, saved: ProfileId): ProfileId | null {
  const plan = guid?.toLowerCase();
  if (!plan) return null;
  if (PLAN[saved] === plan) return saved;
  return (Object.keys(PLAN) as ProfileId[]).find((id) => PLAN[id] === plan) ?? null;
}

export function SystemProfilesCard() {
  const saved = useIntel((s) => s.profile);
  /** Plano em uso no Windows. undefined: ainda lendo. */
  const [plan, setPlan] = useState<PowerPlanInfo | null | undefined>(undefined);
  const profile = isNative() ? profileOf(plan?.guid, saved) : saved;

  useEffect(() => {
    void getNative()
      ?.powerPlan?.({ action: "list" })
      .then((out) => setPlan(out.active))
      .catch(() => setPlan(null));
  }, []);

  const [busy, setBusy] = useState<ProfileId | null>(null);
  const [pending, setPending] = useState<ProfileId | null>(null);
  const [armed, setArmed] = useState(false);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const questionId = useId();
  const baseId = useId();

  // A confirmação aparece abaixo dos botões: leva o foco até ela (teclado/Narrador).
  useEffect(() => {
    if (pending) confirmRef.current?.focus();
  }, [pending]);

  const cancel = () => {
    setPending(null);
    triggerRef.current?.focus();
  };

  useEffect(() => {
    unlockUi();
    const arm = window.setTimeout(() => setArmed(true), 350);
    const u = window.setTimeout(unlockUi, 200);
    return () => {
      window.clearTimeout(arm);
      window.clearTimeout(u);
    };
  }, []);

  const apply = async (id: ProfileId) => {
    setPending(null);
    setBusy(id);
    try {
      const native = getNative();
      if (native?.powerPlan) {
        const out = await native.powerPlan({ action: "set", profile: id });
        if (!out.ok) {
          toast.error(t("Não foi possível mudar o plano de energia."), { description: out.reason });
          return;
        }
        setPlan(out.active);
        toast.success(t("{title} ativado", { title: PROFILE_META[id].title }), {
          description: out.active
            ? t("Windows: {name}", { name: out.active.name })
            : PROFILE_META[id].planHint,
        });
      } else {
        toast.success(t("{title} ativado (demonstração)", { title: PROFILE_META[id].title }));
      }
      intelActions.setProfile(id);
    } catch (err) {
      toast.error(t("Não foi possível aplicar o perfil."), {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(null);
      unlockUi();
    }
  };

  return (
    <Panel className="@container">
      <PanelHeader
        icon={Gauge}
        title={t("Perfil de energia")}
        description={
          plan && !profile
            ? t("Agora o Windows usa o plano “{name}”.", { name: plan.name })
            : t("Mais desempenho ou mais economia.")
        }
      />
      <div className="grid gap-3 @lg:grid-cols-2">
        {(Object.keys(PROFILE_META) as ProfileId[]).map((id) => {
          const meta = PROFILE_META[id];
          const Icon = ICONS[id];
          const active = profile === id;
          return (
            <Button
              key={id}
              type="button"
              variant={active ? "default" : "outline"}
              disabled={!!busy || !armed}
              aria-pressed={active}
              aria-labelledby={`${baseId}-${id}-title`}
              aria-describedby={`${baseId}-${id}-detail`}
              onClick={(event) => {
                if (!armed) return;
                triggerRef.current = event.currentTarget;
                setPending(id);
              }}
              className="h-auto w-full flex-col items-start gap-1.5 whitespace-normal rounded-xl p-4 text-left"
            >
              <span className="flex w-full items-center gap-2">
                <Icon className="size-5! shrink-0" />
                <span id={`${baseId}-${id}-title`} className="min-w-0 font-medium">
                  {meta.title}
                </span>
                {active && <span className="ml-auto text-xs font-semibold">{t("Ativo")}</span>}
              </span>
              <span id={`${baseId}-${id}-detail`} className="flex flex-col gap-1">
                <span className="text-sm font-normal">{meta.detail}</span>
              </span>
            </Button>
          );
        })}
      </div>
      {pending && (
        <div
          role="group"
          aria-labelledby={questionId}
          className="surface-inset flex flex-wrap items-center gap-2 px-3 py-2.5"
          onKeyDown={(e) => {
            if (e.key === "Escape") cancel();
          }}
        >
          <p id={questionId} className="min-w-0 flex-1 text-sm text-muted-foreground">
            {t("Ativar")}{" "}
            <span className="font-medium text-foreground">{PROFILE_META[pending].title}</span>
            {t("? O Windows muda o plano para {planHint}.", {
              planHint: PROFILE_META[pending].planHint,
            })}
            {!isNative() ? t(" No navegador só fica registrado localmente.") : ""}
          </p>
          <Button type="button" size="sm" variant="outline" onClick={cancel}>
            {t("Cancelar")}
          </Button>
          <Button ref={confirmRef} type="button" size="sm" onClick={() => void apply(pending)}>
            {t("Ativar")}
          </Button>
        </div>
      )}
      {busy && (
        <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" /> {t("Aplicando plano de energia…")}
        </p>
      )}
    </Panel>
  );
}
