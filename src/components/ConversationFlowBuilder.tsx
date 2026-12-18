"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useAppLanguage } from "@/i18n/provider";
import { validateFlowDefinition } from "@/lib/conversations";
import type { ConversationFlowNode, FlowNodeType } from "@/db/conversations-schema";

interface Flow {
  id: number; name: string; status: "draft" | "published" | "archived"; version: number;
  nodes: ConversationFlowNode[]; edges: { from: string; to: string; label?: "true" | "false" }[];
  publishedDefinition: { nodes: ConversationFlowNode[]; edges: { from: string; to: string; label?: "true" | "false" }[] } | null;
}
const newDefinition: { nodes: ConversationFlowNode[]; edges: Flow["edges"] } = {
  nodes: [
    { id: "trigger", type: "trigger" as const, config: {} },
    { id: "message", type: "send_message" as const, config: { text: "Hello" } },
    { id: "end", type: "end" as const, config: {} },
  ],
  edges: [{ from: "trigger", to: "message" }, { from: "message", to: "end" }],
};
function freshNode(id: string, type: FlowNodeType): ConversationFlowNode {
  const config: Record<string, string> = {};
  if (type === "send_message") config.text = "";
  if (type === "condition") { config.field = "message"; config.value = ""; }
  if (type === "ai_agent") config.agentId = "";
  if (type === "add_tag" || type === "remove_tag") config.tag = "";
  if (type === "delay") config.seconds = "0";
  return { id, type, config };
}

