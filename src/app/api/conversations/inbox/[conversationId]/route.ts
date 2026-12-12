import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { auditLogs, workspaces, workspaceMembers } from "@/db/schema";
import { conversationContacts, conversationMessages, conversationRecords } from "@/db/conversations-schema";
import { getAuthContext } from "@/lib/auth";
import { assertConversationsEnabled } from "@/lib/entitlements";
import { WorkflowError } from "@/lib/post-policy";

type Params = { params: Promise<{ conversationId: string }> };
const id = z.coerce.number().int().positive();
const writableRoles = ["owner", "admin", "editor", "approver"];
function errorResponse(error: unknown) {
  if (error instanceof WorkflowError) return NextResponse.json({ error: error.message }, { status: error.status });
  if (error instanceof z.ZodError) return NextResponse.json({ error: error.issues[0]?.message || "Invalid conversation change." }, { status: 400 });
  console.error("Conversation inbox operation failed", { type: error instanceof Error ? error.name : "unknown" });
  return NextResponse.json({ error: "Conversation operation failed." }, { status: 500 });
}

export async function GET(_request: Request, { params }: Params) {
  try {
    const ctx = await getAuthContext();
    if (!ctx?.workspace) throw new WorkflowError("Unauthorized.", 401);
    await assertConversationsEnabled(ctx.workspace.id);
    const conversationId = id.parse((await params).conversationId);
    const [conversation] = await db.find(conversationRecords, { id: conversationId, workspaceId: ctx.workspace.id });
    if (!conversation) throw new WorkflowError("Conversation not found.", 404);
    const [contact] = conversation.contactId ? await db.find(conversationContacts, { id: conversation.contactId, workspaceId: ctx.workspace.id }) : [];
    const messages = await db.find(conversationMessages, { conversationId, workspaceId: ctx.workspace.id }, { sort: { createdAt: 1 }, limit: 500 });
    return NextResponse.json({ conversation, contact: contact ?? null, messages });
  } catch (error) { return errorResponse(error); }
}

export async function PATCH(request: Request, { params }: Params) {
  try {
    const ctx = await getAuthContext();
    if (!ctx?.workspace || !ctx.user) throw new WorkflowError("Unauthorized.", 401);
    if (!writableRoles.includes(ctx.memberRole)) throw new WorkflowError("Inbox modification permission required.", 403);
    await assertConversationsEnabled(ctx.workspace.id);
    const conversationId = id.parse((await params).conversationId);
    const input = z.discriminatedUnion("action", [
      z.object({ action: z.literal("status"), status: z.enum(["open", "pending", "resolved"]) }).strict(),
      z.object({ action: z.literal("assign"), userId: z.number().int().positive().nullable() }).strict(),
      z.object({ action: z.literal("mark_read") }).strict(),
      z.object({ action: z.literal("takeover") }).strict(),
      z.object({ action: z.literal("release_takeover") }).strict(),
    ]).parse(await request.json());
    const updated = await db.transaction(async tx => {
      const [workspace] = await tx.find(workspaces, { id: ctx.workspace!.id }, { lock: true });
      if (!workspace) throw new WorkflowError("Workspace no longer exists.", 404);
      const [current] = await tx.find(conversationRecords, { id: conversationId, workspaceId: ctx.workspace!.id }, { lock: true });
      if (!current) throw new WorkflowError("Conversation not found.", 404);
      let changes: Partial<typeof current> = { updatedAt: new Date() };
      if (input.action === "status") {
        const allowed = current.status === input.status ||
          current.status === "open" && ["pending", "resolved"].includes(input.status) ||
          current.status === "pending" && ["open", "resolved"].includes(input.status) ||
          current.status === "resolved" && input.status === "open";
        if (!allowed) throw new WorkflowError("Invalid conversation status transition.", 409);
        changes = { ...changes, status: input.status };
      } else if (input.action === "assign") {
        if (input.userId !== null) {
          const entitlement = await assertConversationsEnabled(ctx.workspace!.id, tx);
          const assigned = await tx.find(conversationRecords, {
            workspaceId: ctx.workspace!.id, assignedUserId: { $ne: null },
          }, { projection: { assignedUserId: 1 } });
          const assignees = new Set(assigned.map(item => item.assignedUserId).filter((value): value is number => value !== null));
          if (entitlement.limits.inboxSeats <= 0 ||
            (!assignees.has(input.userId) && assignees.size >= entitlement.limits.inboxSeats)) {
            throw new WorkflowError("The inbox seat limit for this plan has been reached.", 403);
          }
          const [member] = await tx.find(workspaceMembers, { workspaceId: ctx.workspace!.id, userId: input.userId, status: "active" });
          if (!member) throw new WorkflowError("Assignee is not an active workspace member.", 404);
        }
        changes = { ...changes, assignedUserId: input.userId };
      } else if (input.action === "mark_read") {
        changes = { ...changes, unreadCount: 0 };
      } else if (input.action === "takeover") {
        changes = { ...changes, automationState: "handed_off", humanTakeoverAt: new Date() };
      } else {
        changes = { ...changes, automationState: "disabled", humanTakeoverAt: null };
      }
      const [saved] = await tx.update(conversationRecords, { id: conversationId, workspaceId: ctx.workspace!.id }, changes);
      await tx.insert(auditLogs, {
        workspaceId: ctx.workspace!.id, actorEmail: ctx.user!.email, action: `conversation.${input.action}`,
        resourceType: "conversation", resourceId: String(conversationId),
        metadata: input.action === "assign" ? { assigned: input.userId !== null } : input.action === "status" ? { status: input.status } : {},
      });
      return saved;
    });
    return NextResponse.json({ ok: true, conversation: updated });
  } catch (error) { return errorResponse(error); }
}

