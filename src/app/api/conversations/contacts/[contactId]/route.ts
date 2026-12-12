import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { auditLogs, brands, workspaces } from "@/db/schema";
import { conversationContacts, conversationRecords } from "@/db/conversations-schema";
import { getAuthContext } from "@/lib/auth";
import { assertConversationsEnabled } from "@/lib/entitlements";
import { normalizeContactEmail, normalizeContactPhone } from "@/lib/conversations";
import { WorkflowError } from "@/lib/post-policy";

type Params = { params: Promise<{ contactId: string }> };
const id = z.coerce.number().int().positive();
const writableRoles = ["owner", "admin", "editor"];
const updateInput = z.object({
  brandId: z.number().int().positive().nullable().optional(),
  firstName: z.string().trim().min(1).max(100).optional(),
  lastName: z.string().trim().max(100).optional(),
  email: z.string().trim().email().max(254).nullable().optional(),
  phone: z.string().trim().max(32).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(50)).max(50).optional(),
  customFields: z.record(z.string().trim().min(1).max(80), z.string().max(500)).refine(value => Object.keys(value).length <= 50).optional(),
  notes: z.string().max(4000).optional(),
}).strict();
function errorResponse(error: unknown) {
  if (error instanceof WorkflowError) return NextResponse.json({ error: error.message }, { status: error.status });
  if (error instanceof z.ZodError) return NextResponse.json({ error: error.issues[0]?.message || "Invalid contact change." }, { status: 400 });
  console.error("Conversation contact update failed", { type: error instanceof Error ? error.name : "unknown" });
  return NextResponse.json({ error: "Contact update failed." }, { status: 500 });
}

export async function GET(_request: Request, { params }: Params) {
  try {
    const ctx = await getAuthContext();
    if (!ctx?.workspace) throw new WorkflowError("Unauthorized.", 401);
    await assertConversationsEnabled(ctx.workspace.id);
    const contactId = id.parse((await params).contactId);
    const [contact] = await db.find(conversationContacts, { id: contactId, workspaceId: ctx.workspace.id, mergedIntoContactId: null });
    if (!contact) throw new WorkflowError("Contact not found.", 404);
    const conversations = await db.find(conversationRecords, { workspaceId: ctx.workspace.id, contactId }, { sort: { lastActivityAt: -1 }, limit: 100 });
    return NextResponse.json({ contact, conversations: conversations.map(item => ({ id: item.id, channel: item.channel, status: item.status, lastActivityAt: item.lastActivityAt })) });
  } catch (error) { return errorResponse(error); }
}

export async function PATCH(request: Request, { params }: Params) {
  try {
    const ctx = await getAuthContext();
    if (!ctx?.workspace || !ctx.user) throw new WorkflowError("Unauthorized.", 401);
    if (!writableRoles.includes(ctx.memberRole)) throw new WorkflowError("Contact editing permission required.", 403);
    await assertConversationsEnabled(ctx.workspace.id);
    const contactId = id.parse((await params).contactId);
    const input = updateInput.parse(await request.json());
    const changes = {
      ...input,
      ...(input.email !== undefined ? { email: normalizeContactEmail(input.email) } : {}),
      ...(input.phone !== undefined ? { phone: normalizeContactPhone(input.phone) } : {}),
      ...(input.tags ? { tags: [...new Set(input.tags)] } : {}),
      updatedAt: new Date(),
    };
    const contact = await db.transaction(async tx => {
      const [workspace] = await tx.find(workspaces, { id: ctx.workspace!.id }, { lock: true });
      if (!workspace) throw new WorkflowError("Workspace no longer exists.", 404);
      const [current] = await tx.find(conversationContacts, { id: contactId, workspaceId: ctx.workspace!.id, mergedIntoContactId: null }, { lock: true });
      if (!current) throw new WorkflowError("Contact not found.", 404);
      if (input.brandId) {
        const [brand] = await tx.find(brands, { id: input.brandId, workspaceId: ctx.workspace!.id });
        if (!brand) throw new WorkflowError("Brand not found in this workspace.", 404);
      }
      const email = input.email !== undefined ? changes.email ?? null : current.email;
      const phone = input.phone !== undefined ? changes.phone ?? null : current.phone;
      const duplicates = await tx.find(conversationContacts, { workspaceId: ctx.workspace!.id, mergedIntoContactId: null });
      if (duplicates.some(other => other.id !== contactId &&
        ((email && normalizeContactEmail(other.email) === email) || (phone && normalizeContactPhone(other.phone) === phone)))) {
        throw new WorkflowError("Another contact already uses this email or phone. Review and merge the records instead.", 409);
      }
      const [updated] = await tx.update(conversationContacts, { id: contactId, workspaceId: ctx.workspace!.id }, changes);
      await tx.insert(auditLogs, {
        workspaceId: ctx.workspace!.id, actorEmail: ctx.user!.email, action: "conversation.contact_updated",
        resourceType: "conversation_contact", resourceId: String(contactId),
        metadata: { fields: Object.keys(input) },
      });
      return updated;
    });
    return NextResponse.json({ ok: true, contact });
  } catch (error) { return errorResponse(error); }
}

