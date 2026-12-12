import { defineCollection } from "./model";

const id = { bsonType: ["int", "long", "double"], minimum: 1 };
const nonnegative = { bsonType: ["int", "long", "double"], minimum: 0 };
const text = { bsonType: "string" };
const nullableText = { bsonType: ["string", "null"] };
const date = { bsonType: "date" };
const nullableDate = { bsonType: ["date", "null"] };
const bool = { bsonType: "bool" };
const textArray = { bsonType: "array", items: text };
function workspaceCollection<T extends { id: number; workspaceId: number }>(
  name: string,
  unique: string[],
  defaults: () => Partial<T>,
  fields: Record<string, object>,
  references: { target: string; field: string; onDelete: string }[] = [],
) {
  return defineCollection<T>(name, {
    defaults: () => ({ ...defaults() }),
    primaryKey: "id",
    autoId: true,
    unique: ["id", ...unique],
    indexes: [{ workspaceId: 1 }],
    references: [{ target: "workspaces", field: "workspaceId", onDelete: "cascade" }, ...references],
    validator: {
      bsonType: "object",
      required: ["id", "workspaceId", ...Object.keys(fields)],
      properties: { id, workspaceId: id, ...fields },
    },
  });
}

export interface ContactConsentRecord {
  type: "opt_in" | "opt_out" | "withdrawn";
  channel: string | null;
  source: string;
  recordedAt: Date;
  details: string;
}
export interface ContactExternalIdentity {
  channel: string;
  businessAccountId: string | null;
  externalId: string;
}
export interface ConversationContact {
  id: number;
  workspaceId: number;
  brandId: number | null;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  externalIdentities: ContactExternalIdentity[];
  tags: string[];
  customFields: Record<string, string>;
  notes: string;
  consentHistory: ContactConsentRecord[];
  source: string;
  mergedIntoContactId: number | null;
  createdAt: Date;
  updatedAt: Date;
}
export const conversationContacts = workspaceCollection<ConversationContact>(
  "conversation_contacts",
  [],
  () => ({
    brandId: null, firstName: "", lastName: "", email: null, phone: null,
    externalIdentities: [], tags: [], customFields: {}, notes: "", consentHistory: [],
    source: "manual", mergedIntoContactId: null, createdAt: new Date(), updatedAt: new Date(),
  }),
  {
    brandId: { bsonType: ["int", "long", "double", "null"] }, firstName: text, lastName: text,
    email: nullableText, phone: nullableText, externalIdentities: { bsonType: "array" },
    tags: textArray, customFields: { bsonType: "object" }, notes: text, consentHistory: { bsonType: "array" },
    source: text, mergedIntoContactId: { bsonType: ["int", "long", "double", "null"] },
    createdAt: date, updatedAt: date,
  },
  [{ target: "brands", field: "brandId", onDelete: "set null" }],
);
conversationContacts.indexes.push({ workspaceId: 1, updatedAt: -1 }, { workspaceId: 1, email: 1 });

export interface ConversationRecord {
  id: number;
  workspaceId: number;
  brandId: number | null;
  contactId: number | null;
  channel: string;
  businessAccountId: string | null;
  status: "open" | "pending" | "resolved";
  assignedUserId: number | null;
  automationState: "disabled" | "active" | "paused" | "handed_off";
  humanTakeoverAt: Date | null;
  lastActivityAt: Date;
  unreadCount: number;
  createdAt: Date;
  updatedAt: Date;
}
export const conversationRecords = workspaceCollection<ConversationRecord>(
  "conversations",
  [],
  () => ({
    brandId: null, contactId: null, businessAccountId: null, status: "open", assignedUserId: null,
    automationState: "disabled", humanTakeoverAt: null, lastActivityAt: new Date(), unreadCount: 0,
    createdAt: new Date(), updatedAt: new Date(),
  }),
  {
    brandId: { bsonType: ["int", "long", "double", "null"] },
    contactId: { bsonType: ["int", "long", "double", "null"] }, channel: text, businessAccountId: nullableText,
    status: { enum: ["open", "pending", "resolved"] },
    assignedUserId: { bsonType: ["int", "long", "double", "null"] },
    automationState: { enum: ["disabled", "active", "paused", "handed_off"] },
    humanTakeoverAt: nullableDate, lastActivityAt: date, unreadCount: nonnegative, createdAt: date, updatedAt: date,
  },
  [
    { target: "brands", field: "brandId", onDelete: "set null" },
    { target: "conversation_contacts", field: "contactId", onDelete: "set null" },
    { target: "users", field: "assignedUserId", onDelete: "set null" },
  ],
);
conversationRecords.indexes.push({ workspaceId: 1, status: 1, lastActivityAt: -1 });

