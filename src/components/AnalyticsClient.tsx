"use client";

import { useAppLanguage } from "@/i18n/provider";
import React, { useState } from "react";
import { useToast } from "./ToastProvider";
import Link from "next/link";
import { ChevronDown, Download } from "lucide-react";
import { BarChart, ChartLegend, ChartTable, HBarChart, LineChart, platformLabel, seriesColor } from "./charts";
import { audienceOf, engagementOf, engagementRateOf } from "@/lib/post-metrics-math";

interface Channel { id: number; platform: string; accountName: string; handle: string; followersCount: number }
interface ProviderSnapshot {
  id: number; socialAccountId: number; platform: string; day: string; capturedAt: string;
  metrics: Record<string, number>; unavailableMetrics: string[]; coverage: string;
}
interface SyncStatus { socialAccountId: number; analyticsStatus: string; analyticsMessage: string | null }
interface Publication { id: number; postId: number; title: string; contentType: string; platform: string; status: string; errorMessage: string | null; date: string }
interface SnapshotRow {
  id: number; platform: string; dateLabel: string; impressions: number; reach: number; engagements: number; likes: number;
  comments: number; shares: number; clicks: number; followers: number; postType: string; isSampleData: boolean;
}
export interface PostMetricRow {
  id: number; postId: number; title: string; platform: string; accountName: string; publishedAt: string;
  status: "tracking" | "done" | "unavailable"; reason: string | null; nextCheckAt: string | null;
  metrics: Record<string, number>; history: { hours: number; metrics: Record<string, number> }[];
}

const METRIC_ORDER = [
  "impressions", "uniqueImpressions", "reach", "views", "profileViews",
  "engagements", "reactions", "likes", "comments", "replies", "shares",
  "reposts", "quotes", "clicks", "pinClicks", "saves", "followers",
  "subscribers", "pageLikes", "posts", "videos", "media", "sampledPosts",
];
const DAY = 86400000;
/** Monday 00:00 UTC of the week containing `date`. */
function weekStart(date: Date) {
  const start = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  return start;
}

