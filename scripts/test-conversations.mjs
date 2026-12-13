import "./register-ts.mjs";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { MongoMemoryReplSet } from "mongodb-memory-server";

globalThis.__conversationCookies = new Map();
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier === "next/headers") return {
      shortCircuit: true,
      url: `data:text/javascript,${encodeURIComponent("export async function cookies(){return {get(key){const value=globalThis.__conversationCookies.get(key);return value?{value}:undefined;}};}")}`,
    };
    return nextResolve(specifier, context);
  },
});
const replica = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
process.env.MONGODB_URI = replica.getUri();
process.env.MONGODB_DB = "postif_conversations_test";
process.env.ENCRYPTION_SECRET = "isolated-conversation-test-key-not-for-production";
process.env.PAYPAL_ENVIRONMENT = "sandbox";
process.env.OPENAI_API_KEY = "";
const { db, initializeDatabase, closeDatabase } = await import("../src/db/index.ts");
const { users, workspaces, featureFlags, sessions, workspaceMembers, brands } = await import("../src/db/schema.ts");
const { billingSubscriptions } = await import("../src/db/billing-schema.ts");
const {
  conversationContacts, conversationEvents, conversationMessages, conversationRecords,
  conversationAgents, conversationAgentVersions, conversationFlows, conversationFlowVersions,
} = await import("../src/db/conversations-schema.ts");
const { enqueueNormalizedInboundMessage, processConversationEvents } = await import("../src/lib/conversation-runtime.ts");
const { assertConversationsEnabled } = await import("../src/lib/entitlements.ts");
const { generateConversationAgentReply } = await import("../src/lib/ai-engine.ts");
const { SUBSCRIPTION_PLANS } = await import("../src/lib/plans.ts");
const { hasChannelOptOut, normalizeContactEmail, validateFlowDefinition, simulateFlow } = await import("../src/lib/conversations.ts");
const contactsRoute = await import("../src/app/api/conversations/contacts/route.ts");
const contactRoute = await import("../src/app/api/conversations/contacts/[contactId]/route.ts");
const inboxRoute = await import("../src/app/api/conversations/inbox/[conversationId]/route.ts");
const agentsRoute = await import("../src/app/api/conversations/agents/route.ts");
const flowsRoute = await import("../src/app/api/conversations/flows/route.ts");

