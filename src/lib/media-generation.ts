import { db } from "@/db";
import { aiConfigurations, brands, mediaAssets, workspaces, aiUsageRecords, type MediaAssetsDocument } from "@/db/schema";
import { mediaReservations, type MediaReservation } from "@/db/worker-schema";
import { decryptSecret } from "./crypto";
import { WorkflowError } from "./post-policy";
import { storeMedia, deleteMedia, readMedia, detectMedia, readLimitedResponse, checkMediaStorageCredentials, MediaStorageError } from "./media-storage";
import { assertBrandEntitlement, getWorkspaceEntitlements } from "./entitlements";
import { credentialVersion, validCreditBalance, validReservationCredits } from "./ai-request-policy";
import { deadlineSignal, hasTime, type WorkerOptions } from "./worker-budget";
import { getCreditEpoch } from "./subscriptions";
import { reserveCredits, restoreCredits } from "./ai-credit-wallet";
import { verifyGifEncoder, videoToGif } from "./gif-generation";
import { assertManagedAiAvailable } from "./ai-costs";
import { backgroundImageModelSupported, backgroundImageResult, configuredImageModel, configuredImageQuality, pollBackgroundImage, submitBackgroundImage } from "./openai-background-images";
import { withWorkerDeadline } from "./worker-network";
import { mediaDiagnostic } from "./media-diagnostics";
import { getMediaStorageConfig } from "./media-storage-config";
import { directVideoPrompt, fallbackDirection } from "./video-direction";
import { composeVideo, type EndCard } from "./video-end-card";
import { discardNarration, prepareNarration, readyNarration } from "./video-narration";
import { reviewVideoQuality, sampleFrames } from "./video-quality";
import { mediaNarrations } from "@/db/worker-schema";
import { researchProduct } from "./product-research";
import { composeOpeningFrame, imagePreview } from "./video-frame";
import { fetchPublicImage } from "./website-snapshot";
import { effectiveAiMode } from "./trial-credits";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
function assertMediaStorageConfigured() {
  try { return getMediaStorageConfig(); }
  catch { throw new WorkflowError("Media storage is not configured correctly. Contact an administrator before generating media.", 409); }
}
async function resolveMediaMode(connection: Pick<Transaction, "find">, workspaceId: number) {
  const { plan } = await getWorkspaceEntitlements(workspaceId, connection as Transaction);
  const [config] = await connection.find(aiConfigurations, { workspaceId });
  const [workspace] = await connection.find(workspaces, { id: workspaceId });
  return { config, plan, mode: effectiveAiMode(plan, workspace, config) };
}
/** Whether this workspace can generate video and GIFs: only with Managed AI and a configured video provider. */
/**
 * The Runway model for video and GIF. gen4.5 (default) is text-to-video, about USD 0.60 per 5 seconds: it follows
 * camera moves and transformations described in the request. gen4_turbo (RUNWAY_VIDEO_MODEL=gen4_turbo) animates a
 * keyframe image drawn first by the OpenAI image model, about USD 0.07 + 0.25 per 5 seconds, with less motion.
 */
export function runwayVideoModel() {
  return process.env.RUNWAY_VIDEO_MODEL?.trim() === "gen4_turbo" ? "gen4_turbo" : "gen4.5";
}
/** Managed credits for one generation: video is priced per 5 seconds (USD 0.60 at Runway gen4.5), GIFs last 5 seconds. */
export function mediaCredits(kind: "image" | "video" | "gif", duration: 5 | 10 = 5) {
  return kind === "image" ? 40 : kind === "video" ? 120 * (duration / 5) : 120;
}
export const imageFirstVideo = (model: string) => model === "gen4_turbo";
/** Extra attempts for an image whose submission OpenAI refused with 429/5xx or answered too slowly. */
export const IMAGE_SUBMIT_RETRIES = 2;
const transientSubmission = (error: unknown) => error instanceof Error &&
  (["TimeoutError", "AbortError"].includes(error.name) || /image submission returned HTTP (429|5\d\d)\b/.test(error.message));