export function AnalyticsClient({
  snapshots, providerSnapshots, channels, statuses, publications, publicationStats, postMetrics = [], advanced = false, now,
}: {
  snapshots: SnapshotRow[]; providerSnapshots: ProviderSnapshot[]; channels: Channel[]; statuses: SyncStatus[];
  publications: Publication[]; publicationStats: { completed: number; failed: number; publishedThisMonth: number };
  postMetrics?: PostMetricRow[]; advanced?: boolean;
  /** Render time from the server, so ranges are stable between server and client renders. */
  now: number;
}) {
  const { t, formatDate, formatNumber } = useAppLanguage();
  const { toast } = useToast();
  const [range, setRange] = useState<30 | 90>(30);
  const [platformFilter, setPlatformFilter] = useState("all");
  const [sort, setSort] = useState<"recent" | "interactions" | "rate">("recent");
  const [openPost, setOpenPost] = useState<number | null>(null);
  const [postTypeFilter, setPostTypeFilter] = useState("all");

  const number = (value: number) => formatNumber(value, { notation: value >= 10000 ? "compact" : "standard", maximumFractionDigits: 1 });
  const percent = (value: number) => formatNumber(value, { style: "percent", maximumFractionDigits: 1 });
  const platformName = platformLabel;
  const displayMetric = (key: string) => {
    const translated = t(`customer.metric.${key}`);
    return translated.startsWith("customer.metric.") ? key.replace(/([a-z])([A-Z])/g, "$1 $2") : translated;
  };
  const displayStatus = (value: string) => {
    const translated = t(`customer.status.${value}`);
    return translated.startsWith("customer.status.") ? value.replaceAll("_", " ") : translated;
  };
  const displayPostType = (value: string) => ({
    "Educational Post": t("customer.text.262"), "Product Announcement": t("customer.text.263"),
    "Case Study": t("customer.text.264"), "Carousel": t("customer.text.265"), "Video Script": t("customer.text.266"),
  } as Record<string, string>)[value] ?? value;
  const displayDate = (value: string) => {
    const monthDay = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2})$/.exec(value);
    const date = monthDay
      ? new Date(Date.UTC(2000, ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].indexOf(monthDay[1]), Number(monthDay[2])))
      : /^\d{4}-\d{2}-\d{2}/.test(value) ? new Date(value) : null;
    return date && !Number.isNaN(date.getTime()) ? formatDate(date, { dateStyle: "medium", timeZone: "UTC" }) : value;
  };
  const shortDate = (date: Date) => formatDate(date, { day: "numeric", month: "short", timeZone: "UTC" });
  const readingLabel = (hours: number) => hours < 24 ? t("customer.analytics.hoursAfter", { hours: formatNumber(hours) }) : t("customer.analytics.daysAfter", { days: formatNumber(Math.round(hours / 24)) });

  // ---- Post metrics within the selected range and network ----
  const platforms = [...new Set([...channels.map(c => c.platform), ...postMetrics.map(p => p.platform), ...snapshots.map(row => row.platform)])].sort();
  const since = now - range * DAY;
  const posts = postMetrics.filter(row => Date.parse(row.publishedAt) >= since && (platformFilter === "all" || row.platform === platformFilter));
  const measured = posts.filter(row => Object.keys(row.metrics).length > 0);
  const totals = measured.reduce((sum, row) => {
    const engagement = engagementOf(row.metrics);
    const audience = audienceOf(row.metrics);
    if (engagement !== null) sum.interactions += engagement;
    if (audience !== null) sum.audience += audience;
    // The rate uses only posts where the network reports both sides.
    if (engagement !== null && audience) { sum.rateEngagement += engagement; sum.rateAudience += audience; }
    return sum;
  }, { interactions: 0, audience: 0, rateEngagement: 0, rateAudience: 0 });
  const deliveryCount = publicationStats.completed + publicationStats.failed;

  const weekly = (() => {
    const weeks = new Map<number, { interactions: number; posts: number }>();
    for (let start = weekStart(new Date(since)).getTime(); start <= now; start += 7 * DAY) weeks.set(start, { interactions: 0, posts: 0 });
    for (const row of measured) {
      const bucket = weeks.get(weekStart(new Date(row.publishedAt)).getTime());
      if (!bucket) continue;
      bucket.interactions += engagementOf(row.metrics) ?? 0;
      bucket.posts++;
    }
    return [...weeks].map(([start, value]) => ({ start: new Date(start), ...value }));
  })();

  const byPlatform = (() => {
    const groups = new Map<string, { interactions: number; posts: number; rateEngagement: number; rateAudience: number }>();
    for (const row of measured) {
      const engagement = engagementOf(row.metrics);
      if (engagement === null) continue;
      const group = groups.get(row.platform) ?? { interactions: 0, posts: 0, rateEngagement: 0, rateAudience: 0 };
      group.interactions += engagement; group.posts++;
      const audience = audienceOf(row.metrics);
      if (audience) { group.rateEngagement += engagement; group.rateAudience += audience; }
      groups.set(row.platform, group);
    }
    return [...groups].map(([platform, group]) => ({ platform, average: group.interactions / group.posts, posts: group.posts, rate: group.rateAudience ? group.rateEngagement / group.rateAudience : null }))
      .sort((a, b) => b.average - a.average);
  })();

  const sortedPosts = [...posts].sort((a, b) => {
    if (sort === "interactions") return (engagementOf(b.metrics) ?? -1) - (engagementOf(a.metrics) ?? -1);
    if (sort === "rate") return (engagementRateOf(b.metrics) ?? -1) - (engagementRateOf(a.metrics) ?? -1);
    return Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
  }).slice(0, 50);

  // ---- Followers per channel from the daily account snapshots ----
  const visibleChannels = channels.filter(channel => platformFilter === "all" || channel.platform === platformFilter);
  const followerSeries = (() => {
    const days = [...new Set(providerSnapshots.filter(s => Date.parse(s.day) >= since && s.metrics.followers !== undefined).map(s => s.day))].sort();
    const series = visibleChannels.map(channel => {
      const byDay = new Map(providerSnapshots.filter(s => s.socialAccountId === channel.id && s.metrics.followers !== undefined).map(s => [s.day, s.metrics.followers]));
      return { key: String(channel.id), name: `${channel.accountName} · ${platformName(channel.platform)}`, color: seriesColor(channel.platform), values: days.map(day => byDay.get(day) ?? null) };
    }).filter(s => s.values.filter(v => v !== null).length >= 2);
    return { days, series };
  })();

  // ---- Account-level snapshots (latest per channel) ----
  const latestSnapshots = (() => {
    const latest = new Map<number, ProviderSnapshot>();
    for (const snapshot of providerSnapshots) if (!latest.has(snapshot.socialAccountId)) latest.set(snapshot.socialAccountId, snapshot);
    return latest;
  })();
  const visibleSnapshots = visibleChannels.flatMap(channel => {
    const snapshot = latestSnapshots.get(channel.id);
    return snapshot ? [{ channel, snapshot }] : [];
  });
  const metricKeys = [...new Set(visibleSnapshots.flatMap(({ snapshot }) => Object.keys(snapshot.metrics)))].sort((a, b) => {
    const ai = METRIC_ORDER.indexOf(a), bi = METRIC_ORDER.indexOf(b);
    return (ai < 0 ? METRIC_ORDER.length : ai) - (bi < 0 ? METRIC_ORDER.length : bi) || a.localeCompare(b);
  });

  const statusText = (row: PostMetricRow) => {
    if (row.status === "tracking" && row.nextCheckAt && !row.reason) return t("customer.analytics.statusTracking", { date: formatDate(new Date(row.nextCheckAt), { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) });
    if (row.reason) return t(`customer.analytics.reason.${row.reason}`);
    return t(row.status === "done" ? "customer.analytics.statusDone" : "customer.analytics.noData");
  };

  const exportCsv = () => {
    if (!advanced) return;
    const cell = (value: string | number) => `"${String(value).replaceAll('"', '""')}"`;
    const keys = [...new Set(posts.flatMap(row => Object.keys(row.metrics)))].sort();
    const header = ["post", "network", "account", "published", "status", "interactions", "audience", "engagement rate", ...keys].map(cell).join(",");
    const lines = posts.map(row => [row.title, row.platform, row.accountName, row.publishedAt, row.status, engagementOf(row.metrics) ?? "", audienceOf(row.metrics) ?? "",
      engagementRateOf(row.metrics) ?? "", ...keys.map(key => row.metrics[key] ?? "")].map(cell).join(","));
    const url = URL.createObjectURL(new Blob([[header, ...lines].join("\n")], { type: "text/csv" }));
    const anchor = document.createElement("a");
    anchor.href = url; anchor.download = `postif-ai-post-metrics-${range}d.csv`; anchor.click();
    URL.revokeObjectURL(url);
    toast(t("customer.text.253"), t("customer.downloadedRows", { count: formatNumber(lines.length) }));
  };

  const filteredHistorical = snapshots.filter(row => (platformFilter === "all" || row.platform === platformFilter) && (postTypeFilter === "all" || row.postType === postTypeFilter));
  const historicalTypes = [...new Set(snapshots.map(row => row.postType))];
  const failures = publications.filter(row => ["failed", "blocked", "uncertain"].includes(row.status)).slice(0, 20);
  const card = "surface-card rounded-3xl p-5 sm:p-6";
  const control = "elevated-card rounded-xl px-3 py-2 text-xs font-bold";

  return (
    <div className="space-y-6">
      {/* Filters, in one row above everything they affect. */}
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-xs font-semibold">{t("customer.analytics.rangeLabel")}
          <select value={range} onChange={event => setRange(Number(event.target.value) as 30 | 90)} className={control}>
            <option value={30}>{t("customer.analytics.range30")}</option>
            <option value={90}>{t("customer.analytics.range90")}</option>
          </select>
        </label>
        <label htmlFor="analytics-platform" className="flex items-center gap-2 text-xs font-semibold">{t("customer.analytics.filterChannel")}
          <select id="analytics-platform" value={platformFilter} onChange={event => setPlatformFilter(event.target.value)} className={control}>
            <option value="all">{t("customer.analytics.allChannels")}</option>
            {platforms.map(platform => <option key={platform} value={platform}>{platformName(platform)}</option>)}
          </select>
        </label>
        {advanced && posts.length > 0 && <button type="button" onClick={exportCsv} className="ml-auto inline-flex items-center gap-1.5 rounded-xl bg-violet-600 px-4 py-2 text-xs font-bold text-white">
          <Download className="h-3.5 w-3.5" aria-hidden="true" /> {t("customer.text.267")}
        </button>}
      </div>

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5" aria-label={t("customer.analytics.summary")}>
        {[
          { label: t("customer.analytics.kpiMeasured"), value: formatNumber(measured.length), hint: t("customer.analytics.kpiMeasuredHint", { count: formatNumber(posts.length) }) },
          { label: t("customer.analytics.kpiAudience"), value: measured.length ? number(totals.audience) : "—", hint: t("customer.analytics.kpiAudienceHint") },
          { label: t("customer.analytics.kpiInteractions"), value: measured.length ? number(totals.interactions) : "—", hint: t("customer.analytics.kpiInteractionsHint") },
          { label: t("customer.analytics.kpiRate"), value: totals.rateAudience ? percent(totals.rateEngagement / totals.rateAudience) : "—", hint: t("customer.analytics.kpiRateHint") },
          { label: t("customer.analytics.deliveryRate"), value: deliveryCount ? percent(publicationStats.completed / deliveryCount) : "—", hint: t("customer.analytics.kpiDeliveryHint", { count: formatNumber(publicationStats.publishedThisMonth) }) },
        ].map(tile => <article key={tile.label} className="surface-card rounded-2xl p-4">
          <h2 className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">{tile.label}</h2>
          <p className="mt-1.5 text-2xl font-extrabold tabular-nums">{tile.value}</p>
          <p className="mt-1 text-[11px] text-[var(--text-secondary)]">{tile.hint}</p>
        </article>)}
      </section>

      {!postMetrics.length && <p className="rounded-2xl border border-dashed border-[var(--border-subtle)] p-5 text-sm text-[var(--text-secondary)]">{t("customer.analytics.noPostMetrics")}</p>}

      {measured.length > 0 && <div className="grid gap-6 xl:grid-cols-2">
        <section className={card} aria-labelledby="weekly-title">
          <h2 id="weekly-title" className="text-base font-extrabold">{t("customer.analytics.weeklyTitle")}</h2>
          <p className="mt-1 mb-4 text-xs text-[var(--text-secondary)]">{t("customer.analytics.weeklyHelp")}</p>
          <BarChart ariaLabel={t("customer.analytics.weeklyTitle")} valueLabel={t("customer.analytics.interactions")} format={number}
            data={weekly.map(week => ({ label: shortDate(week.start), value: week.interactions, detail: t("customer.analytics.postsCount", { count: formatNumber(week.posts) }) }))} />
          <ChartTable summary={t("customer.analytics.tableView")} columns={[t("customer.analytics.week"), t("customer.analytics.interactions"), t("customer.analytics.postsColumn")]}
            rows={weekly.map(week => [shortDate(week.start), formatNumber(week.interactions), formatNumber(week.posts)])} />
        </section>
        <section className={card} aria-labelledby="platform-title">
          <h2 id="platform-title" className="text-base font-extrabold">{t("customer.analytics.platformTitle")}</h2>
          <p className="mt-1 mb-4 text-xs text-[var(--text-secondary)]">{t("customer.analytics.platformHelp")}</p>
          {byPlatform.length ? <HBarChart ariaLabel={t("customer.analytics.platformTitle")} format={number}
            data={byPlatform.map(row => ({ key: row.platform, label: platformName(row.platform), value: row.average, color: seriesColor(row.platform), detail: t("customer.analytics.postsCount", { count: formatNumber(row.posts) }) }))} />
            : <p className="text-sm text-[var(--text-muted)]">{t("customer.analytics.noData")}</p>}
          <ChartTable summary={t("customer.analytics.tableView")} columns={[t("customer.analytics.network"), t("customer.analytics.avgInteractions"), t("customer.analytics.rate"), t("customer.analytics.postsColumn")]}
            rows={byPlatform.map(row => [platformName(row.platform), formatNumber(row.average, { maximumFractionDigits: 1 }), row.rate === null ? "—" : percent(row.rate), formatNumber(row.posts)])} />
        </section>
      </div>}

      {followerSeries.series.length > 0 && <section className={card} aria-labelledby="followers-title">
        <h2 id="followers-title" className="text-base font-extrabold">{t("customer.analytics.followersTitle")}</h2>
        <p className="mt-1 mb-3 text-xs text-[var(--text-secondary)]">{t("customer.analytics.followersHelp")}</p>
        <ChartLegend items={followerSeries.series} />
        <div className="mt-3"><LineChart ariaLabel={t("customer.analytics.followersTitle")} format={number}
          labels={followerSeries.days.map(day => shortDate(new Date(day)))} series={followerSeries.series} /></div>
        <ChartTable summary={t("customer.analytics.tableView")} columns={[t("customer.analytics.day"), ...followerSeries.series.map(s => s.name)]}
          rows={followerSeries.days.map((day, i) => [displayDate(day), ...followerSeries.series.map(s => s.values[i] === null ? "—" : formatNumber(s.values[i]!))])} />
      </section>}

      <section className={`${card} space-y-4`} aria-labelledby="posts-title">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="posts-title" className="text-base font-extrabold">{t("customer.analytics.postsTitle")}</h2>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">{t("customer.analytics.postsHelp")}</p>
          </div>
          <label className="flex items-center gap-2 text-xs font-semibold">{t("customer.analytics.sortLabel")}
            <select value={sort} onChange={event => setSort(event.target.value as typeof sort)} className={control}>
              <option value="recent">{t("customer.analytics.sortRecent")}</option>
              <option value="interactions">{t("customer.analytics.sortInteractions")}</option>
              <option value="rate">{t("customer.analytics.sortRate")}</option>
            </select>
          </label>
        </div>
        {sortedPosts.length ? <div className="overflow-x-auto"><table className="w-full min-w-[720px] text-left text-xs">
          <thead><tr className="border-b border-[var(--border-subtle)] text-[10px] uppercase text-[var(--text-muted)]">
            <th className="py-2.5 pr-4">{t("customer.analytics.post")}</th>
            <th className="py-2.5 pr-4">{t("customer.analytics.network")}</th>
            <th className="py-2.5 pr-4">{t("customer.analytics.publishedAt")}</th>
            <th className="py-2.5 pr-4 text-right">{t("customer.analytics.audience")}</th>
            <th className="py-2.5 pr-4 text-right">{t("customer.analytics.interactions")}</th>
            <th className="py-2.5 pr-4 text-right">{t("customer.analytics.rate")}</th>
            <th className="py-2.5">{t("customer.analytics.status")}</th>
          </tr></thead>
          <tbody className="divide-y divide-[var(--border-subtle)]">{sortedPosts.map(row => {
            const engagement = engagementOf(row.metrics), audience = audienceOf(row.metrics), rate = engagementRateOf(row.metrics);
            const open = openPost === row.id;
            return <React.Fragment key={row.id}>
              <tr>
                <td className="py-3 pr-4">
                  <button type="button" aria-expanded={open} onClick={() => setOpenPost(open ? null : row.id)} disabled={!row.history.length}
                    className="flex items-start gap-1.5 text-left font-semibold hover:text-cyan-400 disabled:cursor-default disabled:hover:text-inherit">
                    {row.history.length > 0 && <ChevronDown className={`mt-0.5 h-3.5 w-3.5 shrink-0 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" />}
                    <span>{row.title || t("customer.analytics.untitled")}</span>
                  </button>
                  {row.accountName && <div className="ml-5 text-[10px] text-[var(--text-muted)]">{row.accountName}</div>}
                </td>
                <td className="py-3 pr-4"><span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ background: seriesColor(row.platform) }} aria-hidden="true" />{platformName(row.platform)}</span></td>
                <td className="py-3 pr-4">{formatDate(new Date(row.publishedAt), { dateStyle: "medium" })}</td>
                <td className="py-3 pr-4 text-right tabular-nums">{audience === null ? "—" : formatNumber(audience)}</td>
                <td className="py-3 pr-4 text-right font-semibold tabular-nums">{engagement === null ? "—" : formatNumber(engagement)}</td>
                <td className="py-3 pr-4 text-right tabular-nums">{rate === null ? "—" : percent(rate)}</td>
                <td className={`py-3 ${row.status === "unavailable" ? "text-amber-400" : "text-[var(--text-secondary)]"}`}>{statusText(row)}</td>
              </tr>
              {open && <tr><td colSpan={7} className="pb-5">
                <div className="elevated-card rounded-2xl p-4">
                  <h3 className="text-sm font-bold">{t("customer.analytics.growthTitle")}</h3>
                  {row.history.length > 1 && <div className="mt-3"><LineChart height={180} ariaLabel={t("customer.analytics.growthTitle")} format={number}
                    labels={row.history.map(reading => readingLabel(reading.hours))}
                    series={[{ key: "interactions", name: t("customer.analytics.interactions"), color: seriesColor(row.platform), values: row.history.map(reading => engagementOf(reading.metrics)) }]} /></div>}
                  <div className="mt-3 overflow-x-auto"><table className="w-full text-left text-xs">
                    <thead className="text-[10px] uppercase text-[var(--text-muted)]"><tr>
                      <th className="py-1.5 pr-4">{t("customer.analytics.reading")}</th>
                      {[...new Set(row.history.flatMap(reading => Object.keys(reading.metrics)))].map(key => <th key={key} className="py-1.5 pr-4 text-right">{displayMetric(key)}</th>)}
                    </tr></thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]">{row.history.map((reading, i) => <tr key={i}>
                      <td className="py-1.5 pr-4">{readingLabel(reading.hours)}</td>
                      {[...new Set(row.history.flatMap(item => Object.keys(item.metrics)))].map(key => <td key={key} className="py-1.5 pr-4 text-right tabular-nums">{reading.metrics[key] === undefined ? "—" : formatNumber(reading.metrics[key])}</td>)}
                    </tr>)}</tbody>
                  </table></div>
                  <Link href={`/app/posts?postId=${row.postId}`} className="mt-3 inline-block text-xs font-semibold text-cyan-400 hover:underline">{t("customer.analytics.openPost")}</Link>
                </div>
              </td></tr>}
            </React.Fragment>;
          })}</tbody>
        </table></div> : <p className="rounded-2xl border border-dashed border-[var(--border-subtle)] p-5 text-sm text-[var(--text-secondary)]">{t("customer.analytics.noPublishedPosts")}</p>}
      </section>

      <details className={card}>
        <summary className="cursor-pointer text-base font-extrabold">{t("customer.analytics.channelMetrics")}</summary>
        <p className="mt-2 text-xs text-[var(--text-secondary)]">{t("customer.analytics.coverageNote")}</p>
        {metricKeys.length > 0 ? <div className="mt-4 overflow-x-auto"><table className="w-full min-w-[640px] text-left text-xs">
          <thead><tr className="border-b border-[var(--border-subtle)] text-[10px] uppercase text-[var(--text-muted)]">
            <th className="py-2.5 pr-4">{t("customer.analytics.channel")}</th>
            {metricKeys.map(key => <th key={key} className="py-2.5 pr-4">{displayMetric(key)}</th>)}
            <th className="py-2.5">{t("customer.analytics.lastCaptured")}</th>
          </tr></thead>
          <tbody className="divide-y divide-[var(--border-subtle)]">{visibleChannels.map(channel => {
            const snapshot = latestSnapshots.get(channel.id);
            return <tr key={channel.id}>
              <td className="py-3 pr-4"><div className="font-bold">{channel.accountName}</div><div className="text-[10px] uppercase text-[var(--text-muted)]">{platformName(channel.platform)}{channel.handle ? ` · ${channel.handle}` : ""}</div></td>
              {metricKeys.map(key => <td key={key} className="py-3 pr-4 font-semibold tabular-nums">{snapshot?.metrics[key] === undefined ? "—" : formatNumber(snapshot.metrics[key])}</td>)}
              <td className="py-3 text-[var(--text-secondary)]">{snapshot ? displayDate(snapshot.day) : t("customer.analytics.notSynced")}</td>
            </tr>;
          })}</tbody>
        </table></div> : <p className="mt-4 text-sm text-[var(--text-secondary)]">{channels.length ? t("customer.analytics.noMetrics") : t("customer.analytics.noChannels")}</p>}
        {visibleSnapshots.map(({ channel, snapshot }) => <details key={snapshot.id} className="mt-3 rounded-xl border border-[var(--border-subtle)] px-4 py-3 text-xs">
          <summary className="cursor-pointer font-semibold">{t("customer.analytics.coverageFor", { channel: channel.accountName })} · {displayDate(snapshot.day)}</summary>
          <p className="mt-2 leading-relaxed text-[var(--text-secondary)]">{snapshot.coverage}</p>
          {snapshot.unavailableMetrics.length > 0 && <p className="mt-2 text-[var(--text-muted)]">{t("customer.analytics.notAvailable")}: {snapshot.unavailableMetrics.map(displayMetric).join(", ")}</p>}
        </details>)}
        {statuses.filter(status => status.analyticsMessage && visibleChannels.some(channel => channel.id === status.socialAccountId)).map(status =>
          <p key={status.socialAccountId} className="mt-3 text-xs text-amber-400">{t("customer.analytics.syncIssue", {
            channel: channels.find(channel => channel.id === status.socialAccountId)?.accountName ?? String(status.socialAccountId), message: status.analyticsMessage!,
          })}</p>)}
      </details>

      <details className={card}>
        <summary className="cursor-pointer text-base font-extrabold">{t("customer.analytics.deliveryIssues")} {failures.length > 0 && <span className="ml-1 rounded-full bg-rose-500/15 px-2 py-0.5 text-xs text-rose-400">{failures.length}</span>}</summary>
        {failures.length ? <ul className="mt-3 divide-y divide-[var(--border-subtle)] text-xs">{failures.map(row => <li key={row.id} className="py-2.5">
          <Link href={`/app/posts?postId=${row.postId}`} className="font-semibold text-cyan-400 hover:underline">{row.title}</Link>
          <span className="ml-2 text-[var(--text-muted)]">{platformName(row.platform)} · {formatDate(new Date(row.date), { dateStyle: "medium" })} · {displayStatus(row.status)}</span>
          {row.errorMessage && <p className="mt-1 text-rose-400">{row.errorMessage}</p>}
        </li>)}</ul> : <p className="mt-3 text-sm text-[var(--text-secondary)]">{t("customer.analytics.noDeliveryIssues")}</p>}
      </details>

      {snapshots.length > 0 && <details className={card}>
        <summary className="cursor-pointer text-base font-extrabold">{t("customer.analytics.historicalSnapshots")}</summary>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-[var(--text-secondary)]">{t("customer.analytics.historicalNote")}</p>
          <label className="flex items-center gap-2 text-xs font-semibold">{t("customer.analytics.filterContentType")}
            <select value={postTypeFilter} onChange={event => setPostTypeFilter(event.target.value)} className={control}>
              <option value="all">{t("customer.text.261")}</option>
              {historicalTypes.map(type => <option key={type} value={type}>{displayPostType(type)}</option>)}
            </select>
          </label>
        </div>
        <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[720px] text-left text-xs">
          <thead><tr className="border-b border-[var(--border-subtle)] text-[10px] uppercase text-[var(--text-muted)]">
            {["277", "278", "279", "280", "281", "282", "283"].map(key => <th key={key} className="py-2.5 pr-4">{t(`customer.text.${key}`)}</th>)}
          </tr></thead>
          <tbody className="divide-y divide-[var(--border-subtle)]">{filteredHistorical.map(row => <tr key={row.id}>
            <td className="py-3 pr-4">{displayDate(row.dateLabel)}</td><td className="py-3 pr-4">{platformName(row.platform)}</td>
            <td className="py-3 pr-4">{displayPostType(row.postType)}</td><td className="py-3 pr-4">{formatNumber(row.impressions)}</td>
            <td className="py-3 pr-4">{formatNumber(row.engagements)}</td><td className="py-3 pr-4">{formatNumber(row.clicks)}</td><td className="py-3">{formatNumber(row.followers)}</td>
          </tr>)}</tbody>
        </table></div>
      </details>}
    </div>
  );
}
