// Trial credits: granted once on email verification, spent as managed AI on Free without a key, never for video.
import "./register-ts.mjs";
import assert from "node:assert/strict";

if (process.env.MONGO_TEST_DATABASE !== "true") throw new Error("Run through the isolated MongoDB test runner.");
process.env.OPENAI_API_KEY = "offline-openai";
process.env.RUNWAY_API_KEY = "offline-runway";

const { db, closeDatabase } = await import("../src/db/index.ts");
const { users, workspaces, aiConfigurations, aiUsageRecords, auditLogs } = await import("../src/db/schema.ts");
const { billingCreditLots } = await import("../src/db/billing-schema.ts");
const { TRIAL_CREDITS, effectiveAiMode, grantTrialCredits, workspaceAiMode } = await import("../src/lib/trial-credits.ts");
const { getPlanDefinition } = await import("../src/lib/plans.ts");
const { markUserEmailVerified, returnWorkspaceCredits } = await import("../src/lib/platform-admin.ts");
const { videoGenerationAvailable } = await import("../src/lib/media-generation.ts");
const { managedCosts } = await import("../src/lib/ai-costs.ts");

const free = getPlanDefinition("free");
try {
  // The mode rule on its own.
  assert.equal(effectiveAiMode(free, { aiBillingMode: "byok", aiCreditsBalance: 0 }, null), "byok");
  assert.equal(effectiveAiMode(free, { aiBillingMode: "byok", aiCreditsBalance: 100 }, null), "managed");
  assert.equal(effectiveAiMode(free, { aiBillingMode: "byok", aiCreditsBalance: 100 }, { encryptedApiKey: "x" }), "byok", "an own key wins over trial credits");
  assert.equal(effectiveAiMode(getPlanDefinition("starter_ai"), { aiBillingMode: "byok", aiCreditsBalance: 0 }, null), "managed");
  assert.equal(effectiveAiMode(getPlanDefinition("starter_byok"), { aiBillingMode: "byok", aiCreditsBalance: 500 }, null), "byok", "only Free turns credits into managed AI");
  const pro = getPlanDefinition("pro_byok");
  assert.equal(effectiveAiMode(pro, { aiBillingMode: "managed", aiCreditsBalance: 0 }, { mode: "byok" }), "byok");
  assert.equal(effectiveAiMode(pro, { aiBillingMode: "managed", aiCreditsBalance: 0 }, null), "managed");

  const stamp = Date.now();
  const [operator] = await db.insert(users, { email: `trial-operator-${stamp}@example.test`, name: "Operator", passwordHash: "test", systemRole: "operator" });
  const actor = { user: { id: operator.id, email: operator.email, systemRole: "operator" } };
  const [owner] = await db.insert(users, { email: `trial-owner-${stamp}@example.test`, name: "Owner", passwordHash: "test", emailVerified: false });
  const [first] = await db.insert(workspaces, { name: "First", slug: `trial-first-${stamp}`, ownerId: owner.id, planSlug: "free", aiBillingMode: "byok", aiCreditsBalance: 0, aiCreditsMonthlyAllowance: 0 });
  const [second] = await db.insert(workspaces, { name: "Second", slug: `trial-second-${stamp}`, ownerId: owner.id, planSlug: "free", aiBillingMode: "byok", aiCreditsBalance: 0, aiCreditsMonthlyAllowance: 0 });
  const balance = async id => (await db.find(workspaces, { id }))[0].aiCreditsBalance;

  // Before verification: no credits, BYOK, no video.
  assert.equal(await workspaceAiMode(db, free, (await db.find(workspaces, { id: first.id }))[0]), "byok");
  assert.equal(await videoGenerationAvailable(first.id), false);

  // Verifying the email grants the trial once, to the oldest Free workspace, as a permanent lot.
  await markUserEmailVerified(actor, { userId: owner.id });
  assert.equal(await balance(first.id), TRIAL_CREDITS);
  assert.equal(await balance(second.id), 0);
  const [lot] = await db.find(billingCreditLots, { key: `trial:user:${owner.id}` });
  assert.equal(lot.workspaceId, first.id);
  assert.equal(lot.remaining, TRIAL_CREDITS);
  assert.equal(await db.count(auditLogs, { action: "billing.trial_credits_granted", workspaceId: first.id }), 1);
  // Repeats never grant twice.
  assert.equal(await db.transaction(tx => grantTrialCredits(tx, owner.id, "test")), 0);
  await markUserEmailVerified(actor, { userId: owner.id });
  assert.equal(await balance(first.id), TRIAL_CREDITS);

  // With the trial: managed AI for text and images, still no video or GIF on Free.
  const workspace = (await db.find(workspaces, { id: first.id }))[0];
  assert.equal(await workspaceAiMode(db, free, workspace), "managed");
  assert.equal(await videoGenerationAvailable(first.id), false);
  // An own key switches back to BYOK and leaves the trial untouched.
  await db.insert(aiConfigurations, { workspaceId: first.id, encryptedApiKey: "encrypted", mode: "byok" });
  assert.equal(await workspaceAiMode(db, free, workspace), "byok");

  // The grant is not usage: it does not offset the credits the spend guard compares with provider cost.
  const usage = await db.find(aiUsageRecords, { workspaceId: first.id });
  assert.deepEqual(usage.map(row => [row.executionSource, row.creditsUsed]), [["trial_credits", -TRIAL_CREDITS]]);
  const costs = await managedCosts(new Date(Date.now() - 3600000));
  assert.equal(costs.perWorkspace.get(first.id), undefined);

  // A person without a Free workspace (already upgraded) gets nothing, and nothing breaks.
  const [paid] = await db.insert(users, { email: `trial-paid-${stamp}@example.test`, name: "Paid", passwordHash: "test", emailVerified: false });
  await db.insert(workspaces, { name: "Paid", slug: `trial-paid-${stamp}`, ownerId: paid.id, planSlug: "starter_ai", aiBillingMode: "managed", aiCreditsBalance: 500, aiCreditsMonthlyAllowance: 500 });
  assert.equal(await db.transaction(tx => grantTrialCredits(tx, paid.id, "test")), 0);
  // Support can return credits with a reason: a permanent lot, an audit entry, and not counted as usage.
  const customer = { user: { id: owner.id, email: owner.email, systemRole: "user" } };
  await assert.rejects(returnWorkspaceCredits(customer, { workspaceId: first.id, credits: 120, reason: "Unusable clip" }), error => error.status === 403);
  await assert.rejects(returnWorkspaceCredits(actor, { workspaceId: first.id, credits: 5000, reason: "Unusable clip" }), /1 and 2,000/);
  await assert.rejects(returnWorkspaceCredits(actor, { workspaceId: first.id, credits: 120, reason: "x" }), /reason/);
  const before = await balance(first.id);
  const returned = await returnWorkspaceCredits(actor, { workspaceId: first.id, credits: 120, reason: "Video 42 came out unusable" });
  assert.equal(returned.balance, before + 120);
  assert.equal(await balance(first.id), before + 120);
  assert.equal((await db.find(billingCreditLots, { workspaceId: first.id, key: /^support:/ }))[0].remaining, 120);
  const [audit] = await db.find(auditLogs, { action: "admin.credits_returned", workspaceId: first.id });
  assert.equal(audit.metadata.reason, "Video 42 came out unusable");
  assert.equal((await managedCosts(new Date(Date.now() - 3600000))).perWorkspace.get(first.id), undefined, "returned credits are not usage");
  console.log("trial credits: ok");
} finally {
  await closeDatabase();
}
