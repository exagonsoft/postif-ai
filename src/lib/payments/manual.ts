import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "@/db";
import { auditLogs, workspaces } from "@/db/schema";
import { billingPayments, billingSubscriptions, type BillingPayment } from "@/db/billing-schema";
import { manualPaymentRequests } from "@/db/payment-schema";
import type { PlanDefinition } from "../plans";
import { getPurchasableLocalPlan } from "../billing-catalog";
import { billingAnniversary } from "../billing-policy";
import { BillingError, catalogAmount, type BillingInterval } from "../paypal";
import { applyPaidPeriod, invalidatePayment, locked } from "../subscriptions";
import { MANUAL_LEDGER, isManualLedger, manualSubscriptionId } from "./ledger";
import { getCheckoutReadiness, getPaymentSettings } from "./settings";

type Actor = { user: { id: number; email: string; systemRole?: string } } | null;
const RENEWING_PAYPAL = new Set(["ACTIVE", "SUSPENDED", "APPROVED"]);

function requireOperator(actor: Actor) {
  if (actor?.user.systemRole !== "operator") throw new BillingError("Operator authorization required.", 403);
  return actor.user;
}

/**
 * A customer asks to buy a plan by manual payment. Nothing is granted here: the request gives the customer a
 * reference to quote when paying, and the operator turns it into paid access with recordManualPayment.
 */
export async function requestManualPayment(workspaceId: number, requestedBy: string, planSlug: string, interval: BillingInterval, expectedVersionId?: number) {
  const settings = await getPaymentSettings();
  if (settings.provider !== "manual") throw new BillingError("Manual payments are not the active payment method.", 409);
  if (!(await getCheckoutReadiness(settings)).ready) throw new BillingError("Billing is unavailable. The operator must enable and configure payments.");
  const { versionId, definition } = await getPurchasableLocalPlan(planSlug, interval, expectedVersionId);
  const amount = catalogAmount(definition, interval);
  return locked(workspaceId, async () => {
    const [record] = await db.find(billingSubscriptions, { workspaceId });
    if (record && !isManualLedger(record.environment)) {
      if (record.pendingIntentId) throw new BillingError("Complete or withdraw the pending PayPal approval before paying another way.", 409);
      if (record.paypalSubscriptionId && RENEWING_PAYPAL.has(record.status)) throw new BillingError("This workspace has a PayPal subscription that still renews. Stop its renewals before paying another way.", 409);
    }
    const reference = `PF-${workspaceId}-${randomBytes(3).toString("hex").toUpperCase()}`;
    await db.transaction(async tx => {
      await tx.find(workspaces, { id: workspaceId }, { lock: true });
      await tx.update(manualPaymentRequests, { workspaceId, status: "pending" }, { status: "withdrawn", updatedAt: new Date() });
      await tx.insert(manualPaymentRequests, { workspaceId, reference, planSlug, catalogVersionId: versionId, planSnapshot: definition,
        interval, amount, currency: "USD", requestedBy });
    });
    return { manual: { reference, planName: definition.name, interval, amount, currency: "USD", instructions: settings.manualInstructions } };
  });
}

export async function getPendingManualRequest(workspaceId: number) {
  const [request] = await db.find(manualPaymentRequests, { workspaceId, status: "pending" }, { sort: { createdAt: -1 }, limit: 1 });
  return request ?? null;
}

/** The customer withdraws an unpaid request. Returns whether one was pending. */
export async function withdrawManualRequests(workspaceId: number) {
  const updated = await db.update(manualPaymentRequests, { workspaceId, status: "pending" }, { status: "withdrawn", updatedAt: new Date() });
  return updated.length > 0;
}

const recordInput = z.union([
  z.object({ requestId: z.number().int().positive(), externalReference: z.string().trim().min(1).max(120) }).strict(),
  z.object({ workspaceId: z.number().int().positive(), planSlug: z.string().min(1).max(64), interval: z.enum(["month", "year"]),
    externalReference: z.string().trim().min(1).max(120) }).strict(),
]);