export async function POST(request: Request, { params }: Params) {
  try {
    const ctx = await getAuthContext();
    if (!ctx?.workspace || !ctx.user) throw new WorkflowError("Unauthorized.", 401);
    if (!writableRoles.includes(ctx.memberRole)) throw new WorkflowError("Inbox modification permission required.", 403);
    await assertConversationsEnabled(ctx.workspace.id);
    const conversationId = id.parse((await params).conversationId);
    const input = z.object({ action: z.literal("internal_note"), content: z.string().trim().min(1).max(4000) }).strict().parse(await request.json());
    const requestKey = z.string().regex(/^[A-Za-z0-9._:-]{8,100}$/).parse(request.headers.get("Idempotency-Key") ?? "");
    const message = await db.transaction(async tx => {
      const [workspace] = await tx.find(workspaces, { id: ctx.workspace!.id }, { lock: true });
      if (!workspace) throw new WorkflowError("Workspace no longer exists.", 404);
      const [conversation] = await tx.find(conversationRecords, { id: conversationId, workspaceId: ctx.workspace!.id }, { lock: true });
      if (!conversation) throw new WorkflowError("Conversation not found.", 404);
      const idempotencyKey = `${ctx.workspace!.id}:${conversationId}:${requestKey}`;
      const [previous] = await tx.find(conversationMessages, { idempotencyKey });
      if (previous) return previous;
      const [created] = await tx.insert(conversationMessages, {
        workspaceId: ctx.workspace!.id, conversationId, direction: "internal", sender: "human",
        content: input.content, idempotencyKey, deliveryStatus: "received",
      });
      await tx.update(conversationRecords, { id: conversationId, workspaceId: ctx.workspace!.id }, {
        lastActivityAt: created.createdAt, updatedAt: created.createdAt,
      });
      await tx.insert(auditLogs, {
        workspaceId: ctx.workspace!.id, actorEmail: ctx.user!.email, action: "conversation.internal_note_added",
        resourceType: "conversation", resourceId: String(conversationId), metadata: { messageId: created.id },
      });
      return created;
    });
    return NextResponse.json({ ok: true, message }, { status: 201 });
  } catch (error) { return errorResponse(error); }
}