export function ConversationFlowBuilder() {
  const { t } = useAppLanguage();
  const [flows, setFlows] = useState<Flow[]>([]);
  const [flowId, setFlowId] = useState<number | null>(null);
  const [name, setName] = useState("");
  const [nodes, setNodes] = useState<ConversationFlowNode[]>(newDefinition.nodes);
  const [edges, setEdges] = useState<Flow["edges"]>(newDefinition.edges);
  const [input, setInput] = useState("");
  const [trace, setTrace] = useState<{ nodeId: string; type: FlowNodeType; result: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const validation = useMemo(() => validateFlowDefinition({ nodes, edges }), [nodes, edges]);
  const nodeLabel = (type: FlowNodeType) => t(`conversations.node.${type}`);

  const load = useCallback(async () => {
    const response = await fetch("/api/conversations/flows", { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load flows.");
    setFlows(data.flows);
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => { void load().catch(failure => setError(failure.message)); }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);
  function select(flow: Flow | null) {
    setFlowId(flow?.id ?? null); setName(flow?.name ?? "");
    setNodes(flow?.nodes ?? newDefinition.nodes); setEdges(flow?.edges ?? newDefinition.edges);
    setTrace([]);
  }
  function addNode(type: FlowNodeType) {
    const end = nodes.find(node => node.type === "end");
    if (!end) { setError("A flow requires an end node."); return; }
    const nodeId = `node_${crypto.randomUUID().slice(0, 8)}`;
    setNodes(previous => [...previous.filter(node => node.id !== end.id), freshNode(nodeId, type), end]);
    setEdges(previous => [
      ...previous.map(edge => edge.to === end.id ? { ...edge, to: nodeId } : edge),
      { from: nodeId, to: end.id },
    ]);
  }
  function removeNode(nodeId: string) {
    const node = nodes.find(item => item.id === nodeId);
    if (!node || node.type === "trigger" || node.type === "end") return;
    const incoming = edges.filter(edge => edge.to === nodeId);
    const outgoing = edges.filter(edge => edge.from === nodeId);
    const replacement = outgoing.find(edge => edge.label === "true") ?? outgoing[0];
    setNodes(previous => previous.filter(item => item.id !== nodeId));
    setEdges(previous => [
      ...previous.filter(edge => edge.from !== nodeId && edge.to !== nodeId),
      ...(replacement ? incoming.map(edge => ({ from: edge.from, to: replacement.to, ...(edge.label ? { label: edge.label } : {}) })) : []),
    ]);
  }
  function changeNode(nodeId: string, changes: Partial<ConversationFlowNode>) {
    setNodes(previous => previous.map(node => node.id === nodeId ? { ...node, ...changes } : node));
  }
  function connect(from: string, label: "true" | "false" | undefined, to: string) {
    if (from === to) return;
    setEdges(previous => [
      ...previous.filter(edge => !(edge.from === from && (edge.label ?? undefined) === label)),
      { from, to, ...(label ? { label } : {}) },
    ]);
  }
  async function save(status: "draft" | "published") {
    if (!name.trim()) { setError("Enter a flow name."); return; }
    if (!validation.valid) { setError(validation.errors[0]); return; }
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/conversations/flows", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save", flowId: flowId ?? undefined, name, status, definition: { nodes, edges } }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Flow could not be saved.");
      await load(); select(data.flow);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Flow could not be saved."); }
    finally { setBusy(false); }
  }
  async function simulate() {
    if (!validation.valid) { setError(validation.errors[0]); return; }
    setBusy(true); setError("");
    try {
      let id = flowId;
      if (!id) {
        const response = await fetch("/api/conversations/flows", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "save", name: name || "Sandbox flow", status: "draft", definition: { nodes, edges } }),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Save the flow before simulating.");
        id = data.flow.id; setFlowId(id); await load();
      }
      const response = await fetch("/api/conversations/flows", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "simulate", flowId: id, message: input }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Simulation failed.");
      setTrace(data.result.trace);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Simulation failed."); }
    finally { setBusy(false); }
  }
  async function archive() {
    if (!flowId) return;
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/conversations/flows", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "archive", flowId }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Flow could not be archived.");
      await load(); select(null);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Flow could not be archived."); }
    finally { setBusy(false); }
  }
  const edgeFor = (from: string, label?: "true" | "false") => edges.find(edge => edge.from === from && edge.label === label)?.to ?? "";
  const updateConfig = (node: ConversationFlowNode, key: string, value: string) => changeNode(node.id, { config: { ...node.config, [key]: value } });

  return <div className="space-y-5">
    <header><h1 className="text-2xl font-extrabold">{t("conversations.flows")}</h1><p className="mt-1 text-xs text-[var(--text-muted)]">{t("conversations.providerUnavailable")}</p></header>
    {error && <p role="alert" className="text-sm text-rose-400">{error}</p>}
    <div className="grid gap-4 xl:grid-cols-[minmax(220px,0.65fr)_minmax(0,1.35fr)]">
      <aside className="surface-card space-y-2 rounded-2xl p-4">
        <button type="button" className="w-full rounded-xl bg-violet-600 px-4 py-2 text-sm font-semibold text-white" onClick={() => select(null)}>{t("conversations.newFlow")}</button>
        {!flows.length && <p className="py-4 text-sm text-[var(--text-muted)]">{t("conversations.noFlows")}</p>}
        {flows.map(flow => <button key={flow.id} type="button" onClick={() => select(flow)} className={`w-full rounded-xl border p-3 text-left ${flowId === flow.id ? "border-violet-500" : "border-[var(--border-subtle)]"}`}>
          <span className="block text-sm font-semibold">{flow.name}</span><span className="text-xs text-[var(--text-muted)]">#{flow.id} · v{flow.version} · {flow.status}</span>
        </button>)}
      </aside>
      <section className="surface-card space-y-4 rounded-2xl p-5">
        <label className="block text-xs font-semibold">{t("conversations.flowName")}<input className="elevated-card mt-1 w-full rounded-xl p-2 text-sm" maxLength={100} value={name} onChange={event => setName(event.target.value)} /></label>
        <div className="flex flex-wrap gap-2">
          {(["send_message", "condition", "ai_agent", "add_tag", "remove_tag", "human_handoff", "delay"] as FlowNodeType[]).map(type => <button key={type} type="button" className="rounded-lg border px-3 py-1.5 text-xs" onClick={() => addNode(type)}>{t("conversations.addNode")}: {nodeLabel(type)}</button>)}
        </div>
        <div className="space-y-3">
          {nodes.map((node, index) => <div key={node.id} className="relative">
            <article className="rounded-2xl border border-[var(--border-subtle)] p-4">
              <div className="mb-3 flex items-center justify-between"><h2 className="text-sm font-bold">{index + 1}. {nodeLabel(node.type)}</h2>{node.type !== "trigger" && node.type !== "end" && <button type="button" className="text-xs text-rose-400" onClick={() => removeNode(node.id)}>{t("conversations.removeNode")}</button>}</div>
              {node.type === "send_message" && <label className="text-xs">{t("conversations.nodeText")}<textarea rows={2} className="elevated-card mt-1 w-full rounded-lg p-2" value={node.config.text ?? ""} onChange={event => updateConfig(node, "text", event.target.value)} /></label>}
              {node.type === "condition" && <div className="grid gap-2 sm:grid-cols-2">
                <label className="text-xs">{t("conversations.conditionField")}<input className="elevated-card mt-1 w-full rounded-lg p-2" value={node.config.field ?? ""} onChange={event => updateConfig(node, "field", event.target.value)} /></label>
                <label className="text-xs">{t("conversations.conditionValue")}<input className="elevated-card mt-1 w-full rounded-lg p-2" value={node.config.value ?? ""} onChange={event => updateConfig(node, "value", event.target.value)} /></label>
              </div>}
              {["add_tag", "remove_tag"].includes(node.type) && <label className="text-xs">{t("conversations.tag")}<input className="elevated-card mt-1 w-full rounded-lg p-2" value={node.config.tag ?? ""} onChange={event => updateConfig(node, "tag", event.target.value)} /></label>}
              {node.type === "delay" && <label className="text-xs">{t("conversations.delaySeconds")}<input type="number" min={0} max={86400} className="elevated-card mt-1 w-full rounded-lg p-2" value={node.config.seconds ?? ""} onChange={event => updateConfig(node, "seconds", event.target.value)} /></label>}
              {node.type === "ai_agent" && <label className="text-xs">{t("conversations.agentId")}<input type="number" min={1} className="elevated-card mt-1 w-full rounded-lg p-2" value={node.config.agentId ?? ""} onChange={event => updateConfig(node, "agentId", event.target.value)} /></label>}
              {node.type !== "end" && (node.type === "condition" ? <>
                <label className="mt-3 block text-xs">{t("conversations.trueBranch")}<select className="elevated-card mt-1 w-full rounded-lg p-2" value={edgeFor(node.id, "true")} onChange={event => connect(node.id, "true", event.target.value)}><option value="">Select</option>{nodes.filter(item => item.id !== node.id).map(item => <option key={item.id} value={item.id}>{nodeLabel(item.type)} · {item.id}</option>)}</select></label>
                <label className="mt-2 block text-xs">{t("conversations.falseBranch")}<select className="elevated-card mt-1 w-full rounded-lg p-2" value={edgeFor(node.id, "false")} onChange={event => connect(node.id, "false", event.target.value)}><option value="">Select</option>{nodes.filter(item => item.id !== node.id).map(item => <option key={item.id} value={item.id}>{nodeLabel(item.type)} · {item.id}</option>)}</select></label>
              </> : <label className="mt-3 block text-xs">{t("conversations.connection")}<select className="elevated-card mt-1 w-full rounded-lg p-2" value={edgeFor(node.id)} onChange={event => connect(node.id, undefined, event.target.value)}><option value="">Select</option>{nodes.filter(item => item.id !== node.id).map(item => <option key={item.id} value={item.id}>{nodeLabel(item.type)} · {item.id}</option>)}</select></label>)}
            </article>
            {index < nodes.length - 1 && <div aria-hidden="true" className="mx-auto h-5 w-px bg-violet-500/60" />}
          </div>)}
        </div>
        <p role="status" className={`text-xs ${validation.valid ? "text-emerald-400" : "text-amber-400"}`}>{validation.valid ? t("conversations.flowValid") : validation.errors[0]}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy || !validation.valid} onClick={() => void save("draft")} className="rounded-xl border px-4 py-2 text-sm disabled:opacity-50">{t("conversations.saveDraft")}</button>
          <button type="button" disabled={busy || !validation.valid} onClick={() => void save("published")} className="rounded-xl bg-violet-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{t("conversations.publishFlow")}</button>
          {flowId && <button type="button" disabled={busy} onClick={() => void archive()} className="rounded-xl border px-4 py-2 text-sm text-rose-400 disabled:opacity-50">{t("conversations.delete")}</button>}
        </div>
        <div className="rounded-xl border border-[var(--border-subtle)] p-4">
          <label className="block text-xs font-semibold">{t("conversations.simulationInput")}<textarea rows={2} className="elevated-card mt-1 w-full rounded-lg p-2" value={input} onChange={event => setInput(event.target.value)} /></label>
          <button type="button" disabled={busy || !validation.valid} className="mt-2 rounded-lg border px-3 py-1.5 text-xs disabled:opacity-50" onClick={() => void simulate()}>{t("conversations.simulateFlow")}</button>
          {!!trace.length && <ol className="mt-3 space-y-2">{trace.map((step, index) => <li key={`${step.nodeId}:${index}`} className="rounded-lg bg-black/10 p-2 text-xs"><strong>{nodeLabel(step.type)}:</strong> {step.result}</li>)}</ol>}
        </div>
      </section>
    </div>
  </div>;
}
