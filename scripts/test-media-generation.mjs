import "./register-ts.mjs";
const { db, closeDatabase } = await import("../src/db/index.ts");
const schema = await import("../src/db/schema.ts");
const { setTestSubscription } = await import("./fixtures/subscription.mjs");
if (process.env.MONGO_TEST_DATABASE !== "true") throw new Error("Run through the isolated MongoDB test runner.");
import { registerHooks } from "node:module";
import { readFileSync, existsSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { config } from "dotenv";
import ts from "typescript";
config({ path: ".env.local", quiet: true });
if (process.env.TEST_STORAGE_PROVIDER === "s3") await import("./fixtures/mock-s3.mjs");
process.env.OPENAI_API_KEY = "test-image-key";
process.env.RUNWAY_API_KEY = "test-video-key";
// Most checks use text-to-video; the image-first pipeline (the default) has its own section at the end.
process.env.RUNWAY_VIDEO_MODEL = "gen4.5";
process.env.FFMPEG_PATH ||= "ffmpeg";
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@/lib/auth") return { url: "data:text/javascript,export async function getAuthContext(){return globalThis.mediaTestAuth;}", shortCircuit: true };
    if (specifier === "next/server") return next("next/server.js", context);
    if (specifier.startsWith("@/") || (specifier.startsWith(".") && context.parentURL?.endsWith(".ts"))) {
      const target = specifier.startsWith("@/") ? path.resolve("src", specifier.slice(2)) : fileURLToPath(new URL(specifier, context.parentURL));
      const file = [target, `${target}.ts`, path.join(target, "index.ts")].find(file => file.endsWith(".ts") && existsSync(file));
      if (file) return { url: pathToFileURL(file).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith(".ts") && !url.includes("node_modules")) return { format: "module", source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText, shortCircuit: true };
    return next(url, context);
  },
});

