import Link from "next/link";
import { checkWorkerHeartbeat } from "@/lib/platform-incidents";
import { redirect } from "next/navigation";
import { AlertTriangle, ArrowRight, CheckCircle2 } from "lucide-react";
import { getAuthContext } from "@/lib/auth";
import {
  getPlatformAttention,
  getPlatformOverview,
} from "@/lib/platform-admin";
import { getAiCostReport } from "@/lib/ai-costs";
import { getCheckoutReadiness } from "@/lib/payments/settings";
import { PlatformWorkerSummary } from "@/components/PlatformWorkerSummary";
import { AdminPageHeader, AdminStat } from "@/components/AdminPageHeader";
import { getServerI18n } from "@/i18n/server";

export const dynamic = "force-dynamic";
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t("admin.overview.title") };
}
export default async function OperatorAdminConsolePage() {
  const { t, formatNumber } = await getServerI18n();
  const actor = await getAuthContext();
  if (actor?.user.systemRole !== "operator") redirect("/app");
  // The worker cannot report its own absence; checking here opens (or clears) the incident before it is counted.
  await checkWorkerHeartbeat().catch(() => null);
  const [overview, attention, costs, checkout] = await Promise.all([
    getPlatformOverview(actor),
    getPlatformAttention(),
    getAiCostReport(actor),
    getCheckoutReadiness(),
  ]);
  const usd = (value: number) =>
    formatNumber(value, { style: "currency", currency: "USD" });
  const tasks = [
    attention.aiPaused && {
      href: "/app/admin/ai-costs",
      tone: "bad",
      text: t("admin.attention.aiPaused"),
    },
    attention.incidents > 0 && {
      href: "/app/admin/operations",
      tone: "bad",
      text: t("admin.attention.incidents", {
        count: formatNumber(attention.incidents),
      }),
    },
    attention.payments > 0 && {
      href: "/app/admin/payments",
      tone: "warn",
      text: t("admin.attention.payments", {
        count: formatNumber(attention.payments),
      }),
    },
    attention.failedJobs > 0 && {
      href: "/app/admin/operations",
      tone: "bad",
      text: t("admin.attention.failed", {
        count: formatNumber(attention.failedJobs),
      }),
    },
    !checkout.ready && {
      href: "/app/admin/payments",
      tone: "warn",
      text: t("admin.attention.checkout"),
    },
  ].filter(
    (task): task is { href: string; tone: string; text: string } => !!task,
  );
  const share = costs.costShare;

  return (
    <div className="space-y-8">
      <AdminPageHeader
        title={t("admin.overview.title")}
        description={t("admin.overview.summary")}
      />

      <section
        aria-labelledby="attention-title"
        className="surface-card rounded-3xl p-5"
      >
        <h2 id="attention-title" className="text-sm font-bold">
          {t("admin.attention.title")}
        </h2>
        {tasks.length ? (
          <ul className="mt-3 space-y-2">
            {tasks.map((task) => (
              <li key={task.text}>
                <Link
                  href={task.href}
                  className="elevated-card flex items-center justify-between gap-3 rounded-xl px-4 py-3 text-sm hover:border-violet-500"
                >
                  <span className="flex items-center gap-2.5">
                    <AlertTriangle
                      className={`h-4 w-4 shrink-0 ${task.tone === "bad" ? "text-rose-400" : "text-amber-400"}`}
                      aria-hidden="true"
                    />
                    {task.text}
                  </span>
                  <ArrowRight
                    className="h-4 w-4 shrink-0 text-[var(--text-muted)]"
                    aria-hidden="true"
                  />
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 flex items-center gap-2 text-sm text-emerald-400">
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            {t("admin.attention.clear")}
          </p>
        )}
      </section>

      <section aria-labelledby="business-title">
        <h2
          id="business-title"
          className="mb-3 text-xs font-bold uppercase tracking-widest text-[var(--text-muted)]"
        >
          {t("admin.groups.business")}
        </h2>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <AdminStat
            label={t("admin.overview.mrrShort")}
            value={usd(overview.mrr)}
          />
          <AdminStat
            label={t("admin.overview.subscriptionsShort")}
            value={formatNumber(overview.paidSubscriptions)}
          />
          <AdminStat
            label={t("admin.overview.customers")}
            value={formatNumber(overview.customers)}
          />
          <AdminStat
            label={t("admin.overview.workspaces")}
            value={formatNumber(overview.tenants)}
          />
        </div>
      </section>

      <section aria-labelledby="ai-title">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2
            id="ai-title"
            className="text-xs font-bold uppercase tracking-widest text-[var(--text-muted)]"
          >
            {t("admin.groups.ai", { days: costs.days })}
          </h2>
          <Link
            href="/app/admin/ai-costs"
            className="text-xs font-semibold text-cyan-400 hover:underline"
          >
            {t("admin.costs.open")}
          </Link>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <AdminStat
            label={t("admin.costs.estimated")}
            value={usd(costs.cost.total)}
          />
          <AdminStat
            label={t("admin.costs.share")}
            value={share === null ? "—" : `${formatNumber(share)} %`}
            tone={
              share === null
                ? "default"
                : share > 30
                  ? "bad"
                  : share > 15
                    ? "warn"
                    : "good"
            }
            hint={t("admin.costs.revenueHint", {
              revenue: usd(costs.revenue.total),
            })}
          />
          <AdminStat
            label={t("admin.costs.credits")}
            value={formatNumber(costs.volume.credits)}
          />
          <AdminStat
            label={t("admin.costs.guard")}
            value={t(
              costs.guard.state === "paused"
                ? "admin.costs.guardPaused"
                : "admin.costs.guardActive",
            )}
            tone={costs.guard.state === "paused" ? "bad" : "good"}
          />
        </div>
      </section>

      <section aria-labelledby="ops-title">
        <h2
          id="ops-title"
          className="mb-3 text-xs font-bold uppercase tracking-widest text-[var(--text-muted)]"
        >
          {t("admin.groups.operations")}
        </h2>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <AdminStat
            label={t("admin.overview.channels")}
            value={formatNumber(overview.channels)}
          />
          <AdminStat
            label={t("admin.overview.queued")}
            value={formatNumber(overview.queued)}
          />
          <AdminStat
            label={t("admin.overview.failed")}
            value={formatNumber(overview.failed)}
            tone={overview.failed ? "bad" : "default"}
          />
          <AdminStat
            label={t("admin.overview.administrators")}
            value={formatNumber(overview.administrators)}
          />
        </div>
      </section>

      <PlatformWorkerSummary workers={overview.workers} />
    </div>
  );
}
