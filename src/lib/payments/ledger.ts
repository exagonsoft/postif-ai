import { getPayPalEnvironment, type PayPalEnvironment } from "../paypal";

/**
 * A billing ledger names where a subscription's paid periods come from. PayPal keeps one ledger per
 * environment (sandbox, live), so switching PAYPAL_ENVIRONMENT never mixes test and real money.
 * Payments an operator records by hand (transfer, cash, wallets) live in the "manual" ledger, which
 * is valid in every deployment. Ledger names are stored in the existing `environment` fields, so
 * records written before payment gateways became pluggable need no migration.
 */
export const MANUAL_LEDGER = "manual" as const;
export type BillingLedger = PayPalEnvironment | typeof MANUAL_LEDGER;

/** Ledgers whose paid periods grant access in this deployment. */
export function currentLedgers(): BillingLedger[] {
  return [getPayPalEnvironment(), MANUAL_LEDGER];
}

export function isCurrentLedger(ledger: string | null | undefined): ledger is BillingLedger {
  return ledger === MANUAL_LEDGER || ledger === getPayPalEnvironment();
}

export function isManualLedger(ledger: string | null | undefined) {
  return ledger === MANUAL_LEDGER;
}

/** Subscription identifier used for a workspace's manual ledger, so renewals chain like provider renewals. */
export function manualSubscriptionId(workspaceId: number) {
  return `manual-ws-${workspaceId}`;
}
