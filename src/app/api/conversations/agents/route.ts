import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { auditLogs, brands, workspaces } from "@/db/schema";
import { agentSimulations, conversationAgentVersions, conversationAgents } from "@/db/conversations-schema";
import { getAuthContext } from "@/lib/auth";
import { assertConversationsEnabled } from "@/lib/entitlements";
import { generateConversationAgentReply } from "@/lib/ai-engine";
import { WorkflowError } from "@/lib/post-policy";

const roleList = ["owner", "admin", "editor", "approver"];
const allowedChannels = ["webchat", "whatsapp", "instagram", "messenger"] as const;
const configuration = z.object({
  brandId: z.number().int().positive().nullable().optional(),
  name: z.string().trim().min(1).max(100),
  description: z.string().max(1000).default(""),
  instructions: z.string().trim().min(1).max(12000),
  behavioralRules: z.array(z.string().trim().min(1).max(500)).max(20).default([]),
  allowedChannels: z.array(z.enum(allowedChannels)).max(4).default([]),
  goals: z.array(z.string().trim().min(1).max(500)).max(20).default([]),
  escalationInstructions: z.string().max(2000).default(""),
});
function errorResponse(error: unknown) {
  if (error instanceof WorkflowError) return NextResponse.json({ error: error.message }, { status: error.status });
  if (error instanceof z.ZodError) return NextResponse.json({ error: error.issues[0]?.message || "Invalid AI agent." }, { status: 400 });
  console.error("Conversation agent operation failed", { type: error instanceof Error ? error.name : "unknown" });
  return NextResponse.json({ error: "AI agent operation failed." }, { status: 500 });
}

export async function GET() {
  try {
    const ctx = await getAuthContext();
    if (!ctx?.workspace) throw new WorkflowError("Unauthorized.", 401);
    await assertConversationsEnabled(ctx.workspace.id);
    const agents = await db.find(conversationAgents, { workspaceId: ctx.workspace.id }, { sort: { updatedAt: -1 }, limit: 200 });
    return NextResponse.json({ agents: agents.map(agent => ({ ...agent, aiProvider: "workspace_config", aiModel: "workspace_default" })) });
  } catch (error) { return errorResponse(error); }
}

