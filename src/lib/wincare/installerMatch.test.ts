import { describe, expect, it } from "vitest";

import { matchScore, nameTokens, programForInstaller } from "./installerMatch";
import type { InstalledProgram } from "./types";

const program = (name: string, id = name): InstalledProgram => ({
  id,
  name,
  publisher: "Editora",
  version: "1.0",
  installDate: null,
  sizeBytes: 0,
  installLocation: "",
  scope: "machine",
  critical: false,
  icon: null,
});

const installed = [
  program("MSI Afterburner 4.6.5"),
  program("CrystalDiskMark 8.0.6 Shizuku Edition"),
  program("XAMPP"),
  program("Google Chrome"),
  program("7-Zip 24.08 (x64)"),
  program("Microsoft Visual C++ 2015-2022 Redistributable (x64)"),
  program("Discord"),
];

const match = (file: string) => programForInstaller(file, installed)?.name ?? null;

describe("nameTokens", () => {
  it("separa CamelCase, tira versão, extensão e palavras de instalador", () => {
    expect(nameTokens("MSIAfterburnerSetup465.zip")).toEqual(["msi", "afterburner"]);
    expect(nameTokens("CrystalDiskMark8_0_6Shizuku.zip")).toEqual([
      "crystal",
      "disk",
      "mark",
      "shizuku",
    ]);
    expect(nameTokens("ChromeSetup-x64-v120.exe")).toEqual(["chrome"]);
  });
});

describe("programForInstaller", () => {
  it("acha o programa certo pelo nome do instalador", () => {
    expect(match("MSIAfterburnerSetup.zip")).toBe("MSI Afterburner 4.6.5");
    expect(match("CrystalDiskMark8_0_6Shizuku.zip")).toBe("CrystalDiskMark 8.0.6 Shizuku Edition");
    expect(match("xampp.rar")).toBe("XAMPP");
    expect(match("DiscordSetup.exe")).toBe("Discord");
  });

  it("não chuta quando nada corresponde", () => {
    expect(match("fotos-ferias.zip")).toBeNull();
    expect(match("setup.exe")).toBeNull();
    expect(match("x64.msi")).toBeNull();
    expect(match("VC_redist.x64.exe")).toBeNull();
  });

  it("empate entre dois programas diferentes: não escolhe nenhum", () => {
    const twins = [program("Foobar Player"), program("Foobar Studio")];
    expect(programForInstaller("foobar.exe", twins)).toBeNull();
  });

  it("nomes curtos demais não casam por pedaço", () => {
    expect(matchScore("go.zip", "Google Chrome")).toBe(0);
  });
});
