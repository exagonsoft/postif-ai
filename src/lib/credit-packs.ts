import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "@/db";
import { aiUsageRecords, auditLogs, workspaces } from "@/db/schema";
import { billingCreditLots, billingReversals } from "@/db/billing-schema";
import { creditPackOrders, type CreditPackOrder } from "@/db/payment-schema";
import type { PlanDefinition } from "./plans";
import { getWorkspaceEntitlements } from "./entitlements";
import { MANUAL_LEDGER } from "./payments/ledger";
import { getCheckoutReadiness, getPaymentSettings } from "./payments/settings";
import { BillingError, billingReturnUrl, capturePayPalOrder, createPayPalOrder, getPayPalEnvironment, moneyCents, providerId, type PayPalOrder } from "./paypal";

/**
 * Extra AI credits sold once, on top of a plan's monthly allowance. They are permanent: monthly renewals and plan
 * changes keep them, and the monthly allowance is always spent first. Prices keep at least ~60% margin even when
 * every credit buys video, the most expensive operation (about USD 0.005 per credit).
 */
export const CREDIT_PACKS = [
  { id: "credits_500", credits: 500, priceCents: 1000 },
  { id: "credits_1500", credits: 1500, priceCents: 2500 },
  { id: "credits_5000", credits: 5000, priceCents: 7000 },
] as const;
export type CreditPack = (typeof CREDIT_PACKS)[number];

type Actor = { user: { id: number; email: string; systemRole?: string } } | null;
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export function findCreditPack(packId: unknown) {
  return CREDIT_PACKS.find(pack => pack.id === packId) ?? null;
}

/** Packs only make sense on a paid plan that can spend managed credits; Free and BYOK-only plans never use them. */
export function planCanBuyCredits(plan: Pick<PlanDefinition, "slug" | "defaultAiMode" | "allowsConfigurableAiMode">, paid: boolean) {
  return paid && plan.slug !== "free" && (plan.defaultAiMode === "managed" || plan.allowsConfigurableAiMode);
}

async function assertEligible(workspaceId: number) {
  const { plan, paid } = await getWorkspaceEntitlements(workspaceId);
  if (!planCanBuyCredits(plan, paid)) throw new BillingError("Extra AI credits require an active paid plan with managed AI.", 409);
}

/** The customer starts a purchase: a PayPal approval link, or a reference to quote when paying manually. */
export async function requestCreditPack(workspaceId: number, requestedBy: string, packId: unknown) {
  const pack = findCreditPack(packId);
  if (!pack) throw new BillingError("Choose one of the offered credit packs.", 400);
  const settings = await getPaymentSettings();
  if (settings.provider === "none") throw new BillingError("New purchases are paused. Contact support.", 503);
  if (!(await getCheckoutReadiness(settings)).ready) throw new BillingError("Billing is unavailable. The operator must enable and configure payments.", 503);
  await assertEligible(workspaceId);
  const base = { workspaceId, packId: pack.id, credits: pack.credits, amount: pack.priceCents, currency: "USD", requestedBy,
    reference: `PF-C${workspaceId}-${randomBytes(3).toString("hex").toUpperCase()}` };
  if (settings.provider === "manual") {
    await db.update(creditPackOrders, { workspaceId, provider: "manual", status: "pending" }, { status: "withdrawn", updatedAt: new Date() });
    await db.insert(creditPackOrders, { ...base, provider: "manual" });
    return { manual: { reference: base.reference, credits: pack.credits, amount: pack.priceCents, currency: "USD", instructions: settings.manualInstructions } };
  }
  const [order] = await db.insert(creditPackOrders, { ...base, provider: "paypal" });
  try {
    const returnUrl = new URL(billingReturnUrl());
    returnUrl.searchParams.set("credit_pack", String(order.id));
    const cancelUrl = new URL(billingReturnUrl());
    cancelUrl.searchParams.set("credit_pack_cancelled", "1");
    const created = await createPayPalOrder({ customId: `pack:${order.id}`, description: `${pack.credits} POSTIF-AI AI credits`,
      amountCents: pack.priceCents, returnUrl: returnUrl.href, cancelUrl: cancelUrl.href }, `postif-pack-${order.id}`);
    await db.update(creditPackOrders, { id: order.id }, { paypalOrderId: created.id, updatedAt: new Date() });
    return { url: created.url };
  } catch (error) {
    await db.update(creditPackOrders, { id: order.id, status: "pending" }, { status: "withdrawn", updatedAt: new Date() });
    throw error;
  }
}

