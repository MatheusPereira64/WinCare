import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { Resource } from "@/lib/wincare/useResource";
import { ChartSkeleton, LoadingState, ResourceView } from "./States";

function resource(data: string | undefined): Resource<string> {
  return {
    data,
    status: data === undefined ? "loading" : "ready",
    error: null,
    refreshing: false,
    reload: async () => data,
    setData: () => undefined,
  };
}

function View({ data }: { data: string | undefined }) {
  return (
    <ResourceView
      resource={resource(data)}
      loading={<LoadingState label="Lendo…" />}
      errorTitle="Falhou"
    >
      {(value) => <p>{value}</p>}
    </ResourceView>
  );
}

describe("LoadingState", () => {
  it("anuncia a frase e mostra esqueleto com brilho", () => {
    const { container } = render(<LoadingState label="Lendo os programas…" rows={2} />);
    expect(screen.getByRole("status")).toHaveTextContent("Lendo os programas…");
    expect(container.querySelectorAll(".skeleton-shimmer").length).toBeGreaterThan(0);
  });
});

describe("ResourceView", () => {
  it("conteúdo que chega depois do carregamento entra suave", () => {
    const { rerender } = render(<View data={undefined} />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    rerender(<View data="pronto" />);
    expect(screen.getByText("pronto").parentElement).toHaveClass("animate-content-in");
  });

  it("dados que já estavam prontos aparecem direto, sem animar", () => {
    render(<View data="em cache" />);
    expect(screen.getByText("em cache").parentElement).not.toHaveClass("animate-content-in");
  });
});

describe("ChartSkeleton", () => {
  it("reserva a altura do gráfico final", () => {
    const { container } = render(<ChartSkeleton height={240} />);
    expect(container.firstElementChild).toHaveStyle({ height: "240px" });
  });
});
