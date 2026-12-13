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
    const workspaceId = ctx.workspace.id;
    const monthStart = new Date();
    monthStart.setUTCDate(1);
    monthStart.setUTCHours(0, 0, 0, 0);
    type JobRow = { id: number; postId: number; platform: string; status: string; errorMessage: string | null; date: Date };
    // Job totals are counted and the newest 100 publications are selected in MongoDB, instead of loading every job.
    const [snapshots, providerSnapshots, statuses, channels, completedCount, failedCount, [monthly], recentJobs] = await Promise.all([
      db.find(analyticsSnapshots, { workspaceId, isSampleData: false }, {}),
      db.find(socialEngagementSnapshots, { workspaceId, isSampleData: false }, { sort: { capturedAt: -1 }, limit: 500 }),
      db.find(socialLifecycleStatuses, { workspaceId }),
      db.find(socialAccounts, { workspaceId }),
      db.count(publishingJobs, { workspaceId, status: "completed" }),
      db.count(publishingJobs, { workspaceId, status: "failed" }),
      db.aggregate<{ posts: number }>(publishingJobs, [
        { $match: { workspaceId, status: "completed", executedAt: { $gte: monthStart } } },
        { $group: { _id: "$postId" } },
        { $count: "posts" },
      ]),
      db.aggregate<JobRow>(publishingJobs, [
        { $match: { workspaceId } },
        { $project: { _id: 0, id: 1, postId: 1, platform: 1, status: 1, errorMessage: 1, date: { $ifNull: ["$executedAt", "$scheduledFor"] } } },
        { $sort: { date: -1, id: -1 } },
        { $limit: 100 },
      ]),
    ]);
    const { features } = await getWorkspaceEntitlements(workspaceId);
    const connectedChannels = channels.filter(channel =>
      channel.status === "connected" && ["customer_credentials", "managed_oauth"].includes(channel.integrationMode));
    const publishedThisMonth = monthly?.posts ?? 0;
    const jobPosts = await db.find(posts, { workspaceId, id: { $in: [...new Set(recentJobs.map(job => job.postId))] } },
      { projection: { id: 1, title: 1, contentType: 1 } });
    const postById = new Map(jobPosts.map(post => [post.id, post]));
    const publicationRows = recentJobs
      .filter(job => postById.has(job.postId))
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
          date: job.date.toISOString(),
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
          completed: completedCount,
          failed: failedCount,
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
