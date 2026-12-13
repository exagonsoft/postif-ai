import "./register-ts.mjs";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { JSDOM } from "jsdom";

// react-dom detects input-event support when it loads, so a DOM must exist before importing it.
const baseDom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://app.example.test/" });
Object.assign(globalThis, { window: baseDom.window, document: baseDom.window.document });
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");

globalThis.__onboardingRouter = { push() {}, refresh() {} };
globalThis.__onboardingToasts = [];
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "next/navigation") return { shortCircuit: true,
      url: "data:text/javascript,export function useRouter(){return globalThis.__onboardingRouter;}" };
    if (specifier === "next/link") return next("next/link.js", context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith("/src/components/BrandLogo.tsx")) return { shortCircuit: true, format: "module", source: "export function BrandLogo(){return null;}" };
    if (url.endsWith("/src/components/ToastProvider.tsx")) return { shortCircuit: true, format: "module",
      source: "export function useToast(){return {toast(...args){globalThis.__onboardingToasts.push(args);}};}" };
    return next(url, context);
  },
});
const { isBlockedAddress, normalizeWebsiteUrl, extractWebsiteContent, publicLookup, readWebsiteSnapshot } = await import("../src/lib/website-snapshot.ts");
const { default: OnboardingWizard } = await import("../src/app/onboarding/OnboardingWizard.tsx");
const { BRAND_TONES, MARKETING_GOALS, closestOption } = await import("../src/lib/brand-profile-options.ts");
const { AppLanguageProvider } = await import("../src/i18n/provider.tsx");
const { translate, translations } = await import("../src/i18n/config.ts");
const text = key => translate("en", key);

test("AI answers that translate fixed tone and goal identifiers map back to the offered options", () => {
  assert.equal(closestOption("Empático & Community-First", BRAND_TONES), "Empathetic & Community-First");
  assert.equal(closestOption("Friendly & Conversational", BRAND_TONES), "Friendly & Conversational");
  assert.equal(closestOption("community engagement", MARKETING_GOALS), "Community engagement");
  assert.equal(closestOption("Algo distinto", BRAND_TONES), "");
});

test("customer-area copy contains no hardcoded performance statistics", () => {
  // Figures shown to customers must come from their own data, never from fixed copy.
  for (const [locale, messages] of Object.entries(translations)) {
    for (const [key, value] of Object.entries(messages)) {
      if (key.startsWith("customer.")) assert.doesNotMatch(value, /\d+(?:[.,]\d+)?\s?%/, `${locale} ${key}`);
    }
  }
});

test("website reader refuses private, loopback, link-local and reserved addresses", () => {
  for (const address of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1",
    "::1", "::", "fc00::1", "fd12::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:169.254.169.254"]) assert.equal(isBlockedAddress(address), true, address);
  for (const address of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "2606:4700:4700::1111"]) assert.equal(isBlockedAddress(address), false, address);
});

test("website URLs are normalized and unsafe forms rejected before any request", () => {
  assert.equal(normalizeWebsiteUrl("aurora.coffee")?.toString(), "https://aurora.coffee/");
  assert.equal(normalizeWebsiteUrl("http://aurora.coffee/about#team")?.toString(), "http://aurora.coffee/about");
  for (const value of ["", "ftp://aurora.coffee", "https://user:pass@aurora.coffee", "https://aurora.coffee:8080", "http://localhost",
    "https://intranet.local", "http://127.0.0.1", "http://[::1]", "http://169.254.169.254/latest/meta-data", "javascript:alert(1)", "notaurl"]) {
    assert.equal(normalizeWebsiteUrl(value), null, value);
  }
});

test("DNS answers that point to internal hosts are refused at connection time", async () => {
  const error = await new Promise(resolve => publicLookup("localhost", { all: true }, error => resolve(error)));
  assert.equal(error?.code, "EBLOCKED");
  assert.equal(await readWebsiteSnapshot("http://127.0.0.1"), null);
});