export async function POST(request: Request) {
  try {
    const ctx = await getAuthContext();
    if (!ctx?.workspace || !ctx.user) throw new WorkflowError("Unauthorized.", 401);
    if (!roleList.includes(ctx.memberRole)) throw new WorkflowError("AI agent editing permission required.", 403);
    const entitlement = await assertConversationsEnabled(ctx.workspace.id);
    const body = await request.json() as Record<string, unknown>;
    if (body.action === "save") {
      const input = configuration.parse(body);
      const agentId = body.agentId === undefined ? null : z.number().int().positive().parse(body.agentId);
      const enabled = body.enabled === undefined ? false : z.boolean().parse(body.enabled);
      const result = await db.transaction(async tx => {
        const [workspace] = await tx.find(workspaces, { id: ctx.workspace!.id }, { lock: true });
        if (!workspace) throw new WorkflowError("Workspace no longer exists.", 404);
        const [brand] = input.brandId ? await tx.find(brands, { id: input.brandId, workspaceId: ctx.workspace!.id }) : [];
        if (input.brandId && !brand) throw new WorkflowError("Brand not found in this workspace.", 404);
        const [existing] = agentId ? await tx.find(conversationAgents, { id: agentId, workspaceId: ctx.workspace!.id }, { lock: true }) : [];
        if (agentId && !existing) throw new WorkflowError("AI agent not found.", 404);
        const currentlyEnabled = await tx.count(conversationAgents, { workspaceId: ctx.workspace!.id, enabled: true });
        if (enabled && !existing?.enabled && currentlyEnabled >= entitlement.limits.activeAgents) throw new WorkflowError("The active agent limit for this plan has been reached.", 403);
        const now = new Date();
        const config = {
          ...input, workspaceId: ctx.workspace!.id, enabled, aiProvider: "workspace_config" as const,
          aiModel: "workspace_default" as const, updatedAt: now,
          version: existing ? existing.version + 1 : 1,
        };
        const [agent] = existing
          ? await tx.update(conversationAgents, { id: existing.id, workspaceId: ctx.workspace!.id }, config)
          : await tx.insert(conversationAgents, { ...config, createdAt: now });
        await tx.insert(conversationAgentVersions, {
          workspaceId: ctx.workspace!.id,
          agentId: agent.id,
          version: agent.version,
          configuration: {
            brandId: agent.brandId, name: agent.name, description: agent.description, instructions: agent.instructions,
            behavioralRules: agent.behavioralRules, allowedChannels: agent.allowedChannels, goals: agent.goals,
            escalationInstructions: agent.escalationInstructions, enabled: agent.enabled,
          },
          createdBy: ctx.user!.id,
        });
        await tx.insert(auditLogs, {
          workspaceId: ctx.workspace!.id, actorEmail: ctx.user!.email, action: existing ? "conversation.agent_updated" : "conversation.agent_created",
          resourceType: "conversation_agent", resourceId: String(agent.id), metadata: { version: agent.version, enabled: agent.enabled },
        });
        return agent;
      });
      return NextResponse.json({ ok: true, agent: result }, { status: agentId ? 200 : 201 });
    }

    if (body.action === "test") {
      const payload = Object.fromEntries(Object.entries(body).filter(([key]) => key !== "action"));
      const input = z.object({
        agentId: z.number().int().positive(),
        simulationId: z.number().int().positive().optional(),
        requestKey: z.string().regex(/^[A-Za-z0-9._:-]{8,100}$/),
        message: z.string().trim().min(1).max(4000),
      }).strict().parse(payload);
      const [agent] = await db.find(conversationAgents, { id: input.agentId, workspaceId: ctx.workspace.id });
      if (!agent) throw new WorkflowError("AI agent not found.", 404);
      let simulationId = input.simulationId;
      if (!simulationId) {
        const [simulation] = await db.insert(agentSimulations, {
          workspaceId: ctx.workspace.id, agentId: agent.id,
          messages: [], createdAt: new Date(), updatedAt: new Date(),
        });
        simulationId = simulation.id;
      }
      const simulation = await db.transaction(async tx => {
        const [workspace] = await tx.find(workspaces, { id: ctx.workspace!.id }, { lock: true });
        if (!workspace) throw new WorkflowError("Workspace no longer exists.", 404);
        const [record] = await tx.find(agentSimulations, { id: simulationId, workspaceId: ctx.workspace!.id, agentId: agent.id }, { lock: true });
        if (!record) throw new WorkflowError("Sandbox session not found.", 404);
        const priorUser = record.messages.find(message => message.role === "user" && message.requestKey === input.requestKey);
        if (priorUser && priorUser.content !== input.message) {
          throw new WorkflowError("This sandbox request key was already used with different text.", 409);
        }
        if (record.messages.some(message => message.role === "assistant" && message.requestKey === input.requestKey)) {
          return { record, completedMessage: record.messages.find(message => message.role === "assistant" && message.requestKey === input.requestKey)! };
        }
        if (!priorUser && record.messages.length >= 99) throw new WorkflowError("This sandbox session reached its message limit. Start a new test session.", 409);
        return { record, completedMessage: null };
      });
      if (simulation.completedMessage) return NextResponse.json({ ok: true, simulationId, message: simulation.completedMessage, cached: true });
      const response = await generateConversationAgentReply({
        workspaceId: ctx.workspace.id, userId: ctx.user.id, agentName: agent.name, instructions: agent.instructions,
        behavioralRules: agent.behavioralRules, goals: agent.goals, escalationInstructions: agent.escalationInstructions,
        messages: [
          ...simulation.record.messages.filter(item => item.requestKey !== input.requestKey),
          { role: "user" as const, content: input.message, createdAt: new Date(), requestKey: input.requestKey },
        ].slice(-12).map(item => ({ role: item.role as "user" | "assistant", content: item.content.slice(0, 1500) })),
        requestKey: `conversation-agent-test:${agent.id}:${simulationId}:${input.requestKey}`,
        deadline: Date.now() + 20000,
      });
      const reply = await db.transaction(async tx => {
        const [workspace] = await tx.find(workspaces, { id: ctx.workspace!.id }, { lock: true });
        if (!workspace) throw new WorkflowError("Workspace no longer exists.", 404);
        const [record] = await tx.find(agentSimulations, { id: simulationId, workspaceId: ctx.workspace!.id, agentId: agent.id }, { lock: true });
        if (!record) throw new WorkflowError("Sandbox session not found.", 404);
        const previous = record.messages.find(message => message.role === "assistant" && message.requestKey === input.requestKey);
        if (previous) return previous;
        const priorUser = record.messages.find(item => item.role === "user" && item.requestKey === input.requestKey);
        if (priorUser && priorUser.content !== input.message) throw new WorkflowError("This sandbox request key was already used with different text.", 409);
        const messages = priorUser ? [...record.messages] : [
          ...record.messages,
          { role: "user" as const, content: input.message, createdAt: new Date(), requestKey: input.requestKey },
        ];
        const message = { role: "assistant" as const, content: response.reply, createdAt: new Date(), requestKey: input.requestKey };
        await tx.update(agentSimulations, { id: simulationId, workspaceId: ctx.workspace!.id }, {
          messages: [...messages, message], updatedAt: new Date(),
        });
        await tx.insert(auditLogs, {
          workspaceId: ctx.workspace!.id, actorEmail: ctx.user!.email, action: "conversation.agent_sandbox_tested",
          resourceType: "conversation_agent", resourceId: String(agent.id), metadata: { simulationId },
        });
        return message;
      });
      return NextResponse.json({ ok: true, simulationId, message: reply, meta: response.meta });
    }
    throw new WorkflowError("Invalid AI agent action.");
  } catch (error) { return errorResponse(error); }
}
