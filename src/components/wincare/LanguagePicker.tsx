import { Languages } from "lucide-react";
import flagBr from "flag-icons/flags/4x3/br.svg";
import flagEs from "flag-icons/flags/4x3/es.svg";
import flagUs from "flag-icons/flags/4x3/us.svg";

import { LOCALES, setLocale, t, useLocale, type Locale } from "@/lib/i18n";
import { ChoiceChips } from "./ChoiceChips";

/** Bandeiras (flag-icons, MIT): só ilustram, o nome do idioma vai no texto. */
const FLAGS: Record<Locale, string> = { "pt-BR": flagBr, en: flagUs, es: flagEs };

/** Nome do idioma no idioma da interface (literais, para o i18n:check achar). */
function localeName(id: Locale) {
  if (id === "en") return t("Inglês");
  if (id === "es") return t("Espanhol");
  return t("Português");
}

/**
 * Idioma do WinCare: português, inglês ou espanhol. Os nomes seguem o idioma
 * da interface ("Inglês" em português, "English" em inglês); a bandeira e o
 * "· Language" ajudam quem não lê o idioma atual. Vale na hora, fica salvo e
 * também muda a bandeja e as notificações.
 */
export function LanguagePicker({ showHint = true }: { showHint?: boolean }) {
  const locale = useLocale();
  return (
    <div className="space-y-2" data-wincare-language>
      <p className="flex items-center gap-2 text-sm font-medium text-foreground">
        <Languages aria-hidden className="size-4 text-primary" />
        {t("Idioma")}
        {/* i18n-ignore-start — "Language" fica em inglês para quem não lê o idioma atual. */}
        {locale !== "en" && <span className="font-normal text-muted-foreground">· Language</span>}
        {/* i18n-ignore-end */}
      </p>
      <ChoiceChips<Locale>
        label={t("Idioma")}
        value={locale}
        options={LOCALES.map((l) => ({
          value: l.id,
          label: localeName(l.id),
          icon: (
            <img
              src={FLAGS[l.id]}
              alt=""
              aria-hidden
              className="h-3 w-4 shrink-0 rounded-[2px] object-cover ring-1 ring-black/10"
            />
          ),
        }))}
        onChange={(value) => setLocale(value)}
      />
      {showHint && (
        <p className="text-xs text-muted-foreground">
          {t(
            "Na primeira vez o WinCare usa o idioma do Windows. A bandeja e as notificações também mudam.",
          )}
        </p>
      )}
    </div>
  );
}
