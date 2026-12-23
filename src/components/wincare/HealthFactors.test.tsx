import type { ReactNode } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { computeHealth } from "@/lib/wincare/health";
import type { Recommendation } from "@/lib/wincare/recommendations";
import { HealthFactors } from "./HealthFactors";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

const BOOT: Recommendation = {
  id: "boot-heavy",
  severity: "critical",
  title: "Inicialização pesada",
  detail: "Muitos programas abrem com o Windows.",
  action: { label: "Revisar inicialização", to: "/inicializacao" },
};
const SPACE: Recommendation = {
  id: "disk-E:",
  severity: "warning",
  title: "Pouco espaço livre em E:",
  detail: "85% usados.",
  action: { label: "Ver o que ocupa espaço", to: "/disco" },
};

describe("HealthFactors", () => {
  it("abre a lista sem nenhum item aberto; clicar mostra o conselho, a nota e a ação", async () => {
    const user = userEvent.setup();
    render(<HealthFactors health={computeHealth([BOOT, SPACE])} />);
    expect(screen.queryByRole("list")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Por que 71\?/ }));
    const list = within(screen.getByRole("list", { name: "O que tirou pontos" }));
    const boot = list.getByRole("button", { name: /Inicialização pesada/ });
    const space = list.getByRole("button", { name: /Pouco espaço livre em E:/ });
    expect(boot).toHaveAttribute("aria-expanded", "false");
    expect(space).toHaveAttribute("aria-expanded", "false");
    expect(list.queryByRole("link")).not.toBeInTheDocument();

    await user.click(boot);
    expect(list.getByText(BOOT.detail)).toBeInTheDocument();
    expect(list.getByText("Resolvendo isto, a nota pode ir de 71 para 92.")).toBeInTheDocument();
    expect(list.getByRole("link", { name: "Revisar inicialização" })).toHaveAttribute(
      "href",
      "/inicializacao",
    );

    // Um por vez, e clicar de novo fecha.
    await user.click(space);
    expect(boot).toHaveAttribute("aria-expanded", "false");
    expect(list.getAllByRole("link")).toHaveLength(1);
    await user.click(space);
    expect(list.queryByRole("link")).not.toBeInTheDocument();
  });

  it("clicar no pedaço da barra abre o item dele", async () => {
    const user = userEvent.setup();
    const { container } = render(<HealthFactors health={computeHealth([BOOT, SPACE])} />);
    await user.click(screen.getByRole("button", { name: /Por que 71\?/ }));
    await user.click(container.querySelector('[data-factor="disk-E:"]')!);
    expect(screen.getByText(SPACE.detail)).toBeInTheDocument();
  });

  it("diz o que não deu para verificar mesmo sem pontos perdidos", () => {
    render(<HealthFactors health={computeHealth([], ["antivirus", "startup"])} />);
    expect(
      screen.getByText("Não deu para verificar: antivírus, inicialização."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
