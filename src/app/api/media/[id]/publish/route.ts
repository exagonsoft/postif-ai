import { db } from "@/db";
import { mediaAssets } from "@/db/schema";
import { readMedia, mediaDownloadUrl, MediaStorageError } from "@/lib/media-storage";
import { verifyPublishingMedia } from "@/lib/publishing-media";
import { instagramImageToJpeg } from "@/lib/gif-generation";

export const runtime = "nodejs";
export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const url = new URL(req.url);
  const format = url.searchParams.get("format") || "original";
  if (!verifyPublishingMedia(Number(id), Number(url.searchParams.get("expires")), url.searchParams.get("signature") || "", format)) return new Response("Not found", { status: 404 });
  const [asset] = await db.find(mediaAssets, { id: Number(id), generationStatus: "ready" });
  if (!asset?.storageKey || !asset.mimeType) return new Response("Not found", { status: 404 });
  try {
    if (format === "jpeg" && asset.assetType !== "image") return new Response("Invalid media format", { status: 400 });
    if (format === "original" || asset.mimeType === "image/jpeg") {
      const downloadUrl = await mediaDownloadUrl(asset);
      if (downloadUrl) return new Response(null, { status: 307, headers: { Location: downloadUrl, "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" } });
    }
    let bytes = await readMedia(asset);
    if (format === "jpeg" && asset.mimeType !== "image/jpeg") bytes = await instagramImageToJpeg(bytes);
    return new Response(new Uint8Array(bytes), { headers: { "Content-Type": format === "jpeg" ? "image/jpeg" : asset.mimeType, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
  } catch (error) {
    const storageError = error instanceof MediaStorageError ? error : null;
    const providerCode = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : null;
    const providerStatus = error instanceof Error && "$metadata" in error && typeof error.$metadata === "object" && error.$metadata !== null && "httpStatusCode" in error.$metadata ? error.$metadata.httpStatusCode : null;
    const diagnosticCode = storageError?.diagnosticCode || providerCode;
    console.error("Publishing media read failed", {
      assetId: asset.id,
      errorName: error instanceof Error ? error.name : "unknown",
      code: diagnosticCode && /^[A-Za-z0-9_-]{1,80}$/.test(diagnosticCode) ? diagnosticCode : "read_failed",
      status: storageError?.status ?? providerStatus,
      reason: storageError?.message,
    });
    const safeCode = diagnosticCode && /^[A-Za-z0-9_-]{1,80}$/.test(diagnosticCode) ? diagnosticCode
      : error instanceof Error && /^[A-Za-z0-9_]+$/.test(error.name) ? error.name : "unknown";
    const safeMessage = error instanceof Error
      ? error.message.replace(/https?:\/\/\S+/gi, "[URL]").replace(/(?:access_token|Authorization|Bearer)\s*[:=]?\s*[^\s&,]+/gi, "[redacted]").replace(/[\r\n\0-\x1f\x7f]/g, " ").slice(0, 300).trim()
      : "";
    const reason = storageError ? `${storageError.message}${storageError.diagnosticCode ? ` (${safeCode})` : ""}`
      : providerStatus ? `Storage request failed (HTTP ${providerStatus}, ${safeCode}).`
        : `Media processing failed (${safeCode})${safeMessage ? `: ${safeMessage}` : "."}`;
    return new Response(`Media unavailable: ${reason}`, { status: 503, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" } });
  }
}
