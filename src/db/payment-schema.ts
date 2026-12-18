import { defineCollection } from "./model";
import type { BillingInterval } from "../lib/paypal";
import type { PlanDefinition } from "../lib/plans";

export type PaymentProviderId = "paypal" | "manual" | "none";

/** Singleton (key "active") holding the operator's payment gateway choice. Secrets are stored encrypted. */
export interface PaymentSettings {
  id: number; key: string;
  provider: PaymentProviderId;
  manualInstructions: string;
  /** encryptSecret(JSON {clientId, secret, webhookId}); null means PayPal credentials come from the environment. */
  encryptedPayPal: string | null;
  payPalClientIdHint: string | null;
  updatedBy: string | null; updatedAt: Date;
}
export interface ManualPaymentRequest {
  id: number; workspaceId: number; reference: string;
  planSlug: string; catalogVersionId: number; planSnapshot: PlanDefinition; interval: BillingInterval;
  /** USD cents the customer was asked to pay. */
  amount: number; currency: string;
  status: "pending" | "recorded" | "withdrawn";
  paymentKey: string | null; requestedBy: string;
  createdAt: Date; updatedAt: Date;
}
export const paymentSettings = defineCollection<PaymentSettings>("payment_settings", {
  primaryKey: "id", autoId: true, unique: ["id", "key"], indexes: [], references: [],
  defaults: () => ({ provider: "paypal", manualInstructions: "", encryptedPayPal: null, payPalClientIdHint: null, updatedBy: null, updatedAt: new Date() }),
  validator: { bsonType: "object", required: ["key", "provider"] },
});
export const manualPaymentRequests = defineCollection<ManualPaymentRequest>("manual_payment_requests", {
  primaryKey: "id", autoId: true, unique: ["id", "reference"], indexes: [{ workspaceId: 1, status: 1 }, { status: 1, createdAt: -1 }],
  references: [{ target: "workspaces", field: "workspaceId", onDelete: "cascade" }],
  defaults: () => ({ status: "pending", paymentKey: null, currency: "USD", createdAt: new Date(), updatedAt: new Date() }),
  validator: { bsonType: "object", required: ["workspaceId", "reference", "status"] },
});
/** A one-time purchase of extra AI credits. Credits are granted only once the payment is verified, as a permanent lot. */
export interface CreditPackOrder {
  id: number; workspaceId: number; reference: string;
  packId: string; credits: number;
  /** USD cents the customer pays. */
  amount: number; currency: string;
  provider: "paypal" | "manual";
  status: "pending" | "paid" | "withdrawn" | "reversed";
  paypalOrderId: string | null;
  /** Ledger key of the verified payment: "<paypal environment>:<capture id>" or "manual:<uuid>". */
  paymentKey: string | null; externalReference: string | null;
  requestedBy: string; reversalReason: string | null;
  paidAt: Date | null; createdAt: Date; updatedAt: Date;
}
export const creditPackOrders = defineCollection<CreditPackOrder>("credit_pack_orders", {
  primaryKey: "id", autoId: true, unique: ["id", "reference"],
  indexes: [{ workspaceId: 1, status: 1 }, { paypalOrderId: 1 }, { paymentKey: 1 }, { status: 1, createdAt: -1 }],
  references: [{ target: "workspaces", field: "workspaceId", onDelete: "cascade" }],
  defaults: () => ({ status: "pending", currency: "USD", paypalOrderId: null, paymentKey: null, externalReference: null, reversalReason: null,
    paidAt: null, createdAt: new Date(), updatedAt: new Date() }),
  validator: { bsonType: "object", required: ["workspaceId", "reference", "packId", "credits", "amount", "provider", "status"] },
});
export const paymentCollections = [paymentSettings, manualPaymentRequests, creditPackOrders];
