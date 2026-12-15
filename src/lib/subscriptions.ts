import { db } from "@/db";
import { workspaces } from "@/db/schema";
import { billingSubscriptions, billingIntents, billingPayments, billingGrants, billingEvents, billingReversals, billingCreditLots, type BillingIntent, type BillingPayment, type BillingSubscription } from "@/db/billing-schema";
import { allowanceWindow, monthlyEquivalent, paidTransactionWindow, replacementCreditAmount, unusedPeriodCents } from "./billing-policy";
import { permanentCredits } from "./ai-credit-wallet";
import { completePayPalCreditPack, revokeCreditPackPayment } from "./credit-packs";
import { getPurchasablePlan } from "./billing-catalog";
import { isCurrentLedger, isManualLedger, currentLedgers, MANUAL_LEDGER } from "./payments/ledger";
import { refreshPayPalCredentials } from "./paypal";
import { BillingBusyError, BillingError, DEFAULT_PAYPAL_PAYMENT_POLICY, billingReturnUrl, catalogAmount, getBillingReadiness, getPayPalDispute, getPayPalEnvironment, getPayPalPaymentPolicy, getPayPalPlan, moneyCents, paypalRequest, providerId, requireBilling, trustedPayPalUrl, verifyPayPalPlan, type BillingInterval, type PayPalEvent, type PayPalSubscription, type PayPalTransaction } from "./paypal";

