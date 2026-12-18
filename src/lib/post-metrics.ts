import { db } from "@/db";
import { publishingJobs, socialAccounts } from "@/db/schema";
import { postMetrics, type PostMetric, type PostMetricReason } from "@/db/post-metrics-schema";
import { credentialsFor } from "./social-lifecycle";
import { readPostMetrics } from "./post-metrics-provider";
import { SocialProviderError } from "./social-provider";
import type { SocialPlatform } from "./social-adapters";

const HOUR = 3600000;
/** Readings after publishing: early reach, first day, the tail, and the settled total. Five reads per post. */
export const CHECKPOINT_HOURS = [1, 24, 72, 168, 720];
/** Posts published longer ago than the last checkpoint are not enrolled. */
const ENROLL_WINDOW = CHECKPOINT_HOURS.at(-1)! * HOUR;
const HISTORY_LIMIT = 12;
const MAX_TRANSIENT_FAILURES = 4;

/** The first checkpoint after `after`, or null once the last one has passed. */
export function nextCheckpoint(publishedAt: Date, after: Date) {
  const next = CHECKPOINT_HOURS.map(hours => new Date(publishedAt.getTime() + hours * HOUR)).find(time => time.getTime() > after.getTime());
  return next ?? null;
}

/** Adds a post-metrics row for each recently completed publication that does not have one yet. */
async function enroll(now: Date) {
  const jobs = await db.find(publishingJobs, { status: "completed", executedAt: { $gte: new Date(now.getTime() - ENROLL_WINDOW) } },
    { sort: { executedAt: -1 }, limit: 200, projection: { id: 1, workspaceId: 1, postId: 1, platform: 1, socialAccountId: 1, externalPostId: 1, executedAt: 1 } });
  if (!jobs.length) return 0;
  const known = new Set((await db.find(postMetrics, { jobId: { $in: jobs.map(job => job.id) } }, { projection: { jobId: 1 } })).map(row => row.jobId));
  const missing = jobs.filter(job => !known.has(job.id) && job.executedAt);
  if (!missing.length) return 0;
  await db.insert(postMetrics, missing.map(job => {
    const publishedAt = job.executedAt!;
    const trackable = !!job.externalPostId && !!job.socialAccountId;
    return {
      jobId: job.id, workspaceId: job.workspaceId, postId: job.postId, platform: job.platform,
      socialAccountId: job.socialAccountId ?? null, externalPostId: job.externalPostId, publishedAt,
      status: trackable ? "tracking" as const : "unavailable" as const,
      reason: trackable ? null : "no_post_id" as const,
      message: trackable ? null : "The network did not return a post ID when it was published.",
      // The first reading is due one hour after publishing, or now for publications enrolled later.
      nextCheckAt: trackable ? nextCheckpoint(publishedAt, new Date(publishedAt.getTime())) : null,
    };
  }), { ignoreDuplicates: true });
  return missing.length;
}

function classify(error: unknown): { reason: PostMetricReason; transient: boolean; message: string } {
  if (!(error instanceof SocialProviderError)) return { reason: "provider_error", transient: true, message: "The network returned data that could not be read." };
  if (error.status === 404) return { reason: "deleted", transient: false, message: error.message };
  if (error.status === 401 || error.status === 403) return { reason: "permission", transient: false, message: error.message };
  if (error.status === 422 || error.status === 400) return { reason: "no_data", transient: false, message: error.message };
  return { reason: "provider_error", transient: true, message: error.message };
}

async function check(row: PostMetric, now: Date, deadline: number) {
  // Claim the row so a parallel worker does not read the same post.
  const claimed = await db.update(postMetrics, { id: row.id, status: "tracking", nextCheckAt: row.nextCheckAt }, { nextCheckAt: new Date(now.getTime() + 15 * 60000), updatedAt: now });
  if (!claimed.length) return "skipped";
  const stop = (reason: PostMetricReason, message: string) =>
    db.update(postMetrics, { id: row.id }, { status: "unavailable", reason, message, nextCheckAt: null, lastCheckedAt: now, updatedAt: now });

  const [account] = row.socialAccountId ? await db.find(socialAccounts, { id: row.socialAccountId, workspaceId: row.workspaceId }) : [];
  if (!account || account.status === "disconnected") { await stop("disconnected", "The channel was disconnected."); return "unavailable"; }
  let credentials;
  try { credentials = (await credentialsFor(account)).credentials; }
  catch { await stop("disconnected", "The channel's credentials are missing. Reconnect it."); return "unavailable"; }
  if (credentials.analyticsEnabled === false) { await stop("not_authorized", "Analytics was not authorized for this connection."); return "unavailable"; }

  const next = nextCheckpoint(row.publishedAt, now);
  try {
    const metrics = await readPostMetrics(row.platform as SocialPlatform, credentials, row.externalPostId!, row.publishedAt, deadline);
    const reading = { at: now, hours: Math.round((now.getTime() - row.publishedAt.getTime()) / HOUR), metrics };
    await db.update(postMetrics, { id: row.id }, {
      metrics, history: [...row.history, reading].slice(-HISTORY_LIMIT), reason: null, message: null, failures: 0,
      status: next ? "tracking" : "done", nextCheckAt: next, lastCheckedAt: now, updatedAt: now,
    });
    return "read";
  } catch (error) {
    const { reason, transient, message } = classify(error);
    if (transient && row.failures + 1 < MAX_TRANSIENT_FAILURES) {
      await db.update(postMetrics, { id: row.id }, { failures: row.failures + 1, reason, message, nextCheckAt: new Date(now.getTime() + HOUR), lastCheckedAt: now, updatedAt: now });
      return "retry";
    }
    if (reason === "deleted") { await stop("deleted", message); return "unavailable"; }
    // Data can arrive late (Instagram up to 48 hours) and permissions can be fixed: try again at the next checkpoint.
    // Earlier readings are kept; only a post that never produced any ends as unavailable.
    const hasData = Object.keys(row.metrics).length > 0;
    await db.update(postMetrics, { id: row.id }, {
      reason, message, failures: 0, lastCheckedAt: now, updatedAt: now, nextCheckAt: next,
      status: next ? "tracking" : hasData ? "done" : "unavailable",
    });
    return "failed";
  }
}

/** Worker phase: enrolls new publications and reads the posts whose next checkpoint is due. */
export async function trackPostMetrics({ deadline = Date.now() + 20000, limit = 10 }: { deadline?: number; limit?: number } = {}) {
  const now = new Date();
  const enrolled = await enroll(now);
  const due = await db.find(postMetrics, { status: "tracking", nextCheckAt: { $lte: now } }, { sort: { nextCheckAt: 1 }, limit });
  const result = { enrolled, read: 0, retry: 0, failed: 0, unavailable: 0, skipped: 0 };
  for (const row of due) {
    if (Date.now() + 2000 >= deadline) break;
    result[await check(row, new Date(), deadline)]++;
  }
  return result;
}
