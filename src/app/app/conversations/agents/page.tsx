import { getAuthContext } from "@/lib/auth";
import { ConversationAgentsClient } from "@/components/ConversationAgentsClient";
export default async function ConversationAgentsPage() {
  const ctx = await getAuthContext();
  return <ConversationAgentsClient brands={(ctx?.brands ?? []).map(brand => ({ id: brand.id, name: brand.name }))} />;
}
