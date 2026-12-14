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

const region = (name: string) => screen.getByRole("region", { name });
const trashButton = (list: string) =>
  within(region(list)).getByRole("button", { name: /para a Lixeira/ });

describe("ForgottenFiles: seleção", () => {
  it("nada vem marcado ao abrir", async () => {
    render(<ForgottenFiles />);
    await screen.findByText("xampp.rar");
    for (const box of screen.getAllByRole("checkbox", { name: /^Selecionar (?!todos)/ })) {
      expect(box).not.toBeChecked();
    }
    expect(trashButton("Instaladores já usados")).toBeDisabled();
    expect(trashButton("Downloads antigos")).toBeDisabled();
  });

  it("selecionar todos marca só a própria lista; as listas não se misturam", async () => {
    render(<ForgottenFiles />);
    await screen.findByText("xampp.rar");
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Selecionar todos em Instaladores já usados" }),
    );
    expect(trashButton("Instaladores já usados")).toHaveTextContent("Mover 3 arquivos");
    expect(screen.getByRole("checkbox", { name: "Selecionar video.mp4" })).not.toBeChecked();
    expect(trashButton("Downloads antigos")).toBeDisabled();

    // Marcar um download não muda a conta dos instaladores.
    await userEvent.click(screen.getByRole("checkbox", { name: "Selecionar video.mp4" }));
    expect(trashButton("Downloads antigos")).toHaveTextContent("Mover 1 arquivo para a Lixeira");
    expect(trashButton("Instaladores já usados")).toHaveTextContent("Mover 3 arquivos");

    await userEvent.click(trashButton("Downloads antigos"));
    const dialog = await screen.findByRole("dialog", { name: "Mover para a Lixeira?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Mover para a Lixeira" }));
    await waitFor(() =>
      expect(mocks.trashItems).toHaveBeenCalledWith(["id-video.mp4"], "forgotten"),
    );
  });

  it("selecionar todos fica parcial quando só alguns estão marcados e desmarca tudo", async () => {
    render(<ForgottenFiles />);
    await screen.findByText("xampp.rar");
    const all = screen.getByRole("checkbox", {
      name: "Selecionar todos em Instaladores já usados",
    });
    await userEvent.click(screen.getByRole("checkbox", { name: "Selecionar xampp.rar" }));
    expect(all).toHaveAttribute("data-state", "indeterminate");
    await userEvent.click(all);
    expect(all).toBeChecked();
    await userEvent.click(all);
    expect(all).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Selecionar xampp.rar" })).not.toBeChecked();
  });

  it("com filtro, selecionar todos pega só o visível e só ele vai para a Lixeira", async () => {
    render(<ForgottenFiles />);
    await screen.findByText("xampp.rar");
    await userEvent.click(screen.getByRole("radio", { name: "100 MB ou mais" }));
    expect(screen.queryByText("tool-setup.exe")).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Selecionar todos em Instaladores já usados" }),
    );
    await userEvent.click(trashButton("Instaladores já usados"));
    const dialog = await screen.findByRole("dialog", { name: "Mover para a Lixeira?" });
    expect(dialog).toHaveTextContent("1 arquivo vai para a Lixeira (180,0 MB)");
    await userEvent.click(within(dialog).getByRole("button", { name: "Mover para a Lixeira" }));
    await waitFor(() =>
      expect(mocks.trashItems).toHaveBeenCalledWith(["id-xampp.rar"], "forgotten"),
    );
  });

  it("ordena por nome", async () => {
    render(<ForgottenFiles />);
    await screen.findByText("xampp.rar");
    await userEvent.click(screen.getByRole("radio", { name: "Nome" }));
    const names = within(screen.getByRole("list", { name: "Instaladores já usados" }))
      .getAllByRole("checkbox")
      .map((c) => c.getAttribute("aria-label")?.replace("Selecionar ", ""));
    expect(names).toEqual(["MSIAfterburnerSetup.zip", "tool-setup.exe", "xampp.rar"]);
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

  it("num arquivo marcado, manda os selecionados daquela lista de uma vez", async () => {
    render(<ForgottenFiles />);
    await screen.findByText("video.mp4");
    // Um instalador marcado não entra na conta dos downloads antigos.
    await userEvent.click(screen.getByRole("checkbox", { name: "Selecionar xampp.rar" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Selecionar video.mp4" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Selecionar nota.pdf" }));
    await userEvent.click(screen.getByRole("button", { name: "Mais opções para video.mp4" }));
    const menu = await screen.findByRole("menu");
    await userEvent.click(
      await within(menu).findByRole("menuitem", {
        name: /Mover os 2 selecionados para a Lixeira/,
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Mover para a Lixeira?" });
    expect(dialog).toHaveTextContent("2 arquivos vão para a Lixeira");
    await userEvent.click(within(dialog).getByRole("button", { name: "Mover para a Lixeira" }));
    await waitFor(() => expect(mocks.trashItems).toHaveBeenCalled());
    expect([...mocks.trashItems.mock.calls[0][0]].sort()).toEqual(["id-nota.pdf", "id-video.mp4"]);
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
