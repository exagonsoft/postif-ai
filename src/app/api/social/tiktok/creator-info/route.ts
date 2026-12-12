import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { mediaAssets } from "@/db/schema";
import { getAuthContext } from "@/lib/auth";
import { readMedia } from "@/lib/media-storage";
import { WorkflowError } from "@/lib/post-policy";
import { managedSocialConfiguration } from "@/lib/social-managed-config";
import { verifyManagedTikTokIdentity } from "@/lib/social-managed-provider";
import { getTikTokPostAccount, listTikTokPostAccounts } from "@/lib/tiktok-post-account";
import { issueTikTokCreatorProof, queryTikTokCreatorInfo, TikTokCreatorInfoError } from "@/lib/tiktok-post-options";
import { tiktokMediaKind, tiktokMode } from "@/lib/tiktok-post-types";
import { tiktokVideoDuration } from "@/lib/tiktok-video-duration";

const headers = { "Cache-Control": "private, no-store" };
const id = z.coerce.number().int().positive();
const request = z.object({ brandId: id, accountId: id, mode: tiktokMode, mediaIds: z.array(id).max(10).default([]) }).strict();
async function authenticate() {
  const ctx = await getAuthContext();
  if (!ctx?.workspace) throw new WorkflowError("Authentication required.", 401);
  if (!["owner", "admin", "editor", "approver"].includes(ctx.memberRole)) throw new WorkflowError("Post editing permission required.", 403);
  return { workspaceId: ctx.workspace.id, userId: ctx.user.id };
}

function failure(error: unknown) {
  return NextResponse.json({ code: error instanceof TikTokCreatorInfoError ? error.code : "unavailable" }, {
    status: error instanceof WorkflowError ? error.status : error instanceof z.ZodError || error instanceof SyntaxError ? 400 : 500,
    headers,
  });
}

export async function GET(req: Request) {
  try {
    const { workspaceId } = await authenticate();
    const brandId = id.parse(new URL(req.url).searchParams.get("brandId"));
    const accounts = await listTikTokPostAccounts(workspaceId, brandId);
    return NextResponse.json({ accounts: accounts.map(({ id, accountName, handle, permissions }) => ({
      id, accountName, handle, modes: [
        ...(permissions.includes("video.publish") ? ["direct"] : []),
        ...(permissions.includes("video.upload") ? ["inbox"] : []),
      ],
    })).filter(account => account.modes.length > 0) }, { headers });
  } catch (error) { return failure(error); }
}

export async function POST(req: Request) {
  try {
    const { workspaceId, userId } = await authenticate();
    const { brandId, accountId, mode, mediaIds } = request.parse(await req.json());
    const account = await getTikTokPostAccount(workspaceId, brandId, accountId, mode);
    let identity;
    try { identity = await verifyManagedTikTokIdentity(account.credentials, Date.now() + 8000); }
    catch (error) {
      if (error && typeof error === "object" && "status" in error && [401, 403].includes(Number(error.status)))
        throw new TikTokCreatorInfoError("reconnect", 422, "Reconnect the selected TikTok account before submitting.");
      throw new TikTokCreatorInfoError("unavailable", 502, "TikTok account information is unavailable. Try again later.");
    }
    const creator = mode === "direct" ? await queryTikTokCreatorInfo(account.credentials.accessToken) : {
      creatorUsername: account.handle.startsWith("@") ? account.handle.slice(1) : "",
      creatorNickname: identity.display_name, privacyLevelOptions: [], commentDisabled: true, duetDisabled: true,
      stitchDisabled: true, maxVideoPostDurationSec: null,
    };
    if (mode === "direct" && account.credentials.oauthMode === "managed" && !managedSocialConfiguration().publicPosting.includes("tiktok"))
      creator.privacyLevelOptions = creator.privacyLevelOptions.filter(level => level === "SELF_ONLY");
    let creatorProof: string | null = null;
    let duration: number | null = null;
    let mediaIssue: string | null = null;
    let requiresAiDisclosure = false;
    if (mediaIds.length) {
      const assets = await db.find(mediaAssets, { id: { $in: mediaIds }, workspaceId, generationStatus: "ready" });
      const kind = tiktokMediaKind(assets);
      if (!kind || assets.length !== mediaIds.length || assets.some(asset => !asset.storageKey || !asset.mimeType)) mediaIssue = "media";
      else {
        requiresAiDisclosure = assets.some(asset => !!asset.generationStartedAt);
        if (mode === "direct" && kind === "video") {
          try { duration = await tiktokVideoDuration(await readMedia(assets[0])); }
          catch { mediaIssue = "duration"; }
          if (!creator.maxVideoPostDurationSec || (duration !== null && duration > creator.maxVideoPostDurationSec)) mediaIssue = "duration";
        }
        if (!mediaIssue && (mode === "inbox" || creator.privacyLevelOptions.length))
          creatorProof = issueTikTokCreatorProof({ ...creator, duration, mode, workspaceId, userId, brandId, accountId, externalAccountId: account.externalAccountId }, mediaIds, assets);
      }
    }
    return NextResponse.json({ creator, creatorProof, duration, mediaIssue, requiresAiDisclosure }, { headers });
  } catch (error) { return failure(error); }
}
