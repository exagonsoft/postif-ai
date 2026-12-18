"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter, usePathname } from "next/navigation";
import {
  Activity,
  BarChart3,
  Building2,
  ChevronRight,
  Coins,
  CreditCard,
  LayoutDashboard,
  LogOut,
  Moon,
  Package,
  ScrollText,
  ShieldCheck,
  Sun,
  Users,
  Wallet,
  CircleHelp,
  type LucideIcon,
} from "lucide-react";
import { BrandLogo } from "./BrandLogo";
import { useTheme } from "./ThemeProvider";
import { useToast } from "./ToastProvider";
import {
  PLATFORM_ADMIN_GROUPS,
  PLATFORM_ADMIN_NAV,
  type PlatformAdminHref,
  type PlatformAttention,
} from "@/lib/platform-admin-navigation";
import { useAppLanguage } from "@/i18n/provider";
import { LanguageSelector } from "./LanguageSelector";
import { SidebarModeToggle, useSidebarMode } from "./SidebarModeToggle";

const NAV_ICONS = {
  "/app/admin": LayoutDashboard,
  "/app/admin/customers": Users,
  "/app/admin/workspaces": Building2,
  "/app/admin/metrics": BarChart3,
  "/app/admin/subscriptions": CreditCard,
  "/app/admin/catalog": Package,
  "/app/admin/payments": Wallet,
  "/app/admin/ai-costs": Coins,
  "/app/admin/operations": Activity,
  "/app/admin/audit": ScrollText,
  "/app/admin/admins": ShieldCheck,
  "/app/admin/help": CircleHelp,
} satisfies Record<PlatformAdminHref, LucideIcon>;

const labelKey = (href: string) =>
  `common.admin.${href === "/app/admin" ? "overview" : href.split("/").at(-1)}`;

/** Short console marker next to the logo. */
function AdminBadge({ label }: { label: string }) {
  return (
    <span className="rounded-md bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-rose-400">
      {label}
    </span>
  );
}