export async function POST(request: Request, { params }: Params) {
  try {
    const ctx = await getAuthContext();
    if (!ctx?.workspace || !ctx.user) throw new WorkflowError("Unauthorized.", 401);
    if (!writableRoles.includes(ctx.memberRole)) throw new WorkflowError("Contact editing permission required.", 403);
    await assertConversationsEnabled(ctx.workspace.id);
    const contactId = id.parse((await params).contactId);
    const input = z.discriminatedUnion("action", [
      z.object({ action: z.literal("consent"), type: z.enum(["opt_in", "opt_out", "withdrawn"]), channel: z.string().trim().min(1).max(40).nullable(), source: z.string().trim().min(1).max(120), details: z.string().max(500).default("") }).strict(),
      z.object({ action: z.literal("merge"), targetContactId: z.number().int().positive() }).strict(),
    ]).parse(await request.json());
    const result = await db.transaction(async tx => {
      const [workspace] = await tx.find(workspaces, { id: ctx.workspace!.id }, { lock: true });
      if (!workspace) throw new WorkflowError("Workspace no longer exists.", 404);
      const [source] = await tx.find(conversationContacts, { id: contactId, workspaceId: ctx.workspace!.id, mergedIntoContactId: null }, { lock: true });
      if (!source) throw new WorkflowError("Contact not found.", 404);
      if (input.action === "consent") {
        const history = [...source.consentHistory, { type: input.type, channel: input.channel, source: input.source, details: input.details, recordedAt: new Date() }];
        const [updated] = await tx.update(conversationContacts, { id: contactId, workspaceId: ctx.workspace!.id }, { consentHistory: history, updatedAt: new Date() });
        await tx.insert(auditLogs, {
          workspaceId: ctx.workspace!.id, actorEmail: ctx.user!.email, action: "conversation.contact_consent_changed",
          resourceType: "conversation_contact", resourceId: String(contactId),
          metadata: { consentType: input.type, channel: input.channel, historyLength: history.length },
        });
        return { contact: updated };
      }
      if (input.targetContactId === contactId) throw new WorkflowError("Choose a different contact to merge into.");
      const [target] = await tx.find(conversationContacts, { id: input.targetContactId, workspaceId: ctx.workspace!.id, mergedIntoContactId: null }, { lock: true });
      if (!target) throw new WorkflowError("Destination contact not found.", 404);
      const sourceIdentities = source.externalIdentities;
      const identities = [...target.externalIdentities];
      for (const identity of sourceIdentities) {
        if (!identities.some(other => other.channel === identity.channel && other.businessAccountId === identity.businessAccountId && other.externalId === identity.externalId)) identities.push(identity);
      }
      const [merged] = await tx.update(conversationContacts, { id: target.id, workspaceId: ctx.workspace!.id }, {
        tags: [...new Set([...target.tags, ...source.tags])],
        customFields: { ...source.customFields, ...target.customFields },
        externalIdentities: identities,
        consentHistory: [...target.consentHistory, ...source.consentHistory].sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime()),
        notes: [target.notes, source.notes].filter(Boolean).join("\n\n").slice(0, 4000),
        updatedAt: new Date(),
      });
      await tx.update(conversationRecords, { workspaceId: ctx.workspace!.id, contactId: source.id }, { contactId: target.id, updatedAt: new Date() });
      await tx.update(conversationContacts, { id: source.id, workspaceId: ctx.workspace!.id }, { mergedIntoContactId: target.id, updatedAt: new Date() });
      await tx.insert(auditLogs, {
        workspaceId: ctx.workspace!.id, actorEmail: ctx.user!.email, action: "conversation.contact_merged",
        resourceType: "conversation_contact", resourceId: String(source.id), metadata: { targetContactId: target.id },
      });
      return { contact: merged, mergedFrom: source.id };
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) { return errorResponse(error); }
}

export async function DELETE(_request: Request, { params }: Params) {
  try {
    const ctx = await getAuthContext();
    if (!ctx?.workspace || !ctx.user) throw new WorkflowError("Unauthorized.", 401);
    if (!["owner", "admin"].includes(ctx.memberRole)) throw new WorkflowError("Only workspace owners and admins can delete contacts.", 403);
    await assertConversationsEnabled(ctx.workspace.id);
    const contactId = id.parse((await params).contactId);
    await db.transaction(async tx => {
      const [workspace] = await tx.find(workspaces, { id: ctx.workspace!.id }, { lock: true });
      if (!workspace) throw new WorkflowError("Workspace no longer exists.", 404);
      const [contact] = await tx.find(conversationContacts, { id: contactId, workspaceId: ctx.workspace!.id });
      if (!contact) throw new WorkflowError("Contact not found.", 404);
      await tx.remove(conversationContacts, { id: contactId, workspaceId: ctx.workspace!.id });
      await tx.insert(auditLogs, {
        workspaceId: ctx.workspace!.id, actorEmail: ctx.user!.email, action: "conversation.contact_deleted",
        resourceType: "conversation_contact", resourceId: String(contactId), metadata: {},
      });
    });
    return NextResponse.json({ ok: true });
  } catch (error) { return errorResponse(error); }
}
