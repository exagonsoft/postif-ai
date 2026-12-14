import { db } from "@/db";
import { aiUsageRecords, auditLogs, mediaAssets, users, workspaces } from "@/db/schema";
import { aiProviderSnapshots, aiSpendGuard, type AiSpendGuard } from "@/db/ai-cost-schema";
import { creditPackOrders } from "@/db/payment-schema";
import { billingSubscriptions } from "@/db/billing-schema";
import { configuredImageQuality } from "./openai-background-images";
import { WorkflowError } from "./post-policy";
import { PRODUCT_RESEARCH_OPERATION } from "./product-research";
import { currentLedgers } from "./payments/ledger";
import { sendMail, renderMail } from "./mailer";

/*
 * Provider cost estimates for managed AI (USD). Text records only store total tokens, so text uses a blended
 * rate (about 70% input, 30% output). Images include the response model that orchestrates them. Review these
 * when provider prices or the configured models change.
 */
const TEXT_USD_PER_MILLION: [RegExp, number][] = [[/^gpt-4o-mini/, 0.3], [/^gpt-4o/, 5], [/^gpt-4\.1-(mini|nano)/, 0.8], [/^gpt-4\.1/, 3.8], [/^gpt-5\.\d+-(mini|nano)/, 1], [/^gpt-5/, 6]];
const UNKNOWN_TEXT_USD_PER_MILLION = 15;
const IMAGE_USD: Record<string, number> = { low: 0.04, medium: 0.07, high: 0.1 };
/** Runway gen4.5 text-to-video, 5 seconds at 12 credits per second; GIFs are made from the same video. The most a clip can cost. */
const VIDEO_USD = 0.6;
/** Runway gen4_turbo image-to-video, 5 seconds at 5 credits per second. Its keyframe image is counted as an OpenAI image. */
const KEYFRAME_VIDEO_USD = 0.25;
/** OpenAI web search tool call made by product research before a video (tokens are counted as text). */
const WEB_SEARCH_USD = 0.01;
/** Voice-over of one clip with gpt-4o-mini-tts (about USD 0.015 per minute of speech), rounded up. */
const NARRATION_USD = 0.005;
const RUNWAY_USD_PER_CREDIT = 0.01;
/** The most a managed credit can cost us (video); every operation charges at least its cost at this rate. */
export const MAX_USD_PER_CREDIT = 0.005;
const DAY = 86400000;
const CHECK_INTERVAL = 10 * 60000;

export function textUsdPerMillion(model: string) {
  return TEXT_USD_PER_MILLION.find(([pattern]) => pattern.test(model))?.[1] ?? UNKNOWN_TEXT_USD_PER_MILLION;
}
export function imageUsd() {
  return IMAGE_USD[configuredImageQuality()] ?? IMAGE_USD.medium;
}
const round = (value: number) => Math.round(value * 100) / 100;
/** Credit movements that are purchases, not AI usage. */
const NOT_USAGE = ["credit_pack", "credit_pack_reversal", "trial_credits", "support_credit"];

type Actor = { user: { id: number; email: string; systemRole?: string } } | null;
function requireOperator(actor: Actor) {
  if (actor?.user.systemRole !== "operator") throw new WorkflowError("Operator authorization required.", 403);
  return actor.user;
}