/**
 * The operator confirms money was received. The paid period starts now, or right after the current one when the
 * workspace renews the same plan early, and runs one billing interval. Credits and plan limits follow the same
 * path as a verified PayPal payment.
 */
export async function recordManualPayment(actor: Actor, input: unknown) {
  const operator = requireOperator(actor);
  const parsed = recordInput.safeParse(input);
  if (!parsed.success) throw new BillingError("Choose the request or the workspace, plan and interval, and give the payment reference (up to 120 characters).", 400);
  const data = parsed.data;
  let workspaceId: number, interval: BillingInterval, definition: PlanDefinition, versionId: number, requestId: number | null = null;
  if ("requestId" in data) {
    const [request] = await db.find(manualPaymentRequests, { id: data.requestId });
    if (!request || request.status !== "pending") throw new BillingError("This payment request is no longer pending.", 409);
    ({ workspaceId, interval } = request);
    definition = request.planSnapshot; versionId = request.catalogVersionId; requestId = request.id;
  } else {
    ({ workspaceId, interval } = data);
    ({ versionId, definition } = await getPurchasableLocalPlan(data.planSlug, data.interval));
  }
  const amount = catalogAmount(definition, interval);
  return locked(workspaceId, () => db.transaction(async tx => {
    const [workspace] = await tx.find(workspaces, { id: workspaceId }, { lock: true });
    if (!workspace) throw new BillingError("Workspace no longer exists.", 404);
    if (requestId !== null) {
      const [request] = await tx.find(manualPaymentRequests, { id: requestId }, { lock: true });
      if (request?.status !== "pending") throw new BillingError("This payment request is no longer pending.", 409);
    }
    const now = new Date();
    const [record] = await tx.find(billingSubscriptions, { workspaceId }, { lock: true });
    if (record && !isManualLedger(record.environment)) {
      if (record.pendingIntentId) throw new BillingError("A PayPal purchase is pending for this workspace. Withdraw it before recording a manual payment.", 409);
      if (record.paidThrough && record.paidThrough > now) throw new BillingError(`This workspace has PayPal paid access until ${record.paidThrough.toISOString()}. Record the manual payment after it ends.`, 409);
      if (record.paypalSubscriptionId && RENEWING_PAYPAL.has(record.status)) throw new BillingError("This workspace has a PayPal subscription that still renews. Stop its renewals first.", 409);
    }
    const renewsEarly = !!record && isManualLedger(record.environment) && !!record.paidThrough && record.paidThrough > now &&
      record.planSnapshot?.slug === definition.slug && record.interval === interval;
    const periodStart = renewsEarly ? record!.paidThrough! : now;
    const periodEnd = billingAnniversary(periodStart, 1, interval);
    const subscriptionId = manualSubscriptionId(workspaceId);
    const ledger = { environment: MANUAL_LEDGER, paypalSubscriptionId: subscriptionId, paypalPayerId: null, status: "ACTIVE", cancelAtPeriodEnd: false,
      canceledAt: null, pendingIntentId: null, pendingPlanSlug: null, pendingInterval: null, pendingEffectiveAt: null, updatedAt: now };
    if (record) await tx.update(billingSubscriptions, { workspaceId }, ledger);
    else await tx.insert(billingSubscriptions, { workspaceId, ...ledger });
    const payment: Omit<BillingPayment, "id"> = {
      paymentKey: `${MANUAL_LEDGER}:${randomUUID()}`, paypalTransactionId: data.externalReference, workspaceId, environment: MANUAL_LEDGER,
      paypalSubscriptionId: subscriptionId, planVersionId: versionId, planSlug: definition.slug, planSnapshot: definition, interval, currency: "USD",
      periodStart, periodEnd, paymentTime: now, amountPaid: amount, verifiedAt: now, invalidatedAt: null, invalidationReason: null,
    };
    const [saved] = await tx.insert(billingPayments, payment);
    if (periodStart <= now) await applyPaidPeriod(tx, saved, now);
    if (requestId !== null) await tx.update(manualPaymentRequests, { id: requestId }, { status: "recorded", paymentKey: saved.paymentKey, updatedAt: now });
    await tx.update(manualPaymentRequests, { workspaceId, status: "pending" }, { status: "withdrawn", updatedAt: now });
    await tx.insert(auditLogs, { workspaceId, actorEmail: operator.email, action: "billing.manual_payment_recorded", resourceType: "payment",
      resourceId: saved.paymentKey, metadata: { planSlug: definition.slug, interval, amount, reference: data.externalReference } });
    return { paymentKey: saved.paymentKey, periodStart: periodStart.toISOString(), periodEnd: periodEnd.toISOString() };
  }));
}

