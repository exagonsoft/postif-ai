import { getServerI18n } from "@/i18n/server";
import React from "react";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { analyticsSnapshots, posts, publishingJobs, socialAccounts } from "@/db/schema";
import { getAuthContext } from "@/lib/auth";
import { AnalyticsClient } from "@/components/AnalyticsClient";
import { socialEngagementSnapshots, socialLifecycleStatuses } from "@/db/social-lifecycle-schema";
import { getWorkspaceEntitlements } from "@/lib/entitlements";
import { ProviderAnalyticsSync } from "@/components/ProviderAnalyticsSync";
import { SOCIAL_LIFECYCLE_CAPABILITIES } from "@/lib/social-capabilities";
export const dynamic = "force-dynamic";
export default async function AnalyticsPage() {
  const { t } = await getServerI18n();

    const ctx = await getAuthContext();
    if (!ctx || !ctx.workspace) {
        redirect("/login");
    }
    const [snapshots, providerSnapshots, statuses, channels, workspacePosts, jobs] = await Promise.all([
      db.find(analyticsSnapshots, { workspaceId: ctx.workspace.id, isSampleData: false }, {}),
      db.find(socialEngagementSnapshots, { workspaceId: ctx.workspace.id, isSampleData: false }, { sort: { capturedAt: -1 }, limit: 500 }),
      db.find(socialLifecycleStatuses, { workspaceId: ctx.workspace.id }),
      db.find(socialAccounts, { workspaceId: ctx.workspace.id }),
      db.find(posts, { workspaceId: ctx.workspace.id }, { sort: { publishedAt: -1 }, limit: 200 }),
      db.find(publishingJobs, { workspaceId: ctx.workspace.id }),
    ]);
    const { features } = await getWorkspaceEntitlements(ctx.workspace.id);
    const connectedChannels = channels.filter(channel =>
      channel.status === "connected" && ["customer_credentials", "managed_oauth"].includes(channel.integrationMode));
    const monthStart = new Date();
    monthStart.setUTCDate(1);
    monthStart.setUTCHours(0, 0, 0, 0);
    const completedJobs = jobs.filter(job => job.status === "completed");
    const failedJobs = jobs.filter(job => job.status === "failed");
    const publishedThisMonth = new Set(completedJobs
      .filter(job => job.executedAt && job.executedAt >= monthStart)
      .map(job => job.postId)).size;
    const postById = new Map(workspacePosts.map(post => [post.id, post]));
    const publicationRows = jobs
      .filter(job => postById.has(job.postId))
      .sort((a, b) => (b.executedAt ?? b.scheduledFor).getTime() - (a.executedAt ?? a.scheduledFor).getTime())
      .slice(0, 100)
      .map(job => {
        const post = postById.get(job.postId)!;
        return {
          id: job.id,
          postId: job.postId,
          title: post.title,
          contentType: post.contentType,
          platform: job.platform,
          status: job.status,
          errorMessage: job.errorMessage,
          date: (job.executedAt ?? job.scheduledFor).toISOString(),
        };
      });
    return (<div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">
          {t("customer.text.25")}
        </h1>
        <p className="mt-1 text-xs text-[var(--text-secondary)] sm:text-sm">
          {t("customer.text.26")}
        </p>
      </div>
      <section className="surface-card space-y-4 rounded-3xl p-6">
        <h2 className="font-bold">{t("customer.text.27")}</h2>
        <p className="text-xs">{t("customer.text.28")}</p>
        {features.advancedAnalytics && ["owner", "admin"].includes(ctx.memberRole) && <ProviderAnalyticsSync />}
        {!features.advancedAnalytics && <p className="text-xs">{t("customer.text.29")}</p>}
        {!connectedChannels.length && <p className="text-sm">{t("customer.text.30")}</p>}
        <details className="text-xs"><summary>{t("customer.text.35")}</summary>{Object.keys(SOCIAL_LIFECYCLE_CAPABILITIES).map(platform => <p key={platform} className="mt-2"><strong>{platform}:</strong> {t(`customer.provider.${platform}.analytics`)}</p>)}</details>
      </section>

      <AnalyticsClient advanced={features.advancedAnalytics}
        channels={connectedChannels.map(channel => ({
          id: channel.id,
          platform: channel.platform,
          accountName: channel.accountName,
          handle: channel.handle,
          followersCount: channel.followersCount,
        }))}
        providerSnapshots={providerSnapshots.map(snapshot => ({
          id: snapshot.id,
          socialAccountId: snapshot.socialAccountId,
          platform: snapshot.platform,
          day: snapshot.day,
          capturedAt: snapshot.capturedAt.toISOString(),
          metrics: snapshot.metrics,
          unavailableMetrics: snapshot.unavailableMetrics,
          coverage: snapshot.coverage,
        }))}
        statuses={statuses.map(status => ({
          socialAccountId: status.socialAccountId,
          analyticsStatus: status.analyticsStatus,
          analyticsMessage: status.analyticsMessage,
        }))}
        publications={publicationRows}
        publicationStats={{
          completed: completedJobs.length,
          failed: failedJobs.length,
          publishedThisMonth,
        }}
        snapshots={snapshots.map((s) => ({
            id: s.id,
            platform: s.platform,
            dateLabel: s.dateLabel,
            impressions: s.impressions,
            reach: s.reach,
            engagements: s.engagements,
            likes: s.likes,
            comments: s.comments,
            shares: s.shares,
            clicks: s.clicks,
            followers: s.followers,
            postType: s.postType,
            isSampleData: s.isSampleData,
        }))} />
    </div>);
}
