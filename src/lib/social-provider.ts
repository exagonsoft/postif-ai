import { z } from "zod";
import type { MediaAssetsDocument, PostsDocument } from "@/db/schema";
import { MediaStorageError, readMedia } from "./media-storage";
import { publishingMediaUrl } from "./publishing-media";
import { SOCIAL_PLATFORM_SPECS, type SocialPlatform } from "./social-adapters";
import { workerFetch as fetch } from "./worker-network";
import { managedSocialAvailability, managedSocialConfiguration } from "./social-managed-config";
import { prepareTikTokMedia, tiktokMediaUrl, TIKTOK_MAX_PHOTO_BYTES } from "./tiktok-media";
import { tiktokVideoDuration } from "./tiktok-video-duration";
import { hasCurrentTikTokConsent, queryTikTokCreatorInfo, TikTokCreatorInfoError, validTikTokChoices } from "./tiktok-post-options";
import { tiktokCaption, tiktokMediaKind } from "./tiktok-post-types";

const identifier = z.string().regex(/^[A-Za-z0-9:_-]{1,250}$/);
export const customerCredentials = z.object({
  accessToken: z.string().trim().min(10).max(10000).regex(/^[^\s]+$/),
  accountId: identifier.optional(),
  boardId: identifier.optional(),
  apiVersion: z.string().regex(/^(20\d{4}|v\d{1,3}\.0)$/).optional(),
  privacyLevel: z.enum(["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY", "public", "unlisted", "private"]).optional(),
  madeForKids: z.boolean().optional(),
  aiGenerated: z.boolean().optional(),
  expiresAt: z.iso.datetime().optional(),
  clientId: z.string().trim().min(1).max(1000).optional(),
  clientSecret: z.string().min(1).max(10000).optional(),
  refreshToken: z.string().min(1).max(10000).optional(),
  refreshExpiresAt: z.iso.datetime().optional(),
  tokenKind: z.enum(["oauth", "manual", "long_lived"]).optional(),
  analyticsEnabled: z.boolean().optional(),
  oauthMode: z.enum(["managed", "advanced"]).optional(),
  grantedScopes: z.array(z.string().min(1).max(200)).max(100).optional(),
  instagramLogin: z.literal("unified").optional(),
  instagramConfigId: z.string().regex(/^\d{1,32}$/).optional(),
  instagramBusinessId: identifier.optional(),
}).strict();
export type CustomerCredentials = z.infer<typeof customerCredentials>;
export const providerState = z.object({
  stage: z.enum(["sending", "container", "instagram-carousel", "x-media", "linkedin-video", "linkedin-member-video", "tiktok-upload", "tiktok-pull", "tiktok-inbox", "youtube-upload", "youtube-processing"]),
  id: z.string().optional(),
  children: z.array(z.string().min(1)).max(10).optional(),
  mediaIds: z.array(z.number().int().positive()).max(10).optional(),
  pending: z.boolean().optional(),
  inboxDelivered: z.boolean().optional(),
  uploadUrl: z.string().url().optional(),
  size: z.number().int().positive().optional(),
  createdAt: z.number(),
});
export type ProviderState = z.infer<typeof providerState>;
export type ProviderResult = { status: "completed"; id: string | null; operationId?: string } | { status: "processing"; state: ProviderState };
type Checkpoint = (state: ProviderState) => Promise<void>;
const idResponse = z.object({ id: z.string().min(1) });
const graphVersion = (credentials: CustomerCredentials) => {
  const version = credentials.apiVersion || "v27.0";
  if (!/^v\d{1,3}\.0$/.test(version)) throw new SocialProviderError("Enter a valid Graph API version.");
  return version;
};
const linkedInHeaders = (credentials: CustomerCredentials) => {
  const version = credentials.apiVersion;
  if (!version || !/^20\d{4}$/.test(version)) throw new SocialProviderError("Set the LinkedIn API version supported by your app (YYYYMM).");
  return { "Linkedin-Version": version, "X-Restli-Protocol-Version": "2.0.0" };
};
export class SocialProviderError extends Error {
  constructor(message: string, public status = 400, public uncertain = false, public terminal = false) { super(message); }
}

