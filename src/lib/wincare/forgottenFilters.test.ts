import { describe, expect, it } from "vitest";

import type { ForgottenItem } from "./explorer";
import { arrangeFiles } from "./forgottenFilters";

const MB = 1024 ** 2;
const file = (name: string, mb: number, daysAgo: number): ForgottenItem => ({
  id: name,
  name,
  path: `C:\\Downloads\\${name}`,
  where: "Downloads",
  sizeBytes: mb * MB,
  modifiedAt: Date.UTC(2026, 0, 1) - daysAgo * 86_400_000,
  category: "installer",
});

const items = [
  file("setup2.exe", 5, 10),
  file("setup10.exe", 150, 400),
  file("Jogo.iso", 4096, 30),
  file("driver.msi", 12, 200),
];

describe("arrangeFiles", () => {
  it("filtra pelo tamanho mínimo", () => {
    const names = (size: Parameters<typeof arrangeFiles>[1]) =>
      arrangeFiles(items, size, "size").map((i) => i.name);
    expect(names("all")).toHaveLength(4);
    expect(names("10mb")).toEqual(["Jogo.iso", "setup10.exe", "driver.msi"]);
    expect(names("100mb")).toEqual(["Jogo.iso", "setup10.exe"]);
    expect(names("1gb")).toEqual(["Jogo.iso"]);
  });

  it("ordena por mais antigos e por nome (números em ordem natural)", () => {
    expect(arrangeFiles(items, "all", "old").map((i) => i.name)).toEqual([
      "setup10.exe",
      "driver.msi",
      "Jogo.iso",
      "setup2.exe",
    ]);
    expect(arrangeFiles(items, "all", "name").map((i) => i.name)).toEqual([
      "driver.msi",
      "Jogo.iso",
      "setup2.exe",
      "setup10.exe",
    ]);
  });

  it("não altera a lista original", () => {
    const before = items.map((i) => i.name);
    arrangeFiles(items, "100mb", "name");
    expect(items.map((i) => i.name)).toEqual(before);
  });
});
