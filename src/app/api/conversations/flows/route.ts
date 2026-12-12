import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { auditLogs, brands, workspaces } from "@/db/schema";
import { conversationFlows, conversationFlowVersions } from "@/db/conversations-schema";
import { getAuthContext } from "@/lib/auth";
import { assertConversationsEnabled } from "@/lib/entitlements";
import { simulateFlow, validateFlowDefinition } from "@/lib/conversations";
import { WorkflowError } from "@/lib/post-policy";

const editableRoles = ["owner", "admin", "editor"];
function errorResponse(error: unknown) {
  if (error instanceof WorkflowError) return NextResponse.json({ error: error.message }, { status: error.status });
  if (error instanceof z.ZodError) return NextResponse.json({ error: error.issues[0]?.message || "Invalid flow." }, { status: 400 });
  console.error("Conversation flow operation failed", { type: error instanceof Error ? error.name : "unknown" });
  return NextResponse.json({ error: "Conversation flow operation failed." }, { status: 500 });
}

export async function GET() {
  try {
    const ctx = await getAuthContext();
    if (!ctx?.workspace) throw new WorkflowError("Unauthorized.", 401);
    await assertConversationsEnabled(ctx.workspace.id);
    const flows = await db.find(conversationFlows, { workspaceId: ctx.workspace.id }, { sort: { updatedAt: -1 }, limit: 200 });
    return NextResponse.json({ flows });
  } catch (error) { return errorResponse(error); }
}

export async function POST(request: Request) {
  try {
    const ctx = await getAuthContext();
    if (!ctx?.workspace || !ctx.user) throw new WorkflowError("Unauthorized.", 401);
    const entitlements = await assertConversationsEnabled(ctx.workspace.id);
    const body = await request.json() as Record<string, unknown>;
    const payload = Object.fromEntries(Object.entries(body).filter(([key]) => key !== "action"));
    if (body.action === "simulate") {
      const input = z.object({
        flowId: z.number().int().positive(),
        message: z.string().max(4000).default(""),
        fields: z.record(z.string(), z.string()).default({}),
      }).strict().parse(payload);
      const [flow] = await db.find(conversationFlows, { id: input.flowId, workspaceId: ctx.workspace.id });
      if (!flow) throw new WorkflowError("Flow not found.", 404);
      const definition = { nodes: flow.nodes, edges: flow.edges };
      return NextResponse.json({ result: simulateFlow({ ...definition, message: input.message, fields: input.fields }) });
    }

    if (!editableRoles.includes(ctx.memberRole)) throw new WorkflowError("Flow editing permission required.", 403);
    if (body.action === "save") {
      const input = z.object({
        flowId: z.number().int().positive().optional(),
        brandId: z.number().int().positive().nullable().optional(),
        name: z.string().trim().min(1).max(100),
        status: z.enum(["draft", "published"]),
        definition: z.unknown(),
      }).strict().parse(payload);
      const checked = validateFlowDefinition(input.definition);
      if (!checked.valid) throw new WorkflowError(checked.errors[0], 400);
      const result = await db.transaction(async tx => {
        const [workspace] = await tx.find(workspaces, { id: ctx.workspace!.id }, { lock: true });
        if (!workspace) throw new WorkflowError("Workspace no longer exists.", 404);
        const [brand] = input.brandId ? await tx.find(brands, { id: input.brandId, workspaceId: ctx.workspace!.id }) : [];
        if (input.brandId && !brand) throw new WorkflowError("Brand not found in this workspace.", 404);
        const [existing] = input.flowId ? await tx.find(conversationFlows, { id: input.flowId, workspaceId: ctx.workspace!.id }, { lock: true }) : [];
        if (input.flowId && !existing) throw new WorkflowError("Flow not found.", 404);
        const currentPublished = await tx.count(conversationFlows, { workspaceId: ctx.workspace!.id, status: "published" });
        if (input.status === "published" && existing?.status !== "published" && currentPublished >= entitlements.limits.publishedAutomations) {
          throw new WorkflowError("The published automation limit for this plan has been reached.", 403);
        }
        const version = (existing?.version ?? 0) + 1;
        const now = new Date();
        const publishedDefinition = input.status === "published"
          ? checked.definition
          : existing?.publishedDefinition ?? null;
        const values = {
          workspaceId: ctx.workspace!.id, brandId: input.brandId ?? existing?.brandId ?? null,
          name: input.name, status: input.status, version, nodes: checked.definition.nodes,
          edges: checked.definition.edges, publishedDefinition, updatedAt: now,
        };
        const [flow] = existing
          ? await tx.update(conversationFlows, { id: existing.id, workspaceId: ctx.workspace!.id }, values)
          : await tx.insert(conversationFlows, { ...values, createdAt: now });
        await tx.insert(conversationFlowVersions, {
          workspaceId: ctx.workspace!.id, flowId: flow.id, version, status: input.status,
          definition: checked.definition, createdBy: ctx.user!.id,
        });
        await tx.insert(auditLogs, {
          workspaceId: ctx.workspace!.id, actorEmail: ctx.user!.email, action: existing ? "conversation.flow_updated" : "conversation.flow_created",
          resourceType: "conversation_flow", resourceId: String(flow.id), metadata: { version, status: flow.status },
        });
        return flow;
      });
      return NextResponse.json({ ok: true, flow: result }, { status: input.flowId ? 200 : 201 });
    }
    if (body.action === "archive") {
      const input = z.object({ flowId: z.number().int().positive() }).strict().parse(payload);
      const result = await db.transaction(async tx => {
        const [workspace] = await tx.find(workspaces, { id: ctx.workspace!.id }, { lock: true });
        if (!workspace) throw new WorkflowError("Workspace no longer exists.", 404);
        const [flow] = await tx.find(conversationFlows, { id: input.flowId, workspaceId: ctx.workspace!.id }, { lock: true });
        if (!flow) throw new WorkflowError("Flow not found.", 404);
        const [updated] = await tx.update(conversationFlows, { id: flow.id, workspaceId: ctx.workspace!.id }, {
          status: "archived", updatedAt: new Date(),
        });
        await tx.insert(auditLogs, {
          workspaceId: ctx.workspace!.id, actorEmail: ctx.user!.email, action: "conversation.flow_archived",
          resourceType: "conversation_flow", resourceId: String(flow.id), metadata: { version: updated.version },
        });
        return updated;
      });
      return NextResponse.json({ ok: true, flow: result });
    }
    throw new WorkflowError("Invalid conversation flow action.");
  } catch (error) { return errorResponse(error); }
}
