import { z } from "zod";
import { db } from "@/db";
import { auditLogs } from "@/db/schema";
import { paymentSettings, type PaymentProviderId, type PaymentSettings } from "@/db/payment-schema";
import { BillingError, getBillingReadiness, getPayPalEnvironment } from "../paypal";

type Connection = typeof db;
type Actor = { user: { id: number; email: string; systemRole?: string } } | null;
const KEY = "active";

export const PAYMENT_PROVIDERS: readonly PaymentProviderId[] = ["paypal", "manual", "none"];
export const MANUAL_INSTRUCTIONS_LIMIT = 4000;

export type ActivePaymentSettings = Pick<PaymentSettings, "provider" | "manualInstructions" | "encryptedPayPal" | "payPalClientIdHint" | "updatedBy"> & { updatedAt: Date | null };

/**
 * The operator's gateway choice. Without a saved choice the deployment keeps its original behaviour:
 * PayPal, configured from the environment.
 */
export async function getPaymentSettings(connection: Connection = db): Promise<ActivePaymentSettings> {
  const [saved] = await connection.find(paymentSettings, { key: KEY });
  if (!saved) return { provider: "paypal", manualInstructions: "", encryptedPayPal: null, payPalClientIdHint: null, updatedBy: null, updatedAt: null };
  return {
    provider: PAYMENT_PROVIDERS.includes(saved.provider) ? saved.provider : "none",
    manualInstructions: saved.manualInstructions ?? "", encryptedPayPal: saved.encryptedPayPal ?? null,
    payPalClientIdHint: saved.payPalClientIdHint ?? null, updatedBy: saved.updatedBy ?? null, updatedAt: saved.updatedAt ?? null,
  };
}

export async function getActivePaymentProvider(connection: Connection = db) {
  return (await getPaymentSettings(connection)).provider;
}

/** Whether customers can start a purchase right now, and what the operator still has to configure. */
export async function getCheckoutReadiness(settings?: ActivePaymentSettings, env: NodeJS.ProcessEnv = process.env) {
  const current = settings ?? await getPaymentSettings();
  const enabled = env.BILLING_ENABLED === "true";
  if (current.provider === "paypal") return { provider: current.provider, ...getBillingReadiness(env) };
  const missing = current.provider === "none" ? ["PAYMENT_PROVIDER"] : current.manualInstructions.trim() ? [] : ["MANUAL_PAYMENT_INSTRUCTIONS"];
  const configured = !missing.length;
  return { provider: current.provider, enabled, configured, ready: enabled && configured, missing, invalid: [] as string[] };
}

const settingsInput = z.object({
  provider: z.enum(["paypal", "manual", "none"]),
  manualInstructions: z.string().max(MANUAL_INSTRUCTIONS_LIMIT).transform(value => value.replace(/\r\n/g, "\n").trim()),
}).strict();

export async function savePaymentSettings(actor: Actor, input: unknown) {
  if (actor?.user.systemRole !== "operator") throw new BillingError("Operator authorization required.", 403);
  const parsed = settingsInput.safeParse(input);
  if (!parsed.success) throw new BillingError("Choose a payment gateway and keep the instructions under 4000 characters.", 400);
  const { provider, manualInstructions } = parsed.data;
  if (provider === "manual" && !manualInstructions) throw new BillingError("Manual payments need instructions that tell customers how to pay.", 400);
  await db.transaction(async tx => {
    const [previous] = await tx.find(paymentSettings, { key: KEY }, { lock: true });
    const changes = { provider, manualInstructions, updatedBy: actor.user.email, updatedAt: new Date() };
    await tx.upsert(paymentSettings, "key", { key: KEY, ...changes }, changes);
    await tx.insert(auditLogs, { workspaceId: null, actorEmail: actor.user.email, action: "billing.gateway_updated", resourceType: "payment_settings",
      resourceId: KEY, metadata: { provider, previousProvider: previous?.provider ?? "paypal" } });
  });
  return getPaymentSettings();
}

/** Operator view of the gateway: never includes secrets, only whether they are set. */
export async function getPaymentGatewayAdmin(actor: Actor) {
  if (actor?.user.systemRole !== "operator") throw new BillingError("Operator authorization required.", 403);
  const settings = await getPaymentSettings();
  const readiness = await getCheckoutReadiness(settings);
  return {
    provider: settings.provider, manualInstructions: settings.manualInstructions,
    updatedBy: settings.updatedBy, updatedAt: settings.updatedAt?.toISOString() ?? null,
    readiness, payPalEnvironment: getPayPalEnvironment(),
  };
}
export type PaymentGatewayAdmin = Awaited<ReturnType<typeof getPaymentGatewayAdmin>>;
