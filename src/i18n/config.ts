// Server-side translation access: imports every dictionary. Client components must not import this file;
// they receive their locale's dictionary from AppLanguageProvider (see src/i18n/provider.tsx).
import en from "./messages/en.json";
import es from "./messages/es.json";
import de from "./messages/de.json";
import ptBR from "./messages/pt-BR.json";
import { DEFAULT_LOCALE, type Locale } from "./locale";
import { formatTools, interpolate, lookup, type Messages, type TranslationValues } from "./format";

export type { Messages, TranslationValues, Translator } from "./format";
export { interpolate } from "./format";

export const translations: Record<Locale, Messages> = { en, es, de, "pt-BR": ptBR };

export function translate(locale: Locale, key: string, values?: TranslationValues) {
  return interpolate(lookup(translations[locale] ?? translations[DEFAULT_LOCALE], key, translations[DEFAULT_LOCALE]), values);
}

export function languageTools(locale: Locale) {
  return {
    locale,
    t: (key: string, values?: TranslationValues) => translate(locale, key, values),
    ...formatTools(locale),
  };
}
