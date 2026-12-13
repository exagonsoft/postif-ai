import type { Locale } from "./locale";

/** Browser-safe helpers: no dictionaries are imported here, so client bundles stay small. */
export type Messages = Record<string, string>;
export type TranslationValues = Record<string, string | number>;
export type Translator = (key: string, values?: TranslationValues) => string;

export function interpolate(text: string, values: TranslationValues = {}) {
  return text.replace(/\{(\w+)\}/g, (placeholder, key: string) =>
    Object.hasOwn(values, key) ? String(values[key]) : placeholder);
}

/** Looks a key up in one locale's dictionary, then English, then returns the key itself. */
export function lookup(messages: Messages, key: string, fallback?: Messages) {
  return messages[key] ?? fallback?.[key] ?? key;
}

export function formatTools(locale: Locale) {
  return {
    formatDate: (value: Date | string | number, options?: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat(locale, options ?? { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)),
    formatNumber: (value: number, options?: Intl.NumberFormatOptions) =>
      new Intl.NumberFormat(locale, options).format(value),
  };
}
