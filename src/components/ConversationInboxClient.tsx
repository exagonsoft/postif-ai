"use client";

import { useCallback, useEffect, useState } from "react";
import { useAppLanguage } from "@/i18n/provider";

interface Member { id: number; name: string }
interface ContactProfile { firstName: string; lastName: string; email: string | null; phone: string | null; tags: string[]; consentHistory: { type: string; channel: string | null }[] }
interface Conversation {
  id: number; channel: string; status: "open" | "pending" | "resolved"; assignedUserId: number | null;
  automationState: string; lastActivityAt: string; unreadCount: number; contact: { firstName: string; lastName: string } | null;
}
interface Message { id: number; direction: string; sender: string; content: string; createdAt: string; deliveryStatus: string }

export function ConversationInboxClient({ members }: { members: Member[] }) {
  const { t, formatDate } = useAppLanguage();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [profile, setProfile] = useState<ContactProfile | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const response = await fetch(`/api/conversations/inbox${status ? `?status=${status}` : ""}`, { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load inbox.");
    setConversations(data.conversations);
  }, [status]);
  const loadDetail = useCallback(async (id: number) => {
    const response = await fetch(`/api/conversations/inbox/${id}`, { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load conversation.");
    setMessages(data.messages);
    setProfile(data.contact ?? null);
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => { void load().catch(failure => setError(failure.message)); }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);
  useEffect(() => {
    if (!selectedId) return;
    const timer = window.setTimeout(() => { void loadDetail(selectedId).catch(failure => setError(failure.message)); }, 0);
    return () => window.clearTimeout(timer);
  }, [selectedId, loadDetail]);

  async function update(action: object) {
    if (!selectedId) return;
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/conversations/inbox/${selectedId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Conversation could not be updated.");
      await Promise.all([load(), loadDetail(selectedId)]);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Conversation could not be updated."); }
    finally { setBusy(false); }
  }
  async function openConversation(id: number) {
    setSelectedId(id);
    try {
      const response = await fetch(`/api/conversations/inbox/${id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "mark_read" }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not open conversation.");
      await load();
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not open conversation."); }
  }
  async function addNote(event: React.FormEvent) {
    event.preventDefault();
    if (!selectedId || !note.trim()) return;
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/conversations/inbox/${selectedId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ action: "internal_note", content: note }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Note could not be added.");
      setNote(""); await Promise.all([load(), loadDetail(selectedId)]);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Note could not be added."); }
    finally { setBusy(false); }
  }

  const active = conversations.find(item => item.id === selectedId);
  const filtered = conversations.filter(item => `${item.contact?.firstName ?? ""} ${item.contact?.lastName ?? ""} ${item.channel}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  return <div className="space-y-5">
    <header><h1 className="text-2xl font-extrabold">{t("conversations.inbox")}</h1><p className="mt-1 text-xs text-[var(--text-muted)]">{t("conversations.providerUnavailable")}</p></header>
    {error && <p role="alert" className="text-sm text-rose-400">{error}</p>}
    <div className="grid min-h-[60vh] gap-4 lg:grid-cols-[minmax(240px,0.8fr)_minmax(0,1.7fr)]">
      <section className="surface-card rounded-2xl p-4">
        <label className="text-xs font-semibold">{t("conversations.status")}
          <select className="elevated-card mt-1 w-full rounded-xl p-2 text-sm" value={status} onChange={event => setStatus(event.target.value)}>
            <option value="">{t("conversations.all")}</option><option value="open">{t("conversations.open")}</option><option value="pending">{t("conversations.pending")}</option><option value="resolved">{t("conversations.resolved")}</option>
          </select>
        </label>
        <label className="mt-3 block text-xs font-semibold">{t("conversations.search")}
          <input className="elevated-card mt-1 w-full rounded-xl p-2 text-sm" value={query} onChange={event => setQuery(event.target.value)} />
        </label>
        <div className="mt-3 space-y-2">
          {!filtered.length && <p className="py-6 text-sm text-[var(--text-muted)]">{t("conversations.noInbox")}</p>}
          {filtered.map(item => <button key={item.id} type="button" onClick={() => void openConversation(item.id)} className={`w-full rounded-xl border p-3 text-left ${selectedId === item.id ? "border-violet-500 bg-violet-500/10" : "border-[var(--border-subtle)]"}`}>
            <span className="flex justify-between gap-2 text-sm font-semibold"><span>{item.contact ? `${item.contact.firstName} ${item.contact.lastName}` : `#${item.id}`}{item.unreadCount > 0 && <span className="ml-2 rounded-full bg-cyan-500/20 px-2 py-0.5 text-[10px]">{item.unreadCount}</span>}</span><span className="text-xs text-cyan-400">{item.channel}</span></span>
            <span className="mt-1 block text-xs text-[var(--text-muted)]">{t(`conversations.${item.status}`)} · {formatDate(item.lastActivityAt)}</span>
          </button>)}
        </div>
      </section>
      <section className="surface-card flex flex-col rounded-2xl p-4">
        {!active ? <div className="m-auto text-sm text-[var(--text-muted)]">{t("conversations.noInbox")}</div> : <>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-3">
            <div><h2 className="font-bold">{active.contact ? `${active.contact.firstName} ${active.contact.lastName}` : `Conversation #${active.id}`}</h2><p className="text-xs text-[var(--text-muted)]">{active.channel} · {active.status}</p></div>
            <div className="flex flex-wrap gap-2">
              <select aria-label={t("conversations.assignment")} className="elevated-card rounded-lg p-2 text-xs" value={active.assignedUserId ?? ""} onChange={event => void update({ action: "assign", userId: event.target.value ? Number(event.target.value) : null })}>
                <option value="">{t("conversations.unassigned")}</option>{members.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
              </select>
              <select aria-label={t("conversations.status")} className="elevated-card rounded-lg p-2 text-xs" value={active.status} onChange={event => void update({ action: "status", status: event.target.value })}>
                <option value="open">{t("conversations.open")}</option><option value="pending">{t("conversations.pending")}</option><option value="resolved">{t("conversations.resolved")}</option>
              </select>
              <button type="button" disabled={busy} className="rounded-lg border px-3 py-1 text-xs disabled:opacity-50" onClick={() => void update({ action: active.automationState === "handed_off" ? "release_takeover" : "takeover" })}>{t(active.automationState === "handed_off" ? "conversations.releaseTakeover" : "conversations.takeover")}</button>
            </div>
          </div>
          <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[minmax(0,1fr)_220px]">
            <div className="flex min-h-0 flex-col">
              <div className="flex-1 space-y-3 overflow-y-auto py-4">
                {!messages.length && <p className="text-sm text-[var(--text-muted)]">{t("conversations.noMessages")}</p>}
                {messages.map(message => <article key={message.id} className={`max-w-[85%] rounded-xl p-3 text-sm ${message.direction === "internal" ? "ml-auto bg-amber-500/10" : "bg-black/10"}`}>
                  <div className="mb-1 flex justify-between gap-4 text-[10px] text-[var(--text-muted)]"><span>{message.direction === "internal" ? t("conversations.internalNote") : message.sender}</span><span>{formatDate(message.createdAt)}</span></div>
                  <p className="whitespace-pre-wrap">{message.content}</p>
                </article>)}
              </div>
              <form onSubmit={addNote} className="border-t border-[var(--border-subtle)] pt-3">
                <label className="text-xs font-semibold">{t("conversations.internalNote")}<textarea value={note} onChange={event => setNote(event.target.value)} maxLength={4000} rows={3} className="elevated-card mt-1 w-full rounded-xl p-2 text-sm" /></label>
                <button disabled={busy || !note.trim()} className="mt-2 rounded-xl bg-violet-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{t("conversations.addNote")}</button>
              </form>
            </div>
            <aside className="rounded-xl border border-[var(--border-subtle)] p-3 text-sm">
              <h3 className="font-semibold">{t("conversations.contactProfile")}</h3>
              {profile ? <>
                <p className="mt-2">{profile.firstName} {profile.lastName}</p>
                <p className="mt-1 break-all text-xs text-[var(--text-muted)]">{profile.email || "—"}</p>
                <p className="mt-1 text-xs text-[var(--text-muted)]">{profile.phone || "—"}</p>
                {profile.tags.length > 0 && <p className="mt-2 text-xs">{profile.tags.join(" · ")}</p>}
                <div className="mt-3 space-y-1 border-t border-[var(--border-subtle)] pt-2 text-[10px] text-[var(--text-muted)]">
                  {profile.consentHistory.map((record, index) => <p key={`${record.type}:${index}`}>{record.type} · {record.channel || t("conversations.all")}</p>)}
                  {!profile.consentHistory.length && <p>{t("conversations.noConsent")}</p>}
                </div>
              </> : <p className="mt-2 text-xs text-[var(--text-muted)]">—</p>}
            </aside>
          </div>
        </>}
      </section>
    </div>
  </div>;
}
