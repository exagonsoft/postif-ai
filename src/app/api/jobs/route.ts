import { NextResponse } from "next/server";
import { db } from "@/db";
import { publishingJobs, posts, mediaAssets } from "@/db/schema";
import { and, eq, inArray } from "@/db/filters";
import { getAuthContext } from "@/lib/auth";
import { canApprove, isPublishable, WorkflowError } from "@/lib/post-policy";
import { processDuePosts, processImmediatePost, reconcilePublications } from "@/lib/publishing-worker";
import { publicationResults } from "@/lib/publication-results";
import { getTikTokPostAccount } from "@/lib/tiktok-post-account";
import { hasCurrentTikTokConsent } from "@/lib/tiktok-post-options";
export async function GET(req?: Request) {
    const ctx = await getAuthContext();
    if (!ctx?.workspace)
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const requested = req ? new URL(req.url).searchParams.get("postId") : null;
    if (requested !== null) {
        const postId = Number(requested);
        if (!Number.isSafeInteger(postId) || postId < 1) return NextResponse.json({ error: "Invalid post ID." }, { status: 400 });
        const [post] = await db.find(posts, { id: postId, workspaceId: ctx.workspace.id });
        if (!post) return NextResponse.json({ error: "Post not found." }, { status: 404 });
        return NextResponse.json({ ok: true, postStatus: post.status, publications: await publicationResults(ctx.workspace.id, { postId }) });
    }
    const jobs = await db.find(publishingJobs, eq("workspaceId", ctx.workspace.id), { sort: { createdAt: -1 } });
    return NextResponse.json({ ok: true, jobs: jobs.map(({ encryptedProviderState, ...job }) => ({ ...job, hasProviderState: !!encryptedProviderState })) });
}
export async function POST(req: Request) {
    try {
        const ctx = await getAuthContext();
        if (!ctx?.workspace)
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        const body = await req.json();
        if (["check_immediate", "check_publication"].includes(body.action)) {
            if (!["owner", "admin", "editor", "approver"].includes(ctx.memberRole))
                return NextResponse.json({ error: "Publishing permission required." }, { status: 403 });
            const [job] = await db.find(publishingJobs, { id: Number(body.jobId), workspaceId: ctx.workspace.id, ...(body.action === "check_immediate" ? { deliveryMode: "immediate" } : {}) });
            if (!job) throw new WorkflowError("Job not found.", 404);
            // Continues an immediate publication, then completes its result. Neither sends a destination again.
            if (job.deliveryMode === "immediate" && ["queued", "processing", "completed"].includes(job.status)) await processImmediatePost(ctx.workspace.id, job.postId, job.id);
            await reconcilePublications({ workspaceId: ctx.workspace.id, jobId: job.id, limit: 1, force: body.force === true });
            const [publication] = await publicationResults(ctx.workspace.id, { id: job.id });
            const [updated] = await db.find(publishingJobs, { id: job.id, workspaceId: ctx.workspace.id });
            const [post] = await db.find(posts, { id: job.postId, workspaceId: ctx.workspace.id });
            return NextResponse.json({ ok: true, status: updated.status, errorMessage: updated.errorMessage, postStatus: post?.status, publication: publication ?? null });
        }
        if (!canApprove(ctx.memberRole))
            return NextResponse.json({ error: "Publishing permission required." }, { status: 403 });
        if (body.action === "run_due")
            return NextResponse.json({ ok: true, processed: await processDuePosts(ctx.workspace.id) });
        if (body.action === "retry") {
            const jobToRetry = await db.transaction(async (tx) => {
                const [job] = await tx.find(publishingJobs, and(eq("id", Number(body.jobId)), eq("workspaceId", ctx.workspace!.id)), { lock: true });
                if (!job)
                    throw new WorkflowError("Job not found.", 404);
                const [post] = await tx.find(posts, { id: job.postId, workspaceId: ctx.workspace!.id });
                if (!["failed", "blocked"].includes(job.status) || !post || !isPublishable(post.status === "failed" ? { ...post, status: "scheduled" } : post))
                    throw new WorkflowError("This job cannot be retried until the post is approved and scheduled.", 409);
                if (job.attempts >= job.maxAttempts)
                    throw new WorkflowError("Retry limit reached. Review the post before rescheduling.", 409);
                if (job.platform === "tiktok") {
                    if (!post.tiktokOptions || (job.socialAccountId && job.socialAccountId !== post.tiktokOptions.accountId))
                        throw new WorkflowError("Review TikTok settings and consent before retrying.", 409);
                    const account = await getTikTokPostAccount(post.workspaceId, post.brandId, post.tiktokOptions.accountId, post.tiktokOptions.mode, tx);
                    const assets = post.mediaIds.length ? await tx.find(mediaAssets, and(eq("workspaceId", post.workspaceId), inArray("id", post.mediaIds))) : [];
                    if (!hasCurrentTikTokConsent(post, account, assets)) throw new WorkflowError("Review TikTok settings and consent before retrying.", 409);
                }
                await tx.update(publishingJobs, eq("id", job.id), { status: "queued", errorMessage: null, nextCheckAt: null });
                if (post.status === "failed") await tx.update(posts, eq("id", post.id), { status: "publishing", updatedAt: new Date() });
                return job;
            });
            if (jobToRetry.deliveryMode === "immediate") await processImmediatePost(ctx.workspace.id, jobToRetry.postId, jobToRetry.id);
            const [publication] = await publicationResults(ctx.workspace.id, { id: jobToRetry.id });
            return NextResponse.json({ ok: true, publication: publication ?? null });
        }
        throw new WorkflowError("Invalid job action.");
    }
    catch (error) {
        return NextResponse.json({ error: error instanceof WorkflowError ? error.message : "Job update failed." }, { status: error instanceof WorkflowError ? error.status : 500 });
    }
}
