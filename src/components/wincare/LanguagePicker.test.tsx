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
  it("mostra cada idioma no próprio idioma e troca a interface na hora", async () => {
    const user = userEvent.setup();
    render(<LanguagePicker />);

    const group = screen.getByRole("radiogroup", { name: "Idioma" });
    expect(group).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Português (Brasil)" })).toBeChecked();
    // Quem não lê português ainda acha a opção.
    expect(screen.getByText("· Language")).toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: "English" }));
    expect(getLocale()).toBe("en");
    expect(screen.getByRole("radiogroup", { name: "Language" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "English" })).toBeChecked();
    expect(screen.queryByText("· Language")).not.toBeInTheDocument();
    expect(window.localStorage.getItem("wincare-locale")).toBe("en");

    await user.click(screen.getByRole("radio", { name: "Español" }));
    expect(screen.getByRole("radiogroup", { name: "Idioma" })).toBeInTheDocument();
    expect(
      screen.getByText(/La primera vez, WinCare usa el idioma de Windows/),
    ).toBeInTheDocument();
  });
});
