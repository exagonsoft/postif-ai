import type { db } from "@/db";
import { publishingJobs, socialAccounts, type PostsDocument, type SocialAccountsDocument } from "@/db/schema";

type Connection = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];
type Destination = { platform: string; account: SocialAccountsDocument | null };

/** Jobs that delivered the post, or may have: their destination must not be sent again. */
export const DELIVERED = ["completed", "processing", "uncertain"];

/**
 * The accounts a post still has to reach. Each selected account is its own destination. A platform without a selection
 * keeps one open destination, resolved to the brand's only connected account when it is sent.
 */
export async function pendingDestinations(tx: Connection, post: PostsDocument): Promise<Destination[]> {
  const ids = [...(post.accountIds ?? []), ...(post.tiktokOptions ? [post.tiktokOptions.accountId] : [])];
  const accounts = ids.length ? await tx.find(socialAccounts, { workspaceId: post.workspaceId, brandId: post.brandId, id: { $in: ids } }, { sort: { id: 1 } }) : [];
  const delivered = await tx.find(publishingJobs, { postId: post.id, status: { $in: DELIVERED } });
  return post.platforms.flatMap((platform): Destination[] => {
    const selected = accounts.filter(account => account.platform === platform && (platform !== "tiktok" || account.id === post.tiktokOptions?.accountId));
    return selected.length ? selected.map(account => ({ platform, account })) : [{ platform, account: null }];
  }).filter(({ platform, account }) => !delivered.some(job => job.platform === platform && (!account || !job.socialAccountId || job.socialAccountId === account.id)));
}

/** Immediate and scheduled publishing share these records: one job per destination, which later holds its result. */
export async function queuePublishingJobs(tx: Connection, post: PostsDocument, scheduledFor: Date, deliveryMode: "immediate" | "scheduled", key: (destination: string) => string) {
  const destinations = await pendingDestinations(tx, post);
  for (const { platform, account } of destinations) await tx.insert(publishingJobs, {
    workspaceId: post.workspaceId, postId: post.id, platform, scheduledFor, deliveryMode,
    ...(account ? { socialAccountId: account.id, accountName: account.accountName, accountHandle: account.handle } : {}),
    idempotencyKey: key(account && platform !== "tiktok" ? `${platform}-${account.id}` : platform),
  }, { ignoreDuplicates: true });
  return destinations.length;
}