const originalFetch = globalThis.fetch;
let providerCalls = 0;
globalThis.fetch = async () => { providerCalls++; throw new Error("No external provider is allowed in this test."); };
try {
  await initializeDatabase();
  const [flag] = await db.find(featureFlags, { key: "conversations_m1" });
  assert.equal(flag.enabled, false, "Conversations must start disabled.");
  await assert.rejects(assertConversationsEnabled(1), /not enabled/i);

  const [user] = await db.insert(users, { email: "conversation-owner@example.test", name: "Owner", passwordHash: "test-only" });
  const [viewer] = await db.insert(users, { email: "conversation-viewer@example.test", name: "Viewer", passwordHash: "test-only" });
  const [workspace] = await db.insert(workspaces, { ownerId: user.id, name: "Conversations", slug: "conversations-test", aiBillingMode: "managed" });
  const [otherWorkspace] = await db.insert(workspaces, { ownerId: user.id, name: "Other", slug: "conversations-other-test", aiBillingMode: "managed" });
  const [eventWorkspace] = await db.insert(workspaces, { ownerId: user.id, name: "Event processing", slug: "conversations-events-test", aiBillingMode: "managed" });
  const [workspaceBrand] = await db.insert(brands, { workspaceId: workspace.id, name: "Workspace brand" });
  const [foreignBrand] = await db.insert(brands, { workspaceId: otherWorkspace.id, name: "Foreign brand" });
  await db.insert(workspaceMembers, { workspaceId: workspace.id, userId: viewer.id, memberName: viewer.name, role: "viewer", status: "active", invitedEmail: viewer.email });
  const limits = { contacts: 1, activeAgents: 1, publishedAutomations: 2, monthlyAutomatedConversations: 20, inboxSeats: 2 };
  for (const workspaceId of [workspace.id, otherWorkspace.id, eventWorkspace.id]) {
    await db.insert(billingSubscriptions, {
      workspaceId, environment: "sandbox", planSlug: "pro_ai", status: "ACTIVE",
      planSnapshot: { ...structuredClone(SUBSCRIPTION_PLANS.pro_ai), conversationLimits: limits },
      paidThrough: new Date(Date.now() + 86400000),
    });
  }
  await db.update(featureFlags, { id: flag.id }, { enabled: true, updatedAt: new Date() });
  assert.deepEqual((await assertConversationsEnabled(workspace.id)).limits, limits);
  const ownerToken = crypto.randomUUID(), viewerToken = crypto.randomUUID(), otherToken = crypto.randomUUID();
  for (const [userId, workspaceId, token] of [[user.id, workspace.id, ownerToken], [viewer.id, workspace.id, viewerToken], [user.id, otherWorkspace.id, otherToken]]) {
    await db.insert(sessions, { userId, activeWorkspaceId: workspaceId, tokenHash: (await import("../src/lib/crypto.ts")).hashToken(token), expiresAt: new Date(Date.now() + 3600000) });
  }
  const setActor = token => globalThis.__conversationCookies.set("postifai_session", token);
  const apiRequest = (path, method, body, headers = {}) => new Request(`https://conversations.example.test${path}`, {
    method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const [subscription] = await db.find(billingSubscriptions, { workspaceId: workspace.id });
  await db.update(billingSubscriptions, { id: subscription.id }, {
    planSnapshot: { ...subscription.planSnapshot, conversationLimits: { ...limits, contacts: 5 } },
  });

  setActor(ownerToken);
  let response = await contactsRoute.POST(apiRequest("/api/conversations/contacts", "POST", {
    firstName: "Ada", lastName: "Example", email: "ada@example.test", phone: "+15550000001", tags: ["lead"], notes: "Requested product information.",
    customFields: { source: "website" }, brandId: workspaceBrand.id,
  }));
  assert.equal(response.status, 201);
  const contact = (await response.json()).contact;
  assert.deepEqual(contact.customFields, { source: "website" });
  response = await contactRoute.PATCH(apiRequest(`/api/conversations/contacts/${contact.id}`, "PATCH", { brandId: foreignBrand.id }), { params: Promise.resolve({ contactId: String(contact.id) }) });
  assert.equal(response.status, 404, "Contacts must not be assigned a brand in another workspace.");
  response = await contactsRoute.POST(apiRequest("/api/conversations/contacts", "POST", {
    firstName: "Duplicate", email: "ADA@example.test",
  }));
  assert.equal(response.status, 409, "Contact duplicate detection must be case-insensitive.");
  setActor(viewerToken);
  response = await contactRoute.PATCH(apiRequest(`/api/conversations/contacts/${contact.id}`, "PATCH", { notes: "Unauthorized edit" }), { params: Promise.resolve({ contactId: String(contact.id) }) });
  assert.equal(response.status, 403, "Viewer roles must not modify contacts.");
  response = await contactsRoute.GET(apiRequest("/api/conversations/contacts", "GET"));
  assert.equal(response.status, 200);
  setActor(ownerToken);
  response = await contactsRoute.POST(apiRequest("/api/conversations/contacts", "POST", {
    firstName: "Second", email: "second@example.test", customFields: { segment: "trial" },
  }));
  assert.equal(response.status, 201);
  const secondContact = (await response.json()).contact;
  response = await contactRoute.POST(apiRequest(`/api/conversations/contacts/${contact.id}`, "POST", {
    action: "consent", type: "opt_out", channel: "whatsapp", source: "support request", details: "Asked us to stop.",
  }), { params: Promise.resolve({ contactId: String(contact.id) }) });
  assert.equal(response.status, 200);
  response = await contactRoute.POST(apiRequest(`/api/conversations/contacts/${secondContact.id}`, "POST", {
    action: "merge", targetContactId: contact.id,
  }), { params: Promise.resolve({ contactId: String(secondContact.id) }) });
  assert.equal(response.status, 200);
  assert.equal((await db.find(conversationContacts, { id: secondContact.id }))[0].mergedIntoContactId, contact.id);
  assert.deepEqual((await db.find(conversationContacts, { id: contact.id }))[0].customFields, { source: "website", segment: "trial" });
  setActor(otherToken);
  response = await contactRoute.GET(apiRequest(`/api/conversations/contacts/${contact.id}`, "GET"), { params: Promise.resolve({ contactId: String(contact.id) }) });
  assert.equal(response.status, 404, "Cross-workspace contact IDs must not disclose records.");

  setActor(ownerToken);
  const [conversation] = await db.insert(conversationRecords, {
    workspaceId: workspace.id, contactId: contact.id, channel: "webchat", status: "open",
    automationState: "active", unreadCount: 2,
  });
  response = await inboxRoute.PATCH(apiRequest(`/api/conversations/inbox/${conversation.id}`, "PATCH", { action: "takeover" }), { params: Promise.resolve({ conversationId: String(conversation.id) }) });
  assert.equal(response.status, 200);
  assert.equal((await db.find(conversationRecords, { id: conversation.id }))[0].automationState, "handed_off");
  response = await inboxRoute.PATCH(apiRequest(`/api/conversations/inbox/${conversation.id}`, "PATCH", { action: "release_takeover" }), { params: Promise.resolve({ conversationId: String(conversation.id) }) });
  assert.equal(response.status, 200);
  response = await inboxRoute.PATCH(apiRequest(`/api/conversations/inbox/${conversation.id}`, "PATCH", { action: "assign", userId: viewer.id }), { params: Promise.resolve({ conversationId: String(conversation.id) }) });
  assert.equal(response.status, 200);
  response = await inboxRoute.PATCH(apiRequest(`/api/conversations/inbox/${conversation.id}`, "PATCH", { action: "status", status: "resolved" }), { params: Promise.resolve({ conversationId: String(conversation.id) }) });
  assert.equal(response.status, 200);
  response = await inboxRoute.PATCH(apiRequest(`/api/conversations/inbox/${conversation.id}`, "PATCH", { action: "status", status: "pending" }), { params: Promise.resolve({ conversationId: String(conversation.id) }) });
  assert.equal(response.status, 409, "Invalid state transitions must be rejected.");
  response = await inboxRoute.POST(apiRequest(`/api/conversations/inbox/${conversation.id}`, "POST", { action: "internal_note", content: "Internal only" }, { "Idempotency-Key": "conversation-note-0001" }), { params: Promise.resolve({ conversationId: String(conversation.id) }) });
  assert.equal(response.status, 201);
  const note = (await response.json()).message;
  response = await inboxRoute.POST(apiRequest(`/api/conversations/inbox/${conversation.id}`, "POST", { action: "internal_note", content: "Internal only" }, { "Idempotency-Key": "conversation-note-0001" }), { params: Promise.resolve({ conversationId: String(conversation.id) }) });
  assert.equal((await response.json()).message.id, note.id, "Idempotent note retries must not duplicate records.");

  setActor(ownerToken);
  response = await agentsRoute.POST(apiRequest("/api/conversations/agents", "POST", {
    action: "save", name: "Support assistant", instructions: "Answer from verified information.", enabled: true,
    behavioralRules: ["Do not invent facts."], allowedChannels: ["webchat"], goals: ["Resolve questions."],
    escalationInstructions: "Escalate account access issues.",
  }));
  assert.equal(response.status, 201);
  const agent = (await response.json()).agent;
  assert.equal(agent.version, 1);
  response = await agentsRoute.POST(apiRequest("/api/conversations/agents", "POST", {
    action: "save", agentId: agent.id, name: "Support assistant", instructions: "Answer from verified information.", enabled: true,
    behavioralRules: ["Do not invent facts."], allowedChannels: ["webchat"], goals: ["Resolve questions."],
    escalationInstructions: "Escalate account access issues.",
  }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).agent.version, 2);
  assert.equal(await db.count(conversationAgentVersions, { workspaceId: workspace.id, agentId: agent.id }), 2);

  const validDefinition = {
    nodes: [{ id: "trigger", type: "trigger", config: {} }, { id: "end", type: "end", config: {} }],
    edges: [{ from: "trigger", to: "end" }],
  };
  response = await flowsRoute.POST(apiRequest("/api/conversations/flows", "POST", {
    action: "save", name: "Greeting", status: "published", definition: validDefinition,
  }));
  assert.equal(response.status, 201);
  const savedFlow = (await response.json()).flow;
  assert.equal(savedFlow.version, 1);
  assert.equal(await db.count(conversationFlowVersions, { workspaceId: workspace.id, flowId: savedFlow.id }), 1);
  response = await flowsRoute.POST(apiRequest("/api/conversations/flows", "POST", { action: "archive", flowId: savedFlow.id }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).flow.version, 1, "Archiving must not increment the version without creating a matching version record.");
  assert.equal(await db.count(conversationFlowVersions, { workspaceId: workspace.id, flowId: savedFlow.id }), 1);
  response = await flowsRoute.POST(apiRequest("/api/conversations/flows", "POST", {
    action: "simulate", flowId: savedFlow.id, message: "hello",
  }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).result.trace.at(-1).type, "end");
  response = await flowsRoute.POST(apiRequest("/api/conversations/flows", "POST", {
    action: "save", name: "Invalid cycle", status: "draft",
    definition: { nodes: validDefinition.nodes, edges: [{ from: "trigger", to: "end" }, { from: "end", to: "trigger" }] },
  }));
  assert.equal(response.status, 400, "Flow APIs must reject cyclic graphs.");

  const baseEvent = {
    channel: "whatsapp", businessAccountId: "business-1", externalContactId: "contact-1",
    externalMessageId: "message-1", displayName: "Example Contact", email: "Person@Example.test",
    text: "Private inbound text for the isolated test", receivedAt: new Date().toISOString(),
  };
  const enqueued = await Promise.all([
    enqueueNormalizedInboundMessage(eventWorkspace.id, baseEvent),
    enqueueNormalizedInboundMessage(eventWorkspace.id, baseEvent),
  ]);
  assert.equal(enqueued.filter(result => !result.duplicate).length, 1, "Concurrent provider-event retries must deduplicate.");
  assert.equal(enqueued.filter(result => result.duplicate).length, 1);
  const event = (await db.find(conversationEvents, { workspaceId: eventWorkspace.id }))[0];
  assert.doesNotMatch(event.payload, /Private inbound text|Person@Example/i, "Durable event payloads must be encrypted.");

  const secondEvent = await enqueueNormalizedInboundMessage(otherWorkspace.id, {
    ...baseEvent, businessAccountId: "business-2", externalContactId: "contact-2", externalMessageId: "message-2",
  });
  assert.equal(secondEvent.duplicate, false);
  const processed = await processConversationEvents({ deadline: Date.now() + 10000, limit: 10 });
  assert.equal(processed.processed, 2);
  assert.equal(processed.failed, 0);
  assert.equal((await processConversationEvents({ deadline: Date.now() + 10000, limit: 10 })).processed, 0);

  const workspaceContacts = await db.find(conversationContacts, { workspaceId: eventWorkspace.id });
  const workspaceMessages = await db.find(conversationMessages, { workspaceId: eventWorkspace.id });
  const workspaceConversations = await db.find(conversationRecords, { workspaceId: eventWorkspace.id });
  assert.equal(workspaceContacts.length, 1);
  assert.equal(workspaceContacts[0].email, "person@example.test");
  assert.deepEqual(workspaceContacts[0].consentHistory, [], "Inbound events must not imply marketing consent.");
  assert.equal(workspaceMessages.length, 1);
  assert.equal(workspaceConversations.length, 1);
  assert.equal(workspaceConversations[0].automationState, "disabled", "Inbound processing must not invoke automation.");
  assert.equal(workspaceConversations[0].unreadCount, 1);
  assert.equal((await db.find(conversationMessages, { workspaceId: eventWorkspace.id, id: (await db.find(conversationMessages, { workspaceId: otherWorkspace.id }))[0].id })).length, 0,
    "Workspace-scoped lookups must not expose another tenant's message.");

  const overLimit = await enqueueNormalizedInboundMessage(eventWorkspace.id, {
    ...baseEvent, externalContactId: "contact-2", externalMessageId: "message-3",
  });
  assert.equal(overLimit.duplicate, false);
  const failed = await processConversationEvents({ deadline: Date.now() + 10000, limit: 10 });
  assert.equal(failed.failed, 1, "Contact quota exhaustion must terminate, not retry forever.");
  assert.equal(failed.actionNeeded, 1, "A workspace quota is the customer's to resolve, not a platform failure.");
  assert.equal((await db.find(conversationEvents, { dedupeKey: overLimit.event.dedupeKey }))[0].status, "failed");
  assert.equal(await db.count(conversationMessages, { workspaceId: eventWorkspace.id }), 1);

  const balanceBefore = (await db.find(workspaces, { id: workspace.id }))[0].aiCreditsBalance;
  await assert.rejects(generateConversationAgentReply({
    requestKey: "sandbox-no-credentials-001", workspaceId: workspace.id, userId: user.id,
    agentName: "Sandbox", instructions: "Be helpful.", behavioralRules: [], goals: [],
    escalationInstructions: "", messages: [{ role: "user", content: "Test" }],
  }), /Managed OpenAI is not configured/i);
  assert.equal(await db.count((await import("../src/db/worker-schema.ts")).aiRequests, { workspaceId: workspace.id, operation: "conversation_agent_test" }), 0);
  assert.equal((await db.find(workspaces, { id: workspace.id }))[0].aiCreditsBalance, balanceBefore);
  assert.equal(providerCalls, 0, "No external AI request may occur without configured credentials.");

  assert.equal(normalizeContactEmail(" Person@Example.test "), "person@example.test");
  assert.equal(hasChannelOptOut([
    { type: "opt_out", channel: "whatsapp", recordedAt: new Date("2024-01-01") },
    { type: "opt_in", channel: "whatsapp", recordedAt: new Date("2024-02-01") },
  ], "whatsapp"), false);
  assert.equal(hasChannelOptOut([
    { type: "opt_in", channel: null, recordedAt: new Date("2024-01-01") },
    { type: "withdrawn", channel: "instagram", recordedAt: new Date("2024-02-01") },
  ], "instagram"), true);

  const flow = {
    nodes: [
      { id: "trigger", type: "trigger", config: {} },
      { id: "condition", type: "condition", config: { field: "message", value: "help" } },
      { id: "yes", type: "send_message", config: { text: "Would show help." } },
      { id: "no", type: "end", config: {} },
      { id: "end", type: "end", config: {} },
    ],
    edges: [
      { from: "trigger", to: "condition" },
      { from: "condition", to: "yes", label: "true" },
      { from: "condition", to: "no", label: "false" },
      { from: "yes", to: "end" },
    ],
  };
  assert.equal(validateFlowDefinition(flow).valid, true);
  const trace = simulateFlow({ ...flow, message: "help" });
  assert.equal(trace.trace.at(-1).type, "end");
  assert.match(trace.trace.find(step => step.nodeId === "yes").result, /Would send/);
  assert.equal(validateFlowDefinition({ ...flow, edges: [...flow.edges, { from: "end", to: "trigger" }] }).valid, false, "Cycles must be rejected.");
  assert.equal(providerCalls, 0, "Flow simulation must not call external providers.");
  console.log("Conversations checks passed: default-off feature gate, workspace isolation, encrypted/deduplicated inbound events, bounded event retries, consent provenance, AI billing safeguards, and cycle-safe simulation.");
} finally {
  globalThis.fetch = originalFetch;
  await closeDatabase();
  await replica.stop();
}
