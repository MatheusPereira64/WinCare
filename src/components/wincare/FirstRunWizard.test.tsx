import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("sonner", () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), message: vi.fn() },
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));

import { actions } from "@/lib/wincare/store";
import { FirstRunWizard } from "./FirstRunWizard";

type Pin = { ok: boolean; supported: boolean; pinned: boolean };

function install(state: Pin, answer: Pin) {
  const bridge = {
    taskbarState: vi.fn(async () => state),
    pinToTaskbar: vi.fn(async () => answer),
    shortcuts: vi.fn(async () => ({ ok: true, supported: true, startMenu: false, desktop: false })),
    setShortcuts: vi.fn(async () => ({
      ok: true,
      supported: true,
      startMenu: true,
      desktop: false,
    })),
  };
  (window as unknown as { wincare: unknown }).wincare = bridge;
  return bridge;
}

async function openPinStep() {
  render(<FirstRunWizard />);
  await userEvent.click(await screen.findByRole("button", { name: "Continuar" }));
  await userEvent.click(screen.getByRole("button", { name: "Continuar" }));
  expect(await screen.findByRole("heading", { name: "Deixe o WinCare à mão" })).toBeInTheDocument();
  return screen.getByRole("region", { name: "Barra de tarefas" });
}

describe("FirstRunWizard: fixar o WinCare", { timeout: 20_000 }, () => {
  beforeEach(() => actions.setOnboardingDone(false));
  afterEach(() => {
    delete (window as unknown as { wincare?: unknown }).wincare;
    actions.setOnboardingDone(true);
  });

  it("o Windows pergunta e o app fica fixado (com o atalho no Iniciar)", async () => {
    const bridge = install(
      { ok: true, supported: true, pinned: false },
      { ok: true, supported: true, pinned: true },
    );
    const taskbar = await openPinStep();
    await userEvent.click(
      within(taskbar).getByRole("button", { name: "Fixar na barra de tarefas" }),
    );
    expect(bridge.pinToTaskbar).toHaveBeenCalledOnce();
    expect(await within(taskbar).findByText("Fixado na barra de tarefas")).toBeInTheDocument();
    expect(screen.getByText("No Menu Iniciar")).toBeInTheDocument();
    expect(screen.queryByTestId("pin-taskbar-manual")).toBeNull();
  });

  it("recusou na pergunta do Windows: explica o jeito manual", async () => {
    install(
      { ok: true, supported: true, pinned: false },
      { ok: true, supported: true, pinned: false },
    );
    const taskbar = await openPinStep();
    await userEvent.click(
      within(taskbar).getByRole("button", { name: "Fixar na barra de tarefas" }),
    );
    expect(await screen.findByTestId("pin-taskbar-manual")).toBeInTheDocument();
  });

  it("Windows sem o pedido: só o jeito manual; o Menu Iniciar ganha o atalho", async () => {
    const bridge = install(
      { ok: true, supported: false, pinned: false },
      { ok: false, supported: false, pinned: false },
    );
    const taskbar = await openPinStep();
    expect(await screen.findByTestId("pin-taskbar-manual")).toBeInTheDocument();
    expect(within(taskbar).queryByRole("button")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Adicionar ao Menu Iniciar" }));
    expect(bridge.setShortcuts).toHaveBeenCalledWith({ startMenu: true });
    expect(await screen.findByText("No Menu Iniciar")).toBeInTheDocument();
  });

  it("depois de criar o atalho no Iniciar, o botão de fixar aparece", async () => {
    const bridge = install(
      { ok: true, supported: false, pinned: false },
      { ok: true, supported: true, pinned: true },
    );
    const taskbar = await openPinStep();
    expect(within(taskbar).queryByRole("button")).toBeNull();
    bridge.taskbarState.mockResolvedValue({ ok: true, supported: true, pinned: false });
    await userEvent.click(screen.getByRole("button", { name: "Adicionar ao Menu Iniciar" }));
    expect(
      await within(taskbar).findByRole("button", { name: "Fixar na barra de tarefas" }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("pin-taskbar-manual")).toBeNull();
  });
});
