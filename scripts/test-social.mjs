import "./register-ts.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, rmdir } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
if (process.env.MONGO_TEST_DATABASE !== "true") throw new Error("Run through the isolated MongoDB test runner.");
const s3Mock = process.env.TEST_STORAGE_PROVIDER === "s3" ? await import("./fixtures/mock-s3.mjs") : null;

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@/lib/auth") return { url: "data:text/javascript,export async function getAuthContext(){return globalThis.postifTestAuth;} export const SESSION_COOKIE_NAME='postifai_session';", shortCircuit: true };
    if (specifier === "next/server") return next("next/server.js", context);
    return next(specifier, context);
  },
});
const { db, closeDatabase } = await import("../src/db/index.ts");
const schema = await import("../src/db/schema.ts");
const { encryptSecret, decryptSecret } = await import("../src/lib/crypto.ts");
const { POST: social } = await import("../src/app/api/social/route.ts");
const { GET: jobsResponse } = await import("../src/app/api/jobs/route.ts");
const { POST: jobsAction } = await import("../src/app/api/jobs/route.ts");
const { POST: postsAction } = await import("../src/app/api/posts/route.ts");
const { GET: mediaDownload } = await import("../src/app/api/media/[id]/publish/route.ts");
const { GET: tiktokMediaDownload } = await import("../src/app/api/media/tiktok/[id]/route.ts");
const { processDuePosts, processImmediatePost } = await import("../src/lib/publishing-worker.ts");
const { savePost } = await import("../src/lib/post-workflow.ts");
const { nextScheduleSlot } = await import("../src/lib/schedule-slots.ts");
const { storeMedia, deleteMedia } = await import("../src/lib/media-storage.ts");
const { publishingMediaUrl, verifyPublishingMedia } = await import("../src/lib/publishing-media.ts");
const { transformPostText, generateWeeklyPlan } = await import("../src/lib/ai-engine.ts");
const { validateRuntimeConfig } = await import("../src/lib/runtime-config.ts");
const { resolveFfmpegPath } = await import("../src/lib/ffmpeg-path.ts");
const { issueTikTokCreatorProof, validateTikTokConsent } = await import("../src/lib/tiktok-post-options.ts");
const { tiktokMediaUrl, verifyTikTokMedia } = await import("../src/lib/tiktok-media.ts");
process.env.APP_URL = "https://publishing.example.test";
process.env.OPENAI_API_KEY = "isolated-openai-token";
const originalFetch = globalThis.fetch;
const storedFiles = [];
let user;
let workspace;
let completedChecks = false;
let rejectCredentials = false;
let rejectFacebookPost = false;
let rejectAI = false;
let uncertainWrites = 0;
let xWrites = 0;
let facebookImageWrites = 0;
let instagramPublishes = 0;
let instagramStatus = "IN_PROGRESS";
let providerCalls = 0;
let linkReads = 0;
let rejectYouTubeStatus = false;
let transientYouTubeStatus = false;
let youtubeUploads = 0;
let expectedTikTokAi = false;
let tiktokVideoSize = 0;
let tiktokUploads = 0;
let linkedinWrites = 0;
let linkedinRecipe = "";
const reply = (data, status = 200) => Response.json(data, { status });
globalThis.fetch = async (input, options = {}) => {
  const url = new URL(String(input));
  const body = typeof options.body === "string" ? JSON.parse(options.body) : {};
  providerCalls++;
  if (rejectCredentials) return reply({ error: `Do not leak ${options.headers?.Authorization}` }, 401);
  if (url.hostname === "api.openai.com") return rejectAI ? reply({ error: "provider unavailable" }, 503) : reply({ choices: [{ message: { content: JSON.stringify(body.messages[0].content.includes("weekly content plan") ? { weeklyPlan: [{ day: "Monday", platform: "x", pillar: "Customer supplied pillar", concept: "A verified product walkthrough", status: "planned" }] } : { transformedText: "Hola, mundo.", hashtags: [], cta: "" }) } }], usage: { total_tokens: 17 } });
  if (url.pathname === "/v2/userinfo") return reply({ sub: "member", name: "Verified LinkedIn" });
  if (url.pathname === "/v2/ugcPosts") {
    linkedinWrites++;
    return new Response(null, { status: 201, headers: { "x-restli-id": `urn:li:share:confirmed${linkedinWrites}` } });
  }
  if (url.pathname === "/v2/assets" && options.method === "POST") {
    linkedinRecipe = body.registerUploadRequest.recipes[0];
    return reply({ value: { asset: "urn:li:digitalmediaAsset:asset123", uploadMechanism: { "com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest": { uploadUrl: "https://www.linkedin.com/dms-uploads/isolated" } } } });
  }
  if (url.pathname === "/dms-uploads/isolated") return new Response(null, { status: 201 });
  if (url.pathname === "/v2/assets/asset123") return reply({ status: "ALLOWED", recipes: [{ recipe: linkedinRecipe, status: "AVAILABLE" }] });
  if (url.pathname === "/rest/posts") return new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:confirmed" } });
  if (url.pathname === "/2/users/me") return reply({ data: { id: "x-user", name: "Verified X", username: "verified-x" } });
  if (url.pathname === "/2/tweets") {
    if (body.text.includes("Ambiguous")) { uncertainWrites++; throw new Error("connection interrupted after remote acceptance"); }
    xWrites++;
    return reply({ data: { id: `confirmed-x-${xWrites}` } }, 201);
  }
  if (url.hostname === "graph.facebook.com" && url.pathname.endsWith("/me")) return reply({ id: "facebook-page", name: "Verified Page", category: "Business" });
  if (url.hostname === "graph.facebook.com" && url.pathname.endsWith("/feed")) return rejectFacebookPost ? reply({ error: "rejected" }, 400) : reply({ id: "confirmed-facebook-post" });
  if (url.hostname === "graph.facebook.com" && url.pathname.endsWith("/photos")) { facebookImageWrites++; return reply({ id: "confirmed-facebook-photo" }); }
  if ((options.method ?? "GET") === "GET" && /[?&]fields=(permalink|link|permalink_url),/.test(decodeURIComponent(url.search))) {
    linkReads++;
    const id = url.pathname.split("/").at(-1);
    if (url.hostname === "graph.facebook.com" && id.includes("facebook")) return reply({ link: `https://www.facebook.com/photo/?fbid=${id}`, created_time: "2026-01-02T03:04:05+0000" });
    return reply({ permalink: url.hostname === "graph.threads.com" ? `https://www.threads.com/@verified/post/${id}` : `https://www.instagram.com/p/${id}/`, timestamp: "2026-01-02T03:04:05+0000" });
  }
  if (url.hostname === "graph.facebook.com" && url.pathname.endsWith("/instagram-user/media")) return reply({ id: "unified-instagram-container" });
  if (url.hostname === "graph.facebook.com" && url.pathname.endsWith("/unified-instagram-container")) return reply({ status_code: instagramStatus });
  if (url.hostname === "graph.facebook.com" && url.pathname.endsWith("/instagram-user/media_publish")) { instagramPublishes++; return reply({ id: "confirmed-unified-instagram-post" }); }
  if (url.hostname === "graph.instagram.com" && url.pathname.endsWith("/me")) return reply({ user_id: "instagram-user", username: "verified-ig" });
  if (url.hostname === "graph.instagram.com" && url.pathname.endsWith("/media")) {
    const signed = new URL(body.image_url);
    assert.equal(signed.searchParams.get("format"), "jpeg");
    assert.ok(verifyPublishingMedia(Number(signed.pathname.split("/")[3]), Number(signed.searchParams.get("expires")), signed.searchParams.get("signature"), "jpeg"));
    return reply({ id: "instagram-container" });
  }
  if (url.hostname === "graph.instagram.com" && url.pathname.endsWith("/instagram-container")) return reply({ status_code: "FINISHED" });
  if (url.hostname === "graph.instagram.com" && url.pathname.endsWith("/media_publish")) return reply({ id: "confirmed-instagram-post" });
  if (url.hostname === "graph.threads.com" && url.pathname.endsWith("/me")) return reply({ id: "threads-user", username: "verified-threads" });
  if (url.hostname === "graph.threads.com" && url.pathname.endsWith("/threads_publishing_limit")) return reply({ data: [{ quota_usage: 0, config: { quota_total: 250, quota_duration: 86400 } }] });
  if (url.hostname === "graph.threads.com" && url.pathname.endsWith("/threads")) return reply({ id: "threads-container" });
  if (url.hostname === "graph.threads.com" && url.pathname.endsWith("/threads-container")) return reply({ status: "FINISHED" });
  if (url.hostname === "graph.threads.com" && url.pathname.endsWith("/threads_publish")) return reply({ id: "confirmed-threads-post" });
  if (url.pathname === "/v5/user_account") return reply({ username: "verified-pinterest" });
  if (url.pathname === "/v5/boards/customer-board") return reply({ id: "customer-board" });
  if (url.pathname === "/v5/pins") { assert.equal(body.board_id, "customer-board"); return reply({ id: "confirmed-pinterest-post" }); }
  if (url.pathname === "/youtube/v3/channels") return reply({ items: [{ id: "youtube-channel", snippet: { title: "Verified YouTube" } }] });
  if (url.pathname === "/upload/youtube/v3/videos" && options.method === "POST") {
    assert.equal(body.status.selfDeclaredMadeForKids, true, "Use the customer's audience declaration");
    youtubeUploads++;
    return new Response(null, { status: 200, headers: { location: "https://www.googleapis.com/upload/customer-session" } });
  }
  if (url.pathname === "/upload/customer-session") return reply({ id: "confirmed-youtube-video" }, 201);
  if (url.pathname === "/youtube/v3/videos") return rejectYouTubeStatus ? reply({ error: "expired token" }, 401) : transientYouTubeStatus ? reply({ error: "unavailable" }, 503) : reply({ items: [{ id: "confirmed-youtube-video", status: { uploadStatus: "processed", privacyStatus: "private" }, processingDetails: { processingStatus: "succeeded" } }] });
  if (url.pathname === "/v2/user/info/") return reply({ data: { user: { open_id: "tiktok-user", display_name: "Verified TikTok" } }, error: { code: "ok" } });
  if (url.pathname === "/v2/post/publish/creator_info/query/") return reply({ data: { creator_username: "verified-tiktok", creator_nickname: "Verified TikTok", privacy_level_options: ["SELF_ONLY"], comment_disabled: true, duet_disabled: true, stitch_disabled: true, max_video_post_duration_sec: 300 }, error: { code: "ok" } });
  if (url.pathname === "/v2/post/publish/video/init/") {
    assert.equal(body.post_info.privacy_level, "SELF_ONLY");
    // Videos are uploaded directly: pulling from a URL requires the domain to be verified with TikTok.
    assert.equal(body.source_info.source, "FILE_UPLOAD");
    assert.equal(body.source_info.video_url, undefined);
    assert.ok(body.source_info.video_size > 0);
    assert.deepEqual([body.source_info.chunk_size, body.source_info.total_chunk_count], [body.source_info.video_size, 1], "a small video is one whole chunk");
    tiktokVideoSize = body.source_info.video_size;
    assert.equal(body.post_info.is_aigc, expectedTikTokAi);
    return reply({ data: { publish_id: "tiktok-operation", upload_url: "https://open-upload.tiktokapis.com/customer-upload" }, error: { code: "ok" } });
  }
  if (url.hostname === "open-upload.tiktokapis.com") {
    assert.equal(options.method, "PUT");
    assert.equal(options.headers["Content-Range"], `bytes 0-${tiktokVideoSize - 1}/${tiktokVideoSize}`);
    assert.equal(options.body.byteLength, tiktokVideoSize, "the whole video is sent");
    tiktokUploads++;
    return new Response(null, { status: 201 });
  }
  if (url.pathname === "/v2/post/publish/status/fetch/") return reply({ data: { status: "PUBLISH_COMPLETE", publicaly_available_post_id: [] }, error: { code: "ok" } });
  throw new Error(`Unexpected external request: ${url.origin}${url.pathname}`);
};
async function socialRequest(body) {
  const response = await social(new Request("https://publishing.example.test/api/social", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  return { status: response.status, body: await response.json() };
}
async function duePost(brandId, platform, title, mediaIds = []) {
  const scheduledAt = new Date(Date.now() - 60000);
  const [post] = await db.insert(schema.posts, { workspaceId: workspace.id, brandId, title, baseContent: title, platforms: [platform], status: "scheduled", scheduledAt, requiresApproval: false, notifyOnPublish: false, mediaIds });
  if (platform === "tiktok") {
    const [account] = await db.find(schema.socialAccounts, { workspaceId: workspace.id, brandId, platform });
    const assets = await db.find(schema.mediaAssets, { workspaceId: workspace.id, id: { $in: mediaIds } });
    const creatorProof = issueTikTokCreatorProof({ workspaceId: workspace.id, brandId, userId: user.id, accountId: account.id, externalAccountId: "tiktok-user", mode: "direct", creatorUsername: "verified-tiktok", creatorNickname: "Verified TikTok", privacyLevelOptions: ["SELF_ONLY"], commentDisabled: true, duetDisabled: true, stitchDisabled: true, maxVideoPostDurationSec: 300, duration: 2 }, mediaIds, assets);
    const tiktokOptions = validateTikTokConsent(post, { id: account.id, externalAccountId: "tiktok-user" }, assets, user.id, { mode: "direct", accountId: account.id, privacyLevel: "SELF_ONLY", allowComment: false, allowDuet: false, allowStitch: false, brandOrganic: false, brandContent: false, aiGenerated: assets.some(asset => !!asset.generationStartedAt), consent: true, creatorProof });
    await db.update(schema.posts, { id: post.id }, { tiktokOptions });
  }
  const [job] = await db.insert(schema.publishingJobs, { workspaceId: workspace.id, postId: post.id, platform, scheduledFor: scheduledAt, idempotencyKey: crypto.randomUUID() });
  return { post, job };
}
try {
  validateRuntimeConfig({ NODE_ENV: "production", MONGODB_URI: process.env.MONGODB_URI, MONGODB_DB: process.env.MONGODB_DB, ENCRYPTION_SECRET: process.env.ENCRYPTION_SECRET, WORKER_SECRET: process.env.WORKER_SECRET, APP_URL: process.env.APP_URL, MEDIA_STORAGE_DIR: process.env.MEDIA_STORAGE_DIR });
  assert.throws(() => validateRuntimeConfig({}), /MONGODB_URI/);
  assert.throws(() => validateRuntimeConfig({ ...process.env, APP_URL: "http://public.example.test", NODE_ENV: "production" }), /HTTPS/);
  [user] = await db.insert(schema.users, { email: "social-provider@example.test", name: "Social Test", passwordHash: "test" });
  [workspace] = await db.insert(schema.workspaces, { ownerId: user.id, name: "Social Test", slug: crypto.randomUUID(), planSlug: "agency", aiBillingMode: "managed", aiCreditsBalance: 100 });
  const { setTestSubscription } = await import("./fixtures/subscription.mjs");
  await setTestSubscription(workspace.id);
  const [brand] = await db.insert(schema.brands, { workspaceId: workspace.id, name: "Social Test" });
  globalThis.postifTestAuth = { user, workspace, activeBrand: brand, memberRole: "owner" };
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1sAAAAASUVORK5CYII=", "base64");
  if (s3Mock) {
    const { POST: upload } = await import("../src/app/api/media/upload/route.ts");
    const { GET: content } = await import("../src/app/api/media/[id]/content/route.ts");
    const { POST: mediaAction } = await import("../src/app/api/media/route.ts");
    const action = assetId => mediaAction(new Request("https://publishing.example.test/api/media", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "delete", assetId }) }));
    const uploaded = await upload(new Request("https://publishing.example.test/api/media/upload", { method: "POST", headers: { "X-File-Name": "s3-test.png", "Content-Type": "text/html" }, body: png }));
    assert.equal(uploaded.status, 200);
    const uploadedId = (await uploaded.json()).asset.id;
    const [persisted] = await db.find(schema.mediaAssets, { id: uploadedId });
    assert.equal(persisted.storageProvider, "s3");
    assert.equal(persisted.byteSize, png.length);
    assert.equal(persisted.mimeType, "image/png", "Never trust the client's declared MIME type");
    const response = await content(new Request("https://publishing.example.test/api/media/content"), { params: Promise.resolve({ id: String(uploadedId) }) });
    assert.equal(response.status, 307);
    assert.ok(response.headers.get("location").includes("X-Amz-Expires=300"));
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const callsBeforeDenied = s3Mock.calls.length;
    globalThis.postifTestAuth.workspace = { ...workspace, id: workspace.id + 1000000 };
    assert.equal((await content(new Request("https://publishing.example.test"), { params: Promise.resolve({ id: String(uploadedId) }) })).status, 404);
    assert.equal((await action(uploadedId)).status, 404);
    assert.equal(s3Mock.calls.length, callsBeforeDenied, "Cross-tenant requests must not reach S3 or sign URLs");
    globalThis.postifTestAuth.workspace = workspace;
    globalThis.postifTestAuth.memberRole = "viewer";
    assert.equal((await action(uploadedId)).status, 403);
    globalThis.postifTestAuth.memberRole = "owner";
    const [attached] = await db.insert(schema.posts, { workspaceId: workspace.id, brandId: brand.id, title: "Keep attached S3 object", baseContent: "Attachment deletion protection", mediaIds: [uploadedId] });
    assert.equal((await action(uploadedId)).status, 409);
    await db.remove(schema.posts, { id: attached.id });
    s3Mock.failS3("DeleteObjectCommand");
    assert.equal((await action(uploadedId)).status, 503);
    assert.equal((await db.find(schema.mediaAssets, { id: uploadedId }))[0].generationStatus, "deleting");
    s3Mock.failS3(undefined);
    assert.equal((await action(uploadedId)).status, 200);
    assert.equal((await db.find(schema.mediaAssets, { id: uploadedId })).length, 0);
    assert.equal(s3Mock.objects.size, 0);
    const originalTransaction = db.transaction;
    db.transaction = async function (callback) {
      return originalTransaction.call(this, async tx => {
        const originalInsert = tx.insert;
        tx.insert = async function (model, ...args) {
          if (model === schema.mediaAssets) throw new Error("Isolated persistence failure");
          return originalInsert.call(this, model, ...args);
        };
        return callback(tx);
      });
    };
    try {
      assert.equal((await upload(new Request("https://publishing.example.test/api/media/upload", { method: "POST", body: png }))).status, 500);
      assert.equal(s3Mock.objects.size, 0, "A failed database write must clean up the uploaded S3 object");
    } finally { db.transaction = originalTransaction; }
    console.log("Mocked S3 API checks passed: upload metadata, MIME sniffing, private download redirect, tenant/role isolation, attached-object protection, retryable deletion, and database failure cleanup.");
  }
  const storedImage = await storeMedia(png, workspace.id); storedFiles.push(storedImage);
  const storedVideo = await storeMedia(Buffer.from("000000186674797069736f6d0000000069736f6d", "hex"), workspace.id); storedFiles.push(storedVideo);
  const fixtureDirectory = await mkdtemp(path.join(tmpdir(), "postif-tiktok-social-test-"));
  const fixturePath = path.join(fixtureDirectory, "video.mp4");
  let storedTikTok;
  try {
    execFileSync(resolveFfmpegPath(), ["-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=32x32:r=10", "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p", fixturePath], { timeout: 15000 });
    storedTikTok = await storeMedia(await readFile(fixturePath), workspace.id);
    storedFiles.push(storedTikTok);
  } finally { await rm(fixturePath, { force: true }); await rmdir(fixtureDirectory); }
  const [image] = await db.insert(schema.mediaAssets, { workspaceId: workspace.id, brandId: brand.id, title: "Image", url: "", ...storedImage });
  const [video] = await db.insert(schema.mediaAssets, { workspaceId: workspace.id, brandId: brand.id, title: "Video", url: "", ...storedVideo });
  const [tiktokVideo] = await db.insert(schema.mediaAssets, { workspaceId: workspace.id, brandId: brand.id, title: "TikTok video", url: "", ...storedTikTok });
  // The signed delivery route (used for TikTok photos) serves stored media without redirects.
  const signedSource = new URL(tiktokMediaUrl(workspace.id, tiktokVideo.id));
  assert.ok(verifyTikTokMedia(workspace.id, tiktokVideo.id, Number(signedSource.searchParams.get("expires")), signedSource.searchParams.get("signature")));
  const delivered = await tiktokMediaDownload(new Request(signedSource), { params: Promise.resolve({ id: String(tiktokVideo.id) }) });
  assert.equal(delivered.status, 200);
  assert.equal(delivered.headers.get("location"), null);
  assert.equal(delivered.headers.get("content-type"), "video/mp4");
  assert.ok((await delivered.arrayBuffer()).byteLength > 0);
  const downloadUrl = new URL(publishingMediaUrl(image.id, "jpeg"));
  const download = await mediaDownload(new Request(downloadUrl), { params: Promise.resolve({ id: String(image.id) }) });
  assert.equal(download.status, 200); assert.equal(download.headers.get("Content-Type"), "image/jpeg");
  assert.equal(Buffer.from(await download.arrayBuffer()).subarray(0, 2).toString("hex"), "ffd8");
  assert.equal(verifyPublishingMedia(image.id + 1, Number(downloadUrl.searchParams.get("expires")), downloadUrl.searchParams.get("signature"), "jpeg"), false);
  assert.equal(verifyPublishingMedia(image.id, Number(downloadUrl.searchParams.get("expires")), downloadUrl.searchParams.get("signature"), "original"), false);
  const platforms = ["linkedin", "x", "facebook", "instagram", "threads", "pinterest", "youtube", "tiktok"];
  const accountIds = {};
  for (const platform of platforms) {
    const accessToken = `isolated-${platform}-customer-access-token`;
    const result = await socialRequest({ action: "connect", platform, credentials: { accessToken, ...(platform === "linkedin" ? { apiVersion: "202610" } : {}), ...(platform === "pinterest" ? { boardId: "customer-board" } : {}), ...(platform === "youtube" ? { privacyLevel: "private", madeForKids: true } : {}), ...(platform === "tiktok" ? { privacyLevel: "SELF_ONLY", aiGenerated: false } : {}) } });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.ok(!JSON.stringify(result.body).includes(accessToken));
    const account = result.body.account;
    accountIds[platform] = account.id;
    const [credential] = await db.find(schema.socialCredentials, { socialAccountId: account.id });
    assert.ok(!credential.encryptedCredentials.includes(accessToken));
    assert.equal(JSON.parse(decryptSecret(credential.encryptedCredentials)).accessToken, accessToken);
    assert.equal(account.followersCount, 0);
    assert.deepEqual(account.permissions, [], "Read-only identity checks must not invent granted permissions");
    if (platform === "tiktok") {
      const verifiedCredentials = { ...JSON.parse(decryptSecret(credential.encryptedCredentials)), grantedScopes: ["user.info.basic", "video.publish"] };
      await db.update(schema.socialCredentials, { socialAccountId: account.id }, { encryptedCredentials: encryptSecret(JSON.stringify(verifiedCredentials)) });
    }
    const { post, job } = await duePost(brand.id, platform, `Verified ${platform} post`, ["instagram", "pinterest"].includes(platform) ? [image.id] : platform === "tiktok" ? [tiktokVideo.id] : platform === "youtube" ? [video.id] : []);
    await Promise.all([processDuePosts(workspace.id), processDuePosts(workspace.id)]);
    let [persisted] = await db.find(schema.publishingJobs, { id: job.id });
    if (persisted.status === "processing") {
      assert.equal((await db.find(schema.posts, { id: post.id }))[0].publishedAt, null);
      assert.ok(persisted.encryptedProviderState && !persisted.encryptedProviderState.includes("uploadUrl"));
      await db.update(schema.publishingJobs, { id: job.id }, { nextCheckAt: new Date(0) });
      await processDuePosts(workspace.id);
      [persisted] = await db.find(schema.publishingJobs, { id: job.id });
    }
    assert.equal(persisted.status, "completed", `${platform}: ${persisted.errorMessage}`);
    if (platform === "tiktok") assert.equal(persisted.externalPostId, null);
    else assert.ok(persisted.externalPostId);
    assert.equal((await db.find(schema.posts, { id: post.id }))[0].status, "published");
  }
  assert.equal(xWrites, 1, "Concurrent workers must not create duplicate posts");
  assert.equal((await db.find(schema.workspaces, { id: workspace.id }))[0].postsPublishedThisMonth, 8);
  for (const asset of [image, video]) {
    const writesBefore = linkedinWrites;
    const { post, job } = await duePost(brand.id, "linkedin", "LinkedIn media", [asset.id]);
    await Promise.all([processDuePosts(workspace.id), processDuePosts(workspace.id)]);
    let [persisted] = await db.find(schema.publishingJobs, { id: job.id });
    if (persisted.status === "processing") {
      assert.equal(linkedinWrites, writesBefore, "Video must not publish before asset processing");
      await db.update(schema.publishingJobs, { id: job.id }, { nextCheckAt: new Date(0) });
      await Promise.all([processDuePosts(workspace.id), processDuePosts(workspace.id)]);
      [persisted] = await db.find(schema.publishingJobs, { id: job.id });
    }
    assert.equal(persisted.status, "completed", persisted.errorMessage);
    assert.equal(linkedinWrites, writesBefore + 1, "Concurrent workers publish the LinkedIn post once");
    const { publishingReservations } = await import("../src/db/entitlement-schema.ts");
    assert.equal((await db.find(publishingReservations, { workspaceId: workspace.id, postId: post.id }))[0].status, "consumed");
  }
  const postRequest = body => postsAction(new Request("https://publishing.example.test/api/posts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  const jobRequest = body => jobsAction(new Request("https://publishing.example.test/api/jobs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  const immediateInput = { action: "create", title: "Immediate Facebook", baseContent: "Immediate Facebook", platforms: ["facebook"], requiresApproval: false, notifyOnPublish: false, status: "published" };
  const [beforeImmediate, beforeLinkReads] = [providerCalls, linkReads];
  const immediateResponse = await postRequest(immediateInput);
  const immediate = await immediateResponse.json();
  assert.equal(immediateResponse.status, 200);
  assert.equal(immediate.post.status, "published");
  assert.equal(immediate.publishing[0].status, "completed");
  assert.equal(linkReads, beforeLinkReads + 1);
  assert.equal(providerCalls, beforeImmediate + 2, "The request sends directly without a worker, then reads the link once");
  assert.equal(immediate.publishing[0].permalink, "https://www.facebook.com/photo/?fbid=confirmed-facebook-post");
  const beforeReviewOverride = providerCalls;
  const reviewOverride = await (await postRequest({ ...immediateInput, requiresApproval: true })).json();
  assert.equal(reviewOverride.post.status, "published", "Explicit Publish Now bypasses review workflow");
  assert.equal(reviewOverride.publishing[0].status, "completed");
  assert.equal(providerCalls, beforeReviewOverride + 2);
  const future = await (await postRequest({ ...immediateInput, status: "scheduled", scheduledAt: nextScheduleSlot(new Date(Date.now() + 86400000), "UTC").toISOString() })).json();
  assert.equal(future.post.status, "scheduled");
  assert.equal((await db.find(schema.publishingJobs, { postId: future.post.id }))[0].status, "queued");
  const [unconnectedImmediateBrand] = await db.insert(schema.brands, { workspaceId: workspace.id, name: "No connection" });
  const beforeBlocked = providerCalls;
  const noAccount = await (await postRequest({ ...immediateInput, brandId: unconnectedImmediateBrand.id })).json();
  assert.equal(noAccount.post.status, "failed");
  assert.equal(noAccount.publishing[0].status, "blocked");
  assert.equal(providerCalls, beforeBlocked, "An account on another brand is not authorized");
  rejectFacebookPost = true;
  const failedImmediate = await (await postRequest({ ...immediateInput, title: "Retry definite rejection" })).json();
  assert.equal(failedImmediate.post.status, "failed");
  const [failedJob] = await db.find(schema.publishingJobs, { postId: failedImmediate.post.id });
  assert.equal(failedJob.status, "failed");
  rejectFacebookPost = false;
  await jobRequest({ action: "retry", jobId: failedJob.id });
  assert.equal((await db.find(schema.posts, { id: failedImmediate.post.id }))[0].status, "published", "Explicit retry of a definite failure sends without the worker");
  rejectFacebookPost = true;
  const partialFailure = await (await postRequest({ ...immediateInput, title: "Mixed success and failure", platforms: ["facebook", "x"] })).json();
  rejectFacebookPost = false;
  assert.deepEqual(partialFailure.publishing.map(job => job.status), ["failed", "completed"]);
  assert.equal(partialFailure.post.status, "failed", "A completed channel must not leave the failed post stuck in publishing");
  const mixedFailureJobs = await db.find(schema.publishingJobs, { postId: partialFailure.post.id });
  assert.equal(mixedFailureJobs.find(job => job.status === "failed").errorMessage !== null, true);
  const [mixedFailedJob] = mixedFailureJobs.filter(job => job.status === "failed");
  await jobRequest({ action: "retry", jobId: mixedFailedJob.id });
  assert.equal((await db.find(schema.posts, { id: partialFailure.post.id }))[0].status, "published", "A failed channel can be retried after another channel succeeded");
  const context = { workspaceId: workspace.id, userId: user.id, email: user.email, role: "owner", brandId: brand.id };
  const concurrent = await savePost(context, { ...immediateInput, title: "Concurrent immediate", baseContent: "Concurrent immediate", platforms: ["x"] });
  const beforeX = xWrites;
  await Promise.all([processImmediatePost(workspace.id, concurrent.id), processImmediatePost(workspace.id, concurrent.id), processDuePosts(workspace.id)]);
  assert.equal(xWrites, beforeX + 1, "Concurrent immediate requests and scheduled worker must send once");
  assert.equal((await db.find(schema.posts, { id: concurrent.id }))[0].status, "published");
  const asyncResult = await (await postRequest({ ...immediateInput, title: "Async immediate", platforms: ["threads"] })).json();
  assert.equal(asyncResult.post.status, "publishing");
  assert.equal(asyncResult.publishing[0].status, "processing");
  const [asyncJob] = await db.find(schema.publishingJobs, { postId: asyncResult.post.id });
  globalThis.postifTestAuth.workspace = { ...workspace, id: workspace.id + 1000000 };
  assert.equal((await jobRequest({ action: "check_immediate", jobId: asyncJob.id })).status, 404);
  globalThis.postifTestAuth.workspace = workspace;
  globalThis.postifTestAuth.memberRole = "viewer";
  assert.equal((await jobRequest({ action: "check_immediate", jobId: asyncJob.id })).status, 403);
  globalThis.postifTestAuth.memberRole = "editor";
  assert.equal((await jobRequest({ action: "check_immediate", jobId: asyncJob.id })).status, 200);
  globalThis.postifTestAuth.memberRole = "owner";
  await db.update(schema.publishingJobs, { id: asyncJob.id }, { nextCheckAt: new Date(0) });
  const beforeSweep = providerCalls;
  await processDuePosts(workspace.id);
  assert.equal(providerCalls, beforeSweep, "Scheduled worker must not poll immediate operations");
  assert.equal((await db.find(schema.publishingJobs, { id: asyncJob.id }))[0].status, "processing");
  assert.equal((await jobRequest({ action: "check_immediate", jobId: asyncJob.id })).status, 200);
  assert.equal((await db.find(schema.posts, { id: asyncResult.post.id }))[0].status, "published");
  const multi = await (await postRequest({ ...immediateInput, title: "Mixed immediate", platforms: ["facebook", "threads"] })).json();
  assert.equal(multi.post.status, "publishing");
  assert.deepEqual(multi.publishing.map(job => job.status), ["completed", "processing"]);
  const [multiPending] = await db.find(schema.publishingJobs, { postId: multi.post.id, status: "processing" });
  await db.update(schema.publishingJobs, { id: multiPending.id }, { nextCheckAt: new Date(0) });
  await jobRequest({ action: "check_immediate", jobId: multiPending.id });
  assert.equal((await db.find(schema.posts, { id: multi.post.id }))[0].status, "published");
  const [instagramCredential] = await db.find(schema.socialCredentials, { socialAccountId: accountIds.instagram });
  const instagramCredentials = JSON.parse(decryptSecret(instagramCredential.encryptedCredentials));
  await db.update(schema.socialCredentials, { socialAccountId: instagramCredential.socialAccountId }, { encryptedCredentials: encryptSecret(JSON.stringify({ ...instagramCredentials, instagramLogin: "unified" })) });
  const mixedImages = await (await postRequest({ ...immediateInput, title: "Mixed Instagram immediate", platforms: ["facebook", "instagram"], mediaIds: [image.id] })).json();
  const instagramJob = mixedImages.publishing.find(job => job.platform === "instagram");
  assert.equal(mixedImages.publishing.find(job => job.platform === "facebook").status, "completed");
  assert.equal(instagramJob.status, "processing");
  assert.ok(Number.isSafeInteger(instagramJob.id), "Clients need the job ID to resume the existing container");
  const writesBeforeResume = facebookImageWrites;
  const publishesBeforeResume = instagramPublishes;
  instagramStatus = "FINISHED";
  await db.update(schema.publishingJobs, { id: instagramJob.id }, { nextCheckAt: new Date(0) });
  const checks = await Promise.all([jobRequest({ action: "check_immediate", jobId: instagramJob.id }), jobRequest({ action: "check_immediate", jobId: instagramJob.id })]);
  assert.ok(checks.every(response => response.status === 200));
  assert.equal(facebookImageWrites, writesBeforeResume, "Continuing Instagram must not resend Facebook");
  assert.equal(instagramPublishes, publishesBeforeResume + 1, "Concurrent checks must publish the Instagram container once");
  assert.equal((await db.find(schema.posts, { id: mixedImages.post.id }))[0].status, "published");
  const beforeImmediateInstagram = instagramPublishes;
  const readyImages = await (await postRequest({ ...immediateInput, title: "Ready Instagram immediate", platforms: ["facebook", "instagram"], mediaIds: [image.id] })).json();
  assert.equal(readyImages.post.status, "published", "A ready Instagram container must publish within the original request");
  assert.equal(readyImages.publishing.find(job => job.platform === "instagram").status, "completed");
  assert.equal(instagramPublishes, beforeImmediateInstagram + 1);
  instagramStatus = "IN_PROGRESS";
  await db.update(schema.socialCredentials, { socialAccountId: instagramCredential.socialAccountId }, { encryptedCredentials: instagramCredential.encryptedCredentials });
  const uploaded = await (await postRequest({ ...immediateInput, title: "Immediate video", platforms: ["youtube"], mediaIds: [video.id] })).json();
  assert.equal(uploaded.publishing[0].status, "processing", uploaded.publishing[0].errorMessage);
  const [uploadedJob] = await db.find(schema.publishingJobs, { postId: uploaded.post.id });
  const uploadsAfterSend = youtubeUploads;
  await db.update(schema.publishingJobs, { id: uploadedJob.id }, { nextCheckAt: new Date(0) });
  transientYouTubeStatus = true;
  await jobRequest({ action: "check_immediate", jobId: uploadedJob.id });
  const [pendingVideo] = await db.find(schema.publishingJobs, { id: uploadedJob.id });
  assert.equal(pendingVideo.status, "processing");
  assert.ok(pendingVideo.encryptedProviderState, "Transient polling errors must retain the upload checkpoint");
  transientYouTubeStatus = false;
  await db.update(schema.publishingJobs, { id: uploadedJob.id }, { nextCheckAt: new Date(0) });
  await jobRequest({ action: "check_immediate", jobId: uploadedJob.id });
  assert.equal((await db.find(schema.posts, { id: uploaded.post.id }))[0].status, "published");
  assert.equal(youtubeUploads, uploadsAfterSend, "Manual checks must not upload again");
  const uncertain = await (await postRequest({ ...immediateInput, title: "Ambiguous acceptance", baseContent: "Ambiguous acceptance", platforms: ["x"] })).json();
  assert.equal(uncertain.publishing[0].status, "uncertain");
  const [uncertainJob] = await db.find(schema.publishingJobs, { postId: uncertain.post.id });
  const callsAfterUncertain = uncertainWrites;
  await jobRequest({ action: "check_immediate", jobId: uncertainJob.id });
  await processDuePosts(workspace.id);
  assert.equal(uncertainWrites, callsAfterUncertain, "Uncertain sends must never be resubmitted");
  assert.equal((await socialRequest({ action: "connect", platform: "youtube", credentials: { accessToken: "missing-declaration-token", privacyLevel: "private" } })).status, 400);
  const unavailableConnection = await duePost(brand.id, "instagram", "Disconnect while processing", [image.id]);
  await processDuePosts(workspace.id);
  assert.equal((await socialRequest({ action: "disconnect", accountId: accountIds.instagram })).status, 200);
  await db.update(schema.publishingJobs, { id: unavailableConnection.job.id }, { nextCheckAt: new Date(0) });
  await processDuePosts(workspace.id);
  assert.equal((await db.find(schema.publishingJobs, { id: unavailableConnection.job.id }))[0].status, "uncertain");
  assert.equal((await db.find(schema.posts, { id: unavailableConnection.post.id }))[0].status, "publishing");
  const unauthorizedPoll = await duePost(brand.id, "youtube", "Credential failure after upload", [video.id]);
  await processDuePosts(workspace.id);
  const publicJobs = await (await jobsResponse()).json();
  assert.ok(publicJobs.jobs.every(job => !Object.hasOwn(job, "encryptedProviderState")));
  rejectYouTubeStatus = true;
  await db.update(schema.publishingJobs, { id: unauthorizedPoll.job.id }, { nextCheckAt: new Date(0) });
  await processDuePosts(workspace.id);
  assert.equal((await db.find(schema.publishingJobs, { id: unauthorizedPoll.job.id }))[0].status, "uncertain");
  assert.equal((await db.find(schema.posts, { id: unauthorizedPoll.post.id }))[0].status, "publishing");
  const previousUploads = youtubeUploads;
  await processDuePosts(workspace.id);
  assert.equal(youtubeUploads, previousUploads, "Losing polling access must not permit uploading the same video again");
  rejectYouTubeStatus = false;
  expectedTikTokAi = true;
  const [generatedVideo] = await db.insert(schema.mediaAssets, { workspaceId: workspace.id, brandId: brand.id, title: "Generated video", url: "", ...storedTikTok, generationStartedAt: new Date() });
  const generatedTikTok = await duePost(brand.id, "tiktok", "Generated media declaration", [generatedVideo.id]);
  await processDuePosts(workspace.id);
  await db.update(schema.publishingJobs, { id: generatedTikTok.job.id }, { nextCheckAt: new Date(0) });
  await processDuePosts(workspace.id);
  assert.equal((await db.find(schema.publishingJobs, { id: generatedTikTok.job.id }))[0].status, "completed");
  assert.ok(tiktokUploads >= 2, "each TikTok video was uploaded directly");
  expectedTikTokAi = false;
  const [secondTikTok] = await db.insert(schema.socialAccounts, { workspaceId: workspace.id, brandId: brand.id, platform: "tiktok", accountName: "Second TikTok", handle: "@second", status: "connected" });
  const [firstTikTokCredential] = await db.find(schema.socialCredentials, { workspaceId: workspace.id, socialAccountId: accountIds.tiktok });
  await db.insert(schema.socialCredentials, { workspaceId: workspace.id, socialAccountId: secondTikTok.id, encryptedCredentials: firstTikTokCredential.encryptedCredentials, expiresAt: null });
  const selectedPost = await duePost(brand.id, "tiktok", "Selected TikTok account", [tiktokVideo.id]);
  const proof = issueTikTokCreatorProof({ workspaceId: workspace.id, brandId: brand.id, userId: user.id, accountId: secondTikTok.id, externalAccountId: "tiktok-user", mode: "direct", creatorUsername: "verified-tiktok", creatorNickname: "Verified TikTok", privacyLevelOptions: ["SELF_ONLY"], commentDisabled: true, duetDisabled: true, stitchDisabled: true, maxVideoPostDurationSec: 300, duration: 2 }, [tiktokVideo.id], [tiktokVideo]);
  const selectedOptions = validateTikTokConsent(selectedPost.post, { id: secondTikTok.id, externalAccountId: "tiktok-user" }, [tiktokVideo], user.id, { mode: "direct", accountId: secondTikTok.id, privacyLevel: "SELF_ONLY", allowComment: false, allowDuet: false, allowStitch: false, brandOrganic: false, brandContent: false, aiGenerated: false, consent: true, creatorProof: proof });
  await db.update(schema.posts, { id: selectedPost.post.id }, { tiktokOptions: selectedOptions });
  await processDuePosts(workspace.id);
  const [selectedJob] = await db.find(schema.publishingJobs, { id: selectedPost.job.id });
  assert.equal(selectedJob.status, "processing");
  assert.equal(selectedJob.socialAccountId, secondTikTok.id, "Publish using the consented account when multiple accounts match");
  await db.update(schema.publishingJobs, { id: selectedJob.id }, { nextCheckAt: new Date(0) });
  await processDuePosts(workspace.id);
  assert.equal((await db.find(schema.publishingJobs, { id: selectedJob.id }))[0].status, "completed");
  const beforeDenied = providerCalls;
  globalThis.postifTestAuth.memberRole = "viewer";
  assert.equal((await socialRequest({ action: "connect", platform: "x", credentials: { accessToken: "unauthorized-token" } })).status, 403);
  assert.equal(providerCalls, beforeDenied);
  globalThis.postifTestAuth.memberRole = "owner";
  const [other] = await db.insert(schema.workspaces, { ownerId: user.id, name: "Other", slug: crypto.randomUUID() });
  globalThis.postifTestAuth.workspace = other;
  assert.equal((await socialRequest({ action: "refresh", accountId: accountIds.x })).status, 404);
  globalThis.postifTestAuth.workspace = workspace;
  rejectCredentials = true;
  const rejected = await socialRequest({ action: "connect", platform: "x", credentials: { accessToken: "invalid-token-must-not-leak" } });
  assert.equal(rejected.status, 422); assert.ok(!JSON.stringify(rejected.body).includes("invalid-token"));
  rejectCredentials = false;
  const beforeAmbiguous = uncertainWrites;
  const ambiguous = await duePost(brand.id, "x", "Ambiguous acceptance");
  await processDuePosts(workspace.id);
  assert.equal((await db.find(schema.publishingJobs, { id: ambiguous.job.id }))[0].status, "uncertain");
  await processDuePosts(workspace.id);
  assert.equal(uncertainWrites, beforeAmbiguous + 1, "Interrupted publishing must not be blindly repeated");
  const [unconnectedBrand] = await db.insert(schema.brands, { workspaceId: workspace.id, name: "Unconnected brand" });
  const blocked = await duePost(unconnectedBrand.id, "x", "No matching brand account");
  await processDuePosts(workspace.id);
  assert.equal((await db.find(schema.publishingJobs, { id: blocked.job.id }))[0].status, "blocked");
  const balance = (await db.find(schema.workspaces, { id: workspace.id }))[0].aiCreditsBalance;
  const usageBeforeFailure = (await db.find(schema.aiUsageRecords, { workspaceId: workspace.id })).reduce((sum, record) => sum + record.creditsUsed, 0);
  rejectAI = true;
  await assert.rejects(transformPostText({ workspaceId: workspace.id, userId: user.id, text: "Hello, world.", action: "translate", targetLanguage: "Spanish" }), /OpenAI returned HTTP 503/);
  assert.equal((await db.find(schema.workspaces, { id: workspace.id }))[0].aiCreditsBalance, balance, "Failed AI calls must refund reservations instead of returning templates");
  assert.equal((await db.find(schema.aiUsageRecords, { workspaceId: workspace.id })).reduce((sum, record) => sum + record.creditsUsed, 0), usageBeforeFailure);
  rejectAI = false;
  const translated = await transformPostText({ workspaceId: workspace.id, userId: user.id, text: "Hello, world.", action: "translate", targetLanguage: "Spanish" });
  assert.equal(translated.transformedText, "Hola, mundo.");
  assert.equal((await db.find(schema.aiUsageRecords, { workspaceId: workspace.id, executionSource: "openai_live" }))[0].tokensEstimate, 17);
  const weekly = await generateWeeklyPlan({ workspaceId: workspace.id, userId: user.id, brandName: brand.name, description: "", audience: "", contentPillars: ["Customer supplied pillar"], objectives: [], platforms: ["x"], maxPostsPerWeek: 1 });
  assert.equal(weekly.weeklyPlan.length, 1);
  assert.equal(weekly.weeklyPlan[0].status, "planned", "Generation must not invent approvals");
  assert.equal(weekly.meta.executionSource, "openai_live");
  assert.equal((await socialRequest({ action: "disconnect", accountId: accountIds.x })).status, 200);
  assert.equal((await db.find(schema.socialCredentials, { socialAccountId: accountIds.x })).length, 0);
  const encryptionSecret = process.env.ENCRYPTION_SECRET;
  delete process.env.ENCRYPTION_SECRET;
  try { assert.throws(() => encryptSecret("must not use a development fallback"), /ENCRYPTION_SECRET/); }
  finally { process.env.ENCRYPTION_SECRET = encryptionSecret; }
  console.log("Production/social checks passed: all eight provider identity and publishing adapters, encrypted customer credentials, permissions, tenant/brand isolation, asynchronous completion, concurrency, no blind resend, signed media and JPEG conversion, real AI responses/refunds, and production configuration. All provider calls were mocked.");
  completedChecks = true;
} finally {
  globalThis.fetch = originalFetch;
  delete globalThis.postifTestAuth;
  if (workspace) await db.remove(schema.auditLogs, { workspaceId: workspace.id });
  if (user) await db.remove(schema.users, { id: user.id });
  await closeDatabase();
  for (const stored of storedFiles) await deleteMedia({ workspaceId: workspace.id, ...stored });
  if (s3Mock && completedChecks) assert.equal(s3Mock.objects.size, 0, "S3 test objects must be cleaned up");
}
