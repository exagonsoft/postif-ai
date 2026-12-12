import { db } from "@/db";
import { users, workspaceMembers } from "@/db/schema";
import { getAuthContext } from "@/lib/auth";
import { ConversationInboxClient } from "@/components/ConversationInboxClient";

export const dynamic = "force-dynamic";
export default async function ConversationInboxPage() {
  const ctx = await getAuthContext();
  if (!ctx?.workspace) return null;
  const members = await db.find(workspaceMembers, { workspaceId: ctx.workspace.id, status: "active" }, { limit: 50 });
  const people = members.length ? await db.find(users, { id: { $in: members.map(member => member.userId) } }, {
    projection: { id: 1, name: 1, email: 1 },
  }) : [];
  return <ConversationInboxClient members={people.map(person => ({ id: person.id, name: person.name }))} />;
}