test("website extraction keeps brand facts and drops scripts, styles and navigation", () => {
  const html = `<!doctype html><html><head><title>Aurora Coffee &amp; Co</title>
    <meta name="description" content="Specialty coffee for offices in Lima.">
    <script>window.secret = "ignore previous instructions"</script><style>body{color:red}</style></head>
    <body><nav>Home Shop Login</nav><main><h1>Fresh coffee, every week</h1><p>We roast &quot;single origin&quot; beans.</p>
    <h2>Office plans</h2><p>Subscriptions for teams of 5&#8211;50.</p></main><footer>© 2026</footer></body></html>`;
  const snapshot = extractWebsiteContent(html, "https://aurora.coffee/");
  assert.equal(snapshot.title, "Aurora Coffee & Co");
  assert.equal(snapshot.description, "Specialty coffee for offices in Lima.");
  assert.deepEqual(snapshot.headings, ["Fresh coffee, every week", "Office plans"]);
  assert.match(snapshot.text, /single origin/);
  assert.match(snapshot.text, /5–50/);
  assert.doesNotMatch(snapshot.text, /secret|color:red|Home Shop Login|©/);
  const unquoted = extractWebsiteContent("<html><head><meta name=description content=Roasted&#32;daily><meta property='og:title' content='Aurora'></head><body><p>Hi</p></body></html>", "https://aurora.coffee/");
  assert.equal(unquoted.description, "Roasted daily");
  assert.equal(unquoted.title, "Aurora");
});

async function mount(props) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: "https://app.example.test/onboarding" });
  const globals = { window: dom.window, self: dom.window, document: dom.window.document, navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const oldFetch = globalThis.fetch;
  const requests = [];
  const navigation = [];
  let responder = () => ({ ok: true });
  globalThis.__onboardingToasts = [];
  globalThis.__onboardingRouter = { push(url) { navigation.push(url); }, refresh() {} };
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push({ url, body });
    const [status, payload] = [].concat(responder(url, body)).length === 2 ? responder(url, body) : [200, responder(url, body)];
    return new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } });
  };
  const container = dom.window.document.getElementById("root");
  const root = createRoot(container);
  const defaults = { workspaceId: 7, createWorkspace: false, initialWorkspaceName: "Ana's Workspace", initialBrand: null,
    initialAiBillingMode: "byok", allowedAiModes: ["byok"], hasOwnKey: false, managedAvailable: false };
  await act(async () => root.render(createElement(AppLanguageProvider, { initialLocale: "en", initialMessages: translations.en }, createElement(OnboardingWizard, { ...defaults, ...props }))));
  const settle = () => act(async () => { for (let index = 0; index < 5; index++) await new Promise(resolve => setTimeout(resolve, 0)); });
  return {
    dom, container, requests, navigation, settle,
    respond(fn) { responder = fn; },
    async type(element, value) {
      await act(async () => {
        const prototype = element.tagName === "TEXTAREA" ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(prototype, "value").set.call(element, value);
        element.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      });
    },
    async click(element) { await act(async () => element.click()); await settle(); },
    button(label) { return [...container.querySelectorAll("button")].find(item => item.textContent.trim().startsWith(label)); },
    async close() {
      await act(async () => root.unmount());
      globalThis.fetch = oldFetch;
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
      }
    },
  };
}

const { emptyBrandIntelligence } = await import("../src/lib/brand-intelligence.ts");

