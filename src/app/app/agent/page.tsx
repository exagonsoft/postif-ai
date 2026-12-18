import { getServerI18n } from "@/i18n/server";
import React from "react";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { agentConfigurations, agentActions } from "@/db/schema";
import { eq } from "@/db/filters";
import { getAuthContext } from "@/lib/auth";
import { AgentWorkspaceClient } from "@/components/AgentWorkspaceClient";
import { getWorkspaceEntitlements } from "@/lib/entitlements";
export const dynamic = "force-dynamic";
export default async function AIMarketingAgentPage() {
  const { t } = await getServerI18n();

    const ctx = await getAuthContext();
    if (!ctx || !ctx.workspace) {
        redirect("/login");
    }
    const [[config], actions, entitlements] = await Promise.all([
        db.find(agentConfigurations, eq("workspaceId", ctx.workspace.id), {}),
        db.find(agentActions, eq("workspaceId", ctx.workspace.id), { sort: { createdAt: -1 } }),
        getWorkspaceEntitlements(ctx.workspace.id),
    ]);
    return (<div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">
          {t("customer.text.23")}
        </h1>
        <p className="mt-1 text-xs text-[var(--text-secondary)] sm:text-sm">
          {t("customer.text.24")}
        </p>
      </div>

      <AgentWorkspaceClient planningIncluded={entitlements.features.planning} config={{
            id: config?.id || 0,
            mode: config?.mode || "manual",
            isPaused: config?.isPaused ?? false,
            maxPostsPerWeek: config?.maxPostsPerWeek ?? 7,
            allowedPlatforms: config?.allowedPlatforms || [],
            requireApprovalForPromotions: config?.requireApprovalForPromotions ?? true,
            objectives: config?.objectives || [],
            currentStrategy: config?.currentStrategy || "",
            weeklyPlan: config?.weeklyPlan || [],
        }} actions={actions.map((a) => ({
            id: a.id,
            actionType: a.actionType,
            title: a.title,
            description: a.description,
            reasoning: a.reasoning,
            status: a.status,
            targetPostId: a.targetPostId,
            createdAt: a.createdAt.toISOString(),
        }))}/>
    </div>);
}
