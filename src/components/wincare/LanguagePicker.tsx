import { Languages } from "lucide-react";

import { LOCALES, setLocale, t, useLocale, type Locale } from "@/lib/i18n";
import { ChoiceChips } from "./ChoiceChips";

/**
 * Idioma do WinCare: português, inglês ou espanhol. Cada opção aparece no
 * próprio idioma (quem não lê o atual acha o seu). Vale na hora, fica salvo
 * e também muda a bandeja e as notificações.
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
        options={LOCALES.map((l) => ({ value: l.id, label: l.label }))}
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
