// The managed AI spend guard and the AI cost report against a real MongoDB replica set.
import "./register-ts.mjs";
import assert from "node:assert/strict";

process.env.RUNWAY_API_KEY = "offline-runway";
delete process.env.OPENAI_ADMIN_KEY;
delete process.env.SMTP_URL;

const { db, closeDatabase } = await import("../src/db/index.ts");
const { users, workspaces, aiUsageRecords, auditLogs } = await import("../src/db/schema.ts");
const { aiSpendGuard, aiProviderSnapshots } = await import("../src/db/ai-cost-schema.ts");
const { evaluateSpendGuard, manageSpendGuard, assertManagedAiAvailable, getAiCostReport } = await import("../src/lib/ai-costs.ts");

if (process.env.MONGO_TEST_DATABASE !== "true") throw new Error("Run through the isolated MongoDB test runner.");

// Offline Runway: the organization endpoint reports whatever balance the test sets.
let runwayBalance = 10000;
let runwayDown = false;
globalThis.fetch = async url => {
  if (new URL(url).hostname !== "api.dev.runwayml.com") throw new Error(`Unexpected request to ${url}`);
  if (runwayDown) return new Response("unavailable", { status: 503 });
  return Response.json({ creditBalance: runwayBalance, tier: { maxMonthlyCreditSpend: 10000 } });
};

const stamp = Date.now();
const [operatorUser] = await db.insert(users, { email: `guard-operator-${stamp}@example.test`, name: "Operator", passwordHash: "test", systemRole: "operator" });
const operator = { user: { id: operatorUser.id, email: operatorUser.email, systemRole: "operator" } };
const customer = { user: { id: 0, email: "c@example.test", systemRole: "user" } };
const [owner] = await db.insert(users, { email: `guard-owner-${stamp}@example.test`, name: "Owner", passwordHash: "test" });
const [workspace] = await db.insert(workspaces, { name: "Guard", slug: `guard-${stamp}`, ownerId: owner.id, aiBillingMode: "managed", aiCreditsBalance: 500, aiCreditsMonthlyAllowance: 500 });
const usage = (fields) => db.insert(aiUsageRecords, { workspaceId: workspace.id, operation: "multi_platform_generation", billingMode: "managed", ...fields });
const guard = async () => (await db.find(aiSpendGuard, { key: "global" }))[0];

