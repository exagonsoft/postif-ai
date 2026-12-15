// The AI Marketing Agent's on-demand weekly plan through the real route and a real MongoDB, with OpenAI answered
// offline: plans without planning are refused, the plan is written in the brand's language and learns from the real
// results of recent posts, a retry replays the same request, and generated posts write hashtags in the post language.
import "./register-ts.mjs";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

if (process.env.MONGO_TEST_DATABASE !== "true") throw new Error("Run through the isolated MongoDB test runner.");
process.env.OPENAI_API_KEY = "test-managed-key";

const stub = source => `data:text/javascript,${encodeURIComponent(source)}`;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "next/server") return next("next/server.js", context);
    if (context.parentURL?.includes("/src/app/api/agent/route.ts")) {
      if (specifier === "@/lib/auth") return { shortCircuit: true, url: stub(`export async function getAuthContext(){return globalThis.agentTestAuth;}`) };
    }
    return next(specifier, context);
  },
});

const { db, closeDatabase } = await import("../src/db/index.ts");
const { users, workspaces, workspaceMembers, brands, posts, agentConfigurations } = await import("../src/db/schema.ts");
const { postMetrics } = await import("../src/db/post-metrics-schema.ts");
const { billingSubscriptions } = await import("../src/db/billing-schema.ts");
const { getPlanDefinition, AI_OPERATION_COSTS } = await import("../src/lib/plans.ts");
const { POST: agent } = await import("../src/app/api/agent/route.ts");
const { generateMultiPlatformPosts } = await import("../src/lib/ai-engine.ts");

const calls = [];
globalThis.fetch = async (url, init = {}) => {
  if (!String(url).startsWith("https://api.openai.com/")) throw new Error(`Unexpected request ${url}`);
  const body = JSON.parse(init.body);
  const system = body.messages[0].content, user = JSON.parse(body.messages[1].content);
  calls.push({ system, user });
  const content = system.includes("weekly content plan")
    ? { weeklyPlan: [{ day: "Monday", platform: "linkedin", pillar: "Producto", concept: "Detrás de escena del estudio", status: "planned" }] }
    : { baseContent: "Texto", variants: { instagram: { content: "Texto", hashtags: ["#Cafe"], cta: "Ven", formatLabel: "Publicación", characterCount: 5 } } };
  return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(content) } }], usage: { prompt_tokens: 900, completion_tokens: 200, total_tokens: 1100 } });
};

const stamp = Date.now();
let sequence = 0;
async function tenant(label, plan) {
  const [owner] = await db.insert(users, { email: `${label}-${stamp}@example.test`, name: label, passwordHash: "test" });
  const [workspace] = await db.insert(workspaces, { name: `${label} workspace`, slug: `${label}-${stamp}`, ownerId: owner.id });
  await db.update(workspaces, { id: workspace.id }, { aiCreditsBalance: 200, aiBillingMode: "managed" });
  await db.insert(billingSubscriptions, { workspaceId: workspace.id, environment: "sandbox", planSnapshot: getPlanDefinition(plan), paidThrough: new Date(Date.now() + 86400000), status: "ACTIVE" });
  await db.insert(workspaceMembers, { workspaceId: workspace.id, userId: owner.id, role: "owner", invitedEmail: owner.email, memberName: label });
  const [brand] = await db.insert(brands, { workspaceId: workspace.id, name: `${label} brand`, industry: "Coffee", productsServices: "Office plans", tone: "Friendly & Conversational" });
  await db.insert(agentConfigurations, { workspaceId: workspace.id, brandId: brand.id, allowedPlatforms: ["linkedin", "instagram"], objectives: ["Awareness"] });
  const rows = await db.find(brands, { workspaceId: workspace.id });
  globalThis.agentTestAuth = { user: owner, workspace: (await db.find(workspaces, { id: workspace.id }))[0], memberRole: "owner", brands: rows, activeBrand: rows[0] };
  return { owner, workspace, brand };
}
async function published(t, title, platform, metrics, daysAgo) {
  const [post] = await db.insert(posts, { workspaceId: t.workspace.id, brandId: t.brand.id, title, topic: title, baseContent: "c", status: "published", idempotencyKey: `agent-${stamp}-${++sequence}` });
  await db.insert(postMetrics, { jobId: 900000 + sequence, workspaceId: t.workspace.id, postId: post.id, platform, publishedAt: new Date(Date.now() - daysAgo * 86400000), status: "done", metrics, history: [] });
}
const plan = async requestKey => {
  const response = await agent(new Request("https://app.example.test/api/agent", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "generate_plan", requestKey }) }));
  return { status: response.status, body: await response.json() };
};
const balance = async t => (await db.find(workspaces, { id: t.workspace.id }))[0].aiCreditsBalance;

