"use client";

import { useCallback, useEffect, useState } from "react";
import { useAppLanguage } from "@/i18n/provider";

interface Contact {
  id: number; firstName: string; lastName: string; email: string | null; phone: string | null;
  tags: string[]; notes: string;
  customFields: Record<string, string>;
  consentHistory: { type: string; channel: string | null; source: string; recordedAt: string | Date }[];
}
const blank = { firstName: "", lastName: "", email: "", phone: "", tags: "", notes: "", customFields: "" };

export function ContactsWorkspaceClient() {
  const { t } = useAppLanguage();
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [query, setQuery] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState(blank);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [consentType, setConsentType] = useState<"opt_in" | "opt_out" | "withdrawn">("opt_in");
  const [consentChannel, setConsentChannel] = useState("webchat");
  const [consentSource, setConsentSource] = useState("");
  const [mergeId, setMergeId] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (search: string) => {
    const response = await fetch(`/api/conversations/contacts?q=${encodeURIComponent(search)}`, { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load contacts.");
    setContacts(data.contacts);
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => { void load("").catch(failure => setError(failure.message)); }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function submit(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError("");
    try {
      const response = await fetch(editingId ? `/api/conversations/contacts/${editingId}` : "/api/conversations/contacts", {
        method: editingId ? "PATCH" : "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          firstName: form.firstName, lastName: form.lastName, email: form.email || null, phone: form.phone || null,
          tags: form.tags.split(",").map(tag => tag.trim()).filter(Boolean), notes: form.notes,
          customFields: Object.fromEntries(form.customFields.split("\n").map(line => {
            const separator = line.indexOf("=");
            return separator > 0 ? [line.slice(0, separator).trim(), line.slice(separator + 1).trim()] : [];
          }).filter(entry => entry.length === 2)),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Contact could not be saved.");
      setForm(blank); setEditingId(null); await load(query);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Contact could not be saved."); }
    finally { setBusy(false); }
  }
  async function mutate(url: string, method: string, body?: object) {
    setBusy(true); setError("");
    try {
      const response = await fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Contact operation failed.");
      await load(query);
      return data;
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Contact operation failed."); return null; }
    finally { setBusy(false); }
  }

  return <div className="space-y-5">
    <header><h1 className="text-2xl font-extrabold">{t("conversations.contacts")}</h1></header>
    <form className="surface-card grid gap-3 rounded-2xl p-5 sm:grid-cols-2" onSubmit={submit}>
      <h2 className="sm:col-span-2 text-sm font-bold">{editingId ? t("conversations.edit") : t("conversations.create")}</h2>
      {(["firstName", "lastName", "email", "phone"] as const).map(field => <label key={field} className="text-xs font-semibold">{t(`conversations.${field}`)}
        <input required={field === "firstName"} type={field === "email" ? "email" : "text"} maxLength={field === "email" ? 254 : field === "phone" ? 32 : 100} className="elevated-card mt-1 w-full rounded-xl p-2 text-sm" value={form[field]} onChange={event => setForm({ ...form, [field]: event.target.value })} />
      </label>)}
      <label className="sm:col-span-2 text-xs font-semibold">{t("conversations.tags")}
        <input className="elevated-card mt-1 w-full rounded-xl p-2 text-sm" value={form.tags} onChange={event => setForm({ ...form, tags: event.target.value })} />
      </label>
      <label className="sm:col-span-2 text-xs font-semibold">{t("conversations.notes")}
        <textarea maxLength={4000} rows={3} className="elevated-card mt-1 w-full rounded-xl p-2 text-sm" value={form.notes} onChange={event => setForm({ ...form, notes: event.target.value })} />
      </label>
      <label className="sm:col-span-2 text-xs font-semibold">{t("conversations.customFields")}
        <textarea maxLength={30000} rows={3} placeholder="key=value" className="elevated-card mt-1 w-full rounded-xl p-2 text-sm" value={form.customFields} onChange={event => setForm({ ...form, customFields: event.target.value })} />
      </label>
      <div className="flex gap-2 sm:col-span-2">
        <button disabled={busy} className="rounded-xl bg-violet-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{t(editingId ? "conversations.save" : "conversations.create")}</button>
        {editingId && <button type="button" className="rounded-xl border px-4 py-2 text-sm" onClick={() => { setEditingId(null); setForm(blank); }}>{t("conversations.cancel")}</button>}
      </div>
    </form>

    <div className="surface-card space-y-3 rounded-2xl p-5">
      <form className="flex gap-2" onSubmit={event => { event.preventDefault(); void load(query).catch(failure => setError(failure.message)); }}>
        <input aria-label={t("conversations.search")} placeholder={t("conversations.search")} className="elevated-card min-w-0 flex-1 rounded-xl p-2 text-sm" value={query} onChange={event => setQuery(event.target.value)} />
        <button className="rounded-xl border px-4 text-sm">{t("conversations.search")}</button>
      </form>
      {error && <p role="alert" className="text-sm text-rose-400">{error}</p>}
      {!contacts.length && <p className="text-sm text-[var(--text-muted)]">{t("conversations.noContacts")}</p>}
      <div className="divide-y divide-[var(--border-subtle)]">
        {contacts.map(contact => <article key={contact.id} className="grid gap-3 py-4 lg:grid-cols-[1fr_auto]">
          <div>
            <h3 className="font-semibold">{contact.firstName} {contact.lastName} <span className="text-xs text-[var(--text-muted)]">#{contact.id}</span></h3>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">{contact.email || "—"} · {contact.phone || "—"}</p>
            {contact.tags.length > 0 && <p className="mt-1 text-xs">{contact.tags.join(" · ")}</p>}
            <p className="mt-1 text-xs text-[var(--text-muted)]">{contact.consentHistory.length ? contact.consentHistory.map(item => `${item.type} (${item.channel || "all"})`).join(", ") : t("conversations.noConsent")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="rounded-lg border px-3 py-1.5 text-xs" onClick={() => {
              setEditingId(contact.id); setSelectedId(contact.id);
              setForm({
                firstName: contact.firstName, lastName: contact.lastName, email: contact.email || "", phone: contact.phone || "",
                tags: contact.tags.join(", "), notes: contact.notes,
                customFields: Object.entries(contact.customFields ?? {}).map(([key, value]) => `${key}=${value}`).join("\n"),
              });
            }}>{t("conversations.edit")}</button>
            <button type="button" disabled={busy} className="rounded-lg border px-3 py-1.5 text-xs text-rose-400" onClick={() => void mutate(`/api/conversations/contacts/${contact.id}`, "DELETE")}>{t("conversations.delete")}</button>
            <button type="button" className="rounded-lg border px-3 py-1.5 text-xs" onClick={() => setSelectedId(selectedId === contact.id ? null : contact.id)}>{t("conversations.consent")}</button>
          </div>
          {selectedId === contact.id && <div className="grid gap-2 rounded-xl bg-black/10 p-3 sm:grid-cols-4 lg:col-span-2">
            <select className="elevated-card rounded-lg p-2 text-xs" value={consentType} onChange={event => setConsentType(event.target.value as typeof consentType)}>
              <option value="opt_in">{t("conversations.optIn")}</option><option value="opt_out">{t("conversations.optOut")}</option><option value="withdrawn">{t("conversations.withdrawn")}</option>
            </select>
            <select className="elevated-card rounded-lg p-2 text-xs" value={consentChannel} onChange={event => setConsentChannel(event.target.value)}>
              <option value="webchat">Web chat</option><option value="whatsapp">WhatsApp</option><option value="instagram">Instagram</option><option value="messenger">Messenger</option>
            </select>
            <input required placeholder={t("conversations.consentSource")} className="elevated-card rounded-lg p-2 text-xs" value={consentSource} onChange={event => setConsentSource(event.target.value)} />
            <button type="button" disabled={busy || !consentSource.trim()} className="rounded-lg bg-cyan-700 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50" onClick={async () => {
              const result = await mutate(`/api/conversations/contacts/${contact.id}`, "POST", { action: "consent", type: consentType, channel: consentChannel, source: consentSource });
              if (result) setConsentSource("");
            }}>{t("conversations.save")}</button>
            <div className="flex gap-2 sm:col-span-4">
              <input type="number" min={1} placeholder={t("conversations.mergeInto")} className="elevated-card min-w-0 flex-1 rounded-lg p-2 text-xs" value={mergeId} onChange={event => setMergeId(event.target.value)} />
              <button type="button" disabled={busy || !mergeId} className="rounded-lg border px-3 py-2 text-xs disabled:opacity-50" onClick={async () => {
                if (await mutate(`/api/conversations/contacts/${contact.id}`, "POST", { action: "merge", targetContactId: Number(mergeId) })) { setSelectedId(null); setMergeId(""); }
              }}>{t("conversations.merge")}</button>
            </div>
          </div>}
        </article>)}
      </div>
    </div>
  </div>;
}
