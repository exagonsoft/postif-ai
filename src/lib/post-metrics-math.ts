/** Figures derived from a post's network metrics. Pure, so both server and client use them. */
type PostMetrics = Record<string, number>;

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
