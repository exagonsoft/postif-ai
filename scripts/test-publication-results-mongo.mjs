import "./register-ts.mjs";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
if (process.env.MONGO_TEST_DATABASE !== "true") throw new Error("Run through the isolated MongoDB test runner.");
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@/lib/auth") return { url: "data:text/javascript,export async function getAuthContext(){return globalThis.postifTestAuth;} export const SESSION_COOKIE_NAME='postifai_session';", shortCircuit: true };
    if (specifier === "next/server") return next("next/server.js", context);
    return next(specifier, context);
  },
});
const { db, closeDatabase, getMongoDatabase, initializeDatabase } = await import("../src/db/index.ts");
const schema = await import("../src/db/schema.ts");
const { workerNotices } = await import("../src/db/worker-schema.ts");
const { encryptSecret } = await import("../src/lib/crypto.ts");
const { GET: jobsGet, POST: jobsPost } = await import("../src/app/api/jobs/route.ts");
const { POST: postsPost } = await import("../src/app/api/posts/route.ts");
const { processDuePosts, reconcilePublications } = await import("../src/lib/publishing-worker.ts");
const { safePermalink, summarizePublication } = await import("../src/lib/publication-view.ts");
const { canonicalPermalink } = await import("../src/lib/publication-links.ts");
const { setTestSubscription } = await import("./fixtures/subscription.mjs");

