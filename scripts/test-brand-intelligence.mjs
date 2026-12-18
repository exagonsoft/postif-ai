import "./register-ts.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";

const { discoverWebsite, classifyLink, DISCOVERY_LIMITS } = await import("../src/lib/website-discovery.ts");
const bi = await import("../src/lib/brand-intelligence.ts");
const { translations } = await import("../src/i18n/config.ts");

const page = (title, body, links = [], lang = "en") => `<!doctype html><html lang="${lang}"><head><title>${title}</title></head><body><main><h1>${title}</h1><p>${body}</p>${links.map(([href, label]) => `<a href="${href}">${label}</a>`).join("")}</main></body></html>`;
function site(pages) {
  const calls = [];
  return { calls, fetchPage: async url => { calls.push(url); const entry = pages[url]; if (!entry) return null; return typeof entry === "string" ? { url, html: entry } : entry; } };
}
const context = (websiteText, notes = "", extra = {}) => ({ websiteText, notes, pageUrls: [], websiteUrl: "https://studio.example/", websiteRead: !!websiteText, ...extra });
const offering = (name, extra = {}) => ({ id: "", name, description: "", category: "", url: "", audience: "", valueProposition: "", benefits: [], status: "available", source: "website", sourceUrls: [], ...extra });

test("discovery reads the homepage and the most useful same-site pages, skipping utility and foreign links", async () => {
  const home = page("Northwind Games", "We build games and software for studios.", [
    ["/games", "Our games"], ["/services", "Services"], ["/about-us", "About us"], ["/case-studies/one", "Case study"], ["/pricing", "Pricing"],
    ["/login", "Log in"], ["/privacy", "Privacy"], ["/contact", "Contact"], ["/brochure.pdf", "Brochure"], ["https://other.example/x", "Partner"],
    ["https://github.com/northwind", "GitHub"], ["https://www.instagram.com/northwind", "Instagram"],
  ]);
  const { calls, fetchPage } = site({
    "https://northwind.example/": home,
    "https://northwind.example/games": page("Games", "Kitchen Rivals is a cooking party game.", [], "en"),
    "https://northwind.example/services": page("Services", "Custom software development and porting."),
    "https://northwind.example/about-us": page("About", "A studio of twelve people.", [], "es"),
    "https://northwind.example/case-studies/one": page("FlexSport", "A sports booking platform we built."),
    "https://northwind.example/pricing": page("Pricing", "Plans for teams."),
  });
  const result = await discoverWebsite("northwind.example", { fetchPage });
  assert.equal(result.pages[0].kind, "home");
  assert.deepEqual(result.pages.map(item => item.kind).sort(), ["about", "home", "portfolio", "pricing", "products", "services"]);
  assert.ok(!calls.some(url => /login|privacy|contact|\.pdf|other\.example/.test(url)), calls.join(" "));
  assert.deepEqual(result.socialLinks.sort(), ["https://github.com/northwind", "https://www.instagram.com/northwind"]);
  assert.deepEqual(result.languages.sort(), ["en", "es"], "every language the site is written in is reported");
  assert.ok(result.pages.length <= DISCOVERY_LIMITS.pages);
});

test("discovery returns nothing for an unreadable homepage and drops pages that redirect off the site", async () => {
  assert.equal(await discoverWebsite("down.example", { fetchPage: async () => null }), null);
  assert.equal(await discoverWebsite("http://127.0.0.1", { fetchPage: async url => ({ url, html: page("x", "y") }) }), null, "unsafe addresses are refused before fetching");
  assert.equal(await discoverWebsite("empty.example", { fetchPage: async url => ({ url, html: "<html><body></body></html>" }) }), null);
  const { fetchPage } = site({
    "https://shop.example/": page("Shop", "Handmade candles.", [["/products", "Products"], ["/about", "About"]]),
    "https://shop.example/products": { url: "https://marketplace.example/store/shop", html: page("Marketplace", "Thousands of sellers") },
    "https://shop.example/about": { url: "https://shop.example/about", html: page("About", "Two sisters in Lisbon.") },
  });
  const result = await discoverWebsite("https://shop.example", { fetchPage });
  assert.deepEqual(result.pages.map(item => item.url), ["https://shop.example/", "https://shop.example/about"]);
  assert.doesNotMatch(JSON.stringify(result), /Thousands of sellers/);
});

