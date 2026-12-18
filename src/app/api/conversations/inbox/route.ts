import { NextResponse } from "next/server";
import { db } from "@/db";
import { conversationContacts, conversationRecords } from "@/db/conversations-schema";
import { getAuthContext } from "@/lib/auth";
import { assertConversationsEnabled } from "@/lib/entitlements";
import { WorkflowError } from "@/lib/post-policy";

export async function GET(request: Request) {
  try {
    const ctx = await getAuthContext();
    if (!ctx?.workspace) throw new WorkflowError("Unauthorized.", 401);
    await assertConversationsEnabled(ctx.workspace.id);
    const query = new URL(request.url).searchParams;
    const status = query.get("status");
    if (status && !["open", "pending", "resolved"].includes(status)) throw new WorkflowError("Invalid conversation status.");
    const rows = await db.find(conversationRecords, {
      workspaceId: ctx.workspace.id,
      ...(status ? { status } : {}),
    }, { sort: { lastActivityAt: -1 }, limit: 200 });
    const contacts = rows.length ? await db.find(conversationContacts, {
      id: { $in: rows.map(row => row.contactId).filter((value): value is number => value !== null) },
      workspaceId: ctx.workspace.id,
    }) : [];
    return NextResponse.json({ conversations: rows.map(row => ({
      ...row,
      contact: contacts.find(contact => contact.id === row.contactId) ?? null,
    })) });
  } catch (error) {
    if (error instanceof WorkflowError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Conversation inbox list failed", { type: error instanceof Error ? error.name : "unknown" });
    return NextResponse.json({ error: "Could not load the inbox." }, { status: 500 });
  }
}