try {
  // Only operators see costs or change the guard.
  await assert.rejects(getAiCostReport(customer), error => error.status === 403);
  await assert.rejects(manageSpendGuard(customer, { action: "pause" }), error => error.status === 403);

  // First check: a baseline Runway snapshot, nothing to explain, the guard stays active.
  // Earlier suites share this database, so totals are compared with this baseline.
  let result = await evaluateSpendGuard({ force: true });
  const baseCredits = result.check.creditsCharged;
  const baseReport = await getAiCostReport(operator);
  assert.equal(result.paused, false);
  assert.equal((await guard()).state, "active");
  assert.equal((await db.find(aiProviderSnapshots, {})).length, 1);
  await assertManagedAiAvailable();

  // A second check within ten minutes is skipped unless forced.
  assert.deepEqual(await evaluateSpendGuard(), { skipped: true });

  // App usage charged in credits explains its own cost: 2,000 tokens of gpt-4o-mini for 5 credits.
  await usage({ model: "gpt-4o-mini", creditsUsed: 5, tokensEstimate: 2000, executionSource: "openai_live" });
  runwayBalance -= 120; // one 5-second video's worth, below the USD 5 floor
  result = await evaluateSpendGuard({ force: true });
  assert.equal(result.paused, false, "Small spend under the floor never pauses");
  assert.equal(result.check.creditsCharged, baseCredits + 5);
  assert.equal(result.check.runwayRealUsd, 1.2);

  // A provider outage is reported, not treated as spend.
  runwayDown = true;
  result = await evaluateSpendGuard({ force: true });
  assert.equal(result.paused, false);
  assert.match(result.check.errors.join(" "), /HTTP 503/);
  runwayDown = false;

  // Runway spends USD 20 the app never started: the key is being used elsewhere. The guard pauses.
  runwayBalance -= 2000;
  result = await evaluateSpendGuard({ force: true });
  assert.equal(result.paused, true);
  assert.match(result.reasons.join(" "), /Runway spent USD 21\.2 in 24 hours/);
  const paused = await guard();
  assert.equal(paused.state, "paused");
  assert.ok(paused.pausedAt instanceof Date);
  assert.equal((await db.find(auditLogs, { action: "ai.spend_guard_paused" })).length, 1);
  await assert.rejects(assertManagedAiAvailable(), error => error.status === 503 && /No credits were charged/.test(error.message));

  // Still paused on the next check, and no second alert.
  await evaluateSpendGuard({ force: true });
  assert.equal((await guard()).state, "paused");
  assert.equal((await db.find(auditLogs, { action: "ai.spend_guard_paused" })).length, 1);

  // Resuming needs a note, starts a fresh Runway baseline, and the old spend no longer counts.
  await assert.rejects(manageSpendGuard(operator, { action: "resume", note: "  " }), error => error.status === 400);
  let report = await manageSpendGuard(operator, { action: "resume", note: "Rotated the Runway key." });
  assert.equal(report.guard.state, "active");
  assert.equal((await db.find(aiProviderSnapshots, {})).length, 0);
  assert.equal((await db.find(auditLogs, { action: "ai.spend_guard_resumed" }))[0].metadata.note, "Rotated the Runway key.");
  result = await evaluateSpendGuard({ force: true });
  assert.equal(result.paused, false);
  await assertManagedAiAvailable();

  // App spend that credits do not cover (a billing bug) pauses too: USD 2.10 of text charged no credits, above a USD 1 floor.
  await assert.rejects(manageSpendGuard(operator, { action: "set_floor", floorUsd: 0 }), error => error.status === 400);
  await manageSpendGuard(operator, { action: "set_floor", floorUsd: 1 });
  assert.equal((await guard()).floorUsd, 1);
  await usage({ model: "gpt-4o-mini", creditsUsed: 0, tokensEstimate: 2_000_000, executionSource: "openai_live" }); // USD 0.60 uncharged
  await usage({ model: "unknown-model", creditsUsed: 0, tokensEstimate: 100_000, executionSource: "openai_live" }); // USD 1.50 uncharged
  result = await evaluateSpendGuard({ force: true });
  assert.equal(result.paused, true);
  assert.match(result.reasons.join(" "), /more than twice what the credits charged cover/);

  // Manual pause and resume.
  await manageSpendGuard(operator, { action: "resume", note: "Fixed the uncharged path." });
  await manageSpendGuard(operator, { action: "pause" });
  assert.match((await guard()).reason, /Paused manually by guard-operator/);
  await manageSpendGuard(operator, { action: "resume", note: "Test over." });
  await assert.rejects(manageSpendGuard(operator, { action: "explode" }), error => error.status === 400);

  // The report: estimated cost per kind, credits used (purchases excluded), and the workspace ranking.
  await usage({ model: "credit-pack", creditsUsed: -500, tokensEstimate: 0, executionSource: "credit_pack" });
  report = await getAiCostReport(operator);
  assert.equal(report.volume.credits, baseReport.volume.credits + 5, "Credit purchases are not AI usage");
  assert.equal(report.volume.textRequests, baseReport.volume.textRequests + 3);
  assert.ok(Math.abs(report.cost.text - baseReport.cost.text - 2.1) < 0.011);
  const row = report.workspaces.find(item => item.id === workspace.id);
  assert.equal(row.cost, 2.1);
  assert.equal(row.credits, 5, "Credit purchases are not counted as AI usage for the workspace either");
  assert.equal(row.share, null, "A workspace without a paid plan has no price share");
  assert.equal(report.costShare === null, report.revenue.total === 0);
  console.log("Spend guard checks passed: pause on unexplained spend, outage tolerance, resume with a fresh baseline and cost report.");
} finally {
  await db.remove(aiSpendGuard, { key: "global" });
  await db.remove(aiProviderSnapshots, {});
  await closeDatabase();
}
