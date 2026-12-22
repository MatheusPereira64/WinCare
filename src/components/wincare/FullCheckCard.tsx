import { useState, useSyncExternalStore } from "react";
import { Copy, ShieldCheck } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { createRestorePoint, getNative, simulateRun } from "@/lib/wincare/bridge";
import { actions, useStore } from "@/lib/wincare/store";
import { FULL_CHECK_IDS, getTool } from "@/lib/wincare/tools";
import { formatLog, setExternalRunActive } from "@/lib/wincare/runner";
import { normalizeCmdText } from "@/lib/wincare/commandFeed";
import type { LogLine, Tool } from "@/lib/wincare/types";
import { CommandFeed } from "./CommandFeed";
import { Panel, PanelHeader } from "./Panel";
import { CheckboxCard } from "./CheckboxCard";
import { ConfirmModal } from "./ConfirmModal";

import { intlLocale, t } from "@/lib/i18n";
const now = () =>
  new Date().toLocaleTimeString(intlLocale(), {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

const FULL_CHECK_TOOL: Tool = {
  id: "full-check",
  get name() {
    return t("Verificação completa");
  },
  get description() {
    return t("Conserta os arquivos do Windows e confere o disco, um depois do outro.");
  },
  command: "",
  category: "repair",
  risk: "warning",
};

interface CheckState {
  running: boolean;
  progress: number;
  lines: LogLine[];
  current: string | null;
}

/* Fora do componente: a verificação leva até 1 hora e continua ao trocar de página. */
let checkState: CheckState = { running: false, progress: 0, lines: [], current: null };
const checkListeners = new Set<() => void>();

const subscribeCheck = (listener: () => void) => {
  checkListeners.add(listener);
  return () => checkListeners.delete(listener);
};

function updateCheck(next: Partial<CheckState>) {
  checkState = { ...checkState, ...next };
  checkListeners.forEach((l) => l());
}

export function FullCheckCard() {
  const { running, progress, lines, current } = useSyncExternalStore(
    subscribeCheck,
    () => checkState,
    () => checkState,
  );
  const [confirming, setConfirming] = useState(false);
  const autoRestorePoint = useStore((s) => s.autoRestorePoint);
  const [withRestorePoint, setWithRestorePoint] = useState(autoRestorePoint);

  const push = (text: string, kind: LogLine["kind"] = "output") => {
    const clean = normalizeCmdText(text) || text;
    updateCheck({ lines: [...checkState.lines, { time: now(), text: clean, kind }] });
  };

  const start = async () => {
    updateCheck({ running: true, progress: 0, lines: [], current: null });
    setExternalRunActive(FULL_CHECK_TOOL, true);
    push(t("Iniciando a verificação completa do sistema…"), "info");

    if (withRestorePoint) {
      updateCheck({ current: t("Ponto de restauração") });
      push(t("Criando ponto de restauração…"), "info");
      const point = await createRestorePoint(t("verificação completa"));
      if (!point.ok) {
        push(
          t("Verificação não iniciada: {message}", {
            message: point.message ?? t("falha no ponto."),
          }),
          "error",
        );
        toast.error(t("Ponto de restauração não criado"), {
          description: t(
            "Por segurança, nada foi executado. Desmarque a opção para seguir sem ele.",
          ),
        });
        updateCheck({ current: null, running: false });
        setExternalRunActive(FULL_CHECK_TOOL, false);
        return;
      }
      push(point.message ?? t("Ponto de restauração criado."), "success");
    }

    const tools = FULL_CHECK_IDS.map(getTool).filter(Boolean);
    const native = getNative();

    for (let i = 0; i < tools.length; i++) {
      const tool = tools[i]!;
      updateCheck({ current: tool.name });
      push(t("Executando: {command}", { command: tool.command }), "info");
      try {
        let elevated = false;
        if (native && tool.requiresAdmin) {
          const isAdmin = await native.isElevated();
          elevated = !isAdmin;
          if (elevated) {
            push(t("Pedindo permissão de administrador (UAC)…"), "warn");
          }
        }
        const out = native
          ? await native.run(
              tool.command,
              (chunk) =>
                chunk
                  .split(/\r?\n/)
                  .filter(Boolean)
                  .forEach((l) => push(l)),
              { elevated, timeoutMs: tool.timeoutMs },
            )
          : await simulateRun(tool, (l) => push(l));
        push(
          t("Resultado: {result}", { result: out.result }),
          out.code === 0 ? "success" : "error",
        );
        actions.upsertRun({
          id: `${tool.id}-${Date.now()}`,
          toolId: tool.id,
          toolName: tool.name,
          command: tool.command,
          startedAt: Date.now(),
          finishedAt: Date.now(),
          status: out.code === 0 ? "success" : "error",
          lines: checkState.lines.slice(-6),
          result: out.result,
        });
      } catch (err) {
        push(err instanceof Error ? err.message : t("Etapa não concluída."), "error");
      }
      updateCheck({ progress: ((i + 1) / tools.length) * 100 });
    }

    push(t("Verificação completa finalizada."), "success");
    updateCheck({ current: null, running: false });
    setExternalRunActive(FULL_CHECK_TOOL, false);
    toast.success(t("Verificação completa finalizada"));
  };

  return (
    <Panel padding="lg">
      <PanelHeader
        icon={ShieldCheck}
        title={t("Não sabe por onde começar?")}
        description={t(
          "A verificação completa conserta os arquivos do Windows e confere o disco. Pode passar de 1 hora, e dá para continuar usando o PC.",
        )}
        actions={
          <>
            {/* Rodando, o andamento abaixo já diz tudo. */}
            {!running && (
              <Button onClick={() => setConfirming(true)} className="rounded-full">
                <ShieldCheck /> {t("Iniciar verificação")}
              </Button>
            )}
            {lines.length > 0 && (
              <Button
                variant="secondary"
                className="rounded-full"
                onClick={async () => {
                  await navigator.clipboard.writeText(formatLog(lines));
                  toast.success(t("Log copiado para a área de transferência"));
                }}
              >
                <Copy /> {t("Copiar log")}
              </Button>
            )}
          </>
        }
      />

      {(running || progress > 0) && (
        <div className="space-y-2">
          <Progress
            value={progress}
            className="h-2"
            aria-label={t("Progresso da verificação completa")}
            aria-valuetext={`${Math.round(progress)}%${current ? t(", etapa: {current}", { current }) : ""}`}
          />
          <p className="text-xs text-muted-foreground">
            {current ? t("Etapa atual: {current}", { current }) : t("Concluído")} —{" "}
            {Math.round(progress)}%
          </p>
        </div>
      )}

      {lines.length > 0 && (
        <CommandFeed
          lines={lines}
          running={running}
          toolName={current || t("Verificação completa")}
        />
      )}

      <ConfirmModal
        open={confirming}
        title={t("Iniciar verificação completa?")}
        confirmLabel={t("Iniciar")}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          void start();
        }}
      >
        <p>
          {t(
            "Conserta os arquivos do Windows, baixa da Microsoft as partes danificadas e confere o disco. Pode levar de 30 minutos a mais de 1 hora; dá para continuar usando o PC.",
          )}
        </p>
        <p>{t("O Windows pode pedir permissão de administrador em cada etapa.")}</p>
        <CheckboxCard
          checked={withRestorePoint}
          onCheckedChange={setWithRestorePoint}
          icon={ShieldCheck}
          title={t("Criar ponto de restauração antes")}
          description={t("Permite desfazer pelo Restaurar Sistema caso algo dê errado.")}
        />
      </ConfirmModal>
    </Panel>
  );
}
