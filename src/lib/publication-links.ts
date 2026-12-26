import { z } from "zod";
import type { PostsDocument, PublishingJobsDocument } from "@/db/schema";
import { safePermalink, type LinkReason } from "./publication-view";
import type { SocialPlatform } from "./social-adapters";
import { metaVersion, providerJson } from "./social-oauth-provider";
import { publicationText, SocialProviderError, type CustomerCredentials } from "./social-provider";

/**
 * Public address of a published post. It comes from the network's API or, where the network publishes the address
 * format, from the confirmed post ID. A link that cannot be verified this way is reported as pending or unavailable.
 */
export type LinkResult =
  | { status: "available"; url: string; publishedAt?: Date; externalPostId?: string }
  | { status: "pending" | "unavailable"; reason: LinkReason; externalPostId?: string };

type LinkJob = Pick<PublishingJobsDocument, "platform" | "externalPostId" | "accountHandle" | "operationId">;
type LinkPost = Pick<PostsDocument, "tiktokOptions"> & { hasVideo?: boolean };

const text = z.string().min(1);
const numericId = z.union([z.string().regex(/^\d+$/), z.number().int().safe().transform(String)]);
const when = (value: string | undefined) => {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? date : undefined;
};
const bearer = (credentials: CustomerCredentials) => ({ Authorization: `Bearer ${credentials.accessToken}` });
const instagramRoot = (credentials: CustomerCredentials) => `https://${credentials.instagramLogin === "unified" ? "graph.facebook.com" : "graph.instagram.com"}/${metaVersion(credentials)}`;

/** Networks whose post address is made of the confirmed post ID (and, on X, the verified username). */
export function canonicalPermalink(job: LinkJob): string | null {
  const id = job.externalPostId;
  if (!id) return null;
  switch (job.platform) {
    case "x": {
      const username = job.accountHandle?.replace(/^@/, "") ?? "";
      return /^\d+$/.test(id) && /^\w{1,15}$/.test(username) ? `https://x.com/${username}/status/${id}` : null;
    }
    case "linkedin": return /^urn:li:(share|ugcPost):\d+$/.test(id) ? `https://www.linkedin.com/feed/update/${id}/` : null;
    case "pinterest": return /^\d+$/.test(id) ? `https://www.pinterest.com/pin/${id}/` : null;
    case "youtube": return /^[\w-]{11}$/.test(id) ? `https://www.youtube.com/watch?v=${id}` : null;
    default: return null;
  }
}

/** True when the link needs no request, so it survives an expired token or a disconnected account. */
export const isCanonicalPlatform = (platform: string) => ["x", "linkedin", "pinterest", "youtube"].includes(platform);

function available(platform: string, value: string | undefined, extra: { publishedAt?: Date; externalPostId?: string } = {}): LinkResult {
  const url = safePermalink(platform, value);
  return url ? { status: "available", url, ...extra } : { status: "pending", reason: "not_returned", ...(extra.externalPostId ? { externalPostId: extra.externalPostId } : {}) };
}

async function tiktokLink(job: LinkJob, post: LinkPost, credentials: CustomerCredentials, deadline: number): Promise<LinkResult> {
  const options = post.tiktokOptions;
  let id = job.externalPostId;
  if (!id) {
    // TikTok gives the post ID only for publicly visible posts, once its moderation has passed.
    if (options?.mode === "direct" && options.privacyLevel === "SELF_ONLY") return { status: "unavailable", reason: "private" };
    if (!job.operationId) return { status: "unavailable", reason: "not_returned" };
    const result = z.object({ data: z.object({ publicaly_available_post_id: z.array(numericId).optional() }) }).parse(await providerJson("https://open.tiktokapis.com/v2/post/publish/status/fetch/",
      { method: "POST", headers: { ...bearer(credentials), "Content-Type": "application/json" }, body: JSON.stringify({ publish_id: job.operationId }) }, deadline));
    id = result.data.publicaly_available_post_id?.[0] ?? null;
    if (!id) return { status: "pending", reason: "processing" };
  }
  if (!credentials.grantedScopes || credentials.grantedScopes.includes("video.list")) {
    try {
      const result = z.object({ data: z.object({ videos: z.array(z.object({ id: numericId, share_url: z.string().optional() })) }) })
        .parse(await providerJson("https://open.tiktokapis.com/v2/video/query/?fields=id,share_url",
          { method: "POST", headers: { ...bearer(credentials), "Content-Type": "application/json" }, body: JSON.stringify({ filters: { video_ids: [id] } }) }, deadline));
      const shared = safePermalink("tiktok", result.data.videos.find(video => video.id === id)?.share_url);
      // TikTok appends campaign parameters of the calling app; the address works without them.
      if (shared) return available("tiktok", shared.split("?")[0], { externalPostId: id });
    } catch { /* The confirmed ID below is enough for a video. */ }
  }
  const username = options?.creatorUsername?.replace(/^@/, "") ?? "";
  if (post.hasVideo && /^[\w.]{2,32}$/.test(username)) return available("tiktok", `https://www.tiktok.com/@${username}/video/${id}`, { externalPostId: id });
  return { status: "unavailable", reason: "permission", externalPostId: id };
}

