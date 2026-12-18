// Per-post metrics: enrollment, checkpoint schedule, provider readers and failure handling, against a real MongoDB.
import "./register-ts.mjs";
import assert from "node:assert/strict";

const { db, closeDatabase } = await import("../src/db/index.ts");
const { users, workspaces, brands, socialAccounts, socialCredentials, posts, publishingJobs } = await import("../src/db/schema.ts");
const { postMetrics } = await import("../src/db/post-metrics-schema.ts");
const { trackPostMetrics, nextCheckpoint, CHECKPOINT_HOURS } = await import("../src/lib/post-metrics.ts");
const { engagementOf, engagementRateOf, readPostMetrics } = await import("../src/lib/post-metrics-provider.ts");
const { encryptSecret } = await import("../src/lib/crypto.ts");

if (process.env.MONGO_TEST_DATABASE !== "true") throw new Error("Run through the isolated MongoDB test runner.");

// Offline networks. Each handler answers like the real API for the IDs the test publishes.
const calls = [];
let xMode = "ok";
let tiktokAllowed = false;
globalThis.fetch = async (url, options = {}) => {
  const parsed = new URL(url);
  calls.push(`${parsed.hostname}${parsed.pathname}`);
  if (parsed.hostname === "api.x.com") {
    if (xMode === "rate") return new Response("slow down", { status: 429 });
    if (xMode === "gone") return new Response("not found", { status: 404 });
    return Response.json({ data: { id: parsed.pathname.split("/").pop(), public_metrics: { like_count: 40, reply_count: 5, retweet_count: 3, quote_count: 2, bookmark_count: 6, impression_count: 1000 } } });
  }
  if (parsed.hostname === "www.googleapis.com") return Response.json({ items: [{ id: parsed.searchParams.get("id"), statistics: { viewCount: "500", commentCount: "4" } }] });
  if (parsed.hostname === "graph.instagram.com") {
    assert.match(parsed.searchParams.get("metric"), /views,reach/);
    return Response.json({ data: [{ name: "views", values: [{ value: 900 }] }, { name: "reach", values: [{ value: 600 }] }, { name: "likes", values: [{ value: 30 }] },
      { name: "comments", values: [{ value: 3 }] }, { name: "saved", values: [{ value: 7 }] }, { name: "total_interactions", values: [{ value: 45 }] }] });
  }
  if (parsed.hostname === "graph.facebook.com") {
    if (parsed.pathname.endsWith("/insights")) return new Response(JSON.stringify({ error: { message: "deprecated" } }), { status: 400 });
    return Response.json({ id: "PAGE_POST", reactions: { summary: { total_count: 12 } }, comments: { summary: { total_count: 2 } } });
  }
  if (parsed.hostname === "open.tiktokapis.com") {
    if (!tiktokAllowed) throw new Error("TikTok must not be called without video.list");
    assert.deepEqual(JSON.parse(options.body).filters.video_ids, ["7200"]);
    return Response.json({ data: { videos: [{ id: "7200", view_count: 800, like_count: 50, comment_count: 6 }] }, error: { code: "ok" } });
  }
  throw new Error(`Unexpected request ${url}`);
};

