import { db } from "@/db";
import { mediaAssets, posts, publishingJobs, socialAccounts, type PublishingJobsDocument } from "@/db/schema";
import { credentialsFor } from "./social-lifecycle";
import { SocialProviderError, type CustomerCredentials, type ProviderResult } from "./social-provider";
import type { SocialPlatform } from "./social-adapters";
import { canonicalPermalink, findPublishedPosts, isCanonicalPlatform, resolvePublicationLink } from "./publication-links";
import { safePermalink, toPublicationResult, type PublicationResult } from "./publication-view";
import { withWorkerDeadline } from "./worker-network";

/** Waits between checks of a missing link: Meta answers in seconds, TikTok moderation can take days. */
const LINK_CHECKS = [30000, 120000, 600000, 3600000, 6 * 3600000, 24 * 3600000, 72 * 3600000];
const OUTCOME_CHECKS = [60000, 300000, 1800000, 6 * 3600000, 24 * 3600000];
/** Publications saved before links existed get theirs while they are recent. */
const LEGACY_WINDOW = 90 * 24 * 3600000;

export const uncertainFields = () => ({ status: "uncertain", resultChecks: 0, resultCheckAt: new Date(Date.now() + OUTCOME_CHECKS[0]) });

type Completed = Extract<ProviderResult, { status: "completed" }>;

/**
 * Saves a confirmed publication. The network already has the post, so a database failure here is retried and never
 * reported as a publishing failure: the checkpoint still marks the job as sent, and reconciliation finishes it.
 */
export async function recordPublication(job: Pick<PublishingJobsDocument, "id" | "platform">, result: Completed) {
  const executedAt = new Date();
  for (const wait of [0, 200, 1000]) {
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    try {
      // "uncertain" is included: another worker may have given up on this send just before its confirmation arrived.
      const [saved] = await db.update(publishingJobs, { id: job.id, status: { $in: ["processing", "uncertain"] } }, {
        status: "completed", externalPostId: result.id, operationId: result.operationId ?? null, executedAt, encryptedProviderState: null, errorMessage: null,
        permalink: null, permalinkStatus: "pending", permalinkReason: "processing", resultChecks: 0, resultCheckAt: new Date(executedAt.getTime() + LINK_CHECKS[0]),
      });
      return saved ?? null;
    } catch { /* Tried again below; the last failure is reported once. */ }
  }
  // The post ID is public information and the only way to finish this record by hand.
  console.error("Publication confirmed but not saved", { jobId: job.id, platform: job.platform, externalPostId: result.id });
  return null;
}

async function accountAccess(job: PublishingJobsDocument): Promise<CustomerCredentials | null> {
  const [account] = job.socialAccountId ? await db.find(socialAccounts, { id: job.socialAccountId, workspaceId: job.workspaceId }) : [];
  if (!account || account.status === "disconnected") return null;
  try { return (await credentialsFor(account)).credentials; } catch { return null; }
}

/** Gets and saves the link of a published destination. It can only add information: the publication stays completed. */
export async function attachPublicationLink(jobId: number, deadline: number, known?: CustomerCredentials) {
  const [job] = await db.find(publishingJobs, { id: jobId, status: "completed" });
  if (!job) return null;
  const [post] = await db.find(posts, { id: job.postId, workspaceId: job.workspaceId });
  if (!post) return null;
  if (!job.accountHandle && job.socialAccountId) {
    const [account] = await db.find(socialAccounts, { id: job.socialAccountId, workspaceId: job.workspaceId });
    if (account) Object.assign(job, { accountName: account.accountName, accountHandle: account.handle });
  }
  const credentials = canonicalPermalink(job) || isCanonicalPlatform(job.platform) ? null : known ?? await accountAccess(job);
  const hasVideo = job.platform === "tiktok" && post.mediaIds.length ? (await db.find(mediaAssets, { workspaceId: post.workspaceId, id: { $in: post.mediaIds } })).some(asset => asset.assetType === "video") : false;
  const link = await withWorkerDeadline(deadline, () => resolvePublicationLink(job, { tiktokOptions: post.tiktokOptions, hasVideo }, credentials, deadline));
  const checks = (job.resultChecks ?? 0) + 1;
  const wait = LINK_CHECKS[checks];
  const waiting = link.status === "pending" && wait !== undefined;
  const [saved] = await db.update(publishingJobs, { id: job.id, status: "completed" }, {
    accountName: job.accountName ?? null, accountHandle: job.accountHandle ?? null, resultChecks: checks,
    resultCheckAt: waiting ? new Date(Date.now() + wait) : null,
    ...(link.externalPostId && !job.externalPostId ? { externalPostId: link.externalPostId } : {}),
    ...(link.status === "available"
      ? { permalink: link.url, permalinkStatus: "available" as const, permalinkReason: null, ...(link.publishedAt ? { remotePublishedAt: link.publishedAt } : {}) }
      : { permalinkStatus: waiting ? "pending" as const : "unavailable" as const, permalinkReason: link.reason }),
  });
  return saved ?? null;
}

