import { expect, openRoute, test } from "../fixtures";

const PAGES: [link: string, heading: string][] = [
  ["Limpeza", "Limpeza"],
  ["Programas", "Programas"],
  ["Inicialização", "Inicialização"],
  ["Disco", "Disco"],
  ["Jogos", "Jogos"],
  ["Ferramentas", "Ferramentas"],
  ["Histórico", "Histórico"],
  ["Configurações", "Configurações"],
  ["Início", "Início"],
];
const TOOLS = ["Reparo", "Redes", "Sistema", "Monitoramento", "Agendamento", "Logs"];

test("a barra lateral leva a todas as páginas", async ({ page }) => {
  await openRoute(page, "/");
  await expect(page.getByRole("heading", { level: 1, name: "Início" })).toBeVisible();
  const nav = page.getByRole("navigation").first();
  for (const [link, heading] of PAGES) {
    await nav.getByRole("link", { name: link, exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
  }
});

test("Ferramentas abre cada tela e o topo traz de volta", async ({ page }) => {
  await openRoute(page, "/ferramentas");
  for (const name of TOOLS) {
    await page
      .getByRole("navigation", { name: "Ferramentas" })
      .getByRole("link", { name: new RegExp(`^${name}`) })
      .click();
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    await page.getByRole("banner").getByRole("link", { name: "Ferramentas" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Ferramentas" })).toBeVisible();
  }
});

test("o endereço antigo da Inteligência cai no Início", async ({ page }) => {
  await openRoute(page, "/inteligencia");
  await expect(page.getByRole("heading", { level: 1, name: "Início" })).toBeVisible();
});

test("o painel mostra a saúde geral e recomendações", async ({ page }) => {
  await openRoute(page, "/");
  await expect(page.getByRole("img", { name: /^Saúde geral: \d+%$/ })).toBeVisible();
  const recs = page.getByRole("list", { name: "O que resolver" });
  await expect(recs.getByRole("listitem").first()).toBeVisible();
  await recs.getByRole("link", { name: "Limpar agora" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Limpeza" })).toBeVisible();
});

test("tema claro vale na hora e continua depois de reabrir", async ({ page }) => {
  await openRoute(page, "/configuracoes");
  await page.getByRole("tab", { name: "Aparência" }).click();
  const html = page.locator("html");
  await expect(html).not.toHaveClass(/\blight\b/);
  const mode = page.getByRole("radiogroup", { name: "Modo de cor" });
  await mode.getByRole("radio", { name: "Claro" }).click();
  await expect(html).toHaveClass(/\blight\b/);
  await page.reload();
  await page.getByRole("tab", { name: "Aparência" }).click();
  await expect(mode.getByRole("radio", { name: "Claro" })).toBeChecked();
  await expect(html).toHaveClass(/\blight\b/);
});

test("tema e layout prontos mudam cores e layout e continuam depois de reabrir", async ({
  page,
}) => {
  await openRoute(page, "/configuracoes");
  await page.getByRole("tab", { name: "Aparência" }).click();
  const html = page.locator("html");
  const themes = page.getByRole("radiogroup", { name: "Temas prontos" });
  await themes.getByRole("radio", { name: /Ametista/ }).click();
  await expect(html).toHaveAttribute("data-accent", "violet");
  const layouts = page.getByRole("radiogroup", { name: "Layouts prontos" });
  await layouts.getByRole("radio", { name: /Compacto/ }).click();
  await expect(html).toHaveAttribute("data-density", "compact");
  await page.reload();
  await page.getByRole("tab", { name: "Aparência" }).click();
  await expect(html).toHaveAttribute("data-accent", "violet");
  await expect(html).toHaveAttribute("data-density", "compact");
  await page.getByRole("button", { name: "Restaurar aparência padrão" }).click();
  await expect(html).not.toHaveAttribute("data-accent", /.+/);
});
