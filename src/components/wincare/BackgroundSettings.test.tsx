import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

// Os links ("Resolver", "Abrir") só navegam; aqui basta um <a>.
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

import { BackgroundSettings } from "./BackgroundSettings";

/** Leituras com atraso simulado: folga para máquina lenta/CI carregado. */
const WAIT = { timeout: 3000 };

// Muitos cliques com userEvent: com os arquivos rodando em paralelo passa dos 5 s padrão.
describe("BackgroundSettings", { timeout: 20_000 }, () => {
  it("lista o alerta de disco com problema primeiro, ligado, com a última leitura", async () => {
    render(<BackgroundSettings />);
    const first = await screen.findByRole("checkbox", { name: /Disco com problema/ }, WAIT);
    expect(first).toBeChecked();
    const all = screen.getAllByRole("checkbox");
    expect(all[0]).toBe(first);
    expect(screen.getByText(/Atenção ou Risco de falha/)).toBeInTheDocument();
    expect(screen.getByText(/2 discos sem problema no Windows/)).toBeInTheDocument();
  });
});
