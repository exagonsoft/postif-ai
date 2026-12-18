import { db } from "@/db";
import { increment } from "@/db/filters";
import { loginAttempts } from "@/db/account-schema";
import { hashToken } from "./crypto";
import { WorkflowError } from "./post-policy";

export const LOGIN_WINDOW_MS = 15 * 60_000;
/** Failed sign-ins allowed per email address in one window. Applies whether or not the account exists. */
export const LOGIN_EMAIL_LIMIT = 5;
/** Failed sign-ins allowed per client IP in one window (covers spraying many addresses). */
export const LOGIN_IP_LIMIT = 30;

/**
 * Best-effort client IP from the first X-Forwarded-For hop. A client can spoof this to evade the IP
 * limit, but never the per-email limit, which is the one that protects individual accounts.
 */
export function clientIp(headers: Headers) {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return (forwarded || headers.get("x-real-ip")?.trim() || "unknown").slice(0, 64);
}

const emailKey = (email: string) => `email:${hashToken(email)}`;
const checks = (email: string, ip: string) => [
  { key: emailKey(email), limit: LOGIN_EMAIL_LIMIT },
  { key: `ip:${hashToken(ip)}`, limit: LOGIN_IP_LIMIT },
];

/** Throws 429 while the email or the IP has used up its failures for the current window. */
export async function assertLoginAllowed(email: string, ip: string, now = new Date()) {
  const limits = checks(email, ip);
  const rows = await db.find(loginAttempts, { key: { $in: limits.map(check => check.key) }, expiresAt: { $gt: now } });
  for (const row of rows) {
    if (row.failures < limits.find(check => check.key === row.key)!.limit) continue;
    const minutes = minutesLeft(row.expiresAt, now);
    throw new WorkflowError(`Too many sign-in attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`, 429);
  }
}

/**
 * Adds one to a key's counter in a transaction, starting a new window when the previous one has expired.
 * With a limit, a key that has already reached it is rejected with 429 instead of being counted again.
 */
async function bump(key: string, windowMs: number, now: Date, limit?: { max: number; message: (minutes: number) => string }) {
  const expiresAt = new Date(now.getTime() + windowMs);
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.transaction(async tx => {
        const [row] = await tx.find(loginAttempts, { key }, { lock: true });
        if (!row) return void await tx.insert(loginAttempts, { key, failures: 1, expiresAt });
        if (row.expiresAt <= now) return void await tx.update(loginAttempts, { key }, { failures: 1, expiresAt });
        if (limit && row.failures >= limit.max) throw new WorkflowError(limit.message(minutesLeft(row.expiresAt, now)), 429);
        await tx.update(loginAttempts, { key }, { failures: increment(1) });
      });
    } catch (error) {
      // Two concurrent first attempts can both try to insert the row: the loser retries as an increment.
      if (attempt === 0 && (error as { code?: number }).code === 11000) continue;
      throw error;
    }
  }
}

const minutesLeft = (expiresAt: Date, now: Date) => Math.max(1, Math.ceil((expiresAt.getTime() - now.getTime()) / 60_000));

/** Counts one failure for the email and for the IP. */
export async function recordLoginFailure(email: string, ip: string, now = new Date()) {
  for (const { key } of checks(email, ip)) await bump(key, LOGIN_WINDOW_MS, now);
}

export const REGISTRATION_WINDOW_MS = 60 * 60_000;
/** Accounts that one client IP may create per hour; stops scripted mass sign-ups for free workspaces. */
export const REGISTRATION_IP_LIMIT = 10;

/** Counts a registration attempt for the IP, or throws 429 when it has used up the hour's allowance. */
export async function consumeRegistrationAttempt(ip: string, now = new Date()) {
  await bump(`register-ip:${hashToken(ip)}`, REGISTRATION_WINDOW_MS, now, {
    max: REGISTRATION_IP_LIMIT,
    message: minutes => `Too many accounts were created from this network. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
  });
}

/** A successful sign-in resets that email's counter (the IP counter keeps protecting other accounts). */
export async function clearLoginFailures(email: string) {
  const key = emailKey(email);
  if ((await db.count(loginAttempts, { key })) > 0) await db.remove(loginAttempts, { key });
}
