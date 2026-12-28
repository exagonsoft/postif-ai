import { db } from "@/db";
import { mediaAssets } from "@/db/schema";
import { readMedia } from "@/lib/media-storage";
import { prepareTikTokMedia, TIKTOK_MAX_PHOTO_BYTES, verifyTikTokMedia } from "@/lib/tiktok-media";
import { tiktokMediaKind } from "@/lib/tiktok-post-types";

export const runtime = "nodejs";

export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const url = new URL(req.url);
  const workspaceId = Number(url.searchParams.get("workspace"));
  const assetId = Number(id);
  if (!verifyTikTokMedia(workspaceId, assetId, Number(url.searchParams.get("expires")), url.searchParams.get("signature") || "")) {
    return new Response("Not found", { status: 404 });
  }
  const [asset] = await db.find(mediaAssets, { id: assetId, workspaceId, generationStatus: "ready" });
  if (!asset?.storageKey || !asset.mimeType || !tiktokMediaKind([asset])) {
    return new Response("Not found", { status: 404 });
  }
  if (asset.assetType === "image" && !["image/jpeg", "image/webp"].includes(asset.mimeType)) return new Response("TikTok photos must be JPEG or WebP.", { status: 415, headers: { "Cache-Control": "no-store" } });
  try {
    const { bytes, mimeType } = await prepareTikTokMedia(await readMedia(asset), asset.mimeType);
    if (asset.assetType === "image" && bytes.length > TIKTOK_MAX_PHOTO_BYTES) return new Response("Media too large", { status: 413 });
    return new Response(new Uint8Array(bytes), { headers: {
      "Content-Type": mimeType, "Content-Length": String(bytes.length),
      "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
    } });
  } catch (error) {
    const code = error instanceof Error && "code" in error && typeof error.code === "string" && /^[A-Za-z0-9_]{1,60}$/.test(error.code) ? error.code : "read_failed";
    console.error("TikTok media read failed", { assetId, code });
    return new Response("Media unavailable", { status: 503 });
  }
}
