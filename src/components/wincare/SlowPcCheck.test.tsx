import type { ReactNode } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { SlowCheckResult } from "@/lib/wincare/slowCheck";
import { SlowPcCheck } from "./SlowPcCheck";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

const WAIT = { timeout: 3000 };

const chromeAction = {
  type: "end-app" as const,
  key: "chrome",
  label: "Encerrar tarefa",
  appName: "Google Chrome",
  count: 12,
};

const RESULT: SlowCheckResult = {
  ok: true,
  causes: [
    {
      id: "mem:chrome",
      kind: "memory",
      score: 76,
      impact: "high",
      title: "Google Chrome está usando 6,1 GB de memória",
      detail: "Soma de 12 processos.",
      action: chromeAction,
    },
    {
      id: "memory",
      kind: "memory",
      score: 40,
      impact: "medium",
      title: "Memória quase cheia: 91% em uso",
      detail: "Feche programas.",
      action: { type: "optimize-memory", label: "Otimizar memória" },
    },
    {
      id: "cpu:chrome",
      kind: "cpu",
      score: 20,
      impact: "low",
      title: "Google Chrome está usando 15% do processador",
      detail: "Soma de 12 processos.",
      action: chromeAction,
    },
  ],
  summary: {
    cpuPct: 64,
    memPct: 91,
    diskBusyPct: 30,
    diskLabel: "C:",
    cpuTemp: 70,
    gpuTemp: null,
    durationSec: 14.6,
  },
};

function installNative(result: SlowCheckResult) {
  const api = {
    run: vi.fn(async () => ({ code: 0 })),
    slowCheck: vi.fn(async () => result),
    slowCheckEndApp: vi.fn(async () => ({ ok: true, name: "Google Chrome", ended: 12 })),
    optimizeMemory: vi.fn(async () => ({ ok: true, message: "Liberou 900 MB." })),
  };
  (window as unknown as { wincare: unknown }).wincare = api;
  return api;
}

describe("SlowPcCheck", () => {
  it("mede, lista as causas na ordem e encerra o app com confirmação", async () => {
    const user = userEvent.setup();
    const api = installNative(RESULT);
    render(<SlowPcCheck />);
    await user.click(screen.getByRole("button", { name: "Descobrir o motivo" }));

    const list = await screen.findByRole(
      "list",
      { name: "Causas da lentidão, da maior para a menor" },
      WAIT,
    );
    const items = within(list).getAllByRole("listitem");
    expect(items.map((li) => li.querySelector("p")?.textContent)).toEqual([
      "Google Chrome está usando 6,1 GB de memória",
      "Memória quase cheia: 91% em uso",
      "Google Chrome está usando 15% do processador",
    ]);
    expect(within(items[0]).getByText("Impacto alto")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Medido por 15 s: Processador 64% · Memória 91% · Disco C: 30% ocupado · CPU 70 °C.",
      ),
    ).toBeInTheDocument();

    await user.click(
      within(items[0]).getByRole("button", { name: "Encerrar tarefa: Google Chrome" }),
    );
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("(12 processos)");
    expect(api.slowCheckEndApp).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Encerrar tarefa" }));
    expect(api.slowCheckEndApp).toHaveBeenCalledWith("chrome");
    // Encerrar o Chrome resolve as duas causas dele.
    expect(await within(items[0]).findByText("Feito", undefined, WAIT)).toBeInTheDocument();
    expect(within(items[2]).getByText("Feito")).toBeInTheDocument();

    await user.click(within(items[1]).getByRole("button", { name: "Otimizar memória" }));
    expect(api.optimizeMemory).toHaveBeenCalledOnce();
    expect(await within(items[1]).findByText("Feito", undefined, WAIT)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Medir de novo" })).toBeInTheDocument();
  });

  it("cancelar a confirmação não encerra nada", async () => {
    const user = userEvent.setup();
    const api = installNative(RESULT);
    render(<SlowPcCheck />);
    await user.click(screen.getByRole("button", { name: "Descobrir o motivo" }));
    await user.click(
      (await screen.findAllByRole("button", { name: "Encerrar tarefa: Google Chrome" }, WAIT))[0],
    );
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancelar" }));
    expect(api.slowCheckEndApp).not.toHaveBeenCalled();
  });

  it("sem causas: diz que nada está pesando; falha: explica", async () => {
    const user = userEvent.setup();
    installNative({ ok: true, causes: [], summary: { ...RESULT.summary!, cpuPct: 8 } });
    const { unmount } = render(<SlowPcCheck />);
    await user.click(screen.getByRole("button", { name: "Descobrir o motivo" }));
    expect(await screen.findByText("Nada pesando agora", undefined, WAIT)).toBeInTheDocument();
    unmount();

    installNative({ ok: false, reason: "read-failed", causes: [] });
    render(<SlowPcCheck />);
    await user.click(screen.getByRole("button", { name: "Descobrir o motivo" }));
    expect(
      await screen.findByText("Não foi possível medir agora", undefined, WAIT),
    ).toBeInTheDocument();
  });
});
