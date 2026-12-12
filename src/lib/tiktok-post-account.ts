import { db } from "@/db";
import { brands, socialAccounts, socialCredentials } from "@/db/schema";
import { assertBrandEntitlement, getWorkspaceEntitlements } from "./entitlements";
import { customerCredentials } from "./social-provider";
import { decryptSecret } from "./crypto";
import { TikTokCreatorInfoError } from "./tiktok-post-options";
import { WorkflowError } from "./post-policy";
import type { TikTokMode } from "./tiktok-post-types";

export async function listTikTokPostAccounts(workspaceId: number, brandId: number, connection = db) {
  const [brand] = await connection.find(brands, { id: brandId, workspaceId });
  if (!brand) throw new WorkflowError("Brand not found in this workspace.", 404);
  await assertBrandEntitlement(workspaceId, brandId, connection);
  const { plan } = await getWorkspaceEntitlements(workspaceId, connection);
  const accounts = await connection.find(socialAccounts, { workspaceId, status: "connected" }, { sort: { id: 1 }, limit: plan.maxChannels });
  return accounts.slice(0, plan.maxChannels).filter(account => account.brandId === brandId && account.platform === "tiktok");
}

export async function getTikTokPostAccount(workspaceId: number, brandId: number, accountId: number, mode: TikTokMode, connection = db) {
  const account = (await listTikTokPostAccounts(workspaceId, brandId, connection)).find(account => account.id === accountId);
  if (!account) throw new TikTokCreatorInfoError("reconnect", 404, "Select a connected TikTok account for this brand and plan.");
  const [stored] = await connection.find(socialCredentials, { workspaceId, socialAccountId: accountId }, { lock: connection !== db });
  const decrypted = stored && decryptSecret(stored.encryptedCredentials);
  let credentials;
  try { credentials = customerCredentials.parse(JSON.parse(decrypted || "null")); } catch { /* Report a safe error below. */ }
  const scope = mode === "direct" ? "video.publish" : "video.upload";
  const scopeAvailable = credentials?.grantedScopes?.includes(scope);
  if (!credentials?.accountId || !scopeAvailable || (stored.expiresAt && stored.expiresAt <= new Date()))
    throw new TikTokCreatorInfoError("reconnect", 422, "Reconnect the selected TikTok account with permission for this mode.");
  return { ...account, externalAccountId: credentials.accountId, credentials };
}