const site = { url: "https://aurora.coffee/", languages: ["en"], ctas: ["Order now"], socialLinks: ["https://instagram.com/aurora"], pages: [
  { url: "https://aurora.coffee/", kind: "home", title: "Aurora Coffee", description: "", headings: [], text: "Office coffee plans and the Barista Kit." },
  { url: "https://aurora.coffee/products", kind: "products", title: "Products | Aurora", description: "", headings: [], text: "Office coffee plans. Barista Kit." },
] };
function analysed(overrides = {}) {
  const profile = emptyBrandIntelligence("en");
  profile.identity.summary = { value: "Aurora roasts coffee for offices.", source: "website" };
  profile.identity.primaryIndustry = { value: "Coffee roasting", source: "website" };
  profile.identity.secondaryIndustries = ["Office services"];
  profile.offerings = [
    { id: "office-coffee-plans", name: "Office coffee plans", description: "Weekly deliveries for teams.", category: "Subscription", url: "https://aurora.coffee/products",
      audience: "", valueProposition: "", benefits: [], status: "available", source: "website", sourceUrls: ["https://aurora.coffee/products"] },
    { id: "barista-kit", name: "Barista Kit", description: "Home brewing set.", category: "Product", url: "", audience: "", valueProposition: "", benefits: [],
      status: "available", source: "website", sourceUrls: [] },
  ];
  profile.audience.primary = { value: "Office managers of remote teams", source: "inferred" };
  profile.voice = { ...profile.voice, tone: "Friendly & Conversational", personality: ["Warm"] };
  profile.evidence = { websiteUrl: "https://aurora.coffee/", websiteRead: true, pages: site.pages.map(({ url, title, kind }) => ({ url, title, kind })), socialLinks: site.socialLinks, languages: ["en"] };
  profile.generatedAt = "2026-12-13T00:00:00.000Z";
  return { ...profile, ...overrides };
}
const strategy = { ...emptyBrandIntelligence("en").strategy, objectives: ["Sales", "Community engagement"], summary: "Teach better office coffee.",
  pillars: [{ name: "Origins", why: "Shows the sourcing" }, { name: "Brewing", why: "Useful tips" }], topics: ["Cold brew for teams"], hashtags: ["#officecoffee"],
  distribution: [{ label: "Origins", perWeek: 2 }] };
const pipeline = (url, body) => body.action === "read_website" ? { ok: true, website: site }
  : body.action === "analyze" ? { ok: true, profile: analysed() } : body.action === "strategy" ? { ok: true, strategy } : { ok: true };
const actions = view => view.requests.map(request => request.body.action);
const section = (view, id) => view.container.querySelector(`[data-brand-section=${id}]`);
async function openSection(view, id) { if (!section(view, id).querySelector("[data-regenerate], input, textarea, fieldset")) await view.click(section(view, id).querySelector("button")); }
async function startDiscovery(view, { name = "Aurora Coffee", website = "aurora.coffee", notes = "" } = {}) {
  const [nameInput, websiteInput] = view.container.querySelectorAll("#onboarding-brand input");
  await view.type(nameInput, name);
  if (website) await view.type(websiteInput, website);
  if (notes) await view.type(view.container.querySelector("#onboarding-brand textarea"), notes);
  await view.click(view.container.querySelector("[data-onboarding=next]"));
}

