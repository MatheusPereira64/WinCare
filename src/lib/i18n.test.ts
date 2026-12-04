import { afterEach, describe, expect, it, vi } from "vitest";

import { getLocale, initLocale, intlLocale, matchLocale, setLocale, t, tn } from "./i18n";
import { formatAge } from "./wincare/format";
import { describeConfig } from "./wincare/schedule";

const STORAGE_KEY = "wincare-locale";

function mockNavigator(languages: string[]) {
  vi.spyOn(window.navigator, "languages", "get").mockReturnValue(languages);
  vi.spyOn(window.navigator, "language", "get").mockReturnValue(languages[0] ?? "");
}

afterEach(() => {
  setLocale("pt-BR");
  window.localStorage.removeItem(STORAGE_KEY);
  delete (window as unknown as { wincare?: unknown }).wincare;
});

describe("idioma na primeira abertura", () => {
  it("detecta pelo navegador (demonstração) e salva", () => {
    window.localStorage.removeItem(STORAGE_KEY);
    mockNavigator(["es-AR", "en-US"]);
    initLocale();
    expect(getLocale()).toBe("es");
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("es");
    expect(document.documentElement.lang).toBe("es-ES");
  });

  it("idioma sem tradução cai para inglês; português de Portugal usa pt-BR", () => {
    expect(matchLocale(["fr-FR"])).toBe("en");
    expect(matchLocale(["pt-PT"])).toBe("pt-BR");
    expect(matchLocale([])).toBe("en");
  });

  it("a escolha salva vale mais que o idioma do navegador", () => {
    window.localStorage.setItem(STORAGE_KEY, "en");
    mockNavigator(["es-ES"]);
    initLocale();
    expect(getLocale()).toBe("en");
  });

  it("no app, o idioma decidido pelo processo principal vale mais que tudo", () => {
    window.localStorage.setItem(STORAGE_KEY, "en");
    (window as unknown as { wincare: { locale: string } }).wincare = { locale: "es" };
    initLocale();
    expect(getLocale()).toBe("es");
  });
});

describe("trocar o idioma", () => {
  it("avisa o processo principal (bandeja e notificações)", () => {
    const native = vi.fn(() => Promise.resolve(true));
    (window as unknown as { wincare: unknown }).wincare = { setLocale: native };
    setLocale("en");
    expect(native).toHaveBeenCalledWith("en");
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("en");
  });

  it("traduz frases, plurais, números e datas relativas", () => {
    const now = new Date(2026, 10, 18, 12).getTime();
    const threeDays = now - 3 * 24 * 3600 * 1000;

    expect(t("Configurações")).toBe("Configurações");
    expect(tn(1500, "{n} arquivo", "{n} arquivos")).toBe("1.500 arquivos");
    expect(formatAge(threeDays, now)).toBe("há 3 dias");

    setLocale("en");
    expect(t("Configurações")).toBe("Settings");
    expect(tn(1500, "{n} arquivo", "{n} arquivos")).toBe("1,500 files");
    expect(formatAge(threeDays, now)).toBe("3 days ago");
    expect(intlLocale()).toBe("en-US");
    expect(describeConfig({ frequency: "weekly", weekDay: 1, time: "08:00", monthDay: 1 })).toBe(
      "Every Monday at 08:00",
    );

    setLocale("es");
    expect(t("Configurações")).toBe("Configuración");
    expect(formatAge(threeDays, now)).toBe("hace 3 días");
    expect(describeConfig({ frequency: "weekly", weekDay: 0, time: "12:00", monthDay: 1 })).toBe(
      "Cada domingo a las 12:00",
    );
  });

  it("frase sem tradução aparece em português, com as variáveis", () => {
    setLocale("en");
    expect(t("Frase nova {x}", { x: 2 })).toBe("Frase nova 2");
  });
});
