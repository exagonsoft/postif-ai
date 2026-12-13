// One-time AI credit packs (PayPal Orders v2 and manual payments) against a real MongoDB replica set.
import "./register-ts.mjs";
import assert from "node:assert/strict";

process.env.BILLING_ENABLED = "true";
process.env.BILLING_APP_URL = "https://billing.example.test";
process.env.PAYPAL_CLIENT_ID = "offline-client";
process.env.PAYPAL_CLIENT_SECRET = "offline-secret";
process.env.PAYPAL_WEBHOOK_ID = "offline-webhook";
delete process.env.PAYPAL_ENVIRONMENT;

const { db, closeDatabase } = await import("../src/db/index.ts");
const { users, workspaces, aiUsageRecords, auditLogs } = await import("../src/db/schema.ts");
const { billingCreditLots } = await import("../src/db/billing-schema.ts");
const { creditPackOrders } = await import("../src/db/payment-schema.ts");
const { setTestSubscription } = await import("./fixtures/subscription.mjs");
const { CREDIT_PACKS, requestCreditPack, completePayPalCreditPack, recordCreditPackPayment, voidCreditPackPayment, getPendingCreditPack, getCreditPacksOverview } = await import("../src/lib/credit-packs.ts");
const { processBillingEvent, invalidatePayPalPayment } = await import("../src/lib/subscriptions.ts");
const { reserveCredits, permanentCredits } = await import("../src/lib/ai-credit-wallet.ts");
const { savePaymentSettings } = await import("../src/lib/payments/settings.ts");

if (process.env.MONGO_TEST_DATABASE !== "true") throw new Error("Run through the isolated MongoDB test runner.");

// Offline PayPal: each order is created with the amount we send and captured as `captureMode` says.
const orders = new Map();
const calls = [];
let captureMode = "completed";
let nextOrder = 1;
globalThis.fetch = async (url, options = {}) => {
  const { pathname } = new URL(url);
  calls.push({ pathname, method: options.method || "GET", body: options.body?.startsWith?.("{") ? JSON.parse(options.body) : undefined, requestId: options.headers?.["PayPal-Request-Id"] });
  if (pathname === "/v1/oauth2/token") return Response.json({ access_token: "offline-token", expires_in: 3600 });
  if (pathname === "/v2/checkout/orders" && options.method === "POST") {
    const body = JSON.parse(options.body);
    const id = `ORDER${nextOrder++}`;
    orders.set(id, { id, status: "PAYER_ACTION_REQUIRED", purchase_units: [{ custom_id: body.purchase_units[0].custom_id, amount: body.purchase_units[0].amount }] });
    return Response.json({ id, status: "PAYER_ACTION_REQUIRED", links: [{ rel: "payer-action", href: `https://www.sandbox.paypal.com/checkoutnow?token=${id}` }] });
  }
  const capture = /^\/v2\/checkout\/orders\/([A-Z0-9]+)\/capture$/.exec(pathname);
  const read = /^\/v2\/checkout\/orders\/([A-Z0-9]+)$/.exec(pathname);
  const order = orders.get((capture || read)?.[1]);
  if (capture && order) {
    if (order.status === "COMPLETED") return Response.json({ name: "UNPROCESSABLE_ENTITY", details: [{ issue: "ORDER_ALREADY_CAPTURED" }] }, { status: 422 });
    if (captureMode === "pending") return Response.json({ ...order, status: "COMPLETED", purchase_units: [{ ...order.purchase_units[0], payments: { captures: [{ id: `CAP-${order.id}`, status: "PENDING", amount: order.purchase_units[0].amount }] } }] });
    const amount = captureMode === "underpaid" ? { currency_code: "USD", value: "1.00" } : order.purchase_units[0].amount;
    Object.assign(order, { status: "COMPLETED", purchase_units: [{ ...order.purchase_units[0], payments: { captures: [{ id: `CAP-${order.id}`, status: "COMPLETED", amount }] } }] });
    return Response.json(order);
  }
  if (read && order) return Response.json(order);
  return Response.json({ name: "RESOURCE_NOT_FOUND" }, { status: 404 });
};

async function workspace(slug, plan) {
  const [owner] = await db.insert(users, { email: `${slug}@example.test`, name: slug, passwordHash: "test" });
  const included = plan === "pro_ai" ? 1000 : 0;
  const [created] = await db.insert(workspaces, { name: slug, slug, ownerId: owner.id, aiBillingMode: "managed", aiCreditsBalance: included, aiCreditsMonthlyAllowance: included });
  if (plan) await setTestSubscription(created.id, plan);
  return created;
}
const balance = async id => (await db.find(workspaces, { id }))[0].aiCreditsBalance;
const order = async id => (await db.find(creditPackOrders, { id }))[0];
const operator = async () => {
  const [user] = await db.insert(users, { email: `packs-operator-${Date.now()}@example.test`, name: "Operator", passwordHash: "test", systemRole: "operator" });
  return { user: { id: user.id, email: user.email, systemRole: "operator" } };
};

