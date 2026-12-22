import type { ReactNode } from "react";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ProgramUpdate, ProgramUpdateQueueState } from "@/lib/wincare/programUpdates";

const navigate = vi.fn();
let pathname = "/programas";
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
  useNavigate: () => navigate,
  useRouterState: ({ select }: { select: (r: unknown) => unknown }) =>
    select({ location: { pathname } }),
}));
const toastApi = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: toastApi }));

const WAIT = { timeout: 3000 };
const item = (id: string, name: string): ProgramUpdate => ({
  id,
  name,
  version: "1.0",
  available: "2.0",
  source: "winget",
});
const ITEMS = [item("Git.Git", "Git"), item("Zoom.Zoom", "Zoom"), item("VideoLAN.VLC", "VLC")];
const idle: ProgramUpdateQueueState = {
  running: false,
  current: null,
  pending: [],
  results: [],
  total: 0,
  startedAt: null,
  finishedAt: null,
  summary: null,
};
const q = (p: ProgramUpdate) => ({ id: p.id, name: p.name, available: p.available });

/** Processo principal falso: a fila muda quando o teste manda (emit). */
function installNative() {
  let push: (s: ProgramUpdateQueueState) => void = () => {};
  const api = {
    run: vi.fn(),
    programUpdates: vi.fn(async () => ({ ok: true, items: ITEMS, at: Date.now() })),
    programUpdateState: vi.fn(async () => idle),
    programUpdateEnqueue: vi.fn(async (ids: string[]) => ({
      ...idle,
      running: true,
      current: q(ITEMS.find((i) => i.id === ids[0])!),
      pending: ids.slice(1).map((id) => q(ITEMS.find((i) => i.id === id)!)),
      total: ids.length,
      rejected: [],
    })),
    programUpdateCancel: vi.fn(async () => ({ ...idle, running: true })),
    programUpdateDismiss: vi.fn(async () => idle),
    onProgramUpdateQueue: (handler: (s: ProgramUpdateQueueState) => void) => {
      push = handler;
      return () => {};
    },
  };
  (window as unknown as { wincare: unknown }).wincare = api;
  return { api, emit: (s: ProgramUpdateQueueState) => act(() => push(s)) };
}

async function loadComponents() {
  // Estado da fila fica no módulo (sobrevive à troca de tela): um módulo novo por teste.
  vi.resetModules();
  const { ProgramUpdates } = await import("./ProgramUpdates");
  const { ProgramUpdateWatcher } = await import("./ProgramUpdateWatcher");
  return { ProgramUpdates, ProgramUpdateWatcher };
}

beforeEach(() => {
  pathname = "/programas";
  navigate.mockReset();
  Object.values(toastApi).forEach((fn) => fn.mockReset());
});

