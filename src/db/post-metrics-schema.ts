import { defineCollection } from "./model";

/** Why a post has no (more) metrics, for a translated explanation; the raw provider message stays in `message`. */
export type PostMetricReason = "no_post_id" | "disconnected" | "not_authorized" | "deleted" | "no_data" | "permission" | "provider_error";

/**
 * Metrics of one published post on one network (one per completed publishing job). Read from the network at fixed
 * checkpoints after publishing; `metrics` holds the latest reading and `history` the readings over time.
 */
export interface PostMetric {
  id: number;
  jobId: number;
  workspaceId: number;
  postId: number;
  socialAccountId: number | null;
  platform: string;
  externalPostId: string | null;
  publishedAt: Date;
  status: "tracking" | "done" | "unavailable";
  metrics: Record<string, number>;
  history: { at: Date; hours: number; metrics: Record<string, number> }[];
  reason: PostMetricReason | null;
  message: string | null;
  /** Consecutive transient failures (rate limits, outages) at the current checkpoint. */
  failures: number;
  nextCheckAt: Date | null;
  lastCheckedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}
export const postMetrics = defineCollection<PostMetric>("post_metrics", {
  primaryKey: "id", autoId: true, unique: ["id", "jobId"],
  indexes: [{ workspaceId: 1, publishedAt: -1 }, { status: 1, nextCheckAt: 1 }, { postId: 1 }, { platform: 1, publishedAt: -1 }],
  references: [{ target: "workspaces", field: "workspaceId", onDelete: "cascade" }, { target: "posts", field: "postId", onDelete: "cascade" }],
  defaults: () => ({ socialAccountId: null, externalPostId: null, status: "tracking", metrics: {}, history: [], reason: null, message: null, failures: 0, nextCheckAt: null, lastCheckedAt: null, createdAt: new Date(), updatedAt: new Date() }),
  validator: { bsonType: "object", required: ["jobId", "workspaceId", "postId", "platform", "publishedAt", "status", "metrics", "history"],
    properties: { status: { enum: ["tracking", "done", "unavailable"] }, publishedAt: { bsonType: "date" } } },
});
export const postMetricCollections = [postMetrics];