/** Estimated provider cost of managed AI since `since`, overall and per workspace. */
export async function managedCosts(since: Date) {
  const [text, media, credits] = await Promise.all([
    db.aggregate<{ _id: { workspaceId: number; model: string }; tokens: number; requests: number; searches?: number }>(aiUsageRecords, [
      // Managed images are also recorded as openai_live; they are counted from media assets below.
      { $match: { billingMode: "managed", executionSource: "openai_live", model: { $not: /^gpt-image/ }, createdAt: { $gte: since } } },
      { $group: { _id: { workspaceId: "$workspaceId", model: "$model" }, tokens: { $sum: "$tokensEstimate" }, requests: { $sum: 1 },
        searches: { $sum: { $cond: [{ $eq: ["$operation", PRODUCT_RESEARCH_OPERATION] }, 1, 0] } } } },
    ]),
    db.aggregate<{ _id: { workspaceId: number; type: string; keyframe?: boolean }; count: number; seconds?: number; narrated?: number }>(mediaAssets, [
      // Finished media is "ready"; media still being generated has already been sent to the provider.
      { $match: { generationCredits: { $gt: 0 }, generationStartedAt: { $gte: since }, generationStatus: { $in: ["processing", "ready"] } } },
      { $group: { _id: { workspaceId: "$workspaceId", type: "$assetType", keyframe: { $toBool: { $ifNull: ["$keyframeJobId", false] } } }, count: { $sum: 1 }, seconds: { $sum: { $multiply: [{ $ifNull: ["$durationSeconds", 5] }, { $add: [1, { $ifNull: ["$qualityRetries", 0] }] }] } },
        narrated: { $sum: { $cond: [{ $gt: [{ $strLenCP: { $ifNull: ["$narration", ""] } }, 0] }, 1, 0] } } } },
    ]),
    db.aggregate<{ _id: number; credits: number }>(aiUsageRecords, [
      { $match: { billingMode: "managed", createdAt: { $gte: since }, executionSource: { $nin: NOT_USAGE } } },
      { $group: { _id: "$workspaceId", credits: { $sum: "$creditsUsed" } } },
    ]),
  ]);
  const perWorkspace = new Map<number, { text: number; image: number; video: number; credits: number; requests: number }>();
  const entry = (id: number) => perWorkspace.get(id) ?? perWorkspace.set(id, { text: 0, image: 0, video: 0, credits: 0, requests: 0 }).get(id)!;
  const totals = { text: 0, image: 0, video: 0, credits: 0, textRequests: 0, images: 0, videos: 0 };
  for (const row of text) {
    const cost = (row.tokens / 1e6) * textUsdPerMillion(row._id.model) + (row.searches ?? 0) * WEB_SEARCH_USD;
    entry(row._id.workspaceId).text += cost; entry(row._id.workspaceId).requests += row.requests;
    totals.text += cost; totals.textRequests += row.requests;
  }
  for (const row of media) {
    const isImage = row._id.type === "image";
    // Video prices are per 5-second clip; longer clips cost proportionally more.
    const cost = isImage ? row.count * imageUsd() : ((row.seconds ?? row.count * 5) / 5) * (row._id.keyframe ? KEYFRAME_VIDEO_USD : VIDEO_USD) + (row.narrated ?? 0) * NARRATION_USD;
    entry(row._id.workspaceId)[isImage ? "image" : "video"] += cost;
    if (isImage) { totals.image += cost; totals.images += row.count; } else { totals.video += cost; totals.videos += row.count; }
    // An image-first video also drew one OpenAI keyframe image.
    if (!isImage && row._id.keyframe) { const keyframes = row.count * imageUsd(); entry(row._id.workspaceId).image += keyframes; totals.image += keyframes; }
  }
  for (const row of credits) { entry(row._id).credits += row.credits; totals.credits += row.credits; }
  return { totals, perWorkspace };
}

/** Real Runway spend (USD) in the window: the sum of balance decreases between consecutive snapshots. */
async function runwaySpend(since: Date) {
  const snapshots = await db.find(aiProviderSnapshots, { provider: "runway", createdAt: { $gte: since } }, { sort: { createdAt: 1 } });
  let credits = 0;
  for (let i = 1; i < snapshots.length; i++) credits += Math.max(0, snapshots[i - 1].balance - snapshots[i].balance);
  return { usd: credits * RUNWAY_USD_PER_CREDIT, snapshots: snapshots.length, balance: snapshots.at(-1)?.balance ?? null };
}

async function readRunwayBalance() {
  const key = process.env.RUNWAY_API_KEY;
  if (!key) return null;
  const response = await fetch("https://api.dev.runwayml.com/v1/organization", {
    headers: { Authorization: `Bearer ${key}`, "X-Runway-Version": "2024-11-06" }, signal: AbortSignal.timeout(5000), cache: "no-store",
  });
  if (!response.ok) throw new Error(`Runway organization returned HTTP ${response.status}.`);
  const balance = (await response.json() as { creditBalance?: unknown }).creditBalance;
  if (typeof balance !== "number" || !Number.isFinite(balance)) throw new Error("Runway returned no credit balance.");
  return balance;
}