function imageFirstReady() {
  return !!process.env.OPENAI_API_KEY && backgroundImageModelSupported(configuredImageModel());
}
export async function videoGenerationAvailable(workspaceId: number) {
  const { mode, plan } = await resolveMediaMode(db, workspaceId);
  return mode === "managed" && plan.slug !== "free" && !!process.env.RUNWAY_API_KEY && (!imageFirstVideo(runwayVideoModel()) || imageFirstReady());
}
async function mediaPayer(tx: Transaction, workspaceId: number, kind: string) {
  const { config, mode, plan } = await resolveMediaMode(tx, workspaceId);
  if (!["byok", "managed"].includes(mode)) throw new WorkflowError("Invalid AI billing mode.", 409);
  // Trial credits cover text and images; video and GIFs (the real cost) are part of the paid plans.
  if (kind !== "image" && plan.slug === "free") throw new WorkflowError("AI video and GIFs are included in the paid plans. No credits were charged.", 403);
  if (kind !== "image" && mode === "byok") throw new WorkflowError("BYOK video/GIF generation is not supported. No managed provider will be charged.", 409);
  const billingMode = mode as "byok" | "managed";
  const raw = kind === "image" ? billingMode === "byok" ? config?.encryptedApiKey : process.env.OPENAI_API_KEY : process.env.RUNWAY_API_KEY;
  const key = kind === "image" && billingMode === "byok" ? raw && decryptSecret(raw) : raw;
  if (!key || !raw) throw new WorkflowError(kind === "image" ? "Configure a valid OpenAI key before generating images." : "Managed video requires an administrator-configured Runway key.", 409);
  const model = kind === "image" ? configuredImageModel() : runwayVideoModel();
  if (kind !== "image" && imageFirstVideo(model) && !imageFirstReady()) throw new WorkflowError("Video starts from an AI image: configure the managed OpenAI key and a background image model, or set RUNWAY_VIDEO_MODEL=gen4.5.", 409);
  const responseModel = kind === "image" && backgroundImageModelSupported(model) ? process.env.OPENAI_IMAGE_RESPONSE_MODEL || "gpt-5.2" : null;
  const transport = kind === "image" ? responseModel ? "openai_responses" as const : "openai_images" as const : "runway" as const;
  return { key, billingMode, model, responseModel, transport, credentialVersion: credentialVersion(billingMode, raw, model) };
}
function runwayHeaders(key: string) {
  return { Authorization: `Bearer ${key}`, "X-Runway-Version": "2024-11-06", "Content-Type": "application/json" };
}
export function mediaGenerationReadiness() {
  const model = configuredImageModel();
  const asynchronous = backgroundImageModelSupported(model);
  return {
    image: { configured: !!process.env.OPENAI_API_KEY, byokSupported: true, asynchronous,
      model, responseModel: asynchronous ? process.env.OPENAI_IMAGE_RESPONSE_MODEL || "gpt-5.2" : null,
      providerAccessVerified: false, boundedSynchronous: !asynchronous },
    video: { configured: !!process.env.RUNWAY_API_KEY && (!imageFirstVideo(runwayVideoModel()) || imageFirstReady()), asynchronous: true, byokSupported: false, model: runwayVideoModel(), imageFirst: imageFirstVideo(runwayVideoModel()) },
    gif: { supported: true, available: null, byokSupported: false,
      configuredPath: !!process.env.FFMPEG_PATH, bundledPackage: "ffmpeg-static",
      validation: "FFMPEG_PATH or the bundled FFmpeg executable is verified in the Next.js runtime before reserving credits; GIF encoding has a hard remaining-deadline timeout." },
  };
}
export async function checkMediaGeneration(workspaceId: number, brandId: number, kind: "image" | "video" | "gif", duration: 5 | 10 = 5) {
  let step = "brand_entitlement";
  try {
    await assertBrandEntitlement(workspaceId, brandId);
    step = "storage_configuration";
    const storage = assertMediaStorageConfigured();
    step = "storage_credentials";
    try { await checkMediaStorageCredentials(storage); }
    catch (error) {
      if (error instanceof MediaStorageError) throw new WorkflowError(error.message, error.status);
      throw error;
    }
    step = "workspace";
    const [workspace] = await db.find(workspaces, { id: workspaceId });
    if (!workspace) throw new WorkflowError("Workspace not found.", 404);
    step = "credit_balance";
    if (!Number.isSafeInteger(workspace.aiCreditsBalance) || workspace.aiCreditsBalance < 0)
      throw new WorkflowError("AI credit balance requires administrator reconciliation.", 409);
    step = "provider_configuration";
    const payer = await mediaPayer(db, workspaceId, kind);
    if (kind === "gif") {
      step = "gif_encoder";
      try { await verifyGifEncoder({ deadline: Date.now() + 2500 }); }
      catch { throw new WorkflowError("FFmpeg is unavailable in this Next.js runtime.", 409); }
    }
    step = "credit_allowance";
    const credits = payer.billingMode === "byok" ? 0 : mediaCredits(kind, duration);
    if (workspace.aiCreditsBalance < credits) throw new WorkflowError(`This generation requires ${credits} managed credits.`, 409);
    mediaDiagnostic("gate", { kind, provider: kind === "image" ? "openai" : "runway", billingMode: payer.billingMode, result: "allowed" });
    return { kind, provider: kind === "image" ? "openai" : "runway", billingMode: payer.billingMode, credits };
  } catch (error) {
    mediaDiagnostic("gate", { kind, provider: kind === "image" ? "openai" : "runway", result: "rejected", step, category: error instanceof WorkflowError ? "expected" : "unexpected" });
    throw error;
  }
}
async function saveGeneratedMedia(asset: MediaAssetsDocument, reservation: MediaReservation, bytes: Buffer, tokens = 0) {
  const detected = detectMedia(bytes);
  if (detected?.assetType !== asset.assetType || asset.assetType === "image" && detected.mimeType !== "image/jpeg") {
    mediaDiagnostic("storage", { kind: asset.assetType, result: "invalid_format" });
    throw new Error("The generated media format was invalid. Verify provider usage before requesting another generation.");
  }
  let stored: Awaited<ReturnType<typeof storeMedia>>;
  try { stored = await storeMedia(bytes, asset.workspaceId); }
  catch {
    mediaDiagnostic("storage", { kind: asset.assetType, result: "failed" });
    throw new Error("Generated media could not be stored. Verify storage settings and provider usage before requesting another generation.");
  }
  try {
    await db.transaction(async tx => {
      const [current] = await tx.find(mediaReservations, { id: reservation.id, status: "reserved" }, { lock: true });
      if (!current) throw new Error("Generation reservation is no longer active.");
      const [updated] = await tx.update(mediaAssets, { id: asset.id, workspaceId: asset.workspaceId, generationStatus: "processing" }, { ...stored, generationStatus: "ready", generationError: null });
      if (!updated) throw new Error("Generated media is no longer available.");
      await tx.update(mediaReservations, { id: current.id }, { status: "succeeded" });
      if (current.usageRecordId) await tx.update(aiUsageRecords, { id: current.usageRecordId, workspaceId: asset.workspaceId }, {
        executionSource: asset.assetType === "image" ? current.billingMode === "byok" ? "byok_live" : "openai_live" : "runway_live", tokensEstimate: tokens,
      });
    });
    mediaDiagnostic("storage", { kind: asset.assetType, result: "ready" });
  } catch (error) {
    mediaDiagnostic("storage", { kind: asset.assetType, result: "failed" });
    // A lost commit acknowledgement must not delete an object already attached by a committed transaction.
    const [persisted] = await db.find(mediaAssets, { id: asset.id, workspaceId: asset.workspaceId });
    if (persisted?.generationStatus === "ready" && persisted.storageKey === stored.storageKey) return;
    try { await deleteMedia({ workspaceId: asset.workspaceId, ...stored }); }
    catch { console.error("Generated media rollback cleanup failed", { assetId: asset.id }); }
    throw error;
  }
}
async function refundAsset(tx: Transaction, asset: MediaAssetsDocument, message: string, cancelled = false) {
  const [current] = await tx.find(mediaAssets, { id: asset.id, workspaceId: asset.workspaceId, generationStatus: { $in: cancelled ? ["queued"] : ["queued", "processing"] } }, { lock: true });
  if (!current) return;
  const [reservation] = await tx.find(mediaReservations, { assetId: asset.id }, { lock: true });
  if (reservation && reservation.status !== "reserved") return;
  const credits = reservation?.credits ?? current.generationCredits;
  validReservationCredits(credits, reservation?.billingMode || "managed");
  if (!Number.isSafeInteger(credits) || credits < 0 || credits !== current.generationCredits) throw new Error("Media credits require administrator reconciliation.");
  const [workspace] = await tx.find(workspaces, { id: current.workspaceId }, { lock: true });
  if (!workspace) return;
  validCreditBalance(workspace.aiCreditsBalance);
  const restored = reservation ? await restoreCredits(tx, workspace, credits, reservation.permanentAllocations, reservation.creditEpoch, await getCreditEpoch(current.workspaceId, tx)) : 0;
  const reason = !restored && credits ? `${message.replace(/Credits returned;?/g, "Reservation closed;")} Expired or unversioned credits are not carried into the current allowance.` : message;
  await tx.update(mediaAssets, { id: current.id, generationStatus: current.generationStatus }, { generationStatus: cancelled ? "cancelled" : "failed", generationError: reason, generationCredits: 0 });
  if (reservation) await tx.update(mediaReservations, { id: reservation.id }, { status: "refunded", refundedCredits: restored });
  if (reservation?.usageRecordId) await tx.update(aiUsageRecords, { id: reservation.usageRecordId, workspaceId: current.workspaceId }, { executionSource: cancelled ? "cancelled" : "failed" });
  if (credits) {
    await tx.insert(aiUsageRecords, { workspaceId: current.workspaceId, operation: restored ? "Media generation credit refund" : "Expired media reservation closed (no carryover)", billingMode: reservation?.billingMode || "managed", creditsUsed: -restored, model: reservation?.model || current.assetType, executionSource: !restored ? "expired_refund" : cancelled ? "cancelled" : "failed_refund", tokensEstimate: 0 });
  }
}
export async function cancelQueuedMedia(tx: Transaction, id: number, workspaceId: number) {
  const [asset] = await tx.find(mediaAssets, { id, workspaceId }, { lock: true });
  if (asset?.generationStatus === "queued") await refundAsset(tx, asset, "Generation cancelled.", true);
}
export async function queueMedia(workspaceId: number, brandId: number, userId: number, input: {
  prompt: string; kind: "image" | "video" | "gif"; aspectRatio: string; duration?: 5 | 10; endCard?: EndCard | null;
}, transaction?: Transaction) {
  const enqueue = async (tx: Transaction) => {
    const [workspace] = await tx.find(workspaces, { id: workspaceId }, { lock: true });
    if (!workspace) throw new WorkflowError("Workspace not found.", 404);
    await assertBrandEntitlement(workspaceId, brandId, tx);
    assertMediaStorageConfigured();
    validCreditBalance(workspace.aiCreditsBalance);
    const payer = await mediaPayer(tx, workspaceId, input.kind);
    if (payer.billingMode === "managed") await assertManagedAiAvailable(tx);
    if (input.kind === "gif") {
      try { await verifyGifEncoder({ deadline: Date.now() + 2500 }); }
      catch (error) { throw new WorkflowError(error instanceof Error ? error.message : "FFmpeg is unavailable in this Next.js runtime.", 409); }
    }
    const duration = input.kind === "video" && input.duration === 10 ? 10 : 5;
    const credits = payer.billingMode === "byok" ? 0 : mediaCredits(input.kind, duration);
    if (workspace.aiCreditsBalance < credits) throw new WorkflowError(`This generation requires ${credits} managed credits.`, 409);
    const permanentAllocations = await reserveCredits(tx, workspace, credits);
    const [asset] = await tx.insert(mediaAssets, { workspaceId, brandId, title: input.prompt.slice(0, 100), prompt: input.prompt, assetType: input.kind, aspectRatio: input.aspectRatio, durationSeconds: input.kind === "image" ? null : duration, endCard: input.kind === "video" ? input.endCard ?? null : null, url: "", generationStatus: "queued", generationCredits: credits, altText: input.prompt.slice(0, 500), isSampleData: false });
    const [usage] = await tx.insert(aiUsageRecords, { workspaceId, userId, operation: `Queued ${input.kind} generation`, billingMode: payer.billingMode, creditsUsed: credits, model: payer.model, executionSource: "queued", tokensEstimate: 0 });
    await tx.insert(mediaReservations, { workspaceId, assetId: asset.id, credits, billingMode: payer.billingMode, model: payer.model,
      transport: payer.transport, responseModel: payer.responseModel, usageRecordId: usage.id,
      credentialVersion: payer.credentialVersion, creditEpoch: await getCreditEpoch(workspaceId, tx), permanentAllocations });
    return asset;
  };
  return transaction ? enqueue(transaction) : db.transaction(enqueue);
}

