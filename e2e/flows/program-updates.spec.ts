import { expect, openRoute, test } from "../fixtures";

test("atualizar todos continua fora de Programas e termina com o resumo", async ({ page }) => {
  await openRoute(page, "/programas");
  const panel = page.locator("[data-wincare-program-updates]");
  await panel.getByRole("button", { name: "Procurar" }).click();
  /* A lista da demonstração demora um pouco (como o winget). */
  await page.clock.runFor(1_000);
  await panel.getByRole("button", { name: "Atualizar todos" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Atualizar todos" }).click();
  await expect(panel).toContainText("Atualizando Git (1 de 4)…");

  // Sai da tela no meio da fila.
  await page
    .getByRole("navigation")
    .first()
    .getByRole("link", { name: "Dashboard", exact: true })
    .click();
  await page.clock.runFor(8_000);
  const toast = page.getByText("Atualizações de programas: 3 atualizados, 1 falhou");
  await expect(toast).toBeVisible();
  await page.getByRole("button", { name: "Ver", exact: true }).click();

  await expect(page.getByRole("heading", { level: 1, name: "Programas" })).toBeVisible();
  const summary = panel.getByRole("status", { name: "Resumo das atualizações" });
  await expect(summary).toContainText("3 atualizados, 1 falhou");
  await expect(summary).toContainText(
    "Zoom Workplace: O programa está aberto. Feche-o e tente de novo.",
  );
  await expect(panel.getByRole("button", { name: "Tentar de novo Zoom Workplace" })).toBeVisible();
});
