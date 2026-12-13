import { z } from "zod";
import { SocialProviderError, type CustomerCredentials } from "./social-provider";
import { metaVersion, providerJson } from "./social-oauth-provider";
import type { SocialPlatform } from "./social-adapters";

/**
 * Reads the metrics of one published post from the network's own API, using the ID the network returned at publish
 * time. Only what the network reports is returned: a metric it does not give is absent, never zero.
 */
export type PostMetrics = Record<string, number>;

const count = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)]).pipe(z.number().finite().nonnegative().safe());
const insights = z.object({ data: z.array(z.object({
  name: z.string(),
  values: z.array(z.object({ value: z.unknown() })).optional(),
  total_value: z.object({ value: z.unknown() }).optional(),
})) });

/** Maps Meta/Threads insight rows to our names; rows that are not plain counts are skipped. */
function insightValues(raw: unknown, mapping: Record<string, string>) {
  const metrics: PostMetrics = {};
  for (const row of insights.parse(raw).data) {
    const key = mapping[row.name];
    if (!key) continue;
    const value = count.safeParse(row.total_value?.value ?? row.values?.[0]?.value);
    if (value.success) metrics[key] = (metrics[key] ?? 0) + value.data;
  }
  return metrics;
}

/** Optional extras: a denied or unknown metric group is left out instead of failing the whole read. */
async function optional(read: () => Promise<PostMetrics>): Promise<PostMetrics> {
  try { return await read(); }
  catch (error) {
    if (error instanceof SocialProviderError && [400, 403, 404, 422].includes(error.status)) return {};
    throw error;
  }
}

function requireSome(metrics: PostMetrics) {
  if (!Object.keys(metrics).length) throw new SocialProviderError("The network returned no metrics for this post yet.", 422);
  return metrics;
}

const day = (date: Date) => date.toISOString().slice(0, 10);