/** Adds the pack as a permanent lot. Idempotent: the order row is locked and only a pending order is granted. */
async function grant(tx: Transaction, orderId: number, paymentKey: string, externalReference: string | null, actorEmail: string) {
  const [order] = await tx.find(creditPackOrders, { id: orderId }, { lock: true });
  if (!order) throw new BillingError("Credit pack order not found.", 404);
  if (order.status === "paid") return { credits: order.credits, alreadyGranted: true };
  if (order.status !== "pending") throw new BillingError("This credit pack order is no longer pending.", 409);
  const now = new Date();
  const [reversal] = await tx.find(billingReversals, { paymentKey });
  if (reversal) {
    // The refund or chargeback arrived before the payment was confirmed here: nothing is granted.
    await tx.update(creditPackOrders, { id: order.id }, { status: "reversed", paymentKey, externalReference, reversalReason: reversal.reason, updatedAt: now });
    return { credits: 0, alreadyGranted: false };
  }
  const [workspace] = await tx.find(workspaces, { id: order.workspaceId }, { lock: true });
  if (!workspace) throw new BillingError("Workspace no longer exists.", 404);
  if (!Number.isSafeInteger(workspace.aiCreditsBalance + order.credits)) throw new BillingError("AI credit balance overflow.", 409);
  await tx.insert(billingCreditLots, { workspaceId: order.workspaceId, key: `pack:${order.id}`, paymentKey, carriedEpoch: null, remaining: order.credits });
  await tx.update(workspaces, { id: order.workspaceId }, { aiCreditsBalance: workspace.aiCreditsBalance + order.credits });
  await tx.update(creditPackOrders, { id: order.id }, { status: "paid", paymentKey, externalReference, paidAt: now, updatedAt: now });
  if (order.provider === "manual") await tx.update(creditPackOrders, { workspaceId: order.workspaceId, provider: "manual", status: "pending" }, { status: "withdrawn", updatedAt: now });
  await tx.insert(aiUsageRecords, { workspaceId: order.workspaceId, userId: null, operation: `Credit pack purchased (${order.credits} credits)`, billingMode: "managed",
    creditsUsed: -order.credits, model: "credit_pack", executionSource: "credit_pack", tokensEstimate: 0 });
  await tx.insert(auditLogs, { workspaceId: order.workspaceId, actorEmail, action: "billing.credit_pack_granted", resourceType: "payment",
    resourceId: paymentKey, metadata: { packId: order.packId, credits: order.credits, amount: order.amount, reference: order.reference } });
  return { credits: order.credits, alreadyGranted: false };
}

/** The single verified capture of an order we created, or null while PayPal has not completed it. */
function completedCapture(order: PayPalOrder, expected: CreditPackOrder) {
  const unit = order.purchase_units?.[0];
  const capture = unit?.payments?.captures?.find(item => item.status === "COMPLETED");
  if (!capture) return null;
  if (order.purchase_units?.length !== 1 || unit?.custom_id !== `pack:${expected.id}` || moneyCents(capture.amount) !== expected.amount ||
    typeof capture.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(capture.id)) {
    throw new BillingError("The PayPal payment does not match this credit pack. Contact support.", 409);
  }
  return capture;
}

/**
 * Captures an approved PayPal order and grants its credits. Called when the buyer returns from PayPal and again by
 * the webhook, so a closed browser tab still completes the purchase; whichever runs second changes nothing.
 */
export async function completePayPalCreditPack(paypalOrderId: string, workspaceId?: number) {
  providerId(paypalOrderId);
  const [order] = await db.find(creditPackOrders, { paypalOrderId, provider: "paypal" });
  if (!order || (workspaceId !== undefined && order.workspaceId !== workspaceId)) throw new BillingError("Credit pack order not found.", 404);
  if (order.status === "paid") return { status: "paid" as const, credits: order.credits };
  if (order.status !== "pending") throw new BillingError("This credit pack order is no longer pending.", 409);
  const remote = await capturePayPalOrder(paypalOrderId, `postif-pack-capture-${order.id}`);
  const capture = completedCapture(remote, order);
  if (!capture) return { status: "processing" as const, credits: 0 };
  const paymentKey = `${getPayPalEnvironment()}:${capture.id}`;
  const result = await db.transaction(tx => grant(tx, order.id, paymentKey, capture.id, "paypal"));
  return { status: result.credits ? "paid" as const : "reversed" as const, credits: result.credits };
}

/**
 * A refund, reversal or lost dispute takes back what is left of the pack. Credits already spent cannot be
 * recovered, so the balance never goes below zero. Returns whether the payment belonged to a credit pack.
 */