async function request(url: string, credentials: CustomerCredentials, init: RequestInit = {}) {
  let response: Response;
  try {
    response = await fetch(url, { ...init, headers: { Authorization: `Bearer ${credentials.accessToken}`, ...init.headers }, redirect: "error", signal: AbortSignal.timeout(120000) });
  } catch {
    throw new SocialProviderError("Provider request was interrupted. Verify the account before retrying.", 503, !!init.method && init.method !== "GET");
  }
  if (!response.ok) {
    const parsedUrl = new URL(url);
    const instagram = parsedUrl.hostname === "graph.instagram.com" || parsedUrl.hostname === "graph.facebook.com" &&
      (parsedUrl.pathname.endsWith("/media") || parsedUrl.pathname.endsWith("/media_publish") || parsedUrl.searchParams.get("fields") === "status_code");
    if (instagram) {
      const action = parsedUrl.pathname.endsWith("/media_publish") ? "media publish"
        : parsedUrl.pathname.endsWith("/media") ? "media container creation"
          : "media container status check";
      // TEMPORARY: include the signed media URL so production delivery can be inspected from the failed job.
      let mediaUrl = "";
      if (action === "media container creation" && typeof init.body === "string") {
        try {
          const body: unknown = JSON.parse(init.body);
          const fields = z.object({ image_url: z.string().url().optional(), video_url: z.string().url().optional() }).safeParse(body);
          if (fields.success) mediaUrl = fields.data.image_url || fields.data.video_url || "";
        } catch { /* Omit the diagnostic URL if the request body is not readable JSON. */ }
      }
      let detail = "";
      try {
        const payload: unknown = JSON.parse(await response.text());
        const error = z.object({ error: z.object({ message: z.string().optional(), type: z.string().optional(), code: z.union([z.number(), z.string()]).optional(), error_subcode: z.union([z.number(), z.string()]).optional() }) }).safeParse(payload);
        if (error.success) {
          const providerError = error.data.error;
          const code = providerError.code === undefined ? "" : ` code ${providerError.code}`;
          const subcode = providerError.error_subcode === undefined ? "" : `/${providerError.error_subcode}`;
          const message = (providerError.message || "").replace(/https?:\/\/\S+/gi, "[URL]").replace(/(?:access_token|Authorization|Bearer)\s*[:=]?\s*[^\s&,]+/gi, "[redacted]").replace(/[\r\n\0-\x1f\x7f]/g, " ").slice(0, 500).trim();
          detail = `${providerError.type ? `${providerError.type} ` : ""}${code}${subcode}${message ? `${code || subcode ? ": " : ""}${message}` : ""}`.trim();
        }
      } catch { /* Keep the HTTP status when Meta does not return JSON. */ }
      const suffix = detail ? ` — Meta: ${detail}` : " — Meta did not provide a readable error message.";
      const diagnosticUrl = mediaUrl ? ` Media URL (temporary diagnostic): ${mediaUrl}` : "";
      throw new SocialProviderError(`Instagram ${action} failed (HTTP ${response.status})${suffix}${diagnosticUrl}`, response.status, response.status >= 500 && !!init.method && init.method !== "GET");
    }
    throw new SocialProviderError(`Provider returned HTTP ${response.status}. Check account permissions, token expiry, API access, and media requirements.`, response.status, response.status >= 500 && !!init.method && init.method !== "GET");
  }
  return response;
}
async function json<T>(url: string, credentials: CustomerCredentials, schema: z.ZodType<T>, body?: object, headers?: Record<string, string>) {
  const response = await request(url, credentials, { ...(body ? { method: "POST", body: JSON.stringify(body) } : {}), headers: { "Content-Type": "application/json", ...headers } });
  try { return schema.parse(await response.json()); }
  catch { throw new SocialProviderError("Provider returned an unexpected response. Check the provider before retrying.", 502, !!body); }
}
async function tiktok<T>(path: string, credentials: CustomerCredentials, schema: z.ZodType<T>, body: object = {}) {
  const initiating = path.endsWith("/init");
  let response: Response;
  try {
    response = await fetch(`https://open.tiktokapis.com/v2/${path}/`, {
      method: "POST", headers: { Authorization: `Bearer ${credentials.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(120000),
    });
  } catch {
    throw new SocialProviderError("TikTok request was interrupted. Check TikTok before retrying.", 503, initiating);
  }
  let result: { error: { code: string }; data?: unknown };
  try {
    const raw = await response.text();
    const parsed: unknown = JSON.parse(raw, (_key, value: unknown, ...extra: unknown[]) => {
      if (typeof value !== "number" || Number.isSafeInteger(value) || !Number.isInteger(value)) return value;
      const context = extra[0];
      if (typeof context !== "object" || context === null || !("source" in context) || typeof context.source !== "string" || !/^-?\d+$/.test(context.source)) {
        throw new Error("Cannot safely represent TikTok numeric identifier.");
      }
      return context.source;
    });
    result = z.object({ error: z.object({ code: z.string() }), data: z.unknown().optional() }).parse(parsed);
  } catch {
    const status = response.ok ? 502 : response.status;
    throw new SocialProviderError(`TikTok returned an unexpected response (HTTP ${response.status}). Check the provider before retrying.`, status, initiating && (response.ok || response.status >= 500));
  }
  if (!response.ok || result.error.code !== "ok") {
    const code = /^[a-z_]+$/.test(result.error.code) ? result.error.code : "provider_error";
    const status = ["rate_limit_exceeded", "spam_risk_too_many_posts", "spam_risk_too_many_pending_share", "reached_active_user_cap"].includes(code) ? 429
      : ["access_token_invalid", "scope_not_authorized"].includes(code) ? 401
        : response.status >= 500 ? response.status : 400;
    throw new SocialProviderError(`TikTok rejected the request (${code}). Check provider access, media URL verification and account limits.`, status, initiating && response.status >= 500);
  }
  try { return schema.parse(result.data); }
  catch { throw new SocialProviderError("TikTok returned an unexpected response.", 502, initiating); }
}
function target(credentials: CustomerCredentials) {
  if (!credentials.accountId) throw new SocialProviderError("A verified provider account is required.");
  return encodeURIComponent(credentials.accountId);
}
function uploadTarget(url: string, hosts: string[]) {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || !hosts.some(host => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`))) throw new SocialProviderError("Provider returned an untrusted upload destination.", 502);
  return parsed.toString();
}
async function upload(url: string, bytes: Uint8Array, mime: string, hosts: string[], headers: Record<string, string> = {}) {
  try {
    const response = await fetch(uploadTarget(url, hosts), { method: "PUT", headers: { "Content-Type": mime, ...headers }, body: new Uint8Array(bytes), redirect: "error", signal: AbortSignal.timeout(120000) });
    if (!response.ok) throw new SocialProviderError(`Provider upload returned HTTP ${response.status}.`, response.status);
    return response;
  } catch (error) {
    if (error instanceof SocialProviderError) throw error;
    throw new SocialProviderError("Provider media upload was interrupted.", 503, true);
  }
}

export async function verifyCustomerConnection(platform: SocialPlatform, input: CustomerCredentials) {
  const credentials = customerCredentials.parse(input);
  if (credentials.expiresAt && new Date(credentials.expiresAt).getTime() <= Date.now()) throw new SocialProviderError("The access token has expired.");
  let identity: { id: string; name: string; handle: string };
  switch (platform) {
    case "linkedin": {
      linkedInHeaders(credentials);
      const me = await json("https://api.linkedin.com/v2/userinfo", credentials, z.object({ sub: z.string(), name: z.string() }));
      const member = `urn:li:person:${me.sub}`;
      if (credentials.accountId && credentials.accountId !== member) {
        if (!/^urn:li:organization:\d+$/.test(credentials.accountId)) throw new SocialProviderError("The LinkedIn author does not match your token.");
        let allowed = false;
        const managed = credentials.oauthMode === "managed";
        for (let page = 0; page < (managed ? 5 : 1); page++) {
          const roleUrl = `https://api.linkedin.com/rest/organizationAcls?q=roleAssignee&state=APPROVED${managed ? `&count=100&start=${page * 100}` : ""}`;
          const roles = await json(roleUrl, credentials, z.object({ elements: z.array(z.object({
            organization: z.string().optional(), organizationTarget: z.string().optional(), roleAssignee: z.string().optional(),
            role: z.string(), state: z.string().optional(),
          })), paging: z.object({ links: z.array(z.object({ rel: z.string() })).optional() }).optional() }), undefined, linkedInHeaders(credentials));
          allowed = roles.elements.some(role => (role.organizationTarget || role.organization) === credentials.accountId &&
            (managed ? role.state === "APPROVED" && role.roleAssignee === member : !role.state || role.state === "APPROVED") &&
            (managed ? ["ADMINISTRATOR", "CONTENT_ADMINISTRATOR"] : ["ADMINISTRATOR", "CONTENT_ADMINISTRATOR", "DIRECT_SPONSORED_CONTENT_POSTER"]).includes(role.role));
          if (allowed || roles.elements.length < 100 && !roles.paging?.links?.some(link => link.rel === "next")) break;
        }
        if (!allowed) throw new SocialProviderError("Your token cannot publish for that LinkedIn organization.", 403);
      }
      identity = { id: credentials.accountId || member, name: me.name, handle: credentials.accountId || member };
      break;
    }
    case "x": {
      const { data } = await json("https://api.x.com/2/users/me", credentials, z.object({ data: z.object({ id: z.string(), name: z.string(), username: z.string() }) }));
      identity = { id: data.id, name: data.name, handle: `@${data.username}` };
      break;
    }
    case "facebook": {
      const me = await json(`https://graph.facebook.com/${graphVersion(credentials)}/me?fields=id,name,category`, credentials, z.object({ id: z.string(), name: z.string(), category: z.string() }));
      identity = { id: me.id, name: me.name, handle: me.id };
      break;
    }
    case "instagram": {
      if (credentials.instagramLogin === "unified") {
        const account = await json(`https://graph.facebook.com/${graphVersion(credentials)}/${target(credentials)}?fields=id,username`, credentials, z.object({ id: z.string(), username: z.string() }));
        identity = { id: account.id, name: account.username, handle: `@${account.username}` };
        break;
      }
      const identityResponse = z.object({ user_id: z.union([z.string(), z.number().int().safe()]).transform(String), username: z.string() });
      const me = await json(`https://graph.instagram.com/${graphVersion(credentials)}/me?fields=user_id,username`, credentials, z.union([identityResponse, z.object({ data: z.array(identityResponse).length(1) }).transform(result => result.data[0])]));
      identity = { id: me.user_id, name: me.username, handle: `@${me.username}` };
      break;
    }
    case "threads": {
      const me = await json("https://graph.threads.com/v1.0/me?fields=id,username", credentials, z.object({ id: z.string(), username: z.string() }));
      identity = { id: me.id, name: me.username, handle: `@${me.username}` };
      break;
    }
    case "pinterest": {
      if (!credentials.boardId) throw new SocialProviderError("Enter the destination Pinterest board ID.");
      const me = await json("https://api.pinterest.com/v5/user_account", credentials, z.object({ username: z.string() }));
      const board = await json(`https://api.pinterest.com/v5/boards/${encodeURIComponent(credentials.boardId)}`, credentials, idResponse);
      if (board.id !== credentials.boardId) throw new SocialProviderError("The Pinterest board does not match the authorized destination.", 403);
      identity = { id: me.username, name: me.username, handle: credentials.oauthMode === "managed" ? `${me.username}:${credentials.boardId}` : me.username };
      break;
    }
    case "youtube": {
      if (!["public", "unlisted", "private"].includes(credentials.privacyLevel || "")) throw new SocialProviderError("Choose the YouTube upload visibility.");
      if (typeof credentials.madeForKids !== "boolean") throw new SocialProviderError("Declare whether videos for this connection are made for kids.");
      const me = await json("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", credentials, z.object({ items: z.array(z.object({ id: z.string(), snippet: z.object({ title: z.string() }) })).min(1) }));
      const channel = credentials.accountId ? me.items.find(channel => channel.id === credentials.accountId) : me.items[0];
      if (!channel) throw new SocialProviderError("The YouTube channel does not match your token.", 403);
      identity = { id: channel.id, name: channel.snippet.title, handle: channel.id };
      break;
    }
    case "tiktok": {
      const uploadOnly = credentials.oauthMode === "managed" && credentials.grantedScopes?.includes("video.upload") && !credentials.grantedScopes.includes("video.publish");
      if (!uploadOnly && typeof credentials.aiGenerated !== "boolean") throw new SocialProviderError("Declare whether your uploaded TikTok videos contain AI-generated media.");
      const me = await json("https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name", credentials, z.object({ data: z.object({ user: z.object({ open_id: z.string(), display_name: z.string() }) }), error: z.object({ code: z.literal("ok") }) }));
      if (uploadOnly) {
        identity = { id: me.data.user.open_id, name: me.data.user.display_name, handle: me.data.user.open_id };
        break;
      }
      const creator = await tiktok("post/publish/creator_info/query", credentials, z.object({ privacy_level_options: z.array(z.string()), creator_username: z.string() }));
      if (!credentials.privacyLevel || !creator.privacy_level_options.includes(credentials.privacyLevel)) throw new SocialProviderError(`Choose an allowed TikTok privacy setting: ${creator.privacy_level_options.join(", ")}.`);
      identity = { id: me.data.user.open_id, name: me.data.user.display_name, handle: creator.creator_username };
      break;
    }
  }
  if (credentials.accountId && credentials.accountId !== identity.id) throw new SocialProviderError("The provider account does not match the supplied token.", 403);
  return { ...identity, credentials: { ...credentials, accountId: identity.id } };
}

/** The exact text sent to a network, also used to recognize the post there after an interrupted send. */
export function publicationText(post: PostsDocument, platform: SocialPlatform) {
  const variant = post.variants[platform];
  return variant ? [variant.content, ...variant.hashtags.filter(tag => !variant.content.includes(tag))].join("\n") : post.baseContent;
}
function textFor(post: PostsDocument, platform: SocialPlatform) {
  const text = publicationText(post, platform);
  if (!text.trim() || Array.from(text).length > SOCIAL_PLATFORM_SPECS[platform].maxChars) throw new SocialProviderError(`The ${SOCIAL_PLATFORM_SPECS[platform].name} text is empty or exceeds its character limit.`);
  return text;
}
async function mediaBytes(asset: MediaAssetsDocument) {
  if (asset.generationStatus !== "ready" || !asset.storageKey || !asset.mimeType) throw new SocialProviderError("Only completed, stored media may be published.");
  return readMedia(asset);
}
async function tiktokMediaBytes(asset: MediaAssetsDocument) {
  try { return await mediaBytes(asset); }
  catch (error) {
    if (error instanceof MediaStorageError) throw new SocialProviderError("TikTok media is unavailable. Check storage before retrying.", error.status);
    throw error;
  }
}
/** TikTok chunk rules: chunks of 5 to 64 MB, a whole upload up to 64 MB, the last chunk absorbing the remainder. */
const TIKTOK_WHOLE_UPLOAD = 64 * 1024 * 1024;
const TIKTOK_CHUNK = 10 * 1024 * 1024;
export function tiktokChunks(size: number) {
  const chunkSize = size <= TIKTOK_WHOLE_UPLOAD ? size : TIKTOK_CHUNK;
  return { video_size: size, chunk_size: chunkSize, total_chunk_count: Math.max(1, Math.floor(size / chunkSize)) };
}
async function uploadTikTokVideo(uploadUrl: string | undefined, bytes: Buffer) {
  let url: URL;
  try { url = new URL(uploadUrl ?? ""); } catch { throw new SocialProviderError("TikTok returned no upload address. Try again.", 502); }
  if (url.protocol !== "https:" || !/(^|\.)tiktokapis\.com$/i.test(url.hostname)) throw new SocialProviderError("TikTok returned an unexpected upload address.", 502);
  const { chunk_size: chunkSize, total_chunk_count: count } = tiktokChunks(bytes.length);
  for (let index = 0; index < count; index++) {
    const start = index * chunkSize;
    const end = index === count - 1 ? bytes.length - 1 : start + chunkSize - 1;
    let response: Response;
    try {
      response = await fetch(url, { method: "PUT", redirect: "error", signal: AbortSignal.timeout(120000), body: new Uint8Array(bytes.subarray(start, end + 1)),
        headers: { "Content-Type": "video/mp4", "Content-Length": String(end - start + 1), "Content-Range": `bytes ${start}-${end}/${bytes.length}` } });
    } catch {
      throw new SocialProviderError("The TikTok video upload was interrupted. Try again.", 503);
    }
    if (![200, 201, 206].includes(response.status)) throw new SocialProviderError(`TikTok rejected the video upload (HTTP ${response.status}). Try again.`, response.status >= 500 ? 503 : 502);
  }
}
const processing = (state: ProviderState): ProviderResult => ({ status: "processing", state });
const completed = (id: string | null): ProviderResult => ({ status: "completed", id });
const instagramBase = (credentials: CustomerCredentials) => `https://${credentials.instagramLogin === "unified" ? "graph.facebook.com" : "graph.instagram.com"}/${graphVersion(credentials)}`;
async function assertThreadsPublishingQuota(credentials: CustomerCredentials) {
  const quota = await json(`https://graph.threads.com/v1.0/${target(credentials)}/threads_publishing_limit?fields=quota_usage,config`,
    credentials, z.object({ data: z.array(z.object({ quota_usage: z.number().int().nonnegative(),
      config: z.object({ quota_total: z.number().int().positive(), quota_duration: z.number().int().positive() }) })).length(1) }));
  if (quota.data[0].quota_usage >= quota.data[0].config.quota_total) throw new SocialProviderError("Threads publishing quota is exhausted. Wait for the rolling quota to reset before retrying.", 429);
}

async function instagramCarousel(credentials: CustomerCredentials, text: string, media: MediaAssetsDocument[], checkpoint: Checkpoint, state: ProviderState): Promise<ProviderResult> {
  if (state.pending) throw new SocialProviderError("A previous Instagram container request may have completed. Check the platform before retrying.", 409, true);
  if (!state.children || !state.mediaIds || JSON.stringify(media.map(item => item.id)) !== JSON.stringify(state.mediaIds) || state.children.length > media.length) {
    throw new SocialProviderError("Instagram carousel attachments changed during publishing. Check the platform before retrying.", 409, true);
  }
  const base = instagramBase(credentials);
  let current = state;
  for (let index = state.children.length; index < media.length; index++) {
    const item = media[index];
    await checkpoint({ ...current, pending: true });
    const content = item.assetType === "video"
      ? { video_url: publishingMediaUrl(item.id), media_type: "VIDEO" }
      : { image_url: publishingMediaUrl(item.id, "jpeg") };
    const created = await json(`${base}/${target(credentials)}/media`, credentials, idResponse, { ...content, is_carousel_item: true });
    current = { ...current, children: [...current.children!, created.id], pending: false };
    await checkpoint(current);
  }
  for (const id of current.children!) {
    const result = await json(`${base}/${encodeURIComponent(id)}?fields=status_code`, credentials, z.object({ status_code: z.string() }));
    if (["ERROR", "EXPIRED"].includes(result.status_code)) throw new SocialProviderError("Instagram rejected or expired a carousel media container.");
    if (result.status_code === "PUBLISHED") throw new SocialProviderError("An Instagram carousel item is already published. Check the platform before retrying.", 409, true);
    if (result.status_code !== "FINISHED") return processing(current);
  }
  await checkpoint({ ...current, pending: true });
  const container = await json(`${base}/${target(credentials)}/media`, credentials, idResponse,
    { media_type: "CAROUSEL", children: current.children!.join(","), caption: text });
  const next: ProviderState = { stage: "container", id: container.id, createdAt: current.createdAt };
  await checkpoint(next);
  return processing(next);
}

async function sendX(text: string, mediaIds: string[], credentials: CustomerCredentials, checkpoint: Checkpoint) {
  await checkpoint({ stage: "sending", createdAt: Date.now() });
  const result = await json("https://api.x.com/2/tweets", credentials, z.object({ data: idResponse }), { text, ...(mediaIds.length ? { media: { media_ids: mediaIds } } : {}) });
  return completed(result.data.id);
}
async function sendLinkedIn(post: PostsDocument, text: string, credentials: CustomerCredentials, checkpoint: Checkpoint, mediaId?: string) {
  await checkpoint({ stage: "sending", createdAt: Date.now() });
  const response = await request("https://api.linkedin.com/rest/posts", credentials, { method: "POST", headers: { ...linkedInHeaders(credentials), "Content-Type": "application/json" }, body: JSON.stringify({ author: credentials.accountId, commentary: text, visibility: "PUBLIC", distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] }, lifecycleState: "PUBLISHED", isReshareDisabledByAuthor: false, ...(mediaId ? { content: { media: { id: mediaId, title: post.title } } } : {}) }) });
  const id = response.headers.get("x-restli-id");
  if (!id) throw new SocialProviderError("LinkedIn accepted the request without a post reference. Verify the account before retrying.", 502, true);
  return completed(id);
}
async function sendLinkedInMember(post: PostsDocument, text: string, credentials: CustomerCredentials, checkpoint: Checkpoint, media?: { id: string; category: "IMAGE" | "VIDEO" }) {
  await checkpoint({ stage: "sending", createdAt: Date.now() });
  const response = await request("https://api.linkedin.com/v2/ugcPosts", credentials, {
    method: "POST", headers: { "X-Restli-Protocol-Version": "2.0.0", "Content-Type": "application/json" },
    body: JSON.stringify({
      author: credentials.accountId, lifecycleState: "PUBLISHED",
      specificContent: { "com.linkedin.ugc.ShareContent": {
        shareCommentary: { text }, shareMediaCategory: media?.category || "NONE",
        ...(media ? { media: [{ status: "READY", media: media.id, title: { text: post.title } }] } : {}),
      } },
      visibility: { "com.linkedin.ugc.MemberNetworkVisibility": "PUBLIC" },
    }),
  });
  const id = response.headers.get("x-restli-id");
  if (!id) throw new SocialProviderError("LinkedIn accepted the request without a post reference. Verify the account before retrying.", 502, true);
  return completed(id);
}

