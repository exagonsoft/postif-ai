import { createHash } from "node:crypto";
import { z } from "zod";
import type { MediaAssetsDocument, PostsDocument } from "@/db/schema";
import { decryptSecret, encryptSecret } from "./crypto";
import { WorkflowError } from "./post-policy";
import { tiktokCaption, tiktokMediaKind, tiktokMode, tiktokPostInput, tiktokPostOptions, tiktokPrivacy, type TikTokCreatorInfo, type TikTokPostInput, type TikTokPostOptions } from "./tiktok-post-types";

const creator = z.object({
  creator_username: z.string().min(1).max(256),
  creator_nickname: z.string().min(1).max(256),
  privacy_level_options: z.array(tiktokPrivacy).min(1).max(4),
  comment_disabled: z.boolean(),
  duet_disabled: z.boolean(),
  stitch_disabled: z.boolean(),
  max_video_post_duration_sec: z.number().int().nonnegative().optional(),
});
export class TikTokOptionsError extends WorkflowError {}
export class TikTokCreatorInfoError extends TikTokOptionsError {
  code: "unavailable" | "limited" | "reconnect" | "media" | "duration";
  constructor(code: TikTokCreatorInfoError["code"], status: number, message: string) {
    super(message, status);
    this.code = code;
  }
}

export async function queryTikTokCreatorInfo(accessToken: string, fetcher: typeof fetch = fetch): Promise<TikTokCreatorInfo> {
  let response: Response;
  let payload: { error?: { code?: string }; data?: unknown } | null;
  try {
    response = await fetcher("https://open.tiktokapis.com/v2/post/publish/creator_info/query/", {
      method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000),
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json; charset=UTF-8" },
    });
    payload = await response.json();
  } catch {
    throw new TikTokCreatorInfoError("unavailable", 502, "TikTok creator information is unavailable. Try again later.");
  }
  const code = payload?.error?.code;
  if (response.status === 429 || ["spam_risk_too_many_posts", "spam_risk_user_banned_from_posting", "reached_active_user_cap", "rate_limit_exceeded"].includes(code || ""))
    throw new TikTokCreatorInfoError("limited", 429, "TikTok is not accepting submissions for this creator right now. Try again later.");
  if (response.status === 401 || response.status === 403 || code === "access_token_invalid" || code === "scope_not_authorized")
    throw new TikTokCreatorInfoError("reconnect", 422, "Reconnect the selected TikTok account with permission for this mode.");
  const info = creator.safeParse(payload?.data);
  if (!response.ok || code !== "ok" || !info.success)
    throw new TikTokCreatorInfoError("unavailable", 502, "TikTok creator information is unavailable. Try again later.");
  const data = info.data;
  return {
    creatorUsername: data.creator_username, creatorNickname: data.creator_nickname,
    privacyLevelOptions: [...new Set(data.privacy_level_options)],
    commentDisabled: data.comment_disabled, duetDisabled: data.duet_disabled, stitchDisabled: data.stitch_disabled,
    maxVideoPostDurationSec: data.max_video_post_duration_sec ?? 0,
  };
}

type BoundPost = Pick<PostsDocument, "workspaceId" | "brandId" | "title" | "baseContent" | "platforms" | "variants" | "mediaIds">;
type BoundMedia = Pick<MediaAssetsDocument, "id" | "workspaceId" | "storageKey" | "assetType" | "mimeType" | "generationStatus"> &
  Partial<Pick<MediaAssetsDocument, "generationStartedAt">>;
type BoundAccount = { id: number; externalAccountId: string };
const proofSchema = z.object({
  kind: z.literal("tiktok-post-v1"), expires: z.number(), workspaceId: z.number(), brandId: z.number(), userId: z.number(),
  accountId: z.number(), externalAccountId: z.string().min(1), mode: tiktokMode,
  creatorUsername: z.string(), creatorNickname: z.string().min(1),
  privacyLevelOptions: z.array(tiktokPrivacy), commentDisabled: z.boolean(), duetDisabled: z.boolean(), stitchDisabled: z.boolean(),
  maxVideoPostDurationSec: z.number().nullable(), duration: z.number().positive().nullable(), mediaFingerprint: z.string(),
});
type Proof = Omit<z.infer<typeof proofSchema>, "kind" | "expires">;

function hash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function mediaFingerprint(workspaceId: number, mediaIds: number[], media: BoundMedia[]) {
  const ordered = mediaIds.map(id => media.find(asset => asset.workspaceId === workspaceId && asset.id === id));
  if (new Set(mediaIds).size !== mediaIds.length || ordered.some(asset => !asset?.storageKey || !asset.mimeType || asset.generationStatus !== "ready")) {
    throw new TikTokCreatorInfoError("media", 400, "Review the selected TikTok media before submitting.");
  }
  const kind = tiktokMediaKind(ordered as BoundMedia[]);
  if (!kind) throw new TikTokCreatorInfoError("media", 400, "Attach one ready MP4 video or 1–10 ready JPEG, WebP, or PNG photos.");
  const requiresAiDisclosure = ordered.some(asset => !!asset?.generationStartedAt);
  return { kind, requiresAiDisclosure, mediaHash: hash(ordered.map(asset => [asset!.id, asset!.storageKey, asset!.assetType, asset!.mimeType, !!asset!.generationStartedAt])) };
}