/** Real OpenAI spend (USD) since `since`, when an admin key with api.usage.read is configured; otherwise null. */
async function openAiSpend(since: Date) {
  const key = process.env.OPENAI_ADMIN_KEY;
  if (!key) return null;
  const url = new URL("https://api.openai.com/v1/organization/costs");
  url.searchParams.set("start_time", String(Math.floor(since.getTime() / 1000)));
  url.searchParams.set("bucket_width", "1d");
  url.searchParams.set("limit", "31");
  const response = await fetch(url, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(5000), cache: "no-store" });
  if (!response.ok) throw new Error(`OpenAI costs returned HTTP ${response.status}.`);
  const data = await response.json() as { data?: { results?: { amount?: { value?: number } }[] }[] };
  return (data.data ?? []).flatMap(bucket => bucket.results ?? []).reduce((sum, result) => sum + (Number(result.amount?.value) || 0), 0);
}

export async function getSpendGuard(connection: Pick<typeof db, "find"> = db): Promise<AiSpendGuard> {
  const [guard] = await connection.find(aiSpendGuard, { key: "global" });
  return guard ?? { id: 0, key: "global", state: "active", floorUsd: 5, reason: null, pausedAt: null, resumedBy: null, resumedAt: null, lastCheckAt: null, lastCheck: null, updatedAt: new Date(0) };
}

/** Refuses a managed AI request while the guard is paused. Called before any credit is reserved. */
export async function assertManagedAiAvailable(connection: Pick<typeof db, "find"> = db) {
  if ((await getSpendGuard(connection)).state === "paused") {
    throw new WorkflowError("Managed AI is temporarily paused. No credits were charged; please try again later or use your own OpenAI key.", 503);
  }
}

async function pause(reason: string, check: Record<string, unknown>) {
  const now = new Date();
  const changed = await db.update(aiSpendGuard, { key: "global", state: "active" }, { state: "paused", reason, pausedAt: now, lastCheckAt: now, lastCheck: check, updatedAt: now });
  if (!changed.length) return false;
  await db.insert(auditLogs, { workspaceId: null, actorEmail: "spend-guard", action: "ai.spend_guard_paused", resourceType: "platform", resourceId: "ai_spend_guard", metadata: { reason, ...check } });
  const operators = await db.find(users, { systemRole: "operator" }, { projection: { email: 1 } });
  const appUrl = process.env.APP_URL;
  const { text, html } = renderMail({
    heading: "Managed AI was paused",
    paragraphs: [reason, "No managed AI request can start until an operator reviews the spend and resumes it. Customers using their own OpenAI key are not affected.",
      "Check the provider dashboards for unexpected usage. If a key may have leaked, rotate it before resuming."],
    ...(appUrl ? { actionLabel: "Review AI costs", actionUrl: new URL("/app/admin/ai-costs", appUrl).href } : {}),
  });
  await Promise.allSettled(operators.map(operator => sendMail({ to: operator.email, subject: "POSTIF-AI: managed AI paused by the spend guard", text, html })));
  return true;
}

/**
 * Compares the last 24 hours of spend with what customers paid for. Credits already cap each workspace, so the
 * thresholds grow with sales on their own; the guard only reacts to spend credits cannot explain: provider usage
 * the app did not make (a leaked key), or app usage that charged no credits (a bug). Runs from the worker.
 */
