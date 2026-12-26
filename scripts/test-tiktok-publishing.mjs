import "./register-ts.mjs";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith("/src/lib/social-provider.ts")) {
      if (specifier === "./media-storage") return { shortCircuit: true, url: "data:text/javascript,export class MediaStorageError extends Error {};export async function readMedia(asset){return asset.mimeType==='image/png'?Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1sAAAAASUVORK5CYII=','base64'):Buffer.from('mock media');}" };
      if (specifier === "./tiktok-video-duration") return { shortCircuit: true, url: "data:text/javascript,export async function tiktokVideoDuration(){return 3;}" };
    }
    return next(specifier, context);
  },
});
const { publishToCustomerAccount, tiktokChunks, verifyCustomerConnection, SocialProviderError } = await import("../src/lib/social-provider.ts");
const { issueTikTokCreatorProof, validateTikTokConsent } = await import("../src/lib/tiktok-post-options.ts");
const credentials = { accessToken: "test-access-token" };
const post = { workspaceId: 1, baseContent: "Test", variants: {} };
const originalFetch = globalThis.fetch;
let data;
let httpStatus = 200;
let verifyUploadOnly = false;
let publishRequests;
let creatorCommentDisabled = false;
let interruptInit = false;
globalThis.fetch = async (input, init) => {
  if (verifyUploadOnly) {
    assert.equal(new URL(String(input)).pathname, "/v2/user/info/");
    return Response.json({ error: { code: "ok" }, data: { user: { open_id: "creator", display_name: "Creator" } } });
  }
  if (publishRequests) {
    const url = new URL(String(input));
    if (url.hostname === "open-upload.tiktokapis.com") {
      publishRequests.push({ path: "upload", method: init.method, range: init.headers["Content-Range"], bytes: init.body.byteLength });
      return new Response(null, { status: 201 });
    }
    publishRequests.push({ path: url.pathname, body: JSON.parse(init.body || "{}") });
    if (url.pathname === "/v2/post/publish/creator_info/query/") return Response.json({ error: { code: "ok" }, data: {
      creator_username: "creator", creator_nickname: "Creator", privacy_level_options: ["SELF_ONLY"],
      comment_disabled: creatorCommentDisabled, duet_disabled: false, stitch_disabled: false, max_video_post_duration_sec: 300,
    } });
    if (interruptInit) throw new Error("Connection interrupted after submission");
    return Response.json({ error: { code: "ok" }, data: { publish_id: "new-operation", upload_url: "https://open-upload.tiktokapis.com/video/?upload_id=1" } });
  }
  assert.equal(new URL(String(input)).pathname, "/v2/post/publish/status/fetch/");
  assert.deepEqual(JSON.parse(init.body), { publish_id: "operation" });
  return new Response(`{"error":{"code":"${httpStatus === 429 ? "rate_limit_exceeded" : "ok"}"},"data":${data}}`, { status: httpStatus, headers: { "Content-Type": "application/json" } });
};
const check = async state => {
  const checkpoints = [];
  const result = await publishToCustomerAccount("tiktok", credentials, post, [], async value => checkpoints.push(value), state);
  return { result, checkpoints };
};
const state = { stage: "tiktok-inbox", id: "operation", createdAt: Date.now() };
const video = { id: 8, workspaceId: 1, storageKey: "workspaces/1/video.mp4", generationStatus: "ready", assetType: "video", mimeType: "video/mp4" };
function consentedPost(mode, media = [video], privacyLevel = "SELF_ONLY", baseContent = "Test") {
  const result = { workspaceId: 1, brandId: 1, title: "Test", baseContent, platforms: ["tiktok"], variants: {}, mediaIds: media.map(item => item.id) };
  const creatorProof = issueTikTokCreatorProof({
    workspaceId: 1, brandId: 1, userId: 2, accountId: 7, externalAccountId: "creator", mode,
    creatorUsername: "creator", creatorNickname: "Creator", privacyLevelOptions: [privacyLevel],
    commentDisabled: false, duetDisabled: false, stitchDisabled: false, maxVideoPostDurationSec: 300, duration: 3,
  }, result.mediaIds, media);
  result.tiktokOptions = validateTikTokConsent(result, { id: 7, externalAccountId: "creator" }, media, 2, {
    creatorProof, mode, accountId: 7, privacyLevel: mode === "direct" ? privacyLevel : null,
    allowComment: false, allowDuet: false, allowStitch: false, brandOrganic: false, brandContent: false, aiGenerated: false, consent: true,
  });
  return result;
}
process.env.APP_URL = "https://media.example.test";
process.env.ENCRYPTION_SECRET = "test-tiktok-publishing-secret-at-least-32-characters";

