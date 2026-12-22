import type { ReactNode } from "react";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { SlowCheckResult } from "@/lib/wincare/slowCheck";
import { runPcCheck } from "@/lib/wincare/pcCheck";
import type { SystemInfo } from "@/lib/wincare/types";
import { ProblemsPanel } from "./ProblemsPanel";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

// Aqui só interessam as causas medidas; as recomendações têm teste próprio.
vi.mock("@/lib/wincare/useRecommendations", () => ({
  useRecommendations: () => ({ active: [], hidden: [], loading: false }),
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

const INFO = {} as SystemInfo;
const LIST = { name: "O que resolver" };

async function check(result: SlowCheckResult) {
  const api = installNative(result);
  render(<ProblemsPanel info={INFO} />);
  await act(() => runPcCheck());
  return api;
}

describe("ProblemsPanel", () => {
  it("lista as causas na ordem e encerra o app com confirmação", async () => {
    const user = userEvent.setup();
    const api = await check(RESULT);
    const items = within(screen.getByRole("list", LIST)).getAllByRole("listitem");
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
  });

  it("mostra três problemas e o resto a pedido", async () => {
    const user = userEvent.setup();
    const extra = {
      ...RESULT.causes[2],
      id: "disk",
      kind: "disk" as const,
      title: "Disco ocupado",
    };
    await check({ ...RESULT, causes: [...RESULT.causes, extra] });
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    await user.click(screen.getByRole("button", { name: "Ver todos (4)" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
    expect(screen.getByRole("button", { name: "Mostrar menos" })).toBeInTheDocument();
  });

  it("cancelar a confirmação não encerra nada", async () => {
    const user = userEvent.setup();
    const api = await check(RESULT);
    await user.click(screen.getAllByRole("button", { name: "Encerrar tarefa: Google Chrome" })[0]);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancelar" }));
    expect(api.slowCheckEndApp).not.toHaveBeenCalled();
  });

  it("sem causas: diz que nada deixa o PC lento; falha: não inventa medição", async () => {
    await check({ ok: true, causes: [], summary: { ...RESULT.summary!, cpuPct: 8 } });
    expect(screen.getByText(/Nada deixando o PC lento agora\./)).toBeInTheDocument();

    installNative({ ok: false, reason: "read-failed", causes: [] });
    await act(() => runPcCheck());
    expect(screen.queryByText(/Medido por/)).not.toBeInTheDocument();
  });
});