export function PlatformAdminShell({
  user,
  attention,
  environment,
  children,
}: {
  user: { name: string; email: string };
  attention?: PlatformAttention;
  /** Billing environment, shown so live and sandbox are never confused. */
  environment?: string;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const { theme, toggleTheme } = useTheme();
  const { toast } = useToast();
  const { t } = useAppLanguage();
  const { collapsed, toggleSidebar } = useSidebarMode();
  const [signingOut, setSigningOut] = useState(false);
  const current = [...PLATFORM_ADMIN_NAV]
    .reverse()
    .find((item) =>
      item.href === "/app/admin"
        ? pathname === item.href
        : pathname.startsWith(item.href),
    );

  async function logout() {
    setSigningOut(true);
    try {
      const response = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "logout" }),
      });
      if (!response.ok) throw new Error(t("common.signOutError"));
      router.replace("/login");
      router.refresh();
    } catch (error) {
      toast(
        t("common.signOutFailed"),
        error instanceof Error ? error.message : t("common.tryAgain"),
        "error",
      );
    } finally {
      setSigningOut(false);
    }
  }

  /** Badge for a destination: a count, or a dot for a state that needs review. */
  function badge(
    href: string,
  ): { text: string; tone: "amber" | "rose"; label: string } | null {
    if (href === "/app/admin/payments" && attention?.payments)
      return {
        text: String(attention.payments),
        tone: "amber",
        label: t("admin.attention.paymentsBadge", {
          count: attention.payments,
        }),
      };
    if (href === "/app/admin/operations" && attention?.incidents)
      return {
        text: String(attention.incidents),
        tone: "rose",
        label: t("admin.attention.incidentsBadge", {
          count: attention.incidents,
        }),
      };
    if (href === "/app/admin/operations" && attention?.failedJobs)
      return {
        text: String(attention.failedJobs),
        tone: "rose",
        label: t("admin.attention.failedBadge", {
          count: attention.failedJobs,
        }),
      };
    if (href === "/app/admin/ai-costs" && attention?.aiPaused)
      return {
        text: "!",
        tone: "rose",
        label: t("admin.attention.aiPausedBadge"),
      };
    return null;
  }

  return (
    <div className="flex min-h-screen">
      <aside
        className={`sticky top-0 hidden h-screen shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] lg:flex ${collapsed ? "w-20" : "w-64"}`}
      >
        <div
          className={`relative flex h-16 items-center gap-2 border-b border-[var(--border-subtle)] ${collapsed ? "justify-center px-2" : "px-4"}`}
        >
          <BrandLogo href="/app/admin" compact={collapsed} />
          {!collapsed && <AdminBadge label={t("common.platformConsole")} />}
          <div className="absolute -right-4 top-4 z-40">
            <SidebarModeToggle
              collapsed={collapsed}
              onToggle={toggleSidebar}
              controls="platform-sidebar-navigation"
            />
          </div>
        </div>
        <nav
          id="platform-sidebar-navigation"
          aria-label={t("common.platformNavigation")}
          className="flex-1 space-y-4 overflow-y-auto px-3 py-4"
        >
          {PLATFORM_ADMIN_GROUPS.map((group) => (
            <div key={group.key}>
              {group.key !== "start" && (
                <p
                  className={
                    collapsed
                      ? "sr-only"
                      : "px-3 pb-1 text-[10px] font-bold uppercase tracking-widest text-[var(--text-muted)]"
                  }
                >
                  {t(`admin.groups.${group.key}`)}
                </p>
              )}
              <div className="space-y-1">
                {(
                  group.items as readonly (typeof PLATFORM_ADMIN_NAV)[number][]
                ).map((item) => {
                  const active =
                    item.href === "/app/admin"
                      ? pathname === item.href
                      : pathname.startsWith(item.href);
                  const Icon = NAV_ICONS[item.href];
                  const label = t(labelKey(item.href));
                  const notice = badge(item.href);
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      title={collapsed ? label : undefined}
                      className={`relative flex items-center gap-2.5 rounded-xl py-2.5 text-xs font-semibold transition-colors ${collapsed ? "justify-center px-2" : "px-3"} ${active ? "bg-gradient-to-r from-violet-600/90 to-indigo-600/90 text-white shadow-lg shadow-violet-600/20" : "text-[var(--text-secondary)] hover:bg-violet-500/10 hover:text-[var(--text-primary)]"}`}
                    >
                      <Icon
                        className={`h-4 w-4 shrink-0 ${active ? "text-cyan-300" : ""}`}
                        aria-hidden="true"
                      />
                      {/* The desktop rail is hidden below lg, where the header strip takes over. */}
                      <span className={collapsed ? "lg:sr-only" : "flex-1"}>
                        {label}
                      </span>
                      {notice && (
                        <span
                          aria-label={notice.label}
                          className={`rounded-full font-bold ${notice.tone === "rose" ? "bg-rose-500/20 text-rose-300" : "bg-amber-500/20 text-amber-300"} ${collapsed ? "absolute right-0.5 top-0.5 px-1 text-[8px]" : "px-2 py-0.5 text-[10px]"}`}
                        >
                          {notice.text}
                        </span>
                      )}
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>
        <div
          className={`border-t border-[var(--border-subtle)] p-3 ${collapsed ? "flex justify-center" : ""}`}
        >
          <div
            className={`flex items-center gap-2 ${collapsed ? "" : "elevated-card rounded-xl p-3"}`}
          >
            <div className={collapsed ? "sr-only" : "min-w-0 flex-1"}>
              <p className="truncate text-xs font-bold">{user.name}</p>
              <p className="truncate text-[10px] text-[var(--text-muted)]">
                {user.email}
              </p>
            </div>
            <button
              type="button"
              onClick={logout}
              disabled={signingOut}
              aria-label={t(
                signingOut ? "common.signingOut" : "common.signOut",
              )}
              title={t("common.signOut")}
              className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-rose-500/10 hover:text-rose-400 disabled:opacity-50"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="glass-panel sticky top-0 z-30 border-b border-[var(--border-subtle)]">
          <div className="flex h-16 items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
            <div className="flex min-w-0 items-center gap-3">
              <span className="lg:hidden">
                <BrandLogo href="/app/admin" compact />
              </span>
              <nav
                aria-label={t("common.breadcrumb")}
                className="hidden min-w-0 items-center gap-2 text-sm lg:flex"
              >
                <Link
                  href="/app/admin"
                  className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  {t("common.platformConsole")}
                </Link>
                {current && current.href !== "/app/admin" && (
                  <>
                    <ChevronRight
                      className="h-4 w-4 text-[var(--text-muted)]"
                      aria-hidden="true"
                    />
                    <span className="truncate font-semibold">
                      {t(labelKey(current.href))}
                    </span>
                  </>
                )}
              </nav>
              {environment && (
                <span
                  title={t("admin.environment")}
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide ${environment === "live" ? "bg-emerald-500/15 text-emerald-400" : "bg-amber-500/15 text-amber-400"}`}
                >
                  {environment}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <LanguageSelector />
              <button
                type="button"
                onClick={toggleTheme}
                aria-label={t("common.theme")}
                className="rounded-xl p-2 hover:bg-violet-500/10"
              >
                {theme === "dark" ? (
                  <Sun className="h-5 w-5" />
                ) : (
                  <Moon className="h-5 w-5" />
                )}
              </button>
              <button
                type="button"
                onClick={logout}
                disabled={signingOut}
                className="rounded-xl p-2 hover:bg-violet-500/10 disabled:opacity-50 lg:hidden"
                aria-label={t("common.signOut")}
              >
                <LogOut className="h-5 w-5" />
              </button>
            </div>
          </div>
          {/* Small screens: the same destinations as a scrollable strip. */}
          <nav
            aria-label={t("common.platformNavigation")}
            className="flex gap-1.5 overflow-x-auto px-4 pb-3 lg:hidden"
          >
            {PLATFORM_ADMIN_NAV.map((item) => {
              const active =
                item.href === "/app/admin"
                  ? pathname === item.href
                  : pathname.startsWith(item.href);
              const Icon = NAV_ICONS[item.href];
              const notice = badge(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={`flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold ${active ? "bg-violet-600 text-white" : "elevated-card text-[var(--text-secondary)]"}`}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  {t(labelKey(item.href))}
                  {notice && (
                    <span
                      aria-label={notice.label}
                      className={`rounded-full px-1.5 text-[10px] font-bold ${notice.tone === "rose" ? "bg-rose-500/30" : "bg-amber-500/30"}`}
                    >
                      {notice.text}
                    </span>
                  )}
                </Link>
              );
            })}
          </nav>
        </header>
        <main className="w-full min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          {children}
        </main>
      </div>
    </div>
  );
}
