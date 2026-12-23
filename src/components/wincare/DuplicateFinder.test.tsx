import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { DuplicateFinder } from "./DuplicateFinder";

const file = (id: string, modifiedAt: number) => ({
  id,
  name: "a.zip",
  path: `C:\\${id}\\a.zip`,
  modifiedAt,
});

vi.mock("@/lib/wincare/explorer", () => ({
  duplicatesStart: vi.fn(),
  revealItem: vi.fn(),
  trashItems: vi.fn(),
  duplicatesStatus: vi.fn(async () => ({
    state: "done",
    wastedBytes: 200,
    groups: [
      {
        id: "g1",
        sizeBytes: 100,
        wastedBytes: 200,
        files: [file("nova", 3000), file("meio", 2000), file("velha", 1000)],
      },
    ],
  })),
}));

const marked = () =>
  screen
    .getAllByRole("checkbox")
    .filter((box) => box.getAttribute("aria-checked") === "true")
    .map((box) => box.getAttribute("aria-label"));

describe("DuplicateFinder", () => {
  it("nada vem marcado; Selecionar todos deixa sempre uma cópia", async () => {
    const user = userEvent.setup();
    render(<DuplicateFinder version={1} onChanged={() => {}} />);
    await screen.findByRole("list", { name: "Grupos de arquivos duplicados" });
    expect(marked()).toEqual([]);
    expect(screen.getByRole("button", { name: "Mover para a Lixeira" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Selecionar todos" }));
    expect(marked()).toEqual([
      "Remover a cópia em C:\\meio\\a.zip",
      "Remover a cópia em C:\\velha\\a.zip",
    ]);

    // Com tudo marcado, trocar a cópia que fica troca a marcação junto.
    await user.click(screen.getByRole("radio", { name: "A mais antiga" }));
    expect(marked()).toEqual([
      "Remover a cópia em C:\\nova\\a.zip",
      "Remover a cópia em C:\\meio\\a.zip",
    ]);

    await user.click(screen.getByRole("button", { name: "Desmarcar todos" }));
    expect(marked()).toEqual([]);

    // Sem nada marcado, trocar a cópia que fica não marca nada.
    await user.click(screen.getByRole("radio", { name: "A mais nova" }));
    expect(marked()).toEqual([]);
  });
});