export async function evaluateSpendGuard({ force = false } = {}) {
  const guard = await getSpendGuard();
  if (!guard.id) await db.insert(aiSpendGuard, { key: "global" }, { ignoreDuplicates: true });
  if (!force && guard.lastCheckAt && Date.now() - guard.lastCheckAt.getTime() < CHECK_INTERVAL) return { skipped: true };
  const now = new Date();
  const since = new Date(now.getTime() - DAY);
  const errors: string[] = [];
  try {
    const balance = await readRunwayBalance();
    if (balance !== null) await db.insert(aiProviderSnapshots, { provider: "runway", balance, createdAt: now });
  } catch (error) { errors.push(error instanceof Error ? error.message : "Runway balance unavailable."); }
  await db.remove(aiProviderSnapshots, { createdAt: { $lt: new Date(now.getTime() - 2 * DAY) } });
  const { totals } = await managedCosts(since);
  const runway = await runwaySpend(since);
  const openai = await openAiSpend(since).catch(error => { errors.push(error instanceof Error ? error.message : "OpenAI costs unavailable."); return null; });
  const floor = guard.floorUsd;
  const appCost = totals.text + totals.image + totals.video;
  const paidFor = Math.max(0, totals.credits) * MAX_USD_PER_CREDIT;
  const check = {
    windowHours: 24, floorUsd: floor, appCostUsd: round(appCost), creditsCharged: totals.credits, paidForUsd: round(paidFor),
    runwayRealUsd: round(runway.usd), runwayExpectedUsd: round(totals.video), openAiRealUsd: openai === null ? null : round(openai),
    openAiExpectedUsd: round(totals.text + totals.image), errors,
  };
  // Margins absorb timing differences (a video started just before the window, provider reporting delays).
  const reasons = [
    appCost > Math.max(floor, paidFor * 2) && `Managed AI cost USD ${round(appCost)} in 24 hours is more than twice what the credits charged cover (USD ${round(paidFor)}).`,
    runway.usd > Math.max(floor, totals.video * 1.5 + VIDEO_USD * 2) && `Runway spent USD ${round(runway.usd)} in 24 hours, but the app started only USD ${round(totals.video)} of video. The Runway key may be in use elsewhere.`,
    openai !== null && openai > Math.max(floor, (totals.text + totals.image) * 2 + 1) && `OpenAI spent USD ${round(openai)} in 24 hours, but the app recorded only about USD ${round(totals.text + totals.image)}. The OpenAI key may be in use elsewhere.`,
  ].filter((reason): reason is string => !!reason);
  if (guard.state === "active" && reasons.length) {
    await pause(reasons.join(" "), check);
    return { paused: true, reasons, check };
  }
  await db.update(aiSpendGuard, { key: "global" }, { lastCheckAt: now, lastCheck: check, updatedAt: now });
  return { paused: guard.state === "paused", reasons, check };
}

/** Operator actions: resume after reviewing, or change the floor. */
export async function manageSpendGuard(actor: Actor, input: { action?: unknown; floorUsd?: unknown; note?: unknown }) {
  const operator = requireOperator(actor);
  await db.insert(aiSpendGuard, { key: "global" }, { ignoreDuplicates: true });
  const now = new Date();
  if (input.action === "resume") {
    const note = typeof input.note === "string" ? input.note.trim().slice(0, 300) : "";
    if (!note) throw new WorkflowError("Explain what you reviewed before resuming managed AI.", 400);
    // Start a fresh Runway baseline so spend that caused the pause is not counted again.
    await db.remove(aiProviderSnapshots, { provider: "runway" });
    await db.update(aiSpendGuard, { key: "global" }, { state: "active", reason: null, pausedAt: null, resumedBy: operator.email, resumedAt: now, lastCheckAt: null, updatedAt: now });
    await db.insert(auditLogs, { workspaceId: null, actorEmail: operator.email, action: "ai.spend_guard_resumed", resourceType: "platform", resourceId: "ai_spend_guard", metadata: { note } });
  } else if (input.action === "pause") {
    await pause(`Paused manually by ${operator.email}.`, { manual: true });
  } else if (input.action === "set_floor") {
    const floorUsd = Number(input.floorUsd);
    if (!Number.isFinite(floorUsd) || floorUsd < 1 || floorUsd > 100000) throw new WorkflowError("The floor must be between USD 1 and 100,000.", 400);
    await db.update(aiSpendGuard, { key: "global" }, { floorUsd: round(floorUsd), updatedAt: now });
    await db.insert(auditLogs, { workspaceId: null, actorEmail: operator.email, action: "ai.spend_guard_floor", resourceType: "platform", resourceId: "ai_spend_guard", metadata: { floorUsd: round(floorUsd) } });
  } else throw new WorkflowError("Unknown spend guard action.", 400);
  return getAiCostReport(actor);
}

