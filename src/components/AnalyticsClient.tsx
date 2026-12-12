"use client";

import { useAppLanguage } from "@/i18n/provider";
import React, { useMemo, useState } from "react";
import { useToast } from "./ToastProvider";
import Link from "next/link";
import { Download, BarChart3 } from "lucide-react";

interface Channel {
  id: number;
  platform: string;
  accountName: string;
  handle: string;
  followersCount: number;
}

interface ProviderSnapshot {
  id: number;
  socialAccountId: number;
  platform: string;
  day: string;
  capturedAt: string;
  metrics: Record<string, number>;
  unavailableMetrics: string[];
  coverage: string;
}

interface SyncStatus {
  socialAccountId: number;
  analyticsStatus: string;
  analyticsMessage: string | null;
}

interface Publication {
  id: number;
  postId: number;
  title: string;
  contentType: string;
  platform: string;
  status: string;
  errorMessage: string | null;
  date: string;
}

interface SnapshotRow {
  id: number;
  platform: string;
  dateLabel: string;
  impressions: number;
  reach: number;
  engagements: number;
  likes: number;
  comments: number;
  shares: number;
  clicks: number;
  followers: number;
  postType: string;
  isSampleData: boolean;
}

const METRIC_ORDER = [
  "impressions", "uniqueImpressions", "reach", "views", "profileViews",
  "engagements", "reactions", "likes", "comments", "replies", "shares",
  "reposts", "quotes", "clicks", "pinClicks", "saves", "followers",
  "subscribers", "pageLikes", "posts", "videos", "media", "sampledPosts",
];

