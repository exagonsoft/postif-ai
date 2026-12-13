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
export const paymentCollections = [paymentSettings, manualPaymentRequests];
