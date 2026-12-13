import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { ThemeProvider } from "@/components/ThemeProvider";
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
    robots: { index: true, follow: true, googleBot: { index: true, follow: true, "max-image-preview": "large" } },
    ...socialMetadata(title, description, undefined, locale),
  };
}

// Applies the saved theme before first paint. Without it the server-rendered dark theme shows first and
// light-mode users see a dark flash on every page load until ThemeProvider runs after hydration.
const themeBootstrap = `try{if(localStorage.getItem("postifai-theme")==="light")document.documentElement.setAttribute("data-theme","light")}catch(e){}`;

export default async function RootLayout({ children }: { children: ReactNode }) {
  const locale = await getRequestLocale();
  return (
    <html lang={locale} data-theme="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootstrap }} />
      </head>
      <body className="min-h-screen antialiased selection:bg-violet-500/30 selection:text-violet-200">
        <AppLanguageProvider initialLocale={locale} initialMessages={translations[locale]}>
          <MotionConfigProvider>
            <ThemeProvider>
              <ToastProvider>{children}</ToastProvider>
            </ThemeProvider>
          </MotionConfigProvider>
        </AppLanguageProvider>
      </body>
    </html>
  );
}
