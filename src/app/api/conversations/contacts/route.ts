import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { auditLogs, brands, workspaces } from "@/db/schema";
import { conversationContacts } from "@/db/conversations-schema";
import { getAuthContext } from "@/lib/auth";
import { assertConversationsEnabled } from "@/lib/entitlements";
import { normalizeContactEmail, normalizeContactPhone } from "@/lib/conversations";
import { WorkflowError } from "@/lib/post-policy";

const contactInput = z.object({
  brandId: z.number().int().positive().nullable().optional(),
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().max(100).default(""),
  email: z.string().trim().email().max(254).nullable().optional(),
  phone: z.string().trim().max(32).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(50)).max(50).default([]),
  customFields: z.record(z.string().trim().min(1).max(80), z.string().max(500)).refine(value => Object.keys(value).length <= 50).default({}),
  notes: z.string().max(4000).default(""),
});
const writableRoles = ["owner", "admin", "editor"];
function responseError(error: unknown) {
  if (error instanceof WorkflowError) return NextResponse.json({ error: error.message }, { status: error.status });
  if (error instanceof z.ZodError) return NextResponse.json({ error: error.issues[0]?.message || "Invalid contact." }, { status: 400 });
  console.error("Conversation contact operation failed", { type: error instanceof Error ? error.name : "unknown" });
  return NextResponse.json({ error: "Contact operation failed." }, { status: 500 });
}

export async function GET(request: Request) {
  try {
    const ctx = await getAuthContext();
    if (!ctx?.workspace) throw new WorkflowError("Unauthorized.", 401);
    await assertConversationsEnabled(ctx.workspace.id);
    const query = new URL(request.url).searchParams;
    const search = (query.get("q") || "").trim().slice(0, 100).toLocaleLowerCase();
    const rows = await db.find(conversationContacts, {
      workspaceId: ctx.workspace.id,
      mergedIntoContactId: null,
    }, { sort: { updatedAt: -1 }, limit: 500 });
    const contacts = search ? rows.filter(row =>
      `${row.firstName} ${row.lastName} ${row.email ?? ""} ${row.phone ?? ""} ${row.tags.join(" ")}`.toLocaleLowerCase().includes(search),
    ) : rows;
    return NextResponse.json({ contacts });
  } catch (error) { return responseError(error); }
}

export async function POST(request: Request) {
  try {
    const ctx = await getAuthContext();
    if (!ctx?.workspace || !ctx.user) throw new WorkflowError("Unauthorized.", 401);
    if (!writableRoles.includes(ctx.memberRole)) throw new WorkflowError("Contact editing permission required.", 403);
    await assertConversationsEnabled(ctx.workspace.id);
    const input = contactInput.parse(await request.json());
    const email = normalizeContactEmail(input.email);
    const phone = normalizeContactPhone(input.phone);
    const result = await db.transaction(async tx => {
      const [workspace] = await tx.find(workspaces, { id: ctx.workspace!.id }, { lock: true });
      if (!workspace) throw new WorkflowError("Workspace no longer exists.", 404);
      const entitlements = await assertConversationsEnabled(ctx.workspace!.id, tx);
      if (input.brandId) {
        const [brand] = await tx.find(brands, { id: input.brandId, workspaceId: ctx.workspace!.id });
        if (!brand) throw new WorkflowError("Brand not found in this workspace.", 404);
      }
      const contacts = await tx.find(conversationContacts, { workspaceId: ctx.workspace!.id, mergedIntoContactId: null });
      if ((email && contacts.some(contact => normalizeContactEmail(contact.email) === email)) ||
        (phone && contacts.some(contact => normalizeContactPhone(contact.phone) === phone))) {
        throw new WorkflowError("A contact with this email or phone already exists. Review the existing record before merging.", 409);
      }
      if (contacts.length >= entitlements.limits.contacts) throw new WorkflowError("The contact limit for this plan has been reached.", 403);
      const [contact] = await tx.insert(conversationContacts, {
        workspaceId: ctx.workspace!.id,
        brandId: input.brandId ?? null,
        firstName: input.firstName,
        lastName: input.lastName,
        email,
        phone,
        tags: [...new Set(input.tags)],
        customFields: input.customFields,
        notes: input.notes,
        source: "manual",
      });
      await tx.insert(auditLogs, {
        workspaceId: ctx.workspace!.id, actorEmail: ctx.user!.email, action: "conversation.contact_created",
        resourceType: "conversation_contact", resourceId: String(contact.id),
        metadata: { hasEmail: !!email, hasPhone: !!phone },
      });
      return contact;
    });
    return NextResponse.json({ ok: true, contact: result }, { status: 201 });
  } catch (error) { return responseError(error); }
}
