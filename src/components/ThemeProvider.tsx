"use client";

import React, {
  createContext,
  useContext,
  useEffect,
  useCallback,
  useSyncExternalStore,
} from "react";

export type Theme = "dark" | "light";

interface ThemeContextValue {
  theme: Theme;
  toggleTheme: () => void;
}

interface ThemeProviderProps {
  children: React.ReactNode;
  initialTheme: Theme;
}

const STORAGE_KEY = "postifai-theme";
const THEME_EVENT = "postif-theme";

const ThemeContext = createContext<ThemeContextValue>({
  theme: "dark",
  toggleTheme: () => {},
});

function subscribe(callback: () => void) {
  window.addEventListener("storage", callback);
  window.addEventListener(THEME_EVENT, callback);

  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(THEME_EVENT, callback);
  };
}

function getStoredTheme(fallback: Theme): Theme {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);

    if (stored === "light" || stored === "dark") {
      return stored;
    }
  } catch {
    // Storage may be unavailable.
  }

  return fallback;
}

function persistTheme(theme: Theme) {
  document.documentElement.setAttribute("data-theme", theme);

  document.cookie =
    `${STORAGE_KEY}=${theme}; Path=/; Max-Age=31536000; SameSite=Lax`;

  try {
    window.localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // Cookie persistence remains available.
  }
}

export function ThemeProvider({
  children,
  initialTheme,
}: ThemeProviderProps) {
  const getSnapshot = useCallback(
    () => getStoredTheme(initialTheme),
    [initialTheme],
  );

  const getServerSnapshot = useCallback(
    () => initialTheme,
    [initialTheme],
  );

  const theme = useSyncExternalStore(
    subscribe,
    getSnapshot,
    getServerSnapshot,
  );

  useEffect(() => {
    // Preserve preferences from existing localStorage-only users.
    persistTheme(getStoredTheme(theme));
  }, [theme]);

  const toggleTheme = useCallback(() => {
    const currentTheme = getStoredTheme(theme);
    const nextTheme = currentTheme === "dark" ? "light" : "dark";

    persistTheme(nextTheme);

    window.dispatchEvent(new Event(THEME_EVENT));
  }, [theme]);

  return (
    <ThemeContext.Provider value={{ theme, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}
