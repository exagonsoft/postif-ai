import { NextResponse } from "next/server";
import { db } from "@/db";
import { conversationAgents, conversationContacts, conversationFlows, conversationRecords } from "@/db/conversations-schema";
import { getAuthContext } from "@/lib/auth";
import { assertConversationsEnabled } from "@/lib/entitlements";
import { WorkflowError } from "@/lib/post-policy";

export async function GET() {
  try {
    const ctx = await getAuthContext();
    if (!ctx?.workspace) throw new WorkflowError("Unauthorized.", 401);
    const entitlement = await assertConversationsEnabled(ctx.workspace.id);
    const workspaceId = ctx.workspace.id;
    const [contacts, conversations, agents, flows, open, pending, resolved, enabledAgents, publishedFlows] = await Promise.all([
      db.count(conversationContacts, { workspaceId, mergedIntoContactId: null }),
      db.count(conversationRecords, { workspaceId }),
      db.count(conversationAgents, { workspaceId }),
      db.count(conversationFlows, { workspaceId, status: { $ne: "archived" } }),
      db.count(conversationRecords, { workspaceId, status: "open" }),
      db.count(conversationRecords, { workspaceId, status: "pending" }),
      db.count(conversationRecords, { workspaceId, status: "resolved" }),
      db.count(conversationAgents, { workspaceId, enabled: true }),
      db.count(conversationFlows, { workspaceId, status: "published" }),
    ]);
    return NextResponse.json({
      enabled: true,
      limits: entitlement.limits,
      metrics: { contacts, conversations, agents, flows, open, pending, resolved, enabledAgents, publishedFlows },
      externalMessaging: false,
    });
  } catch (error) {
    if (error instanceof WorkflowError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Conversation overview failed", { type: error instanceof Error ? error.name : "unknown" });
    return NextResponse.json({ error: "Conversation overview failed." }, { status: 500 });
  }
}
