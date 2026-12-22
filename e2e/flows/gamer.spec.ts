import { expect, openRoute, test } from "../fixtures";

test.describe("Gamer (jogo de demonstração)", () => {
  test.beforeEach(async ({ page }) => {
    await openRoute(page, "/gamer");
  });

  test("menu leva à aba e o painel ao vivo mostra o jogo", async ({ page }) => {
    await expect(page.getByRole("heading", { level: 1, name: "Jogos" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Jogos" })).toHaveAttribute("aria-current", "page");
    const live = page.locator("[data-wincare-gamer-live]");
    await expect(live.getByRole("heading", { name: "Counter-Strike 2" })).toBeVisible();
    await expect(live.getByTestId("gamer-fps")).toHaveText(/^\d{3}$/);
    await live.getByText("Detalhes técnicos").click();
    await expect(live.getByRole("img", { name: /Tempo de quadro dos últimos/ })).toBeVisible();
    await expect(live.getByText("Limitado pela placa de vídeo")).toBeVisible();
  });

  test("Modo Jogo liga e desliga", async ({ page }) => {
    const card = page.locator("[data-wincare-game-mode]");
    await card.getByRole("button", { name: "Ligar Modo Jogo" }).click();
    await expect(card.getByText("Ligado", { exact: true })).toBeVisible();
    await expect(page.locator("[data-wincare-gamer-live]").getByText("Modo Jogo")).toBeVisible();
    await card.getByRole("button", { name: "Desligar Modo Jogo" }).click();
    await expect(card.getByText("Desligado", { exact: true })).toBeVisible();
  });

  test("PC pronto para jogar: corrigir um ponto", async ({ page }) => {
    const card = page.locator("[data-wincare-game-readiness]");
    await expect(card.getByText("2 pontos para ajustar")).toBeVisible();
    await card.getByRole("button", { name: "Desligar a gravação" }).click();
    await expect(card.getByText("1 ponto para ajustar")).toBeVisible();
  });

  test("partidas, jogos instalados e ping", async ({ page }) => {
    const sessions = page.locator("[data-wincare-game-sessions]");
    await expect(
      sessions.getByRole("list", { name: "Resumo por jogo" }).getByRole("listitem"),
    ).toHaveCount(3);
    await expect(page.locator("[data-wincare-game-library]").getByText("5 jogos")).toBeVisible();

    const ping = page.locator("[data-wincare-game-ping]");
    await ping.getByRole("button", { name: "Medir o atraso" }).click();
    await expect(ping.getByRole("listitem").filter({ hasText: "São Paulo" })).toContainText(
      "14 ms",
    );
  });
});
