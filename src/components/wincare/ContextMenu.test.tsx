import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { ContextMenu, type ContextMenuItem } from "./ContextMenu";

function Harness({ items }: { items: ContextMenuItem[] }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  return (
    <div style={{ height: 2000 }}>
      <button type="button" onClick={() => setAt({ x: 10, y: 10 })}>
        Abrir A
      </button>
      <button type="button" onClick={() => setAt({ x: 50, y: 50 })}>
        Abrir B
      </button>
      <ContextMenu at={at} label="Opções" items={items} onClose={() => setAt(null)} />
    </div>
  );
}

const items = (onSelect = vi.fn()): ContextMenuItem[] => [
  { id: "off", label: "Desativado", disabled: true },
  { id: "one", label: "Primeiro", onSelect },
  { id: "two", label: "Segundo" },
];

describe("ContextMenu", () => {
  it("foca o primeiro item ativo, navega com setas e escolhe com Enter", async () => {
    const onSelect = vi.fn();
    render(<Harness items={items(onSelect)} />);
    await userEvent.click(screen.getByRole("button", { name: "Abrir A" }));
    expect(screen.getByRole("menuitem", { name: "Primeiro" })).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: "Segundo" })).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: "Primeiro" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalledOnce();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("Esc fecha e devolve o foco a quem abriu", async () => {
    render(<Harness items={items()} />);
    const trigger = screen.getByRole("button", { name: "Abrir A" });
    await userEvent.click(trigger);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("Esc fecha mesmo com o foco fora do menu", async () => {
    render(<Harness items={items()} />);
    await userEvent.click(screen.getByRole("button", { name: "Abrir A" }));
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("clicar em outro botão com o menu aberto abre o novo, sem roubar o foco", async () => {
    render(<Harness items={items()} />);
    await userEvent.click(screen.getByRole("button", { name: "Abrir A" }));
    const b = screen.getByRole("button", { name: "Abrir B" });
    const focusA = vi.spyOn(screen.getByRole("button", { name: "Abrir A" }), "focus");
    await userEvent.click(b);
    expect(screen.getByRole("menu")).toBeInTheDocument();
    expect(focusA).not.toHaveBeenCalled();
  });

  it("item desativado não faz nada", async () => {
    render(<Harness items={items()} />);
    await userEvent.click(screen.getByRole("button", { name: "Abrir A" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Desativado" }));
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });
});