type Connection = typeof db;
const approved = new Set(["APPROVED", "ACTIVE", "SUSPENDED", "CANCELLED", "EXPIRED"]);
const canceled = new Set(["CANCELLED", "EXPIRED"]);
async function leaseWithRetry<T>(key: string, operation: () => Promise<T>, lockDeadline = Date.now()) {
  for (;;) {
    const result = await db.withLease(key, async () => ({ value: await operation() }), null);
    if (result) return result.value;
    const remaining = lockDeadline - Date.now();
    if (remaining <= 0) throw new BillingBusyError();
    await new Promise(resolve => setTimeout(resolve, Math.min(250, remaining)));
  }
}
/** Serializes every billing change of one workspace, whichever gateway makes it. */
export async function locked<T>(workspaceId: number, operation: () => Promise<T>, lockDeadline?: number) {
  return leaseWithRetry(`billing:${workspaceId}`, operation, lockDeadline);
}
export async function getCreditEpoch(workspaceId: number, connection: Connection = db) {
  const [record] = await connection.find(billingSubscriptions, { workspaceId }, connection === db ? {} : { lock: true });
  if (!isCurrentLedger(record?.environment) || !record?.paidThrough || record.paidThrough <= new Date()) return `expired:${record?.paidThrough?.toISOString() || "never"}`;
  return record.creditEpoch;
}
function subscription(id: string, deadline?: number) {
  return paypalRequest<PayPalSubscription>(`/v1/billing/subscriptions/${providerId(id)}`, { deadline });
}
function checkBinding(intent: BillingIntent, remote: PayPalSubscription) {
  providerId(remote.id);
  if (intent.environment !== getPayPalEnvironment() || remote.custom_id !== intent.bindingKey ||
    (remote.plan_id !== intent.paypalPlanId && remote.plan_id !== intent.pendingRevision?.paypalPlanId) || (intent.paypalSubscriptionId && intent.paypalSubscriptionId !== remote.id) ||
    (remote.quantity && remote.quantity !== "1") || remote.plan_overridden ||
    (intent.expectedStart && Math.abs(new Date(remote.start_time).getTime() - intent.expectedStart.getTime()) > 1000)) {
    throw new BillingError("PayPal subscription does not match its workspace purchase authorization.", 409);
  }
}
async function stopRenewal(id: string, deadline?: number) {
  const current = await subscription(id, deadline);
  if (canceled.has(current.status)) return current;
  await paypalRequest<void>(`/v1/billing/subscriptions/${providerId(id)}/cancel`, { method: "POST", deadline, body: { reason: "Workspace owner requested cancellation of future renewals." } });
  const stopped = await subscription(id, deadline);
  if (!canceled.has(stopped.status)) throw new BillingError("PayPal cancellation is awaiting reconciliation.", 409);
  return stopped;
}
export const UPGRADE_APPROVAL = "Approve the new plan in PayPal. It starts once its first payment is verified; the unused part of your current plan is then refunded to your PayPal account.";
export const DOWNGRADE_APPROVAL = "Approve the new plan in PayPal. It starts when your current paid period ends; your current plan stops renewing once you approve.";
/** The verified payment of an active subscription that a plan change starts from. */
async function planChangeSource(workspaceId: number, record: BillingSubscription) {
  const environment = getPayPalEnvironment();
  if (record.status !== "ACTIVE" || !record.paypalSubscriptionId || !record.latestPaymentId || record.environment !== environment) {
    throw new BillingError("Plan changes require a currently paid active subscription. Cancelled subscriptions require a new purchase after expiry.", 409);
  }
  const [intent] = await db.find(billingIntents, { workspaceId, paypalSubscriptionId: record.paypalSubscriptionId, environment });
  const [payment] = await db.find(billingPayments, { workspaceId, paymentKey: record.latestPaymentId, environment });
  const [reversal] = await db.find(billingReversals, { paymentKey: record.latestPaymentId });
  if (!intent || !payment || reversal || payment.invalidatedAt || payment.currency !== "USD" || payment.paypalSubscriptionId !== record.paypalSubscriptionId) {
    throw new BillingError("The previous payment requires reconciliation before replacing the plan.", 409);
  }
  const remote = await subscription(record.paypalSubscriptionId);
  checkBinding(intent, remote);
  if (remote.status !== "ACTIVE") throw new BillingError("Plan changes require a currently paid active subscription. Cancelled subscriptions require a new purchase after expiry.", 409);
  if (remote.billing_info?.last_payment?.time && (!record.latestPaymentTime || new Date(remote.billing_info.last_payment.time) > record.latestPaymentTime)) {
    throw new BillingError("An existing PayPal payment needs reconciliation before another purchase.", 409);
  }
  return { paypalSubscriptionId: record.paypalSubscriptionId, paymentKey: payment.paymentKey };
}
async function checkoutLocked(workspaceId: number, planSlug: string, interval: BillingInterval, expectedVersionId?: number, replacePaid = false, change?: "upgrade" | "downgrade") {
  const environment = getPayPalEnvironment();
  let [record] = await db.upsert(billingSubscriptions, "workspaceId", { workspaceId, environment }, {});
  if (isManualLedger(record.environment)) {
    if (record.paidThrough && record.paidThrough > new Date()) throw new BillingError("This workspace was paid by manual payment and keeps that access until its paid-through date. Purchase a new plan after it ends.", 409);
    // An expired manual ledger has nothing to reconcile with PayPal: start this purchase from a clean PayPal record.
    [record] = await db.update(billingSubscriptions, { workspaceId }, { environment, paypalSubscriptionId: null, paypalPayerId: null, status: "inactive",
      cancelAtPeriodEnd: false, pendingIntentId: null, pendingPlanSlug: null, pendingInterval: null, pendingEffectiveAt: null, updatedAt: new Date() });
  }
  if (record.environment !== environment && record.paypalSubscriptionId) throw new BillingError("Cancel the subscription in its original PayPal environment before changing environments.", 409);
  const [pendingIntent] = record.pendingIntentId ? await db.find(billingIntents, { id: record.pendingIntentId, workspaceId, environment }) : [];
  // A pending revision of the current subscription is superseded by a plan change, which replaces that subscription.
  const supersededRevision = !!change && !!pendingIntent?.pendingRevision && pendingIntent.paypalSubscriptionId === record.paypalSubscriptionId;
  if (record.pendingIntentId && !supersededRevision) {
    const intent = pendingIntent;
    if (!intent || intent.planSnapshot.slug !== planSlug || intent.interval !== interval ||
      (expectedVersionId !== undefined && intent.planVersionId !== expectedVersionId)) throw new BillingError("Complete or withdraw the pending approval before choosing another plan.", 409);
    return issueApproval(intent);
  }
  const mapping = await getPurchasablePlan(planSlug, interval, expectedVersionId);
  const providerPlan = await getPayPalPlan(mapping.paypalPlanId);
  verifyPayPalPlan(providerPlan, mapping.definition, interval, mapping.paypalProductId, false, mapping.paymentPolicy);
  const paymentPolicy = getPayPalPaymentPolicy(providerPlan);
  const paid = record.environment === environment && record.paidThrough && record.paidThrough > new Date();
  let replacementPaymentKey: string | undefined;
  let upgradeFrom: BillingIntent["upgradeFrom"] = null;
  let expectedStart: Date | null = null;
  if (paid && change) {
    const source = await planChangeSource(workspaceId, record);
    // An upgrade starts as soon as it is paid; a downgrade starts when the current paid period ends.
    if (change === "upgrade") upgradeFrom = source; else expectedStart = record.paidThrough;
  } else if (paid) {
    if (!replacePaid || record.status !== "CANCELLED" || !record.paypalSubscriptionId || !record.latestPaymentId) throw new BillingError("Existing paid access remains active. Confirm replacement of a cancelled subscription before purchasing another plan.", 409);
    const [previousIntent] = await db.find(billingIntents, { workspaceId, paypalSubscriptionId: record.paypalSubscriptionId, environment });
    const [payment] = await db.find(billingPayments, { workspaceId, paymentKey: record.latestPaymentId, environment });
    const [reversal] = await db.find(billingReversals, { paymentKey: record.latestPaymentId });
    if (!previousIntent || !payment || reversal || payment.invalidatedAt || payment.currency !== "USD" ||
      payment.paypalSubscriptionId !== record.paypalSubscriptionId || payment.periodEnd.getTime() !== record.paidThrough!.getTime() ||
      payment.periodStart > new Date() || payment.amountPaid !== catalogAmount(payment.planSnapshot, payment.interval)) {
      throw new BillingError("The previous payment requires reconciliation before replacing the plan.", 409);
    }
    const remote = await subscription(record.paypalSubscriptionId);
    checkBinding(previousIntent, remote);
    if (remote.status !== "CANCELLED") throw new BillingError("The previous PayPal subscription must be cancelled before replacement.", 409);
    if (remote.billing_info?.last_payment?.time && (!record.latestPaymentTime || new Date(remote.billing_info.last_payment.time) > record.latestPaymentTime)) {
      throw new BillingError("The previous PayPal payment requires reconciliation before replacement.", 409);
    }
    replacementPaymentKey = payment.paymentKey;
  }
  // A plan change keeps the current subscription renewing until the new one is approved or paid.
  if (record.paypalSubscriptionId && !change) {
    const stopped = await stopRenewal(record.paypalSubscriptionId);
    const lastPayment = stopped.billing_info?.last_payment?.time;
    if (lastPayment && (!record.latestPaymentTime || new Date(lastPayment) > record.latestPaymentTime)) {
      throw new BillingError("An existing PayPal payment needs reconciliation before another purchase.", 409);
    }
  }
  const [intent] = await db.transaction(async tx => {
    await tx.find(workspaces, { id: workspaceId }, { lock: true });
    const [created] = await tx.insert(billingIntents, {
      workspaceId, environment, requestKey: crypto.randomUUID(), bindingKey: crypto.randomUUID(),
      planVersionId: mapping.versionId, planSnapshot: { ...mapping.definition, catalogVersionId: mapping.versionId }, paypalPlanId: mapping.paypalPlanId,
      paypalProductId: mapping.paypalProductId, paymentPolicy, interval, expectedStart, replacementPaymentKey, upgradeFrom,
      replacesSubscriptionId: record.paypalSubscriptionId,
    });
    if (replacementPaymentKey) await tx.insert(billingCreditLots, {
      workspaceId, key: `carry-intent:${created.id}`, paymentKey: null, carriedEpoch: record.creditEpoch, remaining: 0, held: true,
    });
    [record] = await tx.update(billingSubscriptions, { workspaceId }, {
      environment, pendingIntentId: created.id, pendingPlanSlug: planSlug,
      pendingInterval: interval, pendingEffectiveAt: created.expectedStart, updatedAt: new Date(),
    });
    return [created];
  });
  return issueApproval(intent);
}
async function issueApproval(intent: BillingIntent) {
  if (intent.approvalUrl) return trustedPayPalUrl(intent.approvalUrl);
  let id = intent.paypalSubscriptionId;
  if (!id) {
    if (Date.now() - intent.createdAt.getTime() > 71 * 3600000) throw new BillingError("Uncertain PayPal purchase requires operator reconciliation before retrying.", 409);
    const created = await paypalRequest<{ id: string }>("/v1/billing/subscriptions", {
      method: "POST", requestId: intent.requestKey, body: {
        plan_id: intent.paypalPlanId, quantity: "1", custom_id: intent.bindingKey,
        ...(intent.expectedStart ? { start_time: intent.expectedStart.toISOString() } : {}),
        application_context: { user_action: "SUBSCRIBE_NOW", shipping_preference: "NO_SHIPPING",
          return_url: `${billingReturnUrl()}?paypal=returned`, cancel_url: `${billingReturnUrl()}?paypal=cancelled` },
      },
    });
    providerId(created.id);
    await db.update(billingIntents, { id: intent.id }, { paypalSubscriptionId: created.id, updatedAt: new Date() });
    id = created.id;
  }
  const remote = await subscription(id);
  checkBinding({ ...intent, paypalSubscriptionId: id }, remote);
  const url = trustedPayPalUrl(remote.links?.find(link => link.rel === "approve")?.href);
  await db.update(billingIntents, { id: intent.id }, { paypalSubscriptionId: remote.id, approvalUrl: url, state: "approval_pending", updatedAt: new Date() });
  return url;
}
export async function createBillingCheckout(workspaceId: number, planSlug: string, interval: BillingInterval, expectedVersionId?: number, replacePaid = false) {
  if (planSlug === "free") throw new BillingError("Free does not require PayPal checkout. Select Free to withdraw a pending purchase or stop renewals.", 400);
  await refreshPayPalCredentials();
  requireBilling();
  const [current] = await db.find(billingSubscriptions, { workspaceId });
  if (current?.paypalSubscriptionId && current.environment === getPayPalEnvironment() && !current.pendingIntentId &&
    (!current.paidThrough || current.paidThrough <= new Date())) {
    await reconcilePayPalSubscription(current.paypalSubscriptionId);
  }
  return locked(workspaceId, () => checkoutLocked(workspaceId, planSlug, interval, expectedVersionId, replacePaid));
}
export async function changeBillingSubscription(workspaceId: number, planSlug: string, interval: BillingInterval, expectedVersionId?: number) {
  await refreshPayPalCredentials();
  if (planSlug !== "free") requireBilling();
  return locked(workspaceId, async () => {
    const [record] = await db.find(billingSubscriptions, { workspaceId });
    const [pending] = planSlug === "free" && record?.pendingIntentId ? await db.find(billingIntents, {
      id: record.pendingIntentId, workspaceId, environment: record.environment,
    }) : [];
    if (planSlug === "free" && record?.pendingIntentId && !pending) throw new BillingError("Subscription purchase authorization is missing.", 409);
    const paid = !!record?.paidThrough && record.paidThrough > new Date();
    if (isManualLedger(record?.environment) && record) {
      if (planSlug !== "free") throw new BillingError("Manual payments do not change plans automatically. Request the new plan and pay it, or wait until the current period ends.", 409);
      await db.update(billingSubscriptions, { workspaceId }, { cancelAtPeriodEnd: true, canceledAt: new Date(), updatedAt: new Date() });
      return { message: "Manual payments do not renew automatically. Verified paid access remains until the paid-through date." };
    }
    if (planSlug === "free" && pending?.replacementPaymentKey) throw new BillingError("Complete the pending replacement before changing this subscription.", 409);
    const unpaidCheckout = pending && !pending.pendingRevision && ["creating", "approval_pending"].includes(pending.state);
    if (planSlug === "free" && !paid && (unpaidCheckout || !record?.paypalSubscriptionId || ["inactive", "APPROVAL_PENDING"].includes(record.status))) {
      if (record && record.environment !== getPayPalEnvironment() && (record.paypalSubscriptionId || record.pendingIntentId)) {
        throw new BillingError("Withdraw the purchase in its original PayPal environment.", 409);
      }
      const filters = [
        ...(record?.pendingIntentId ? [{ id: record.pendingIntentId }] : []),
        ...(record?.paypalSubscriptionId ? [{ paypalSubscriptionId: record.paypalSubscriptionId }] : []),
      ];
      const authorizations = record && filters.length ? await db.find(billingIntents, {
        workspaceId, environment: record.environment, $or: filters,
      }) : [];
      if (record?.paypalSubscriptionId && !authorizations.some(intent => intent.paypalSubscriptionId === record.paypalSubscriptionId)) throw new BillingError("Subscription purchase authorization is missing.", 409);
      await db.transaction(async tx => {
        await tx.find(workspaces, { id: workspaceId }, { lock: true });
        for (const intent of authorizations) await tx.update(billingIntents, { id: intent.id }, {
          state: "abandoned", approvalUrl: null, pendingRevision: null, updatedAt: new Date(),
        });
        if (record) await tx.update(billingSubscriptions, { workspaceId }, {
          planSlug: "free", planSnapshot: null, paidThrough: null, paypalSubscriptionId: null, paypalPayerId: null,
          status: "inactive", cancelAtPeriodEnd: false, canceledAt: null, allowancePeriod: null,
          creditEpoch: `expired:${record.paidThrough?.toISOString() || "never"}`,
          pendingIntentId: null, pendingPlanSlug: null, pendingInterval: null, pendingEffectiveAt: null, updatedAt: new Date(),
        });
        const { total } = await permanentCredits(tx, workspaceId);
        await tx.update(workspaces, { id: workspaceId }, { planSlug: "free", aiBillingMode: "byok", aiCreditsBalance: total, aiCreditsMonthlyAllowance: 0 });
      });
      return { message: record?.pendingIntentId ? "Pending checkout withdrawn. You remain on Free BYOK; no PayPal approval is required." : "You are on Free BYOK. No PayPal subscription or approval is required." };
    }
    requireBilling();
    if (!record?.paypalSubscriptionId || record.environment !== getPayPalEnvironment()) throw new BillingError("No subscription is available to cancel.", 409);
    const [intent] = await db.find(billingIntents, { paypalSubscriptionId: record.paypalSubscriptionId, workspaceId, environment: record.environment });
    if (!intent) throw new BillingError("Subscription purchase authorization is missing.", 409);
    const remote = await subscription(record.paypalSubscriptionId);
    checkBinding(intent, remote);
    if (planSlug === "free") {
      await stopRenewal(remote.id);
      await db.transaction(async tx => {
        await tx.find(billingSubscriptions, { workspaceId }, { lock: true });
        await tx.update(billingIntents, { id: intent.id }, { pendingRevision: null, updatedAt: new Date() });
        await tx.update(billingSubscriptions, { workspaceId }, { cancelAtPeriodEnd: true, status: "CANCELLED", canceledAt: new Date(),
          pendingIntentId: null, pendingPlanSlug: null, pendingInterval: null, pendingEffectiveAt: null, updatedAt: new Date() });
      });
      return { message: "PayPal renewals stopped. Verified paid access remains until the paid-through date." };
    }
    if (remote.status !== "ACTIVE" || !record.paidThrough || record.paidThrough <= new Date()) throw new BillingError("Plan changes require a currently paid active subscription. Cancelled subscriptions require a new purchase after expiry.", 409);
    const mapping = await getPurchasablePlan(planSlug, interval, expectedVersionId);
    const change = changeKind(mapping, interval, record, intent);
    if (change) {
      // An upgrade starts now; PayPal cannot revise between products. Both are a new subscription that replaces this one.
      const url = await checkoutLocked(workspaceId, planSlug, interval, expectedVersionId, false, change);
      return { url, message: change === "upgrade" ? UPGRADE_APPROVAL : DOWNGRADE_APPROVAL };
    }
    if (!intent.pendingRevision && mapping.paypalPlanId === intent.paypalPlanId) return { message: "This subscription already uses the selected terms." };
    if (intent.pendingRevision && (intent.pendingRevision.versionId !== mapping.versionId || intent.pendingRevision.interval !== interval)) throw new BillingError("Resolve the existing pending PayPal change before choosing another.", 409);
    const revision = intent.pendingRevision || { versionId: mapping.versionId, definition: { ...mapping.definition, catalogVersionId: mapping.versionId },
      paypalPlanId: mapping.paypalPlanId, paypalProductId: mapping.paypalProductId, paymentPolicy: mapping.paymentPolicy, interval,
      effectiveAt: record.paidThrough, requestKey: crypto.randomUUID(), approvalUrl: null, createdAt: new Date() };
    if (remote.plan_id === revision.paypalPlanId) return { message: "The approved PayPal change awaits its next verified paid renewal." };
    if (revision.approvalUrl) return { url: trustedPayPalUrl(revision.approvalUrl), message: "Complete the pending PayPal plan approval." };
    if (Date.now() - revision.createdAt.getTime() > 71 * 3600000) throw new BillingError("Uncertain PayPal revision needs operator reconciliation.", 409);
    const providerPlan = await getPayPalPlan(mapping.paypalPlanId);
    verifyPayPalPlan(providerPlan, mapping.definition, interval, mapping.paypalProductId, false, revision.paymentPolicy);
    revision.paymentPolicy ??= getPayPalPaymentPolicy(providerPlan);
    await db.transaction(async tx => {
      await tx.find(billingSubscriptions, { workspaceId }, { lock: true });
      await tx.update(billingIntents, { id: intent.id }, { pendingRevision: revision });
      await tx.update(billingSubscriptions, { workspaceId }, { pendingIntentId: intent.id, pendingPlanSlug: planSlug,
        pendingInterval: interval, pendingEffectiveAt: revision.effectiveAt, updatedAt: new Date() });
    });
    const result = await paypalRequest<{ links?: Array<{ rel: string; href: string }> }>(`/v1/billing/subscriptions/${providerId(remote.id)}/revise`, {
      method: "POST", requestId: revision.requestKey, body: { plan_id: mapping.paypalPlanId, quantity: "1",
        application_context: { return_url: `${billingReturnUrl()}?paypal=returned`, cancel_url: `${billingReturnUrl()}?paypal=cancelled` } },
    });
    const approval = result.links?.find(link => link.rel === "approve")?.href;
    if (approval) {
      const url = trustedPayPalUrl(approval);
      await db.update(billingIntents, { id: intent.id }, { pendingRevision: { ...revision, approvalUrl: url } });
      return { url, message: "Approve the change in PayPal. New terms begin only at the next verified paid renewal; no proration." };
    }
    return { message: "PayPal accepted the change. New terms begin only at the next verified paid renewal; no proration." };
  });
}
/** "upgrade" for a higher plan, "downgrade" for another product; null when a PayPal revision at renewal applies. */
function changeKind(mapping: { definition: { slug: string; monthlyPrice: number; annualMonthlyPrice: number }; paypalProductId: string }, interval: BillingInterval,
  record: BillingSubscription, intent: BillingIntent) {
  const current = record.planSnapshot || intent.planSnapshot;
  if (mapping.definition.slug !== current.slug && planChangeKind(mapping.definition, interval, current, record.interval) === "upgrade") return "upgrade" as const;
  return mapping.paypalProductId !== intent.paypalProductId ? "downgrade" as const : null;
}
function planChangeKind(next: { monthlyPrice: number; annualMonthlyPrice: number }, interval: BillingInterval, current: { monthlyPrice: number; annualMonthlyPrice: number }, currentInterval: BillingInterval) {
  return monthlyEquivalent(next, interval) > monthlyEquivalent(current, currentInterval) ? "upgrade" as const : "downgrade" as const;
}
/** What choosing a plan does to an active PayPal subscription, with the amounts to show before confirming. */
export async function quotePlanChange(workspaceId: number, planSlug: string, interval: BillingInterval, expectedVersionId?: number) {
  const [record] = await db.find(billingSubscriptions, { workspaceId });
  if (!record?.planSnapshot || !record.paidThrough || record.paidThrough <= new Date() || record.status !== "ACTIVE" ||
    !record.paypalSubscriptionId || record.environment !== getPayPalEnvironment()) return { kind: "purchase" as const };
  const [intent] = await db.find(billingIntents, { workspaceId, paypalSubscriptionId: record.paypalSubscriptionId, environment: record.environment });
  const mapping = await getPurchasablePlan(planSlug, interval, expectedVersionId);
  const kind = intent ? changeKind(mapping, interval, record, intent) : null;
  if (!kind) return { kind: "revision" as const };
  const quote = { planName: mapping.definition.name, currentPlanName: record.planSnapshot.name, interval, chargeCents: catalogAmount(mapping.definition, interval),
    monthlyCredits: mapping.definition.includedMonthlyCredits, paidThrough: record.paidThrough.toISOString() };
  if (kind === "downgrade") return { kind, ...quote };
  const [payment] = record.latestPaymentId ? await db.find(billingPayments, { paymentKey: record.latestPaymentId, workspaceId }) : [];
  const refundCents = payment && !payment.invalidatedAt && payment.paypalSubscriptionId === record.paypalSubscriptionId ?
    unusedPeriodCents(payment.amountPaid, payment.periodStart, payment.periodEnd, new Date()) : 0;
  return { kind, ...quote, refundCents, netCents: quote.chargeCents - refundCents };
}
/** Withdraws an upgrade or downgrade that PayPal has not approved yet; the current plan continues unchanged. */
export async function withdrawPlanChange(workspaceId: number) {
  await refreshPayPalCredentials();
  return locked(workspaceId, async () => {
    const [record] = await db.find(billingSubscriptions, { workspaceId });
    const [intent] = record?.pendingIntentId ? await db.find(billingIntents, { id: record.pendingIntentId, workspaceId }) : [];
    if (!intent || !(intent.upgradeFrom || (intent.expectedStart && intent.replacesSubscriptionId))) throw new BillingError("No plan change is pending.", 409);
    if (intent.paypalSubscriptionId) {
      requireBilling();
      const remote = await subscription(intent.paypalSubscriptionId);
      checkBinding(intent, remote);
      if (remote.status !== "APPROVAL_PENDING") throw new BillingError("PayPal already approved this plan change; it completes automatically.", 409);
    }
    await db.transaction(async tx => {
      await tx.find(billingSubscriptions, { workspaceId }, { lock: true });
      await tx.update(billingIntents, { id: intent.id }, { state: "abandoned", approvalUrl: null, updatedAt: new Date() });
      await tx.update(billingSubscriptions, { workspaceId }, { pendingIntentId: null, pendingPlanSlug: null, pendingInterval: null, pendingEffectiveAt: null, updatedAt: new Date() });
    });
    return { message: "Pending plan change withdrawn. Your current plan continues unchanged." };
  });
}
/** After an upgrade is paid: stops the former subscription and refunds the unused part of its last payment. Retried until done. */
async function settleUpgrade(intentId: number, deadline?: number) {
  const [intent] = await db.find(billingIntents, { id: intentId });
  const refund = intent?.upgradeRefund;
  if (!refund || refund.state !== "due") return;
  try {
    await stopRenewal(refund.paypalSubscriptionId, deadline);
    let refundId: string | null = null;
    if (refund.cents > 0) {
      const result = await paypalRequest<{ id?: unknown } | undefined>(`/v1/payments/sale/${providerId(refund.paypalTransactionId)}/refund`, {
        method: "POST", requestId: refund.requestKey, deadline,
        body: { amount: { total: (refund.cents / 100).toFixed(2), currency: "USD" }, description: "Unused part of the previous plan after an upgrade." },
      });
      refundId = typeof result?.id === "string" ? result.id : null;
    }
    await db.update(billingIntents, { id: intentId }, { upgradeRefund: { ...refund, state: refund.cents > 0 ? "refunded" : "none", refundId }, updatedAt: new Date() });
  } catch (error) {
    console.error("Upgrade settlement is pending", { intentId, reason: error instanceof Error ? error.message : "unknown" });
  }
}
export async function createBillingPortal(workspaceId: number) {
  const [record] = await db.find(billingSubscriptions, { workspaceId });
  if (isManualLedger(record?.environment)) throw new BillingError("Manual payments have no provider portal. Contact support to change how you pay.", 409);
  if (!record?.paypalSubscriptionId || record.environment !== getPayPalEnvironment()) throw new BillingError("No PayPal subscription exists for this workspace.", 409);
  return trustedPayPalUrl(`https://${getPayPalEnvironment() === "sandbox" ? "www.sandbox.paypal.com" : "www.paypal.com"}/myaccount/autopay/`);
}
export async function confirmBillingCheckout(workspaceId: number) {
  const id = await locked(workspaceId, async () => {
    const [record] = await db.find(billingSubscriptions, { workspaceId });
    const [intent] = record?.pendingIntentId ? await db.find(billingIntents, { id: record.pendingIntentId, workspaceId }) :
      record?.paypalSubscriptionId ? await db.find(billingIntents, {
        paypalSubscriptionId: record.paypalSubscriptionId, workspaceId, environment: getPayPalEnvironment(),
      }) : [];
    if (!intent?.paypalSubscriptionId || intent.environment !== getPayPalEnvironment() || intent.state === "abandoned") throw new BillingError("No authorized PayPal purchase is pending.", 409);
    const remote = await subscription(intent.paypalSubscriptionId);
    checkBinding(intent, remote);
    if (!approved.has(remote.status)) throw new BillingError("PayPal approval or payment is still pending.", 409);
    return remote.id;
  });
  await reconcilePayPalSubscription(id);
  return { message: "PayPal status refreshed. Access activates only after its completed payment is verified." };
}
async function grantAllowance(tx: Connection, payment: BillingPayment, now: Date) {
  if (payment.invalidatedAt) return false;
  const window = payment.interval === "year" ? allowanceWindow(payment.periodStart, payment.periodEnd, now) :
    payment.periodStart <= now && now < payment.periodEnd ? { start: payment.periodStart, end: payment.periodEnd } : null;
  const [record] = await tx.find(billingSubscriptions, { workspaceId: payment.workspaceId }, { lock: true });
  if (!window || !record?.paidThrough || record.paidThrough <= now ||
    record.paypalSubscriptionId !== payment.paypalSubscriptionId || record.environment !== payment.environment ||
    (record.allowancePeriod && record.allowancePeriod >= window.start)) return false;
  const grantKey = `${payment.workspaceId}:${window.start.toISOString()}:${payment.paymentKey}`;
  if ((await tx.find(billingGrants, { grantKey })).length) return false;
  await tx.insert(billingGrants, { grantKey, workspaceId: payment.workspaceId, paymentKey: payment.paymentKey,
    periodStart: window.start, periodEnd: window.end, credits: payment.planSnapshot.includedMonthlyCredits });
  const { total } = await permanentCredits(tx, payment.workspaceId);
  if (!Number.isSafeInteger(total + payment.planSnapshot.includedMonthlyCredits)) throw new BillingError("AI credit balance requires reconciliation.", 409);
  await tx.update(workspaces, { id: payment.workspaceId }, { aiCreditsBalance: total + payment.planSnapshot.includedMonthlyCredits, aiCreditsMonthlyAllowance: payment.planSnapshot.includedMonthlyCredits });
  if (record.pendingIntentId) await tx.update(billingCreditLots, {
    workspaceId: payment.workspaceId, key: `carry-intent:${record.pendingIntentId}`, held: true, revokedAt: null,
  }, { carriedEpoch: grantKey });
  await tx.update(billingSubscriptions, { workspaceId: payment.workspaceId }, { allowancePeriod: window.start, creditEpoch: grantKey, updatedAt: now });
  return true;
}
export async function applyPaidPeriod(tx: Connection, payment: BillingPayment, now: Date) {
  const [reversed] = await tx.find(billingReversals, { paymentKey: payment.paymentKey });
  if (payment.invalidatedAt || reversed || payment.periodStart > now || payment.periodEnd <= now) return false;
  const [record] = await tx.find(billingSubscriptions, { workspaceId: payment.workspaceId }, { lock: true });
  if (!record || record.environment !== payment.environment || (record.latestPaymentTime && record.latestPaymentTime > payment.paymentTime)) return false;
  const plan = payment.planSnapshot;
  await tx.update(billingSubscriptions, { workspaceId: payment.workspaceId }, {
    planSlug: plan.slug, planSnapshot: plan, paidThrough: payment.periodEnd,
    paypalSubscriptionId: payment.paypalSubscriptionId, interval: payment.interval,
    latestPaymentId: payment.paymentKey, latestPaymentTime: payment.paymentTime, updatedAt: now,
  });
  await tx.update(workspaces, { id: payment.workspaceId }, { planSlug: plan.slug,
    billingCycle: payment.interval === "year" ? "annual" : "monthly", paypalSubscriptionId: payment.paypalSubscriptionId,
    aiCreditsMonthlyAllowance: plan.includedMonthlyCredits, ...(!plan.allowsConfigurableAiMode ? { aiBillingMode: plan.defaultAiMode } : {}) });
  return grantAllowance(tx, payment, now);
}
export async function invalidatePayPalPayment(transactionId: string, reason: string) {
  return invalidatePayment(`${getPayPalEnvironment()}:${providerId(transactionId)}`, reason);
}
/** Voids a recorded payment of any ledger: revokes its credits and, when it is the current period, its paid access. */
export async function invalidatePayment(paymentKey: string, reason: string) {
  await db.insert(billingReversals, { paymentKey, reason }, { ignoreDuplicates: true });
  const [payment] = await db.find(billingPayments, { paymentKey });
  if (!payment) {
    // Not a subscription period: it may be a one-time credit pack. A reversal seen before its payment stays recorded above.
    await revokeCreditPackPayment(paymentKey, reason);
    return;
  }
  // The prorated refund issued by an upgrade: access and credits already moved to the upgrade payment.
  if (payment.supersededBy) return;
  await db.transaction(async tx => {
    const [record] = await tx.find(billingSubscriptions, { workspaceId: payment.workspaceId }, { lock: true });
    await tx.update(billingPayments, { paymentKey }, { invalidatedAt: new Date(), invalidationReason: reason });
    const [workspace] = await tx.find(workspaces, { id: payment.workspaceId }, { lock: true });
    if (!workspace) throw new BillingError("Workspace no longer exists.", 409);
    const lots = await tx.find(billingCreditLots, { workspaceId: payment.workspaceId, paymentKey, revokedAt: null });
    const revoked = lots.reduce((sum, lot) => sum + lot.remaining, 0);
    if (!Number.isSafeInteger(revoked) || revoked < 0 || revoked > workspace.aiCreditsBalance) throw new BillingError("AI credit reversal requires reconciliation.", 409);
    for (const lot of lots) await tx.update(billingCreditLots, { id: lot.id, revokedAt: null }, { remaining: 0, revokedAt: new Date() });
    if (revoked) await tx.update(workspaces, { id: payment.workspaceId }, { aiCreditsBalance: workspace.aiCreditsBalance - revoked });
    if (record?.latestPaymentId === paymentKey) {
      const [pending] = record.pendingIntentId ? await tx.find(billingIntents, { id: record.pendingIntentId, workspaceId: payment.workspaceId }) : [];
      if (pending?.replacementPaymentKey === paymentKey) await tx.update(billingCreditLots, {
        workspaceId: payment.workspaceId, key: `carry-intent:${pending.id}`, held: true,
      }, { remaining: 0, revokedAt: new Date() });
      await tx.update(billingSubscriptions, { workspaceId: payment.workspaceId }, { paidThrough: null, planSnapshot: null, creditEpoch: `reversal:${paymentKey}`, updatedAt: new Date() });
      const { total } = await permanentCredits(tx, payment.workspaceId);
      await tx.update(workspaces, { id: payment.workspaceId }, { planSlug: "free", aiBillingMode: "byok", aiCreditsBalance: total, aiCreditsMonthlyAllowance: 0 });
    }
  });
}
export async function reconcilePayPalSubscription(id: string, deadline?: number, lockDeadline?: number) {
  const initial = await subscription(id, deadline);
  if (typeof initial.custom_id !== "string") throw new BillingError("PayPal subscription has no purchase binding.");
  const [authorization] = await db.find(billingIntents, { bindingKey: initial.custom_id, environment: getPayPalEnvironment() });
  if (!authorization) return false;
  return locked(authorization.workspaceId, async () => {
    const [intent] = await db.find(billingIntents, { id: authorization.id });
    if (!intent) throw new BillingError("PayPal purchase authorization disappeared.", 409);
    if (intent.state === "replaced") return false;
    const remote = await subscription(id, deadline);
    checkBinding(intent, remote);
    if (intent.state === "abandoned") {
      if (remote.status !== "APPROVAL_PENDING") await stopRenewal(remote.id, deadline);
      return false;
    }
    if (intent.expectedStart && intent.replacesSubscriptionId && ["APPROVED", "ACTIVE"].includes(remote.status)) {
      // An approved downgrade: the current plan stops renewing and stays paid until the new subscription starts.
      const [current] = await db.find(billingSubscriptions, { workspaceId: intent.workspaceId });
      if (current?.paypalSubscriptionId === intent.replacesSubscriptionId && !canceled.has(current.status)) {
        const stopped = await stopRenewal(intent.replacesSubscriptionId, deadline);
        await db.update(billingSubscriptions, { workspaceId: intent.workspaceId, paypalSubscriptionId: intent.replacesSubscriptionId },
          { status: stopped.status, cancelAtPeriodEnd: true, canceledAt: new Date(), updatedAt: new Date() });
      }
    }
    const revision = remote.plan_id === intent.pendingRevision?.paypalPlanId ? intent.pendingRevision : null;
    const definition = revision?.definition || intent.planSnapshot;
    const billingInterval = revision?.interval || intent.interval;
    const providerPlan = await getPayPalPlan(remote.plan_id, deadline);
    // Older purchase authorizations were issued only under the original default policy.
    const expectedPolicy = (revision ? revision.paymentPolicy : intent.paymentPolicy) ?? DEFAULT_PAYPAL_PAYMENT_POLICY;
    verifyPayPalPlan(providerPlan, definition, billingInterval, intent.paypalProductId, true, expectedPolicy);
    const paymentPolicy = getPayPalPaymentPolicy(providerPlan);
    await db.update(billingIntents, { id: intent.id }, { paypalSubscriptionId: remote.id, state: approved.has(remote.status) ? remote.status.toLowerCase() : "approval_pending", updatedAt: new Date() });
    const paymentTime = remote.billing_info?.last_payment?.time;
    const evidence: Array<Omit<BillingPayment, "id">> = [];
    if (paymentTime && Number.isFinite(new Date(paymentTime).getTime())) {
      const time = new Date(paymentTime);
      const from = new Date(time.getTime() - 86400000).toISOString();
      const until = new Date(Math.min(Date.now() + 1000, time.getTime() + 86400000)).toISOString();
      const result = await paypalRequest<{ transactions: PayPalTransaction[]; links?: Array<{ rel: string }> }>(`/v1/billing/subscriptions/${providerId(id)}/transactions?start_time=${encodeURIComponent(from)}&end_time=${encodeURIComponent(until)}`, { deadline });
      if (!Array.isArray(result.transactions) || result.links?.some(link => link.rel === "next")) throw new BillingError("PayPal payment history requires reconciliation.");
      for (const transaction of result.transactions) {
        if (["REFUNDED", "PARTIALLY_REFUNDED"].includes(transaction.status)) {
          await invalidatePayPalPayment(transaction.id, "refund");
          continue;
        }
        if (transaction.status !== "COMPLETED") continue;
        const amountPaid = moneyCents(transaction.amount_with_breakdown?.gross_amount);
        const regularAmount = catalogAmount(definition, billingInterval);
        const paidAt = new Date(transaction.time);
        if (revision && paidAt < revision.effectiveAt) continue;
        const next = paidAt.getTime() === time.getTime() && remote.billing_info?.next_billing_time ? new Date(remote.billing_info.next_billing_time) : undefined;
        const anchor = revision?.effectiveAt || intent.billingAnchor || new Date(remote.start_time);
        const window = paidTransactionWindow(anchor, paidAt, billingInterval, next);
        if (!window) continue;
        if (amountPaid !== regularAmount) {
          if (!paymentPolicy.autoBillOutstanding || paidAt.getTime() !== time.getTime()) continue;
          const elapsedMonths = (window.start.getUTCFullYear() - anchor.getUTCFullYear()) * 12 + window.start.getUTCMonth() - anchor.getUTCMonth();
          const elapsedPeriods = Math.floor(elapsedMonths / (billingInterval === "year" ? 12 : 1)) + 1;
          if (amountPaid === null || amountPaid <= regularAmount || amountPaid % regularAmount !== 0 ||
            amountPaid / regularAmount > elapsedPeriods || remote.status !== "ACTIVE" || !next ||
            moneyCents(remote.billing_info?.outstanding_balance) !== 0 ||
            moneyCents(remote.billing_info?.last_payment?.amount) !== amountPaid || revision) {
            throw new BillingError("PayPal overdue collection requires reconciliation: only fully settled whole-period arrears on the current unchanged plan can activate access.");
          }
        }
        evidence.push({ paymentKey: `${intent.environment}:${providerId(transaction.id)}`, paypalTransactionId: transaction.id,
          workspaceId: intent.workspaceId, environment: intent.environment, paypalSubscriptionId: remote.id,
          planVersionId: revision?.versionId || intent.planVersionId, planSlug: definition.slug, planSnapshot: definition,
          interval: billingInterval, currency: "USD", periodStart: window.start, periodEnd: window.end,
          paymentTime: paidAt, amountPaid,
          verifiedAt: new Date(), invalidatedAt: null, invalidationReason: null });
      }
    }
    const activated = await db.transaction(async tx => {
      const [record] = await tx.find(billingSubscriptions, { workspaceId: intent.workspaceId }, { lock: true });
      if (!record || record.environment !== intent.environment) throw new BillingError("Workspace PayPal environment does not match.", 409);
      if (record.paypalSubscriptionId && record.paypalSubscriptionId !== remote.id &&
        (!Number.isFinite(new Date(remote.start_time).getTime()) ||
          (record.paidThrough && new Date(remote.start_time) < record.paidThrough && !intent.replacementPaymentKey && !intent.upgradeFrom))) throw new BillingError("Replacement cannot overlap a paid subscription.", 409);
      if (!record.paypalSubscriptionId || record.paypalSubscriptionId === remote.id) {
        await tx.update(billingSubscriptions, { workspaceId: intent.workspaceId }, { paypalSubscriptionId: remote.id,
          paypalPayerId: remote.subscriber?.payer_id || null, status: remote.status, cancelAtPeriodEnd: canceled.has(remote.status), updatedAt: new Date() });
      }
      for (const item of evidence) await tx.insert(billingPayments, item, { ignoreDuplicates: true });
      const now = new Date();
      const latest = evidence.filter(item => item.periodStart <= now && now < item.periodEnd).sort((a, b) => b.paymentTime.getTime() - a.paymentTime.getTime())[0];
      if (!latest) return false;
      const [saved] = await tx.find(billingPayments, { paymentKey: latest.paymentKey });
      if (intent.replacementPaymentKey && record.paypalSubscriptionId !== remote.id) {
        const [old] = await tx.find(billingPayments, { paymentKey: intent.replacementPaymentKey, workspaceId: intent.workspaceId, environment: intent.environment });
        const [oldReversal] = await tx.find(billingReversals, { paymentKey: intent.replacementPaymentKey });
        const [newReversal] = await tx.find(billingReversals, { paymentKey: saved.paymentKey });
        if (saved.invalidatedAt || newReversal) return false;
        if (!old ||
          old.paypalSubscriptionId !== record.paypalSubscriptionId || intent.replacesSubscriptionId !== record.paypalSubscriptionId ||
          record.latestPaymentId !== old.paymentKey || record.status !== "CANCELLED" || old.currency !== "USD" ||
          (!old.invalidatedAt && !oldReversal && (!record.paidThrough || old.periodEnd.getTime() !== record.paidThrough.getTime())) ||
          saved.paymentTime < old.periodStart || saved.paymentTime > now) {
          throw new BillingError("Replacement payment requires reconciliation before activation.", 409);
        }
        const [workspace] = await tx.find(workspaces, { id: intent.workspaceId }, { lock: true });
        if (!workspace) throw new BillingError("Workspace no longer exists.", 409);
        const { total } = await permanentCredits(tx, intent.workspaceId);
        const carried = workspace.aiCreditsBalance - total;
        const compensation = old.invalidatedAt || oldReversal ? 0 : replacementCreditAmount(old.amountPaid, old.periodStart, old.periodEnd, saved.paymentTime);
        const [held] = await tx.find(billingCreditLots, { workspaceId: intent.workspaceId, key: `carry-intent:${intent.id}`, revokedAt: null });
        const heldCredits = held?.held ? held.remaining : 0;
        if (!Number.isSafeInteger(carried) || carried < 0 || !Number.isSafeInteger(heldCredits) || heldCredits < 0 ||
          !Number.isSafeInteger(workspace.aiCreditsBalance + heldCredits + compensation)) throw new BillingError("AI credit balance requires reconciliation.", 409);
        if (held) {
          await tx.update(billingCreditLots, { id: held.id }, { held: false, remaining: heldCredits + carried });
        } else if (!old.invalidatedAt && !oldReversal) {
          await tx.insert(billingCreditLots, { workspaceId: intent.workspaceId, key: `carry:${saved.paymentKey}`, paymentKey: null, carriedEpoch: record.creditEpoch, remaining: carried });
        }
        if (compensation) await tx.insert(billingCreditLots, { workspaceId: intent.workspaceId, key: `compensation:${saved.paymentKey}`, paymentKey: old.paymentKey, remaining: compensation });
        await tx.update(workspaces, { id: intent.workspaceId }, { aiCreditsBalance: workspace.aiCreditsBalance + heldCredits + compensation });
        await tx.update(billingSubscriptions, { workspaceId: intent.workspaceId }, { allowancePeriod: null });
        await tx.update(billingIntents, { workspaceId: intent.workspaceId, paypalSubscriptionId: old.paypalSubscriptionId }, { state: "replaced", updatedAt: now });
      }
      if (intent.upgradeFrom && record.paypalSubscriptionId !== remote.id) {
        const [newReversal] = await tx.find(billingReversals, { paymentKey: saved.paymentKey });
        if (saved.invalidatedAt || newReversal) return false;
        if (record.paypalSubscriptionId !== intent.upgradeFrom.paypalSubscriptionId) throw new BillingError("Upgrade payment requires reconciliation before activation.", 409);
        const [old] = record.latestPaymentId ? await tx.find(billingPayments, { paymentKey: record.latestPaymentId, workspaceId: intent.workspaceId, environment: intent.environment }) : [];
        const [oldReversal] = old ? await tx.find(billingReversals, { paymentKey: old.paymentKey }) : [];
        const refundable = !!old && !old.invalidatedAt && !oldReversal && old.paypalSubscriptionId === record.paypalSubscriptionId && old.currency === "USD";
        const cents = refundable ? unusedPeriodCents(old.amountPaid, old.periodStart, old.periodEnd, saved.paymentTime) : 0;
        if (refundable) await tx.update(billingPayments, { paymentKey: old.paymentKey }, { supersededBy: saved.paymentKey });
        await tx.update(billingIntents, { workspaceId: intent.workspaceId, paypalSubscriptionId: record.paypalSubscriptionId }, { state: "replaced", pendingRevision: null, updatedAt: now });
        await tx.update(billingIntents, { id: intent.id }, { upgradeRefund: { paymentKey: old?.paymentKey ?? "", paypalTransactionId: old?.paypalTransactionId ?? "",
          paypalSubscriptionId: record.paypalSubscriptionId, cents, requestKey: crypto.randomUUID(), state: "due", refundId: null }, updatedAt: now });
      }
      const granted = await applyPaidPeriod(tx, saved, now);
      if (!saved.invalidatedAt && !(await tx.find(billingReversals, { paymentKey: saved.paymentKey })).length) {
        if (revision) await tx.update(billingIntents, { id: intent.id }, { planVersionId: revision.versionId, planSnapshot: revision.definition,
          paypalPlanId: revision.paypalPlanId, paymentPolicy: revision.paymentPolicy ?? paymentPolicy, interval: revision.interval, billingAnchor: revision.effectiveAt, pendingRevision: null, updatedAt: now });
        await tx.update(billingSubscriptions, { workspaceId: intent.workspaceId }, {
          status: remote.status, paypalPayerId: remote.subscriber?.payer_id || null,
          cancelAtPeriodEnd: canceled.has(remote.status),
          ...(record.pendingIntentId === intent.id && (!intent.pendingRevision || revision) ? { pendingIntentId: null, pendingPlanSlug: null, pendingInterval: null, pendingEffectiveAt: null } : {}),
        });
      }
      return granted;
    });
    if (intent.upgradeFrom) await settleUpgrade(intent.id, deadline);
    return activated;
  }, lockDeadline);
}
export async function refreshSubscriptionAllowances(options: { now?: Date; limit?: number; deadline?: number; reconcile?: boolean } = {}) {
  await refreshPayPalCredentials();
  const now = options.now || new Date(), limit = Math.max(1, Math.min(options.limit || 100, 500));
  const records = await db.find(billingSubscriptions, { environment: { $in: currentLedgers() } }, { limit, sort: { updatedAt: 1 } });
  let granted = 0, expired = 0, failed = 0;
  for (const record of records) {
    if (options.deadline && Date.now() >= options.deadline) break;
    if (options.reconcile !== false && record.environment !== MANUAL_LEDGER && getBillingReadiness().configured) {
      try {
        const [pending] = record.pendingIntentId ? await db.find(billingIntents, { id: record.pendingIntentId }) : [];
        for (const id of new Set([record.paypalSubscriptionId, pending?.paypalSubscriptionId].filter((value): value is string => !!value))) {
          if (await reconcilePayPalSubscription(id, options.deadline)) granted++;
        }
      } catch { failed++; console.error("PayPal subscription reconciliation failed", { workspaceId: record.workspaceId }); }
    }
    const result = await db.transaction(async tx => {
      const [current] = await tx.find(billingSubscriptions, { workspaceId: record.workspaceId }, { lock: true });
      const [payment] = await tx.find(billingPayments, { workspaceId: record.workspaceId, environment: current?.environment ?? record.environment,
        paypalSubscriptionId: current?.paypalSubscriptionId, periodStart: { $lte: now }, periodEnd: { $gt: now }, invalidatedAt: null }, { limit: 1, sort: { paymentTime: -1 } });
      if (payment) return await applyPaidPeriod(tx, payment, now) ? "granted" : undefined;
      if (!current?.paidThrough || current.paidThrough <= now) {
        const [workspace] = await tx.find(workspaces, { id: record.workspaceId }, { lock: true });
        if (!workspace) throw new BillingError("Workspace no longer exists.", 409);
        const { total } = await permanentCredits(tx, record.workspaceId);
        const [pending] = current?.pendingIntentId ? await tx.find(billingIntents, { id: current.pendingIntentId, workspaceId: record.workspaceId }) : [];
        if (current?.paidThrough && current.creditEpoch !== `expired:${current.paidThrough.toISOString()}` && pending?.replacementPaymentKey) {
          const [held] = await tx.find(billingCreditLots, { workspaceId: record.workspaceId, key: `carry-intent:${pending.id}`, held: true, revokedAt: null });
          if (held) {
            const remaining = workspace.aiCreditsBalance - total;
            if (!Number.isSafeInteger(remaining) || remaining < 0 || !Number.isSafeInteger(held.remaining + remaining)) throw new BillingError("AI credit balance requires reconciliation.", 409);
            await tx.update(billingCreditLots, { id: held.id }, { remaining: held.remaining + remaining, carriedEpoch: current.creditEpoch });
          }
        }
        await tx.update(workspaces, { id: record.workspaceId }, { planSlug: "free", aiBillingMode: "byok", aiCreditsBalance: total, aiCreditsMonthlyAllowance: 0 });
        await tx.update(billingSubscriptions, { workspaceId: record.workspaceId }, { creditEpoch: `expired:${current?.paidThrough?.toISOString() || "never"}`, updatedAt: now });
        return current?.planSlug !== "free" ? "expired" : undefined;
      }
      await tx.update(billingSubscriptions, { workspaceId: record.workspaceId }, { updatedAt: now });
    });
    if (result === "granted") granted++;
    if (result === "expired") expired++;
  }
  return { scanned: records.length, granted, expired, failed };
}
function creditPackOrderId(event: PayPalEvent) {
  const resource = event.resource as { id?: unknown; custom_id?: unknown; purchase_units?: { custom_id?: unknown }[]; supplementary_data?: { related_ids?: { order_id?: unknown } } };
  if (event.event_type === "CHECKOUT.ORDER.APPROVED") {
    return typeof resource.id === "string" && String(resource.purchase_units?.[0]?.custom_id ?? "").startsWith("pack:") ? resource.id : null;
  }
  if (event.event_type === "PAYMENT.CAPTURE.COMPLETED") {
    const orderId = resource.supplementary_data?.related_ids?.order_id;
    return typeof orderId === "string" && String(resource.custom_id ?? "").startsWith("pack:") ? orderId : null;
  }
  return null;
}
/** A refund resource links back to the capture it refunds (rel "up"). */
function refundedCaptureId(resource: Record<string, unknown>) {
  const links = Array.isArray(resource.links) ? resource.links as { rel?: unknown; href?: unknown }[] : [];
  const href = links.find(link => link.rel === "up" && typeof link.href === "string")?.href;
  return typeof href === "string" ? /\/v2\/payments\/captures\/([A-Za-z0-9_-]{1,64})$/.exec(href)?.[1] : undefined;
}
export async function processBillingEvent(event: PayPalEvent, options: { lockDeadline?: number } = {}) {
  const eventKey = `${getPayPalEnvironment()}:${event.id}`;
  const lockDeadline = options.lockDeadline ?? Date.now() + 12000;
  await db.insert(billingEvents, { eventKey, type: event.event_type }, { ignoreDuplicates: true });
  await leaseWithRetry(`billing-event:${eventKey}`, async () => {
    const [inbox] = await db.find(billingEvents, { eventKey });
    if (inbox.status === "processed") return true;
    await db.update(billingEvents, { eventKey }, { status: "processing", attempts: inbox.attempts + 1 });
    try {
      const resource = event.resource;
      if (["PAYMENT.SALE.REFUNDED", "PAYMENT.SALE.REVERSED"].includes(event.event_type)) {
        const id = typeof resource.sale_id === "string" ? resource.sale_id :
          event.event_type === "PAYMENT.SALE.REVERSED" || resource.state === "refunded" || resource.state === "partially_refunded" ? resource.id : undefined;
        if (typeof id !== "string") throw new BillingError("PayPal reversal lacks its original transaction identifier.");
        await invalidatePayPalPayment(id, "refund_or_reversal");
      }

      // One-time credit packs (Orders v2). Approval and completion both finish the purchase if the buyer never returned.
      const packOrderId = creditPackOrderId(event);
      if (packOrderId) await completePayPalCreditPack(packOrderId).catch(error => {
        // A withdrawn, foreign or mismatched order cannot be fixed by redelivery; only an unreachable PayPal is retried.
        if (!(error instanceof BillingError) || error.status === 503) throw error;
        console.warn("PayPal credit pack event ignored", { status: error.status, reason: error.message });
      });
      if (["PAYMENT.CAPTURE.REFUNDED", "PAYMENT.CAPTURE.REVERSED"].includes(event.event_type)) {
        const captureId = event.event_type === "PAYMENT.CAPTURE.REVERSED" ? resource.id : refundedCaptureId(resource);
        if (typeof captureId !== "string") throw new BillingError("PayPal capture reversal lacks its capture identifier.");
        await invalidatePayPalPayment(captureId, "refund_or_reversal");
      }

      if (event.event_type.startsWith("CUSTOMER.DISPUTE.")) {
        if (typeof resource.dispute_id !== "string") throw new BillingError("PayPal dispute lacks its identifier.");
        const dispute = await getPayPalDispute(resource.dispute_id);
        for (const transaction of dispute.disputed_transactions) {
          const transactionId = transaction.seller_transaction_id;
          if (!transactionId) throw new BillingError("PayPal dispute lacks its seller transaction identifier.");
          if (dispute.status === "RESOLVED" && dispute.dispute_outcome?.outcome_code === "RESOLVED_BUYER_FAVOUR") {
            await invalidatePayPalPayment(transactionId, "dispute_lost");
          }
          const [payment] = await db.find(billingPayments, { paymentKey: `${getPayPalEnvironment()}:${providerId(transactionId)}` });
          if (payment) await reconcilePayPalSubscription(payment.paypalSubscriptionId, undefined, lockDeadline);
        }
      }
      const id = event.event_type.startsWith("BILLING.SUBSCRIPTION.") ? resource.id : resource.billing_agreement_id;
      if (typeof id === "string") await reconcilePayPalSubscription(id, undefined, lockDeadline);
      await db.update(billingEvents, { eventKey }, { status: "processed", processedAt: new Date() });
      return true;
    } catch (error) { await db.update(billingEvents, { eventKey }, { status: "failed" }); throw error; }
  }, lockDeadline);
}

export async function getPaidSubscriptionMrr() {
  const now = new Date();
  const records = await db.find(billingSubscriptions, { environment: { $in: currentLedgers() }, paidThrough: { $gt: now } });
  return Math.round(records.reduce((sum, record) => sum + (record.planSnapshot ?
    record.interval === "year" ? record.planSnapshot.annualMonthlyPrice : record.planSnapshot.monthlyPrice : 0), 0) * 100) / 100;
}
