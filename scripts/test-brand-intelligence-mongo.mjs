// Brand intelligence through the real routes and a real MongoDB, with OpenAI answered offline: the AI stages,
// grounding, credits and limits, retries, section regeneration, saving, tenant isolation and use by generation.
import "./register-ts.mjs";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

if (process.env.MONGO_TEST_DATABASE !== "true") throw new Error("Run through the isolated MongoDB test runner.");
process.env.OPENAI_API_KEY = "test-managed-key";

const stub = name => `data:text/javascript,${encodeURIComponent(name)}`;
const routes = ["/src/app/api/onboarding/route.ts", "/src/app/api/brand-intelligence/route.ts", "/src/app/api/ai/generate/route.ts"];
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "next/server") return next("next/server.js", context);
    if (routes.some(route => context.parentURL?.includes(route))) {
      if (specifier === "@/lib/auth") return { shortCircuit: true, url: stub(`export const SESSION_COOKIE_NAME="postif_session"; export async function getAuthContext(){return globalThis.brandTestAuth;}`) };
      if (specifier === "@/i18n/server") return { shortCircuit: true, url: stub(`export async function getRequestLocale(){return globalThis.brandTestLocale || "en";}`) };
      if (specifier === "next/headers") return { shortCircuit: true, url: stub(`export async function cookies(){return {get(){return undefined;},set(){},delete(){}};}`) };
    }
    return next(specifier, context);
  },
});

const { db, closeDatabase } = await import("../src/db/index.ts");
const { users, workspaces, workspaceMembers, brands, auditLogs } = await import("../src/db/schema.ts");
const { aiRequests } = await import("../src/db/worker-schema.ts");
const { billingSubscriptions } = await import("../src/db/billing-schema.ts");
const { getPlanDefinition } = await import("../src/lib/plans.ts");
const { POST: onboarding } = await import("../src/app/api/onboarding/route.ts");
const { POST: brandRoute } = await import("../src/app/api/brand-intelligence/route.ts");
const { POST: generate } = await import("../src/app/api/ai/generate/route.ts");
const { AI_OPERATION_COSTS } = await import("../src/lib/plans.ts");
const bi = await import("../src/lib/brand-intelligence.ts");
// The analysis is two parallel calls (identity, audience and voice; offerings).
const ANALYSIS_CREDITS = 2 * AI_OPERATION_COSTS.brand_analysis.credits;

// ---- Offline OpenAI. Each answer is chosen from what the stage sends; every call is recorded.
const calls = [];
let mode = "ok";
let answers = {};
globalThis.fetch = async (url, init = {}) => {
  if (!String(url).startsWith("https://api.openai.com/")) throw new Error(`Unexpected request ${url}`);
  const body = JSON.parse(init.body);
  const system = body.messages[0].content, user = JSON.parse(body.messages[1].content);
  const stage = "goals" in user ? "strategy" : "currentProfile" in user ? "section" : "analysis";
  calls.push({ stage, system, user });
  if (mode === "offerings_fail" && stage === "analysis" && !system.includes('"identity"')) return new Response("rate limited", { status: 429 });
  if (mode === "provider_rejected") return new Response("rate limited", { status: 429 });
  if (mode === "provider_down") return new Response("upstream unavailable", { status: 503 });
  if (mode === "not_json") return Response.json({ choices: [{ finish_reason: "stop", message: { content: "Sorry, here is your profile: ..." } }], usage: { total_tokens: 50 } });
  const content = answers[stage] ? answers[stage](user) : {};
  return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(content) } }], usage: { prompt_tokens: 3000, completion_tokens: 900, total_tokens: 3900 } });
};