async function publishTikTok(credentials: CustomerCredentials, post: PostsDocument, text: string, media: MediaAssetsDocument[], checkpoint: Checkpoint, account?: { id: number }): Promise<ProviderResult> {
  if (!account || !credentials.accountId || !hasCurrentTikTokConsent(post, { id: account.id, externalAccountId: credentials.accountId }, media) || !post.tiktokOptions) {
    throw new SocialProviderError("Review and confirm this TikTok post for the selected account before publishing.");
  }
  const options = post.tiktokOptions;
  const scope = options.mode === "direct" ? "video.publish" : "video.upload";
  if (!credentials.grantedScopes?.includes(scope)) throw new SocialProviderError(`Reconnect TikTok and grant ${scope} before using this publishing mode.`, 401);
  if (credentials.oauthMode === "managed") {
    if (managedSocialAvailability().find(item => item.platform === "tiktok")?.status !== "available") throw new SocialProviderError("Managed TikTok publishing is not enabled.", 403);
    if (options.mode === "direct" && options.privacyLevel !== "SELF_ONLY" && !managedSocialConfiguration().publicPosting.includes("tiktok")) {
      throw new SocialProviderError("TikTok public posting requires provider audit approval.", 403);
    }
  }
  const kind = tiktokMediaKind(media);
  if (!kind) throw new SocialProviderError("TikTok requires one MP4 video or up to ten JPEG, WebP, or PNG images.");
  const video = kind === "video";
  if (media.some(asset => asset.generationStatus !== "ready" || !asset.storageKey)) throw new SocialProviderError("Only completed, stored media may be published.");
  if (options.mode === "direct" && media.some(asset => asset.generationStartedAt) && !options.aiGenerated) throw new SocialProviderError("Declare AI-generated content before publishing this generated media to TikTok.");
  let duration: number | undefined;
  let videoBytes: Buffer | null = null;
  if (video) {
    const bytes = videoBytes = await tiktokMediaBytes(media[0]);
    try { duration = await tiktokVideoDuration(bytes); }
    catch { throw new SocialProviderError("Cannot verify the TikTok video duration. Check FFmpeg and use a valid MP4."); }
    if (options.mode === "inbox" && duration > 600) throw new SocialProviderError("TikTok draft videos must not exceed ten minutes.");
    if (text.length > 2200) throw new SocialProviderError("The TikTok video caption exceeds 2200 UTF-16 characters.");
  } else {
    for (const asset of media) {
      const source = await tiktokMediaBytes(asset);
      let photo: { bytes: Buffer; mimeType: string };
      try { photo = await prepareTikTokMedia(source, asset.mimeType!); }
      catch { throw new SocialProviderError("TikTok photo posts require JPEG or WebP images. Choose a compatible image or regenerate it as JPEG."); }
      if (photo.bytes.length > TIKTOK_MAX_PHOTO_BYTES) throw new SocialProviderError("TikTok photos must be no larger than 20 MB each.");
    }
    if (post.title.length > 90 || text.length > 4000) throw new SocialProviderError("TikTok photo titles are limited to 90 and descriptions to 4000 UTF-16 characters.");
  }
  if (options.mode === "direct") {
    let creator;
    try { creator = await queryTikTokCreatorInfo(credentials.accessToken, fetch); }
    catch (error) {
      if (error instanceof TikTokCreatorInfoError) throw new SocialProviderError(error.message, error.status);
      throw error;
    }
    if (creator.creatorUsername !== options.creatorUsername || !validTikTokChoices(options, creator)) throw new SocialProviderError("TikTok creator settings changed. Review and confirm the post again.");
    if (video && duration !== undefined && duration > creator.maxVideoPostDurationSec) throw new SocialProviderError("The video exceeds this creator's TikTok duration limit.");
  }
  const postInfo = options.mode === "direct" ? {
    privacy_level: options.privacyLevel, disable_comment: !options.allowComment,
    brand_content_toggle: options.brandContent, brand_organic_toggle: options.brandOrganic,
    ...(video ? { ...(text.trim() ? { title: text } : {}), disable_duet: !options.allowDuet, disable_stitch: !options.allowStitch, is_aigc: options.aiGenerated } : {}),
  } : {};
  // Videos are uploaded directly: TikTok only pulls media from URLs on domains verified in its developer portal, which
  // fails on any other environment with url_ownership_unverified. Photos can only be pulled from a URL.
  let source;
  if (videoBytes) source = { source: "FILE_UPLOAD", ...tiktokChunks(videoBytes.length) };
  else try {
    source = { source: "PULL_FROM_URL", photo_images: media.map(asset => tiktokMediaUrl(post.workspaceId, asset.id)), photo_cover_index: 0 };
  } catch {
    throw new SocialProviderError("Configure a public HTTPS APP_URL and encryption secret for TikTok media delivery.", 503);
  }
  const path = video ? options.mode === "direct" ? "post/publish/video/init" : "post/publish/inbox/video/init" : "post/publish/content/init";
  const body = video ? { ...(options.mode === "direct" ? { post_info: postInfo } : {}), source_info: source } : {
    media_type: "PHOTO", post_mode: options.mode === "direct" ? "DIRECT_POST" : "MEDIA_UPLOAD",
    post_info: { title: post.title, description: text, ...postInfo }, source_info: source, is_aigc: options.aiGenerated,
  };
  const initialized = await tiktok(path, credentials, z.object({ publish_id: z.string().min(1).max(64), upload_url: z.string().optional() }), body);
  // Nothing is posted until the upload completes, so an interrupted upload leaves no TikTok post behind to duplicate.
  if (videoBytes) await uploadTikTokVideo(initialized.upload_url, videoBytes);
  const state: ProviderState = { stage: options.mode === "inbox" ? "tiktok-inbox" : "tiktok-pull", id: initialized.publish_id, createdAt: Date.now() };
  await checkpoint(state);
  return processing(state);
}

