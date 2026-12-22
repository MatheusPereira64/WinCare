import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { securityStatus } from "@/lib/wincare/systemTools";
import { ProtectionHero } from "./SecurityOverview";

vi.mock("@/lib/wincare/systemTools", async (original) => ({
  ...(await original<typeof import("@/lib/wincare/systemTools")>()),
  securityStatus: vi.fn(),
}));

const BASE = {
  ok: true,
  defender: null,
  otherAntivirus: [],
  firewall: [{ id: "public", name: "Público", enabled: true }],
  uacEnabled: true,
  smartScreen: "Warn",
};
const show = (patch: object) => {
  vi.mocked(securityStatus).mockResolvedValue({ ...BASE, ...patch } as never);
  render(<ProtectionHero />);
};
const heading = () => screen.findByRole("heading", undefined, { timeout: 5000 });

describe("ProtectionHero", () => {
  it("sem saber do antivírus, não diz que está protegido", async () => {
    show({});
    expect(await heading()).toHaveTextContent("Não deu para confirmar o seu antivírus");
  });

  it("antivírus ligado e o resto em ordem: protegido", async () => {
    show({ otherAntivirus: [{ name: "Outro", enabled: true }] });
    expect(await heading()).toHaveTextContent("Seu PC está protegido");
  });

  it("firewall desligado: conta e oferece resolver", async () => {
    show({
      otherAntivirus: [{ name: "Outro", enabled: true }],
      firewall: [{ id: "public", name: "Público", enabled: false }],
    });
    expect(await heading()).toHaveTextContent("1 defesa precisa de atenção");
    expect(screen.getByRole("button", { name: "Resolver" })).toBeInTheDocument();
  });
});