/** An interrupted send may have reached the network: looks for the post there. Returns true once it is confirmed. */
async function confirmUncertain(job: PublishingJobsDocument, deadline: number) {
  const checks = (job.resultChecks ?? 0) + 1;
  const next = OUTCOME_CHECKS[checks];
  const postpone = () => db.update(publishingJobs, { id: job.id, status: "uncertain" }, { resultChecks: checks, resultCheckAt: next ? new Date(Date.now() + next) : null });
  const [post] = await db.find(posts, { id: job.postId, workspaceId: job.workspaceId });
  const credentials = post && await accountAccess(job);
  if (!post || !credentials) { await postpone(); return false; }
  try {
    const found = await withWorkerDeadline(deadline, () => findPublishedPosts(job.platform as SocialPlatform, credentials, post, new Date(job.scheduledFor.getTime() - 120000), deadline));
    const taken = found.length ? await db.find(publishingJobs, { platform: job.platform, externalPostId: { $in: found.map(item => item.id) } }) : [];
    const candidates = found.filter(item => !taken.some(other => other.externalPostId === item.id));
    // Two equal posts cannot be told apart, so the outcome stays unconfirmed.
    if (candidates.length !== 1) { await postpone(); return false; }
    const [remote] = candidates;
    const url = safePermalink(job.platform, remote.url);
    const [saved] = await db.update(publishingJobs, { id: job.id, status: "uncertain" }, {
      status: "completed", externalPostId: remote.id, executedAt: new Date(), remotePublishedAt: remote.publishedAt ?? null, encryptedProviderState: null, errorMessage: null,
      permalink: url, permalinkStatus: url ? "available" : "pending", permalinkReason: url ? null : "processing", resultChecks: 0, resultCheckAt: url ? null : new Date(),
    });
    if (saved && !url) await attachPublicationLink(job.id, deadline, credentials);
    return !!saved;
  } catch (error) {
    if (!(error instanceof SocialProviderError)) console.error("Publication lookup failed", { jobId: job.id, platform: job.platform });
    await postpone();
    return false;
  }
}

/**
 * Finishes saved results that are missing something: a link the network had not given yet, or a send with an unknown
 * outcome. It only reads from the networks, so it can never publish. `force` is a person asking to check now.
 */
export async function reconcilePublicationResults({ deadline = Date.now() + 15000, limit = 5, workspaceId, jobId, force = false, onConfirmed }: {
  deadline?: number; limit?: number; workspaceId?: number; jobId?: number; force?: boolean; onConfirmed: (postId: number) => Promise<void>;
}) {
  const now = new Date();
  const scope = { ...(workspaceId ? { workspaceId } : {}), ...(jobId ? { id: jobId } : {}) };
  const due = force ? {} : { resultCheckAt: { $lte: now } };
  const jobs = await db.find(publishingJobs, { ...scope, $or: [
    { status: "completed", permalinkStatus: force ? { $in: ["pending", "unavailable"] } : "pending", ...due },
    { status: "completed", permalinkStatus: null, externalPostId: { $type: "string" }, executedAt: { $gte: new Date(now.getTime() - LEGACY_WINDOW) } },
    { status: "uncertain", ...due },
  ] }, { sort: { resultCheckAt: 1 }, limit });
  const result = { checked: 0, linked: 0, confirmed: 0 };
  for (const job of jobs) {
    if (Date.now() + 2000 >= deadline) break;
    // The claim keeps two workers, or a worker and an open page, from checking the same result at once.
    const [claimed] = await db.update(publishingJobs, { id: job.id, status: job.status, resultCheckAt: job.resultCheckAt ?? null }, { resultCheckAt: new Date(Date.now() + 120000) });
    if (!claimed) continue;
    result.checked++;
    if (job.status === "uncertain") {
      if (await confirmUncertain(job, deadline)) { result.confirmed++; await onConfirmed(job.postId); }
    } else if ((await attachPublicationLink(job.id, deadline))?.permalinkStatus === "available") result.linked++;
  }
  return result;
}

/** Results of a post, or of one destination, for the workspace that owns them. */
export async function publicationResults(workspaceId: number, filter: { postId?: number; id?: number }): Promise<PublicationResult[]> {
  const jobs = await db.find(publishingJobs, { ...filter, workspaceId, status: { $ne: "cancelled" } }, { sort: { id: 1 } });
  return presentPublications(workspaceId, jobs);
}
export async function presentPublications(workspaceId: number, jobs: PublishingJobsDocument[]) {
  const ids = [...new Set(jobs.flatMap(job => job.socialAccountId && !job.accountName ? [job.socialAccountId] : []))];
  const accounts = ids.length ? await db.find(socialAccounts, { workspaceId, id: { $in: ids } }) : [];
  return jobs.map(job => toPublicationResult(job, accounts.find(account => account.id === job.socialAccountId)));
}
