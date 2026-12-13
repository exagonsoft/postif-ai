import { defineCollection } from "./model";

/**
 * Singleton (key "global") for the managed-AI spend guard. While paused, no managed AI request can start; BYOK
 * requests are unaffected. Only an operator resumes it.
 */
export interface AiSpendGuard {
  id: number; key: string;
  state: "active" | "paused";
  /** Spend that is never questioned in a 24-hour window, in USD. Protects small deployments from noise. */
  floorUsd: number;
  reason: string | null; pausedAt: Date | null;
  resumedBy: string | null; resumedAt: Date | null;
  lastCheckAt: Date | null; lastCheck: Record<string, unknown> | null;
  updatedAt: Date;
}
/** Provider balances read by the guard; consecutive decreases are the provider's real spend. */
export interface AiProviderSnapshot {
  id: number; provider: "runway"; balance: number; createdAt: Date;
}
export const aiSpendGuard = defineCollection<AiSpendGuard>("ai_spend_guard", {
  primaryKey: "id", autoId: true, unique: ["id", "key"], indexes: [], references: [],
  defaults: () => ({ state: "active", floorUsd: 5, reason: null, pausedAt: null, resumedBy: null, resumedAt: null, lastCheckAt: null, lastCheck: null, updatedAt: new Date() }),
  validator: { bsonType: "object", required: ["key", "state", "floorUsd"] },
});
export const aiProviderSnapshots = defineCollection<AiProviderSnapshot>("ai_provider_snapshots", {
  primaryKey: "id", autoId: true, unique: ["id"], indexes: [{ provider: 1, createdAt: -1 }], references: [],
  defaults: () => ({ createdAt: new Date() }),
  validator: { bsonType: "object", required: ["provider", "balance", "createdAt"] },
});
export const aiCostCollections = [aiSpendGuard, aiProviderSnapshots];