const stamp = Date.now();
const [owner] = await db.insert(users, { email: `metrics-${stamp}@example.test`, name: "Owner", passwordHash: "test" });
const [workspace] = await db.insert(workspaces, { name: "Metrics", slug: `metrics-${stamp}`, ownerId: owner.id });
const [brand] = await db.insert(brands, { workspaceId: workspace.id, name: "Metrics brand" });
async function channel(platform, credentials) {
  const [account] = await db.insert(socialAccounts, { workspaceId: workspace.id, brandId: brand.id, platform, accountName: platform, handle: `${platform}-${stamp}`, status: "connected" });
  await db.insert(socialCredentials, { socialAccountId: account.id, workspaceId: workspace.id, encryptedCredentials: encryptSecret(JSON.stringify({ accessToken: "offline-token-123", ...credentials })), verifiedAt: new Date(), expiresAt: null });
  return account;
}
let sequence = 0;
async function published(account, externalPostId, hoursAgo) {
  const [post] = await db.insert(posts, { workspaceId: workspace.id, brandId: brand.id, title: `Post ${++sequence}`, topic: "t", baseContent: "c", status: "published", idempotencyKey: `metrics-${stamp}-${sequence}` });
  const executedAt = new Date(Date.now() - hoursAgo * 3600000);
  const [job] = await db.insert(publishingJobs, { workspaceId: workspace.id, postId: post.id, platform: account.platform, socialAccountId: account.id, status: "completed",
    scheduledFor: executedAt, executedAt, externalPostId, idempotencyKey: `metrics-job-${stamp}-${sequence}` });
  return job;
}
const row = async job => (await db.find(postMetrics, { jobId: job.id }))[0];
const due = async job => db.update(postMetrics, { jobId: job.id }, { nextCheckAt: new Date(Date.now() - 1000) });