export async function resolvePublicationLink(job: LinkJob, post: LinkPost, credentials: CustomerCredentials | null, deadline: number): Promise<LinkResult> {
  const canonical = canonicalPermalink(job);
  if (canonical) return available(job.platform, canonical);
  if (isCanonicalPlatform(job.platform) || (!job.externalPostId && job.platform !== "tiktok")) return { status: "unavailable", reason: "not_returned" };
  if (!credentials) return { status: "pending", reason: "disconnected" };
  const id = job.externalPostId ?? "";
  try {
    if (job.platform === "tiktok") return await tiktokLink(job, post, credentials, deadline);
    if (job.platform === "facebook") {
      const root = `https://graph.facebook.com/${metaVersion(credentials)}/${encodeURIComponent(id)}`;
      const pagePost = /^\d+_\d+$/.test(id);
      try {
        const result = z.object({ permalink_url: z.string().optional(), link: z.string().optional(), created_time: z.string().optional() })
          .parse(await providerJson(`${root}?fields=${pagePost ? "permalink_url" : "link"},created_time`, { headers: bearer(credentials) }, deadline));
        return available("facebook", pagePost ? result.permalink_url : result.link, { publishedAt: when(result.created_time) });
      } catch (error) {
        // Meta documents facebook.com/{page_post_id} as the permalink of a Page post, so reading it is optional.
        if (pagePost) return available("facebook", `https://www.facebook.com/${id}`);
        throw error;
      }
    }
    if (job.platform === "instagram" || job.platform === "threads") {
      const root = job.platform === "instagram" ? instagramRoot(credentials) : "https://graph.threads.com/v1.0";
      const result = z.object({ permalink: z.string().optional(), timestamp: z.string().optional() })
        .parse(await providerJson(`${root}/${encodeURIComponent(id)}?fields=permalink,timestamp`, { headers: bearer(credentials) }, deadline));
      return available(job.platform, result.permalink, { publishedAt: when(result.timestamp) });
    }
  } catch (error) {
    return { status: "pending", reason: error instanceof SocialProviderError && [401, 403].includes(error.status) ? "permission" : "processing" };
  }
  return { status: "unavailable", reason: "not_returned" };
}

export type RemotePost = { id: string; url?: string; publishedAt?: Date };
const same = (value: string | undefined | null) => (value ?? "").replace(/\s+/g, " ").trim();

/**
 * After an interrupted send, looks for the post among the account's latest ones. Only a post with exactly the same text,
 * created after the send began, counts. Finding nothing proves nothing, so the caller must not send again because of it.
 * LinkedIn, YouTube and TikTok cannot be read this way with the permissions the app requests.
 */
export async function findPublishedPosts(platform: SocialPlatform, credentials: CustomerCredentials, post: PostsDocument, since: Date, deadline: number): Promise<RemotePost[]> {
  const account = encodeURIComponent(credentials.accountId ?? "");
  const init = { headers: bearer(credentials) };
  if (!account) return [];
  let rows: { id: string; text?: string | null; url?: string; at?: string }[] = [];
  if (platform === "facebook") {
    rows = z.object({ data: z.array(z.object({ id: text, message: z.string().optional(), created_time: z.string(), permalink_url: z.string().optional() })) })
      .parse(await providerJson(`https://graph.facebook.com/${metaVersion(credentials)}/${account}/published_posts?fields=id,message,created_time,permalink_url&limit=10`, init, deadline))
      .data.map(item => ({ id: item.id, text: item.message, url: item.permalink_url, at: item.created_time }));
  } else if (platform === "instagram") {
    rows = z.object({ data: z.array(z.object({ id: text, caption: z.string().optional(), timestamp: z.string(), permalink: z.string().optional() })) })
      .parse(await providerJson(`${instagramRoot(credentials)}/${account}/media?fields=id,caption,timestamp,permalink&limit=10`, init, deadline))
      .data.map(item => ({ id: item.id, text: item.caption, url: item.permalink, at: item.timestamp }));
  } else if (platform === "threads") {
    rows = z.object({ data: z.array(z.object({ id: text, text: z.string().optional(), timestamp: z.string(), permalink: z.string().optional() })) })
      .parse(await providerJson(`https://graph.threads.com/v1.0/${account}/threads?fields=id,text,timestamp,permalink&limit=10`, init, deadline))
      .data.map(item => ({ id: item.id, text: item.text, url: item.permalink, at: item.timestamp }));
  } else if (platform === "x") {
    rows = (z.object({ data: z.array(z.object({ id: text, text: z.string(), created_at: z.string() })).optional() })
      .parse(await providerJson(`https://api.x.com/2/users/${account}/tweets?max_results=10&tweet.fields=created_at`, init, deadline)).data ?? [])
      .map(item => ({ id: item.id, text: item.text, at: item.created_at }));
  } else if (platform === "pinterest" && credentials.boardId) {
    rows = z.object({ items: z.array(z.object({ id: text, description: z.string().nullish(), created_at: z.string() })) })
      .parse(await providerJson(`https://api.pinterest.com/v5/boards/${encodeURIComponent(credentials.boardId)}/pins?page_size=10`, init, deadline))
      .items.map(item => ({ id: item.id, text: item.description, at: item.created_at }));
  }
  const expected = same(publicationText(post, platform));
  return rows.flatMap(row => {
    const publishedAt = when(row.at);
    return expected && same(row.text) === expected && publishedAt && publishedAt >= since ? [{ id: row.id, url: row.url, publishedAt }] : [];
  });
}