export async function publishToCustomerAccount(platform: SocialPlatform, credentials: CustomerCredentials, post: PostsDocument, media: MediaAssetsDocument[], checkpoint: Checkpoint, savedState?: ProviderState, account?: { id: number }): Promise<ProviderResult> {
  if (credentials.expiresAt && new Date(credentials.expiresAt).getTime() <= Date.now()) throw new SocialProviderError("Reconnect this account: its access token has expired.", 401);
  if (platform === "linkedin" && credentials.oauthMode === "managed") {
    const config = managedSocialConfiguration();
    const availability = managedSocialAvailability().find(item => item.platform === "linkedin");
    if (credentials.accountId?.startsWith("urn:li:organization:") && !config.linkedinOrganizations) throw new SocialProviderError("LinkedIn organization publishing requires Community Management approval.", 403);
    if (!availability || availability.status !== "available") throw new SocialProviderError("Managed LinkedIn publishing is not enabled.", 403);
  }
  if (credentials.oauthMode === "managed" && !savedState) {
    const config = managedSocialConfiguration();
    if (platform === "youtube" && credentials.privacyLevel !== "private" && !config.publicPosting.includes("youtube")) throw new SocialProviderError("YouTube non-private posting requires provider audit approval.", 403);
  }
  const text = platform === "tiktok" ? tiktokCaption(post.baseContent, post.variants.tiktok) : textFor(post, platform);
  if (media.some(asset => asset.workspaceId !== post.workspaceId)) throw new SocialProviderError("Media does not belong to this workspace.", 403);
  if (savedState) return resume(platform, credentials, post, text, media, checkpoint, savedState);
  if (platform === "tiktok") return publishTikTok(credentials, post, text, media, checkpoint, account);
  const asset = media[0];
  if (platform !== "x" && !(platform === "instagram" && credentials.instagramLogin === "unified") && media.length > 1) throw new SocialProviderError("This adapter currently accepts one attachment per post. Create separate posts for additional media.");
  if (platform === "x") {
    if (media.length > 4 || (media.length > 1 && media.some(asset => asset.assetType !== "image"))) throw new SocialProviderError("X supports up to four images or one video/GIF.");
    const ids: string[] = [];
    for (const item of media) {
      const bytes = await mediaBytes(item);
      if (item.assetType === "video") {
        const session = await json("https://api.x.com/2/media/upload/initialize", credentials, z.object({ data: idResponse }), { media_type: item.mimeType, total_bytes: bytes.length, media_category: "tweet_video" });
        for (let offset = 0, index = 0; offset < bytes.length; offset += 4 * 1024 * 1024, index++) {
          const form = new FormData();
          form.set("segment_index", String(index));
          form.set("media", new Blob([new Uint8Array(bytes.subarray(offset, offset + 4 * 1024 * 1024))], { type: item.mimeType! }), "video.mp4");
          await request(`https://api.x.com/2/media/upload/${session.data.id}/append`, credentials, { method: "POST", body: form });
        }
        await json(`https://api.x.com/2/media/upload/${session.data.id}/finalize`, credentials, z.object({ data: z.unknown() }), {});
        const state: ProviderState = { stage: "x-media", id: session.data.id, createdAt: Date.now() };
        await checkpoint(state);
        return processing(state);
      }
      if (bytes.length > 5 * 1024 * 1024) throw new SocialProviderError("X images/GIFs must be no larger than 5 MB.");
      const result = await json("https://api.x.com/2/media/upload", credentials, z.object({ data: idResponse }), { media: bytes.toString("base64"), media_type: item.mimeType, media_category: item.assetType === "gif" ? "tweet_gif" : "tweet_image" });
      ids.push(result.data.id);
    }
    return sendX(text, ids, credentials, checkpoint);
  }
  if (platform === "linkedin") {
    if (credentials.accountId?.startsWith("urn:li:person:")) {
      if (!asset) return sendLinkedInMember(post, text, credentials, checkpoint);
      const video = asset.assetType === "video";
      if (video ? asset.mimeType !== "video/mp4" : asset.mimeType !== "image/jpeg") {
        throw new SocialProviderError("LinkedIn personal sharing requires a JPEG or PNG image, or an MP4 video.");
      }
      const bytes = await mediaBytes(asset);
      if (video && bytes.length >= 200 * 1024 * 1024) throw new SocialProviderError("LinkedIn personal video uploads must be smaller than 200 MB.");
      const registered = await json("https://api.linkedin.com/v2/assets?action=registerUpload", credentials, z.object({
        value: z.object({ asset: z.string().regex(/^urn:li:digitalmediaAsset:[A-Za-z0-9_-]+$/),
          uploadMechanism: z.object({ "com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest": z.object({ uploadUrl: z.string().url() }) }) }),
      }), { registerUploadRequest: {
        owner: credentials.accountId, recipes: [`urn:li:digitalmediaRecipe:feedshare-${video ? "video" : "image"}`],
        serviceRelationships: [{ relationshipType: "OWNER", identifier: "urn:li:userGeneratedContent" }],
        supportedUploadMechanism: [video ? "SINGLE_REQUEST_UPLOAD" : "SYNCHRONOUS_UPLOAD"],
      } }, { "X-Restli-Protocol-Version": "2.0.0" });
      await upload(registered.value.uploadMechanism["com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest"].uploadUrl, bytes,
        asset.mimeType!, ["linkedin.com", "licdn.com"], video ? {} : { Authorization: `Bearer ${credentials.accessToken}` });
      if (!video) return sendLinkedInMember(post, text, credentials, checkpoint, { id: registered.value.asset, category: "IMAGE" });
      const state: ProviderState = { stage: "linkedin-member-video", id: registered.value.asset, createdAt: Date.now() };
      await checkpoint(state);
      return processing(state);
    }
    if (!asset) return sendLinkedIn(post, text, credentials, checkpoint);
    const bytes = await mediaBytes(asset);
    if (asset.assetType === "video") {
      if (asset.mimeType !== "video/mp4") throw new SocialProviderError("LinkedIn videos must be MP4.");
      const initialized = await json("https://api.linkedin.com/rest/videos?action=initializeUpload", credentials, z.object({ value: z.object({ video: z.string(), uploadToken: z.string(), uploadInstructions: z.array(z.object({ firstByte: z.number(), lastByte: z.number(), uploadUrl: z.string() })) }) }), { initializeUploadRequest: { owner: credentials.accountId, fileSizeBytes: bytes.length, uploadCaptions: false, uploadThumbnail: false } }, linkedInHeaders(credentials));
      const partIds: string[] = [];
      for (const part of initialized.value.uploadInstructions) {
        const response = await upload(part.uploadUrl, bytes.subarray(part.firstByte, part.lastByte + 1), asset.mimeType, ["linkedin.com", "licdn.com"], { Authorization: `Bearer ${credentials.accessToken}` });
        const etag = response.headers.get("etag");
        if (!etag) throw new SocialProviderError("LinkedIn did not confirm the uploaded video part.");
        partIds.push(etag);
      }
      await request("https://api.linkedin.com/rest/videos?action=finalizeUpload", credentials, { method: "POST", headers: { ...linkedInHeaders(credentials), "Content-Type": "application/json" }, body: JSON.stringify({ finalizeUploadRequest: { video: initialized.value.video, uploadToken: initialized.value.uploadToken, uploadedPartIds: partIds } }) });
      const state: ProviderState = { stage: "linkedin-video", id: initialized.value.video, createdAt: Date.now() };
      await checkpoint(state);
      return processing(state);
    }
    const initialized = await json("https://api.linkedin.com/rest/images?action=initializeUpload", credentials, z.object({ value: z.object({ image: z.string(), uploadUrl: z.string() }) }), { initializeUploadRequest: { owner: credentials.accountId } }, linkedInHeaders(credentials));
    await upload(initialized.value.uploadUrl, bytes, asset.mimeType!, ["linkedin.com", "licdn.com"], { Authorization: `Bearer ${credentials.accessToken}` });
    return sendLinkedIn(post, text, credentials, checkpoint, initialized.value.image);
  }
  if (platform === "facebook") {
    if (asset && asset.assetType !== "image") throw new SocialProviderError("Facebook publishing currently supports text and a single image. Use an image or publish this video directly on Facebook.");
    const body = asset ? { url: publishingMediaUrl(asset.id), caption: text, published: true } : { message: text, published: true };
    await checkpoint({ stage: "sending", createdAt: Date.now() });
    const result = await json(`https://graph.facebook.com/${graphVersion(credentials)}/${target(credentials)}/${asset ? "photos" : "feed"}`, credentials, z.object({ id: z.string(), post_id: z.string().optional() }), body);
    return completed(result.post_id || result.id);
  }
  if (platform === "instagram" || platform === "threads") {
    if (platform === "instagram" && !asset) throw new SocialProviderError("Instagram requires an image or video.");
    if (platform === "instagram" && credentials.instagramLogin === "unified") {
      if (media.length > 10 || media.some(item => item.generationStatus !== "ready" || !item.storageKey || !item.mimeType || !["image", "video"].includes(item.assetType) || item.assetType === "video" && item.mimeType !== "video/mp4")) {
        throw new SocialProviderError("Instagram requires ready images or MP4 videos; GIFs must be converted to MP4.");
      }
      if (media.length > 1) {
        const state: ProviderState = { stage: "instagram-carousel", children: [], mediaIds: media.map(item => item.id), pending: false, createdAt: Date.now() };
        await checkpoint(state);
        return instagramCarousel(credentials, text, media, checkpoint, state);
      }
    }
    if (platform === "instagram" && asset?.assetType === "image" && asset.mimeType !== "image/jpeg") throw new SocialProviderError("Instagram image posts require a JPEG. Choose a compatible image or regenerate it as JPEG.");
    if (asset?.assetType === "gif") throw new SocialProviderError("Convert the GIF to MP4 before publishing to Instagram or Threads.");
    if (platform === "threads") await assertThreadsPublishingQuota(credentials);
    const base = platform === "instagram" ? instagramBase(credentials) : "https://graph.threads.com/v1.0";
    const content = asset ? { [asset.assetType === "video" ? "video_url" : "image_url"]: publishingMediaUrl(asset.id, platform === "instagram" && asset.assetType === "image" ? "jpeg" : "original") } : {};
    const result = await json(`${base}/${target(credentials)}/${platform === "instagram" ? "media" : "threads"}`, credentials, idResponse, platform === "instagram" ? { ...content, caption: text, ...(asset.assetType === "video" ? { media_type: "REELS" } : {}) } : { ...content, text, media_type: asset ? asset.assetType === "video" ? "VIDEO" : "IMAGE" : "TEXT" });
    const state: ProviderState = { stage: "container", id: result.id, createdAt: Date.now() };
    await checkpoint(state);
    return processing(state);
  }
  if (platform === "pinterest") {
    if (!asset || asset.assetType !== "image" || !credentials.boardId) throw new SocialProviderError("Pinterest requires an image and a destination board.");
    await checkpoint({ stage: "sending", createdAt: Date.now() });
    const result = await json("https://api.pinterest.com/v5/pins", credentials, idResponse, { board_id: credentials.boardId, title: post.title.slice(0, 100), description: text, alt_text: asset.altText, media_source: { source_type: "image_url", url: publishingMediaUrl(asset.id) } });
    return completed(result.id);
  }
  if (!asset || asset.assetType !== "video" || asset.mimeType !== "video/mp4") throw new SocialProviderError(`${SOCIAL_PLATFORM_SPECS[platform].name} requires an MP4 video.`);
  const bytes = await mediaBytes(asset);
  if (platform === "youtube") {
    if (!["public", "unlisted", "private"].includes(credentials.privacyLevel || "")) throw new SocialProviderError("Choose your YouTube upload visibility.");
    if (typeof credentials.madeForKids !== "boolean") throw new SocialProviderError("Reconnect YouTube with an explicit made-for-kids declaration.");
    const initialized = await request("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", credentials, { method: "POST", headers: { "Content-Type": "application/json", "X-Upload-Content-Length": String(bytes.length), "X-Upload-Content-Type": asset.mimeType }, body: JSON.stringify({ snippet: { title: post.title.slice(0, 100), description: text }, status: { privacyStatus: credentials.privacyLevel, selfDeclaredMadeForKids: credentials.madeForKids } }) });
    const url = initialized.headers.get("location");
    if (!url) throw new SocialProviderError("YouTube did not return an upload session.", 502, true);
    const state: ProviderState = { stage: "youtube-upload", uploadUrl: uploadTarget(url, ["googleapis.com"]), size: bytes.length, createdAt: Date.now() };
    await checkpoint(state);
    const uploaded = await upload(url, bytes, asset.mimeType, ["googleapis.com"], { Authorization: `Bearer ${credentials.accessToken}` });
    const result = idResponse.parse(await uploaded.json());
    const next: ProviderState = { stage: "youtube-processing", id: result.id, createdAt: state.createdAt };
    await checkpoint(next);
    return processing(next);
  }
  throw new SocialProviderError("Unsupported publishing platform.");
}

