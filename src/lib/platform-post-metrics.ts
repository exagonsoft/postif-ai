import { db } from "@/db";
import { postMetrics } from "@/db/post-metrics-schema";
import { WorkflowError } from "./post-policy";
import { engagementOf, engagementRateOf } from "./post-metrics-math";

type Actor = { user: { systemRole?: string } } | null;
const DAY = 86400000;

function median(values: number[]) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * Post metrics across every workspace, for the operator: how much each network is actually measured, why posts
 * are not, and typical results. Medians, because a single viral post would distort an average.
 */
export async function getPlatformPostMetrics(actor: Actor, days = 30) {
  if (actor?.user.systemRole !== "operator") throw new WorkflowError("Operator authorization required.", 403);
  const now = new Date();
  const since = new Date(now.getTime() - days * DAY);
  const rows = await db.find(postMetrics, { publishedAt: { $gte: since } },
    { projection: { platform: 1, status: 1, reason: 1, message: 1, metrics: 1, publishedAt: 1, workspaceId: 1 }, sort: { publishedAt: -1 }, limit: 20000 });

  const platforms = new Map<string, { tracked: number; withData: number; unavailable: number; interactions: number[]; rates: number[]; workspaces: Set<number> }>();
  const reasons = new Map<string, { platform: string; reason: string; count: number; message: string | null }>();
  const weeks = new Map<number, number>();
  const weekOf = (date: Date) => {
    const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
    return start - ((new Date(start).getUTCDay() + 6) % 7) * DAY;
  };
  for (let start = weekOf(since); start <= now.getTime(); start += 7 * DAY) weeks.set(start, 0);

  for (const row of rows) {
    const group = platforms.get(row.platform) ?? { tracked: 0, withData: 0, unavailable: 0, interactions: [], rates: [], workspaces: new Set<number>() };
    group.tracked++;
    group.workspaces.add(row.workspaceId);
    const hasData = Object.keys(row.metrics).length > 0;
    if (hasData) {
      group.withData++;
      const engagement = engagementOf(row.metrics);
      if (engagement !== null) group.interactions.push(engagement);
      const rate = engagementRateOf(row.metrics);
      if (rate !== null) group.rates.push(rate);
    }
    if (row.status === "unavailable") group.unavailable++;
    // Current problems: posts without data, and stopped posts, grouped by network and cause.
    if (row.reason && (!hasData || row.status === "unavailable")) {
      const key = `${row.platform}:${row.reason}`;
      const entry = reasons.get(key) ?? { platform: row.platform, reason: row.reason, count: 0, message: row.message };
      entry.count++;
      reasons.set(key, entry);
    }
    platforms.set(row.platform, group);
    const week = weekOf(row.publishedAt);
    if (weeks.has(week)) weeks.set(week, weeks.get(week)! + 1);
  }

  const tracked = rows.length;
  const withData = [...platforms.values()].reduce((sum, group) => sum + group.withData, 0);
  return {
    days,
    totals: { tracked, withData, coverage: tracked ? withData / tracked : null, workspaces: new Set(rows.map(row => row.workspaceId)).size },
    platforms: [...platforms].map(([platform, group]) => ({
      platform, tracked: group.tracked, withData: group.withData, unavailable: group.unavailable, workspaces: group.workspaces.size,
      coverage: group.tracked ? group.withData / group.tracked : null,
      medianInteractions: median(group.interactions), medianRate: median(group.rates),
    })).sort((a, b) => b.tracked - a.tracked),
    reasons: [...reasons.values()].sort((a, b) => b.count - a.count).slice(0, 20),
    weekly: [...weeks].map(([start, posts]) => ({ start: new Date(start).toISOString(), posts })),
    truncated: rows.length === 20000,
  };
}
export type PlatformPostMetrics = Awaited<ReturnType<typeof getPlatformPostMetrics>>;