try {
  // Starter plans do not include planning: refused before any AI call or charge.
  const starter = await tenant("starter", "starter_ai");
  const refused = await plan("starter-request-0001");
  assert.equal(refused.status, 403);
  assert.match(refused.body.error, /does not include planning/);
  assert.equal(calls.length, 0);
  assert.equal(await balance(starter), 200);

  // A new workspace has no authorized channels yet: a clear refusal, no AI call and no charge.
  const empty = await tenant("empty", "agency");
  await db.update(agentConfigurations, { workspaceId: empty.workspace.id }, { allowedPlatforms: [] });
  const noChannels = await plan("empty-request-0001");
  assert.equal(noChannels.status, 409);
  assert.match(noChannels.body.error, /Choose at least one authorized channel/);
  assert.equal(calls.length, 0);
  assert.equal(await balance(empty), 200);
  const update = await agent(new Request("https://app.example.test/api/agent", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "update_config", mode: "manual", allowedPlatforms: [] }) }));
  assert.equal(update.status, 400);
  assert.equal((await update.json()).error, "Choose at least one authorized channel.");

  // A Spanish brand on Pro with measured posts: the plan is asked in Spanish and with what performed.
  const pro = await tenant("pro", "pro_ai");
  await db.update(brands, { id: pro.brand.id }, { intelligence: { language: "es" } });
  globalThis.agentTestAuth.activeBrand = (await db.find(brands, { id: pro.brand.id }))[0];
  await published(pro, "Detrás de escena", "linkedin", { likes: 90, comments: 10, impressions: 1000 }, 3);
  await published(pro, "Consejo rápido", "linkedin", { likes: 5, impressions: 1000 }, 5);
  await published(pro, "Oferta de invierno", "instagram", { likes: 40, reach: 800 }, 8);
  await published(pro, "Hace mucho", "linkedin", { likes: 500, impressions: 1000 }, 90);
  const first = await plan("pro-request-0001");
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(calls.length, 1);
  const sent = calls[0].user;
  assert.equal(sent.language, "Spanish");
  assert.equal(sent.performance.posts, 3, "Only the last 60 days count");
  assert.equal(sent.performance.best[0].concept, "Detrás de escena");
  assert.match(calls[0].system, /Lean towards the platforms, formats/);
  assert.equal(await balance(pro), 200 - AI_OPERATION_COSTS.agent_strategy.credits);

  // A retry of the same request replays it: no second AI call and no second charge.
  const retry = await plan("pro-request-0001");
  assert.equal(retry.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(await balance(pro), 200 - AI_OPERATION_COSTS.agent_strategy.credits);

  // If the metrics changed before the retry, it is a new request instead of a conflicting replay.
  await published(pro, "Nuevo resultado", "instagram", { likes: 70, reach: 700 }, 1);
  const changed = await plan("pro-request-0001");
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.equal(calls.length, 2);
  assert.equal(calls[1].user.performance.posts, 4);

  // Generated posts write their hashtags in the post language, even from keywords in another language.
  await generateMultiPlatformPosts({ workspaceId: pro.workspace.id, brandName: "Pro brand", topic: "Café", prompt: "Invierno", objective: "Awareness",
    audience: "Oficinas", platforms: ["instagram"], tone: "Friendly", language: "Spanish", contentType: "post", length: "short", keywords: "#CoffeeLovers, #OfficeLife", cta: "" });
  assert.match(calls.at(-1).system, /Write content, hashtags, cta and formatLabel in the language given in language/);
  assert.equal(calls.at(-1).user.language, "Spanish");
  console.log("Agent plan checks passed: planning entitlement, brand language, real post results, replay and changed-metrics retry, post language for hashtags.");
} finally {
  await closeDatabase();
}