/** What managed AI cost in the last `days` days, against what customers pay, for the operator. */
export async function getAiCostReport(actor: Actor, days = 30) {
  requireOperator(actor);
  const since = new Date(Date.now() - days * DAY);
  const [{ totals, perWorkspace }, guard, packs, subscriptions, runway] = await Promise.all([
    managedCosts(since), getSpendGuard(),
    db.aggregate<{ _id: number; cents: number }>(creditPackOrders, [{ $match: { status: "paid", paidAt: { $gte: since } } }, { $group: { _id: "$workspaceId", cents: { $sum: "$amount" } } }]),
    db.find(billingSubscriptions, { environment: { $in: currentLedgers() }, paidThrough: { $gt: new Date() } }, { projection: { workspaceId: 1, planSnapshot: 1, interval: 1 } }),
    runwaySpend(new Date(Date.now() - DAY)),
  ]);
  const monthlyPrice = new Map(subscriptions.map(row => [row.workspaceId, row.planSnapshot ? (row.interval === "year" ? row.planSnapshot.annualMonthlyPrice : row.planSnapshot.monthlyPrice) : 0]));
  const planName = new Map(subscriptions.map(row => [row.workspaceId, row.planSnapshot?.name ?? null]));
  const top = [...perWorkspace.entries()].map(([id, row]) => ({ id, ...row, cost: row.text + row.image + row.video }))
    .sort((a, b) => b.cost - a.cost).slice(0, 15);
  const names = new Map((top.length ? await db.find(workspaces, { id: { $in: top.map(row => row.id) } }, { projection: { id: 1, name: 1 } }) : []).map(row => [row.id, row.name]));
  const mrr = [...monthlyPrice.values()].reduce((sum, price) => sum + price, 0);
  const cost = totals.text + totals.image + totals.video;
  const packsByWorkspace = new Map(packs.map(row => [row._id, row.cents / 100]));
  const packRevenue = [...packsByWorkspace.values()].reduce((sum, value) => sum + value, 0);
  // What each customer paid in the window: its subscription prorated, plus the credit packs it bought.
  const paid = (id: number) => (monthlyPrice.get(id) ?? 0) * (days / 30) + (packsByWorkspace.get(id) ?? 0);
  // Revenue for the window: subscriptions prorated to its length, plus packs sold in it.
  const revenue = mrr * (days / 30) + packRevenue;
  return {
    days,
    cost: { total: round(cost), text: round(totals.text), image: round(totals.image), video: round(totals.video) },
    volume: { textRequests: totals.textRequests, images: totals.images, videos: totals.videos, credits: totals.credits },
    revenue: { total: round(revenue), subscriptions: round(mrr * (days / 30)), packs: round(packRevenue), mrr: round(mrr) },
    costShare: revenue > 0 ? Math.round((cost / revenue) * 1000) / 10 : null,
    rates: { textUsdPerMillion: textUsdPerMillion("gpt-4o-mini"), imageUsd: imageUsd(), videoUsd: VIDEO_USD, maxUsdPerCredit: MAX_USD_PER_CREDIT },
    workspaces: top.map(row => ({ id: row.id, name: names.get(row.id) ?? `#${row.id}`, plan: planName.get(row.id) ?? null, monthlyPrice: monthlyPrice.get(row.id) ?? 0,
      cost: round(row.cost), text: round(row.text), image: round(row.image), video: round(row.video), credits: row.credits,
      revenue: round(paid(row.id)), share: paid(row.id) > 0 ? Math.round((row.cost / paid(row.id)) * 1000) / 10 : null })),
    guard: { state: guard.state, floorUsd: guard.floorUsd, reason: guard.reason, pausedAt: guard.pausedAt?.toISOString() ?? null,
      resumedBy: guard.resumedBy, resumedAt: guard.resumedAt?.toISOString() ?? null, lastCheckAt: guard.lastCheckAt?.toISOString() ?? null,
      lastCheck: guard.lastCheck, runwayBalance: runway.balance, openAiConnected: !!process.env.OPENAI_ADMIN_KEY, runwayConnected: !!process.env.RUNWAY_API_KEY },
  };
}
export type AiCostReport = Awaited<ReturnType<typeof getAiCostReport>>;