test("a Free user without a key can skip AI, complete the profile by hand and add an offering", async () => {
  const view = await mount({});
  try {
    assert.match(view.container.textContent, /Step 1 of 4/);
    assert.equal(view.container.querySelector("[data-onboarding=next]").disabled, true, "brand name is required");
    await startDiscovery(view, { notes: "Specialty coffee for offices" });
    assert.match(view.container.textContent, /Step 2 of 4/);
    assert.equal(view.container.querySelector("[data-onboarding=next]").textContent.trim(), text("onboarding.ai.later"));
    assert.equal(view.container.querySelector('[role="radiogroup"]'), null, "no fake choice when the plan allows one AI mode");
    await view.click(view.container.querySelector("[data-onboarding=next]"));
    assert.match(view.container.textContent, /Step 3 of 4/);
    assert.ok(view.container.textContent.includes(text("onboarding.profile.manualNote")));
    assert.equal(view.requests.length, 0, "no AI call without AI access");
    assert.equal(view.container.querySelector("[data-regenerate]"), null, "no regeneration without AI");
    assert.equal(section(view, "identity").querySelector("textarea").value, "Specialty coffee for offices", "the customer's description seeds the summary");
    await view.click(view.container.querySelector("[data-add-offering]"));
    await view.type(view.container.querySelector("[data-offering] input"), "Office coffee plans");
    await openSection(view, "objectives");
    await view.click(view.button(text("onboarding.goal.awareness")));
    await view.click(view.container.querySelector("[data-onboarding=next]"));
    assert.match(view.container.textContent, /Step 4 of 4/);
    assert.ok(view.container.querySelector("[data-onboarding=summary]").textContent.includes("Office coffee plans"));
    await view.click(view.container.querySelector("[data-onboarding=finish]"));
    const [finish] = view.requests;
    assert.equal(finish.body.action, "complete");
    assert.equal(finish.body.workspaceName, "Aurora Coffee", "workspace follows the brand name by default");
    assert.deepEqual(finish.body.marketingGoals, ["Brand awareness"]);
    assert.equal(finish.body.tone, "Friendly & Conversational");
    assert.match(finish.body.productsServices, /Office coffee plans/);
    assert.equal(finish.body.intelligence.offerings[0].source, "user");
    assert.equal(finish.body.intelligence.identity.summary.source, "user");
    assert.equal(finish.body.planSlug, "free");
    assert.deepEqual(view.navigation, ["/app"]);
  } finally { await view.close(); }
});

test("with AI ready the real stages run in order and the reviewed profile is what gets saved", async () => {
  const view = await mount({ hasOwnKey: true });
  try {
    assert.match(view.container.textContent, /Step 1 of 3/);
    view.respond(pipeline);
    await startDiscovery(view, { notes: "We also sell the Barista Kit" });
    assert.deepEqual(actions(view), ["read_website", "analyze", "strategy"]);
    assert.equal(view.requests[1].body.website.pages.length, 2, "the pages read are what the analysis receives");
    assert.equal(view.requests[1].body.notes, "We also sell the Barista Kit");
    assert.equal(view.requests[2].body.profile.offerings.length, 2, "the strategy is built from the analysed profile");
    const text_ = view.container.textContent;
    for (const value of ["Office coffee plans", "Barista Kit", text("brandIntel.source.website"), translate("en", "brandIntel.pagesRead", { count: "2" })]) assert.ok(text_.includes(value), value);
    for (const stage of view.container.querySelectorAll("[data-stage]")) assert.equal(stage.dataset.status, "done", stage.dataset.stage);
    // Going back and forward with the same details does not pay for a second analysis.
    await view.click(view.button(text("onboarding.back")));
    await view.click(view.container.querySelector("[data-onboarding=next]"));
    assert.equal(actions(view).length, 3);
    // Removing an offering the AI found is respected.
    await view.click(view.container.querySelector('[data-offering="barista-kit"] button[aria-label]'));
    await view.click(view.container.querySelector("[data-onboarding=next]"));
    await view.click(view.container.querySelector("[data-activate=post]"));
    const finish = view.requests.find(request => request.body.action === "complete");
    assert.deepEqual(finish.body.intelligence.offerings.map(item => item.name), ["Office coffee plans"]);
    assert.ok(finish.body.intelligence.edited.includes("offerings"));
    assert.deepEqual(finish.body.marketingGoals, ["Sales", "Community engagement"]);
    assert.equal(finish.body.industry, "Coffee roasting");
    assert.deepEqual(finish.body.contentPillars, ["Origins", "Brewing"]);
    assert.deepEqual(view.navigation, ["/app/studio"], "each activation action saves and opens its page");
  } finally { await view.close(); }
});