export function issueTikTokCreatorProof(info: Omit<Proof, "mediaFingerprint">, mediaIds: number[], media: BoundMedia[]) {
  return encryptSecret(JSON.stringify({
    ...info, kind: "tiktok-post-v1", expires: Date.now() + 15 * 60_000,
    mediaFingerprint: mediaFingerprint(info.workspaceId, mediaIds, media).mediaHash,
  }));
}

function fingerprint(post: BoundPost, options: Omit<TikTokPostOptions, "contentFingerprint">, mediaHash: string) {
  return hash([
    "tiktok-post-v1", post.workspaceId, post.brandId, post.title, post.baseContent, post.platforms,
    post.variants.tiktok?.content ?? null, post.variants.tiktok?.hashtags ?? null, mediaHash,
    options.accountId, options.externalAccountId, options.creatorUsername, options.creatorNickname, options.mode,
    options.privacyLevel, options.allowComment, options.allowDuet, options.allowStitch, options.brandOrganic,
    options.brandContent, options.aiGenerated, options.consentedAt, options.consentedBy,
  ]);
}

export function validTikTokChoices(options: TikTokPostOptions | TikTokPostInput, info?: TikTokCreatorInfo) {
  if (options.mode === "inbox")
    return options.privacyLevel === null && !options.allowComment && !options.allowDuet && !options.allowStitch && !options.brandOrganic && !options.brandContent && !options.aiGenerated;
  return !!options.privacyLevel && !(options.brandContent && options.privacyLevel === "SELF_ONLY") &&
    (!info || (info.privacyLevelOptions.includes(options.privacyLevel) &&
      !(info.commentDisabled && options.allowComment) && !(info.duetDisabled && options.allowDuet) && !(info.stitchDisabled && options.allowStitch)));
}

export function hasCurrentTikTokConsent(post: BoundPost & { tiktokOptions?: TikTokPostOptions | null }, account: BoundAccount, media: BoundMedia[]): boolean {
  try {
    const parsed = tiktokPostOptions.safeParse(post.tiktokOptions);
    if (!parsed.success) return false;
    const options = parsed.data;
    const { kind, mediaHash, requiresAiDisclosure } = mediaFingerprint(post.workspaceId, post.mediaIds, media);
    return post.platforms.includes("tiktok") && account.id === options.accountId && account.externalAccountId === options.externalAccountId &&
      validTikTokChoices(options) && (kind === "video" || !(options.allowDuet || options.allowStitch)) &&
      (options.mode === "inbox" || !requiresAiDisclosure || options.aiGenerated) &&
      fingerprint(post, options, mediaHash) === options.contentFingerprint;
  } catch {
    return false;
  }
}

export function validateTikTokConsent(post: BoundPost, account: BoundAccount, media: BoundMedia[], userId: number, input: TikTokPostInput): TikTokPostOptions {
  if (!tiktokPostInput.safeParse(input).success) throw new TikTokOptionsError("Explicit TikTok consent and valid options are required.");
  const { kind, mediaHash, requiresAiDisclosure } = mediaFingerprint(post.workspaceId, post.mediaIds, media);
  let decoded: unknown;
  try { decoded = JSON.parse(decryptSecret(input.creatorProof) || "null"); } catch { decoded = null; }
  const parsed = proofSchema.safeParse(decoded);
  if (!parsed.success) throw new TikTokOptionsError("Reload the TikTok creator and review your post before consenting.", 409);
  const proof = parsed.data;
  if (proof.expires <= Date.now() || proof.workspaceId !== post.workspaceId || proof.brandId !== post.brandId ||
    proof.userId !== userId || proof.accountId !== account.id || input.accountId !== account.id ||
    proof.externalAccountId !== account.externalAccountId || proof.mode !== input.mode || proof.mediaFingerprint !== mediaHash)
    throw new TikTokOptionsError("Reload the TikTok creator and review your post before consenting.", 409);
  if (!validTikTokChoices(input, { ...proof, maxVideoPostDurationSec: proof.maxVideoPostDurationSec ?? 0 }) || (kind === "photo" && (input.allowDuet || input.allowStitch)))
    throw new TikTokOptionsError("Choose valid TikTok privacy, interactions, and commercial disclosures.");
  if (input.mode === "direct" && requiresAiDisclosure && !input.aiGenerated)
    throw new TikTokOptionsError("Disclose AI-generated media before posting directly to TikTok.");
  const caption = tiktokCaption(post.baseContent, post.variants.tiktok);
  if (input.mode === "direct" && kind === "video" && (!proof.maxVideoPostDurationSec || !proof.duration || proof.duration > proof.maxVideoPostDurationSec))
    throw new TikTokOptionsError("Review the video: its duration must be verified and within the creator's limit.");
  if (kind === "video" && caption.length > 2200)
    throw new TikTokOptionsError("Keep the TikTok video caption to 2,200 characters.");
  if (kind === "photo" && (post.title.length > 90 || caption.length > 4000))
    throw new TikTokOptionsError("Keep the TikTok photo title to 90 characters and its caption to 4,000 characters.");
  const { creatorProof: _, ...choices } = input;
  void _;
  const options = {
    ...choices, externalAccountId: account.externalAccountId, creatorUsername: proof.creatorUsername,
    creatorNickname: proof.creatorNickname, consentedAt: new Date().toISOString(), consentedBy: userId,
  };
  return { ...options, contentFingerprint: fingerprint(post, options, mediaHash) };
}
