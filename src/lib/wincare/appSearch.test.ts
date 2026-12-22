import { describe, expect, it } from "vitest";

import { searchApp } from "./appSearch";
import { TOOLS } from "./tools";
import { workspaceFor } from "./workspace";

describe("busca do app", () => {
  it("acha telas sem depender de acento nem de maiúscula", () => {
    expect(searchApp("INICIALIZACAO")[0]).toMatchObject({ kind: "page", to: "/inicializacao" });
  });

  it("acha ajustes pelo que tem dentro da seção", () => {
    expect(searchApp("idioma").find((r) => r.kind === "settings")?.settings).toBe("general");
  });

  it("acha toda ferramenta pelo próprio nome", () => {
    for (const tool of TOOLS) {
      expect(
        searchApp(tool.name, 50).some((r) => r.id === `tool:${tool.id}`),
        tool.id,
      ).toBe(true);
    }
  });

  it("sem texto mostra telas; sem resultado devolve vazio", () => {
    expect(searchApp("").every((r) => r.kind === "page")).toBe(true);
    expect(searchApp("xyzabc")).toEqual([]);
  });
});

describe("Home e Admin Console", () => {
  it("o modo segue a tela, e telas dos dois lados mantêm o atual", () => {
    expect(workspaceFor("/console", "home")).toBe("admin");
    expect(workspaceFor("/logs", "admin")).toBe("admin");
    expect(workspaceFor("/logs", "home")).toBe("home");
    expect(workspaceFor("/limpeza", "admin")).toBe("home");
  });
});