test("discovery keeps the total text within the budget sent to the model", async () => {
  const long = "word ".repeat(5000);
  const links = ["/products", "/services", "/about", "/portfolio", "/pricing"].map(href => [href, href.slice(1)]);
  const pages = Object.fromEntries(links.map(([href]) => [`https://big.example${href}`, page(href, long)]));
  const result = await discoverWebsite("big.example", { fetchPage: site({ "https://big.example/": page("Big", long, links), ...pages }).fetchPage });
  const total = result.pages.reduce((sum, item) => sum + item.text.length, 0);
  assert.ok(total <= DISCOVERY_LIMITS.totalText, String(total));
  assert.ok(result.pages[0].text.length <= DISCOVERY_LIMITS.homeText);
});

test("links are classified in several languages", () => {
  assert.equal(classifyLink("https://x.example/productos", "Productos")?.kind, "products");
  assert.equal(classifyLink("https://x.example/leistungen", "Leistungen")?.kind, "services");
  assert.equal(classifyLink("https://x.example/sobre-nos", "Sobre nós")?.kind, "about");
  assert.equal(classifyLink("https://x.example/warenkorb", "Warenkorb"), null);
});

test("generated offerings must be named on a page that was read or by the customer", () => {
  const text = "Kitchen Rivals is our party game. We also offer custom software development. FlexSport booking platform case study.";
  const result = bi.groundOfferings([
    offering("Kitchen Rivals", { url: "https://studio.example/kitchen-rivals", sourceUrls: ["https://studio.example/kitchen-rivals", "https://evil.example/"] }),
    offering("Custom software development", { url: "https://evil.example/buy" }),
    offering("FlexSport Platform"),
    offering("Blockchain consulting"),
    offering("Mobile app for Nike"),
    offering("Office coffee plans", { source: "inferred" }),
    offering("kitchen rivals"),
  ], context(text, "We also sell Office coffee plans", { pageUrls: ["https://studio.example/kitchen-rivals"] }));
  assert.deepEqual(result.map(item => [item.name, item.source]), [
    ["Kitchen Rivals", "website"], ["Custom software development", "website"], ["FlexSport Platform", "website"], ["Office coffee plans", "user"],
  ], "invented products and partnerships are dropped, duplicates removed");
  assert.equal(result[0].url, "https://studio.example/kitchen-rivals");
  assert.deepEqual(result[0].sourceUrls, ["https://studio.example/kitchen-rivals"], "source links must be pages that were read");
  assert.equal(result[1].url, "", "offering links stay on the brand's site");
  assert.equal(result[0].id, "kitchen-rivals");
});

test("without a website nothing is labelled as coming from it, and the customer's offerings are kept", () => {
  const profile = bi.parseBrandIntelligence({
    identity: { summary: { value: "Independent physiotherapist in Porto.", source: "website" }, primaryIndustry: "Health", differentiators: [{ value: "", source: "website" }] },
    offerings: [offering("Sports rehabilitation"), offering("Invented clinic chain")],
    audience: { primary: { value: "Runners", source: "website" }, markets: [{ value: "Porto", source: "website" }] },
  });
  const result = bi.groundBrandIntelligence(profile, { websiteText: "", notes: "I offer sports rehabilitation sessions", pageUrls: [], websiteUrl: "", websiteRead: false });
  assert.equal(result.identity.summary.source, "inferred");
  assert.equal(result.identity.primaryIndustry.source, "inferred", "a plain string from the model is an inference");
  assert.deepEqual(result.identity.differentiators, []);
  assert.deepEqual(result.offerings.map(item => [item.name, item.source]), [["Sports rehabilitation", "user"]]);
  assert.equal(result.audience.primary.source, "inferred");
  assert.equal(result.audience.markets[0].source, "inferred");
});

test("submitted profiles keep the customer's additions but cannot claim an unread website", () => {
  const profile = bi.parseBrandIntelligence({ offerings: [offering("Gift cards", { source: "user" }), offering("Candle subscription")], evidence: { websiteRead: false } });
  const result = bi.groundBrandIntelligence(profile, bi.evidenceOf(profile), "submitted");
  assert.deepEqual(result.offerings.map(item => [item.name, item.source]), [["Gift cards", "user"], ["Candle subscription", "inferred"]]);
});