async function resume(platform: SocialPlatform, credentials: CustomerCredentials, post: PostsDocument, text: string, media: MediaAssetsDocument[], checkpoint: Checkpoint, state: ProviderState): Promise<ProviderResult> {
  if (state.stage === "sending") throw new SocialProviderError("A previous publishing request may have been accepted. Check the platform before creating a new post.", 409, true);
  if (!(platform === "tiktok" && state.inboxDelivered) && Date.now() - state.createdAt > 24 * 3600000) throw new SocialProviderError("Provider processing exceeded 24 hours. Verify the account before retrying.", 409, true);
  if (platform === "instagram" && credentials.instagramLogin === "unified" && state.stage === "instagram-carousel") return instagramCarousel(credentials, text, media, checkpoint, state);
  if (platform === "x" && state.stage === "x-media" && state.id) {
    const result = await json(`https://api.x.com/2/media/upload?command=STATUS&media_id=${encodeURIComponent(state.id)}`, credentials, z.object({ data: z.object({ processing_info: z.object({ state: z.string() }).optional() }) }));
    if (result.data.processing_info?.state === "failed") throw new SocialProviderError("X rejected the uploaded media.");
    if (result.data.processing_info && result.data.processing_info.state !== "succeeded") return processing(state);
    return sendX(text, [state.id], credentials, checkpoint);
  }
  if (platform === "linkedin" && state.stage === "linkedin-video" && state.id) {
    const result = await json(`https://api.linkedin.com/rest/videos/${encodeURIComponent(state.id)}`, credentials, z.object({ status: z.string() }), undefined, linkedInHeaders(credentials));
    if (result.status === "PROCESSING_FAILED") throw new SocialProviderError("LinkedIn could not process the uploaded video.");
    return result.status === "AVAILABLE" ? sendLinkedIn(post, text, credentials, checkpoint, state.id) : processing(state);
  }
  if (platform === "linkedin" && state.stage === "linkedin-member-video" && state.id) {
    if (!credentials.accountId?.startsWith("urn:li:person:") || !/^urn:li:digitalmediaAsset:[A-Za-z0-9_-]+$/.test(state.id)) throw new SocialProviderError("Invalid LinkedIn video state.", 409, true);
    const assetId = state.id.split(":").at(-1)!;
    const result = await json(`https://api.linkedin.com/v2/assets/${encodeURIComponent(assetId)}`, credentials,
      z.object({ status: z.string(), recipes: z.array(z.object({ recipe: z.string(), status: z.string() })) }),
      undefined, { "X-Restli-Protocol-Version": "2.0.0" });
    const recipe = result.recipes.find(item => item.recipe === "urn:li:digitalmediaRecipe:feedshare-video");
    if (result.status !== "ALLOWED" || !recipe || ["CLIENT_ERROR", "SERVER_ERROR", "INCOMPLETE"].includes(recipe.status)) throw new SocialProviderError("LinkedIn could not process the uploaded video.");
    return recipe.status === "AVAILABLE" ? sendLinkedInMember(post, text, credentials, checkpoint, { id: state.id, category: "VIDEO" }) : processing(state);
  }
  if ((platform === "instagram" || platform === "threads") && state.stage === "container" && state.id) {
    const base = platform === "instagram" ? instagramBase(credentials) : "https://graph.threads.com/v1.0";
    const result = await json(`${base}/${encodeURIComponent(state.id)}?fields=${platform === "instagram" ? "status_code" : "status"}`, credentials, z.object({ status_code: z.string().optional(), status: z.string().optional() }));
    const status = result.status_code || result.status;
    if (status === "ERROR" || status === "EXPIRED") throw new SocialProviderError("The platform rejected or expired the media container.");
    if (status === "PUBLISHED") throw new SocialProviderError("The container is already published. Check the platform for its final post reference.", 409, true);
    if (status !== "FINISHED") return processing(state);
    if (platform === "threads") await assertThreadsPublishingQuota(credentials);
    await checkpoint({ stage: "sending", id: state.id, createdAt: state.createdAt });
    const published = await json(`${base}/${target(credentials)}/${platform === "instagram" ? "media_publish" : "threads_publish"}`, credentials, idResponse, { creation_id: state.id });
    return completed(published.id);
  }
  if (platform === "tiktok" && ["tiktok-upload", "tiktok-pull", "tiktok-inbox"].includes(state.stage) && state.id) {
    const result = await tiktok("post/publish/status/fetch", credentials, z.object({
      status: z.string(), fail_reason: z.string().optional(),
      publicaly_available_post_id: z.array(z.union([z.string().regex(/^\d+$/), z.number().int().safe().transform(String)])).optional(),
    }), { publish_id: state.id });
    if (result.status === "FAILED") {
      const reason = result.fail_reason && /^[a-z_]+$/.test(result.fail_reason) ? ` (${result.fail_reason})` : "";
      throw new SocialProviderError(`TikTok rejected the submission${reason}. Check its media, permissions and creator settings before retrying.`, 400, false, true);
    }
    if (result.status === "PUBLISH_COMPLETE") return { status: "completed", id: result.publicaly_available_post_id?.[0] || null, operationId: state.id };
    if (result.status === "SEND_TO_USER_INBOX") {
      const next = { ...state, inboxDelivered: true };
      if (!state.inboxDelivered) await checkpoint(next);
      return processing(next);
    }
    if (!["PROCESSING_UPLOAD", "PROCESSING_DOWNLOAD"].includes(result.status)) throw new SocialProviderError("TikTok returned an unknown publication status. Check TikTok before retrying.", 409, true);
    return processing(state);
  }
  if (platform === "youtube" && state.stage === "youtube-upload" && state.uploadUrl && state.size) {
    let response: Response;
    try { response = await fetch(uploadTarget(state.uploadUrl, ["googleapis.com"]), { method: "PUT", headers: { Authorization: `Bearer ${credentials.accessToken}`, "Content-Range": `bytes */${state.size}`, "Content-Length": "0" }, redirect: "error", signal: AbortSignal.timeout(30000) }); }
    catch { throw new SocialProviderError("YouTube upload status is temporarily unavailable.", 503); }
    if (response.status === 308) throw new SocialProviderError("YouTube upload was interrupted before completion. Check the channel before rescheduling.", 409, true);
    if (!response.ok) throw new SocialProviderError(`YouTube upload status returned HTTP ${response.status}.`, response.status, true);
    const result = idResponse.parse(await response.json());
    const next: ProviderState = { stage: "youtube-processing", id: result.id, createdAt: state.createdAt };
    await checkpoint(next);
    return processing(next);
  }
  if (platform === "youtube" && state.stage === "youtube-processing" && state.id) {
    const result = await json(`https://www.googleapis.com/youtube/v3/videos?part=status,processingDetails&id=${encodeURIComponent(state.id)}`, credentials, z.object({ items: z.array(z.object({ id: z.string(), status: z.object({ uploadStatus: z.string(), privacyStatus: z.string() }), processingDetails: z.object({ processingStatus: z.string() }).optional() })).min(1) }));
    const video = result.items[0];
    if (["failed", "rejected", "deleted"].includes(video.status.uploadStatus)) throw new SocialProviderError("YouTube rejected the uploaded video.");
    if (video.status.uploadStatus === "processed") {
      if (video.status.privacyStatus !== credentials.privacyLevel) throw new SocialProviderError("YouTube visibility differs from your selection. The app may require a provider audit; check the channel.", 409, true);
      return completed(video.id);
    }
    return processing(state);
  }
  throw new SocialProviderError("The stored publishing operation cannot be resumed automatically.", 409, true);
}
