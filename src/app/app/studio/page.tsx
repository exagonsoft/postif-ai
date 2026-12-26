import { parseBrandIntelligence } from "@/lib/brand-intelligence";
import { getServerI18n } from "@/i18n/server";
import React from "react";
import { redirect } from "next/navigation";
import { getAuthContext } from "@/lib/auth";
import { ContentStudioClient } from "@/components/ContentStudioClient";
import { getWorkspacePublishing } from "@/lib/workspace-publishing";
import { videoGenerationAvailable } from "@/lib/media-generation";
import { db } from "@/db";
import { posts, socialAccounts } from "@/db/schema";

export const dynamic = "force-dynamic";

export default async function AIContentStudioPage() {
  const { t } = await getServerI18n();

  const ctx = await getAuthContext();
  if (!ctx || !ctx.workspace) {
    redirect("/login");
  }

  // A media generation keeps running when the page is reloaded or left: the Studio picks it up again and finishes it.
  const [{ isTeamWorkspace }, videoGeneration, accounts, [pending]] = await Promise.all([getWorkspacePublishing(ctx.workspace.id), videoGenerationAvailable(ctx.workspace.id),
    db.find(socialAccounts, { workspaceId: ctx.workspace.id, status: "connected" }, { sort: { id: 1 } }),
    db.find(posts, { workspaceId: ctx.workspace.id, status: "waiting_media", mediaDraft: true, automaticMediaId: { $ne: null } }, { sort: { id: -1 }, limit: 1 })]);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">
          {t("customer.text.102")}
        </h1>
        <p className="mt-1 text-xs text-[var(--text-secondary)] sm:text-sm">
          {t("customer.text.103")}
        </p>
      </div>

      <ContentStudioClient
        key={`${ctx.workspace.id}-${isTeamWorkspace}`}
        isTeamWorkspace={isTeamWorkspace}
        memberRole={ctx.memberRole}
        accounts={accounts.map(({ id, brandId, platform, accountName, handle }) => ({ id, brandId, platform, accountName, handle }))}
        videoGeneration={videoGeneration}
        videoNeedsPaidPlan={ctx.workspace.planSlug === "free"}
        pendingMediaDraft={pending?.automaticMediaId ? { postId: pending.id, assetId: pending.automaticMediaId, title: pending.title } : null}
        brands={ctx.brands.map((b) => ({
          id: b.id,
          name: b.name,
          tone: b.tone,
          targetAudience: b.targetAudience,
          suggestedHashtags: b.suggestedHashtags,
          offerings: b.intelligence ? parseBrandIntelligence(b.intelligence).offerings.map(item => ({ id: item.id, name: item.name })) : [],
        }))}
        defaultBrandId={ctx.activeBrand?.id || ctx.brands[0]?.id || 1}
      />
    </div>
  );
}