// Muitos cliques com userEvent: com os arquivos rodando em paralelo passa dos 5 s padrão.
describe("ProgramUpdates (fila no processo principal)", { timeout: 20_000 }, () => {
  it("atualizar todos manda só os ids; cancelar os que faltam; resumo com o motivo", async () => {
    const user = userEvent.setup();
    const { api, emit } = installNative();
    const { ProgramUpdates } = await loadComponents();
    render(<ProgramUpdates />);
    await userEvent.click(screen.getByRole("button", { name: "Procurar" }));
    await screen.findByRole("list", { name: "Atualizações disponíveis" }, WAIT);

    await user.click(screen.getByRole("button", { name: "Atualizar todos" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Atualizar todos" }),
    );
    expect(api.programUpdateEnqueue).toHaveBeenCalledWith(["Git.Git", "Zoom.Zoom", "VideoLAN.VLC"]);
    expect(
      await screen.findByText("Atualizando Git (1 de 3)…", undefined, WAIT),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Na fila")).toHaveLength(2);

    // O Git terminou; o Zoom está instalando e o VLC espera.
    emit({
      ...idle,
      running: true,
      current: q(ITEMS[1]),
      pending: [q(ITEMS[2])],
      results: [{ ...q(ITEMS[0]), status: "updated", message: null, restartRequired: false }],
      total: 3,
    });
    expect(screen.queryByText("Git")).not.toBeInTheDocument(); // atualizado sai da lista
    await user.click(screen.getByRole("button", { name: "Cancelar os que faltam (1)" }));
    expect(api.programUpdateCancel).toHaveBeenCalledOnce();

    emit({
      ...idle,
      results: [
        { ...q(ITEMS[0]), status: "updated", message: null, restartRequired: false },
        { ...q(ITEMS[2]), status: "cancelled", message: null, restartRequired: false },
        {
          ...q(ITEMS[1]),
          status: "failed",
          message: "O programa está aberto. Feche-o e tente de novo.",
          restartRequired: false,
        },
      ],
      total: 3,
      finishedAt: Date.now(),
      summary: {
        updated: 1,
        failed: 1,
        cancelled: 1,
        restartRequired: false,
        title: "1 atualizado, 1 falhou, 1 cancelado",
        text: "",
        failures: [
          {
            id: "Zoom.Zoom",
            name: "Zoom",
            message: "O programa está aberto. Feche-o e tente de novo.",
          },
        ],
      },
    });
    const summary = screen.getByRole("status", { name: "Resumo das atualizações" });
    expect(summary).toHaveTextContent("1 atualizado, 1 falhou, 1 cancelado");
    expect(within(summary).getByRole("list", { name: "Por que falharam" })).toHaveTextContent(
      "Zoom: O programa está aberto. Feche-o e tente de novo.",
    );
    expect(screen.getByRole("button", { name: "Tentar de novo Zoom" })).toBeInTheDocument();
    await user.click(within(summary).getByRole("button", { name: "Fechar" }));
    expect(api.programUpdateDismiss).toHaveBeenCalledOnce();
  });

  it("abrir a tela não consulta a internet: só o clique em Procurar", async () => {
    const { api } = installNative();
    const { ProgramUpdates } = await loadComponents();
    render(<ProgramUpdates />);
    await act(async () => {});
    expect(api.programUpdates).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Procurar" }));
    expect(api.programUpdates).toHaveBeenCalledOnce();
  });

  it("sair da tela não perde a fila: ao voltar, o andamento continua lá", async () => {
    const { emit } = installNative();
    const { ProgramUpdates } = await loadComponents();
    const first = render(<ProgramUpdates />);
    await userEvent.click(screen.getByRole("button", { name: "Procurar" }));
    await screen.findByRole("list", { name: "Atualizações disponíveis" }, WAIT);
    first.unmount(); // foi para outra tela
    emit({
      ...idle,
      running: true,
      current: q(ITEMS[2]),
      pending: [],
      results: [{ ...q(ITEMS[0]), status: "updated", message: null, restartRequired: false }],
      total: 2,
    });
    render(<ProgramUpdates />);
    expect(screen.getByText("Atualizando VLC (2 de 2)…")).toBeInTheDocument();
  });

  it("fila terminou com você em outra tela: aviso com o resumo e atalho para Programas", async () => {
    pathname = "/";
    const { emit } = installNative();
    const { ProgramUpdateWatcher } = await loadComponents();
    render(<ProgramUpdateWatcher />);
    emit({ ...idle, running: true, current: q(ITEMS[1]), total: 1 });
    emit({
      ...idle,
      results: [
        {
          ...q(ITEMS[1]),
          status: "failed",
          message: "O programa está aberto. Feche-o e tente de novo.",
          restartRequired: false,
        },
      ],
      total: 1,
      finishedAt: Date.now(),
      summary: {
        updated: 0,
        failed: 1,
        cancelled: 0,
        restartRequired: false,
        title: "1 falhou",
        text: "",
        failures: [
          {
            id: "Zoom.Zoom",
            name: "Zoom",
            message: "O programa está aberto. Feche-o e tente de novo.",
          },
        ],
      },
    });
    expect(toastApi.warning).toHaveBeenCalledWith(
      "Atualizações de programas: 1 falhou",
      expect.objectContaining({
        description: "Zoom: O programa está aberto. Feche-o e tente de novo.",
      }),
    );
    toastApi.warning.mock.calls[0][1].action.onClick();
    expect(navigate).toHaveBeenCalledWith({ to: "/programas" });
  });

  it("ignorar: só escolhas fixas, some da lista e de 'Atualizar todos', e volta em Ignoradas; linhas ilegíveis são contadas", async () => {
    const user = userEvent.setup();
    const { api } = installNative();
    const zoomRule = {
      id: "Zoom.Zoom",
      name: "Zoom",
      mode: "all" as const,
      version: null,
      available: "2.0",
    };
    const mocks = Object.assign(api, {
      programUpdates: vi.fn(async () => ({
        ok: true,
        items: ITEMS,
        at: Date.now(),
        ignored: [],
        skipped: 2,
        skippedNames: ["Programa com nome lo", "网易云音乐"],
      })),
      programUpdateIgnore: vi.fn(async () => ({
        ok: true,
        items: ITEMS.filter((i) => i.id !== "Zoom.Zoom"),
        ignored: [zoomRule],
        skipped: 2,
        skippedNames: ["Programa com nome lo", "网易云音乐"],
      })),
      programUpdateRestore: vi.fn(async () => ({
        ok: true,
        items: ITEMS,
        ignored: [],
        skipped: 0,
      })),
    });
    const { ProgramUpdates } = await loadComponents();
    render(<ProgramUpdates />);
    await userEvent.click(screen.getByRole("button", { name: "Procurar" }));
    await screen.findByRole("list", { name: "Atualizações disponíveis" }, WAIT);
    expect(
      screen.getByText("2 programas não puderam ser lidos e não serão atualizados por aqui."),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Ignorar Zoom" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByRole("textbox")).toBeNull(); // nada de texto livre
    expect(within(dialog).getByRole("button", { name: "Só a versão 2.0" })).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Todas as versões" }));
    expect(mocks.programUpdateIgnore).toHaveBeenCalledWith("Zoom.Zoom", "all");
    const list = screen.getByRole("list", { name: "Atualizações disponíveis" });
    expect(within(list).queryByText("Zoom")).toBeNull();

    // "Atualizar todos" leva só os que não foram ignorados.
    await user.click(screen.getByRole("button", { name: "Atualizar todos" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Atualizar todos" }),
    );
    expect(mocks.programUpdateEnqueue).toHaveBeenCalledWith(["Git.Git", "VideoLAN.VLC"]);

    await user.click(screen.getByRole("button", { name: "Ignoradas (1)" }));
    const ignored = screen.getByRole("list", { name: "Atualizações ignoradas" });
    expect(ignored).toHaveTextContent("Todas as versões (oferecida agora: 2.0)");
    await user.click(within(ignored).getByRole("button", { name: "Voltar a mostrar Zoom" }));
    expect(mocks.programUpdateRestore).toHaveBeenCalledWith("Zoom.Zoom");
  });
});
