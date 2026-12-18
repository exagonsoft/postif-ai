import type { BillingIntent } from "../db/billing-schema";
// UTC anniversary months clamp the day, retaining the original billing anchor.
export function allowanceWindow(start: Date, end: Date, now: Date) {
  if (now < start || now >= end) return null;
  const anniversary = (offset: number) => {
    const date = new Date(start);
    date.setUTCDate(1);
    date.setUTCMonth(start.getUTCMonth() + offset);
    const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    date.setUTCDate(Math.min(start.getUTCDate(), last));
    return date;
  };
  let index = (now.getUTCFullYear() - start.getUTCFullYear()) * 12 + now.getUTCMonth() - start.getUTCMonth();
  if (anniversary(index) > now) index--;
  return { start: anniversary(index), end: new Date(Math.min(anniversary(index + 1).getTime(), end.getTime())) };
}

export function billingAnniversary(anchor: Date, offset: number, interval: "month" | "year") {
  const result = new Date(anchor);
  result.setUTCDate(1);
  result.setUTCMonth(anchor.getUTCMonth() + offset * (interval === "year" ? 12 : 1));
  const last = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
  result.setUTCDate(Math.min(anchor.getUTCDate(), last));
  return result;
}
export function paidTransactionWindow(anchor: Date, paymentTime: Date, interval: "month" | "year", nextBilling?: Date) {
  if (!Number.isFinite(anchor.getTime()) || !Number.isFinite(paymentTime.getTime()) || paymentTime < anchor) return null;
  const months = (paymentTime.getUTCFullYear() - anchor.getUTCFullYear()) * 12 + paymentTime.getUTCMonth() - anchor.getUTCMonth();
  let offset = Math.floor(months / (interval === "year" ? 12 : 1));
  if (billingAnniversary(anchor, offset, interval) > paymentTime) offset--;
  const start = billingAnniversary(anchor, offset, interval);
  let end = billingAnniversary(anchor, offset + 1, interval);
  if (nextBilling) {
    if (!Number.isFinite(nextBilling.getTime()) || nextBilling <= paymentTime ||
      nextBilling.getTime() - paymentTime.getTime() > (interval === "year" ? 366 : 31) * 86400000) return null;
    end = nextBilling;
  }
  return start <= paymentTime && paymentTime < end ? { start, end } : null;
}

export function replacementCreditAmount(amountCents: number, start: Date, end: Date, replacement: Date) {
  const from = start.getTime(), until = end.getTime(), at = replacement.getTime();
  if (!Number.isSafeInteger(amountCents) || amountCents < 0 ||
    !Number.isSafeInteger(from) || !Number.isSafeInteger(until) || !Number.isSafeInteger(at) || until <= from || at < from ||
    !Number.isSafeInteger(until - from)) {
    throw new Error("Paid period requires reconciliation before calculating replacement credits.");
  }
  if (at >= until || !amountCents) return 0;
  const numerator = BigInt(amountCents) * BigInt(30) * BigInt(until - at);
  const denominator = BigInt(100) * BigInt(until - from);
  const credits = (numerator + denominator - BigInt(1)) / denominator;
  if (credits > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Replacement credit amount exceeds the supported limit.");
  return Number(credits);
}

/** The unused part of a paid period, in cents, rounded down so a refund never exceeds what was paid. */
export function unusedPeriodCents(amountCents: number, start: Date, end: Date, at: Date) {
  const from = start.getTime(), until = end.getTime(), now = at.getTime();
  if (!Number.isSafeInteger(amountCents) || amountCents < 0 ||
    !Number.isSafeInteger(from) || !Number.isSafeInteger(until) || !Number.isSafeInteger(now) || until <= from) {
    throw new Error("Paid period requires reconciliation before calculating its unused part.");
  }
  if (now >= until || !amountCents) return 0;
  return Number(BigInt(amountCents) * BigInt(until - Math.max(now, from)) / BigInt(until - from));
}
/** Price per month of a plan on a billing interval, used to tell an upgrade from a downgrade. */
export function monthlyEquivalent(plan: { monthlyPrice: number; annualMonthlyPrice: number }, interval: "month" | "year") {
  return interval === "year" ? plan.annualMonthlyPrice : plan.monthlyPrice;
}
/** Where a pending purchase or plan change stands with PayPal, so the page can say what it is waiting for. */
export function billingPendingStage(intent: Pick<BillingIntent, "state" | "paypalSubscriptionId" | "pendingRevision" | "expectedStart"> | undefined, currentSubscriptionId: string | null) {
  if (!intent || intent.state === "abandoned") return null;
  if (intent.paypalSubscriptionId && intent.paypalSubscriptionId === currentSubscriptionId) return intent.pendingRevision ? "revision" as const : null;
  if (["creating", "approval_pending"].includes(intent.state)) return "approval" as const;
  return intent.expectedStart ? "scheduled" as const : "confirming" as const;
}
