import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { ProgramUninstaller } from "./ProgramUninstaller";

// A demonstração leva 600 ms para listar; com os arquivos rodando em paralelo, o 1 s
// padrão do findBy (e os 5 s do teste) ficam no limite.
describe("ProgramUninstaller (demonstração)", { timeout: 20_000 }, () => {
  it("lista os programas instalados com tamanho", async () => {
    render(<ProgramUninstaller />);
    const list = await screen.findByRole("list", { name: /programas/i }, { timeout: 5000 });
    expect(within(list).getByText("Blender")).toBeInTheDocument();
    expect(within(list).getByText("Discord")).toBeInTheDocument();
  });

  it("desinstalar abre o assistente para o programa escolhido", async () => {
    render(<ProgramUninstaller />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Desinstalar Blender" }, { timeout: 5000 }),
    );
    const dialog = await screen.findByRole("dialog", {}, { timeout: 5000 });
    expect(dialog).toHaveTextContent("Blender");
    expect(within(dialog).getByRole("button", { name: /Abrir desinstalador/ })).toBeInTheDocument();
  });
});
