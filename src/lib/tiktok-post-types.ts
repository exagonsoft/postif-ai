import { z } from "zod";

export const tiktokPrivacy = z.enum(["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"]);
export type TikTokPrivacyLevel = z.infer<typeof tiktokPrivacy>;
export const tiktokMode = z.enum(["direct", "inbox"]);
export type TikTokMode = z.infer<typeof tiktokMode>;
const choices = z.object({
  mode: tiktokMode,
  accountId: z.number().int().positive(),
  privacyLevel: tiktokPrivacy.nullable(),
  allowComment: z.boolean(),
  allowDuet: z.boolean(),
  allowStitch: z.boolean(),
  brandOrganic: z.boolean(),
  brandContent: z.boolean(),
  aiGenerated: z.boolean(),
  consent: z.literal(true),
});
export const tiktokPostInput = choices.extend({ creatorProof: z.string().min(1).max(8192) }).strict();
export type TikTokPostInput = z.infer<typeof tiktokPostInput>;
export const tiktokPostOptions = choices.extend({
  externalAccountId: z.string().min(1),
  creatorUsername: z.string(),
  creatorNickname: z.string().min(1),
  consentedAt: z.iso.datetime(),
  consentedBy: z.number().int().positive(),
  contentFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();
export type TikTokPostOptions = z.infer<typeof tiktokPostOptions>;

export interface TikTokCreatorInfo {
  creatorUsername: string;
  creatorNickname: string;
  privacyLevelOptions: TikTokPrivacyLevel[];
  commentDisabled: boolean;
  duetDisabled: boolean;
  stitchDisabled: boolean;
  maxVideoPostDurationSec: number;
}

export function tiktokCaption(baseContent: string, variant?: { content: string; hashtags: string[] }) {
  return variant ? [variant.content, ...variant.hashtags.filter(tag => !variant.content.includes(tag))].join("\n") : baseContent;
}

export function tiktokMediaKind(media: { assetType: string; mimeType?: string | null }[]) {
  if (media.length === 1 && media[0].assetType === "video" && (media[0].mimeType === undefined || media[0].mimeType === "video/mp4")) return "video";
  if (media.length >= 1 && media.length <= 10 && media.every(asset => asset.assetType === "image" &&
    (asset.mimeType === undefined || asset.mimeType === "image/jpeg" || asset.mimeType === "image/webp" || asset.mimeType === "image/png"))) return "photo";
  return null;
}