test("model answers are normalised to the options the app supports and malformed fields degrade alone", () => {
  const profile = bi.parseBrandIntelligence({
    identity: "nonsense", offerings: "also nonsense", audience: { primary: 42, secondary: "SMBs, startups; agencies" },
    voice: { tone: "Amigable & Conversacional", personality: ["Warm", "warm", 3] },
    strategy: { objectives: ["sales", "Something else", "Lead Generation", "awareness"], hashtags: ["coffee", "##Office Coffee", "#a"],
      channels: [{ platform: "Twitter", why: "News" }, { platform: "Myspace", why: "No" }], formats: [{ platform: "linkedin", formats: [] }],
      distribution: [{ label: "Tips", perWeek: 99 }, { label: "", perWeek: 2 }], pillars: [{ name: "Origins" }, { why: "no name" }] },
    edited: ["voice", "hacked"], generatedAt: "yesterday",
  });
  assert.equal(profile.identity.summary.value, "");
  assert.deepEqual(profile.offerings, []);
  assert.equal(profile.audience.primary.value, "42");
  assert.deepEqual(profile.audience.secondary, ["SMBs", "startups", "agencies"]);
  assert.deepEqual(profile.voice.personality, ["Warm"]);
  assert.deepEqual(profile.edited, ["voice"]);
  assert.equal(profile.generatedAt, null);
  assert.deepEqual(profile.strategy.pillars, [{ name: "Origins", why: "" }]);
  assert.equal(profile.strategy.distribution[0].perWeek, 14);
  const strategy = bi.normalizeStrategy(profile.strategy);
  assert.deepEqual(strategy.objectives, ["Sales", "Lead generation"], "unknown goals are dropped");
  assert.deepEqual(strategy.hashtags, ["#coffee", "#OfficeCoffee"]);
  assert.deepEqual(strategy.channels.map(item => item.platform), ["x"]);
  assert.deepEqual(strategy.formats, []);
  assert.equal(bi.normalizeVoice(profile.voice).tone, "Friendly & Conversational");
});

test("regenerating a section replaces only that section; a full re-analysis keeps edited sections and added offerings", () => {
  const current = bi.parseBrandIntelligence({
    identity: { summary: { value: "Our words", source: "user" } }, voice: { tone: "Bold & Provocative" },
    offerings: [offering("Kitchen Rivals"), offering("Our secret project", { source: "user" })], edited: ["identity", "voice"],
  });
  const regenerated = bi.mergeSection(current, "voice", { ...current.voice, tone: "Educational & Practical" });
  assert.equal(regenerated.voice.tone, "Educational & Practical");
  assert.equal(regenerated.identity.summary.value, "Our words");
  assert.deepEqual(regenerated.edited, ["identity"], "a regenerated section is no longer marked as edited");
  const offerings = bi.mergeSection(current, "offerings", [offering("Kitchen Rivals", { description: "new" }), offering("Our Secret Project")]);
  assert.deepEqual(offerings.offerings.map(item => item.name), ["Our secret project", "Kitchen Rivals"]);
  const fresh = bi.parseBrandIntelligence({ identity: { summary: { value: "AI words", source: "website" } }, voice: { tone: "Friendly & Conversational" },
    audience: { primary: { value: "Gamers", source: "website" } }, offerings: [offering("FlexSport")] });
  const merged = bi.mergeAnalysis(current, fresh);
  assert.equal(merged.identity.summary.value, "Our words");
  assert.equal(merged.voice.tone, "Bold & Provocative");
  assert.equal(merged.audience.primary.value, "Gamers", "sections nobody edited are refreshed");
  assert.deepEqual(merged.offerings.map(item => item.name), ["Our secret project", "FlexSport"]);
  assert.deepEqual(bi.mergeAnalysis(null, fresh), fresh);
});

test("logos are chosen by the customer: parsed safely and kept when sections are regenerated", () => {
  const current = bi.parseBrandIntelligence({ identity: { logoMediaId: 7 }, offerings: [offering("Pinity", { logoMediaId: 9 }), offering("JALA", { logoMediaId: "x" })] });
  assert.equal(current.identity.logoMediaId, 7);
  assert.deepEqual(current.offerings.map(item => item.logoMediaId), [9, null], "only positive whole numbers are media IDs");
  const offerings = bi.mergeSection(current, "offerings", [offering("Pinity", { description: "new" })]);
  assert.equal(offerings.offerings[0].logoMediaId, 9, "a regenerated product keeps its logo");
  assert.equal(bi.mergeSection(current, "identity", bi.parseBrandIntelligence({}).identity).identity.logoMediaId, 7);
  assert.equal(bi.mergeAnalysis(current, bi.parseBrandIntelligence({ offerings: [offering("Pinity")] })).identity.logoMediaId, 7);
});

