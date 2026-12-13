import { translate, translations } from "@/i18n/config";
import { DEFAULT_LOCALE, resolveLocale, type Locale } from "@/i18n/locale";

/** What producers pass: translation keys plus raw values (post titles, provider error details...). */
export interface NotificationContent { titleKey: string; messageKey: string; values?: Record<string, string> }

/** Stored shape. `title`/`message` keep an English rendering as a fallback for old rows and unknown keys. */
export interface LocalizableNotification {
  title: string; message: string;
  titleKey?: string | null; messageKey?: string | null; values?: Record<string, string> | null;
}

const isKnownKey = (key: unknown): key is string => typeof key === "string" && Object.hasOwn(translations.en, key);

/** Turns producer content into the fields persisted on notices, notifications and deliveries. */
export function notificationFields(content: NotificationContent) {
  if (!isKnownKey(content.titleKey) || !isKnownKey(content.messageKey)) throw new Error(`Unknown notification translation key: ${content.titleKey} / ${content.messageKey}`);
  const values = Object.fromEntries(Object.entries(content.values ?? {}).map(([key, value]) => [key, String(value)]));
  return {
    title: translate(DEFAULT_LOCALE, content.titleKey, values),
    message: translate(DEFAULT_LOCALE, content.messageKey, values),
    titleKey: content.titleKey, messageKey: content.messageKey, values,
  };
}

/** Renders a stored notification in the reader's language, falling back to the stored English text. */
export function localizeNotification(item: LocalizableNotification, locale: Locale | string | null | undefined) {
  const language = resolveLocale(locale);
  const values = item.values ?? {};
  return {
    title: isKnownKey(item.titleKey) ? translate(language, item.titleKey, values) : item.title,
    message: isKnownKey(item.messageKey) ? translate(language, item.messageKey, values) : item.message,
  };
}

export function notificationActionLabel(locale: Locale | string | null | undefined) {
  return translate(resolveLocale(locale), "notify.openApp");
}