const voidInput = z.object({ paymentKey: z.string().regex(/^manual:[0-9a-f-]{36}$/), reason: z.string().trim().min(1).max(200) }).strict();

/** Undo a manual payment recorded by mistake or refunded: its credits are revoked and, if current, its access ends. */
export async function voidManualPayment(actor: Actor, input: unknown) {
  const operator = requireOperator(actor);
  const parsed = voidInput.safeParse(input);
  if (!parsed.success) throw new BillingError("Choose a manual payment and give a reason.", 400);
  const [payment] = await db.find(billingPayments, { paymentKey: parsed.data.paymentKey, environment: MANUAL_LEDGER });
  if (!payment) throw new BillingError("Manual payment not found.", 404);
  if (payment.invalidatedAt) throw new BillingError("This payment was already voided.", 409);
  await locked(payment.workspaceId, () => invalidatePayment(payment.paymentKey, `operator_void: ${parsed.data.reason}`));
  await db.insert(auditLogs, { workspaceId: payment.workspaceId, actorEmail: operator.email, action: "billing.manual_payment_voided", resourceType: "payment",
    resourceId: payment.paymentKey, metadata: { reason: parsed.data.reason } });
}

/** What the operator needs on the payments screen: open requests and the latest manual payments. */
export async function getManualPaymentsOverview(actor: Actor) {
  requireOperator(actor);
  const [requests, payments] = await Promise.all([
    db.find(manualPaymentRequests, { status: "pending" }, { sort: { createdAt: -1 }, limit: 50 }),
    db.find(billingPayments, { environment: MANUAL_LEDGER }, { sort: { paymentTime: -1 }, limit: 50 }),
  ]);
  const ids = [...new Set([...requests, ...payments].map(row => row.workspaceId))];
  const names = new Map((ids.length ? await db.find(workspaces, { id: { $in: ids } }, { projection: { id: 1, name: 1 } }) : []).map(row => [row.id, row.name]));
  return {
    requests: requests.map(row => ({ id: row.id, workspaceId: row.workspaceId, workspaceName: names.get(row.workspaceId) ?? `#${row.workspaceId}`,
      reference: row.reference, planName: row.planSnapshot.name, interval: row.interval, amount: row.amount, currency: row.currency,
      requestedBy: row.requestedBy, createdAt: row.createdAt.toISOString() })),
    payments: payments.map(row => ({ paymentKey: row.paymentKey, workspaceId: row.workspaceId, workspaceName: names.get(row.workspaceId) ?? `#${row.workspaceId}`,
      reference: row.paypalTransactionId, planName: row.planSnapshot.name, interval: row.interval, amount: row.amountPaid, currency: row.currency,
      periodStart: row.periodStart.toISOString(), periodEnd: row.periodEnd.toISOString(), recordedAt: row.paymentTime.toISOString(),
      voided: !!row.invalidatedAt })),
  };
}
export type ManualPaymentsOverview = Awaited<ReturnType<typeof getManualPaymentsOverview>>;