/**
 * Before a queued video or GIF is sent to the video model, a language model rewrites its text as one filmable shot
 * (see video-direction.ts). Runs once per asset and before the claim, so a slow answer never leaves a half-submitted
 * job; if it fails, the original text is used. Returns null when there is not enough time left in this pass.
 */
async function directQueuedVideo(found: MediaAssetsDocument, model: string, deadline: number) {
  if (found.assetType === "image" || found.generationStatus !== "queued" || found.providerJobId) return found;
  if (found.providerPrompt) return found.productFrameUrl && !hasTime(deadline, 9000) ? null : found;
  let asset = found;
  // Research first, saved on its own, so a slow page or web search never shares a pass with the director.
  if (asset.productFacts == null) {
    if (!hasTime(deadline, 12000)) return null;
    const research = await researchProduct({ request: asset.prompt, workspaceId: asset.workspaceId, deadline: deadline - 1000 })
      .catch(() => ({ facts: "", source: "none" as const, images: [], logo: null }));
    const [saved] = await db.update(mediaAssets, { id: asset.id, generationStatus: "queued", providerJobId: null }, { productFacts: research.facts, researchSource: research.source, productImages: research.images, productLogoUrl: research.logo });
    mediaDiagnostic("research", { kind: asset.assetType, result: research.source });
    if (!saved) return null;
    asset = saved;
  }
  if (!hasTime(deadline, 11000)) return null;
  const [brand] = asset.brandId ? await db.find(brands, { id: asset.brandId, workspaceId: asset.workspaceId }) : [];
  const kind = asset.assetType as "video" | "gif";
  const imageFirst = imageFirstVideo(model);
  // The product's own pictures, for the director to look at and open the clip with (videos only: a GIF loops).
  const pictures = kind === "video" && !imageFirst ? await productPictures(asset.productImages ?? [], Math.min(Date.now() + 3000, deadline - 9500)) : [];
  let plan = fallbackDirection(asset.prompt, kind);
  let frame = -1;
  let altText = asset.altText;
  let narration: string | null = null;
  let hook: string | null = null;
  try {
    const direction = await directVideoPrompt({ workspaceId: asset.workspaceId, assetId: asset.id, kind: asset.assetType as "video" | "gif",
      aspectRatio: asset.aspectRatio, durationSeconds: asset.durationSeconds ?? 5, request: asset.prompt, productFacts: asset.productFacts ?? "", brand: brand ?? null, deadline: deadline - 1000, pictures });
    plan = direction;
    frame = direction.frame;
    altText = direction.altText || altText;
    narration = direction.narration || null;
    hook = direction.hook || null;
    mediaDiagnostic("direction", { kind: asset.assetType, result: "directed" });
  } catch {
    mediaDiagnostic("direction", { kind: asset.assetType, result: "fallback" });
  }
  const productFrameUrl = pictures[frame]?.url ?? null;
  mediaDiagnostic("frame", { kind: asset.assetType, pictures: pictures.length, result: productFrameUrl ? "product_picture" : "text_only" });
  const [updated] = await db.update(mediaAssets, { id: asset.id, generationStatus: "queued", providerJobId: null },
    { providerPrompt: imageFirst ? plan.motion : plan.scene, keyframePrompt: imageFirst ? plan.keyframe : null, motionPrompt: productFrameUrl ? `${plan.motion.replace(/[.\s]*$/, ".")} ${PRODUCT_FRAME_GUARD}` : null, productFrameUrl, altText, narration, hook });
  if (!updated || !hasTime(deadline, productFrameUrl ? 9000 : 7000)) return null;
  return updated;
}
/** Appended to every motion over a real product picture: up close, video models rewrite its interface text as gibberish. */
const PRODUCT_FRAME_GUARD = "The camera stays wide with the whole product in frame from start to end; the product, its screens and their text stay sharp and unchanged.";
/** Downloads the website pictures in parallel and makes a small preview of each; pictures that fail are skipped. */
async function productPictures(images: { url: string; alt: string }[], until: number) {
  if (!images.length || until - Date.now() < 1000) return [];
  const loaded = await Promise.all(images.slice(0, 4).map(async image => {
    const file = await fetchPublicImage(image.url, until).catch(() => null);
    const preview = file && await imagePreview(file.bytes, { deadline: until + 1000 }).catch(() => null);
    return preview && preview.width >= 400 && preview.height >= 250 ? { ...image, ...preview } : null;
  }));
  return loaded.filter(picture => picture !== null);
}
/** The chosen website picture fitted into the clip's shape, or null (the clip is then made from text). */
async function productOpeningFrame(asset: MediaAssetsDocument, deadline: number) {
  try {
    const image = await fetchPublicImage(asset.productFrameUrl!, Math.min(Date.now() + 3000, deadline - 5500));
    return image ? await composeOpeningFrame(image.bytes, { portrait: asset.aspectRatio === "9:16", deadline: deadline - 5000 }) : null;
  } catch { return null; }
}
/**
 * Image-first video: draw the keyframe with the OpenAI image model (a background response, polled across passes),
 * then send it with the motion prompt to Runway image-to-video exactly once. Returns true once the Runway task is
 * saved; false when the keyframe is still being drawn or this pass has too little time left.
 */