test("TikTok distinguishes inbox delivery from publication and preserves the checkpoint", async () => {
  data = '{"status":"SEND_TO_USER_INBOX"}';
  const { result, checkpoints } = await check(state);
  assert.equal(result.status, "processing");
  assert.equal(result.state.inboxDelivered, true);
  assert.equal(checkpoints[0].inboxDelivered, true);
});

test("TikTok post IDs remain exact and are not replaced with the publish ID", async () => {
  data = '{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":[7123456789012345678]}';
  assert.deepEqual((await check(state)).result, { status: "completed", id: "7123456789012345678", operationId: "operation" });
  data = '{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":[]}';
  assert.deepEqual((await check(state)).result, { status: "completed", id: null, operationId: "operation" });
});

test("A provider-confirmed TikTok failure is terminal rather than an uncertain success", async () => {
  data = '{"status":"FAILED","fail_reason":"video_pull_failed"}';
  await assert.rejects(() => check(state), error => error instanceof SocialProviderError && error.terminal && !error.uncertain && /video_pull_failed/.test(error.message));
});

test("Rate-limited status checks are safely retryable without exposing credentials", async () => {
  data = "{}";
  httpStatus = 429;
  try {
    await assert.rejects(() => check(state), error => error instanceof SocialProviderError && error.status === 429 && !error.uncertain && !error.message.includes(credentials.accessToken));
  } finally { httpStatus = 200; }
});

test("Unknown provider statuses are uncertain rather than reported as success", async () => {
  data = '{"status":"UNRECOGNIZED"}';
  await assert.rejects(() => check(state), error => error instanceof SocialProviderError && error.uncertain);
});

test("Upload-only managed connections can be reverified without direct-post permissions", async () => {
  verifyUploadOnly = true;
  try {
    const result = await verifyCustomerConnection("tiktok", { ...credentials, accountId: "creator", oauthMode: "managed", grantedScopes: ["user.info.basic", "video.upload"] });
    assert.equal(result.id, "creator");
    assert.equal(result.credentials.privacyLevel, undefined);
  } finally { verifyUploadOnly = false; }
});

test("Direct Post rechecks creator choices and uploads the video file itself", async () => {
  const post = consentedPost("direct");
  publishRequests = [];
  const checkpoints = [];
  try {
    const result = await publishToCustomerAccount("tiktok", { ...credentials, accountId: "creator", grantedScopes: ["video.publish"] }, post, [video], async value => checkpoints.push(value), undefined, { id: 7 });
    assert.equal(result.status, "processing");
    assert.equal(result.state.stage, "tiktok-pull");
    assert.equal(checkpoints[0].id, "new-operation");
    assert.deepEqual(publishRequests.map(call => call.path), ["/v2/post/publish/creator_info/query/", "/v2/post/publish/video/init/", "upload"]);
    const { post_info: info, source_info: source } = publishRequests[1].body;
    assert.equal(info.privacy_level, "SELF_ONLY");
    assert.equal(info.disable_comment, true);
    // A URL would have to be on a domain verified with TikTok (url_ownership_unverified otherwise).
    assert.equal(source.source, "FILE_UPLOAD");
    assert.equal(source.video_url, undefined);
    assert.deepEqual([source.chunk_size, source.total_chunk_count], [source.video_size, 1]);
    assert.deepEqual(publishRequests[2], { path: "upload", method: "PUT", range: `bytes 0-${source.video_size - 1}/${source.video_size}`, bytes: source.video_size });
  } finally { publishRequests = undefined; }
});

