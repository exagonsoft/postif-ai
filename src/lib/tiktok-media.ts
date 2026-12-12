import { createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { imageToJpeg } from "./gif-generation";

const lifetimeSeconds = 7200;
export const TIKTOK_MAX_PHOTO_BYTES = 20_000_000;

export async function prepareTikTokMedia(bytes: Buffer, mimeType: string) {
  if (mimeType !== "image/png") return { bytes, mimeType };
  return { bytes: await imageToJpeg(bytes), mimeType: "image/jpeg" };
}

function signature(workspaceId: number, assetId: number, expires: number) {
  const secret = process.env.ENCRYPTION_SECRET;
  if (!secret || secret.length < 32) throw new Error("Configure ENCRYPTION_SECRET before publishing media.");
  return createHmac("sha256", secret).update(`tiktok-media:${workspaceId}:${assetId}:${expires}`).digest("hex");
}

export function tiktokMediaUrl(workspaceId: number, assetId: number) {
  if (!Number.isSafeInteger(workspaceId) || workspaceId < 1 || !Number.isSafeInteger(assetId) || assetId < 1) throw new Error("Invalid TikTok media reference.");
  if (!process.env.APP_URL) throw new Error("TikTok media requires a public HTTPS APP_URL.");
  const origin = new URL(process.env.APP_URL);
  if (origin.protocol !== "https:" || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash ||
    isIP(origin.hostname) || !origin.hostname.includes(".") || /(^localhost$|\.localhost$|\.local$|^\[)/i.test(origin.hostname)) {
    throw new Error("TikTok media requires a public HTTPS APP_URL.");
  }
  const url = new URL(`/api/media/tiktok/${assetId}`, origin);
  const expires = Math.floor(Date.now() / 1000) + lifetimeSeconds;
  url.searchParams.set("workspace", String(workspaceId));
  url.searchParams.set("expires", String(expires));
  url.searchParams.set("signature", signature(workspaceId, assetId, expires));
  return url.toString();
}

export function verifyTikTokMedia(workspaceId: number, assetId: number, expires: number, supplied: string) {
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(workspaceId) || workspaceId < 1 || !Number.isSafeInteger(assetId) || assetId < 1 ||
    !Number.isSafeInteger(expires) || expires < now || expires > now + lifetimeSeconds || !/^[a-f0-9]{64}$/.test(supplied)) return false;
  return timingSafeEqual(Buffer.from(supplied, "hex"), Buffer.from(signature(workspaceId, assetId, expires), "hex"));
}