export interface ConversationMessage {
  id: number;
  workspaceId: number;
  conversationId: number;
  direction: "inbound" | "outbound" | "internal";
  sender: "customer" | "human" | "ai" | "system";
  content: string;
  mediaReferences: string[];
  providerMessageId: string | null;
  idempotencyKey: string;
  deliveryStatus: "received" | "queued" | "sent" | "failed" | "simulated";
  failureReason: string | null;
  createdAt: Date;
}
export const conversationMessages = workspaceCollection<ConversationMessage>(
  "conversation_messages",
  ["idempotencyKey"],
  () => ({
    direction: "internal", sender: "system", content: "", mediaReferences: [], providerMessageId: null,
    deliveryStatus: "received", failureReason: null, createdAt: new Date(),
  }),
  {
    conversationId: id, direction: { enum: ["inbound", "outbound", "internal"] },
    sender: { enum: ["customer", "human", "ai", "system"] }, content: text, mediaReferences: textArray,
    providerMessageId: nullableText, idempotencyKey: text,
    deliveryStatus: { enum: ["received", "queued", "sent", "failed", "simulated"] },
    failureReason: nullableText, createdAt: date,
  },
  [{ target: "conversations", field: "conversationId", onDelete: "cascade" }],
);
conversationMessages.indexes.push({ workspaceId: 1, conversationId: 1, createdAt: 1 });

export interface ConversationAgent {
  id: number;
  workspaceId: number;
  brandId: number | null;
  name: string;
  description: string;
  instructions: string;
  behavioralRules: string[];
  knowledgeSourceIds: number[];
  allowedChannels: string[];
  goals: string[];
  escalationInstructions: string;
  aiProvider: "workspace_config";
  aiModel: "workspace_default";
  enabled: boolean;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}
export const conversationAgents = workspaceCollection<ConversationAgent>(
  "conversation_agents",
  [],
  () => ({
    brandId: null, description: "", instructions: "", behavioralRules: [], knowledgeSourceIds: [],
    allowedChannels: [], goals: [], escalationInstructions: "", aiProvider: "workspace_config",
    aiModel: "workspace_default", enabled: false, version: 1, createdAt: new Date(), updatedAt: new Date(),
  }),
  {
    brandId: { bsonType: ["int", "long", "double", "null"] }, name: text, description: text, instructions: text,
    behavioralRules: textArray, knowledgeSourceIds: { bsonType: "array", items: id }, allowedChannels: textArray,
    goals: textArray, escalationInstructions: text, aiProvider: { enum: ["workspace_config"] },
    aiModel: { enum: ["workspace_default"] }, enabled: bool, version: id, createdAt: date, updatedAt: date,
  },
  [{ target: "brands", field: "brandId", onDelete: "set null" }],
);
conversationAgents.indexes.push({ workspaceId: 1, updatedAt: -1 });

export interface ConversationAgentVersion {
  id: number;
  workspaceId: number;
  agentId: number;
  version: number;
  configuration: Record<string, unknown>;
  createdAt: Date;
  createdBy: number | null;
}
export const conversationAgentVersions = workspaceCollection<ConversationAgentVersion>(
  "conversation_agent_versions",
  [],
  () => ({ version: 1, configuration: {}, createdAt: new Date(), createdBy: null }),
  { agentId: id, version: id, configuration: { bsonType: "object" }, createdAt: date, createdBy: { bsonType: ["int", "long", "double", "null"] } },
  [{ target: "conversation_agents", field: "agentId", onDelete: "cascade" }, { target: "users", field: "createdBy", onDelete: "set null" }],
);
conversationAgentVersions.indexes.push({ workspaceId: 1, agentId: 1, version: -1 });

