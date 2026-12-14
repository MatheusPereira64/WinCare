import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ForgottenItem, ForgottenResult } from "@/lib/wincare/explorer";
import type { InstalledProgram } from "@/lib/wincare/types";
import { ForgottenFiles } from "./ForgottenFiles";

const MB = 1024 ** 2;
const item = (name: string, mb: number, category: ForgottenItem["category"]): ForgottenItem => ({
  id: `id-${name}`,
  name,
  path: `C:\\Users\\teste\\Downloads\\${name}`,
  where: "Downloads",
  sizeBytes: mb * MB,
  modifiedAt: Date.UTC(2025, 0, 1),
  category,
});

const RESULT: ForgottenResult = {
  ok: true,
  age: "180d",
  installers: [
    item("MSIAfterburnerSetup.zip", 60, "installer"),
    item("xampp.rar", 180, "installer"),
    item("tool-setup.exe", 3, "installer"),
  ],
  oldDownloads: [item("video.mp4", 1500, "video"), item("nota.pdf", 1, "document")],
  installersBytes: 243 * MB,
  oldDownloadsBytes: 1501 * MB,
};

const program = (name: string, id: string): InstalledProgram => ({
  id,
  name,
  publisher: "Editora",
  version: "4.6.5",
  installDate: null,
  sizeBytes: 0,
  installLocation: "",
  scope: "machine",
  critical: false,
  icon: null,
});

const mocks = vi.hoisted(() => ({
  forgottenFiles: vi.fn(),
  trashItems: vi.fn(),
  revealItem: vi.fn(),
  listPrograms: vi.fn(),
  wizard: vi.fn(),
}));

