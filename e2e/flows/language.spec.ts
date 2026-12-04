import { expect, openRoute, test } from "../fixtures";

test("idioma: trocar em Configurações muda a interface inteira e fica salvo", async ({ page }) => {
  await openRoute(page, "/configuracoes");
  const nav = page.getByRole("navigation").first();
  await expect(nav.getByRole("link", { name: /Configurações/ })).toBeVisible();

  await page
    .getByRole("radiogroup", { name: "Idioma" })
    .getByRole("radio", { name: "English" })
    .click();
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  await expect(nav.getByRole("link", { name: /Cleanup/ })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en-US");

  // Continua em inglês ao abrir de novo, em outra página.
  await page.reload();
  await openRoute(page, "/limpeza");
  await expect(page).toHaveTitle(/Temporary file cleanup/);
  await expect(
    page
      .getByRole("navigation")
      .first()
      .getByRole("link", { name: /Settings/ }),
  ).toBeVisible();

  await openRoute(page, "/configuracoes");
  await page
    .getByRole("radiogroup", { name: "Language" })
    .getByRole("radio", { name: "Español" })
    .click();
  await expect(page.getByRole("heading", { level: 1, name: "Configuración" })).toBeVisible();
});

test.describe("primeira abertura", () => {
  test.use({ locale: "es-MX" });

  test("segue o idioma do sistema (aqui, espanhol)", async ({ page }) => {
    await openRoute(page, "/");
    await expect(page.getByRole("heading", { level: 1, name: "Panel" })).toBeVisible();
    await expect(
      page.getByRole("region", { name: "¿Por qué mi PC está lento ahora?" }),
    ).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "es-ES");
  });
});
