import type { Locale } from "./locale";
import type { Messages } from "./format";

/**
 * Loads one locale's dictionary on demand. Each import is a separate, cacheable chunk, so the browser
 * downloads a language only when the user switches to it.
 */
const loaders: Record<Locale, () => Promise<{ default: Messages }>> = {
  en: () => import("./messages/en.json"),
  es: () => import("./messages/es.json"),
  de: () => import("./messages/de.json"),
  "pt-BR": () => import("./messages/pt-BR.json"),
};

const loaded = new Map<Locale, Promise<Messages>>();

export function loadMessages(locale: Locale) {
  let pending = loaded.get(locale);
  if (!pending) {
    pending = loaders[locale]().then(module => module.default);
    pending.catch(() => loaded.delete(locale));
    loaded.set(locale, pending);
  }
  return pending;
}