async function advanceImageFirstVideo(asset: MediaAssetsDocument, reservation: MediaReservation, runwayKey: string, deadline: number) {
  const openAiKey = process.env.OPENAI_API_KEY;
  if (!openAiKey) throw new Error("The managed OpenAI key is missing, so the video keyframe cannot be drawn. Credits returned.");
  if (!asset.keyframeJobId) {
    const response = await submitBackgroundImage({ key: openAiKey, model: configuredImageModel(), responseModel: process.env.OPENAI_IMAGE_RESPONSE_MODEL || "gpt-5.2",
      prompt: asset.keyframePrompt || asset.prompt, aspectRatio: asset.aspectRatio, workspaceId: asset.workspaceId, assetId: asset.id, deadline, outputFormat: "jpeg" });
    const [checkpoint] = await db.update(mediaAssets, { id: asset.id, generationStatus: "processing", keyframeJobId: null }, { keyframeJobId: response.id });
    if (!checkpoint) throw new Error("The keyframe image could not be checkpointed. Verify OpenAI usage before requesting another video.");
    mediaDiagnostic("keyframe", { kind: asset.assetType, result: "submitted" });
    return false;
  }
  // A slow status check is retried on the next pass with the same saved response; the image is never redrawn.
  const response = await pollBackgroundImage(openAiKey, asset.keyframeJobId, deadline)
    .catch(error => { if (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)) return null; throw error; });
  const frame = response && backgroundImageResult(response);
  if (!frame || !hasTime(deadline, 7000)) return false;
  if (frame.bytes.length > 3_500_000) throw new Error("The keyframe image is too large to send to the video model. Credits returned.");
  // Claim the single Runway submission: a pass that finds it already claimed never sends a second paid task.
  const [claimed] = await db.update(mediaAssets, { id: asset.id, generationStatus: "processing", providerJobId: null, videoSubmitStartedAt: null }, { videoSubmitStartedAt: new Date() });
  if (!claimed) {
    if (asset.videoSubmitStartedAt && Date.now() - asset.videoSubmitStartedAt.getTime() < 120000) return false;
    throw new Error("Video submission was interrupted. Credits returned; verify Runway usage before creating a new generation. This job will not be resubmitted.");
  }
  const mime = frame.bytes[0] === 0xff && frame.bytes[1] === 0xd8 ? "image/jpeg" : "image/png";
  const submitted = await fetch("https://api.dev.runwayml.com/v1/image_to_video", {
    method: "POST", headers: runwayHeaders(runwayKey),
    body: JSON.stringify({ model: reservation.model, promptImage: `data:${mime};base64,${frame.bytes.toString("base64")}`,
      promptText: (asset.providerPrompt || fallbackDirection(asset.prompt, asset.assetType as "video" | "gif").motion).slice(0, 1000),
      ratio: asset.aspectRatio === "9:16" ? "720:1280" : "1280:720", duration: asset.durationSeconds === 10 ? 10 : 5 }),
    signal: deadlineSignal(deadline - 1500, 6000),
  });
  if (!submitted.ok) throw new Error(`Video provider returned HTTP ${submitted.status}.`);
  const data = await submitted.json();
  if (typeof data.id !== "string") throw new Error("Video provider returned no task ID. Verify provider usage before requesting another generation.");
  const [checkpoint] = await db.update(mediaAssets, { id: asset.id, generationStatus: "processing", providerJobId: null }, { providerJobId: data.id });
  if (!checkpoint) throw new Error("The video task could not be checkpointed. Verify provider usage before requesting another generation.");
  mediaDiagnostic("keyframe", { kind: asset.assetType, result: "animated" });
  return true;
}
/** Whether the finished clip gets anything added by the app: closing card, opening hook or voice-over. */
const needsFinishing = (asset: MediaAssetsDocument) => asset.assetType === "video" && !!(asset.endCard || asset.hook || asset.narration || asset.productFrameUrl);
/**
 * Finishes the clip in one pass: opening hook, voice-over with captions, and the closing card (logo, name, call to
 * action, link). A slow composition is retried with the same saved Runway task; any other failure keeps the paid
 * video as it came rather than losing it.
 */
