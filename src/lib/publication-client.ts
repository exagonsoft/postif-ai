import type { PublicationResult } from "./publication-view";

async function jobAction(body: object, fallback: string): Promise<{ publication: PublicationResult | null; postStatus?: string }> {
  const response = await fetch("/api/jobs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || fallback);
  return { publication: data.publication ?? null, postStatus: data.postStatus };
}
/** Continues or re-reads one destination. It never sends a published destination again. */
export const checkPublication = (jobId: number, fallback: string, force = false) => jobAction({ action: "check_publication", jobId, ...(force ? { force } : {}) }, fallback);
/** Sends only this failed destination again. */
export const retryPublication = (jobId: number, fallback: string) => jobAction({ action: "retry", jobId }, fallback);