try {
  // Earlier suites share this database and may leave another gateway active.
  const admin = await operator();
  await savePaymentSettings(admin, { provider: "paypal", manualInstructions: "" });

  // Packs are only sold where managed credits can be spent.
  const free = await workspace("packs-free");
  await assert.rejects(requestCreditPack(free.id, "o@example.test", "credits_500"), { status: 409, message: /managed AI/ });
  const byokOnly = await workspace("packs-byok", "starter_byok");
  await assert.rejects(requestCreditPack(byokOnly.id, "o@example.test", "credits_500"), { status: 409 });
  const pro = await workspace("packs-pro", "pro_ai");
  await assert.rejects(requestCreditPack(pro.id, "o@example.test", "credits_9999"), { status: 400 });
  assert.equal(await db.count(creditPackOrders, {}), 0, "Rejected requests create no orders");

  // PayPal: the order carries the exact price and a custom id tying it to our row.
  const started = await requestCreditPack(pro.id, "o@example.test", "credits_500");
  assert.match(started.url, /^https:\/\/www\.sandbox\.paypal\.com\/checkoutnow\?token=ORDER1$/);
  const [first] = await db.find(creditPackOrders, { workspaceId: pro.id });
  assert.equal(first.paypalOrderId, "ORDER1");
  const created = calls.find(call => call.pathname === "/v2/checkout/orders");
  assert.deepEqual(created.body.purchase_units[0].amount, { currency_code: "USD", value: "10.00" });
  assert.equal(created.body.purchase_units[0].custom_id, `pack:${first.id}`);
  assert.equal(created.body.payment_source.paypal.experience_context.return_url, `https://billing.example.test/app/billing?credit_pack=${first.id}`);
  assert.equal(created.requestId, `postif-pack-${first.id}`);
  assert.equal(await balance(pro.id), 1000, "Nothing is granted before the payment is captured");

  // Another workspace cannot complete it; a capture PayPal has not completed grants nothing yet.
  await assert.rejects(completePayPalCreditPack("ORDER1", free.id), { status: 404 });
  captureMode = "pending";
  assert.deepEqual(await completePayPalCreditPack("ORDER1", pro.id), { status: "processing", credits: 0 });
  assert.equal(await balance(pro.id), 1000);
  orders.get("ORDER1").status = "APPROVED";

  // The return page and the webhook race: the credits are granted exactly once.
  captureMode = "completed";
  const results = await Promise.all([
    completePayPalCreditPack("ORDER1", pro.id),
    processBillingEvent({ id: "WH-PACK-1", event_type: "CHECKOUT.ORDER.APPROVED", resource: { id: "ORDER1", purchase_units: [{ custom_id: `pack:${first.id}` }] } }),
  ]);
  assert.equal(results[0].status, "paid");
  assert.equal(await balance(pro.id), 1500);
  assert.equal((await order(first.id)).status, "paid");
  assert.equal((await order(first.id)).paymentKey, "sandbox:CAP-ORDER1");
  assert.equal(await db.count(billingCreditLots, { workspaceId: pro.id, key: `pack:${first.id}`, remaining: 500 }), 1);
  assert.equal((await permanentCredits(db, pro.id)).total, 500, "Pack credits are permanent");
  assert.equal(await db.count(aiUsageRecords, { workspaceId: pro.id, executionSource: "credit_pack", creditsUsed: -500 }), 1);
  assert.deepEqual(await completePayPalCreditPack("ORDER1", pro.id), { status: "paid", credits: 500 });
  assert.equal(await balance(pro.id), 1500, "Completing again changes nothing");

  // The monthly allowance is spent first; a refund takes back only what is left of the pack.
  await db.transaction(async tx => {
    const [current] = await tx.find(workspaces, { id: pro.id }, { lock: true });
    await reserveCredits(tx, current, 1200);
  });
  assert.equal(await balance(pro.id), 300);
  assert.equal((await db.find(billingCreditLots, { key: `pack:${first.id}` }))[0].remaining, 300);
  await processBillingEvent({ id: "WH-PACK-REFUND", event_type: "PAYMENT.CAPTURE.REFUNDED",
    resource: { id: "REFUND1", links: [{ rel: "up", href: "https://api.sandbox.paypal.com/v2/payments/captures/CAP-ORDER1" }] } });
  assert.equal(await balance(pro.id), 0, "Unspent pack credits are revoked; spent ones cannot be");
  assert.equal((await order(first.id)).status, "reversed");
  assert.equal(await db.count(auditLogs, { action: "billing.credit_pack_reversed", resourceId: "sandbox:CAP-ORDER1" }), 1);
  await processBillingEvent({ id: "WH-PACK-REFUND-2", event_type: "PAYMENT.CAPTURE.REVERSED", resource: { id: "CAP-ORDER1" } });
  assert.equal(await balance(pro.id), 0, "A second reversal of the same payment changes nothing");

  // A payment that does not match the pack is never granted.
  await requestCreditPack(pro.id, "o@example.test", "credits_1500");
  const [second] = await db.find(creditPackOrders, { paypalOrderId: "ORDER2" });
  captureMode = "underpaid";
  await assert.rejects(completePayPalCreditPack("ORDER2", pro.id), { status: 409, message: /does not match/ });
  assert.equal(await balance(pro.id), 0);
  assert.equal((await order(second.id)).status, "pending");

  // A refund seen before the capture is confirmed here wins: nothing is granted.
  captureMode = "completed";
  await requestCreditPack(pro.id, "o@example.test", "credits_5000");
  const [third] = await db.find(creditPackOrders, { paypalOrderId: "ORDER3" });
  await invalidatePayPalPayment("CAP-ORDER3", "refund_or_reversal");
  assert.equal((await completePayPalCreditPack("ORDER3", pro.id)).status, "reversed");
  assert.equal(await balance(pro.id), 0);
  assert.equal((await order(third.id)).status, "reversed");

  // Events for orders that are not ours are acknowledged, so PayPal does not redeliver them forever.
  await processBillingEvent({ id: "WH-FOREIGN", event_type: "CHECKOUT.ORDER.APPROVED", resource: { id: "FOREIGN1", purchase_units: [{ custom_id: "pack:999999" }] } });

  // Manual payments: a reference first, the credits only when the operator records the money.
  await savePaymentSettings(admin, { provider: "manual", manualInstructions: "Transfer to Bank 123." });
  const manual = await requestCreditPack(pro.id, "o@example.test", "credits_1500");
  assert.match(manual.manual.reference, new RegExp(`^PF-C${pro.id}-[0-9A-F]{6}$`));
  assert.equal(manual.manual.amount, 2500);
  assert.equal(manual.manual.instructions, "Transfer to Bank 123.");
  const again = await requestCreditPack(pro.id, "o@example.test", "credits_500");
  assert.equal(await db.count(creditPackOrders, { workspaceId: pro.id, provider: "manual", status: "pending" }), 1, "A new request replaces the previous one");
  const pending = await getPendingCreditPack(pro.id);
  assert.equal(pending.reference, again.manual.reference);
  const customer = { user: { id: 0, email: "c@example.test", systemRole: "user" } };
  await assert.rejects(recordCreditPackPayment(customer, { orderId: pending.id, externalReference: "TX-1" }), { status: 403 });
  assert.equal(await balance(pro.id), 0);
  const recorded = await recordCreditPackPayment(admin, { orderId: pending.id, externalReference: "BANK-TX-77" });
  assert.equal(recorded.credits, 500);
  assert.equal(await balance(pro.id), 500);
  await assert.rejects(recordCreditPackPayment(admin, { orderId: pending.id, externalReference: "BANK-TX-77" }), { status: 409 });
  assert.equal(await getPendingCreditPack(pro.id), null);
  const overview = await getCreditPacksOverview(admin);
  assert.ok(overview.payments.some(row => row.paymentKey === recorded.paymentKey && row.reference === "BANK-TX-77"));
  await voidCreditPackPayment(admin, { paymentKey: recorded.paymentKey, reason: "Recorded by mistake" });
  assert.equal(await balance(pro.id), 0);
  await assert.rejects(voidCreditPackPayment(admin, { paymentKey: recorded.paymentKey, reason: "again" }), { status: 409 });

  // Purchases stop when the operator pauses them.
  await savePaymentSettings(admin, { provider: "none", manualInstructions: "" });
  await assert.rejects(requestCreditPack(pro.id, "o@example.test", "credits_500"), { status: 503 });
  assert.equal(CREDIT_PACKS.length, 3);
  await savePaymentSettings(admin, { provider: "paypal", manualInstructions: "" });
  console.log("Credit pack checks passed: eligibility, PayPal order terms, single grant under races, pending and mismatched captures, refunds after spending, early reversals, foreign events, manual record and void, paused purchases.");
} finally {
  await closeDatabase();
}