async function finishVideo(video: Buffer, asset: MediaAssetsDocument, deadline: number) {
  let card = asset.endCard ?? null;
  let logo: Buffer | null = null;
  if (card) {
    // The product's own page title gives its real spelling ("pinity.uk" was read as "Pinity", the site says "PinitY").
    const titled = asset.productFacts?.match(/^Title: ([^\n—–|\-:]+)/m)?.[1]?.trim();
    if (titled && titled.toLowerCase() === card.name.toLowerCase()) card = { ...card, name: titled };
    const [image] = card.logoMediaId ? await db.find(mediaAssets, { id: card.logoMediaId, workspaceId: asset.workspaceId, assetType: "image", generationStatus: "ready" }) : [];
    // A logo chosen in the brand profile wins; otherwise the one found on the product's website.
    logo = image?.storageKey ? await readMedia(image).catch(() => null)
      : asset.productLogoUrl ? (await fetchPublicImage(asset.productLogoUrl, Math.min(Date.now() + 2500, deadline - 6500)).catch(() => null))?.bytes ?? null : null;
  }
  const voice = asset.narration ? await readyNarration(asset.id) : null;
  // The product's real picture opens the clip exactly as it is; a picture that cannot be loaded is simply left out.
  const opening = asset.productFrameUrl ? await productOpeningFrame(asset, deadline) : null;
  try {
    const composed = await composeVideo(video, { portrait: asset.aspectRatio === "9:16", card, logo, hook: asset.hook, opening,
      narration: voice && asset.narration ? { ...voice, text: asset.narration } : null, deadline: deadline - 1500 });
    mediaDiagnostic("finish", { card: card ? logo ? "with_logo" : "text_only" : "none", hook: !!asset.hook, voice: !!voice, opening: !!opening });
    return composed;
  } catch (error) {
    // A first timeout is retried on the next pass with the same paid video (the worker records it in generationError);
    // a second one delivers the video without the card rather than retrying it forever on a slow server.
    if (error instanceof Error && error.name === "TimeoutError" && !asset.generationError) throw error;
    mediaDiagnostic("finish", { result: error instanceof Error && error.name === "TimeoutError" ? "timed_out" : "failed" });
    return video;
  }
}
export async function refreshPendingMedia({ deadline = Date.now() + 20000, limit = 3, target }: WorkerOptions & { target?: { workspaceId: number; assetId: number } } = {}) {
  return withWorkerDeadline(deadline, () => db.withLease("media-generation", async () => {
    // Legacy jobs have no immutable payer. Never charge the currently selected provider for them.
    const legacy = target ? [] : await db.find(mediaAssets, { generationStatus: { $in: ["queued", "processing"] } }, { limit: 10, sort: { id: 1 } });
    for (const asset of legacy) {
      if (!hasTime(deadline)) break;
      const [reservation] = await db.find(mediaReservations, { assetId: asset.id });
      if (!reservation) await db.transaction(tx => refundAsset(tx, asset, "Legacy generation has no immutable payer reservation. Credits returned; verify any provider task before retrying."));
    }
    const reservations = await db.find(mediaReservations, { status: "reserved", nextCheckAt: { $lte: new Date() }, ...(target ? { workspaceId: target.workspaceId, assetId: target.assetId } : {}) }, { limit, sort: { lastCheckedAt: 1, id: 1 } });
    let processed = 0;
    for (const reservation of reservations) {
      if (!hasTime(deadline, 2000)) break;
      await db.update(mediaReservations, { id: reservation.id, status: "reserved" }, { lastCheckedAt: new Date(), nextCheckAt: new Date(Date.now() + (target ? 5000 : 30000)) });
      const [found] = await db.find(mediaAssets, { id: reservation.assetId, generationStatus: { $in: ["queued", "processing"] } });
      if (!found) continue;
      const asset = await directQueuedVideo(found, reservation.model, deadline);
      if (!asset) continue;
      const [claimed] = await db.update(mediaAssets, { id: asset.id, generationStatus: "queued" }, { generationStatus: "processing", generationStartedAt: new Date() });
      if (claimed) mediaDiagnostic("generation", { kind: asset.assetType, provider: asset.assetType === "image" ? "openai" : "runway", result: "started" });
      let providerJobId = asset.providerJobId;
      try {
        if (!claimed && !asset.providerJobId && !asset.keyframeJobId) {
          if (asset.generationStartedAt && Date.now() - asset.generationStartedAt.getTime() < 120000) continue;
          throw new Error("Provider submission was interrupted. Credits returned; verify the provider before creating a new generation. This job will not be resubmitted.");
        }
        if (asset.generationStartedAt && Date.now() - asset.generationStartedAt.getTime() > 86400000) throw new Error("Provider generation exceeded 24 hours. Verify the provider before retrying.");
        const payer = await mediaPayer(db, asset.workspaceId, asset.assetType);
        if (payer.billingMode !== reservation.billingMode || payer.model !== reservation.model || payer.credentialVersion !== reservation.credentialVersion ||
          payer.transport !== reservation.transport || payer.responseModel !== reservation.responseModel) throw new Error("Generation payer, model, or credential version changed. Credits returned; submit a new request with your current configuration.");
        if (asset.assetType === "image" && reservation.transport === "openai_responses") {
          const response = providerJobId
            ? await pollBackgroundImage(payer.key, providerJobId, deadline)
            : await submitBackgroundImage({ key: payer.key, model: reservation.model, responseModel: reservation.responseModel!,
              prompt: asset.prompt, aspectRatio: asset.aspectRatio, workspaceId: asset.workspaceId, assetId: asset.id, deadline });
          if (!response) continue;
          if (!providerJobId) {
            const [checkpoint] = await db.update(mediaAssets, { id: asset.id, generationStatus: "processing", providerJobId: null }, { providerJobId: response.id });
            if (!checkpoint) throw new Error("Background image checkpoint could not be saved. Verify provider usage before requesting another image.");
            providerJobId = response.id;
          }
          const result = backgroundImageResult(response);
          if (!result || !hasTime(deadline, 2000)) continue;
          await saveGeneratedMedia(asset, reservation, result.bytes, result.tokens);
        } else if (asset.assetType === "image") {
          const response = await fetch("https://api.openai.com/v1/images/generations", {
            method: "POST", headers: { Authorization: `Bearer ${payer.key}`, "Content-Type": "application/json" },
            body: JSON.stringify({ model: reservation.model, prompt: asset.prompt, n: 1, size: asset.aspectRatio === "1:1" ? "1024x1024" : asset.aspectRatio === "9:16" ? "1024x1536" : "1536x1024", quality: configuredImageQuality(), output_format: "jpeg", output_compression: 90, background: "opaque" }),
            signal: deadlineSignal(deadline - 3000, 12000),
          });
          if (!response.ok) throw new Error(`Image provider returned HTTP ${response.status}.`);
          const data = await response.json();
          if (!data.data?.[0]?.b64_json) throw new Error("Image provider returned no image.");
          if (!hasTime(deadline, 1500)) throw new Error("Image exceeded the bounded hosting budget. Provider usage may have occurred; verify before requesting another image.");
          await saveGeneratedMedia(asset, reservation, Buffer.from(data.data[0].b64_json, "base64"));
        } else if (!asset.providerJobId && imageFirstVideo(reservation.model)) {
          if (!await advanceImageFirstVideo(asset, reservation, payer.key, deadline)) continue;
        } else if (!asset.providerJobId) {
          // Video models redraw every frame and garble the small text of a product screenshot. A video is therefore
          // rendered from its text scene, and the real picture opens it untouched when the clip is finished. A GIF has
          // no opening, so it still starts from the picture.
          const pictureStart = asset.assetType === "gif" && !!asset.productFrameUrl;
          const frame = pictureStart ? await productOpeningFrame(asset, deadline) : null;
          if (asset.productFrameUrl) mediaDiagnostic("frame", { kind: asset.assetType, result: !pictureStart ? "opening_still" : frame ? "submitted" : "unavailable" });
          const response = await fetch(`https://api.dev.runwayml.com/v1/${frame ? "image_to_video" : "text_to_video"}`, {
            method: "POST", headers: runwayHeaders(payer.key),
            body: JSON.stringify({ model: reservation.model, ...(frame ? { promptImage: `data:image/jpeg;base64,${frame.toString("base64")}` } : {}),
              promptText: ((frame && asset.motionPrompt) || asset.providerPrompt || asset.prompt).slice(0, 1000), ratio: asset.aspectRatio === "9:16" ? "720:1280" : "1280:720", duration: asset.durationSeconds === 10 ? 10 : 5 }),
            signal: deadlineSignal(deadline - 1500, 6000),
          });
          if (!response.ok) throw new Error(`Video provider returned HTTP ${response.status}.`);
          const data = await response.json();
          if (typeof data.id !== "string") throw new Error("Video provider returned no task ID. Verify provider usage before requesting another generation.");
          const [checkpoint] = await db.update(mediaAssets, { id: asset.id, generationStatus: "processing", providerJobId: null }, { providerJobId: data.id });
          if (!checkpoint) throw new Error("The video task could not be checkpointed. Verify provider usage before requesting another generation.");
        } else {
          const response = await fetch(`https://api.dev.runwayml.com/v1/tasks/${encodeURIComponent(asset.providerJobId)}`, { headers: runwayHeaders(payer.key), signal: deadlineSignal(deadline - 1500, 4000) });
          if (response.status === 429 || response.status >= 500) continue;
          if (!response.ok) throw new Error(`Video status returned HTTP ${response.status}.`);
          const data = await response.json();
          if (["FAILED", "CANCELLED"].includes(data.status)) throw new Error("Video provider reported a failed generation.");
          // The voice-over is made while the video model renders; if the clip is faster, one pass makes it first.
          if (data.status !== "SUCCEEDED") {
            if (asset.narration && hasTime(deadline, 6000)) await prepareNarration(asset, deadline - 1000);
            continue;
          }
          const url = new URL(data.output?.[0]);
          if (url.protocol !== "https:") throw new Error("Invalid generated video URL.");
          let video: Buffer | null = null;
          // Quality check, once per video and never after a regeneration: a clearly broken clip is rendered again,
          // at the platform's cost, with the reviewer's correction added to the prompt.
          if (asset.assetType === "video" && !asset.qualityCheck && !asset.qualityRetries) {
            if (!hasTime(deadline, 14000)) continue;
            video = await readLimitedResponse(await fetch(url, { signal: deadlineSignal(deadline - 9000, 6000) }));
            const verdict = await sampleFrames(video, { deadline: deadline - 8000 })
              .then(frames => reviewVideoQuality({ workspaceId: asset.workspaceId, assetId: asset.id, taskId: asset.providerJobId ?? "", request: asset.prompt,
                productFacts: asset.productFacts, productPicture: false, frames, deadline: deadline - 1500 }))
              .catch(() => null);
            const qualityCheck = { verdict: verdict?.verdict ?? "skipped" as const, problem: verdict?.problem ?? "", checkedAt: new Date() };
            mediaDiagnostic("quality", { kind: asset.assetType, result: qualityCheck.verdict });
            if (verdict?.verdict === "retry") {
              const fix = verdict.fix.replace(/[.\s]*$/, ".");
              const [requeued] = await db.update(mediaAssets, { id: asset.id, generationStatus: "processing", providerJobId: asset.providerJobId, qualityRetries: { $in: [null, 0] } }, {
                generationStatus: "queued", providerJobId: null, videoSubmitStartedAt: null, generationError: null, qualityRetries: 1, qualityCheck,
                providerPrompt: asset.providerPrompt ? `${asset.providerPrompt.replace(/[.\s]*$/, ".")} ${fix}`.slice(0, 1000) : asset.providerPrompt,
                motionPrompt: asset.motionPrompt ? `${asset.motionPrompt.replace(/[.\s]*$/, ".")} ${fix}`.slice(0, 1000) : asset.motionPrompt });
              if (requeued) await db.update(mediaReservations, { id: reservation.id, status: "reserved" }, { nextCheckAt: new Date() });
              continue;
            }
            await db.update(mediaAssets, { id: asset.id, providerJobId: asset.providerJobId }, { qualityCheck });
          }
          if (asset.narration && !(await db.find(mediaNarrations, { assetId: asset.id }, { projection: { id: 1 }, limit: 1 })).length) {
            if (hasTime(deadline, 6000)) await prepareNarration(asset, deadline - 1000, { final: true });
            continue;
          }
          if (!hasTime(deadline, needsFinishing(asset) ? 9000 : 5000)) continue;
          video ??= await readLimitedResponse(await fetch(url, { signal: deadlineSignal(deadline - 2000, 6000) }));
          if (asset.assetType === "gif") await verifyGifEncoder({ deadline });
          const output = asset.assetType === "gif" ? await videoToGif(video, { deadline: deadline - 1500 }) : needsFinishing(asset) ? await finishVideo(video, asset, deadline) : video;
          await saveGeneratedMedia(asset, reservation, output);
          if (asset.narration) await discardNarration(asset.id);
        }
        processed++;
      } catch (error) {
        mediaDiagnostic("generation", { kind: asset.assetType, provider: asset.assetType === "image" ? "openai" : "runway", result: "error", httpStatus: error instanceof Error ? Number(error.message.match(/HTTP (\d{3})/)?.[1] || 0) : 0 });
        // Poll/download timeouts are recoverable with the same task ID; never resubmit a paid task.
        if (providerJobId && error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)) {
          await db.update(mediaAssets, { id: asset.id, generationStatus: "processing" }, { generationError: "Generation output retrieval or conversion reached the request deadline. The same saved provider task will be retried; no new generation is submitted." });
          continue;
        }
        // OpenAI busy or degraded before it gave us a response ID: try again on a later pass instead of failing the
        // customer's image at once. A timed-out submission may still have been accepted, so retries stay few.
        if (!providerJobId && asset.assetType === "image" && transientSubmission(error) && (asset.submitRetries ?? 0) < IMAGE_SUBMIT_RETRIES) {
          const [requeued] = await db.update(mediaAssets, { id: asset.id, generationStatus: "processing", providerJobId: null, submitRetries: asset.submitRetries ?? null }, {
            generationStatus: "queued", submitRetries: (asset.submitRetries ?? 0) + 1,
            generationError: "OpenAI is slow or unavailable right now; the image is retried automatically." });
          if (requeued) {
            await db.update(mediaReservations, { assetId: asset.id, status: "reserved" }, { nextCheckAt: new Date(Date.now() + 20000) });
            continue;
          }
        }
        const message = error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)
          ? "Provider submission timed out within the hosting budget. Credits returned; provider usage is uncertain. Verify the provider before retrying."
          : error instanceof Error ? error.message : "Generation failed.";
        await db.transaction(tx => refundAsset(tx, asset, message));
        if (asset.narration) await discardNarration(asset.id);
      }
    }
    return processed;
  }, 0));
}
