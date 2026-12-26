import type { PublishingJobsDocument } from "@/db/schema";
import { SOCIAL_PLATFORM_SPECS, type SocialPlatform } from "./social-adapters";

/**
 * What a customer sees of one destination (one account on one network) of a publication. Pure and safe for the browser:
 * it never carries credentials or the encrypted provider state.
 */
export type LinkStatus = "available" | "pending" | "unavailable";
export type LinkReason = "processing" | "permission" | "private" | "disconnected" | "not_returned";
export interface PublicationResult {
  id: number;
  postId: number;
  platform: string;
  accountId: number | null;
  accountName: string | null;
  accountHandle: string | null;
  status: string;
  deliveryMode: "immediate" | "scheduled";
  scheduledFor: string;
  /** The network's own timestamp when it reports one, otherwise the moment it confirmed the post to us. */
  publishedAt: string | null;
  externalPostId: string | null;
  permalink: string | null;
  linkStatus: LinkStatus | null;
  linkReason: LinkReason | null;
  errorMessage: string | null;
  retryable: boolean;
}

const LINK_HOSTS: Record<SocialPlatform, string[]> = {
  facebook: ["facebook.com"], instagram: ["instagram.com"], threads: ["threads.com", "threads.net"], x: ["x.com", "twitter.com"],
  linkedin: ["linkedin.com"], pinterest: ["pinterest.com"], youtube: ["youtube.com", "youtu.be"], tiktok: ["tiktok.com"],
};

/** Accepts only an https address on the network's own site that points to something, never its home page. */
export function safePermalink(platform: string, value: string | null | undefined) {
  if (!value || !Object.hasOwn(LINK_HOSTS, platform)) return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  const known = LINK_HOSTS[platform as SocialPlatform].some(host => url.hostname === host || url.hostname.endsWith(`.${host}`));
  return url.protocol === "https:" && !url.username && !url.password && !url.port && known && url.pathname.length > 1 ? url.toString() : null;
}

export function toPublicationResult(job: PublishingJobsDocument, account?: { accountName: string; handle: string } | null): PublicationResult {
  const completed = job.status === "completed";
  const permalink = completed ? safePermalink(job.platform, job.permalink) : null;
  return {
    id: job.id, postId: job.postId, platform: job.platform, accountId: job.socialAccountId ?? null,
    accountName: job.accountName ?? account?.accountName ?? null, accountHandle: job.accountHandle ?? account?.handle ?? null,
    status: job.status, deliveryMode: job.deliveryMode ?? "scheduled", scheduledFor: job.scheduledFor.toISOString(),
    publishedAt: completed ? (job.remotePublishedAt ?? job.executedAt)?.toISOString() ?? null : null,
    externalPostId: job.externalPostId, permalink,
    linkStatus: !completed ? null : permalink ? "available" : job.permalinkStatus === "pending" || (!job.permalinkStatus && job.externalPostId) ? "pending" : "unavailable",
    linkReason: !completed || permalink ? null : (job.permalinkReason as LinkReason | null | undefined) ?? (job.externalPostId ? "processing" : "not_returned"),
    errorMessage: job.errorMessage, retryable: ["failed", "blocked"].includes(job.status) && job.attempts < job.maxAttempts,
  };
}

export type DestinationState = "published" | "pending" | "failed" | "unconfirmed";
export function destinationState(status: string): DestinationState {
  if (status === "completed") return "published";
  if (["failed", "blocked", "cancelled"].includes(status)) return "failed";
  return status === "uncertain" ? "unconfirmed" : "pending";
}

export type PublicationOutcome = "success" | "partial" | "pending" | "failed";
export function summarizePublication(results: Pick<PublicationResult, "status">[]) {
  const states = results.map(result => destinationState(result.status));
  const published = states.filter(state => state === "published").length;
  const failed = states.filter(state => state === "failed").length;
  // An unconfirmed send is still open: it is neither a success nor a failure.
  const pending = results.length - published - failed;
  const outcome: PublicationOutcome = pending ? "pending" : !failed && published ? "success" : published ? "partial" : "failed";
  return { total: results.length, published, failed, pending, outcome };
}

export const platformName = (platform: string) => Object.hasOwn(SOCIAL_PLATFORM_SPECS, platform) ? SOCIAL_PLATFORM_SPECS[platform as SocialPlatform].name : platform;