// A small model of the networks: every accepted post is remembered, so a duplicate is visible.
const TOKEN = "isolated-customer-token";
const remote = [];
const reply = (data, status = 200) => Response.json(data, { status });
let rejectPage = null; let loseAnswer = false; let linksReady = true; let denyLinks = false; let tiktokPublicId = null;
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input)); const method = init.method ?? "GET";
  const body = typeof init.body === "string" ? JSON.parse(init.body) : {};
  const send = (platform, account, text, id) => { remote.push({ platform, account, text, id, at: new Date().toISOString() }); if (loseAnswer) throw new Error("connection lost after the network accepted the post"); };
  if (url.hostname === "graph.facebook.com") {
    const [, , node, edge] = url.pathname.split("/");
    if (method === "POST" && edge === "feed") {
      if (rejectPage === node) return reply({ error: "rejected" }, 400);
      const id = `${node}_${9000 + remote.length}`; send("facebook", node, body.message, id); return reply({ id });
    }
    if (edge === "published_posts") return reply({ data: remote.filter(item => item.account === node).map(item => ({ id: item.id, message: item.text, created_time: item.at, permalink_url: `https://www.facebook.com/${node}/posts/${item.id.split("_")[1]}` })) });
    const post = remote.find(item => item.id === node);
    if (denyLinks) return reply({ error: "denied" }, 403);
    if (post) return reply({ permalink_url: `https://www.facebook.com/${post.account}/posts/${post.id.split("_")[1]}`, created_time: "2026-03-04T05:06:07+0000" });
  }
  if (url.pathname === "/2/tweets") { const id = String(1800000000000000000n + BigInt(remote.length)); send("x", "x-user", body.text, id); return reply({ data: { id } }, 201); }
  if (url.pathname === "/2/users/x-user/tweets") return reply({ data: remote.filter(item => item.platform === "x").map(item => ({ id: item.id, text: item.text, created_at: item.at })) });
  if (url.hostname === "graph.threads.com") {
    if (url.pathname.endsWith("/threads_publishing_limit")) return reply({ data: [{ quota_usage: 0, config: { quota_total: 250, quota_duration: 86400 } }] });
    if (method === "POST" && url.pathname.endsWith("/threads")) return reply({ id: "threads-container" });
    if (url.pathname.endsWith("/threads-container")) return reply({ status: "FINISHED" });
    if (url.pathname.endsWith("/threads_publish")) { send("threads", "threads-user", "", "17900000000000001"); return reply({ id: "17900000000000001" }); }
    return denyLinks ? reply({ error: "denied" }, 403) : reply(linksReady ? { permalink: "https://www.threads.com/@brand/post/ABC123", timestamp: "2026-03-04T05:06:07+0000" } : {});
  }
  if (url.pathname === "/v2/post/publish/status/fetch/") return reply({ data: { status: "PUBLISH_COMPLETE", publicaly_available_post_id: tiktokPublicId ? [tiktokPublicId] : [] }, error: { code: "ok" } });
  throw new Error(`Unexpected external request: ${method} ${url.origin}${url.pathname}`);
};
const originalError = console.error; const errors = [];
console.error = (...args) => { errors.push(args); };
let user;
try {
  // Links: only the network's own https pages, built only from confirmed IDs.
  assert.equal(safePermalink("x", "https://x.com.evil.test/a/status/1"), null);
  assert.equal(safePermalink("facebook", "http://www.facebook.com/a"), null);
  assert.equal(safePermalink("facebook", "https://www.facebook.com/"), null, "A home page is not a post");
  assert.equal(safePermalink("instagram", "javascript:alert(1)"), null);
  const canonical = (platform, externalPostId, accountHandle = null) => canonicalPermalink({ platform, externalPostId, accountHandle });
  assert.equal(canonical("linkedin", "urn:li:share:7001"), "https://www.linkedin.com/feed/update/urn:li:share:7001/");
  assert.equal(canonical("linkedin", "urn:li:digitalmediaAsset:abc"), null, "An upload ID is never a link");
  assert.equal(canonical("youtube", "dQw4w9WgXcQ"), "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(canonical("pinterest", "813744226420795884"), "https://www.pinterest.com/pin/813744226420795884/");
  assert.equal(canonical("x", "18", "x-user"), null, "A handle that is not a username makes no link");
  assert.equal(canonical("instagram", "1790"), null);
  assert.deepEqual(summarizePublication(["completed", "uncertain", "failed"].map(status => ({ status }))), { total: 3, published: 1, failed: 1, pending: 1, outcome: "pending" });

  [user] = await db.insert(schema.users, { email: "publication-results@example.test", name: "Results", passwordHash: "test" });
  const [workspace] = await db.insert(schema.workspaces, { ownerId: user.id, name: "Results", slug: crypto.randomUUID(), planSlug: "agency" });
  await setTestSubscription(workspace.id);
  const [brand] = await db.insert(schema.brands, { workspaceId: workspace.id, name: "Results" });
  const connect = async (platform, accountId, accountName, handle) => {
    const [account] = await db.insert(schema.socialAccounts, { workspaceId: workspace.id, brandId: brand.id, platform, accountName, handle, status: "connected" });
    await db.insert(schema.socialCredentials, { workspaceId: workspace.id, socialAccountId: account.id, encryptedCredentials: encryptSecret(JSON.stringify({ accessToken: TOKEN, accountId })), expiresAt: null });
    return account;
  };
  const pageA = await connect("facebook", "1001", "Page A", "1001");
  const pageB = await connect("facebook", "1002", "Page B", "1002");
  const xAccount = await connect("x", "x-user", "Brand on X", "@brand_x");
  await connect("threads", "threads-user", "Brand threads", "@brand");
  const auth = globalThis.postifTestAuth = { user, workspace, activeBrand: brand, memberRole: "owner" };
  const call = async (handler, body, key) => {
    const response = await handler(new Request("https://results.example.test/api", { method: "POST", headers: { "Content-Type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) }, body: JSON.stringify(body) }));
    return { status: response.status, body: await response.json() };
  };
  const read = async postId => { const response = await jobsGet(new Request(`https://results.example.test/api/jobs?postId=${postId}`)); return { status: response.status, body: await response.json() }; };
  const input = { action: "create", title: "Results", baseContent: "Results", requiresApproval: false, notifyOnPublish: true, status: "published" };
  const sent = text => remote.filter(item => item.text === text);
  const job = async id => (await db.find(schema.publishingJobs, { id }))[0];

  // Two accounts on one network plus another network; one of them rejects the post.
  rejectPage = "1002";
  const first = (await call(postsPost, { ...input, baseContent: "Multi", platforms: ["facebook", "x"], accountIds: [pageA.id, pageB.id] })).body;
  assert.deepEqual(first.publishing.map(item => [item.platform, item.accountName, item.status]), [["facebook", "Page A", "completed"], ["facebook", "Page B", "failed"], ["x", "Brand on X", "completed"]]);
  const [resultA, resultB, resultX] = first.publishing;
  assert.equal(resultA.permalink, `https://www.facebook.com/1001/posts/${resultA.externalPostId.split("_")[1]}`);
  assert.equal(resultA.publishedAt, "2026-03-04T05:06:07.000Z", "The network's own timestamp is kept");
  assert.equal(resultX.permalink, `https://x.com/brand_x/status/${resultX.externalPostId}`);
  assert.equal(resultB.permalink, null); assert.equal(resultB.retryable, true); assert.ok(resultB.errorMessage);
  assert.equal(summarizePublication(first.publishing).outcome, "partial");
  const stored = await job(resultA.id);
  assert.equal(stored.remoteAccountId, "1001"); assert.equal(stored.destinationKey, `${first.post.id}:facebook:${pageA.id}`);
  const rawStored = JSON.stringify((await (await getMongoDatabase()).collection("publishing_jobs").find({ postId: first.post.id }).toArray()));
  assert.ok(!rawStored.includes(TOKEN) && !/accessToken|encryptedCredentials/.test(rawStored), "Results never hold credentials");

  // Publishing the failed post again, by any route, reaches only the page that failed.
  rejectPage = null;
  const retries = await Promise.all([1, 2, 3].map(() => call(jobsPost, { action: "retry", jobId: resultB.id })));
  assert.deepEqual(retries.map(item => item.status).sort(), [200, 409, 409], "Only one of several simultaneous retries is accepted");
  assert.deepEqual(sent("Multi").map(item => item.account), ["1001", "x-user", "1002"], "Successful destinations are not sent again");
  const after = (await read(first.post.id)).body;
  assert.equal(after.postStatus, "published"); assert.ok(after.publications.every(item => item.permalink));
  assert.deepEqual(after.publications.find(item => item.id === resultA.id), resultA, "The earlier result is untouched");
  assert.equal((await call(postsPost, { ...input, action: "update", postId: first.post.id })).status, 409);
  const notices = await db.find(workerNotices, { workspaceId: workspace.id });
  assert.ok(notices.length >= 2 && notices.every(item => item.actionHref === `/app/posts?postId=${first.post.id}`), "Notifications open the results");

  rejectPage = "1002";
  const again = (await call(postsPost, { ...input, baseContent: "Resubmitted", platforms: ["facebook"], accountIds: [pageA.id, pageB.id] })).body;
  assert.equal(again.post.status, "failed");
  rejectPage = null;
  const resubmitted = (await call(postsPost, { action: "update", postId: again.post.id, status: "published" })).body;
  assert.equal(resubmitted.post.status, "published");
  assert.deepEqual(sent("Resubmitted").map(item => item.account), ["1001", "1002"], "Publishing the post again skips the page that has it");
  // A failed post whose remaining selection is already covered cannot be sent at all.
  rejectPage = "1002";
  const covered = (await call(postsPost, { ...input, baseContent: "Covered", platforms: ["facebook"], accountIds: [pageA.id, pageB.id] })).body;
  rejectPage = null;
  assert.equal((await call(postsPost, { action: "update", postId: covered.post.id, accountIds: [pageA.id], status: "published" })).status, 409);
  assert.equal(sent("Covered").length, 1);

  // One click, sent twice (double click or a lost answer), is one post.
  const twice = await Promise.all([1, 2].map(() => call(postsPost, { ...input, baseContent: "Once", platforms: ["x"] }, "request-key-0001")));
  assert.deepEqual(twice.map(item => item.status), [200, 200]);
  assert.equal(twice[0].body.post.id, twice[1].body.post.id);
  assert.equal(sent("Once").length, 1);
  assert.equal((await call(postsPost, { ...input, baseContent: "Once", platforms: ["x"] }, "request-key-0001")).body.publishing[0].status, "completed", "Repeating the request returns its result");
  assert.equal(sent("Once").length, 1);

  // The Studio saves first and then follows each destination.
  const deferred = (await call(postsPost, { ...input, baseContent: "Deferred", platforms: ["facebook", "x"], accountIds: [pageA.id, pageB.id], deferPublishing: true })).body;
  assert.deepEqual(deferred.publishing.map(item => item.status), ["queued", "queued", "queued"]);
  assert.equal(sent("Deferred").length, 0);
  const followed = await Promise.all(deferred.publishing.flatMap(item => [1, 2].map(() => call(jobsPost, { action: "check_publication", jobId: item.id }))));
  assert.ok(followed.every(item => item.status === 200));
  assert.equal(sent("Deferred").length, 3, "Concurrent checks send each destination once");
  assert.equal((await read(deferred.post.id)).body.postStatus, "published");

  // The page was closed before anything was sent: the worker finishes what was asked, once.
  const closed = (await call(postsPost, { ...input, baseContent: "Closed page", platforms: ["x"], deferPublishing: true })).body;
  await processDuePosts(workspace.id);
  assert.equal(sent("Closed page").length, 0, "An open page is given time first");
  await db.update(schema.publishingJobs, { id: closed.publishing[0].id }, { createdAt: new Date(Date.now() - 6 * 60000) });
  await processDuePosts(workspace.id); await processDuePosts(workspace.id);
  assert.equal(sent("Closed page").length, 1);

  // Scheduled: no request, page or session takes part.
  const scheduledAt = new Date(Date.now() - 1000);
  const [scheduled] = await db.insert(schema.posts, { workspaceId: workspace.id, brandId: brand.id, title: "Scheduled", baseContent: "Scheduled", platforms: ["facebook", "x"], accountIds: [pageA.id, pageB.id], status: "scheduled", scheduledAt, requiresApproval: false });
  const { queuePublishingJobs } = await import("../src/lib/publishing-destinations.ts");
  await db.transaction(tx => queuePublishingJobs(tx, scheduled, scheduledAt, "scheduled", destination => `scheduled-${scheduled.id}-${destination}`));
  delete globalThis.postifTestAuth;
  await Promise.all([processDuePosts(), processDuePosts()]);
  globalThis.postifTestAuth = auth;
  const scheduledResults = (await read(scheduled.id)).body;
  assert.equal(scheduledResults.postStatus, "published");
  assert.deepEqual(scheduledResults.publications.map(item => [item.accountName, item.linkStatus]), [["Page A", "available"], ["Page B", "available"], ["Brand on X", "available"]]);
  assert.equal(sent("Scheduled").length, 3);
  assert.ok((await db.find(workerNotices, { key: `published:${scheduled.id}` }))[0].actionHref.endsWith(`postId=${scheduled.id}`));

  // A network that has no link yet: the publication is a success and the link arrives later.
  linksReady = false;
  const late = (await call(postsPost, { ...input, baseContent: "Late link", platforms: ["threads"], deferPublishing: true })).body.publishing[0];
  await call(jobsPost, { action: "check_publication", jobId: late.id });
  await db.update(schema.publishingJobs, { id: late.id }, { nextCheckAt: new Date(0) });
  const waiting = (await call(jobsPost, { action: "check_publication", jobId: late.id })).body;
  assert.equal(waiting.postStatus, "published");
  assert.deepEqual([waiting.publication.status, waiting.publication.linkStatus, waiting.publication.permalink, waiting.publication.externalPostId], ["completed", "pending", null, "17900000000000001"]);
  await reconcilePublications();
  assert.equal((await job(late.id)).permalinkStatus, "pending", "Not checked again before it is due");
  linksReady = true;
  await db.update(schema.publishingJobs, { id: late.id }, { resultCheckAt: new Date(0) });
  await reconcilePublications();
  assert.equal((await job(late.id)).permalink, "https://www.threads.com/@brand/post/ABC123");
  // A link that never comes ends as unavailable and can still be asked for by hand.
  await db.update(schema.publishingJobs, { id: late.id }, { permalink: null, permalinkStatus: "pending", resultChecks: 6, resultCheckAt: new Date(0) });
  denyLinks = true;
  await reconcilePublications();
  const denied = (await read((await job(late.id)).postId)).body.publications[0];
  assert.deepEqual([denied.status, denied.linkStatus, denied.linkReason, denied.permalink], ["completed", "unavailable", "permission", null]);
  denyLinks = false;
  assert.equal((await call(jobsPost, { action: "check_publication", jobId: late.id, force: true })).body.publication.linkStatus, "available");

  // The network accepted the post but the database did not: saved on the next try, never sent again.
  const originalUpdate = db.update; let failures = 2;
  db.update = function (model, filter, changes) {
    if (model === schema.publishingJobs && changes.status === "completed" && failures > 0) { failures--; return Promise.reject(new Error("database unavailable")); }
    return originalUpdate.call(this, model, filter, changes);
  };
  const saved = (await call(postsPost, { ...input, baseContent: "Flaky database", platforms: ["x"] })).body;
  assert.equal(saved.publishing[0].status, "completed"); assert.equal(sent("Flaky database").length, 1);
  failures = Infinity;
  const lost = (await call(postsPost, { ...input, baseContent: "Lost result", platforms: ["x"] })).body;
  db.update = originalUpdate;
  assert.notEqual(lost.publishing[0].status, "failed", "A sent post is never reported as failed");
  assert.ok(errors.some(([message, data]) => message === "Publication confirmed but not saved" && data.externalPostId), "Operators get the post ID");
  await db.update(schema.publishingJobs, { id: lost.publishing[0].id }, { nextCheckAt: new Date(0) });
  await call(jobsPost, { action: "check_publication", jobId: lost.publishing[0].id });
  assert.equal((await job(lost.publishing[0].id)).status, "uncertain");
  const recovered = (await call(jobsPost, { action: "check_publication", jobId: lost.publishing[0].id, force: true })).body;
  assert.deepEqual([recovered.publication.status, recovered.publication.linkStatus, recovered.postStatus], ["completed", "available", "published"]);
  assert.equal(sent("Lost result").length, 1, "Recovered by reading the account, not by sending again");

  // The answer was lost: unknown until the account shows the post.
  loseAnswer = true;
  const unknown = (await call(postsPost, { ...input, baseContent: "Unknown outcome", platforms: ["facebook"], accountIds: [pageA.id] })).body;
  loseAnswer = false;
  assert.equal(unknown.publishing[0].status, "uncertain"); assert.equal(unknown.post.status, "publishing"); assert.equal(unknown.publishing[0].retryable, false);
  assert.equal((await call(jobsPost, { action: "retry", jobId: unknown.publishing[0].id })).status, 409, "An unknown outcome cannot be sent again");
  await db.update(schema.publishingJobs, { id: unknown.publishing[0].id }, { resultCheckAt: new Date(0) });
  await reconcilePublications();
  assert.equal((await job(unknown.publishing[0].id)).status, "completed");
  assert.equal(sent("Unknown outcome").length, 1);
  loseAnswer = true;
  const vanished = (await call(postsPost, { ...input, baseContent: "Not found remotely", platforms: ["x"] })).body;
  loseAnswer = false;
  remote.splice(remote.findIndex(item => item.text === "Not found remotely"), 1);
  await call(jobsPost, { action: "check_publication", jobId: vanished.publishing[0].id, force: true });
  assert.equal((await job(vanished.publishing[0].id)).status, "uncertain", "Finding nothing does not prove that it failed");

  // TikTok gives the public ID after its moderation; a private post never has one.
  const tiktok = await connect("tiktok", "tiktok-user", "Creator", "creator");
  const [tiktokPost] = await db.insert(schema.posts, { workspaceId: workspace.id, brandId: brand.id, title: "TikTok", baseContent: "TikTok", platforms: ["tiktok"], status: "published", tiktokOptions: { mode: "direct", accountId: tiktok.id, privacyLevel: "PUBLIC_TO_EVERYONE", creatorUsername: "brand.creator" } });
  const [clip] = await db.insert(schema.mediaAssets, { workspaceId: workspace.id, brandId: brand.id, title: "Clip", url: "", assetType: "video" });
  await db.update(schema.posts, { id: tiktokPost.id }, { mediaIds: [clip.id] });
  const [tiktokJob] = await db.insert(schema.publishingJobs, { workspaceId: workspace.id, postId: tiktokPost.id, platform: "tiktok", socialAccountId: tiktok.id, status: "completed", scheduledFor: new Date(), executedAt: new Date(), operationId: "v_pub_file~1", permalinkStatus: "pending", resultCheckAt: new Date(0), idempotencyKey: crypto.randomUUID() });
  await reconcilePublications();
  assert.deepEqual([(await job(tiktokJob.id)).permalinkStatus, (await job(tiktokJob.id)).externalPostId], ["pending", null]);
  tiktokPublicId = "7123456789012345678";
  await db.update(schema.publishingJobs, { id: tiktokJob.id }, { resultCheckAt: new Date(0) });
  await reconcilePublications();
  assert.equal((await job(tiktokJob.id)).permalink, "https://www.tiktok.com/@brand.creator/video/7123456789012345678");

  // Permissions and tenants.
  globalThis.postifTestAuth = { ...auth, workspace: { ...workspace, id: workspace.id + 1000000 } };
  assert.equal((await read(first.post.id)).status, 404);
  assert.equal((await call(jobsPost, { action: "check_publication", jobId: resultA.id })).status, 404);
  globalThis.postifTestAuth = { ...auth, memberRole: "viewer" };
  assert.equal((await call(jobsPost, { action: "check_publication", jobId: resultA.id })).status, 403);
  globalThis.postifTestAuth = auth;
  const [foreignBrand] = await db.insert(schema.brands, { workspaceId: workspace.id, name: "Other brand" });
  assert.equal((await call(postsPost, { ...input, brandId: foreignBrand.id, platforms: ["x"], accountIds: [xAccount.id] })).status, 403, "Accounts of another brand are rejected");

  // Upgrade: old records keep every value, get the new indexes, and recent ones get a link.
  const raw = (await getMongoDatabase()).collection("publishing_jobs");
  for (const name of ["destinationKey_1"]) await raw.dropIndex(name);
  const [oldPost] = await db.insert(schema.posts, { workspaceId: workspace.id, brandId: brand.id, title: "Old", baseContent: "Old", platforms: ["x"], status: "published", publishedAt: new Date() });
  const old = [1, 2].map(index => ({ id: 900000 + index, workspaceId: workspace.id, postId: oldPost.id, platform: "x", status: "completed", attempts: 1, maxAttempts: 3, scheduledFor: new Date(), executedAt: new Date(Date.now() - index * 3600000), errorMessage: null, externalPostId: `180000000000000900${index}`, idempotencyKey: `old-${index}`, createdAt: new Date(), socialAccountId: xAccount.id }));
  await raw.insertMany(old.map(item => ({ ...item })));
  await initializeDatabase(); await initializeDatabase();
  for (const item of old) assert.deepEqual(await job(item.id), item, "The migration does not change saved publications");
  assert.ok((await raw.indexes()).some(index => index.name === "destinationKey_1" && index.unique));
  await assert.rejects(raw.insertOne({ ...old[0], _id: undefined, id: 900009, idempotencyKey: "old-9", destinationKey: stored.destinationKey }), { code: 11000 }, "One destination has one delivery");
  await reconcilePublications();
  assert.equal((await job(900001)).permalink, "https://x.com/brand_x/status/1800000000000009001");

  // Results outlive the connection to the network and to the database.
  await db.remove(schema.socialAccounts, { id: pageA.id });
  const before = (await read(first.post.id)).body;
  await closeDatabase();
  const reopened = (await read(first.post.id)).body;
  assert.deepEqual(reopened, before);
  assert.equal(reopened.publications[0].accountName, "Page A"); assert.equal(reopened.publications[0].permalink, resultA.permalink);
  console.log("Publication results passed: per-account results and links, immediate/scheduled/closed-page delivery, independent retry, duplicate prevention, late and missing links, lost answers and database failures, tenant isolation and upgrade of old records. All providers were mocked.");
} finally {
  console.error = originalError;
  globalThis.fetch = originalFetch;
  delete globalThis.postifTestAuth;
  if (user) await db.remove(schema.users, { id: user.id });
  await closeDatabase();
}
