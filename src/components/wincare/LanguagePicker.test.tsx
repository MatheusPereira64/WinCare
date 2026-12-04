import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { getLocale, setLocale } from "@/lib/i18n";
import { LanguagePicker } from "./LanguagePicker";

afterEach(() => {
  setLocale("pt-BR");
  window.localStorage.removeItem("wincare-locale");
});

describe("LanguagePicker", () => {
  it("mostra os idiomas no idioma da interface, com bandeira, e troca na hora", async () => {
    const user = userEvent.setup();
    render(<LanguagePicker />);

    const group = screen.getByRole("radiogroup", { name: "Idioma" });
    expect(group).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Português" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Inglês" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Espanhol" })).toBeInTheDocument();
    // Cada opção leva a bandeira (decorativa: o nome acessível continua o texto).
    expect(document.querySelectorAll("[data-wincare-language] img")).toHaveLength(3);
    // Quem não lê português ainda acha a opção.
    expect(screen.getByText("· Language")).toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: "Inglês" }));
    expect(getLocale()).toBe("en");
    expect(screen.getByRole("radiogroup", { name: "Language" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "English" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Portuguese" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Spanish" })).toBeInTheDocument();
    expect(screen.queryByText("· Language")).not.toBeInTheDocument();
    expect(window.localStorage.getItem("wincare-locale")).toBe("en");

    await user.click(screen.getByRole("radio", { name: "Spanish" }));
    expect(screen.getByRole("radio", { name: "Español" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Portugués" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Inglés" })).toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: "Idioma" })).toBeInTheDocument();
    expect(
      screen.getByText(/La primera vez, WinCare usa el idioma de Windows/),
    ).toBeInTheDocument();
  });
});