test("Direct Post sends a video without a caption when the user leaves it blank", async () => {
  const post = consentedPost("direct", [video], "SELF_ONLY", "");
  publishRequests = [];
  try {
    const result = await publishToCustomerAccount("tiktok", { ...credentials, accountId: "creator", grantedScopes: ["video.publish"] }, post, [video], async () => {}, undefined, { id: 7 });
    assert.equal(result.status, "processing");
    const init = publishRequests.find(call => call.path === "/v2/post/publish/video/init/");
    assert.equal(init?.body.post_info.privacy_level, "SELF_ONLY");
    assert.equal(Object.hasOwn(init.body.post_info, "title"), false);
  } finally { publishRequests = undefined; }
});

test("Draft upload sends the file to the inbox and requires a confirmed upload grant", async () => {
  const post = consentedPost("inbox");
  publishRequests = [];
  try {
    await assert.rejects(() => publishToCustomerAccount("tiktok", { ...credentials, accountId: "creator", grantedScopes: ["video.publish"] }, post, [video], async () => {}, undefined, { id: 7 }), /video.upload/);
    assert.equal(publishRequests.length, 0);
    const result = await publishToCustomerAccount("tiktok", { ...credentials, accountId: "creator", grantedScopes: ["video.upload"] }, post, [video], async () => {}, undefined, { id: 7 });
    assert.equal(result.state.stage, "tiktok-inbox");
    assert.equal(publishRequests[0].path, "/v2/post/publish/inbox/video/init/");
    assert.deepEqual(Object.keys(publishRequests[0].body), ["source_info"]);
    assert.equal(publishRequests[0].body.source_info.source, "FILE_UPLOAD");
    assert.equal(publishRequests[1].path, "upload");
  } finally { publishRequests = undefined; }
});

test("Unaudited managed TikTok rejects public Direct Post before provider requests", async () => {
  const post = consentedPost("direct", [video], "PUBLIC_TO_EVERYONE");
  const keys = ["SOCIAL_MANAGED_PROVIDERS", "SOCIAL_OAUTH_PUBLIC_POSTING_PROVIDERS", "TIKTOK_OAUTH_CLIENT_ID", "TIKTOK_OAUTH_CLIENT_SECRET"];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  Object.assign(process.env, { SOCIAL_MANAGED_PROVIDERS: "tiktok", SOCIAL_OAUTH_PUBLIC_POSTING_PROVIDERS: "", TIKTOK_OAUTH_CLIENT_ID: "test-key", TIKTOK_OAUTH_CLIENT_SECRET: "test-secret" });
  publishRequests = [];
  try {
    await assert.rejects(() => publishToCustomerAccount("tiktok", { ...credentials, accountId: "creator", oauthMode: "managed", grantedScopes: ["video.publish"] }, post, [video], async () => {}, undefined, { id: 7 }), /audit approval/);
    assert.equal(publishRequests.length, 0);
  } finally {
    publishRequests = undefined;
    for (const key of keys) if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
  }
});

test("Photo Direct Post and inbox use verified signed URLs for each supported image", async () => {
  const media = [
    { ...video, id: 21, assetType: "image", mimeType: "image/jpeg", storageKey: "workspaces/1/a.jpg" },
    { ...video, id: 22, assetType: "image", mimeType: "image/webp", storageKey: "workspaces/1/b.webp" },
    { ...video, id: 23, assetType: "image", mimeType: "image/png", storageKey: "workspaces/1/generated.png" },
  ];
  for (const mode of ["direct", "inbox"]) {
    const post = consentedPost(mode, media);
    publishRequests = [];
    try {
      const result = await publishToCustomerAccount("tiktok", { ...credentials, accountId: "creator", grantedScopes: [mode === "direct" ? "video.publish" : "video.upload"] }, post, media, async () => {}, undefined, { id: 7 });
      assert.equal(result.state.stage, mode === "direct" ? "tiktok-pull" : "tiktok-inbox");
      const submission = publishRequests.at(-1);
      assert.equal(submission.path, "/v2/post/publish/content/init/");
      assert.equal(submission.body.media_type, "PHOTO");
      assert.equal(submission.body.post_mode, mode === "direct" ? "DIRECT_POST" : "MEDIA_UPLOAD");
      assert.equal(submission.body.source_info.photo_cover_index, 0);
      assert.deepEqual(submission.body.source_info.photo_images.map(url => new URL(url).pathname), ["/api/media/tiktok/21", "/api/media/tiktok/22", "/api/media/tiktok/23"]);
    } finally { publishRequests = undefined; }
  }
});

