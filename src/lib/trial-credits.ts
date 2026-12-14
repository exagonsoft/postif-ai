import { db } from "@/db";
import { auditLogs, aiConfigurations, aiUsageRecords, workspaces, type WorkspacesDocument } from "@/db/schema";
import { billingCreditLots } from "@/db/billing-schema";
import { increment } from "@/db/filters";
import type { PlanDefinition } from "./plans";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Finder = Pick<Transaction, "find">;

/**
 * One-time managed AI credits for a new account, so it can try text and image generation without an OpenAI key.
 * About USD 0.50 of provider cost at most. Video and GIF stay on paid plans, where the real cost is.
 */
export const TRIAL_CREDITS = 100;

/**
 * The AI mode a workspace really runs in. Plans with a configurable mode use the saved choice. The Free plan runs on
 * the customer's own key, but without a key it spends the managed credits it holds (the trial, or credits kept after a
 * downgrade) so a new account can try the product before configuring anything.
 */
export function effectiveAiMode(plan: Pick<PlanDefinition, "slug" | "allowsConfigurableAiMode" | "defaultAiMode">,
  workspace: Pick<WorkspacesDocument, "aiBillingMode" | "aiCreditsBalance"> | null | undefined, config?: { mode?: string | null; encryptedApiKey?: string | null } | null): "managed" | "byok" {
  if (plan.allowsConfigurableAiMode) return (config?.mode ?? workspace?.aiBillingMode) === "managed" ? "managed" : "byok";
  if (plan.slug === "free" && plan.defaultAiMode === "byok" && !config?.encryptedApiKey && (workspace?.aiCreditsBalance ?? 0) > 0) return "managed";
  return plan.defaultAiMode;
}

export async function workspaceAiMode(connection: Finder, plan: PlanDefinition, workspace: WorkspacesDocument | null | undefined) {
  if (!workspace) return plan.defaultAiMode;
  const [config] = await connection.find(aiConfigurations, { workspaceId: workspace.id }, { projection: { mode: 1, encryptedApiKey: 1 } });
  return effectiveAiMode(plan, workspace, config);
}

/**
 * Grants the trial once per person, to the oldest Free workspace they own, when their email is verified. The lot key
 * is unique per user, so repeated verifications, new workspaces or concurrent calls never grant it twice.
 */
export async function grantTrialCredits(tx: Transaction, userId: number, actorEmail: string) {
  const key = `trial:user:${userId}`;
  if ((await tx.find(billingCreditLots, { key }, { limit: 1 })).length) return 0;
  const [workspace] = await tx.find(workspaces, { ownerId: userId, planSlug: "free" }, { sort: { id: 1 }, limit: 1, lock: true });
  if (!workspace || !Number.isSafeInteger(workspace.aiCreditsBalance + TRIAL_CREDITS)) return 0;
  await tx.insert(billingCreditLots, { workspaceId: workspace.id, key, paymentKey: null, carriedEpoch: null, remaining: TRIAL_CREDITS });
  await tx.update(workspaces, { id: workspace.id }, { aiCreditsBalance: increment(TRIAL_CREDITS) });
  await tx.insert(aiUsageRecords, { workspaceId: workspace.id, userId, operation: `Trial credits granted (${TRIAL_CREDITS} credits)`, billingMode: "managed",
    creditsUsed: -TRIAL_CREDITS, model: "trial", executionSource: "trial_credits", tokensEstimate: 0 });
  await tx.insert(auditLogs, { workspaceId: workspace.id, actorEmail, action: "billing.trial_credits_granted", resourceType: "workspace",
    resourceId: String(workspace.id), metadata: { credits: TRIAL_CREDITS, userId } });
  return TRIAL_CREDITS;
}