export function AnalyticsClient({
  snapshots,
  providerSnapshots,
  channels,
  statuses,
  publications,
  publicationStats,
  advanced = false,
}: {
  snapshots: SnapshotRow[];
  providerSnapshots: ProviderSnapshot[];
  channels: Channel[];
  statuses: SyncStatus[];
  publications: Publication[];
  publicationStats: { completed: number; failed: number; publishedThisMonth: number };
  advanced?: boolean;
}) {
  const { t, formatDate, formatNumber } = useAppLanguage();
  const { toast } = useToast();
  const [platformFilter, setPlatformFilter] = useState("all");
  const [postTypeFilter, setPostTypeFilter] = useState("all");

  const latestSnapshots = useMemo(() => {
    const latest = new Map<number, ProviderSnapshot>();
    for (const snapshot of providerSnapshots) {
      if (!latest.has(snapshot.socialAccountId)) latest.set(snapshot.socialAccountId, snapshot);
    }
    return latest;
  }, [providerSnapshots]);

  const visibleChannels = channels.filter(channel =>
    platformFilter === "all" || channel.platform === platformFilter);
  const visibleSnapshots = visibleChannels.flatMap(channel => {
    const snapshot = latestSnapshots.get(channel.id);
    return snapshot ? [{ channel, snapshot }] : [];
  });
  const metricKeys = [...new Set(visibleSnapshots.flatMap(({ snapshot }) => Object.keys(snapshot.metrics)))]
    .sort((a, b) => {
      const ai = METRIC_ORDER.indexOf(a);
      const bi = METRIC_ORDER.indexOf(b);
      return (ai < 0 ? METRIC_ORDER.length : ai) - (bi < 0 ? METRIC_ORDER.length : bi) || a.localeCompare(b);
    });

  const deliveryCount = publicationStats.completed + publicationStats.failed;
  const deliveryRate = deliveryCount
    ? formatNumber(publicationStats.completed / deliveryCount, { style: "percent", maximumFractionDigits: 0 })
    : "—";
  const audience = channels.reduce((total, channel) =>
    total + (latestSnapshots.get(channel.id)?.metrics.followers ?? channel.followersCount), 0);

  const displayMetric = (key: string) => {
    const translated = t(`customer.metric.${key}`);
    return translated.startsWith("customer.metric.") ? key.replace(/([a-z])([A-Z])/g, "$1 $2") : translated;
  };
  const displayStatus = (value: string) => {
    const translated = t(`customer.status.${value}`);
    return translated.startsWith("customer.status.") ? value.replaceAll("_", " ") : translated;
  };
  const displayPostType = (value: string) => ({
    "Educational Post": t("customer.text.262"),
    "Product Announcement": t("customer.text.263"),
    "Case Study": t("customer.text.264"),
    "Carousel": t("customer.text.265"),
    "Video Script": t("customer.text.266"),
  } as Record<string, string>)[value] ?? value;
  const displayDate = (value: string) => {
    const monthDay = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2})$/.exec(value);
    const date = monthDay
      ? new Date(Date.UTC(2000, ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].indexOf(monthDay[1]), Number(monthDay[2])))
      : /^\d{4}-\d{2}-\d{2}/.test(value) ? new Date(value) : null;
    return date && !Number.isNaN(date.getTime())
      ? formatDate(date, { dateStyle: "medium", timeZone: "UTC" })
      : value;
  };

  const exportCsv = () => {
    if (!advanced) return;
    const csvCell = (value: string | number) => `"${String(value).replaceAll('"', '""')}"`;
    const lines = visibleSnapshots.map(({ channel, snapshot }) =>
      [channel.platform, channel.accountName, snapshot.day,
        ...metricKeys.map(key => snapshot.metrics[key] ?? "")].map(csvCell).join(","));
    const header = ["platform", "account", "captured day", ...metricKeys].map(csvCell).join(",");
    const blob = new Blob([[header, ...lines].join("\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `postif-ai-channel-analytics-${platformFilter}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    toast(t("customer.text.253"), t("customer.downloadedRows", { count: formatNumber(lines.length) }));
  };

  const platforms = [...new Set([...channels.map(channel => channel.platform), ...snapshots.map(row => row.platform)])].sort();
  const recentPublications = publications.slice(0, 50);
  const filteredHistorical = snapshots.filter(row =>
    (platformFilter === "all" || row.platform === platformFilter) &&
    (postTypeFilter === "all" || row.postType === postTypeFilter));
  const historicalTypes = [...new Set(snapshots.map(row => row.postType))];

  return (
    <div className="space-y-8">
      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-label={t("customer.analytics.summary")}>
        {[
          { label: t("customer.analytics.connectedChannels"), value: formatNumber(channels.length), color: "text-cyan-400" },
          { label: t("customer.analytics.audience"), value: formatNumber(audience), color: "text-violet-400" },
          { label: t("customer.analytics.publishedThisMonth"), value: formatNumber(publicationStats.publishedThisMonth), color: "text-emerald-400" },
          { label: t("customer.analytics.deliveryRate"), value: deliveryRate, color: "text-amber-400" },
        ].map(card => (
          <article key={card.label} className="surface-card rounded-3xl p-5">
            <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">{card.label}</h2>
            <p className={`mt-2 text-3xl font-extrabold ${card.color}`}>{card.value}</p>
          </article>
        ))}
      </section>

      <section className="surface-card space-y-5 rounded-3xl p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <BarChart3 className="h-5 w-5 text-violet-400" />
              <h2 className="text-base font-extrabold">{t("customer.analytics.channelMetrics")}</h2>
            </div>
            <p className="mt-1 max-w-3xl text-xs text-[var(--text-secondary)]">{t("customer.analytics.coverageNote")}</p>
          </div>
          {advanced && <button
            type="button"
            onClick={exportCsv}
            className="inline-flex items-center gap-1.5 rounded-xl bg-violet-600 px-4 py-2 text-xs font-bold text-white"
          >
            <Download className="h-3.5 w-3.5" /> {t("customer.text.267")}
          </button>}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="analytics-platform" className="text-xs font-semibold">{t("customer.analytics.filterChannel")}</label>
          <select
            id="analytics-platform"
            value={platformFilter}
            onChange={event => setPlatformFilter(event.target.value)}
            className="elevated-card rounded-xl px-3 py-2 text-xs font-bold"
          >
            <option value="all">{t("customer.analytics.allChannels")}</option>
            {platforms.map(platform => <option key={platform} value={platform}>{platform}</option>)}
          </select>
        </div>

        {metricKeys.length > 0 ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {metricKeys.map(key => {
              const rows = visibleSnapshots.filter(({ snapshot }) => snapshot.metrics[key] !== undefined);
              const total = rows.reduce((sum, { snapshot }) => sum + snapshot.metrics[key], 0);
              return (
                <article key={key} className="elevated-card rounded-2xl p-4">
                  <h3 className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">{displayMetric(key)}</h3>
                  <p className="mt-1 text-2xl font-extrabold">{formatNumber(total)}</p>
                  <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
                    {t("customer.analytics.availableOn", { count: formatNumber(rows.length) })}
                  </p>
                </article>
              );
            })}
          </div>
        ) : (
          <p className="rounded-2xl border border-dashed border-[var(--border-subtle)] p-5 text-sm text-[var(--text-secondary)]">
            {channels.length ? t("customer.analytics.noMetrics") : t("customer.analytics.noChannels")}
          </p>
        )}

        {visibleChannels.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-[10px] uppercase text-[var(--text-muted)]">
                  <th className="py-2.5 pr-4">{t("customer.analytics.channel")}</th>
                  {metricKeys.map(key => <th key={key} className="py-2.5 pr-4">{displayMetric(key)}</th>)}
                  <th className="py-2.5">{t("customer.analytics.lastCaptured")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {visibleChannels.map(channel => {
                  const snapshot = latestSnapshots.get(channel.id);
                  return (
                    <tr key={channel.id}>
                      <td className="py-3 pr-4">
                        <div className="font-bold">{channel.accountName}</div>
                        <div className="text-[10px] uppercase text-[var(--text-muted)]">
                          {channel.platform}{channel.handle ? ` · ${channel.handle}` : ""}
                        </div>
                      </td>
                      {metricKeys.map(key => (
                        <td key={key} className="py-3 pr-4 font-semibold">
                          {snapshot?.metrics[key] === undefined ? "—" : formatNumber(snapshot.metrics[key])}
                        </td>
                      ))}
                      <td className="py-3 text-[var(--text-secondary)]">
                        {snapshot ? displayDate(snapshot.day) : t("customer.analytics.notSynced")}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {visibleSnapshots.map(({ channel, snapshot }) => (
          <details key={snapshot.id} className="rounded-xl border border-[var(--border-subtle)] px-4 py-3 text-xs">
            <summary className="cursor-pointer font-semibold">
              {t("customer.analytics.coverageFor", { channel: channel.accountName })} · {displayDate(snapshot.day)}
            </summary>
            <p className="mt-2 leading-relaxed text-[var(--text-secondary)]">{snapshot.coverage}</p>
            {snapshot.unavailableMetrics.length > 0 && (
              <p className="mt-2 text-[var(--text-muted)]">
                {t("customer.analytics.notAvailable")}: {snapshot.unavailableMetrics.map(displayMetric).join(", ")}
              </p>
            )}
          </details>
        ))}

        {statuses.filter(status => status.analyticsMessage && visibleChannels.some(channel => channel.id === status.socialAccountId)).map(status => (
          <p key={status.socialAccountId} className="text-xs text-amber-400">
            {t("customer.analytics.syncIssue", {
              channel: channels.find(channel => channel.id === status.socialAccountId)?.accountName ?? String(status.socialAccountId),
              message: status.analyticsMessage!,
            })}
          </p>
        ))}
      </section>

      <section className="surface-card space-y-4 rounded-3xl p-6">
        <div>
          <h2 className="text-base font-extrabold">{t("customer.analytics.postPerformance")}</h2>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">{t("customer.analytics.postCoverageNote")}</p>
        </div>
        {recentPublications.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[620px] text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-[10px] uppercase text-[var(--text-muted)]">
                  <th className="py-2.5 pr-4">{t("customer.analytics.post")}</th>
                  <th className="py-2.5 pr-4">{t("customer.analytics.channel")}</th>
                  <th className="py-2.5 pr-4">{t("customer.analytics.publishedAt")}</th>
                  <th className="py-2.5">{t("customer.analytics.deliveryStatus")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {recentPublications.map(row => (
                  <tr key={row.id}>
                    <td className="py-3 pr-4">
                      <Link href={`/app/posts?postId=${row.postId}`} className="font-semibold text-cyan-400 hover:underline">{row.title}</Link>
                      <div className="text-[10px] text-[var(--text-muted)]">{displayPostType(row.contentType)}</div>
                      {row.errorMessage && ["failed", "blocked", "uncertain"].includes(row.status) && <div className="mt-1 text-[10px] text-rose-400">{row.errorMessage}</div>}
                    </td>
                    <td className="py-3 pr-4 uppercase">{row.platform}</td>
                    <td className="py-3 pr-4">{formatDate(new Date(row.date), { dateStyle: "medium" })}</td>
                    <td className="py-3">{displayStatus(row.status)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="rounded-2xl border border-dashed border-[var(--border-subtle)] p-5 text-sm text-[var(--text-secondary)]">
            {t("customer.analytics.noPublishedPosts")}
          </p>
        )}
      </section>

      {snapshots.length > 0 && (
        <section className="surface-card space-y-4 rounded-3xl p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-extrabold">{t("customer.analytics.historicalSnapshots")}</h2>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">{t("customer.analytics.historicalNote")}</p>
            </div>
            <label className="flex items-center gap-2 text-xs font-semibold">
              {t("customer.analytics.filterContentType")}
              <select value={postTypeFilter} onChange={event => setPostTypeFilter(event.target.value)} className="elevated-card rounded-xl px-3 py-2">
                <option value="all">{t("customer.text.261")}</option>
                {historicalTypes.map(type => <option key={type} value={type}>{displayPostType(type)}</option>)}
              </select>
            </label>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-[10px] uppercase text-[var(--text-muted)]">
                  <th className="py-2.5 pr-4">{t("customer.text.277")}</th>
                  <th className="py-2.5 pr-4">{t("customer.text.278")}</th>
                  <th className="py-2.5 pr-4">{t("customer.text.279")}</th>
                  <th className="py-2.5 pr-4">{t("customer.text.280")}</th>
                  <th className="py-2.5 pr-4">{t("customer.text.281")}</th>
                  <th className="py-2.5 pr-4">{t("customer.text.282")}</th>
                  <th className="py-2.5">{t("customer.text.283")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {filteredHistorical.map(row => (
                  <tr key={row.id}>
                    <td className="py-3 pr-4">{displayDate(row.dateLabel)}</td>
                    <td className="py-3 pr-4 uppercase">{row.platform}</td>
                    <td className="py-3 pr-4">{displayPostType(row.postType)}</td>
                    <td className="py-3 pr-4">{formatNumber(row.impressions)}</td>
                    <td className="py-3 pr-4">{formatNumber(row.engagements)}</td>
                    <td className="py-3 pr-4">{formatNumber(row.clicks)}</td>
                    <td className="py-3">{formatNumber(row.followers)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