test("Changed content and wrong account cannot reuse TikTok consent", async () => {
  const post = consentedPost("direct");
  publishRequests = [];
  try {
    await assert.rejects(() => publishToCustomerAccount("tiktok", { ...credentials, accountId: "creator", grantedScopes: ["video.publish"] }, { ...post, baseContent: "Changed" }, [video], async () => {}, undefined, { id: 7 }), /confirm/);
    await assert.rejects(() => publishToCustomerAccount("tiktok", { ...credentials, accountId: "creator", grantedScopes: ["video.publish"] }, post, [video], async () => {}, undefined, { id: 9 }), /confirm/);
    assert.equal(publishRequests.length, 0);
  } finally { publishRequests = undefined; }
});

test("Generated media cannot be directly submitted without an AI disclosure", () => {
  const generated = { ...video, generationStartedAt: new Date() };
  assert.throws(() => consentedPost("direct", [generated]), /AI-generated/);
});

test("An interrupted TikTok init is uncertain and cannot be treated as a failed upload", async () => {
  const post = consentedPost("direct");
  publishRequests = [];
  interruptInit = true;
  const checkpoints = [];
  try {
    await assert.rejects(() => publishToCustomerAccount("tiktok", { ...credentials, accountId: "creator", grantedScopes: ["video.publish"] }, post, [video], async value => checkpoints.push(value), undefined, { id: 7 }), error => error instanceof SocialProviderError && error.uncertain);
    assert.equal(checkpoints.length, 0);
    assert.equal(publishRequests.filter(call => call.path.endsWith("/init/")).length, 1);
  } finally { publishRequests = undefined; interruptInit = false; }
});

test("Creator restrictions changed after consent prevent a Direct Post", async () => {
  const post = consentedPost("direct");
  const input = {
    ...post.tiktokOptions, allowComment: true, creatorProof: issueTikTokCreatorProof({
      workspaceId: 1, brandId: 1, userId: 2, accountId: 7, externalAccountId: "creator", mode: "direct",
      creatorUsername: "creator", creatorNickname: "Creator", privacyLevelOptions: ["SELF_ONLY"],
      commentDisabled: false, duetDisabled: false, stitchDisabled: false, maxVideoPostDurationSec: 300, duration: 3,
    }, post.mediaIds, [video]),
  };
  const { externalAccountId, creatorUsername, creatorNickname, consentedAt, consentedBy, contentFingerprint, ...choices } = input;
  void externalAccountId; void creatorUsername; void creatorNickname; void consentedAt; void consentedBy; void contentFingerprint;
  post.tiktokOptions = validateTikTokConsent(post, { id: 7, externalAccountId: "creator" }, [video], 2, choices);
  publishRequests = [];
  creatorCommentDisabled = true;
  try {
    await assert.rejects(() => publishToCustomerAccount("tiktok", { ...credentials, accountId: "creator", grantedScopes: ["video.publish"] }, post, [video], async () => {}, undefined, { id: 7 }), /settings changed/);
    assert.deepEqual(publishRequests.map(call => call.path), ["/v2/post/publish/creator_info/query/"]);
  } finally { publishRequests = undefined; creatorCommentDisabled = false; }
});

test("TikTok chunk plan: whole uploads up to 64 MB, then 10 MB chunks with the last one taking the rest", () => {
  const MB = 1024 * 1024;
  assert.deepEqual(tiktokChunks(3 * MB), { video_size: 3 * MB, chunk_size: 3 * MB, total_chunk_count: 1 });
  assert.deepEqual(tiktokChunks(64 * MB), { video_size: 64 * MB, chunk_size: 64 * MB, total_chunk_count: 1 });
  assert.deepEqual(tiktokChunks(95 * MB), { video_size: 95 * MB, chunk_size: 10 * MB, total_chunk_count: 9 });
});

process.on("exit", () => { globalThis.fetch = originalFetch; });
