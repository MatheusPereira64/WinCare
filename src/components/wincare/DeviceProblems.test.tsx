import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { ProblemDevicesResult } from "@/lib/wincare/systemTools";
import { DeviceProblems } from "./DeviceProblems";

/** `window.wincare` falso: a leitura e o que os botões abrem. */
function installNative(result: ProblemDevicesResult) {
  const run = vi.fn(async () => ({ code: 0, result: "" }));
  (window as unknown as { wincare: unknown }).wincare = {
    run,
    problemDevices: vi.fn(async () => result),
  };
  return run;
}

const device = (over: Partial<ProblemDevicesResult["items"][number]>) => ({
  id: "PCI\\X",
  name: "Dispositivo",
  category: "Rede",
  manufacturer: null,
  code: 28,
  level: "error" as const,
  reason: "Os drivers do dispositivo não estão instalados.",
  fix: "driver" as const,
  advice: "Procure um driver novo.",
  ...over,
});

/** Leituras com atraso simulado: folga para máquina lenta/CI carregado. */
const WAIT = { timeout: 3000 };

describe("DeviceProblems", () => {
  it("lista o dispositivo com motivo, o que fazer e o código; botões abrem o Windows", async () => {
    const user = userEvent.setup();
    const run = installNative({
      ok: true,
      items: [device({ name: "Intel Wi-Fi 6 AX201", manufacturer: "Intel" })],
    });
    render(<DeviceProblems />);
    const list = await screen.findByRole("list", { name: "Dispositivos com problema" }, WAIT);
    const item = within(list).getByRole("listitem");
    expect(within(item).getByText("Intel Wi-Fi 6 AX201")).toBeInTheDocument();
    expect(within(item).getByText("Rede · Intel · código 28")).toBeInTheDocument();
    expect(
      within(item).getByText(/drivers do dispositivo não estão instalados/),
    ).toBeInTheDocument();
    expect(within(item).getByText("Sem driver")).toBeInTheDocument();
    expect(screen.getByText("1 com problema")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Gerenciador de Dispositivos/ }));
    await user.click(screen.getByRole("button", { name: /Windows Update/ }));
    expect(run.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      "devmgmt.msc",
      "start ms-settings:windowsupdate",
    ]);
  });

  it("sem problemas: diz que está tudo funcionando; desativado não conta como defeito", async () => {
    installNative({
      ok: true,
      items: [device({ name: "Webcam", code: 22, level: "info", fix: "enable" })],
    });
    render(<DeviceProblems />);
    expect(await screen.findByText("Todos funcionando", undefined, WAIT)).toBeInTheDocument();
    expect(screen.getByText("Desativado")).toBeInTheDocument();
    expect(screen.getByText(/1 dispositivo desativado por escolha/)).toBeInTheDocument();
  });

  it("lista vazia: estado positivo", async () => {
    installNative({ ok: true, items: [] });
    render(<DeviceProblems />);
    expect(
      await screen.findByText("Nenhum dispositivo com problema", undefined, WAIT),
    ).toBeInTheDocument();
  });
});
