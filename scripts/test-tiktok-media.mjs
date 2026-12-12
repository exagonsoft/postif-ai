import "./register-ts.mjs";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

globalThis.__tiktokAsset = { id: 8, workspaceId: 3, generationStatus: "ready", storageKey: "private/object", assetType: "video", mimeType: "video/mp4" };
globalThis.__tiktokBytes = Buffer.from("isolated video bytes");
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL && decodeURIComponent(context.parentURL).endsWith("/src/app/api/media/tiktok/[id]/route.ts")) {
      if (specifier === "@/db") return { shortCircuit: true, url: "data:text/javascript,export const db={async find(_,q){const a=globalThis.__tiktokAsset;return a&&Object.keys(q).every(k=>a[k]===q[k])?[a]:[];}};" };
      if (specifier === "@/db/schema") return { shortCircuit: true, url: "data:text/javascript,export const mediaAssets={};" };
      if (specifier === "@/lib/media-storage") return { shortCircuit: true, url: "data:text/javascript,export async function readMedia(){return globalThis.__tiktokBytes;}" };
    }
    return next(specifier, context);
  },
});
const { tiktokMediaUrl, verifyTikTokMedia } = await import("../src/lib/tiktok-media.ts");
const { GET } = await import("../src/app/api/media/tiktok/[id]/route.ts");
process.env.APP_URL = "https://media.example.test";
process.env.ENCRYPTION_SECRET = "isolated-tiktok-test-encryption-secret";

test("TikTok media delivers only the signed workspace asset without an S3 redirect", async () => {
  const signed = new URL(tiktokMediaUrl(3, 8));
  const get = url => GET(new Request(url), { params: Promise.resolve({ id: "8" }) });
  const response = await get(signed);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("location"), null);
  assert.equal(response.headers.get("content-type"), "video/mp4");
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), globalThis.__tiktokBytes);
  for (const [key, value] of [["workspace", "4"], ["expires", "1"], ["signature", "0".repeat(64)]]) {
    const changed = new URL(signed);
    changed.searchParams.set(key, value);
    assert.equal((await get(changed)).status, 404, key);
  }
  assert.equal(verifyTikTokMedia(3, 9, Number(signed.searchParams.get("expires")), signed.searchParams.get("signature")), false);
  assert.equal(verifyTikTokMedia(3, 8, Math.floor(Date.now() / 1000) + 7201, signed.searchParams.get("signature")), false);
});

test("TikTok media rejects non-ready, foreign and unsupported assets", async () => {
  const signed = tiktokMediaUrl(3, 8);
  const original = globalThis.__tiktokAsset;
  try {
    for (const changes of [{ workspaceId: 4 }, { generationStatus: "pending" }, { assetType: "gif", mimeType: "image/gif" }]) {
      globalThis.__tiktokAsset = { ...original, ...changes };
      assert.equal((await GET(new Request(signed), { params: Promise.resolve({ id: "8" }) })).status, 404);
    }
  } finally { globalThis.__tiktokAsset = original; }
});

test("A signed TikTok PNG is delivered as real JPEG bytes", async () => {
  const original = globalThis.__tiktokAsset;
  const originalBytes = globalThis.__tiktokBytes;
  try {
    globalThis.__tiktokAsset = { ...original, assetType: "image", mimeType: "image/png" };
    globalThis.__tiktokBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1sAAAAASUVORK5CYII=", "base64");
    const response = await GET(new Request(tiktokMediaUrl(3, 8)), { params: Promise.resolve({ id: "8" }) });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/jpeg");
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.subarray(0, 3).toString("hex"), "ffd8ff");
    assert.equal(Number(response.headers.get("content-length")), bytes.length);
  } finally {
    globalThis.__tiktokAsset = original;
    globalThis.__tiktokBytes = originalBytes;
  }
});
