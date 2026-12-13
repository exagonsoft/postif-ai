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
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true };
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

test("a Free user without a key gets 3 short steps, can skip AI and finish with a manual profile", async () => {
  const view = await mount({});
  try {
    assert.match(view.container.textContent, /Step 1 of 3/);
    const next = () => view.container.querySelector("[data-onboarding=next]");
    assert.equal(next().disabled, true, "brand name is required");
    const [name, website] = view.container.querySelectorAll("#onboarding-brand input");
    await view.type(name, "Aurora Coffee");
    await view.type(website, "aurora.coffee");
    await view.type(view.container.querySelector("#onboarding-brand textarea"), "Specialty coffee for offices");
    assert.equal(next().disabled, false);
    await view.click(next());
    assert.match(view.container.textContent, /Step 2 of 3/);
    assert.equal(next().textContent.trim(), text("onboarding.ai.later"));
    assert.equal(view.container.querySelector('[role="radiogroup"]'), null, "no fake choice when the plan allows one AI mode");
    await view.click(next());
    assert.match(view.container.textContent, /Step 3 of 3/);
    assert.ok(view.container.textContent.includes(text("onboarding.profile.manualNote")));
    assert.equal(view.requests.length, 0, "no AI call without AI access");
    assert.ok([...view.container.querySelectorAll('[aria-pressed="true"]')].some(item => item.textContent === translate("en", "customer.text.160")), "a tone is preselected");
    assert.equal(view.container.querySelector("textarea").value, "Specialty coffee for offices", "the customer's description seeds the offer");
    await view.click([...view.container.querySelectorAll("button")].find(item => item.textContent === translate("en", "customer.text.149")));
    await view.click(view.container.querySelector("[data-onboarding=finish]"));
    const [finish] = view.requests;
    assert.equal(finish.url, "/api/onboarding");
    assert.equal(finish.body.action, "complete");
    assert.equal(finish.body.workspaceName, "Aurora Coffee", "workspace follows the brand name by default");
    assert.equal(finish.body.industry, "B2B SaaS");
    assert.deepEqual(finish.body.marketingGoals, ["Brand awareness"]);
    assert.equal(finish.body.planSlug, "free");
    assert.deepEqual(view.navigation, ["/app"]);
  } finally { await view.close(); }
});

test("a saved key skips the AI step and the profile is generated automatically once", async () => {
  const view = await mount({ hasOwnKey: true });
  try {
    assert.match(view.container.textContent, /Step 1 of 2/);
    view.respond((url, body) => body.action === "discover" ? { ok: true, discovery: {
      industry: "Coffee roasting", description: "Aurora roasts coffee.", productsServices: "Office coffee plans", targetAudience: "Remote teams",
      brandVoice: "Warm", tone: "Friendly & Conversational", initialStrategy: "Weekly tips", contentPillars: ["Origins", "Brewing"],
      suggestedHashtags: ["#coffee"], marketingGoals: ["Sales", "Community engagement"] }, website: { requested: true, read: true, title: "Aurora Coffee" } } : { ok: true });
    await view.type(view.container.querySelector("#onboarding-brand input"), "Aurora Coffee");
    await view.click(view.container.querySelector("[data-onboarding=next]"));
    assert.equal(view.requests.filter(request => request.body.action === "discover").length, 1);
    assert.ok(view.container.textContent.includes(translate("en", "onboarding.profile.siteRead", { title: "Aurora Coffee" })));
    assert.ok(view.container.textContent.includes("Origins"));
    await view.click(view.container.querySelector("[data-onboarding=finish]"));
    const finish = view.requests.find(request => request.body.action === "complete");
    assert.deepEqual(finish.body.marketingGoals, ["Sales", "Community engagement"]);
    assert.equal(finish.body.industry, "Coffee roasting");
    assert.deepEqual(finish.body.contentPillars, ["Origins", "Brewing"]);
    // Going back and forward with the same details does not pay for a second generation.
    assert.equal(view.requests.filter(request => request.body.action === "discover").length, 1);
  } finally { await view.close(); }
});

test("AI that turns out to be unavailable falls back to the manual profile without an error toast", async () => {
  const view = await mount({ hasOwnKey: true });
  try {
    view.respond(() => [409, { code: "AI_UNAVAILABLE", error: "Configure a valid OpenAI key in workspace settings." }]);
    await view.type(view.container.querySelector("#onboarding-brand input"), "Aurora Coffee");
    await view.click(view.container.querySelector("[data-onboarding=next]"));
    assert.ok(view.container.textContent.includes(text("onboarding.profile.aiUnavailable")));
    assert.equal(view.container.querySelector("[data-onboarding=finish]").disabled, false);
    assert.equal(globalThis.__onboardingToasts.length, 0);
  } finally { await view.close(); }
});

test("entering a key verifies it through the existing AI settings endpoint before generating", async () => {
  const view = await mount({});
  try {
    view.respond((url, body) => url === "/api/billing" ? { ok: true } : body.action === "discover" ? { ok: true, discovery: {
      industry: "", description: "", productsServices: "", targetAudience: "", brandVoice: "", tone: "Bold & Provocative", initialStrategy: "",
      contentPillars: [], suggestedHashtags: [] }, website: { requested: false, read: false, title: null } } : { ok: true });
    await view.type(view.container.querySelector("#onboarding-brand input"), "Aurora Coffee");
    await view.click(view.container.querySelector("[data-onboarding=next]"));
    await view.type(view.container.querySelector('input[type="password"]'), "sk-proj-not-a-real-key");
    await view.click(view.button(text("onboarding.ai.saveContinue")));
    assert.deepEqual(view.requests[0], { url: "/api/billing", body: { action: "save_ai_config", mode: "byok", apiKey: "sk-proj-not-a-real-key" } });
    assert.equal(view.requests[1].body.action, "discover");
    assert.match(view.container.textContent, /Step 3 of 3/);
    assert.equal(view.container.querySelector('[aria-pressed="true"]')?.textContent, translate("en", "customer.text.162"));
  } finally { await view.close(); }
});