const stamp = Date.now();
async function tenant(label, credits = 200) {
  const [owner] = await db.insert(users, { email: `${label}-${stamp}@example.test`, name: label, passwordHash: "test" });
  const [workspace] = await db.insert(workspaces, { name: `${label} workspace`, slug: `${label}-${stamp}`, ownerId: owner.id });
  await db.update(workspaces, { id: workspace.id }, { aiCreditsBalance: credits, aiBillingMode: "managed" });
  // A paid plan with Managed AI, so credits are really charged.
  await db.insert(billingSubscriptions, { workspaceId: workspace.id, environment: "sandbox", planSnapshot: getPlanDefinition("starter_ai"), paidThrough: new Date(Date.now() + 86400000), status: "ACTIVE" });
  await db.insert(workspaceMembers, { workspaceId: workspace.id, userId: owner.id, role: "owner", invitedEmail: owner.email, memberName: label });
  const [brand] = await db.insert(brands, { workspaceId: workspace.id, name: `${label} brand`, industry: "Coffee", productsServices: "Office plans", tone: "Friendly & Conversational" });
  return { owner, workspace, brand };
}
async function as(t, role = "owner") {
  const [workspace] = await db.find(workspaces, { id: t.workspace.id });
  const brandRows = await db.find(brands, { workspaceId: t.workspace.id });
  globalThis.brandTestAuth = { user: t.owner, workspace, memberRole: role, brands: brandRows, activeBrand: brandRows[0] };
}
let keys = 0;
const call = async (handler, path, body, key = `brand-test-${stamp}-${++keys}`) => {
  const response = await handler(new Request(`https://app.example.test${path}`, { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(body) }));
  return { status: response.status, body: await response.json() };
};
const credits = async t => (await db.find(workspaces, { id: t.workspace.id }))[0].aiCreditsBalance;

const website = { url: "https://northwind.example/", languages: ["en"], ctas: ["Book a call"], socialLinks: ["https://github.com/northwind"], pages: [
  { url: "https://northwind.example/", kind: "home", title: "Northwind Studio", description: "Games and software", headings: ["We build games and business software"],
    text: "Northwind Studio builds games and custom software. Kitchen Rivals is our cooking party game, now in beta. We also build web platforms for clients." },
  { url: "https://northwind.example/case-studies/flexsport", kind: "portfolio", title: "FlexSport", description: "", headings: ["FlexSport"],
    text: "FlexSport is a sports booking platform we designed and built for a gym chain." },
] };
const analysis = {
  identity: { summary: { value: "Northwind Studio builds games and custom software.", source: "website" }, primaryIndustry: { value: "Software development", source: "website" },
    secondaryIndustries: ["Video games", "Web development"], businessModel: { value: "Client services and own products", source: "inferred" }, differentiators: [{ value: "Award-winning team", source: "website" }] },
  offerings: [
    { name: "Kitchen Rivals", description: "Cooking party game", category: "Game", status: "beta", source: "website", url: "https://northwind.example/kitchen-rivals", sourceUrls: ["https://northwind.example/"] },
    { name: "Custom software", description: "Web platforms for clients", category: "Service", source: "website", sourceUrls: ["https://elsewhere.example/"] },
    { name: "FlexSport", description: "Sports booking platform", category: "Case study", source: "website" },
    { name: "Northwind AI Cloud", description: "An AI platform", source: "website" },
    { name: "Partnership with Microsoft", description: "Strategic partner", source: "website" },
  ],
  audience: { primary: { value: "Companies that need custom platforms, and players", source: "inferred" }, markets: [{ value: "United Kingdom", source: "website" }] },
  voice: { tone: "Innovative & Visionario", personality: ["Curious", "Precise"], avoid: ["cheap"] },
};
const strategy = { strategy: { objectives: ["lead generation", "Brand Awareness", "Moonshots"], summary: "Show the craft behind each build.",
  pillars: [{ name: "Behind the build", why: "Shows how the team works" }, { name: "Game updates", why: "Kitchen Rivals beta news" }], topics: ["How FlexSport was built"],
  channels: [{ platform: "LinkedIn", why: "Clients" }, { platform: "Twitter", why: "Players" }, { platform: "Orkut", why: "no" }],
  formats: [{ platform: "linkedin", formats: ["Case study carousel"] }], hashtags: ["gamedev", "#Custom Software"], frequency: "3 posts per week",
  distribution: [{ label: "Behind the build", perWeek: 2 }, { label: "Game updates", perWeek: 1 }], campaigns: [{ name: "Beta launch", idea: "Invite players" }] } };