export async function revokeCreditPackPayment(paymentKey: string, reason: string, actorEmail = "paypal") {
  const [order] = await db.find(creditPackOrders, { paymentKey });
  if (!order) return false;
  await db.transaction(async tx => {
    const [current] = await tx.find(creditPackOrders, { id: order.id }, { lock: true });
    if (current?.status !== "paid") return;
    const [workspace] = await tx.find(workspaces, { id: order.workspaceId }, { lock: true });
    const [lot] = await tx.find(billingCreditLots, { workspaceId: order.workspaceId, key: `pack:${order.id}`, revokedAt: null });
    const revoked = Math.min(lot?.remaining ?? 0, workspace?.aiCreditsBalance ?? 0);
    const now = new Date();
    if (lot) await tx.update(billingCreditLots, { id: lot.id, revokedAt: null }, { remaining: 0, revokedAt: now });
    if (workspace && revoked) await tx.update(workspaces, { id: workspace.id }, { aiCreditsBalance: workspace.aiCreditsBalance - revoked });
    await tx.update(creditPackOrders, { id: order.id }, { status: "reversed", reversalReason: reason, updatedAt: now });
    if (revoked) await tx.insert(aiUsageRecords, { workspaceId: order.workspaceId, userId: null, operation: "Credit pack reversed", billingMode: "managed",
      creditsUsed: revoked, model: "credit_pack", executionSource: "credit_pack_reversal", tokensEstimate: 0 });
    await tx.insert(auditLogs, { workspaceId: order.workspaceId, actorEmail, action: "billing.credit_pack_reversed", resourceType: "payment",
      resourceId: paymentKey, metadata: { reason, revoked, credits: order.credits } });
  });
  return true;
}

export async function getPendingCreditPack(workspaceId: number) {
  const [order] = await db.find(creditPackOrders, { workspaceId, provider: "manual", status: "pending" }, { sort: { createdAt: -1 }, limit: 1 });
  return order ?? null;
}

export async function withdrawCreditPacks(workspaceId: number) {
  return (await db.update(creditPackOrders, { workspaceId, provider: "manual", status: "pending" }, { status: "withdrawn", updatedAt: new Date() })).length > 0;
}

function requireOperator(actor: Actor) {
  if (actor?.user.systemRole !== "operator") throw new BillingError("Operator authorization required.", 403);
  return actor.user;
}
const recordInput = z.object({ orderId: z.number().int().positive(), externalReference: z.string().trim().min(1).max(120) }).strict();
const voidInput = z.object({ paymentKey: z.string().regex(/^manual:[0-9a-f-]{36}$/), reason: z.string().trim().min(1).max(200) }).strict();

/** The operator confirms money was received for a manual pack request. */
export async function recordCreditPackPayment(actor: Actor, input: unknown) {
  const operator = requireOperator(actor);
  const parsed = recordInput.safeParse(input);
  if (!parsed.success) throw new BillingError("Choose the request and give the payment reference (up to 120 characters).", 400);
  const [order] = await db.find(creditPackOrders, { id: parsed.data.orderId, provider: "manual" });
  if (!order || order.status !== "pending") throw new BillingError("This payment request is no longer pending.", 409);
  const paymentKey = `${MANUAL_LEDGER}:${randomUUID()}`;
  await db.transaction(tx => grant(tx, order.id, paymentKey, parsed.data.externalReference, operator.email));
  return { paymentKey, credits: order.credits };
}

/** Undo a manual pack payment recorded by mistake or refunded: the unspent credits are taken back. */
export async function voidCreditPackPayment(actor: Actor, input: unknown) {
  const operator = requireOperator(actor);
  const parsed = voidInput.safeParse(input);
  if (!parsed.success) throw new BillingError("Choose a manual payment and give a reason.", 400);
  const [order] = await db.find(creditPackOrders, { paymentKey: parsed.data.paymentKey, provider: "manual" });
  if (!order) throw new BillingError("Manual payment not found.", 404);
  if (order.status !== "paid") throw new BillingError("This payment was already voided.", 409);
  await revokeCreditPackPayment(order.paymentKey!, `operator_void: ${parsed.data.reason}`, operator.email);
}

/** Open manual pack requests and the latest pack payments, for the operator's payments screen. */
export async function getCreditPacksOverview(actor: Actor) {
  requireOperator(actor);
  const [requests, payments] = await Promise.all([
    db.find(creditPackOrders, { provider: "manual", status: "pending" }, { sort: { createdAt: -1 }, limit: 50 }),
    db.find(creditPackOrders, { status: { $in: ["paid", "reversed"] } }, { sort: { updatedAt: -1 }, limit: 50 }),
  ]);
  const ids = [...new Set([...requests, ...payments].map(row => row.workspaceId))];
  const names = new Map((ids.length ? await db.find(workspaces, { id: { $in: ids } }, { projection: { id: 1, name: 1 } }) : []).map(row => [row.id, row.name]));
  const name = (id: number) => names.get(id) ?? `#${id}`;
  return {
    requests: requests.map(row => ({ id: row.id, workspaceName: name(row.workspaceId), reference: row.reference, credits: row.credits, amount: row.amount,
      currency: row.currency, requestedBy: row.requestedBy, createdAt: row.createdAt.toISOString() })),
    payments: payments.map(row => ({ id: row.id, workspaceName: name(row.workspaceId), reference: row.externalReference ?? row.reference, provider: row.provider,
      paymentKey: row.paymentKey, credits: row.credits, amount: row.amount, currency: row.currency,
      paidAt: row.paidAt?.toISOString() ?? null, reversed: row.status === "reversed" })),
  };
}
export type CreditPacksOverview = Awaited<ReturnType<typeof getCreditPacksOverview>>;
