import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import {
  getNative,
  isNative,
  type ApplyUpdateResult,
  type UpdateInfo,
  type UpdateProgress,
} from "./bridge";

import { t } from "@/lib/i18n";
export function useAppUpdater(options?: { autoCheck?: boolean; promptOnAvailable?: boolean }) {
  const native = getNative();
  const [version, setVersion] = useState<string>("");
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [promptOpen, setPromptOpen] = useState(false);
  const autoChecked = useRef(false);
  const promptOnAvailable = !!options?.promptOnAvailable;

  useEffect(() => {
    if (!native?.getAppVersion) return;
    void native
      .getAppVersion()
      .then(setVersion)
      .catch(() => setVersion(""));
  }, [native]);

  useEffect(() => {
    if (!native?.onUpdateProgress) return;
    return native.onUpdateProgress((payload) => setProgress(payload));
  }, [native]);

  useEffect(() => {
    if (!native?.onUpdateAvailable) return;
    return native.onUpdateAvailable((payload) => {
      setInfo(payload);
      if (payload.ok && payload.updateAvailable && promptOnAvailable) {
        setPromptOpen(true);
      }
    });
  }, [native, promptOnAvailable]);

  const check = useCallback(
    async (silent = false) => {
      if (!native?.checkForUpdate) {
        if (!silent) {
          toast.info(t("Atualizações só estão disponíveis no aplicativo desktop."));
        }
        return null;
      }
      setChecking(true);
      try {
        const next = await native.checkForUpdate();
        setInfo(next);
        if (!silent) {
          if (!next.ok) {
            toast.error(t("Não foi possível verificar atualizações"), {
              description: next.message,
            });
          } else if (next.updateAvailable) {
            if (promptOnAvailable) {
              setPromptOpen(true);
            } else {
              toast.message(
                t("Nova versão {latestVersion}", { latestVersion: next.latestVersion }),
                {
                  description: next.canAutoUpdate
                    ? t("Clique em Atualizar agora para baixar e instalar.")
                    : t("Baixe o ZIP na página de releases."),
                },
              );
            }
          } else {
            toast.success(t("Você já está na versão mais recente"), {
              description: `WinCare ${next.currentVersion}`,
            });
          }
        }
        return next;
      } catch (error) {
        if (!silent) {
          toast.error(t("Não foi possível verificar atualizações"), {
            description: error instanceof Error ? error.message : undefined,
          });
        }
        return null;
      } finally {
        setChecking(false);
      }
    },
    [native, promptOnAvailable],
  );

  const apply = useCallback(async (): Promise<ApplyUpdateResult | null> => {
    if (!native?.applyUpdate) {
      toast.info(t("Atualizações só estão disponíveis no aplicativo desktop."));
      return null;
    }
    setApplying(true);
    setProgress({ phase: "check", percent: 0 });
    try {
      const result = await native.applyUpdate();
      if (result.ok) {
        toast.success(result.message || t("Atualizando…"), {
          description: t("O WinCare vai fechar e reabrir na nova versão."),
        });
      } else if (result.reason === "auto-update-unavailable") {
        setPromptOpen(false);
        toast.info(result.message || t("Atualização automática indisponível neste modo."));
        await native.openReleasePage?.();
      } else if (result.reason === "up-to-date") {
        setPromptOpen(false);
        toast.success(result.message || t("Já atualizado."));
        if (result.info) setInfo(result.info);
      } else {
        toast.error(t("Não foi possível atualizar"), { description: result.message });
      }
      return result;
    } catch (error) {
      toast.error(t("Não foi possível atualizar"), {
        description: error instanceof Error ? error.message : undefined,
      });
      return null;
    } finally {
      setApplying(false);
    }
  }, [native]);

  const openReleasePage = useCallback(async () => {
    if (!native?.openReleasePage) {
      window.open("https://github.com/MatheusPereira64/WinCare/releases/latest", "_blank");
      return;
    }
    await native.openReleasePage();
  }, [native]);

  const dismissPrompt = useCallback(() => {
    if (applying) return;
    setPromptOpen(false);
  }, [applying]);

  useEffect(() => {
    if (!options?.autoCheck || !isNative() || autoChecked.current) return;
    const t = window.setTimeout(() => {
      if (autoChecked.current) return;
      autoChecked.current = true;
      void check(true).then((next) => {
        if (next?.ok && next.updateAvailable) {
          setPromptOpen(true);
        }
      });
    }, 1200);
    return () => window.clearTimeout(t);
  }, [options?.autoCheck, check]);

  return {
    native: !!native,
    version,
    info,
    checking,
    applying,
    progress,
    promptOpen,
    check,
    apply,
    openReleasePage,
    dismissPrompt,
  };
}
