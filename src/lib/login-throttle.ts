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
    const minutes = Math.max(1, Math.ceil((row.expiresAt.getTime() - now.getTime()) / 60_000));
    throw new WorkflowError(`Too many sign-in attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`, 429);
  }
}

/** Counts one failure per key in a transaction, starting a new window when the previous one has expired. */
export async function recordLoginFailure(email: string, ip: string, now = new Date()) {
  const expiresAt = new Date(now.getTime() + LOGIN_WINDOW_MS);
  for (const { key } of checks(email, ip)) {
    for (let attempt = 0; ; attempt++) {
      try {
        await db.transaction(async tx => {
          const [row] = await tx.find(loginAttempts, { key }, { lock: true });
          if (!row) await tx.insert(loginAttempts, { key, failures: 1, expiresAt });
          else if (row.expiresAt <= now) await tx.update(loginAttempts, { key }, { failures: 1, expiresAt });
          else await tx.update(loginAttempts, { key }, { failures: increment(1) });
        });
        break;
      } catch (error) {
        // Two concurrent first failures can both try to insert the row: the loser retries as an increment.
        if (attempt === 0 && (error as { code?: number }).code === 11000) continue;
        throw error;
      }
    }
  }
}

/** A successful sign-in resets that email's counter (the IP counter keeps protecting other accounts). */
export async function clearLoginFailures(email: string) {
  const key = emailKey(email);
  if ((await db.count(loginAttempts, { key })) > 0) await db.remove(loginAttempts, { key });
}