export async function readPostMetrics(platform: SocialPlatform, credentials: CustomerCredentials, postId: string, publishedAt: Date, deadline = Date.now() + 15000): Promise<PostMetrics> {
  const headers = { Authorization: `Bearer ${credentials.accessToken}` };
  const id = encodeURIComponent(postId);

  if (platform === "x") {
    const metric = z.object({ like_count: count, reply_count: count, retweet_count: count, quote_count: count, bookmark_count: count.optional(), impression_count: count.optional() });
    const result = z.object({ data: z.object({ id: z.string(), public_metrics: metric }) }).parse(await providerJson(`https://api.x.com/2/tweets/${id}?tweet.fields=public_metrics`, { headers }, deadline));
    if (result.data.id !== postId) throw new SocialProviderError("X returned a different post.", 502);
    const m = result.data.public_metrics;
    return { likes: m.like_count, comments: m.reply_count, reposts: m.retweet_count, quotes: m.quote_count,
      ...(m.bookmark_count !== undefined ? { saves: m.bookmark_count } : {}), ...(m.impression_count !== undefined ? { views: m.impression_count } : {}) };
  }

  if (platform === "youtube") {
    const result = z.object({ items: z.array(z.object({ id: z.string(), statistics: z.object({ viewCount: count.optional(), likeCount: count.optional(), commentCount: count.optional() }) })) })
      .parse(await providerJson(`https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${id}`, { headers }, deadline));
    const video = result.items.find(item => item.id === postId);
    if (!video) throw new SocialProviderError("YouTube no longer returns this video. It may be private or deleted.", 404);
    const s = video.statistics;
    // Hidden like counts are omitted by YouTube, so they stay unavailable rather than zero.
    return requireSome({ ...(s.viewCount !== undefined ? { views: s.viewCount } : {}), ...(s.likeCount !== undefined ? { likes: s.likeCount } : {}), ...(s.commentCount !== undefined ? { comments: s.commentCount } : {}) });
  }

  if (platform === "facebook") {
    const root = `https://graph.facebook.com/${metaVersion(credentials)}`;
    const summary = z.object({ summary: z.object({ total_count: count.optional() }).optional() });
    const post = z.object({ id: z.string(), reactions: summary.optional(), comments: summary.optional(), shares: z.object({ count }).optional() })
      .parse(await providerJson(`${root}/${id}?fields=id,reactions.limit(0).summary(true),comments.limit(0).summary(true),shares`, { headers }, deadline));
    const metrics: PostMetrics = {};
    if (post.reactions?.summary?.total_count !== undefined) metrics.reactions = post.reactions.summary.total_count;
    if (post.comments?.summary?.total_count !== undefined) metrics.comments = post.comments.summary.total_count;
    // Facebook omits the shares object until the first share; with reactions present that absence means none.
    metrics.shares = post.shares?.count ?? 0;
    Object.assign(metrics, await optional(async () => insightValues(
      await providerJson(`${root}/${id}/insights?metric=post_impressions_unique,post_clicks`, { headers }, deadline),
      { post_impressions_unique: "reach", post_clicks: "clicks" })));
    return metrics;
  }

  if (platform === "instagram") {
    const root = `https://${credentials.instagramLogin === "unified" ? "graph.facebook.com" : "graph.instagram.com"}/${metaVersion(credentials)}`;
    return requireSome(insightValues(
      await providerJson(`${root}/${id}/insights?metric=views,reach,likes,comments,shares,saved,total_interactions`, { headers }, deadline),
      { views: "views", reach: "reach", likes: "likes", comments: "comments", shares: "shares", saved: "saves", total_interactions: "engagements" }));
  }

  if (platform === "threads") {
    return requireSome(insightValues(
      await providerJson(`https://graph.threads.com/v1.0/${id}/insights?metric=views,likes,replies,reposts,quotes,shares`, { headers }, deadline),
      { views: "views", likes: "likes", replies: "comments", reposts: "reposts", quotes: "quotes", shares: "shares" }));
  }

  if (platform === "pinterest") {
    // Pin analytics cover at most 90 days and need a start date on or after the pin was created.
    const end = new Date();
    const start = new Date(Math.max(publishedAt.getTime(), end.getTime() - 89 * 86400000));
    const url = new URL(`https://api.pinterest.com/v5/pins/${id}/analytics`);
    url.search = new URLSearchParams({ start_date: day(start), end_date: day(end), metric_types: "IMPRESSION,SAVE,PIN_CLICK,OUTBOUND_CLICK" }).toString();
    const aggregate = z.object({ summary_metrics: z.record(z.string(), count).optional() });
    const data = z.object({ all: aggregate.optional(), ALL: aggregate.optional() }).parse(await providerJson(url.toString(), { headers }, deadline));
    const summary = data.all?.summary_metrics ?? data.ALL?.summary_metrics ?? {};
    const metrics: PostMetrics = {};
    for (const [source, key] of Object.entries({ IMPRESSION: "impressions", SAVE: "saves", PIN_CLICK: "pinClicks", OUTBOUND_CLICK: "clicks" })) if (summary[source] !== undefined) metrics[key] = summary[source];
    return requireSome(metrics);
  }

  if (platform === "tiktok") {
    if (!credentials.grantedScopes?.includes("video.list")) throw new SocialProviderError("TikTok post metrics need the video.list permission, which this connection does not have.", 422);
    const result = z.object({ data: z.object({ videos: z.array(z.object({ id: z.string(), view_count: count.optional(), like_count: count.optional(), comment_count: count.optional(), share_count: count.optional() })) }),
      error: z.object({ code: z.string() }) })
      .parse(await providerJson("https://open.tiktokapis.com/v2/video/query/?fields=id,view_count,like_count,comment_count,share_count",
        { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ filters: { video_ids: [postId] } }) }, deadline));
    if (result.error.code !== "ok") throw new SocialProviderError("TikTok did not return metrics for this video.", 422);
    const video = result.data.videos.find(item => item.id === postId);
    if (!video) throw new SocialProviderError("TikTok no longer returns this video. It may be private or deleted.", 404);
    return requireSome({ ...(video.view_count !== undefined ? { views: video.view_count } : {}), ...(video.like_count !== undefined ? { likes: video.like_count } : {}),
      ...(video.comment_count !== undefined ? { comments: video.comment_count } : {}), ...(video.share_count !== undefined ? { shares: video.share_count } : {}) });
  }

  if (platform === "linkedin") {
    if (!/^20\d{4}$/.test(credentials.apiVersion || "")) throw new SocialProviderError("Set your app's supported LinkedIn API version (YYYYMM).", 422);
    if (!/^urn:li:(share|ugcPost):\d+$/.test(postId)) throw new SocialProviderError("LinkedIn returned a post reference that analytics cannot read.", 422);
    const versioned = { ...headers, "Linkedin-Version": credentials.apiVersion!, "X-Restli-Protocol-Version": "2.0.0" };
    const kind = postId.startsWith("urn:li:share:") ? "share" : "ugcPost";
    const owner = credentials.accountId || "";
    if (/^urn:li:organization:\d+$/.test(owner)) {
      const url = `https://api.linkedin.com/rest/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=${encodeURIComponent(owner)}&${kind === "share" ? "shares" : "ugcPosts"}=List(${encodeURIComponent(postId)})`;
      const result = z.object({ elements: z.array(z.object({ totalShareStatistics: z.object({ impressionCount: count.optional(), uniqueImpressionsCount: count.optional(), clickCount: count.optional(), likeCount: count.optional(), commentCount: count.optional(), shareCount: count.optional() }) })) })
        .parse(await providerJson(url, { headers: versioned }, deadline));
      const stats = result.elements[0]?.totalShareStatistics;
      if (!stats) throw new SocialProviderError("LinkedIn returned no statistics for this post yet.", 422);
      const metrics: PostMetrics = {};
      for (const [source, key] of Object.entries({ impressionCount: "impressions", uniqueImpressionsCount: "reach", clickCount: "clicks", likeCount: "likes", commentCount: "comments", shareCount: "shares" }) as [keyof typeof stats, string][]) if (stats[source] !== undefined) metrics[key] = stats[source]!;
      return requireSome(metrics);
    }
    // Personal profiles: one request per metric, each optional.
    const metrics: PostMetrics = {};
    const entity = `(${kind === "share" ? "share" : "ugc"}:${encodeURIComponent(postId)})`;
    for (const [queryType, key] of Object.entries({ IMPRESSION: "impressions", MEMBERS_REACHED: "reach", REACTION: "reactions", COMMENT: "comments", RESHARE: "shares" })) {
      Object.assign(metrics, await optional(async () => {
        const result = z.object({ elements: z.array(z.object({ count })) }).parse(await providerJson(
          `https://api.linkedin.com/rest/memberCreatorPostAnalytics?q=entity&entity=${entity}&queryType=${queryType}&aggregation=TOTAL`, { headers: versioned }, deadline));
        return result.elements[0] ? { [key]: result.elements[0].count } : {};
      }));
    }
    return requireSome(metrics);
  }

  throw new SocialProviderError("This network does not offer post metrics.", 422);
}

/** Interactions: what the network calls engagement, or the sum of the actions it reports. */
export function engagementOf(metrics: PostMetrics): number | null {
  if (metrics.engagements !== undefined) return metrics.engagements;
  const parts = ["likes", "reactions", "comments", "shares", "reposts", "quotes", "saves"].filter(key => metrics[key] !== undefined);
  return parts.length ? parts.reduce((sum, key) => sum + metrics[key], 0) : null;
}

/** The audience the network reports for the post: people reached, else views, else impressions. */
export function audienceOf(metrics: PostMetrics): number | null {
  return metrics.reach ?? metrics.views ?? metrics.impressions ?? null;
}

/** Engagement rate over the reported audience; null when either side is unknown or the audience is zero. */
export function engagementRateOf(metrics: PostMetrics): number | null {
  const engagement = engagementOf(metrics);
  const audience = audienceOf(metrics);
  return engagement === null || !audience ? null : engagement / audience;
}
