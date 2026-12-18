// Runs inside scripts/test-mongo.mjs (isolated in-memory replica set, already initialized).
import assert from "node:assert/strict";
import "./register-ts.mjs";

const { db, closeDatabase } = await import("../src/db/index.ts");
const { loginAttempts } = await import("../src/db/account-schema.ts");
const { assertLoginAllowed, recordLoginFailure, clearLoginFailures, clientIp, consumeRegistrationAttempt, LOGIN_EMAIL_LIMIT, LOGIN_IP_LIMIT, LOGIN_WINDOW_MS, REGISTRATION_IP_LIMIT, REGISTRATION_WINDOW_MS } = await import("../src/lib/login-throttle.ts");

try {
  await db.remove(loginAttempts, {});
  const now = new Date();
  const email = "victim@example.test", ip = "203.0.113.7";

  for (let i = 0; i < LOGIN_EMAIL_LIMIT - 1; i++) await recordLoginFailure(email, ip, now);
  await assertLoginAllowed(email, ip, now);
  await recordLoginFailure(email, ip, now);
  await assert.rejects(assertLoginAllowed(email, ip, now), error => error.status === 429 && /15 minutes/.test(error.message), "The 5th failure locks the email");
  await assert.rejects(assertLoginAllowed(email, "198.51.100.1", now), error => error.status === 429, "Changing IP does not bypass the per-email limit");
  await assertLoginAllowed("someone-else@example.test", "198.51.100.1", now);

  const afterWindow = new Date(now.getTime() + LOGIN_WINDOW_MS + 1000);
  await assertLoginAllowed(email, ip, afterWindow);
  await recordLoginFailure(email, ip, afterWindow);
  const [emailRow] = (await db.find(loginAttempts, {})).filter(row => row.key.startsWith("email:"));
  assert.equal(emailRow.failures, 1, "An expired window restarts the count");
  assert.ok(!JSON.stringify(await db.find(loginAttempts, {})).includes(email), "Emails and IPs are stored only as hashes");

  await clearLoginFailures(email);
  assert.equal((await db.find(loginAttempts, {})).filter(row => row.key.startsWith("email:")).length, 0, "Success clears the email counter");

  await db.remove(loginAttempts, {});
  for (let i = 0; i < LOGIN_IP_LIMIT; i++) await recordLoginFailure(`spray-${i}@example.test`, ip, now);
  await assert.rejects(assertLoginAllowed("fresh@example.test", ip, now), error => error.status === 429, "Spraying many emails from one IP is limited");

  await db.remove(loginAttempts, {});
  await Promise.all(Array.from({ length: 6 }, () => recordLoginFailure("race@example.test", "192.0.2.9", now)));
  const [raced] = (await db.find(loginAttempts, {})).filter(row => row.key.startsWith("email:"));
  assert.equal(raced.failures, 6, "Concurrent failures are all counted");

  assert.equal(clientIp(new Headers({ "x-forwarded-for": "203.0.113.5, 10.0.0.1" })), "203.0.113.5");
  assert.equal(clientIp(new Headers()), "unknown");

  await db.remove(loginAttempts, {});
  const signupIp = "198.51.100.20";
  for (let i = 0; i < REGISTRATION_IP_LIMIT; i++) await consumeRegistrationAttempt(signupIp, now);
  await assert.rejects(consumeRegistrationAttempt(signupIp, now), error => error.status === 429 && /60 minutes/.test(error.message), "The 11th sign-up from one IP within an hour is refused");
  const [signupRow] = await db.find(loginAttempts, { key: { $regex: "^register-ip:" } });
  assert.equal(signupRow.failures, REGISTRATION_IP_LIMIT, "Refused attempts are not counted, so the window is not extended");
  await consumeRegistrationAttempt("198.51.100.21", now);
  await consumeRegistrationAttempt(signupIp, new Date(now.getTime() + REGISTRATION_WINDOW_MS + 1000));
  await assertLoginAllowed("victim@example.test", signupIp, now);
  console.log("Login throttle checks passed: per-email and per-IP limits, window expiry, reset on success, hashed keys and concurrent failures; per-IP registration limit.");
} finally {
  await db.remove(loginAttempts, {});
  await closeDatabase();
}
