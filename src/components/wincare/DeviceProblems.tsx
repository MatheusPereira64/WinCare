import { CheckCircle2, CircuitBoard, ExternalLink, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { openWindowsTarget } from "@/lib/wincare/bridge";

import { problemDevices, type ProblemDevice } from "@/lib/wincare/systemTools";
import type { Tone } from "@/lib/wincare/tone";
import { useResource } from "@/lib/wincare/useResource";
import { ListPanel, Panel, PanelHeader } from "./Panel";
import { EmptyState, LoadingState, ResourceView } from "./States";
import { StatusBadge } from "./StatusBadge";

import { t, tn, intlLocale } from "@/lib/i18n";
/** Selo de cada dispositivo: o estado em palavras (a cor só reforça). */
function badgeFor(device: ProblemDevice): { label: string; tone: Tone } {
  if (device.level === "info") return { label: t("Desativado"), tone: "neutral" };
  if (device.level === "warning") {
    return device.fix === "reconnect"
      ? { label: t("Reconecte"), tone: "warning" }
      : { label: t("Reinicie o PC"), tone: "warning" };
  }
  if (device.fix === "driver") {
    return { label: device.code === 28 ? t("Sem driver") : t("Atualize o driver"), tone: "danger" };
  }
  return { label: t("Não funciona"), tone: "danger" };
}

const OPEN_DEVICE_MANAGER = "devmgmt.msc";
const OPEN_WINDOWS_UPDATE = "start ms-settings:windowsupdate";

/**
 * Dispositivos com o triângulo amarelo do Gerenciador de Dispositivos: o
 * motivo em português e o que fazer. Só lê; os botões abrem o Gerenciador de
 * Dispositivos e o Windows Update para você resolver.
 */
export function DeviceProblems() {
  const devices = useResource(problemDevices, {
    errorMessage: t("Não foi possível ler os dispositivos do Windows."),
    delayMs: 200,
  });
  const items = devices.data?.ok ? devices.data.items : [];
  const broken = items.filter((d) => d.level !== "info").length;
  const disabled = items.length - broken;

  return (
    <Panel data-wincare-devices>
      <PanelHeader
        icon={CircuitBoard}
        tone={broken ? "warning" : "success"}
        title={t("Dispositivos e drivers")}
        badges={
          devices.status === "ready" &&
          devices.data?.ok && (
            <StatusBadge tone={broken ? "warning" : "success"}>
              {broken
                ? t("{broken} com problema", { broken: broken.toLocaleString(intlLocale()) })
                : t("Todos funcionando")}
            </StatusBadge>
          )
        }
        description={t(
          "Aparelhos que o Windows marcou com erro no Gerenciador de Dispositivos, com o motivo e o que fazer. Nada é alterado daqui.",
        )}
        actions={
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="rounded-full"
            disabled={devices.refreshing}
            onClick={() => void devices.reload()}
          >
            <RefreshCw className={devices.refreshing ? "animate-spin" : undefined} />{" "}
            {t("Verificar")}
          </Button>
        }
      />
      <ResourceView
        resource={devices}
        errorTitle={t("Não foi possível ler os dispositivos")}
        loading={<LoadingState label={t("Consultando o Gerenciador de Dispositivos…")} rows={2} />}
      >
        {(data) =>
          !data.ok ? (
            <EmptyState
              size="sm"
              icon={CircuitBoard}
              title={t("Indisponível")}
              description={t("Esta leitura só funciona no app para Windows.")}
            />
          ) : items.length === 0 ? (
            <EmptyState
              size="sm"
              tone="success"
              icon={CheckCircle2}
              title={t("Nenhum dispositivo com problema")}
              description={t("O Gerenciador de Dispositivos não mostra nenhum aviso.")}
            />
          ) : (
            <ListPanel label={t("Dispositivos com problema")}>
              {items.map((device) => {
                const badge = badgeFor(device);
                return (
                  <li key={`${device.id}-${device.code}`} className="space-y-1.5 px-4 py-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 basis-56">
                        <p className="truncate text-sm font-medium" title={device.name}>
                          {device.name}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {[
                            device.category,
                            device.manufacturer,
                            t("código {code}", { code: device.code }),
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      </div>
                      <StatusBadge tone={badge.tone} className="shrink-0">
                        {badge.label}
                      </StatusBadge>
                    </div>
                    <p
                      className={cn("text-sm", device.level === "info" && "text-muted-foreground")}
                    >
                      {device.reason}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      <span className="font-medium text-foreground/80">{t("O que fazer:")} </span>
                      {device.advice}
                    </p>
                  </li>
                );
              })}
            </ListPanel>
          )
        }
      </ResourceView>
      {devices.data?.ok && disabled > 0 && broken === 0 && (
        <p className="text-xs text-muted-foreground">
          {tn(disabled, "{n} dispositivo desativado", "{n} dispositivos desativados")}{" "}
          {t("por escolha: não é defeito.")}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => void openWindowsTarget(OPEN_DEVICE_MANAGER)}
        >
          <ExternalLink /> {t("Gerenciador de Dispositivos")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => void openWindowsTarget(OPEN_WINDOWS_UPDATE)}
        >
          <ExternalLink /> {t("Windows Update")}
        </Button>
      </div>
    </Panel>
  );
}