const a = await tenant("alpha");
const b = await tenant("beta");
try {
  // 1. Website reading is free, refuses internal addresses, and never calls the AI.
  await as(a);
  const unsafe = await call(onboarding, "/api/onboarding", { action: "read_website", workspaceId: a.workspace.id, websiteUrl: "http://169.254.169.254/latest" });
  assert.equal(unsafe.status, 200);
  assert.equal(unsafe.body.website, null);
  assert.equal(calls.length, 0);
  assert.equal(await credits(a), 200);

  // 2. Analysis: grounded in the pages read, written in the app language, charged once.
  answers = { analysis: () => analysis, strategy: () => strategy, section: () => ({ voice: { tone: "Bold & Provocative", personality: ["Daring"] } }) };
  globalThis.brandTestLocale = "es";
  const analysed = await call(onboarding, "/api/onboarding", { action: "analyze", workspaceId: a.workspace.id, brandName: "Northwind", websiteUrl: "northwind.example", notes: "", website });
  assert.equal(analysed.status, 200, JSON.stringify(analysed.body));
  const profile = analysed.body.profile;
  assert.match(calls[0].system, /Spanish/, "the profile is written in the customer's language");
  assert.match(calls[0].system, /never invent/i);
  assert.equal(calls.length, 2, "the analysis runs as two parallel calls");
  assert.ok(calls.every(item => item.user.website.pages.length === 2), "the pages read are what the model sees");
  assert.deepEqual(analysed.body.failedSections, []);
  assert.deepEqual(profile.offerings.map(item => [item.name, item.source]), [["Kitchen Rivals", "website"], ["Custom software", "website"], ["FlexSport", "website"]],
    "invented products and partnerships never reach the customer");
  assert.equal(profile.offerings[0].status, "beta");
  assert.deepEqual(profile.offerings[1].sourceUrls, [], "source links must be pages that were read");
  assert.deepEqual(profile.identity.secondaryIndustries, ["Video games", "Web development"], "more than one industry is kept");
  assert.equal(profile.voice.tone, "Innovative & Visionary", "a translated tone maps back to the supported option");
  assert.deepEqual(profile.identity.differentiators, [{ value: "Award-winning team", source: "inferred" }], "a claim the pages do not make is not shown as a website fact");
  assert.deepEqual(profile.audience.markets, [{ value: "United Kingdom", source: "inferred" }]);
  assert.equal(profile.evidence.websiteRead, true);
  assert.equal(profile.language, "es");
  assert.equal(await credits(a), 200 - ANALYSIS_CREDITS);

  // 3. Strategy from the analysed profile.
  const built = await call(onboarding, "/api/onboarding", { action: "strategy", workspaceId: a.workspace.id, brandName: "Northwind", profile, platforms: [] });
  assert.equal(built.status, 200, JSON.stringify(built.body));
  assert.deepEqual(built.body.strategy.objectives, ["Lead generation", "Brand awareness"]);
  assert.deepEqual(built.body.strategy.channels.map(item => item.platform), ["linkedin", "x"]);
  assert.deepEqual(built.body.strategy.hashtags, ["#gamedev", "#CustomSoftware"]);
  assert.equal(calls[2].user.profile.offerings.length, 3, "the strategy is built from the grounded profile");
  assert.equal(await credits(a), 200 - ANALYSIS_CREDITS - AI_OPERATION_COSTS.brand_strategy.credits);

  // 4. Regenerating one section changes only that section and keeps the customer's edits.
  const edited = { ...profile, strategy: built.body.strategy, identity: { ...profile.identity, summary: { value: "Our own words.", source: "user" } },
    offerings: [...profile.offerings, { ...profile.offerings[0], id: "secret", name: "Secret prototype", source: "user" }], edited: ["identity", "offerings"] };
  const before = await credits(a);
  const regenerated = await call(onboarding, "/api/onboarding", { action: "regenerate", section: "voice", workspaceId: a.workspace.id, brandName: "Northwind", websiteUrl: website.url, notes: "", website, profile: edited, platforms: [] });
  assert.equal(regenerated.status, 200, JSON.stringify(regenerated.body));
  assert.equal(regenerated.body.profile.voice.tone, "Bold & Provocative");
  assert.equal(regenerated.body.profile.identity.summary.value, "Our own words.");
  assert.ok(regenerated.body.profile.offerings.some(item => item.name === "Secret prototype"));
  assert.deepEqual(regenerated.body.profile.edited, ["identity", "offerings"]);
  assert.equal(calls.at(-1).user.currentProfile.identity.summary.value, "Our own words.", "the model sees the current, edited profile");
  assert.equal(await credits(a), before - AI_OPERATION_COSTS.brand_section.credits);

  // 5. A re-analysis keeps edited sections and the customer's own offerings.
  const again = await call(onboarding, "/api/onboarding", { action: "analyze", workspaceId: a.workspace.id, brandName: "Northwind", websiteUrl: website.url, notes: "", website, previous: regenerated.body.profile });
  assert.equal(again.body.profile.identity.summary.value, "Our own words.");
  assert.ok(again.body.profile.offerings.some(item => item.name === "Secret prototype"));

  // 5b. When one part of the analysis fails, the other part is delivered, only it is charged, and the failed
  // section keeps its previous content.
  mode = "offerings_fail";
  const creditsPartial = await credits(a);
  const partial = await call(onboarding, "/api/onboarding", { action: "analyze", workspaceId: a.workspace.id, brandName: "Northwind", websiteUrl: website.url, notes: "", website, previous: again.body.profile });
  mode = "ok";
  assert.equal(partial.status, 200, JSON.stringify(partial.body));
  assert.deepEqual(partial.body.failedSections, ["offerings"]);
  assert.deepEqual(partial.body.profile.offerings, again.body.profile.offerings);
  assert.equal(partial.body.profile.identity.summary.value, "Our own words.");
  assert.equal(await credits(a), creditsPartial - AI_OPERATION_COSTS.brand_analysis.credits, "the failed part is refunded");

  // 6. Idempotency: a repeated request is not paid twice; reusing its key for different content is refused.
  const callsBefore = calls.length, creditsBefore = await credits(a);
  const fixedKey = `brand-test-${stamp}-fixed`;
  const once = await call(onboarding, "/api/onboarding", { action: "strategy", workspaceId: a.workspace.id, brandName: "Northwind", profile, platforms: [] }, fixedKey);
  const twice = await call(onboarding, "/api/onboarding", { action: "strategy", workspaceId: a.workspace.id, brandName: "Northwind", profile, platforms: [] }, fixedKey);
  assert.deepEqual(twice.body.strategy, once.body.strategy);
  assert.equal(calls.length, callsBefore + 1);
  assert.equal(await credits(a), creditsBefore - AI_OPERATION_COSTS.brand_strategy.credits);
  const reused = await call(onboarding, "/api/onboarding", { action: "strategy", workspaceId: a.workspace.id, brandName: "Other", profile, platforms: [] }, fixedKey);
  assert.equal(reused.status, 409);
  assert.equal(reused.body.code, "AI_REQUEST_KEY_REUSED");

  // 7. Failures: a request the provider refused is refunded and safe to retry; one that may have been processed
  // (5xx, unreadable answer) is reported without showing anything, and not charged twice.
  mode = "provider_rejected";
  const down = await call(onboarding, "/api/onboarding", { action: "analyze", workspaceId: a.workspace.id, brandName: "Northwind", websiteUrl: "", notes: "x", website: null });
  assert.equal(down.status, 502);
  assert.equal(down.body.code, "AI_REQUEST_FAILED");
  assert.equal(down.body.safeToRetry, true);
  assert.equal(await credits(a), creditsBefore - AI_OPERATION_COSTS.brand_strategy.credits, "a refused request costs nothing");
  mode = "provider_down";
  const uncertain = await call(onboarding, "/api/onboarding", { action: "analyze", workspaceId: a.workspace.id, brandName: "Northwind", websiteUrl: "", notes: "z", website: null });
  assert.equal(uncertain.body.code, "AI_REQUEST_UNCERTAIN");
  assert.equal(uncertain.body.safeToRetry, false);
  assert.equal(uncertain.body.profile, undefined);
  mode = "not_json";
  const garbled = await call(onboarding, "/api/onboarding", { action: "analyze", workspaceId: a.workspace.id, brandName: "Northwind", websiteUrl: "", notes: "y", website: null });
  assert.ok(garbled.status >= 400 && typeof garbled.body.error === "string", JSON.stringify(garbled.body));
  assert.equal(garbled.body.profile, undefined);
  mode = "ok";

  // 8. No website: nothing claims to come from one, and the customer's words carry the offerings.
  answers.analysis = () => ({ ...analysis, offerings: [{ name: "Sports physiotherapy", source: "website" }, { name: "Clinic franchise", source: "website" }] });
  const individual = await call(onboarding, "/api/onboarding", { action: "analyze", workspaceId: a.workspace.id, brandName: "Ana Ruiz", websiteUrl: "", notes: "I offer sports physiotherapy in Porto", website: null });
  assert.equal(individual.status, 200);
  assert.deepEqual(individual.body.profile.offerings.map(item => [item.name, item.source]), [["Sports physiotherapy", "user"]]);
  assert.equal(individual.body.profile.identity.summary.source, "inferred");
  assert.deepEqual(individual.body.profile.identity.differentiators.map(item => item.source), ["inferred"]);
  answers.analysis = () => analysis;

  // 9. Without AI access the client is told to continue by hand.
  const broke = await tenant("broke", 0);
  await as(broke);
  const unavailable = await call(onboarding, "/api/onboarding", { action: "analyze", workspaceId: broke.workspace.id, brandName: "Broke", websiteUrl: "", notes: "", website: null });
  assert.equal(unavailable.body.code, "AI_UNAVAILABLE", JSON.stringify(unavailable.body));

  // 10. Discovery needs the owner, the active workspace, and a bounded website payload.
  await as(a, "editor");
  assert.equal((await call(onboarding, "/api/onboarding", { action: "analyze", workspaceId: a.workspace.id, brandName: "N", website: null })).status, 403);
  await as(a);
  assert.equal((await call(onboarding, "/api/onboarding", { action: "analyze", workspaceId: b.workspace.id, brandName: "N", website: null })).status, 409);
  const huge = { ...website, pages: Array.from({ length: 6 }, (_, i) => ({ ...website.pages[0], url: `https://northwind.example/${i}`, text: "x".repeat(4000) })) };
  assert.equal((await call(onboarding, "/api/onboarding", { action: "analyze", workspaceId: a.workspace.id, brandName: "N", website: huge })).status, 400);

  // 11. Completing onboarding stores the reviewed profile and the flat fields older features read.
  const final = { ...again.body.profile, strategy: built.body.strategy };
  const complete = await call(onboarding, "/api/onboarding", { action: "complete", workspaceId: a.workspace.id, workspaceName: "Northwind", brandName: "Northwind", websiteUrl: website.url,
    ...bi.legacyBrandFields(final), intelligence: final, platforms: [], aiBillingMode: "managed", planSlug: "free" });
  assert.equal(complete.status, 200, JSON.stringify(complete.body));
  const [stored] = await db.find(brands, { workspaceId: a.workspace.id, name: "Northwind" });
  assert.ok(stored, "the brand is saved");
  assert.equal(stored.intelligence.offerings.length, 4);
  assert.match(stored.productsServices, /Kitchen Rivals: Cooking party game/);
  assert.equal(stored.industry, "Software development");
  assert.deepEqual(stored.marketingGoals, ["Lead generation", "Brand awareness"]);
  assert.ok(stored.intelligenceUpdatedAt instanceof Date);
  assert.equal((await call(onboarding, "/api/onboarding", { action: "complete", workspaceId: a.workspace.id, brandName: "Big", intelligence: { blob: "x".repeat(130000) } })).status, 400);

  // 12. The brand page: owners and admins edit their own brands only.
  await as(a);
  const own = stored.id;
  const changed = { ...stored.intelligence, offerings: [...stored.intelligence.offerings, { ...stored.intelligence.offerings[0], id: "mobile", name: "Mobile ports", source: "user" }], edited: ["offerings"] };
  const saved = await call(brandRoute, "/api/brand-intelligence", { action: "save", brandId: own, intelligence: changed });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const [afterSave] = await db.find(brands, { id: own });
  assert.ok(afterSave.intelligence.offerings.some(item => item.name === "Mobile ports"));
  assert.match(afterSave.productsServices, /Mobile ports/);
  assert.equal((await db.find(auditLogs, { workspaceId: a.workspace.id, action: "brand.intelligence_updated" })).length, 1);
  await as(a, "admin");
  assert.equal((await call(brandRoute, "/api/brand-intelligence", { action: "save", brandId: own, intelligence: changed })).status, 200);
  await as(a, "editor");
  assert.equal((await call(brandRoute, "/api/brand-intelligence", { action: "save", brandId: own, intelligence: changed })).status, 403);
  // Renaming: the brand page is where a brand gets a new name after onboarding; it is audited, and blank is refused.
  await as(a);
  const renamed = await call(brandRoute, "/api/brand-intelligence", { action: "save", brandId: own, intelligence: changed, name: "  Northwind Games  " });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
  assert.equal(renamed.body.name, "Northwind Games");
  assert.equal((await db.find(brands, { id: own }))[0].name, "Northwind Games");
  const renameAudit = (await db.find(auditLogs, { workspaceId: a.workspace.id, action: "brand.intelligence_updated" })).at(-1);
  assert.equal(renameAudit.metadata.renamedTo, "Northwind Games");
  assert.ok(renameAudit.metadata.renamedFrom);
  assert.equal((await call(brandRoute, "/api/brand-intelligence", { action: "save", brandId: own, intelligence: changed, name: "   " })).status, 400);
  assert.equal((await call(brandRoute, "/api/brand-intelligence", { action: "save", brandId: own, intelligence: changed, name: "x".repeat(121) })).status, 400);
  assert.equal((await db.find(brands, { id: own }))[0].name, "Northwind Games", "A refused rename keeps the name");
  await as(a, "editor");
  assert.equal((await call(brandRoute, "/api/brand-intelligence", { action: "save", brandId: own, intelligence: changed, name: "Editor name" })).status, 403);
  await as(b);
  const foreign = await call(brandRoute, "/api/brand-intelligence", { action: "save", brandId: own, intelligence: { identity: { summary: "hijacked" } } });
  assert.equal(foreign.status, 404, "another workspace's brand is invisible");
  const foreignRegen = await call(brandRoute, "/api/brand-intelligence", { action: "regenerate", section: "voice", brandId: own, profile: changed, website });
  assert.equal(foreignRegen.status, 404);
  assert.equal((await db.find(brands, { id: own }))[0].intelligence.identity.summary.value, "Our own words.");

  // 13. Older brands keep working: the brand page opens them, and saving adds a profile without losing fields.
  await as(b);
  const legacy = bi.fromLegacyBrand(b.brand, "en");
  const legacySave = await call(brandRoute, "/api/brand-intelligence", { action: "save", brandId: b.brand.id, intelligence: legacy });
  assert.equal(legacySave.status, 200);
  const [legacyStored] = await db.find(brands, { id: b.brand.id });
  assert.equal(legacyStored.productsServices, "Office plans");
  assert.equal(legacyStored.industry, "Coffee");

  // 14. Generation uses the reviewed profile, focused on the offering the customer picked.
  await as(a);
  mode = "provider_rejected";
  const focusCalls = calls.length;
  await call(generate, "/api/ai/generate", { mode: "generate", topic: "Beta weekend", platforms: ["linkedin"], brandId: own, offeringId: "kitchen-rivals" });
  const sent = calls[focusCalls]?.user;
  assert.ok(sent, "the generator was called");
  assert.match(sent.brandBrief, /Focus offering: Kitchen Rivals \(Game\)/);
  assert.match(sent.brandBrief, /Tone: Innovative & Visionary/);
  assert.match(sent.brandBrief, /About: Our own words\./, "the customer's edits reach the generator");
  // The rejected request is retried (429), so count from after it.
  const afterFocus = calls.length;
  await call(generate, "/api/ai/generate", { mode: "generate", topic: "Hello", platforms: ["linkedin"], brandId: b.brand.id });
  assert.equal(calls.length, afterFocus, "another workspace's brand cannot be used for generation");
  mode = "ok";

  // 15. The per-minute AI limit covers these stages like any other generation.
  const busy = await tenant("busy", 1000);
  await as(busy);
  let limited = null;
  for (let index = 0; index < 32 && !limited; index++) {
    const result = await call(onboarding, "/api/onboarding", { action: "strategy", workspaceId: busy.workspace.id, brandName: `Busy ${index}`, profile, platforms: [] });
    if (result.status === 429) limited = index;
  }
  assert.equal(limited, 30, "the 31st AI request in a minute is refused");
  assert.equal((await db.find(aiRequests, { workspaceId: busy.workspace.id })).length, 30);

  console.log("brand intelligence mongo tests passed");
} finally {
  await closeDatabase();
}
