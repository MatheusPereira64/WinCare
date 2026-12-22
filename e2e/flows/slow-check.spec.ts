import { expect, openRoute, test } from "../fixtures";

test("verificar meu PC: mede, mostra as causas e encerra o app com confirmação", async ({
  page,
}) => {
  await openRoute(page, "/");
  await page.getByRole("button", { name: "Verificar meu PC" }).click();
  await expect(page.getByRole("progressbar", { name: "Verificando o PC" })).toBeVisible();
  /* A demonstração mede pelo mesmo tempo do app (~15 s): adianta o relógio. */
  await page.clock.runFor(16_000);

  const card = page.getByRole("region", { name: "O que resolver" });
  const all = card.getByRole("button", { name: /^Ver todos/ });
  await all.click();
  const first = card
    .getByRole("listitem")
    .filter({ hasText: "Google Chrome está usando 6,1 GB de memória" });
  await expect(first).toContainText("Impacto alto");
  await expect(card).toContainText("Medido por 14 s:");

  await first.getByRole("button", { name: "Encerrar tarefa: Google Chrome" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("(34 processos)");
  await dialog.getByRole("button", { name: "Encerrar tarefa" }).click();
  await page.clock.runFor(1_000);
  await expect(first).toContainText("Feito");
  await expect(page.getByRole("button", { name: "Verificar meu PC" })).toBeVisible();
});