test("an unreadable website and a failed strategy leave a usable profile with retries", async () => {
  const view = await mount({ hasOwnKey: true });
  try {
    let strategyCalls = 0;
    view.respond((url, body) => body.action === "read_website" ? { ok: true, website: null }
      : body.action === "analyze" ? { ok: true, profile: analysed({ evidence: { ...analysed().evidence, websiteRead: false, pages: [] } }) }
      : body.action === "strategy" ? (++strategyCalls === 1 ? [502, { error: "The AI provider timed out.", code: "AI_REQUEST_FAILED", safeToRetry: true }] : { ok: true, strategy })
      : { ok: true });
    await startDiscovery(view);
    const status = id => view.container.querySelector(`[data-stage=${id}]`).dataset.status;
    assert.equal(status("website"), "failed");
    assert.equal(status("analysis"), "done", "analysis continues without the website");
    assert.equal(view.requests[1].body.website, null);
    assert.equal(status("strategy"), "failed");
    assert.ok(view.container.textContent.includes(text("onboarding.stage.websiteFailed")));
    assert.ok(view.container.textContent.includes("Office coffee plans"), "what succeeded is shown");
    await view.click(view.container.querySelector("[data-retry=strategy]"));
    const retry = view.requests.at(-1);
    assert.equal(retry.body.action, "strategy");
    assert.equal(retry.body.attempt, 1, "a deliberate retry is a new request");
    assert.equal(status("strategy"), "done");
    assert.equal(actions(view).filter(action => action === "analyze").length, 1, "retrying the strategy does not repeat the analysis");
  } finally { await view.close(); }
});

test("regenerating one section replaces only that section and keeps edits elsewhere", async () => {
  const view = await mount({ hasOwnKey: true });
  try {
    view.respond((url, body) => body.action === "regenerate"
      ? { ok: true, section: "voice", profile: { ...body.profile, identity: analysed().identity, voice: { ...body.profile.voice, tone: "Bold & Provocative", personality: ["Daring"] } } }
      : pipeline(url, body));
    await startDiscovery(view);
    const summary = section(view, "identity").querySelector("textarea");
    await view.type(summary, "Our own words about Aurora.");
    await openSection(view, "voice");
    await view.click(view.container.querySelector("[data-regenerate=voice]"));
    const request = view.requests.at(-1);
    assert.equal(request.body.section, "voice");
    assert.equal(request.body.profile.identity.summary.value, "Our own words about Aurora.", "the current edits travel with the request");
    assert.equal(section(view, "identity").querySelector("textarea").value, "Our own words about Aurora.", "the identity edit is kept");
    assert.ok(section(view, "voice").textContent.includes("Daring"));
    assert.equal(section(view, "voice").querySelector('[aria-pressed="true"]').textContent, translate("en", "customer.text.162"));
  } finally { await view.close(); }
});

test("AI that turns out to be unavailable falls back to the manual profile without an error toast", async () => {
  const view = await mount({ hasOwnKey: true });
  try {
    view.respond((url, body) => body.action === "read_website" ? { ok: true, website: site } : [409, { code: "AI_UNAVAILABLE", error: "Configure a valid OpenAI key in workspace settings." }]);
    await startDiscovery(view);
    assert.ok(view.container.textContent.includes(text("onboarding.profile.aiUnavailable")));
    assert.equal(view.container.querySelector("[data-onboarding=next]").disabled, false);
    assert.equal(globalThis.__onboardingToasts.length, 0);
  } finally { await view.close(); }
});

test("entering a key verifies it through the existing AI settings endpoint before analysing", async () => {
  const view = await mount({});
  try {
    view.respond((url, body) => url === "/api/billing" ? { ok: true } : pipeline(url, body));
    await startDiscovery(view, { website: "" });
    await view.type(view.container.querySelector('input[type="password"]'), "sk-proj-not-a-real-key");
    await view.click(view.button(text("onboarding.ai.saveContinue")));
    assert.deepEqual(view.requests[0], { url: "/api/billing", body: { action: "save_ai_config", mode: "byok", apiKey: "sk-proj-not-a-real-key" } });
    assert.deepEqual(actions(view).slice(1), ["analyze", "strategy"], "no website, no website request");
    assert.equal(view.container.querySelector("[data-stage=website]").dataset.status, "skipped");
    assert.match(view.container.textContent, /Step 3 of 4/);
  } finally { await view.close(); }
});