vi.mock("@/lib/wincare/explorer", async (orig) => ({
  ...(await orig<typeof import("@/lib/wincare/explorer")>()),
  forgottenFiles: mocks.forgottenFiles,
  trashItems: mocks.trashItems,
  revealItem: mocks.revealItem,
}));
vi.mock("@/lib/wincare/bridge", async (orig) => ({
  ...(await orig<typeof import("@/lib/wincare/bridge")>()),
  listPrograms: mocks.listPrograms,
}));
// O assistente real é testado em ProgramUninstaller.test.tsx; aqui só importa qual programa chega.
vi.mock("./ProgramUninstaller", () => ({
  UninstallWizard: (props: { program: InstalledProgram }) => {
    mocks.wizard(props.program);
    return <div role="dialog" aria-label={`Assistente ${props.program.name}`} />;
  },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.forgottenFiles.mockResolvedValue(RESULT);
  mocks.trashItems.mockResolvedValue({ removed: 1, freedBytes: 0, failed: [] });
  mocks.listPrograms.mockResolvedValue({
    ok: true,
    items: [program("MSI Afterburner 4.6.5", "msi"), program("XAMPP", "xampp")],
  });
});

describe("ForgottenFiles: filtro por tamanho e ordem", () => {
  it("filtra as duas listas e só manda para a Lixeira o que está visível", async () => {
    render(<ForgottenFiles />);
    await screen.findByText("xampp.rar");

    await userEvent.click(screen.getByRole("radio", { name: "100 MB ou mais" }));
    expect(screen.queryByText("tool-setup.exe")).not.toBeInTheDocument();
    expect(screen.queryByText("MSIAfterburnerSetup.zip")).not.toBeInTheDocument();
    expect(screen.queryByText("nota.pdf")).not.toBeInTheDocument();
    expect(screen.getByText("xampp.rar")).toBeInTheDocument();
    expect(screen.getByText("video.mp4")).toBeInTheDocument();

    // Os 3 instaladores vêm marcados; com o filtro, só o xampp (visível) sai.
    await userEvent.click(screen.getByRole("button", { name: /Mover 1 arquivo para a Lixeira/ }));
    const dialog = await screen.findByRole("dialog", { name: "Mover para a Lixeira?" });
    expect(dialog).toHaveTextContent("1 arquivo vai para a Lixeira (180,0 MB)");
    await userEvent.click(within(dialog).getByRole("button", { name: "Mover para a Lixeira" }));
    await waitFor(() => expect(mocks.trashItems).toHaveBeenCalled());
    expect(mocks.trashItems).toHaveBeenCalledWith(["id-xampp.rar"], "forgotten");
  });

  it("ordena por nome", async () => {
    render(<ForgottenFiles />);
    await screen.findByText("xampp.rar");
    await userEvent.click(screen.getByRole("radio", { name: "Nome" }));
    const names = screen
      .getAllByRole("checkbox", { name: /^Selecionar / })
      .map((c) => c.getAttribute("aria-label")?.replace("Selecionar ", ""));
    expect(names.slice(0, 3)).toEqual(["MSIAfterburnerSetup.zip", "tool-setup.exe", "xampp.rar"]);
  });
});

describe("ForgottenFiles: menu de contexto", () => {
  it("clique direito oferece desinstalar só o programa correspondente", async () => {
    render(<ForgottenFiles />);
    const row = (await screen.findByText("MSIAfterburnerSetup.zip")).closest("li")!;
    fireEvent.contextMenu(row, { clientX: 100, clientY: 100 });

    const menu = await screen.findByRole("menu");
    const uninstall = await within(menu).findByRole("menuitem", {
      name: /Desinstalar MSI Afterburner 4\.6\.5/,
    });
    await userEvent.click(uninstall);

    expect(await screen.findByRole("dialog", { name: "Assistente MSI Afterburner 4.6.5" }));
    expect(mocks.wizard).toHaveBeenLastCalledWith(expect.objectContaining({ id: "msi" }));
    // Desinstalar não apaga o arquivo.
    expect(mocks.trashItems).not.toHaveBeenCalled();
  });

  it("arquivo que não é de programa instalado: só a opção de mandar para a Lixeira", async () => {
    render(<ForgottenFiles />);
    await screen.findByText("nota.pdf");
    await userEvent.click(screen.getByRole("button", { name: "Mais opções para nota.pdf" }));
    const menu = await screen.findByRole("menu");
    await within(menu).findByRole("menuitem", { name: /Mover para a Lixeira/ });
    expect(within(menu).queryByRole("menuitem", { name: /Desinstalar/ })).not.toBeInTheDocument();
    // nota.pdf não está marcado: não oferece mandar os selecionados.
    expect(within(menu).queryByRole("menuitem", { name: /selecionados/ })).not.toBeInTheDocument();

    await userEvent.click(within(menu).getByRole("menuitem", { name: /Mover para a Lixeira/ }));
    const dialog = await screen.findByRole("dialog", { name: "Mover para a Lixeira?" });
    expect(dialog).toHaveTextContent("nota.pdf");
    expect(dialog).toHaveTextContent("1 arquivo vai para a Lixeira (1,0 MB)");
    await userEvent.click(within(dialog).getByRole("button", { name: "Mover para a Lixeira" }));
    await waitFor(() =>
      expect(mocks.trashItems).toHaveBeenCalledWith(["id-nota.pdf"], "forgotten"),
    );
    expect(mocks.wizard).not.toHaveBeenCalled();
  });

  it("num arquivo marcado, manda todos os selecionados de uma vez", async () => {
    render(<ForgottenFiles />);
    await screen.findByText("video.mp4");
    // Marca também um download antigo (os 3 instaladores já vêm marcados).
    await userEvent.click(screen.getByRole("checkbox", { name: "Selecionar video.mp4" }));
    await userEvent.click(screen.getByRole("button", { name: "Mais opções para video.mp4" }));
    const menu = await screen.findByRole("menu");
    await userEvent.click(
      await within(menu).findByRole("menuitem", {
        name: /Mover os 4 selecionados para a Lixeira/,
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Mover para a Lixeira?" });
    expect(dialog).toHaveTextContent("4 arquivos vão para a Lixeira");
    await userEvent.click(within(dialog).getByRole("button", { name: "Mover para a Lixeira" }));
    await waitFor(() => expect(mocks.trashItems).toHaveBeenCalled());
    expect([...mocks.trashItems.mock.calls[0][0]].sort()).toEqual(
      ["id-MSIAfterburnerSetup.zip", "id-tool-setup.exe", "id-video.mp4", "id-xampp.rar"].sort(),
    );
  });

  it("instalador de programa: desinstalar e também mandar o arquivo para a Lixeira", async () => {
    render(<ForgottenFiles />);
    await screen.findByText("xampp.rar");
    await userEvent.click(screen.getByRole("button", { name: "Mais opções para xampp.rar" }));
    const menu = await screen.findByRole("menu");
    await within(menu).findByRole("menuitem", { name: /Desinstalar XAMPP/ });
    expect(within(menu).getByRole("menuitem", { name: /^Mover para a Lixeira/ })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });

  it("falha ao ler os programas: avisa e não oferece desinstalar", async () => {
    mocks.listPrograms.mockResolvedValue({ ok: false, reason: "erro", items: [] });
    render(<ForgottenFiles />);
    await screen.findByText("xampp.rar");
    await userEvent.click(screen.getByRole("button", { name: "Mais opções para xampp.rar" }));
    expect(
      await screen.findByRole("menuitem", { name: /Não foi possível ler os programas instalados/ }),
    ).toHaveAttribute("aria-disabled", "true");
  });
});
