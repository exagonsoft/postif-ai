import { db } from "@/db";
import { mediaAssets, posts } from "@/db/schema";
import { postMetrics } from "@/db/post-metrics-schema";
import { engagementOf, engagementRateOf } from "./post-metrics-math";

export interface PostResult { platform: string; concept: string; format: "text" | "image" | "video" | "gif"; weekday: string; engagement: number; engagementRate: number | null }
export interface PerformanceSummary {
  days: number; posts: number;
  best: PostResult[]; weakest: PostResult[];
  platforms: { platform: string; posts: number; averageEngagement: number; averageRate: number | null }[];
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const round = (value: number, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;

/**
 * What worked for this workspace recently, from the metrics the networks reported for its published posts: the best
 * and weakest posts and the average per network. The planner leans on it so each week learns from the last ones.
 * Null when there are too few measured posts to say anything.
 */
export async function recentPerformance(workspaceId: number, { days = 60, minimum = 3 } = {}): Promise<PerformanceSummary | null> {
  const since = new Date(Date.now() - days * 86400000);
  const rows = (await db.find(postMetrics, { workspaceId, publishedAt: { $gte: since }, status: { $in: ["tracking", "done"] } },
    { sort: { publishedAt: -1 }, limit: 300, projection: { postId: 1, platform: 1, metrics: 1, publishedAt: 1 } }))
    .map(row => ({ ...row, engagement: engagementOf(row.metrics), rate: engagementRateOf(row.metrics) }))
    .filter((row): row is typeof row & { engagement: number } => row.engagement !== null);
  if (rows.length < minimum) return null;
  const postRows = await db.find(posts, { workspaceId, id: { $in: [...new Set(rows.map(row => row.postId))] } },
    { projection: { id: 1, title: 1, topic: 1, mediaIds: 1, automaticMedia: 1, timezone: 1 } });
  const byId = new Map(postRows.map(post => [post.id, post]));
  const mediaIds = [...new Set(postRows.flatMap(post => post.mediaIds ?? []))];
  const media = new Map((mediaIds.length ? await db.find(mediaAssets, { workspaceId, id: { $in: mediaIds } }, { projection: { id: 1, assetType: 1 } }) : [])
    .map(asset => [asset.id, asset.assetType]));
  const results = rows.map(row => {
    const post = byId.get(row.postId);
    const types = (post?.mediaIds ?? []).map(id => media.get(id)).filter(Boolean);
    const format = (types.includes("video") ? "video" : types.includes("gif") ? "gif" : types.length ? "image" : post?.automaticMedia?.kind ?? "text") as PostResult["format"];
    const weekday = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: post?.timezone || "UTC" }).format(row.publishedAt);
    return { platform: row.platform, concept: (post?.topic || post?.title || "").replace(/\s+/g, " ").slice(0, 140), format,
      weekday: WEEKDAYS.includes(weekday) ? weekday : "", engagement: row.engagement, engagementRate: row.rate === null ? null : round(row.rate * 100) };
  });
  // Rate when the network reports an audience, otherwise raw interactions, so networks without reach still compare.
  const score = (result: PostResult) => result.engagementRate ?? result.engagement;
  const ranked = [...results].sort((a, b) => score(b) - score(a));
  const platforms = [...new Set(results.map(result => result.platform))].map(platform => {
    const own = results.filter(result => result.platform === platform);
    const rates = own.map(result => result.engagementRate).filter((rate): rate is number => rate !== null);
    return { platform, posts: own.length, averageEngagement: round(own.reduce((sum, result) => sum + result.engagement, 0) / own.length, 1),
      averageRate: rates.length ? round(rates.reduce((sum, rate) => sum + rate, 0) / rates.length) : null };
  });
  return { days, posts: results.length, best: ranked.slice(0, 5), weakest: ranked.length > 6 ? ranked.slice(-3).reverse() : [], platforms };
}

/** English name of a language code ("es" → "Spanish"), for prompts; English when unknown. */
export function languageName(code: string | null | undefined) {
  const value = (code || "").trim();
  if (!value) return "English";
  try { return new Intl.DisplayNames(["en"], { type: "language" }).of(value) || "English"; }
  catch { return "English"; }
}
