"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { formatTools, interpolate, lookup, type Messages, type TranslationValues } from "./format";
import { isLocale, localeCookie, type Locale } from "./locale";
import { loadMessages } from "./load-messages";

interface LanguageContextValue {
  locale: Locale;
  messages: Messages;
  setLocale: (locale: Locale) => Promise<void>;
  isPending: boolean;
}
const LanguageContext = createContext<LanguageContextValue | null>(null);

/**
 * Holds only the active locale's dictionary. The server passes it in (`initialMessages`), so the client
 * bundle never contains every language; switching languages downloads just the chosen one.
 */
export function AppLanguageProvider({ initialLocale, initialMessages, children }: { initialLocale: Locale; initialMessages: Messages; children: ReactNode }) {
  const [state, setState] = useState({ locale: initialLocale, messages: initialMessages });
  const [isPending, startTransition] = useTransition();
  const router = useRouter();
  const requested = useRef(initialLocale);
  // A server render (e.g. after router.refresh) may deliver a different locale/dictionary: adopt it during
  // render (React's recommended pattern for deriving state from changed props, no extra effect pass).
  const [serverProps, setServerProps] = useState({ initialLocale, initialMessages });
  if (serverProps.initialLocale !== initialLocale || serverProps.initialMessages !== initialMessages) {
    setServerProps({ initialLocale, initialMessages });
    setState({ locale: initialLocale, messages: initialMessages });
  }
  const setLocale = useCallback(async (next: Locale) => {
    if (!isLocale(next)) throw new Error("Unsupported application language.");
    requested.current = next;
    document.cookie = localeCookie(next, window.location.protocol === "https:");
    // Best effort: signed-in users also get emails and push notifications in this language.
    void Promise.resolve().then(() => fetch("/api/auth", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "set_locale", locale: next }) })).catch(() => {});
    const messages = await loadMessages(next);
    if (requested.current !== next) return; // a newer selection won the race
    setState({ locale: next, messages });
    startTransition(() => router.refresh());
  }, [router]);
  useEffect(() => {
    document.documentElement.lang = state.locale;
  }, [state.locale]);
  const value = useMemo(() => ({ ...state, setLocale, isPending }), [state, setLocale, isPending]);

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useAppLanguage() {
  const language = useContext(LanguageContext);
  if (!language) throw new Error("useAppLanguage requires AppLanguageProvider.");
  const { locale, messages } = language;
  const t = useCallback((key: string, values?: TranslationValues) => interpolate(lookup(messages, key), values), [messages]);
  const tools = useMemo(() => formatTools(locale), [locale]);
  return { ...tools, ...language, t };
}
