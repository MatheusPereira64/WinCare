import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ShutdownScheduler } from "./ShutdownScheduler";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

/** Ponte do app desktop só com as funções de energia. */
function installNative(deadline: number | null = null) {
  let current = deadline;
  const native = {
    powerState: vi.fn(async () => ({ ok: true, deadline: current })),
    scheduleShutdown: vi.fn(async (seconds: number) => {
      current = Date.now() + seconds * 1000;
      return { ok: true, deadline: current };
    }),
    cancelShutdown: vi.fn(async () => {
      current = null;
      return { ok: true };
    }),
  };
  (window as unknown as { wincare: unknown }).wincare = native;
  return native;
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  delete (window as unknown as { wincare?: unknown }).wincare;
  vi.useRealTimers();
});

describe("ShutdownScheduler", () => {
  it("monta horas e minutos com os botões e agenda em segundos", async () => {
    const native = installNative();
    render(<ShutdownScheduler />);
    await waitFor(() => expect(native.powerState).toHaveBeenCalled());

    // Começa em 1 h; +1 h e +5 min × 3 = 2 h 15 min.
    await userEvent.click(screen.getByRole("button", { name: "Mais (Horas)" }));
    for (let i = 0; i < 3; i++) {
      await userEvent.click(screen.getByRole("button", { name: "Mais (Minutos)" }));
    }
    expect(screen.getByText(/Em 2 h 15 min, o PC desliga/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Agendar desligamento" }));
    expect(native.scheduleShutdown).toHaveBeenCalledWith(135 * 60);
    expect(toast.success).toHaveBeenCalledWith("Desligamento agendado", expect.anything());

    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent(/O PC desliga às/);
    expect(screen.getByTestId("shutdown-countdown")).toHaveTextContent(/^2:1[45]:\d\d$/);
    expect(screen.getByRole("button", { name: "Trocar o horário" })).toBeInTheDocument();
  });

  it("zero minutos não deixa agendar", async () => {
    const native = installNative();
    render(<ShutdownScheduler />);
    await userEvent.click(screen.getByRole("button", { name: "Menos (Horas)" }));
    expect(screen.getByText("Escolha pelo menos 1 minuto (no máximo 24 horas).")).toBeVisible();
    expect(screen.getByRole("button", { name: "Agendar desligamento" })).toBeDisabled();
    expect(native.scheduleShutdown).not.toHaveBeenCalled();
  });

  it("24 horas é o máximo: minutos travam em zero", async () => {
    installNative();
    render(<ShutdownScheduler />);
    const hours = screen.getByRole("spinbutton", { name: "Horas" });
    hours.focus();
    await userEvent.keyboard("{End}");
    expect(hours).toHaveAttribute("aria-valuenow", "24");
    expect(screen.getByRole("button", { name: "Mais (Minutos)" })).toBeDisabled();
    expect(screen.getByText(/Em 24 h, o PC desliga/)).toBeInTheDocument();
  });

  it("mostra o agendamento que já existia e cancela", async () => {
    const native = installNative(Date.now() + 30 * 60_000);
    render(<ShutdownScheduler />);
    expect(await screen.findByRole("status")).toHaveTextContent("O PC desliga");
    await userEvent.click(screen.getByRole("button", { name: "Cancelar desligamento" }));
    expect(native.cancelShutdown).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Agendar desligamento" })).toBeEnabled();
  });

  it("a contagem regressiva anda sozinha", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    installNative(Date.now() + 5 * 60_000);
    render(<ShutdownScheduler />);
    const countdown = await screen.findByTestId("shutdown-countdown");
    expect(countdown).toHaveTextContent(/^0[45]:\d\d$/);
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByTestId("shutdown-countdown")).toHaveTextContent(/^0[34]:\d\d$/);
  });

  it("erro do Windows aparece e nada fica agendado", async () => {
    const native = installNative();
    native.scheduleShutdown.mockResolvedValueOnce({
      ok: false,
      deadline: null,
      reason: "O Windows não aceitou o agendamento.",
    } as never);
    render(<ShutdownScheduler />);
    await userEvent.click(screen.getByRole("button", { name: "Agendar desligamento" }));
    expect(toast.error).toHaveBeenCalledWith("Não foi possível agendar o desligamento.", {
      description: "O Windows não aceitou o agendamento.",
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
