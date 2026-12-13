import { getServerI18n } from "@/i18n/server";
import React from "react";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { notifications, posts, workspaceMembers } from "@/db/schema";
import Link from "next/link";
import { VerifyEmailNotice } from "@/components/VerifyEmailNotice";
import { and, or, isNull, eq } from "@/db/filters";
import { getAuthContext } from "@/lib/auth";
import { AppShell } from "@/components/AppShell";
import { PlatformAdminShell } from "@/components/PlatformAdminShell";
import { getPlatformAttention } from "@/lib/platform-admin";
import { getPayPalEnvironment } from "@/lib/paypal";
import { privatePageMetadata } from "@/lib/seo";
import { localizeNotification } from "@/lib/notification-text";
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return privatePageMetadata(t("customer.text.15"));
}
export const dynamic = "force-dynamic";
/** The console must open even when PAYPAL_ENVIRONMENT is misconfigured; billing pages report that error. */
function safeEnvironment() {
  try { return getPayPalEnvironment(); } catch { return undefined; }
}
export default async function ApplicationLayout({ children, }: {
    children: React.ReactNode;
}) {
  const { t, locale } = await getServerI18n();

    const ctx = await getAuthContext();
    if (!ctx || !ctx.user) {
        redirect("/login");
    }
    if (ctx.user.systemRole === "operator") {
        return <PlatformAdminShell user={{ name: ctx.user.name, email: ctx.user.email }} attention={await getPlatformAttention()} environment={safeEnvironment()}>{children}</PlatformAdminShell>;
    }
    if (!ctx.workspace) redirect("/login");
    // Runs on every app page: independent, bounded queries in parallel; counts stay in the database.
    const [wsNotifications, pendingApprovalsCount, invitations] = await Promise.all([
        db.find(notifications, and(eq("workspaceId", ctx.workspace.id), or(eq("userId", ctx.user.id), isNull("userId"))), { limit: 12, sort: { createdAt: -1 } }),
        db.count(posts, { workspaceId: ctx.workspace.id, status: "pending_approval" }),
        db.find(workspaceMembers, { invitedEmail: ctx.user.email, status: "invited" }, { limit: 1 }),
    ]);
    return (<AppShell user={{
            id: ctx.user.id,
            name: ctx.user.name,
            email: ctx.user.email,
            systemRole: ctx.user.systemRole,
        }} workspace={{
            id: ctx.workspace.id,
            name: ctx.workspace.name,
            planSlug: ctx.workspace.planSlug,
            aiBillingMode: ctx.workspace.aiBillingMode,
            aiCreditsBalance: ctx.workspace.aiCreditsBalance,
        }} workspaces={ctx.workspaces.map((w) => ({
            id: w.id,
            name: w.name,
            planSlug: w.planSlug,
            aiBillingMode: w.aiBillingMode,
            aiCreditsBalance: w.aiCreditsBalance,
        }))} activeBrandName={ctx.activeBrand?.name || ctx.workspace.name} memberRole={ctx.memberRole} notifications={wsNotifications.map((n) => ({
            id: n.id,
            type: n.type,
            ...localizeNotification(n, locale),
            isRead: n.isRead,
            actionHref: n.actionHref,
            createdAt: n.createdAt.toISOString(),
        }))} pendingApprovalsCount={pendingApprovalsCount}>
      {!ctx.user.emailVerified && <VerifyEmailNotice />}
      {invitations.length > 0 && <Link href="/app/workspaces" className="mb-5 block rounded-xl border border-cyan-500/30 p-4 text-sm text-cyan-300">{t("customer.text.20")}</Link>}
      {children}
    </AppShell>);
}