const { queueMedia, refreshPendingMedia } = await import("../src/lib/media-generation.ts");
const { mediaReservations, workerNotices } = await import("../src/db/worker-schema.ts");
async function pollGeneration(assetId) {
  await db.update(mediaReservations, { assetId }, { nextCheckAt: new Date(0) });
  await refreshPendingMedia();
}
const { readMedia, deleteMedia } = await import("../src/lib/media-storage.ts");
const { savePost } = await import("../src/lib/post-workflow.ts");
const { isPublishable } = await import("../src/lib/post-policy.ts");
const { nextScheduleSlot } = await import("../src/lib/schedule-slots.ts");
const { reconcileAutomaticPostMedia } = await import("../src/lib/automatic-post-media.ts");
const { POST: postAction } = await import("../src/app/api/posts/route.ts");
const { GET: mediaPreflight } = await import("../src/app/api/media/generate/route.ts");
const { GET: previewMedia } = await import("../src/app/api/media/[id]/content/route.ts");
let userId;
let workspaceId;
const stored = [];
const originalFetch = globalThis.fetch;
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1sAAAAASUVORK5CYII=";
let imageCalls = 0;
let videoCalls = 0;
let failImage = false;
let imageOutput = png;
let directionCalls = 0;
let failDirection = false;
const videoPrompts = [];
const videoDurations = [];
const directionRequests = [];
const searches = [];
const SEARCH_FACTS = "Pinity is a web app that saves and organizes browser tabs and links into visual boards.";
const animateBodies = [];
let lastImageBody = null;
// OpenAI busy for this many image submissions (HTTP 503), then accepting them.
let busyImageSubmissions = 0;
const KEYFRAME = "Medium close-up photograph of a young woman in a cyan sweater at a sunlit wooden desk, smiling at a laptop, violet notebook beside her.";
const MOTION = "Slow push-in while she leans back and smiles, sunlight shifting softly across the desk.";
const DIRECTED = "Slow dolly forward: a quiet green valley at dawn. Soft white clouds drift across the hills while light spreads over the grass. Warm golden light, calm mood, cinematic natural style.";
let mockVideoBytes = Buffer.from("000000186674797069736f6d00000000", "hex");
// Voice-over: what the director adds to its answer, and what the speech endpoint received and returns.
let directionExtras = {};
// Quality review: the verdicts the reviewer gives, in order (then pass), and what it was shown.
const reviewVerdicts = [];
const reviewRequests = [];
const speechBodies = [];
let speechAudio = Buffer.alloc(0);
globalThis.fetch = async (input, options) => {
  const url = String(input);
  if (url === "https://api.openai.com/v1/responses" && JSON.parse(options.body).tools?.[0]?.type === "web_search") {
    searches.push(JSON.parse(options.body));
    return Response.json({ output: [{ type: "web_search_call" }, { type: "message", content: [{ type: "output_text", text: SEARCH_FACTS }] }], usage: { total_tokens: 900 } });
  }
  if (url === "https://api.openai.com/v1/responses") {
    imageCalls++; assert.equal(new Headers(options.headers).get("authorization"), "Bearer test-image-key");
    const body = JSON.parse(options.body);
    lastImageBody = body;
    assert.equal(body.background, true);
    assert.equal(body.store, true);
    if (busyImageSubmissions > 0) { busyImageSubmissions--; return new Response(null, { status: 503 }); }
    return failImage ? new Response(null, { status: 500 }) : Response.json({ id: `resp_image${imageCalls}`, status: "queued" });
  }
  if (/^https:\/\/api\.openai\.com\/v1\/responses\/resp_image\d+$/.test(url)) return Response.json({ id: url.split("/").pop(), status: "completed", output: [{ type: "image_generation_call", result: imageOutput }] });
  if (url === "https://api.openai.com/v1/chat/completions" && /You review frames/.test(JSON.parse(options.body).messages[0].content)) {
    const body = JSON.parse(options.body);
    reviewRequests.push(body.messages[1].content);
    const verdict = reviewVerdicts.shift() ?? { verdict: "pass", problem: "", fix: "" };
    return Response.json({ choices: [{ message: { content: JSON.stringify(verdict) } }], usage: { total_tokens: 500 } });
  }
  if (url === "https://api.openai.com/v1/chat/completions") {
    directionCalls++;
    const body = JSON.parse(options.body);
    assert.match(body.messages[0].content, /one continuous take/i, "The first layer asks for a single filmable take");
    assert.match(body.messages[0].content, /follow it faithfully/i, "The first layer keeps the user's request");
    directionRequests.push(JSON.parse(body.messages[1].content));
    if (failDirection) return new Response(null, { status: 401 });
    return Response.json({ choices: [{ message: { content: JSON.stringify({ scene: DIRECTED, keyframe: KEYFRAME, motion: MOTION, altText: "Nubes sobre un valle verde al amanecer.", ...directionExtras }) } }], usage: { total_tokens: 300 } });
  }
  if (url === "https://api.openai.com/v1/audio/speech") { speechBodies.push(JSON.parse(options.body)); return new Response(speechAudio); }
  if (url === "https://api.dev.runwayml.com/v1/image_to_video") { animateBodies.push(JSON.parse(options.body)); return Response.json({ id: "test-video-task" }); }
  if (url === "https://api.dev.runwayml.com/v1/text_to_video") { videoCalls++; videoPrompts.push(JSON.parse(options.body).promptText); videoDurations.push(JSON.parse(options.body).duration); return Response.json({ id: "test-video-task" }); }
  if (url.endsWith("/tasks/test-video-task")) return Response.json({ status: "SUCCEEDED", output: ["https://media.example.test/test.mp4"] });
  if (url === "https://media.example.test/test.mp4") return new Response(mockVideoBytes);
  throw new Error(`Unexpected provider request: ${url}`);
};
try {
  // Do not process anyone else's queued media in this local integration test.
  const pending = await ((args)=>db.find(schema.mediaAssets,{generationStatus:{$in:["queued","processing"]}},{}).then(rows=>[{n:rows.length}]).then(rows=>({rows})))([]);
  assert.equal(pending.rows[0].n, 0, "Finish existing media generation before running this test.");
  userId = (await ((args)=>db.insert(schema.users,{email:args[0],name:"Media Test",passwordHash:"test-only"}).then(rows=>({rows})))([`media-test-${crypto.randomUUID()}@example.test`])).rows[0].id;
  workspaceId = (await ((args)=>db.insert(schema.workspaces,{name:"Media Test",slug:args[0],ownerId:args[1],aiBillingMode:"managed",aiCreditsBalance:1120}).then(rows=>({rows})))([crypto.randomUUID(), userId])).rows[0].id;
  await setTestSubscription(workspaceId);
  const brandId = (await ((args)=>db.insert(schema.brands,{workspaceId:args[0],name:"Media Test"}).then(rows=>({rows})))([workspaceId])).rows[0].id;
  globalThis.mediaTestAuth = { user: { id: userId, email: "media@example.test" }, workspace: { id: workspaceId }, activeBrand: { id: brandId }, memberRole: "owner" };
  const image = await queueMedia(workspaceId, brandId, userId, { prompt: "A bright product photo", kind: "image", aspectRatio: "1:1" });
  await Promise.all([refreshPendingMedia(), refreshPendingMedia()]);
  await pollGeneration(image.id);
  let result = (await ((args)=>db.find(schema.mediaAssets,{id:args[0]},{}).then(rows=>({rows})))([image.id])).rows[0];
  assert.equal(result.generationStatus, "ready"); assert.equal(imageCalls, 1); stored.push(result.storageKey);
  const video = await queueMedia(workspaceId, brandId, userId, { prompt: "A landscape with moving clouds", kind: "video", aspectRatio: "16:9" });
  await refreshPendingMedia(); await pollGeneration(video.id);
  result = (await ((args)=>db.find(schema.mediaAssets,{id:args[0]},{}).then(rows=>({rows})))([video.id])).rows[0];
  assert.equal(result.generationStatus, "ready"); assert.equal(videoCalls, 1); stored.push(result.storageKey);
  assert.equal(directionCalls, 1, "The video text is directed once before it reaches the video model");
  assert.equal(videoPrompts[0], DIRECTED, "The video model receives the directed shot, not the plain text");
  assert.equal(result.providerPrompt, DIRECTED);
  assert.equal(result.prompt, "A landscape with moving clouds", "The original request is kept");
  assert.equal(result.altText, "Nubes sobre un valle verde al amanecer.");
  failDirection = true;
  const undirected = await queueMedia(workspaceId, brandId, userId, { prompt: "A river between mountains", kind: "video", aspectRatio: "9:16" });
  await refreshPendingMedia(); await pollGeneration(undirected.id);
  result = (await db.find(schema.mediaAssets, { id: undirected.id }))[0];
  assert.equal(result.generationStatus, "ready", "A failed direction step falls back to the plain text");
  assert.equal(videoPrompts[1], "A river between mountains");
  stored.push(result.storageKey);
  failDirection = false;
  failImage = true;
  const failed = await queueMedia(workspaceId, brandId, userId, { prompt: "A failing provider request", kind: "image", aspectRatio: "1:1" });
  const callsBeforeFailure = imageCalls;
  await refreshPendingMedia();
  // A 5xx before OpenAI gives a response ID is retried on later passes, with the credits still reserved.
  result = (await ((args)=>db.find(schema.mediaAssets,{id:args[0]},{}).then(rows=>({rows})))([failed.id])).rows[0];
  assert.equal(result.generationStatus, "queued");
  assert.equal(result.submitRetries, 1);
  assert.match(result.generationError, /retried automatically/);
  await pollGeneration(failed.id);
  await pollGeneration(failed.id);
  result = (await ((args)=>db.find(schema.mediaAssets,{id:args[0]},{}).then(rows=>({rows})))([failed.id])).rows[0]; assert.equal(result.generationStatus, "failed");
  assert.equal(imageCalls - callsBeforeFailure, 3, "Three attempts in all, then the credits are returned");
  const balance = (await ((args)=>db.find(schema.workspaces,{id:args[0]},{}).then(rows=>rows.map(row=>({balance:row.aiCreditsBalance}))).then(rows=>({rows})))([workspaceId])).rows[0].balance;
  assert.equal(balance, 840, "Only successful image/video generations consume reserved credits; directing the video is included");
  const interrupted = await queueMedia(workspaceId, brandId, userId, { prompt: "Interrupted submission", kind: "image", aspectRatio: "1:1" });
  await ((args)=>db.update(schema.mediaAssets,{id:args[0]},{generationStatus:"processing",generationStartedAt:new Date(Date.now()-1200000)}).then(rows=>({rows})))([interrupted.id]);
  await refreshPendingMedia();
  assert.equal(imageCalls, 4, "Interrupted paid generation must not be resubmitted");
  assert.equal((await ((args)=>db.find(schema.workspaces,{id:args[0]},{}).then(rows=>rows.map(row=>({balance:row.aiCreditsBalance}))).then(rows=>({rows})))([workspaceId])).rows[0].balance, 840);
  failImage = false;
  // OpenAI briefly busy: the second attempt succeeds and the customer is charged once.
  busyImageSubmissions = 1;
  const recovered = await queueMedia(workspaceId, brandId, userId, { prompt: "An image while OpenAI is busy", kind: "image", aspectRatio: "1:1" });
  await refreshPendingMedia();
  assert.equal((await db.find(schema.mediaAssets, { id: recovered.id }))[0].generationStatus, "queued");
  await pollGeneration(recovered.id);
  await pollGeneration(recovered.id);
  const recoveredAsset = (await db.find(schema.mediaAssets, { id: recovered.id }))[0];
  assert.equal(recoveredAsset.generationStatus, "ready");
  assert.equal(recoveredAsset.submitRetries, 1);
  stored.push(recoveredAsset.storageKey);
  assert.equal((await db.find(schema.workspaces, { id: workspaceId }))[0].aiCreditsBalance, 800, "A recovered image is charged once");
  await db.update(schema.workspaces, { id: workspaceId }, { aiCreditsBalance: 840 });
  const context = { workspaceId, brandId, userId, email: "test@example.test", role: "owner" };
  const scheduledAt = nextScheduleSlot(new Date(Date.now() + 86400000), "UTC").toISOString();
  await ((args)=>db.update(schema.brands,{id:args[0]},{name:"Green Garden",description:"Sustainable gardening",productsServices:"Indoor herb kits",targetAudience:"Apartment gardeners",colorPrimary:"#228833",colorAccent:"#FFEEDD"}).then(rows=>({rows})))([brandId]);
  const automaticInput = { title: "Automatic scheduled image", topic: "Growing basil indoors", baseContent: "Our new product launch", status: "scheduled", scheduledAt, requiresApproval: true, platforms: ["linkedin"], automaticMedia: { kind: "image" }, mediaLanguage: "Spanish" };
  const reviewPost = await savePost(context, automaticInput);
  assert.equal(reviewPost.status, "waiting_media");
  assert.ok(reviewPost.automaticMediaId);
  const generatedBrief = (await ((args)=>db.find(schema.mediaAssets,{id:args[0]},{}).then(rows=>({rows})))([reviewPost.automaticMediaId])).rows[0];
  for (const expected of ["Growing basil indoors", "Green Garden", "Media Test", "Indoor herb kits", "Apartment gardeners", "#228833", "#FFEEDD"]) assert.ok(generatedBrief.prompt.includes(expected), `Missing brand context: ${expected}`);
  assert.equal(generatedBrief.aspectRatio, "1:1");
  assert.match(generatedBrief.prompt, /Use Spanish for all visible text/);
  assert.equal(reviewPost.mediaLanguage, "Spanish");
  assert.equal((await ((args)=>db.find(schema.publishingJobs,{postId:args[0]},{}).then(rows=>[{n:rows.length}]).then(rows=>({rows})))([reviewPost.id])).rows[0].n, 0);
  assert.equal((await ((args)=>db.find(schema.notifications,{workspaceId:args[0]},{}).then(rows=>[{n:rows.length}]).then(rows=>({rows})))([workspaceId])).rows[0].n, 0, "Do not request approval before media exists");
  await assert.rejects(savePost(context, { status: "approved" }, reviewPost.id));
  const resaved = await savePost(context, { status: "scheduled", scheduledAt }, reviewPost.id);
  assert.equal(resaved.automaticMediaId, reviewPost.automaticMediaId, "Saving the schedule must not charge for another generation");
  await refreshPendingMedia();
  await pollGeneration(reviewPost.automaticMediaId);
  await Promise.all([reconcileAutomaticPostMedia(), reconcileAutomaticPostMedia()]);
  const readyPost = (await ((args)=>db.find(schema.posts,{id:args[0]},{}).then(rows=>({rows})))([reviewPost.id])).rows[0];
  assert.equal(readyPost.status, "pending_approval");
  assert.deepEqual(readyPost.mediaIds, [reviewPost.automaticMediaId]);
  assert.equal((await db.find(workerNotices, { workspaceId, key: `media-ready:${reviewPost.id}:${reviewPost.automaticMediaId}` })).length, 1, "Only one approval notice is queued after completion");
  assert.equal((await savePost(context, { status: "approved" }, reviewPost.id)).status, "scheduled");
  const immediateAutoPost = await savePost(context, { ...automaticInput, title: "Publish attached image now", mediaIds: [image.id] });
  assert.equal(immediateAutoPost.status, "waiting_media");
  const [pendingAutoMedia] = await db.find(schema.mediaAssets, { id: immediateAutoPost.automaticMediaId });
  const callsBeforeImmediate = imageCalls;
  const immediatePost = await savePost({ ...context, role: "editor" }, { status: "published", mediaIds: [image.id] }, immediateAutoPost.id);
  assert.equal(immediatePost.status, "publishing", "An explicit immediate action bypasses review and future-media scheduling");
  assert.equal(immediatePost.deliveryMode, "immediate");
  assert.equal(immediatePost.requiresApproval, true, "Keep the normal review policy for any later action");
  assert.equal(immediatePost.automaticMedia, null);
  assert.equal(immediatePost.automaticMediaId, null);
  assert.equal(immediatePost.mediaDraft, false);
  assert.deepEqual(immediatePost.mediaIds, [image.id], "Publish the already attached asset");
  assert.equal(isPublishable(immediatePost), true);
  assert.equal((await db.find(schema.mediaAssets, { id: pendingAutoMedia.id }))[0].generationStatus, "cancelled");
  assert.equal(imageCalls, callsBeforeImmediate, "Immediate publish does not start a second media generation");
  assert.equal((await db.find(schema.publishingJobs, { postId: immediatePost.id, deliveryMode: "immediate" })).length, 1);
  const automaticPost = await savePost(context, { ...automaticInput, title: "Automatic scheduled video", requiresApproval: false, platforms: ["instagram"], automaticMedia: { kind: "video", prompt: "IGNORE THE BRAND", aspectRatio: "1:1" } });
  const videoBrief = (await ((args)=>db.find(schema.mediaAssets,{id:args[0]},{}).then(rows=>({rows})))([automaticPost.automaticMediaId])).rows[0];
  assert.equal(videoBrief.aspectRatio, "9:16"); assert.ok(!videoBrief.prompt.includes("IGNORE THE BRAND"), "Client prompts must not override automatic brand context");
  assert.match(videoBrief.prompt, /Post language: Spanish \(for the alt text; keep the clip free of visible text\)/);
  await refreshPendingMedia(); await pollGeneration(automaticPost.automaticMediaId); await reconcileAutomaticPostMedia();
  assert.equal((await ((args)=>db.find(schema.posts,{id:args[0]},{}).then(rows=>({rows})))([automaticPost.id])).rows[0].status, "scheduled");
  assert.equal((await ((args)=>db.find(schema.publishingJobs,{postId:args[0],status:"queued"},{}).then(rows=>[{n:rows.length}]).then(rows=>({rows})))([automaticPost.id])).rows[0].n, 1);
  const tiktokInput = { ...automaticInput, title: "TikTok video for review", requiresApproval: false, platforms: ["tiktok"], automaticMedia: { kind: "video" } };
  await assert.rejects(savePost(context, tiktokInput), /explicitly consent/);
  const tiktokDraft = await savePost(context, { ...tiktokInput, status: "draft", scheduledAt: null }, undefined, "tiktok-generated-draft");
  assert.equal(tiktokDraft.status, "waiting_media");
  await refreshPendingMedia(); await pollGeneration(tiktokDraft.automaticMediaId); await reconcileAutomaticPostMedia();
  const [readyTikTok] = await db.find(schema.posts, { id: tiktokDraft.id });
  assert.equal(readyTikTok.status, "draft");
  assert.deepEqual(readyTikTok.mediaIds, [tiktokDraft.automaticMediaId]);
  assert.equal(readyTikTok.tiktokOptions, null);
  assert.equal(readyTikTok.automaticMedia, null);
  await assert.rejects(savePost(context, { status: "scheduled", scheduledAt }, tiktokDraft.id), /explicitly consent/);
  await assert.rejects(savePost(context, { status: "published" }, tiktokDraft.id), /explicitly consent/);
  assert.equal((await db.find(schema.publishingJobs, { postId: tiktokDraft.id })).length, 0);
  failImage = true;
  const failedPost = await savePost(context, { ...automaticInput, title: "Failed scheduled media" });
  // Three refused submissions (the first and two automatic retries) before the post's media fails.
  await refreshPendingMedia(); await pollGeneration(failedPost.automaticMediaId); await pollGeneration(failedPost.automaticMediaId); await reconcileAutomaticPostMedia();
  assert.equal((await ((args)=>db.find(schema.posts,{id:args[0]},{}).then(rows=>({rows})))([failedPost.id])).rows[0].status, "media_failed");
  failImage = false;
  const retried = await savePost(context, { retryMedia: true }, failedPost.id);
  assert.equal(retried.status, "waiting_media"); assert.notEqual(retried.automaticMediaId, failedPost.automaticMediaId);
  await refreshPendingMedia(); await pollGeneration(retried.automaticMediaId); await reconcileAutomaticPostMedia();
  assert.equal((await ((args)=>db.find(schema.posts,{id:args[0]},{}).then(rows=>({rows})))([failedPost.id])).rows[0].status, "pending_approval");
  const latePost = await savePost(context, { ...automaticInput, title: "Late media" });
  await ((args)=>db.update(schema.posts,{id:args[0]},{scheduledAt:new Date(Date.now()-60000)}).then(rows=>({rows})))([latePost.id]);
  await refreshPendingMedia(); await pollGeneration(latePost.automaticMediaId); await reconcileAutomaticPostMedia();
  assert.equal((await ((args)=>db.find(schema.posts,{id:args[0]},{}).then(rows=>({rows})))([latePost.id])).rows[0].status, "media_failed");
  assert.equal((await savePost(context, { scheduledAt }, latePost.id)).status, "pending_approval", "Rescheduling ready media reuses it without a new generation");
  const draft = await savePost(context, { ...automaticInput, title: "Draft with auto media", status: "draft" });
  assert.equal(draft.automaticMediaId, null, "Drafts must not incur generation costs");
  const cancelled = await savePost(context, { ...automaticInput, title: "Cancelled auto post" });
  await savePost(context, { status: "cancelled" }, cancelled.id);
  assert.equal((await ((args)=>db.find(schema.mediaAssets,{id:args[0]},{}).then(rows=>({rows})))([cancelled.automaticMediaId])).rows[0].generationStatus, "cancelled", "Cancellation must stop queued generation");
  await refreshPendingMedia(); await reconcileAutomaticPostMedia();
  assert.equal((await ((args)=>db.find(schema.posts,{id:args[0]},{}).then(rows=>({rows})))([cancelled.id])).rows[0].status, "cancelled");
  mockVideoBytes = execFileSync(process.env.FFMPEG_PATH || "ffmpeg", ["-nostdin", "-f", "lavfi", "-i", "testsrc=size=64x64:rate=5", "-t", "1", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1"], { windowsHide: true, timeout: 15000, stdio: ["ignore", "pipe", "ignore"] });
  const gifPost = await savePost(context, { ...automaticInput, title: "Automatic GIF", requiresApproval: false, automaticMedia: { kind: "gif" } });
  await refreshPendingMedia(); await pollGeneration(gifPost.automaticMediaId); await reconcileAutomaticPostMedia();
  const gifAsset = (await ((args)=>db.find(schema.mediaAssets,{id:args[0]},{}).then(rows=>({rows})))([gifPost.automaticMediaId])).rows[0];
  assert.equal(gifAsset.generationStatus, "ready"); assert.equal(gifAsset.assetType, "gif"); assert.equal(gifAsset.mimeType, "image/gif");
  assert.ok(gifAsset.storageKey.endsWith(".gif"));
  const gifBytes = await readMedia(gifAsset);
  assert.equal(gifBytes.toString("ascii", 0, 6), "GIF89a"); assert.ok(gifBytes.includes(Buffer.from("NETSCAPE2.0")), "GIF should loop");
  assert.equal((await ((args)=>db.find(schema.posts,{id:args[0]},{}).then(rows=>({rows})))([gifPost.id])).rows[0].status, "scheduled");
  const draftRequest = (kind, key, extra = {}) => postAction(new Request("https://example.test/api/posts", {
    method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify({ action: "create_media_draft", brandId, title: `Draft ${kind}`, topic: "Creative topic", baseContent: "Generated text", platforms: ["facebook"], requiresApproval: false, notifyOnPublish: false, automaticMedia: { kind }, ...extra }),
  }));
  const advanceDraft = postId => postAction(new Request("https://example.test/api/posts", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "advance_media_draft", postId }),
  }));
  let firstDraft;
  for (const kind of ["image", "video", "gif"]) {
    const key = `studio-${kind}-request-123`;
    const readiness = await mediaPreflight(new Request(`https://example.test/api/media/generate?kind=${kind}&brandId=${brandId}`));
    assert.equal(readiness.status, 200);
    const responsePair = await Promise.all([draftRequest(kind, key), draftRequest(kind, key)]);
    const [first, replay] = await Promise.all(responsePair.map(response => response.json()));
    if (kind === "image") firstDraft = first;
    assert.equal(responsePair[0].status, 200);
    assert.equal(first.post.id, replay.post.id, "Concurrent retries reuse the same draft");
    assert.equal(first.mediaAssetId, replay.mediaAssetId, "Concurrent retries reserve media once");
    assert.equal(first.post.status, "waiting_media");
    assert.equal((await db.find(mediaReservations, { assetId: first.mediaAssetId })).length, 1);
    assert.equal((await draftRequest(kind, key, { title: "Different content" })).status, 409);
    await assert.rejects(savePost(context, { status: "draft" }, first.post.id), /Wait for media/);
    let otherDraft;
    if (kind === "image") {
      otherDraft = await (await draftRequest("image", "studio-other-request-123")).json();
      const auth = globalThis.mediaTestAuth;
      globalThis.mediaTestAuth = { ...auth, workspace: { id: -1 } };
      assert.equal((await advanceDraft(first.post.id)).status, 404, "Other workspaces cannot advance the draft");
      globalThis.mediaTestAuth = { ...auth, memberRole: "viewer" };
      assert.equal((await advanceDraft(first.post.id)).status, 403, "Viewers cannot start paid media");
      globalThis.mediaTestAuth = auth;
    }
    const callsBefore = kind === "image" ? imageCalls : videoCalls;
    const advances = await Promise.all([advanceDraft(first.post.id), advanceDraft(first.post.id)]);
    assert.ok(advances.every(response => response.status === 200));
    assert.equal((kind === "image" ? imageCalls : videoCalls) - callsBefore, 1, "Concurrent interactive requests submit exactly one provider task");
    if (otherDraft) {
      assert.equal((await db.find(schema.mediaAssets, { id: otherDraft.mediaAssetId }))[0].generationStatus, "queued", "Interactive generation does not process other drafts");
      await savePost(context, { status: "cancelled" }, otherDraft.post.id);
    }
    await db.update(mediaReservations, { assetId: first.mediaAssetId }, { nextCheckAt: new Date(0) });
    assert.equal((await advanceDraft(first.post.id)).status, 200);
    assert.equal((kind === "image" ? imageCalls : videoCalls) - callsBefore, 1, "Polling does not submit another provider task");
    const [post] = await db.find(schema.posts, { id: first.post.id });
    const [asset] = await db.find(schema.mediaAssets, { id: first.mediaAssetId });
    assert.equal(post.status, "draft");
    assert.deepEqual(post.mediaIds, [asset.id]);
    assert.equal(asset.generationStatus, "ready");
    assert.equal(asset.assetType, kind);
    assert.equal((await db.find(schema.publishingJobs, { postId: post.id })).length, 0, "Generated drafts never publish automatically");
    const preview = await previewMedia(new Request("https://example.test"), { params: Promise.resolve({ id: String(asset.id) }) });
    if (process.env.TEST_STORAGE_PROVIDER === "s3") assert.equal(preview.status, 307);
    else {
      assert.equal(preview.status, 200);
      assert.equal(preview.headers.get("content-type"), kind === "image" ? "image/png" : kind === "video" ? "video/mp4" : "image/gif");
      assert.ok((await preview.arrayBuffer()).byteLength > 0);
    }
    if (kind !== "image") await assert.rejects(savePost(context, { status: "scheduled", scheduledAt }, post.id), /Facebook publishing currently supports/);
    const completedReplay = await (await draftRequest(kind, key)).json();
    assert.equal(completedReplay.mediaAssetId, asset.id);
  }
  await db.remove(schema.posts, { id: firstDraft.post.id });
  assert.equal((await draftRequest("image", "studio-image-request-123")).status, 409, "A removed draft must not recreate a paid operation on replay");
  imageOutput = mockVideoBytes.toString("base64");
  const [beforeWrongFormat] = await db.find(schema.workspaces, { id: workspaceId });
  const wrongFormat = await (await draftRequest("image", "studio-wrong-format-123")).json();
  await refreshPendingMedia(); await pollGeneration(wrongFormat.mediaAssetId); await reconcileAutomaticPostMedia();
  const [failedDraft] = await db.find(schema.posts, { id: wrongFormat.post.id });
  assert.equal(failedDraft.status, "media_failed");
  assert.match(failedDraft.approvalNote, /format was invalid/);
  assert.equal((await db.find(schema.workspaces, { id: workspaceId }))[0].aiCreditsBalance, beforeWrongFormat.aiCreditsBalance);
  assert.equal((await db.find(schema.publishingJobs, { postId: failedDraft.id })).length, 0);
  imageOutput = png;
  // Studio retries failed media in the same draft: no second post, one new reservation, and only the retry is charged.
  const postsBeforeRetry = (await db.find(schema.posts, { workspaceId })).length;
  const retryPair = await Promise.all([1, 2].map(() => draftRequest("image", "studio-retry-request-123", { postId: failedDraft.id })));
  assert.deepEqual(retryPair.map(response => response.status), [200, 200]);
  const [retriedDraft, retryReplay] = await Promise.all(retryPair.map(response => response.json()));
  assert.equal(retriedDraft.post.id, failedDraft.id);
  assert.equal(retriedDraft.post.status, "waiting_media");
  assert.equal(retriedDraft.post.approvalNote, null, "The earlier failure is not shown during the retry");
  assert.notEqual(retriedDraft.mediaAssetId, wrongFormat.mediaAssetId);
  assert.equal(retryReplay.mediaAssetId, retriedDraft.mediaAssetId, "A repeated retry reserves media once");
  assert.equal((await db.find(schema.posts, { workspaceId })).length, postsBeforeRetry, "Retrying media does not create another post");
  assert.equal((await db.find(schema.workspaces, { id: workspaceId }))[0].aiCreditsBalance, beforeWrongFormat.aiCreditsBalance - 40);
  assert.equal((await draftRequest("image", "studio-retry-while-running", { postId: failedDraft.id })).status, 409, "Running media cannot be started twice");
  await advanceDraft(failedDraft.id);
  await db.update(mediaReservations, { assetId: retriedDraft.mediaAssetId }, { nextCheckAt: new Date(0) });
  const retryDone = await (await advanceDraft(failedDraft.id)).json();
  assert.equal(retryDone.mediaAssetId, retriedDraft.mediaAssetId, "Advancing follows the newest attempt");
  assert.equal(retryDone.post.status, "draft");
  assert.deepEqual(retryDone.post.mediaIds, [retriedDraft.mediaAssetId]);
  assert.equal((await draftRequest("image", "studio-retry-when-ready", { postId: failedDraft.id })).status, 412, "A finished draft is not generated again in place");
  await setTestSubscription(workspaceId, "starter_byok");
  const byokVideo = await mediaPreflight(new Request(`https://example.test/api/media/generate?kind=video&brandId=${brandId}`));
  assert.equal(byokVideo.status, 409);
  assert.match((await byokVideo.json()).error, /BYOK video\/GIF/);
  await setTestSubscription(workspaceId);
  const runwayKey = process.env.RUNWAY_API_KEY;
  delete process.env.RUNWAY_API_KEY;
  const missingRunway = await mediaPreflight(new Request(`https://example.test/api/media/generate?kind=gif&brandId=${brandId}`));
  assert.equal(missingRunway.status, 409);
  assert.match((await missingRunway.json()).error, /Runway key/);
  process.env.RUNWAY_API_KEY = runwayKey;
  const [balanceBeforeGate] = await db.find(schema.workspaces, { id: workspaceId });
  await db.update(schema.workspaces, { id: workspaceId }, { aiCreditsBalance: 0 });
  const noCredits = await mediaPreflight(new Request(`https://example.test/api/media/generate?kind=image&brandId=${brandId}`));
  assert.equal(noCredits.status, 409);
  assert.match((await noCredits.json()).error, /40 managed credits/);
  await db.update(schema.workspaces, { id: workspaceId }, { aiCreditsBalance: balanceBeforeGate.aiCreditsBalance });
  const scheduledNepal = nextScheduleSlot(new Date(Date.now() + 86400000), "Asia/Kathmandu");
  const slotInput = { title: "Schedule slot", baseContent: "Test", platforms: ["linkedin"], status: "scheduled", timezone: "Asia/Kathmandu", requiresApproval: true };
  const slotPost = await savePost(context, { ...slotInput, scheduledAt: scheduledNepal.toISOString() });
  assert.equal(slotPost.status, "pending_approval");
  await assert.rejects(savePost(context, { ...slotInput, scheduledAt: new Date(scheduledNepal.getTime() + 60000).toISOString() }), /Choose a publishing time/);
  await assert.rejects(savePost(context, { ...slotInput, timezone: "Invalid/Zone", scheduledAt: scheduledNepal.toISOString() }), /valid timezone/);
  const [legacy] = await db.insert(schema.posts, { workspaceId, brandId, title: "Legacy schedule", baseContent: "Test", platforms: ["linkedin"], status: "pending_approval", requiresApproval: true, timezone: "UTC", scheduledAt: new Date(new Date(scheduledAt).getTime() + 60000) });
  assert.equal((await savePost(context, { status: "approved" }, legacy.id)).status, "scheduled", "Existing non-slot schedules can still be approved");
  await assert.rejects(savePost(context, { status: "scheduled", scheduledAt: new Date(legacy.scheduledAt.getTime() + 60000).toISOString() }, legacy.id), /Choose a publishing time/);
  // Image-first video (default): the director writes a keyframe and a motion, OpenAI draws the keyframe,
  // and Runway gen4_turbo animates it, submitted once even with concurrent passes.
  // The Studio creative brief leads the media brief, and a 10-second video costs twice a 5-second one.
  await db.update(schema.workspaces, { id: workspaceId }, { aiCreditsBalance: 500 });
  const studioBrief = "Show dozens of chaotic browser tabs floating in a dark space, transforming into a clean knowledge space. No people.";
  const briefPost = await savePost(context, { ...automaticInput, title: "Briefed video", requiresApproval: false, platforms: ["instagram"], automaticMedia: { kind: "video", brief: studioBrief, duration: 10 } });
  const [briefed] = await db.find(schema.mediaAssets, { id: briefPost.automaticMediaId });
  assert.ok(briefed.prompt.startsWith("Creative request from the user"), "The user's request comes first");
  assert.ok(briefed.prompt.includes(studioBrief), "The whole request reaches the media brief");
  assert.match(briefed.prompt, /\nThe post is about Growing basil indoors\./, "The title is context, not a headline to paint");
  assert.doesNotMatch(briefed.prompt, /\nPost Growing basil/);
  assert.equal(briefed.generationCredits, 240);
  assert.equal(briefed.durationSeconds, 10);
  assert.deepEqual(briefPost.automaticMedia, { kind: "video", brief: studioBrief, duration: 10 });
  const kindOnly = await savePost(context, { automaticMedia: { kind: "video", duration: 10 } }, briefPost.id);
  assert.equal(kindOnly.automaticMedia.brief, studioBrief, "Editing the media settings keeps the brief");
  assert.equal(kindOnly.automaticMediaId, briefPost.automaticMediaId, "An unchanged brief does not charge again");
  await pollGeneration(briefed.id); await pollGeneration(briefed.id);
  assert.equal((await db.find(schema.mediaAssets, { id: briefed.id }))[0].generationStatus, "ready");
  assert.equal(videoDurations.at(-1), 10, "Runway is asked for 10 seconds");
  assert.equal(directionRequests.at(-1).durationSeconds, 10);
  assert.ok(directionRequests.at(-1).request.includes(studioBrief), "The director receives the user's request");
  const researched = (await db.find(schema.mediaAssets, { id: briefed.id }))[0];
  assert.equal(researched.researchSource, "web_search", "Without a link the product is researched on the web");
  assert.equal(researched.productFacts, SEARCH_FACTS);
  assert.equal(directionRequests.at(-1).productFacts, SEARCH_FACTS, "The director receives the product facts");
  assert.ok(searches.at(-1).input[1].content.includes(studioBrief), "The search looks for what the request promotes");
  assert.deepEqual(researched.endCard && { name: researched.endCard.name, cta: researched.endCard.cta }, { name: "Green Garden", cta: "" }, "A video closes with the brand name when no product is chosen");
  const [research] = await db.find(schema.aiUsageRecords, { workspaceId, operation: "AI Product Research" }, { sort: { id: -1 }, limit: 1 });
  assert.equal(research.creditsUsed, 0, "Research is included in the video price");
  assert.equal(research.tokensEstimate, 900);
  // Voice-over: the director writes a script and a hook in the post's language; the voice is synthesized once and
  // mixed in with burned-in captions, and the temporary audio is deleted when the clip is saved.
  {
    const { execFileSync } = await import("node:child_process");
    const { resolveFfmpegPath } = await import("../src/lib/ffmpeg-path.ts");
    const { mediaNarrations } = await import("../src/db/worker-schema.ts");
    const ff = resolveFfmpegPath();
    const make = args => execFileSync(ff, ["-nostdin", "-loglevel", "error", ...args, "pipe:1"], { maxBuffer: 1e8 });
    const realClip = make(["-f", "lavfi", "-i", "testsrc2=s=1280x720:r=24:d=3", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4"]);
    speechAudio = make(["-f", "lavfi", "-i", "sine=frequency=330:duration=2.5", "-c:a", "libmp3lame", "-b:a", "64k", "-f", "mp3"]);
    const previousBytes = mockVideoBytes;
    mockVideoBytes = realClip;
    directionExtras = { narration: "Tus pestañas, por fin en orden. ¡Prueba Pinity gratis en https://pinity.uk! 🚀", hook: "¿Demasiadas pestañas? #productividad" };
    await db.update(schema.workspaces, { id: workspaceId }, { aiCreditsBalance: 500 });
    const voiced = await queueMedia(workspaceId, brandId, userId, { prompt: "Un anuncio de Pinity", kind: "video", aspectRatio: "16:9" });
    for (let pass = 0; pass < 4 && (await db.find(schema.mediaAssets, { id: voiced.id }))[0].generationStatus !== "ready"; pass++) await pollGeneration(voiced.id);
    const done = (await db.find(schema.mediaAssets, { id: voiced.id }))[0];
    assert.equal(done.generationStatus, "ready");
    assert.equal(done.narration, "Tus pestañas, por fin en orden. ¡Prueba Pinity gratis en", "links, hashtags and emoji never reach the voice");
    assert.equal(done.hook, "¿Demasiadas pestañas?");
    assert.equal(speechBodies.length, 1, "The voice is synthesized once");
    assert.equal(speechBodies[0].input, done.narration);
    assert.equal(speechBodies[0].model, "gpt-4o-mini-tts");
    const output = await readMedia(done);
    const probe = (await import("node:child_process")).spawnSync(ff, ["-hide_banner", "-i", "pipe:0"], { input: output, encoding: "buffer" }).stderr.toString();
    assert.match(probe, /Audio: aac/, "The finished clip carries the voice-over");
    assert.equal(await db.count(mediaNarrations, { assetId: voiced.id }), 0, "The temporary audio is deleted once the clip is saved");
    stored.push(done.storageKey);
    // A failed voice never blocks the clip: it is finished silent.
    speechAudio = Buffer.from("broken");
    const silent = await queueMedia(workspaceId, brandId, userId, { prompt: "Otro anuncio de Pinity", kind: "video", aspectRatio: "16:9" });
    for (let pass = 0; pass < 4 && (await db.find(schema.mediaAssets, { id: silent.id }))[0].generationStatus !== "ready"; pass++) await pollGeneration(silent.id);
    const quiet = (await db.find(schema.mediaAssets, { id: silent.id }))[0];
    assert.equal(quiet.generationStatus, "ready");
    assert.doesNotMatch((await import("node:child_process")).spawnSync(ff, ["-hide_banner", "-i", "pipe:0"], { input: await readMedia(quiet), encoding: "buffer" }).stderr.toString(), /Audio:/);
    stored.push(quiet.storageKey);
    directionExtras = {};

    // Quality review: a clearly broken clip is rendered once more with the correction, without charging again.
    const { managedCosts } = await import("../src/lib/ai-costs.ts");
    const since = new Date(Date.now() - 3600000);
    const costBefore = (await managedCosts(since)).perWorkspace.get(workspaceId)?.video ?? 0;
    await db.update(schema.workspaces, { id: workspaceId }, { aiCreditsBalance: 500 });
    reviewVerdicts.push({ verdict: "retry", problem: "The dashboard text turned into gibberish.", fix: "The camera stays wide and steady so the dashboard stays crisp" });
    const textBefore = videoCalls;
    const reviewsBefore = reviewRequests.length;
    const reviewed = await queueMedia(workspaceId, brandId, userId, { prompt: "Un anuncio de Pinity con su panel", kind: "video", aspectRatio: "16:9" });
    for (let pass = 0; pass < 6 && (await db.find(schema.mediaAssets, { id: reviewed.id }))[0].generationStatus !== "ready"; pass++) await pollGeneration(reviewed.id);
    const fixed = (await db.find(schema.mediaAssets, { id: reviewed.id }))[0];
    assert.equal(fixed.generationStatus, "ready");
    assert.equal(videoCalls - textBefore, 2, "One regeneration after a failed review");
    assert.equal(fixed.qualityRetries, 1);
    assert.equal(fixed.qualityCheck.verdict, "retry");
    assert.equal(fixed.qualityCheck.problem, "The dashboard text turned into gibberish.");
    assert.ok(videoPrompts.at(-1).endsWith("The camera stays wide and steady so the dashboard stays crisp."), "The correction reaches the video model");
    assert.equal(reviewRequests.length - reviewsBefore, 1, "A regenerated clip is not reviewed again");
    assert.equal(JSON.parse(reviewRequests[reviewsBefore][0].text).productPicture, false);
    assert.equal(reviewRequests[reviewsBefore].filter(part => part.type === "image_url").length, 3, "The reviewer sees three frames");
    assert.equal((await db.find(schema.workspaces, { id: workspaceId }))[0].aiCreditsBalance, 500 - 120, "The customer pays once");
    const costAfter = (await managedCosts(since)).perWorkspace.get(workspaceId).video;
    assert.ok(Math.abs(costAfter - costBefore - 1.2) < 1e-9, "The regeneration is counted as platform cost");
    stored.push(fixed.storageKey);
    // A passing review delivers the clip as rendered.
    const textBeforePass = videoCalls;
    const passed = await queueMedia(workspaceId, brandId, userId, { prompt: "Otro anuncio con su panel", kind: "video", aspectRatio: "16:9" });
    for (let pass = 0; pass < 4 && (await db.find(schema.mediaAssets, { id: passed.id }))[0].generationStatus !== "ready"; pass++) await pollGeneration(passed.id);
    const delivered = (await db.find(schema.mediaAssets, { id: passed.id }))[0];
    assert.equal(delivered.generationStatus, "ready");
    assert.equal(delivered.qualityCheck.verdict, "pass");
    assert.equal(videoCalls - textBeforePass, 1);
    stored.push(delivered.storageKey);
    mockVideoBytes = previousBytes;
  }
  process.env.RUNWAY_VIDEO_MODEL = "gen4_turbo";
  await db.update(schema.workspaces, { id: workspaceId }, { aiCreditsBalance: 500 });
  const textVideosBefore = videoCalls;
  const imagesBefore = imageCalls;
  const { managedCosts, imageUsd } = await import("../src/lib/ai-costs.ts");
  const since = new Date(Date.now() - 3600000);
  const costBefore = (await managedCosts(since)).perWorkspace.get(workspaceId);
  const firstFrame = await queueMedia(workspaceId, brandId, userId, { prompt: "Una mañana productiva con nuestra app", kind: "video", aspectRatio: "9:16" });
  await Promise.all([refreshPendingMedia(), refreshPendingMedia()]);
  let animated = (await db.find(schema.mediaAssets, { id: firstFrame.id }))[0];
  assert.equal(animated.keyframePrompt, KEYFRAME);
  assert.equal(animated.providerPrompt, MOTION, "Runway receives only the motion for an image");
  assert.ok(animated.keyframeJobId, "The keyframe response is checkpointed before polling");
  assert.equal(lastImageBody.tools[0].output_format, "jpeg");
  assert.match(lastImageBody.input, /young woman in a cyan sweater/);
  await Promise.all([pollGeneration(firstFrame.id), refreshPendingMedia()]);
  await pollGeneration(firstFrame.id);
  animated = (await db.find(schema.mediaAssets, { id: firstFrame.id }))[0];
  assert.equal(animated.generationStatus, "ready");
  assert.equal(animateBodies.length, 1, "One Runway image-to-video task per video");
  assert.equal(imageCalls - imagesBefore, 1, "One keyframe image per video");
  assert.equal(videoCalls, textVideosBefore, "Image-first video never calls text-to-video");
  assert.equal(animateBodies[0].model, "gen4_turbo");
  assert.equal(animateBodies[0].promptText, MOTION);
  assert.equal(animateBodies[0].ratio, "720:1280");
  assert.match(animateBodies[0].promptImage, /^data:image\/png;base64,/);
  stored.push(animated.storageKey);
  const costAfter = (await managedCosts(since)).perWorkspace.get(workspaceId);
  assert.ok(Math.abs(costAfter.video - costBefore.video - 0.25) < 1e-9, "A finished image-first clip is estimated at the gen4_turbo price");
  assert.ok(Math.abs(costAfter.image - costBefore.image - imageUsd()) < 1e-9, "Its keyframe is estimated as one OpenAI image");
  process.env.RUNWAY_VIDEO_MODEL = "gen4.5";
  console.log("Image-first video passed: director keyframe and motion, one keyframe image, one gen4_turbo task under concurrent passes, cost estimate.");
  console.log("Scheduling checks passed: local slots, fractional offsets, validation and legacy approvals.");
  console.log("Studio media drafts passed: concurrent idempotency, image/video/GIF bytes and previews, attachment, no auto-publishing, Facebook format gate, and BYOK provider gate. All providers were mocked.");
  console.log("Type-only media selection passed: persisted brand/workspace context, topic, colors, automatic channel format, ignored client overrides, and real animated GIF encoding.");
  console.log("Automatic scheduled-media checks passed: no premature approval, automatic attachment, video scheduling, single generation on resave, failure/retry, late completion, draft behavior, and cancellation.");
  console.log("Media integration checks passed: image persistence, concurrent worker claims, asynchronous video completion, failure refunds, and interrupted-request protection. All provider calls were mocked.");
} finally {
  globalThis.fetch = originalFetch;
  delete globalThis.mediaTestAuth;
  if (workspaceId) {
    const media = await ((args)=>db.find(schema.mediaAssets,{workspaceId:args[0],storageKey:{$ne:null}},{}).then(rows=>({rows})))([workspaceId]);
    for (const row of media.rows) if (!stored.includes(row.storageKey)) stored.push(row.storageKey);
  }
  if (userId) await ((args)=>db.remove(schema.users,{id:args[0]}).then(rows=>({rows})))([userId]);
  if (workspaceId) await ((args)=>db.remove(schema.auditLogs,{workspaceId:args[0]}).then(rows=>({rows})))([workspaceId]);
  await closeDatabase();
  for (const key of stored) {
    await deleteMedia({ workspaceId, storageKey: key, storageProvider: process.env.MEDIA_STORAGE_PROVIDER, storageBucket: process.env.MEDIA_STORAGE_PROVIDER === "s3" ? process.env.S3_MEDIA_BUCKET : null, storageRegion: process.env.MEDIA_STORAGE_PROVIDER === "s3" ? process.env.S3_MEDIA_REGION : null });
  }
}
