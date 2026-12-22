import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";

import { BrowserCleaner } from "./BrowserCleaner";

vi.mock("sonner", () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

describe("BrowserCleaner (demonstração)", () => {
  it("analisa e mostra o total encontrado por aplicativo", async () => {
    render(<BrowserCleaner />);
    expect(await screen.findByText("Dá para liberar até")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Ver detalhes de Google Chrome" }),
    ).toBeInTheDocument();
  });

  it("limpar pede confirmação listando o que será apagado e conclui", async () => {
    render(<BrowserCleaner />);
    await userEvent.click(await screen.findByRole("button", { name: "Selecionar todos" }));
    const clean = await screen.findByRole("button", { name: /^Limpar \d/ });
    await userEvent.click(clean);
    const dialog = await screen.findByRole("dialog", { name: /^Limpar .+\?$/ });
    expect(within(dialog).getAllByRole("listitem").length).toBeGreaterThan(0);
    expect(dialog).not.toHaveTextContent("Cookies e histórico não podem ser recuperados");
    await userEvent.click(within(dialog).getByRole("button", { name: "Limpar agora" }));
    // A limpeza de demonstração leva ~1 s de propósito.
    await waitFor(
      () =>
        expect(toast.success).toHaveBeenCalledWith(
          expect.stringMatching(/liberados$/),
          expect.anything(),
        ),
      { timeout: 3000 },
    );
  });

  it("nada vem marcado, e cookies e histórico ficam fora de Selecionar todos", async () => {
    render(<BrowserCleaner />);
    await screen.findByText("Nada selecionado");
    expect(screen.getByRole("button", { name: "Limpar selecionados" })).toBeDisabled();
    for (const box of screen.getAllByRole("checkbox")) expect(box).not.toBeChecked();

    await userEvent.click(screen.getByRole("button", { name: "Selecionar todos" }));
    await userEvent.click(screen.getByRole("button", { name: "Ver detalhes de Google Chrome" }));
    const group = screen.getByRole("group", { name: "Itens de Google Chrome" });
    for (const box of within(group).getAllByRole("checkbox", { name: /Cookies|Histórico/ }))
      expect(box).not.toBeChecked();
    for (const box of within(group).getAllByRole("checkbox", { name: /Cache/ }))
      expect(box).toBeChecked();

    await userEvent.click(screen.getByRole("button", { name: "Desmarcar todos" }));
    expect(screen.getByRole("button", { name: "Limpar selecionados" })).toBeDisabled();
  });

  it("os temporários estão na lista e podem ser marcados sozinhos", async () => {
    render(<BrowserCleaner />);
    await userEvent.click(
      await screen.findByRole("checkbox", { name: "Selecionar Arquivos temporários" }),
    );
    await userEvent.click(screen.getByRole("button", { name: /^Limpar \d/ }));
    const dialog = await screen.findByRole("dialog", { name: /^Limpar .+\?$/ });
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(1);
    expect(dialog).toHaveTextContent("Arquivos temporários");
  });
});
