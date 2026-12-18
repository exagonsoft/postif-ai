import { z } from "zod";
import { db } from "@/db";
import { auditLogs } from "@/db/schema";
import { paymentSettings, type PaymentProviderId, type PaymentSettings } from "@/db/payment-schema";
import { encryptSecret, decryptSecret } from "../crypto";
import { BillingError, getBillingReadiness, getPayPalCredentialSource, getPayPalEnvironment, refreshPayPalCredentials, setPanelPayPalCredentials, testPayPalCredentials, type PayPalCredentials } from "../paypal";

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
  if (env === process.env) await refreshPayPalCredentials();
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

const credentialText = z.string().trim().min(1).max(2048).refine(value => !/[\r\n\0]/.test(value));
const credentialsInput = z.object({ clientId: credentialText, secret: credentialText, webhookId: credentialText }).strict();

/** PayPal credentials saved in the panel, decrypted. `invalid` means they exist but cannot be read (e.g. ENCRYPTION_SECRET changed). */
export async function loadPanelPayPalCredentials(): Promise<{ value: PayPalCredentials | null; invalid: boolean }> {
  const { encryptedPayPal } = await getPaymentSettings();
  if (!encryptedPayPal) return { value: null, invalid: false };
  const plain = decryptSecret(encryptedPayPal);
  try {
    const parsed = credentialsInput.safeParse(plain ? JSON.parse(plain) : null);
    if (parsed.success) return { value: parsed.data, invalid: false };
  } catch { /* reported as invalid below */ }
  return { value: null, invalid: true };
}

/** Verifies the credentials with PayPal, then stores them encrypted. They replace the PAYPAL_* environment values. */
export async function savePayPalCredentials(actor: Actor, input: unknown) {
  if (actor?.user.systemRole !== "operator") throw new BillingError("Operator authorization required.", 403);
  const parsed = credentialsInput.safeParse(input);
  if (!parsed.success) throw new BillingError("Enter the PayPal client ID, secret and webhook ID, each on one line.", 400);
  const environment = await testPayPalCredentials(parsed.data);
  const changes = { encryptedPayPal: encryptSecret(JSON.stringify(parsed.data)), payPalClientIdHint: `…${parsed.data.clientId.slice(-6)}`,
    updatedBy: actor.user.email, updatedAt: new Date() };
  await db.transaction(async tx => {
    await tx.upsert(paymentSettings, "key", { key: KEY, ...changes }, changes);
    await tx.insert(auditLogs, { workspaceId: null, actorEmail: actor.user.email, action: "billing.paypal_credentials_saved", resourceType: "payment_settings",
      resourceId: KEY, metadata: { environment, clientIdHint: changes.payPalClientIdHint } });
  });
  setPanelPayPalCredentials(parsed.data);
}

/** Removes the panel credentials: PayPal goes back to the PAYPAL_* environment values. */
export async function clearPayPalCredentials(actor: Actor) {
  if (actor?.user.systemRole !== "operator") throw new BillingError("Operator authorization required.", 403);
  await db.transaction(async tx => {
    await tx.update(paymentSettings, { key: KEY }, { encryptedPayPal: null, payPalClientIdHint: null, updatedBy: actor.user.email, updatedAt: new Date() });
    await tx.insert(auditLogs, { workspaceId: null, actorEmail: actor.user.email, action: "billing.paypal_credentials_cleared", resourceType: "payment_settings", resourceId: KEY, metadata: {} });
  });
  setPanelPayPalCredentials(null);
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
    payPal: { source: getPayPalCredentialSource(), clientIdHint: settings.payPalClientIdHint, unreadable: readiness.invalid.includes("PAYPAL_PANEL_CREDENTIALS") },
  };
}
export type PaymentGatewayAdmin = Awaited<ReturnType<typeof getPaymentGatewayAdmin>>;
