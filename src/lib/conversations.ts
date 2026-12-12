import { z } from "zod";
import type { ConversationFlowNode, FlowNodeType } from "@/db/conversations-schema";

const nodeTypes: FlowNodeType[] = [
  "trigger", "send_message", "condition", "ai_agent", "add_tag", "remove_tag", "human_handoff", "delay", "end",
];
export const flowDefinitionSchema = z.object({
  nodes: z.array(z.object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    type: z.enum(nodeTypes),
    config: z.record(z.string().max(64), z.string().max(4000)).default({}),
  }).strict()).min(2).max(100),
  edges: z.array(z.object({
    from: z.string().min(1).max(64),
    to: z.string().min(1).max(64),
    label: z.enum(["true", "false"]).optional(),
  }).strict()).max(200),
}).strict();

export function validateFlowDefinition(input: unknown) {
  const parsed = flowDefinitionSchema.safeParse(input);
  if (!parsed.success) return { valid: false as const, errors: [parsed.error.issues[0]?.message ?? "Invalid flow definition."] };
  const { nodes, edges } = parsed.data;
  const errors: string[] = [];
  const byId = new Map(nodes.map(node => [node.id, node]));
  if (byId.size !== nodes.length) errors.push("Node IDs must be unique.");
  const triggers = nodes.filter(node => node.type === "trigger");
  if (triggers.length !== 1) errors.push("A flow requires exactly one trigger.");
  if (!nodes.some(node => node.type === "end")) errors.push("A flow requires at least one end node.");
  const out = new Map<string, typeof edges>();
  const seenEdges = new Set<string>();
  for (const edge of edges) {
    if (!byId.has(edge.from) || !byId.has(edge.to)) { errors.push("Every connection must reference an existing node."); continue; }
    const key = `${edge.from}\0${edge.to}\0${edge.label ?? ""}`;
    if (seenEdges.has(key)) errors.push("Duplicate connections are not allowed.");
    seenEdges.add(key);
    out.set(edge.from, [...(out.get(edge.from) ?? []), edge]);
  }
  for (const node of nodes) {
    const next = out.get(node.id) ?? [];
    if (node.type === "end" && next.length) errors.push("End nodes cannot have outgoing connections.");
    if (node.type !== "end" && !next.length) errors.push(`Node ${node.id} must connect to another node.`);
    if (node.type === "condition" && (next.length !== 2 || new Set(next.map(edge => edge.label)).size !== 2 || !next.some(edge => edge.label === "true") || !next.some(edge => edge.label === "false"))) {
      errors.push(`Condition ${node.id} requires true and false connections.`);
    } else if (node.type !== "condition" && next.length > 1) errors.push(`Node ${node.id} can have only one outgoing connection.`);
    const config = node.config;
    if (node.type === "send_message" && !config.text?.trim()) errors.push(`Message node ${node.id} needs message text.`);
    if (node.type === "condition" && (!config.field?.trim() || !config.value)) errors.push(`Condition ${node.id} needs a field and comparison value.`);
    if (["add_tag", "remove_tag"].includes(node.type) && !config.tag?.trim()) errors.push(`Tag node ${node.id} needs a tag.`);
    if (node.type === "delay" && (!/^\d+$/.test(config.seconds ?? "") || Number(config.seconds) > 86400)) errors.push(`Delay ${node.id} must be between 0 and 86400 seconds.`);
    if (node.type === "ai_agent" && !/^\d+$/.test(config.agentId ?? "")) errors.push(`AI node ${node.id} needs an agent ID.`);
  }
  if (triggers.length === 1 && byId.has(triggers[0].id)) {
    const visiting = new Set<string>(), visited = new Set<string>();
    let cycle = false;
    function visit(id: string) {
      if (visiting.has(id)) { cycle = true; return; }
      if (visited.has(id)) return;
      visiting.add(id);
      for (const edge of out.get(id) ?? []) visit(edge.to);
      visiting.delete(id);
      visited.add(id);
    }
    visit(triggers[0].id);
    if (cycle) errors.push("Cyclic flows are not supported.");
    if (visited.size !== nodes.length) errors.push("Every flow node must be reachable from the trigger.");
  }
  return errors.length ? { valid: false as const, errors } : { valid: true as const, definition: parsed.data };
}

export function normalizeContactEmail(value: string | null | undefined) {
  const normalized = value?.trim().toLowerCase();
  return normalized || null;
}

export function normalizeContactPhone(value: string | null | undefined) {
  const normalized = value?.trim().replace(/[^\d+]/g, "");
  return normalized || null;
}

export function hasChannelOptOut(history: { type: string; channel: string | null; recordedAt: Date | string }[], channel: string) {
  const latest = history.filter(record => record.channel === channel || record.channel === null)
    .sort((left, right) => new Date(left.recordedAt).getTime() - new Date(right.recordedAt).getTime()).at(-1);
  return latest?.type === "opt_out" || latest?.type === "withdrawn";
}

export function simulateFlow(input: {
  nodes: ConversationFlowNode[];
  edges: { from: string; to: string; label?: "true" | "false" }[];
  message: string;
  fields?: Record<string, string>;
}) {
  const checked = validateFlowDefinition({ nodes: input.nodes, edges: input.edges });
  if (!checked.valid) throw new Error(checked.errors[0]);
  const nodes = new Map(input.nodes.map(node => [node.id, node]));
  const trace: { nodeId: string; type: FlowNodeType; result: string }[] = [];
  const tags = new Set<string>();
  let current = input.nodes.find(node => node.type === "trigger")!;
  for (let count = 0; count < 100; count++) {
    let result = "Visited; no external action performed.";
    if (current.type === "send_message") result = `Would send: ${current.config.text}`;
    if (current.type === "ai_agent") result = "AI step recorded for simulation; no AI request or message was sent.";
    if (current.type === "add_tag") { tags.add(current.config.tag); result = `Would add tag: ${current.config.tag}`; }
    if (current.type === "remove_tag") { tags.delete(current.config.tag); result = `Would remove tag: ${current.config.tag}`; }
    if (current.type === "human_handoff") result = "Would hand off to a human.";
    if (current.type === "delay") result = `Would wait ${current.config.seconds} seconds; simulation did not wait.`;
    trace.push({ nodeId: current.id, type: current.type, result });
    if (current.type === "end") break;
    const choices = input.edges.filter(edge => edge.from === current.id);
    let edge = choices[0];
    if (current.type === "condition") {
      const actual = current.config.field === "message" ? input.message : input.fields?.[current.config.field] ?? "";
      const label = actual === current.config.value ? "true" : "false";
      edge = choices.find(candidate => candidate.label === label)!;
    }
    const next = nodes.get(edge.to);
    if (!next) throw new Error("Flow connection target is missing.");
    current = next;
  }
  if (trace.length >= 100 && trace.at(-1)?.type !== "end") throw new Error("Flow simulation exceeded its node limit.");
  return { trace, tags: [...tags] };
}