test("the content brief carries the profile, focuses on one offering when asked and works for older brands", () => {
  const profile = bi.parseBrandIntelligence({
    identity: { summary: { value: "Studio building games and business software.", source: "website" }, primaryIndustry: { value: "Software development", source: "website" }, secondaryIndustries: ["Video games"] },
    offerings: [offering("Kitchen Rivals", { id: "kitchen-rivals", category: "Game", description: "Party cooking game", status: "beta" }), offering("Custom software", { id: "custom-software" })],
    voice: { tone: "Innovative & Visionary", avoid: ["cheap"] }, strategy: { pillars: [{ name: "Behind the build" }] },
  });
  const brand = { name: "Northwind", intelligence: profile };
  const general = bi.brandBrief(brand);
  assert.match(general, /Offerings: Kitchen Rivals \(Game\); Custom software/);
  assert.match(general, /Industry: Software development, Video games/);
  assert.match(general, /Avoid: cheap/);
  const focused = bi.brandBrief(brand, "kitchen-rivals");
  assert.match(focused, /Focus offering: Kitchen Rivals \(Game\)/);
  assert.match(focused, /Offering status: beta/);
  assert.doesNotMatch(focused, /Custom software/);
  assert.ok(bi.brandBrief(brand, "missing").includes("Offerings:"), "an unknown offering falls back to the whole brand");
  const legacy = bi.brandBrief({ name: "Aurora", industry: "Coffee", productsServices: "Office plans", tone: "Friendly & Conversational", contentPillars: ["Origins"] });
  assert.match(legacy, /Products and services: Office plans/);
  assert.match(legacy, /Content pillars: Origins/);
  assert.ok(bi.brandBrief({ name: "X", intelligence: { offerings: Array.from({ length: 12 }, (_, i) => offering(`Offer ${i} ${"x".repeat(100)}`, { description: "d".repeat(600) })), identity: { summary: "s".repeat(1200) } } }).length <= 3000);
});

test("older brands open as an editable profile with their values marked as the customer's", () => {
  const profile = bi.fromLegacyBrand({ name: "Aurora", websiteUrl: "https://aurora.coffee", industry: "Coffee", description: "We roast coffee.",
    productsServices: "Office plans: weekly coffee\nBarista Kit", targetAudience: "Offices", tone: "Bold & Provocative", marketingGoals: ["Sales"],
    contentPillars: ["Origins"], suggestedHashtags: ["#coffee"] }, "es");
  assert.equal(profile.language, "es");
  assert.deepEqual(profile.identity.summary, { value: "We roast coffee.", source: "user" });
  assert.deepEqual(profile.offerings.map(item => [item.name, item.description, item.source]), [["Office plans", "weekly coffee", "user"], ["Barista Kit", "", "user"]]);
  assert.equal(profile.voice.tone, "Bold & Provocative");
  assert.deepEqual(profile.strategy.pillars, [{ name: "Origins", why: "" }]);
  const fields = bi.legacyBrandFields(profile);
  assert.equal(fields.productsServices, "Office plans: weekly coffee\nBarista Kit");
  assert.deepEqual(fields.marketingGoals, ["Sales"]);
  assert.deepEqual(fields.suggestedHashtags, ["#coffee"]);
  const stored = bi.parseBrandIntelligence({ ...profile, identity: { ...profile.identity, summary: { value: "Stored", source: "user" } } });
  assert.equal(bi.fromLegacyBrand({ name: "Aurora", description: "old", intelligence: stored }).identity.summary.value, "Stored", "a stored profile wins over the flat fields");
});

test("brand profile copy exists in every language", () => {
  const keys = Object.keys(translations.en).filter(key => key.startsWith("brandIntel.") || key.startsWith("onboarding.stage.") || key.startsWith("onboarding.activate."));
  assert.ok(keys.length > 100);
  for (const [locale, messages] of Object.entries(translations)) for (const key of keys) assert.ok(messages[key], `${locale} ${key}`);
});
