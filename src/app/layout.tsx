import type { Metadata } from "next";
import type { ReactNode } from "react";
import { cookies } from "next/headers";

import "./globals.css";

import { ThemeProvider } from "@/components/ThemeProvider";
import type { Theme } from "@/components/ThemeProvider";
import { ToastProvider } from "@/components/ToastProvider";
import { MotionConfigProvider } from "@/components/MotionPrimitives";

import { getSiteUrl, socialMetadata } from "@/lib/seo";

import { getRequestLocale, getServerI18n } from "@/i18n/server";
import { AppLanguageProvider } from "@/i18n/provider";
import { translations } from "@/i18n/config";

export async function generateMetadata(): Promise<Metadata> {
  const { t, locale } = await getServerI18n();

  const title = t("public.seo.siteTitle");
  const description = t("public.seo.siteDescription");

  return {
    metadataBase: getSiteUrl(),
    applicationName: "POSTIF-AI",
    title: {
      default: title,
      template: "%s | POSTIF-AI",
    },
    description,
    robots: {
      index: true,
      follow: true,
      googleBot: {
        index: true,
        follow: true,
        "max-image-preview": "large",
      },
    },
    ...socialMetadata(title, description, undefined, locale),
  };
}

export default async function RootLayout({
  children,
}: {
  children: ReactNode;
}) {
  const [locale, cookieStore] = await Promise.all([
    getRequestLocale(),
    cookies(),
  ]);

  const initialTheme: Theme =
    cookieStore.get("postifai-theme")?.value === "light"
      ? "light"
      : "dark";

  return (
    <html
      lang={locale}
      data-theme={initialTheme}
      suppressHydrationWarning
    >
      {/* Browser extensions such as Grammarly add attributes to <body> before React loads. */}
      <body
        className="min-h-screen antialiased selection:bg-violet-500/30 selection:text-violet-200"
        suppressHydrationWarning
      >
        <AppLanguageProvider
          initialLocale={locale}
          initialMessages={translations[locale]}
        >
          <MotionConfigProvider>
            <ThemeProvider initialTheme={initialTheme}>
              <ToastProvider>
                {children}
              </ToastProvider>
            </ThemeProvider>
          </MotionConfigProvider>
        </AppLanguageProvider>
      </body>
    </html>
  );
}