try {
  // Schedule: 1 h, 24 h, 3 d, 7 d, 30 d after publishing, then nothing.
  const t0 = new Date("2026-01-01T00:00:00Z");
  assert.deepEqual(CHECKPOINT_HOURS, [1, 24, 72, 168, 720]);
  assert.equal(nextCheckpoint(t0, t0).toISOString(), "2026-01-01T01:00:00.000Z");
  assert.equal(nextCheckpoint(t0, new Date("2026-01-05T00:00:00Z")).toISOString(), "2026-01-08T00:00:00.000Z");
  assert.equal(nextCheckpoint(t0, new Date("2026-02-01T00:00:00Z")), null);

  // Derived figures never invent data.
  assert.equal(engagementOf({ views: 10 }), null);
  assert.equal(engagementOf({ likes: 4, comments: 1 }), 5);
  assert.equal(engagementOf({ engagements: 9, likes: 4 }), 9, "The network's own engagement figure wins");
  assert.equal(engagementRateOf({ likes: 5, reach: 100 }), 0.05);
  assert.equal(engagementRateOf({ likes: 5 }), null, "No audience, no rate");
  assert.equal(engagementRateOf({ likes: 5, views: 0 }), null);

  const x = await channel("x", { accountId: "42" });
  const youtube = await channel("youtube", { accountId: "UC1" });
  const instagram = await channel("instagram", { accountId: "17841", apiVersion: "v27.0" });
  const facebook = await channel("facebook", { accountId: "PAGE", apiVersion: "v27.0" });
  const tiktok = await channel("tiktok", { accountId: "open-1", grantedScopes: ["user.info.basic", "video.publish"] });
  const noAnalytics = await channel("x", { accountId: "43", analyticsEnabled: false });

  const fresh = await published(x, "1001", 0.5);
  const day = await published(youtube, "VID1", 30);
  const insta = await published(instagram, "MEDIA1", 30);
  const fb = await published(facebook, "PAGE_POST", 30);
  const tk = await published(tiktok, "7100", 30);
  const denied = await published(noAnalytics, "1002", 30);
  const noId = await published(tiktok, null, 30);
  const old = await published(x, "999", 24 * 40);

  // Enrollment: every recent publication gets a row; one without a post ID is explained, not tracked; old ones are skipped.
  let result = await trackPostMetrics({ limit: 20 });
  assert.equal(result.enrolled, 7);
  assert.equal(await row(old), undefined, "Posts older than the last checkpoint are not enrolled");
  assert.equal((await row(noId)).status, "unavailable");
  assert.equal((await row(noId)).reason, "no_post_id");

  // The fresh post waits for its 1-hour checkpoint; the others were read now.
  assert.equal((await row(fresh)).history.length, 0);
  assert.equal((await row(fresh)).nextCheckAt.getTime(), (await db.find(publishingJobs, { id: fresh.id }))[0].executedAt.getTime() + 3600000);
  const yt = await row(day);
  assert.deepEqual(yt.metrics, { views: 500, comments: 4 }, "Hidden likes stay unavailable instead of zero");
  assert.equal(yt.status, "tracking");
  assert.equal(yt.history[0].hours, 30);
  assert.equal(yt.nextCheckAt.getTime(), (await db.find(publishingJobs, { id: day.id }))[0].executedAt.getTime() + 72 * 3600000);
  assert.deepEqual((await row(insta)).metrics, { views: 900, reach: 600, likes: 30, comments: 3, saves: 7, engagements: 45 });
  assert.deepEqual((await row(fb)).metrics, { reactions: 12, comments: 2, shares: 0 }, "A denied insights group is left out, the counters stay");
  const tkRow = await row(tk);
  assert.equal(tkRow.status, "tracking", "A missing permission is retried at the next checkpoint");
  assert.equal(tkRow.reason, "no_data");
  assert.match(tkRow.message, /video\.list/);
  assert.equal((await row(denied)).reason, "not_authorized");
  assert.equal((await row(denied)).status, "unavailable");

  // A rate limit retries within the hour without losing the checkpoint; a deleted post stops tracking.
  await due(fresh);
  xMode = "rate";
  result = await trackPostMetrics({ limit: 20 });
  assert.equal(result.retry, 1);
  let current = await row(fresh);
  assert.equal(current.failures, 1);
  assert.equal(current.reason, "provider_error");
  assert.ok(current.nextCheckAt.getTime() - Date.now() > 50 * 60000);
  await due(fresh);
  xMode = "ok";
  await trackPostMetrics({ limit: 20 });
  current = await row(fresh);
  assert.deepEqual(current.metrics, { likes: 40, comments: 5, reposts: 3, quotes: 2, saves: 6, views: 1000 });
  assert.equal(current.failures, 0);
  assert.equal(current.reason, null);
  assert.equal(engagementOf(current.metrics), 56);
  await due(fresh);
  xMode = "gone";
  await trackPostMetrics({ limit: 20 });
  current = await row(fresh);
  assert.equal(current.status, "unavailable");
  assert.equal(current.reason, "deleted");
  assert.deepEqual(current.metrics.likes, 40, "Earlier readings are kept when a post is deleted");

  // A disconnected channel stops tracking; enrollment is idempotent.
  await db.update(socialAccounts, { id: youtube.id }, { status: "disconnected" });
  await due(day);
  await trackPostMetrics({ limit: 20 });
  assert.equal((await row(day)).reason, "disconnected");
  assert.equal((await trackPostMetrics({ limit: 20 })).enrolled, 0);
  assert.equal((await db.find(postMetrics, { workspaceId: workspace.id })).length, 7);

  // After the last checkpoint a post is done and keeps its readings.
  await db.update(postMetrics, { jobId: insta.id }, { publishedAt: new Date(Date.now() - 800 * 3600000), nextCheckAt: new Date(Date.now() - 1000) });
  await trackPostMetrics({ limit: 20 });
  current = await row(insta);
  assert.equal(current.status, "done");
  assert.equal(current.nextCheckAt, null);
  assert.equal(current.history.length, 2);
  assert.ok(!calls.some(call => call.startsWith("open.tiktokapis.com")));

  // TikTok is read once video.list is granted, and also when the connection did not record its grants (own app).
  tiktokAllowed = true;
  const read = { views: 800, likes: 50, comments: 6 };
  assert.deepEqual(await readPostMetrics("tiktok", { accessToken: "t", grantedScopes: ["user.info.basic", "video.publish", "video.list"] }, "7200", new Date(), Date.now() + 5000), read);
  assert.deepEqual(await readPostMetrics("tiktok", { accessToken: "t" }, "7200", new Date(), Date.now() + 5000), read);
  console.log("Post metrics checks passed: checkpoint schedule, enrollment, network readers, honest gaps, retries, deletions and disconnections.");
} finally {
  await closeDatabase();
}