export type FlowNodeType = "trigger" | "send_message" | "condition" | "ai_agent" | "add_tag" | "remove_tag" | "human_handoff" | "delay" | "end";
export interface ConversationFlowNode {
  id: string;
  type: FlowNodeType;
  config: Record<string, string>;
}
export interface ConversationFlow {
  id: number;
  workspaceId: number;
  brandId: number | null;
  name: string;
  status: "draft" | "published" | "archived";
  version: number;
  nodes: ConversationFlowNode[];
  edges: { from: string; to: string }[];
  publishedDefinition: { nodes: ConversationFlowNode[]; edges: { from: string; to: string }[] } | null;
  updatedAt: Date;
  createdAt: Date;
}
export const conversationFlows = workspaceCollection<ConversationFlow>(
  "conversation_flows",
  [],
  () => ({ brandId: null, status: "draft", version: 1, nodes: [], edges: [], publishedDefinition: null, updatedAt: new Date(), createdAt: new Date() }),
  {
    brandId: { bsonType: ["int", "long", "double", "null"] }, name: text,
    status: { enum: ["draft", "published", "archived"] }, version: id,
    nodes: { bsonType: "array" }, edges: { bsonType: "array" },
    publishedDefinition: { bsonType: ["object", "null"] }, updatedAt: date, createdAt: date,
  },
  [{ target: "brands", field: "brandId", onDelete: "set null" }],
);
conversationFlows.indexes.push({ workspaceId: 1, status: 1, updatedAt: -1 });

export interface ConversationFlowVersion {
  id: number;
  workspaceId: number;
  flowId: number;
  version: number;
  status: "draft" | "published";
  definition: { nodes: ConversationFlowNode[]; edges: { from: string; to: string; label?: "true" | "false" }[] };
  createdBy: number | null;
  createdAt: Date;
}
export const conversationFlowVersions = workspaceCollection<ConversationFlowVersion>(
  "conversation_flow_versions",
  [],
  () => ({ version: 1, status: "draft", definition: { nodes: [], edges: [] }, createdBy: null, createdAt: new Date() }),
  { flowId: id, version: id, status: { enum: ["draft", "published"] }, definition: { bsonType: "object" }, createdBy: { bsonType: ["int", "long", "double", "null"] }, createdAt: date },
  [{ target: "conversation_flows", field: "flowId", onDelete: "cascade" }, { target: "users", field: "createdBy", onDelete: "set null" }],
);
conversationFlowVersions.indexes.push({ workspaceId: 1, flowId: 1, version: -1 });

export interface ConversationEvent {
  id: number;
  workspaceId: number;
  dedupeKey: string;
  source: "simulator" | "provider";
  eventType: string;
  status: "queued" | "processing" | "completed" | "failed";
  payload: string;
  attempts: number;
  availableAt: Date;
  claimedAt: Date | null;
  processedAt: Date | null;
  error: string | null;
  createdAt: Date;
}
export const conversationEvents = workspaceCollection<ConversationEvent>(
  "conversation_events",
  ["dedupeKey"],
  () => ({ source: "simulator", eventType: "message", status: "queued", payload: "{}", attempts: 0, availableAt: new Date(), claimedAt: null, processedAt: null, error: null, createdAt: new Date() }),
  {
    dedupeKey: text, source: { enum: ["simulator", "provider"] }, eventType: text,
    status: { enum: ["queued", "processing", "completed", "failed"] }, payload: text,
    attempts: { ...nonnegative, maximum: 8 }, availableAt: date, claimedAt: nullableDate, processedAt: nullableDate, error: nullableText, createdAt: date,
  },
);
conversationEvents.indexes.push({ status: 1, availableAt: 1 });

export interface AgentSimulation {
  id: number;
  workspaceId: number;
  agentId: number;
  messages: { role: "user" | "assistant"; content: string; createdAt: Date; requestKey: string }[];
  createdAt: Date;
  updatedAt: Date;
}
export const agentSimulations = workspaceCollection<AgentSimulation>(
  "agent_simulations",
  [],
  () => ({ messages: [], createdAt: new Date(), updatedAt: new Date() }),
  { agentId: id, messages: { bsonType: "array" }, createdAt: date, updatedAt: date },
  [{ target: "conversation_agents", field: "agentId", onDelete: "cascade" }],
);
agentSimulations.indexes.push({ workspaceId: 1, agentId: 1, updatedAt: -1 });

export const conversationCollections = [
  conversationContacts, conversationRecords, conversationMessages, conversationAgents,
  conversationAgentVersions, conversationFlows, conversationEvents, agentSimulations,
  conversationFlowVersions,
];
