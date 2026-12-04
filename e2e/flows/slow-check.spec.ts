import { expect, openRoute, test } from "../fixtures";

test("por que o PC está lento: mede, mostra as causas e encerra o app com confirmação", async ({
  page,
}) => {
  await openRoute(page, "/");
  const card = page.getByRole("region", { name: "Por que meu PC está lento agora?" });
  await card.getByRole("button", { name: "Descobrir o motivo" }).click();
  await expect(card.getByRole("progressbar", { name: "Medindo o PC" })).toBeVisible();
  /* A demonstração mede pelo mesmo tempo do app (~15 s): adianta o relógio. */
  await page.clock.runFor(16_000);

  const causes = card.getByRole("list", { name: "Causas da lentidão, da maior para a menor" });
  const first = causes.getByRole("listitem").first();
  await expect(first).toContainText("Google Chrome está usando 6,1 GB de memória");
  await expect(first).toContainText("Impacto alto");
  await expect(card).toContainText("Medido por 14 s:");

  await first.getByRole("button", { name: "Encerrar tarefa: Google Chrome" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("(34 processos)");
  await dialog.getByRole("button", { name: "Encerrar tarefa" }).click();
  await page.clock.runFor(1_000);
  await expect(first).toContainText("Feito");
  await expect(card.getByRole("button", { name: "Medir de novo" })).toBeVisible();
});
