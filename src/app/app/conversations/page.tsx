import Link from "next/link";
import { getServerI18n } from "@/i18n/server";
import { getAuthContext } from "@/lib/auth";
import { assertConversationsEnabled } from "@/lib/entitlements";
import { WorkflowError } from "@/lib/post-policy";
import { db } from "@/db";
import { conversationAgents, conversationContacts, conversationFlows, conversationRecords } from "@/db/conversations-schema";
import { MessageSquareText, Users, Bot, Workflow, Megaphone } from "lucide-react";

export const dynamic = "force-dynamic";
export default async function ConversationsPage() {
  const { t, formatNumber } = await getServerI18n();
  const ctx = await getAuthContext();
  if (!ctx?.workspace) return null;
  let limits = null;
  try { limits = (await assertConversationsEnabled(ctx.workspace.id)).limits; }
  catch (error) {
    if (!(error instanceof WorkflowError) || error.status !== 403) throw error;
  }
  if (!limits) return <section className="surface-card max-w-3xl rounded-3xl p-8">
    <h1 className="text-2xl font-bold">{t("conversations.title")}</h1>
    <p className="mt-3 text-sm text-[var(--text-secondary)]">{t("conversations.disabled")}</p>
  </section>;
  const workspaceId = ctx.workspace.id;
  const [contacts, conversations, agents, flows] = await Promise.all([
    db.count(conversationContacts, { workspaceId, mergedIntoContactId: null }),
    db.count(conversationRecords, { workspaceId }),
    db.count(conversationAgents, { workspaceId }),
    db.count(conversationFlows, { workspaceId, status: { $ne: "archived" } }),
  ]);
  const cards = [
    { href: "/app/conversations/inbox", label: t("conversations.inbox"), value: conversations, detail: t("conversations.metrics.conversations"), icon: MessageSquareText },
    { href: "/app/conversations/contacts", label: t("conversations.contacts"), value: contacts, detail: `${formatNumber(contacts)} / ${formatNumber(limits.contacts)}`, icon: Users },
    { href: "/app/conversations/agents", label: t("conversations.agents"), value: agents, detail: `${formatNumber(agents)} / ${formatNumber(limits.activeAgents)}`, icon: Bot },
    { href: "/app/conversations/automations", label: t("conversations.flows"), value: flows, detail: `${formatNumber(flows)} / ${formatNumber(limits.publishedAutomations)} published`, icon: Workflow },
  ];
  return <div className="space-y-6">
    <header>
      <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">{t("conversations.title")}</h1>
      <p className="mt-1 text-sm text-[var(--text-secondary)]">{t("conversations.description")}</p>
    </header>
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map(({ href, label, value, detail, icon: Icon }) => <Link key={href} href={href} className="surface-card rounded-3xl p-5 transition hover:border-violet-500/40">
        <div className="flex items-center justify-between"><span className="text-sm font-semibold">{label}</span><Icon className="h-5 w-5 text-cyan-400" aria-hidden="true" /></div>
        <div className="mt-4 text-3xl font-extrabold">{formatNumber(value)}</div>
        <div className="mt-1 text-xs text-[var(--text-muted)]">{detail}</div>
      </Link>)}
    </div>
    <div className="surface-card flex items-start gap-3 rounded-2xl p-5">
      <Megaphone className="mt-0.5 h-5 w-5 shrink-0 text-violet-400" aria-hidden="true" />
      <div><h2 className="font-semibold">{t("conversations.campaigns")}</h2><p className="mt-1 text-sm text-[var(--text-secondary)]">{t("conversations.campaignsSoon")}</p></div>
    </div>
    <p className="text-xs text-[var(--text-muted)]">{t("conversations.providerUnavailable")}</p>
  </div>;
}
