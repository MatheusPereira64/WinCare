import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";

import type { GamerState, ReadinessItem } from "@/lib/wincare/gamer";
import { GameReadiness } from "./GameReadiness";
import { GameSessions } from "./GameSessions";
import { LiveGamePanel } from "./LiveGamePanel";

vi.mock("sonner", () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), message: vi.fn() },
}));

const navigate = vi.fn();
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));

const BASE: GamerState = {
  ok: true,
  permission: "ok",
  measuring: true,
  game: null,
  focus: null,
  gpu: { usage: 97, temperature: 86, memoryUsedMb: 7900, memoryTotalMb: 8192 },
  cpu: { usage: 30, temperature: null },
  gameMode: { active: false, since: 0, bySession: false },
  settings: {
    autoSessions: true,
    overlay: false,
    alerts: true,
    autoGameMode: false,
    customGames: [],
  },
};

const GAME: NonNullable<GamerState["game"]> = {
  pid: 10,
  name: "Cyberpunk 2077",
  store: "gog",
  exe: "Cyberpunk2077.exe",
  startedAt: Date.now() - 65 * 60_000,
  seconds: 65 * 60,
  fps: 64,
  avgMs: 15.6,
  low1Fps: 41,
  maxMs: 40,
  sessionAvgFps: 62,
  sessionLow1Fps: 40,
  frameTimes: [15, 16, 15.5, 40, 15.2, 16.1],
  fpsHistory: [60, 62, 64],
  stutters: 4,
  bottleneck: "gpu",
  refreshHz: 144,
  idle: false,
  cpuGame: 18.5,
  ramGameMb: 9000,
};

afterEach(() => {
  vi.useRealTimers();
  navigate.mockClear();
});

describe("LiveGamePanel", () => {
  it("jogo aberto: FPS, 1% low, gráfico, temperaturas e gargalo", () => {
    render(<LiveGamePanel state={{ ...BASE, game: GAME }} onState={() => {}} />);
    expect(screen.getByRole("heading", { name: "Cyberpunk 2077" })).toBeInTheDocument();
    expect(screen.getByTestId("gamer-fps")).toHaveTextContent("64");
    expect(screen.getByText("Jogando há 1 h 5 min")).toBeInTheDocument();
    expect(screen.getByText("40 FPS")).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: /Tempo de quadro dos últimos 6 quadros/ }),
    ).toHaveAccessibleName(/pior de 40,0 ms/);
    const temp = screen.getByText("Temperatura da GPU").closest("div")!;
    expect(within(temp).getByText("86 °C")).toHaveClass("text-destructive");
    expect(screen.getByText("97%", { exact: false })).toBeInTheDocument();
    expect(screen.getByText("Abra o LibreHardwareMonitor para ver")).toBeInTheDocument();
    expect(screen.getByText("Limitado pela placa de vídeo")).toBeInTheDocument();
  });

  it("mostra o ícone do jogo; sem ícone, um controle no lugar", () => {
    const icon = "data:image/png;base64,iVBORw0KGgo=";
    const { container, rerender } = render(
      <LiveGamePanel state={{ ...BASE, game: { ...GAME, icon } }} onState={() => {}} />,
    );
    expect(container.querySelector("[data-wincare-gamer-live] img")).toHaveAttribute("src", icon);
    rerender(<LiveGamePanel state={{ ...BASE, game: GAME }} onState={() => {}} />);
    expect(container.querySelector("[data-wincare-gamer-live] img")).toBeNull();
  });

  it("sem permissão do Windows: explica o grupo", () => {
    render(<LiveGamePanel state={{ ...BASE, permission: "denied" }} onState={() => {}} />);
    expect(screen.getByText("O Windows não deixou medir o FPS")).toBeInTheDocument();
    expect(screen.getByText(/Usuários de log de desempenho/)).toBeInTheDocument();
  });

  it("app desenhando que não parece jogo: botão para marcar", async () => {
    const marked = { ...BASE, settings: { ...BASE.settings, customGames: ["emulador.exe"] } };
    const gamerMarkGame = vi.fn(async () => marked);
    (window as unknown as { wincare: unknown }).wincare = { gamerMarkGame };
    const onState = vi.fn();
    render(
      <LiveGamePanel
        state={{
          ...BASE,
          focus: { pid: 5, exe: "emulador.exe", name: "emulador", fps: 59.6, isGame: false },
        }}
        onState={onState}
      />,
    );
    expect(screen.getByText(/emulador está desenhando 60 quadros por segundo/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Tratar emulador como jogo" }));
    expect(gamerMarkGame).toHaveBeenCalledWith(true, undefined);
    expect(onState).toHaveBeenCalledWith(marked);
  });
});

