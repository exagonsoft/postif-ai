"use client";

import { useCallback, useEffect, useState } from "react";
import { useAppLanguage } from "@/i18n/provider";

interface Agent {
  id: number; brandId: number | null; name: string; description: string; instructions: string;
  behavioralRules: string[]; allowedChannels: string[]; goals: string[]; escalationInstructions: string;
  enabled: boolean; version: number;
}
interface Brand { id: number; name: string }
interface SimulationMessage { role: "user" | "assistant"; content: string }
const initial = { brandId: null as number | null, name: "", description: "", instructions: "", behavioralRules: "", allowedChannels: [] as string[], goals: "", escalationInstructions: "", enabled: false };

export function ConversationAgentsClient({ brands }: { brands: Brand[] }) {
  const { t } = useAppLanguage();
  const [agents, setAgents] = useState<Agent[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [form, setForm] = useState(initial);
  const [simulationId, setSimulationId] = useState<number | null>(null);
  const [transcript, setTranscript] = useState<SimulationMessage[]>([]);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const response = await fetch("/api/conversations/agents", { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load agents.");
    setAgents(data.agents);
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => { void load().catch(failure => setError(failure.message)); }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);
  function select(agent: Agent | null) {
    setSelectedId(agent?.id ?? null);
    setSimulationId(null); setTranscript([]);
    setForm(agent ? {
      brandId: agent.brandId, name: agent.name, description: agent.description, instructions: agent.instructions,
      behavioralRules: agent.behavioralRules.join("\n"), allowedChannels: agent.allowedChannels,
      goals: agent.goals.join("\n"), escalationInstructions: agent.escalationInstructions, enabled: agent.enabled,
    } : initial);
  }
  async function save(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError("");
    try {
      const response = await fetch("/api/conversations/agents", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save", ...(selectedId ? { agentId: selectedId } : {}),
          ...form,
          brandId: form.brandId,
          behavioralRules: form.behavioralRules.split("\n").map(value => value.trim()).filter(Boolean),
          goals: form.goals.split("\n").map(value => value.trim()).filter(Boolean),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Agent could not be saved.");
      await load(); select(data.agent);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Agent could not be saved."); }
    finally { setBusy(false); }
  }
  async function test(event: React.FormEvent) {
    event.preventDefault();
    if (!selectedId || !prompt.trim()) return;
    setBusy(true); setError("");
    try {
      const requestKey = crypto.randomUUID();
      const response = await fetch("/api/conversations/agents", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test", agentId: selectedId, simulationId: simulationId ?? undefined, requestKey, message: prompt }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Sandbox test failed.");
      setSimulationId(data.simulationId);
      setTranscript(previous => [...previous, { role: "user", content: prompt }, { role: "assistant", content: data.message.content }]);
      setPrompt("");
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Sandbox test failed."); }
    finally { setBusy(false); }
  }
  const changeChannel = (channel: string) => setForm(previous => ({
    ...previous, allowedChannels: previous.allowedChannels.includes(channel)
      ? previous.allowedChannels.filter(item => item !== channel)
      : [...previous.allowedChannels, channel],
  }));
  return <div className="space-y-5">
    <header><h1 className="text-2xl font-extrabold">{t("conversations.agents")}</h1><p className="mt-1 text-xs text-[var(--text-muted)]">{t("conversations.sandboxNotice")}</p></header>
    {error && <p role="alert" className="text-sm text-rose-400">{error}</p>}
    <div className="grid gap-4 xl:grid-cols-[minmax(220px,0.65fr)_minmax(0,1.35fr)]">
      <aside className="surface-card space-y-2 rounded-2xl p-4">
        <button type="button" className="w-full rounded-xl bg-violet-600 px-4 py-2 text-sm font-semibold text-white" onClick={() => select(null)}>{t("conversations.newAgent")}</button>
        {!agents.length && <p className="py-4 text-sm text-[var(--text-muted)]">{t("conversations.noAgents")}</p>}
        {agents.map(agent => <button key={agent.id} type="button" onClick={() => select(agent)} className={`w-full rounded-xl border p-3 text-left ${selectedId === agent.id ? "border-violet-500" : "border-[var(--border-subtle)]"}`}>
          <span className="block text-sm font-semibold">{agent.name}</span><span className="text-xs text-[var(--text-muted)]">#{agent.id} · v{agent.version} · {agent.enabled ? "enabled" : "disabled"}</span>
        </button>)}
      </aside>
      <div className="space-y-4">
        <form className="surface-card grid gap-3 rounded-2xl p-5 sm:grid-cols-2" onSubmit={save}>
          <label className="text-xs font-semibold">{t("conversations.agentName")}<input required maxLength={100} className="elevated-card mt-1 w-full rounded-xl p-2 text-sm" value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} /></label>
          <label className="text-xs font-semibold">{t("conversations.brand")}<select className="elevated-card mt-1 w-full rounded-xl p-2 text-sm" value={form.brandId ?? ""} onChange={event => setForm({ ...form, brandId: event.target.value ? Number(event.target.value) : null })}>
            <option value="">{t("conversations.noBrand")}</option>{brands.map(brand => <option key={brand.id} value={brand.id}>{brand.name}</option>)}
          </select></label>
          <label className="text-xs font-semibold">{t("conversations.agentDescription")}<input maxLength={1000} className="elevated-card mt-1 w-full rounded-xl p-2 text-sm" value={form.description} onChange={event => setForm({ ...form, description: event.target.value })} /></label>
          <label className="sm:col-span-2 text-xs font-semibold">{t("conversations.instructions")}<textarea required maxLength={12000} rows={5} className="elevated-card mt-1 w-full rounded-xl p-2 text-sm" value={form.instructions} onChange={event => setForm({ ...form, instructions: event.target.value })} /></label>
          <label className="text-xs font-semibold">{t("conversations.rules")}<textarea rows={4} maxLength={10000} className="elevated-card mt-1 w-full rounded-xl p-2 text-sm" value={form.behavioralRules} onChange={event => setForm({ ...form, behavioralRules: event.target.value })} /></label>
          <label className="text-xs font-semibold">{t("conversations.goals")}<textarea rows={4} maxLength={10000} className="elevated-card mt-1 w-full rounded-xl p-2 text-sm" value={form.goals} onChange={event => setForm({ ...form, goals: event.target.value })} /></label>
          <label className="sm:col-span-2 text-xs font-semibold">{t("conversations.escalation")}<textarea rows={2} maxLength={2000} className="elevated-card mt-1 w-full rounded-xl p-2 text-sm" value={form.escalationInstructions} onChange={event => setForm({ ...form, escalationInstructions: event.target.value })} /></label>
          <fieldset className="flex flex-wrap gap-3 sm:col-span-2"><legend className="mb-2 text-xs font-semibold">{t("conversations.channel")}</legend>
            {["webchat", "whatsapp", "instagram", "messenger"].map(channel => <label key={channel} className="flex items-center gap-1 text-xs"><input type="checkbox" checked={form.allowedChannels.includes(channel)} onChange={() => changeChannel(channel)} />{channel}</label>)}
          </fieldset>
          <label className="flex items-center gap-2 text-xs sm:col-span-2"><input type="checkbox" checked={form.enabled} onChange={event => setForm({ ...form, enabled: event.target.checked })} />{t("conversations.agentEnabled")}</label>
          <button disabled={busy} className="rounded-xl bg-violet-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 sm:col-span-2">{t("conversations.saveAgent")}</button>
        </form>
        {selectedId && <section className="surface-card space-y-3 rounded-2xl p-5">
          <h2 className="font-bold">{t("conversations.runTest")}</h2><p className="text-xs text-[var(--text-muted)]">{t("conversations.sandboxNotice")}</p>
          <div className="max-h-64 space-y-2 overflow-auto">
            {transcript.map((message, index) => <p key={`${index}:${message.role}`} className={`rounded-xl p-3 text-sm ${message.role === "assistant" ? "bg-violet-500/10" : "bg-black/10"}`}><strong className="mr-2">{message.role}</strong>{message.content}</p>)}
          </div>
          <form onSubmit={test} className="space-y-2">
            <textarea required maxLength={4000} rows={2} className="elevated-card w-full rounded-xl p-2 text-sm" placeholder={t("conversations.testPrompt")} value={prompt} onChange={event => setPrompt(event.target.value)} />
            <button disabled={busy || !prompt.trim()} className="rounded-xl border px-4 py-2 text-sm font-semibold disabled:opacity-50">{t("conversations.runTest")}</button>
          </form>
        </section>}
      </div>
    </div>
  </div>;
}
