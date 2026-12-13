// Manual payment gateway against a real MongoDB replica set (started by scripts/test-mongo.mjs).
import "./register-ts.mjs";
import assert from "node:assert/strict";

const { db, closeDatabase } = await import("../src/db/index.ts");
const { users, workspaces, auditLogs } = await import("../src/db/schema.ts");
const { billingSubscriptions, billingPayments } = await import("../src/db/billing-schema.ts");
const { manualPaymentRequests } = await import("../src/db/payment-schema.ts");
const { catalogPlans } = await import("../src/db/catalog-schema.ts");
const { manageCatalog, getCatalogPlans } = await import("../src/lib/billing-catalog.ts");
const { savePaymentSettings, getCheckoutReadiness, getPaymentSettings } = await import("../src/lib/payments/settings.ts");
const { requestManualPayment, recordManualPayment, voidManualPayment, withdrawManualRequests, getManualPaymentsOverview } = await import("../src/lib/payments/manual.ts");
const { getWorkspaceEntitlements } = await import("../src/lib/entitlements.ts");
const { refreshSubscriptionAllowances, getPaidSubscriptionMrr, createBillingCheckout } = await import("../src/lib/subscriptions.ts");
const { billingAnniversary } = await import("../src/lib/billing-policy.ts");

assert.equal(process.env.BILLING_ENABLED, "true", "Run through test-mongo.mjs, which enables billing for this suite.");
const [operatorUser] = await db.insert(users, { email: "payments-operator@example.test", name: "Operator", passwordHash: "test", systemRole: "operator" });
const operator = { user: { id: operatorUser.id, email: operatorUser.email, systemRole: "operator" } };
const customer = { user: { id: 0, email: "customer@example.test", systemRole: "user" } };
async function workspace(slug) {
  const [owner] = await db.insert(users, { email: `${slug}@example.test`, name: slug, passwordHash: "test" });
  const [created] = await db.insert(workspaces, { name: slug, slug, ownerId: owner.id, aiCreditsBalance: 0 });
  return created;
}
try {
  // Without a saved choice the deployment keeps PayPal, and nobody but an operator can change that.
  assert.equal((await getPaymentSettings()).provider, "paypal");
  await assert.rejects(savePaymentSettings(customer, { provider: "manual", manualInstructions: "x" }), { status: 403 });
  await assert.rejects(savePaymentSettings(operator, { provider: "manual", manualInstructions: "  " }), /instructions/);
  await assert.rejects(savePaymentSettings(operator, { provider: "stripe", manualInstructions: "" }), { status: 400 });
  await savePaymentSettings(operator, { provider: "manual", manualInstructions: "Transfer to Bank 123.\r\nSend the receipt to billing." });
  assert.equal((await getPaymentSettings()).manualInstructions, "Transfer to Bank 123.\nSend the receipt to billing.");
  assert.deepEqual((await getCheckoutReadiness()).missing, []);
  assert.equal((await getCheckoutReadiness()).ready, true);
  assert.equal(await db.count(auditLogs, { action: "billing.gateway_updated" }), 1);

  // With manual payments active, paid plans publish locally: no PayPal call is possible (no credentials exist).
  await manageCatalog(operator, { action: "initialize_defaults" });
  const [paidRow] = await db.find(catalogPlans, { slug: { $ne: "free" } }, { sort: { id: 1 }, limit: 1 });
  await manageCatalog(operator, { action: "publish_plan", id: paidRow.id, revision: paidRow.revision });
  const plan = (await getCatalogPlans()).find(item => item.slug === paidRow.slug);
  assert.ok(plan?.purchasable && plan.catalogVersionId, "The locally published paid plan must be purchasable");

  // A request gives a reference but grants nothing.
  const first = await workspace("manual-first");
  await assert.rejects(createBillingCheckout(first.id, plan.slug, "month", plan.catalogVersionId), /PayPal|unavailable/i, "PayPal checkout must not run while it is unconfigured");
  const requested = await requestManualPayment(first.id, "owner@example.test", plan.slug, "month", plan.catalogVersionId);
  assert.match(requested.manual.reference, new RegExp(`^PF-${first.id}-[0-9A-F]{6}$`));
  assert.equal(requested.manual.amount, Math.round(plan.monthlyPrice * 100));
  assert.equal((await getWorkspaceEntitlements(first.id)).paid, false);
  const again = await requestManualPayment(first.id, "owner@example.test", plan.slug, "year", plan.catalogVersionId);
  assert.equal(await db.count(manualPaymentRequests, { workspaceId: first.id, status: "pending" }), 1, "A new request replaces the previous one");
  await assert.rejects(requestManualPayment(first.id, "owner@example.test", plan.slug, "month", plan.catalogVersionId + 999), /Catalog changed/);

  // The operator records it: access and monthly credits follow the same path as a verified provider payment.
  const [pending] = await db.find(manualPaymentRequests, { reference: again.manual.reference });
  await assert.rejects(recordManualPayment(customer, { requestId: pending.id, externalReference: "BANK-1" }), { status: 403 });
  await assert.rejects(recordManualPayment(operator, { requestId: pending.id, externalReference: "" }), { status: 400 });
  const mrrBefore = await getPaidSubscriptionMrr();
  const recorded = await recordManualPayment(operator, { requestId: pending.id, externalReference: "BANK-1" });
  await assert.rejects(recordManualPayment(operator, { requestId: pending.id, externalReference: "BANK-1" }), /no longer pending/);
  const access = await getWorkspaceEntitlements(first.id);
  assert.equal(access.paid, true);
  assert.equal(access.plan.slug, plan.slug);
  const [subscription] = await db.find(billingSubscriptions, { workspaceId: first.id });
  assert.equal(subscription.environment, "manual");
  assert.equal(subscription.interval, "year");
  assert.equal(subscription.paidThrough.toISOString(), recorded.periodEnd);
  assert.equal(new Date(recorded.periodEnd).getTime(), billingAnniversary(new Date(recorded.periodStart), 1, "year").getTime());
  const [credited] = await db.find(workspaces, { id: first.id });
  assert.equal(credited.aiCreditsBalance, plan.includedMonthlyCredits);
  assert.equal(credited.planSlug, plan.slug);
  assert.equal((await db.find(manualPaymentRequests, { id: pending.id }))[0].status, "recorded");
  assert.equal(Math.round((await getPaidSubscriptionMrr() - mrrBefore) * 100), Math.round(plan.annualMonthlyPrice * 100), "Manual subscribers count toward MRR");

  // Paying the same plan ahead starts right after the current period; the sweep switches to it at the boundary.
  const ahead = await recordManualPayment(operator, { workspaceId: first.id, planSlug: plan.slug, interval: "year", externalReference: "BANK-2" });
  assert.equal(ahead.periodStart, recorded.periodEnd);
  assert.equal((await db.find(billingSubscriptions, { workspaceId: first.id }))[0].paidThrough.toISOString(), recorded.periodEnd, "Future periods apply only when they begin");
  const boundary = new Date(new Date(recorded.periodEnd).getTime() + 1000);
  await refreshSubscriptionAllowances({ now: boundary, reconcile: false });
  assert.equal((await db.find(billingSubscriptions, { workspaceId: first.id }))[0].paidThrough.toISOString(), ahead.periodEnd);

  // Voiding the payment that grants access ends it and revokes nothing it did not grant.
  await assert.rejects(voidManualPayment(operator, { paymentKey: ahead.paymentKey, reason: "" }), { status: 400 });
  await voidManualPayment(operator, { paymentKey: ahead.paymentKey, reason: "Recorded twice" });
  await assert.rejects(voidManualPayment(operator, { paymentKey: ahead.paymentKey, reason: "again" }), /already voided/);
  assert.equal((await db.find(billingSubscriptions, { workspaceId: first.id }))[0].paidThrough, null);
  assert.equal((await getWorkspaceEntitlements(first.id)).paid, false);
  assert.ok((await db.find(billingPayments, { paymentKey: ahead.paymentKey }))[0].invalidatedAt);

  // A workspace still renewing through PayPal is never charged twice.
  const paypal = await workspace("manual-paypal");
  await db.insert(billingSubscriptions, { workspaceId: paypal.id, environment: "sandbox", status: "ACTIVE", paypalSubscriptionId: "I-ACTIVE",
    paidThrough: new Date(Date.now() + 86400000), planSnapshot: plan, planSlug: plan.slug });
  await assert.rejects(requestManualPayment(paypal.id, "owner@example.test", plan.slug, "month"), /still renews/);
  await assert.rejects(recordManualPayment(operator, { workspaceId: paypal.id, planSlug: plan.slug, interval: "month", externalReference: "BANK-3" }), /PayPal paid access/);

  // Withdrawal and the operator overview.
  const third = await workspace("manual-withdraw");
  await requestManualPayment(third.id, "owner@example.test", plan.slug, "month");
  assert.equal(await withdrawManualRequests(third.id), true);
  assert.equal(await withdrawManualRequests(third.id), false);
  const overview = await getManualPaymentsOverview(operator);
  assert.equal(overview.requests.length, 0);
  assert.equal(overview.payments.length, 2);
  assert.ok(overview.payments.some(payment => payment.voided && payment.reference === "BANK-2"));

  // Pausing sales keeps existing access readable but nothing new can be requested.
  await savePaymentSettings(operator, { provider: "none", manualInstructions: "" });
  assert.equal((await getCheckoutReadiness()).ready, false);
  await assert.rejects(requestManualPayment(third.id, "owner@example.test", plan.slug, "month"), /not the active payment method/);
  console.log("Manual payment checks passed: gateway settings, local catalog, requests, recording, early renewal, voiding and PayPal conflicts.");
} finally {
  await closeDatabase();
}