describe("GameReadiness", () => {
  const items = (): ReadinessItem[] => [
    {
      id: "refresh:\\\\.\\DISPLAY1",
      status: "warn",
      title: "Monitor 1 em 60 Hz, mas aceita 165 Hz",
      detail: "…",
      fix: "refresh",
    },
    {
      id: "refresh:\\\\.\\DISPLAY2",
      status: "warn",
      title: "Monitor 2 em 60 Hz, mas aceita 144 Hz",
      detail: "…",
      fix: "refresh",
    },
    { id: "disk", status: "warn", title: "Pouco espaço: C:", detail: "…", fix: "open-cleanup" },
    {
      id: "game-mode",
      status: "ok",
      title: "Modo de Jogo do Windows ligado",
      detail: "…",
      fix: null,
    },
  ];

  function install() {
    const gamerFix = vi.fn(async (id: string) =>
      id.startsWith("refresh:") ? { ok: true, undo: true } : { ok: true },
    );
    (window as unknown as { wincare: unknown }).wincare = {
      gamerChecks: vi.fn(async () => ({ ok: true, items: items() })),
      gamerFix,
    };
    return gamerFix;
  }

  it("conta os pontos e leva à Limpeza", async () => {
    install();
    render(<GameReadiness />);
    expect(await screen.findByText("3 pontos para ajustar")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Abrir a Limpeza" }));
    expect(navigate).toHaveBeenCalledWith({ to: "/limpeza" });
  });

  it("driver novo: o botão abre o programa do fabricante, sem recarregar a lista", async () => {
    const gamerFix = vi.fn(async () => ({ ok: true }));
    const gamerChecks = vi.fn(async () => ({
      ok: true,
      items: [
        {
          id: "driver",
          status: "warn" as const,
          title: "Driver novo da NVIDIA: 621.47",
          detail: "…",
          fix: "driver-update" as const,
        },
      ],
    }));
    (window as unknown as { wincare: unknown }).wincare = { gamerChecks, gamerFix };
    render(<GameReadiness />);
    await userEvent.click(await screen.findByRole("button", { name: "Atualizar o driver" }));
    expect(gamerFix).toHaveBeenCalledWith("driver-update");
    expect(gamerChecks).toHaveBeenCalledTimes(1);
  });

  it("driver: abrir a tela não consulta o fabricante; só o clique em Procurar driver novo", async () => {
    const offline = {
      id: "driver",
      status: "ok" as const,
      title: "Driver de vídeo atualizado",
      detail: "…",
      fix: "driver-check" as const,
    };
    const found = {
      id: "driver",
      status: "warn" as const,
      title: "Driver novo da NVIDIA: 621.47",
      detail: "…",
      fix: "driver-update" as const,
    };
    const gamerChecks = vi.fn(async (online?: boolean) => ({
      ok: true,
      items: [online ? found : offline],
    }));
    const gamerFix = vi.fn(async () => ({ ok: true }));
    (window as unknown as { wincare: unknown }).wincare = { gamerChecks, gamerFix };
    render(<GameReadiness />);
    await userEvent.click(await screen.findByRole("button", { name: "Procurar driver novo" }));
    expect(gamerChecks.mock.calls.map((c) => c[0] === true)).toEqual([false, true]);
    expect(await screen.findByText("Driver novo da NVIDIA: 621.47")).toBeInTheDocument();
    expect(gamerFix).not.toHaveBeenCalled();
  });

  it("driver: sem resposta do fabricante, avisa e mantém o botão", async () => {
    const offline = {
      id: "driver",
      status: "ok" as const,
      title: "Driver de vídeo atualizado",
      detail: "…",
      fix: "driver-check" as const,
    };
    (window as unknown as { wincare: unknown }).wincare = {
      gamerChecks: vi.fn(async () => ({ ok: true, items: [offline] })),
      gamerFix: vi.fn(),
    };
    render(<GameReadiness />);
    await userEvent.click(await screen.findByRole("button", { name: "Procurar driver novo" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Não foi possível consultar o fabricante agora. Tente de novo mais tarde.",
      ),
    );
    expect(screen.getByRole("button", { name: "Procurar driver novo" })).toBeEnabled();
  });

  it("taxa do monitor: confirma antes, muda o monitor certo e o usuário pode voltar", async () => {
    const gamerFix = install();
    render(<GameReadiness />);
    const second = (await screen.findByText("Monitor 2 em 60 Hz, mas aceita 144 Hz")).closest(
      "li",
    )!;
    await userEvent.click(within(second).getByRole("button", { name: "Usar a taxa máxima" }));
    const dialog = screen.getByRole("dialog", { name: "Usar a taxa máxima do monitor?" });
    expect(gamerFix).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Usar a taxa máxima" }));
    expect(gamerFix).toHaveBeenCalledWith("refresh:\\\\.\\DISPLAY2");
    expect(await screen.findByRole("alert")).toHaveTextContent("A imagem está boa?");
    await userEvent.click(screen.getByRole("button", { name: "Voltar" }));
    expect(gamerFix).toHaveBeenLastCalledWith("refresh-undo");
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("sem resposta em 15 s, volta sozinho para a taxa anterior", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const gamerFix = install();
    render(<GameReadiness />);
    await user.click((await screen.findAllByRole("button", { name: "Usar a taxa máxima" }))[0]);
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Usar a taxa máxima" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("em 15 s");
    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    await waitFor(() => expect(gamerFix).toHaveBeenLastCalledWith("refresh-undo"));
  });

  it("sair da tela com a taxa nova sem resposta também volta", async () => {
    const gamerFix = install();
    const { unmount } = render(<GameReadiness />);
    await userEvent.click(
      (await screen.findAllByRole("button", { name: "Usar a taxa máxima" }))[0],
    );
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Usar a taxa máxima" }),
    );
    await screen.findByRole("alert");
    unmount();
    expect(gamerFix).toHaveBeenLastCalledWith("refresh-undo");
  });
});

describe("GameSessions (demonstração)", () => {
  it("resumo por jogo, evolução, Modo Jogo e avisos", async () => {
    render(<GameSessions />);
    const summary = await screen.findByRole("list", { name: "Resumo por jogo" });
    const cards = within(summary).getAllByRole("listitem");
    expect(cards.map((c) => within(c).getByRole("heading").textContent)).toEqual([
      "Counter-Strike 2",
      "Cyberpunk 2077",
      "Fortnite",
    ]);
    expect(cards[0]).toHaveTextContent("A última partida teve 14% mais FPS que as anteriores.");
    expect(cards[0]).toHaveTextContent(
      "Modo Jogo: ainda não dá para comparar. São precisas 3 partidas com e 3 sem (1 com, 2 sem até agora).",
    );
    expect(cards[1]).toHaveTextContent("10% menos FPS");
    const recent = screen.getByRole("list", { name: "Últimas partidas" });
    expect(recent).toHaveTextContent("A placa de vídeo chegou a 86 °C");
    expect(recent).toHaveTextContent("A memória da placa de vídeo encheu");
  });
});
