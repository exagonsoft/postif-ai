// Platform incidents and the worker heartbeat check against a real MongoDB replica set.
import "./register-ts.mjs";
import assert from "node:assert/strict";

delete process.env.SMTP_URL;
if (process.env.MONGO_TEST_DATABASE !== "true") throw new Error("Run through the isolated MongoDB test runner.");

const { db, closeDatabase } = await import("../src/db/index.ts");
const { platformIncidents, workerStates } = await import("../src/db/worker-schema.ts");
const { recordIncident, resolveIncident, listIncidents, countOpenIncidents, checkWorkerHeartbeat, sanitizeIncidentMessage, INCIDENT_REALERT_MS } = await import("../src/lib/platform-incidents.ts");
const { getPlatformAttention } = await import("../src/lib/platform-admin.ts");

const row = async key => (await db.find(platformIncidents, { key }))[0];
try {
  // Secrets, addresses and query strings never reach the stored message.
  const clean = sanitizeIncidentMessage(new Error("Failed https://api.example.com/v1/x?token=abc for owner@example.com with Bearer sk-abcdefghijk password=hunter2"));
  assert.match(clean, /^Error: Failed https:\/\/api\.example\.com\/v1\/x for \[email\]/);
  for (const secret of ["token=abc", "owner@example.com", "sk-abcdefghijk", "hunter2"]) assert.ok(!clean.includes(secret), secret);
  assert.ok(sanitizeIncidentMessage("x".repeat(1000)).length <= 300);

  // A new incident opens with one occurrence and claims the alert; repeats count up without alerting again.
  const first = await recordIncident({ source: "worker", key: "phase:media:failed", message: "TimeoutError: slow" });
  assert.equal(first.key, "worker:phase:media:failed");
  const alertedAt = (await row(first.key)).lastAlertAt;
  assert.ok(alertedAt instanceof Date);
  await recordIncident({ source: "worker", key: "phase:media:failed", message: "TimeoutError: slower" });
  let incident = await row(first.key);
  assert.equal(incident.count, 2);
  assert.equal(incident.message, "TimeoutError: slower");
  assert.equal(incident.lastAlertAt.getTime(), alertedAt.getTime());
  assert.equal(await countOpenIncidents(), 1);
  assert.equal((await getPlatformAttention()).incidents, 1);

  // After the reminder interval it alerts again.
  await db.update(platformIncidents, { key: first.key }, { lastAlertAt: new Date(Date.now() - INCIDENT_REALERT_MS - 1000) });
  await recordIncident({ source: "worker", key: "phase:media:failed", message: "again" });
  assert.ok((await row(first.key)).lastAlertAt.getTime() > alertedAt.getTime());

  // Resolving closes it once; the next failure reopens it fresh and alerts.
  assert.ok(await resolveIncident(incident.id, "operator@example.test"));
  assert.equal(await resolveIncident(incident.id, "operator@example.test"), null);
  assert.equal(await countOpenIncidents(), 0);
  await recordIncident({ source: "worker", key: "phase:media:failed", message: "back" });
  incident = await row(first.key);
  assert.equal(incident.status, "open");
  assert.equal(incident.count, 1);
  assert.equal(incident.resolvedBy, null);
  assert.equal((await listIncidents()).length, 1);

  // Keys are bounded and safe; recording never throws.
  const odd = await recordIncident({ source: "request", key: "render:GET:/app/[id]?x=<script>".repeat(10), message: "boom" });
  assert.ok(odd.key.length <= 130 && !/[<>?\s]/.test(odd.key));

  // Heartbeat: in production a missing or old sweep opens the worker incident; a fresh one resolves it.
  const env = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    let health = await checkWorkerHeartbeat();
    assert.equal(health.stale, true);
    assert.equal((await row("worker:stale")).status, "open");
    await db.upsert(workerStates, "key", { key: "sweep", phase: "sweep", token: "t", status: "completed" }, { heartbeatAt: new Date(Date.now() - 11 * 60000) });
    health = await checkWorkerHeartbeat();
    assert.equal(health.stale, true);
    assert.match((await row("worker:stale")).message, /No worker sweep for 11 minutes/);
    await db.update(workerStates, { key: "sweep" }, { heartbeatAt: new Date() });
    health = await checkWorkerHeartbeat();
    assert.equal(health.stale, false);
    const resolved = await row("worker:stale");
    assert.equal(resolved.status, "resolved");
    assert.equal(resolved.resolvedBy, "automatic");
  } finally { process.env.NODE_ENV = env; }
  console.log("platform incidents: ok");
} finally {
  await closeDatabase();
}
