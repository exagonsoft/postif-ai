import { z } from "zod";
import { BRAND_TONES, MARKETING_GOALS, closestOption } from "./brand-profile-options";

// Structured brand intelligence: what the brand is, sells, to whom and how it speaks, plus an initial
// strategy. Pure and client-safe: the onboarding review, the brand page, the AI stages and the content
// generators all read the same shapes. Every fact records where it came from, so the UI can tell what was
// read on the website, what the customer said and what the AI only inferred. An empty value means unknown.

export const BRAND_SOURCES = ["website", "user", "inferred"] as const;
export type BrandSource = (typeof BRAND_SOURCES)[number];
export const BRAND_SECTIONS = ["identity", "offerings", "audience", "voice", "strategy"] as const;
export type BrandSection = (typeof BRAND_SECTIONS)[number];
export const OFFERING_STATUSES = ["available", "beta", "in_development", "discontinued", "unknown"] as const;
export type OfferingStatus = (typeof OFFERING_STATUSES)[number];
// Kept in step with SOCIAL_PLATFORM_SPECS; duplicated here so this module stays client-safe.
export const STRATEGY_PLATFORMS = ["linkedin", "x", "instagram", "facebook", "tiktok", "pinterest", "youtube", "threads"] as const;

export interface BrandFact { value: string; source: BrandSource }
export interface BrandOffering {
  id: string; name: string; description: string; category: string; url: string; audience: string;
  valueProposition: string; benefits: string[]; status: OfferingStatus; source: BrandSource; sourceUrls: string[];
  /** A library image of the product's logo, shown on the closing card of its videos. */
  logoMediaId?: number | null;
}
export interface BrandIdentity {
  summary: BrandFact; primaryIndustry: BrandFact; secondaryIndustries: string[]; businessModel: BrandFact;
  productCategories: string[]; customerSegments: string[]; positioning: BrandFact; valueProposition: BrandFact;
  mission: BrandFact; vision: BrandFact; differentiators: BrandFact[];
  /** A library image of the brand logo: the closing card uses it when the product has none. */
  logoMediaId?: number | null;
}
export interface BrandPersona { name: string; description: string; painPoints: string[]; motivations: string[] }
export interface BrandAudience {
  primary: BrandFact; secondary: string[]; personas: BrandPersona[]; painPoints: string[]; needs: string[];
  motivations: string[]; markets: BrandFact[]; languages: string[];
}
export interface BrandVoice {
  tone: string; personality: string[]; writingStyle: string; preferredTerms: string[]; avoid: string[]; guidelines: string[]; ctas: string[];
}
export interface BrandStrategy {
  objectives: string[]; summary: string; pillars: { name: string; why: string }[]; topics: string[];
  formats: { platform: string; formats: string[] }[]; channels: { platform: string; why: string }[]; hashtags: string[];
  frequency: string; distribution: { label: string; perWeek: number }[]; campaigns: { name: string; idea: string }[];
}
export interface BrandEvidence {
  websiteUrl: string; websiteRead: boolean; pages: { url: string; title: string; kind: string }[]; socialLinks: string[]; languages: string[];
}
export interface BrandIntelligence {
  version: 1; language: string; identity: BrandIdentity; offerings: BrandOffering[]; audience: BrandAudience;
  voice: BrandVoice; strategy: BrandStrategy; evidence: BrandEvidence;
  /** Sections the customer changed by hand; a full re-analysis keeps them. */
  edited: BrandSection[]; generatedAt: string | null;
}

// ---- Tolerant parsing. A model answer, or a stored profile, degrades field by field instead of failing whole.
const text = (max: number) => z.unknown().optional().transform(value => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max)
  : typeof value === "number" ? String(value) : "");
const list = (items: number, max: number) => z.unknown().optional().transform(value => {
  const raw = Array.isArray(value) ? value : typeof value === "string" && value.trim() ? value.split(/[,;\n]/) : [];
  const seen = new Set<string>();
  return raw.map(item => typeof item === "string" ? item.replace(/\s+/g, " ").trim().slice(0, max) : "")
    .filter(item => item && !seen.has(item.toLowerCase()) && seen.add(item.toLowerCase())).slice(0, items);
});
const records = <T extends z.ZodType>(item: T, items: number) => z.unknown().optional().transform(value =>
  (Array.isArray(value) ? value : []).map(entry => item.safeParse(entry)).filter(result => result.success).map(result => result.data as z.output<T>).slice(0, items));
const source = z.unknown().optional().transform(value => (BRAND_SOURCES as readonly unknown[]).includes(value) ? value as BrandSource : "inferred");
const fact = (max: number) => z.unknown().optional().transform((value): BrandFact => {
  if (typeof value === "string" || typeof value === "number") return { value: text(max).parse(value), source: "inferred" };
  const object = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return { value: text(max).parse(object.value), source: source.parse(object.source) };
});
const mediaId = z.unknown().optional().transform(value => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null);
const object = <T extends z.ZodRawShape>(shape: T) => z.unknown().optional().transform(value => z.object(shape).parse(value && typeof value === "object" && !Array.isArray(value) ? value : {}));

const offering = z.object({
  id: text(40), name: text(120), description: text(600), category: text(120), url: text(500), audience: text(300),
  valueProposition: text(400), benefits: list(6, 200), status: z.unknown().optional().transform(value => (OFFERING_STATUSES as readonly unknown[]).includes(value) ? value as OfferingStatus : "unknown"),
  source, sourceUrls: list(5, 500), logoMediaId: mediaId,
}).refine(item => item.name.length > 0);
export const identitySchema = object({
  summary: fact(1200), primaryIndustry: fact(120), secondaryIndustries: list(6, 80), businessModel: fact(300),
  productCategories: list(8, 80), customerSegments: list(8, 120), positioning: fact(500), valueProposition: fact(500),
  mission: fact(500), vision: fact(500), differentiators: records(fact(300), 6), logoMediaId: mediaId,
});
export const offeringsSchema = records(offering, 12);
export const audienceSchema = object({
  primary: fact(600), secondary: list(5, 200), personas: records(z.object({ name: text(80), description: text(400), painPoints: list(5, 200), motivations: list(5, 200) }).refine(item => !!item.name), 4),
  painPoints: list(8, 200), needs: list(8, 200), motivations: list(8, 200), markets: records(fact(120), 8), languages: list(6, 40),
});
export const voiceSchema = object({
  tone: text(60), personality: list(6, 60), writingStyle: text(500), preferredTerms: list(12, 60), avoid: list(12, 60),
  guidelines: list(8, 240), ctas: list(6, 80),
});
export const strategySchema = object({
  objectives: list(3, 60), summary: text(1500),
  pillars: records(z.object({ name: text(80), why: text(300) }).refine(item => !!item.name), 6), topics: list(12, 200),
  formats: records(z.object({ platform: text(20), formats: list(5, 80) }), 8), channels: records(z.object({ platform: text(20), why: text(300) }), 8),
  hashtags: list(12, 60), frequency: text(200),
  distribution: records(z.object({ label: text(80), perWeek: z.unknown().optional().transform(value => Math.max(0, Math.min(14, Math.round(Number(value) || 0)))) }).refine(item => !!item.label), 8),
  campaigns: records(z.object({ name: text(100), idea: text(500) }).refine(item => !!item.name), 4),
});
const evidenceSchema = object({
  websiteUrl: text(2000), websiteRead: z.unknown().optional().transform(value => value === true),
  pages: records(z.object({ url: text(500), title: text(200), kind: text(20) }), 8), socialLinks: list(10, 500), languages: list(6, 12),
});

/** Parses a stored or submitted profile; anything missing or malformed becomes empty. */
export const brandIntelligenceSchema = object({
  version: z.unknown().optional().transform(() => 1 as const), language: text(12),
  identity: identitySchema, offerings: offeringsSchema, audience: audienceSchema, voice: voiceSchema, strategy: strategySchema,
  evidence: evidenceSchema,
  edited: z.unknown().optional().transform(value => (Array.isArray(value) ? value : []).filter((item): item is BrandSection => (BRAND_SECTIONS as readonly unknown[]).includes(item))),
  generatedAt: z.unknown().optional().transform(value => typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : null),
});
export function parseBrandIntelligence(value: unknown): BrandIntelligence { return brandIntelligenceSchema.parse(value) as BrandIntelligence }
export function emptyBrandIntelligence(language = "en"): BrandIntelligence {
  const empty = parseBrandIntelligence({});
  return { ...empty, language, voice: normalizeVoice(empty.voice) };
}
export const SECTION_SCHEMAS = { identity: identitySchema, offerings: offeringsSchema, audience: audienceSchema, voice: voiceSchema, strategy: strategySchema } as const;

// ---- Validation against what was actually read. This is the guard against invented products and claims.
const normalize = (value: string) => value.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** The name as written, or (for a name the model reworded) every word of three or more letters present. */
const mentions = (haystack: string, name: string) => {
  const needle = normalize(name), padded = ` ${haystack} `;
  if (needle.length < 2) return false;
  if (padded.includes(` ${needle} `)) return true;
  const words = needle.split(" ").filter(word => word.length >= 3);
  return words.length > 1 && words.every(word => padded.includes(` ${word} `));
};
const slug = (value: string) => normalize(value).replace(/ /g, "-").slice(0, 40) || "offering";

export interface EvidenceContext { websiteText: string; notes: string; pageUrls: string[]; websiteUrl: string; websiteRead: boolean }
export function evidenceOf(profile: BrandIntelligence): EvidenceContext {
  return { websiteText: "", notes: "", pageUrls: profile.evidence.pages.map(page => page.url), websiteUrl: profile.evidence.websiteUrl, websiteRead: profile.evidence.websiteRead };
}

/** "website" needs pages that were read; in a generated section, "user" needs words the customer actually wrote. */
function grounded(item: BrandFact, websiteRead: boolean, hasNotes = true, websiteText?: string): BrandFact {
  if (!item.value) return { value: "", source: "inferred" };
  if (item.source === "website" && !websiteRead) return { ...item, source: "inferred" };
  // Models sometimes label website facts as the customer's: without notes, it can only be the website or an inference.
  if (item.source === "user" && !hasNotes) return websiteRead && usesWords(item.value, websiteText) ? { ...item, source: "website" } : { ...item, source: "inferred" };
  return item;
}

/**
 * Enforces the evidence rules on a generated (or submitted) profile section:
 * - "website" is only allowed when pages were actually read;
 * - an offering must be named on a page that was read or in the customer's own words, otherwise it is dropped;
 * - source URLs must be pages that were read; offering URLs must stay on the brand's site.
 */
export function groundOfferings(items: BrandOffering[], context: EvidenceContext, mode: "generated" | "submitted" = "generated"): BrandOffering[] {
  const site = normalize(context.websiteText), notes = normalize(context.notes);
  const host = (() => { try { return new URL(context.websiteUrl).hostname.replace(/^www\./, "") } catch { return "" } })();
  const seen = new Set<string>();
  const result: BrandOffering[] = [];
  for (const item of items) {
    const key = normalize(item.name);
    if (!key || seen.has(key)) continue;
    const onSite = !!site && mentions(site, item.name), inNotes = !!notes && mentions(notes, item.name);
    // A generated offering must be named in the evidence. A submitted one was reviewed by the customer, who
    // may add their own; only a "website" claim without a website read is downgraded.
    const origin: BrandSource | null = mode === "submitted"
      ? (item.source === "website" && !context.websiteRead ? "inferred" : item.source)
      : onSite ? "website" : inNotes ? "user" : null;
    if (!origin) continue;
    seen.add(key);
    let url = "";
    try { const parsed = new URL(item.url); if (host && parsed.hostname.replace(/^www\./, "").endsWith(host) && /^https?:$/.test(parsed.protocol)) url = parsed.toString() } catch { /* not a URL */ }
    result.push({ ...item, id: item.id || slug(item.name), url, source: origin,
      sourceUrls: item.sourceUrls.filter(link => context.pageUrls.includes(link)).slice(0, 5) });
  }
  return result;
}

/**
 * A claim (a differentiator, a market) labelled as coming from the website must use the website's words: at least
 * half of its longer words must appear in the text read. Otherwise it is shown as an AI inference, never as a fact.
 */
function usesWords(value: string, websiteText?: string) {
  if (!websiteText) return false;
  const words = normalize(value).split(" ").filter(word => word.length >= 4);
  const text = ` ${normalize(websiteText)} `;
  return words.length > 0 && words.filter(word => text.includes(` ${word}`)).length * 2 >= words.length;
}
function supported(item: BrandFact, websiteText?: string): BrandFact {
  if (item.source !== "website" || websiteText === undefined) return item;
  return usesWords(item.value, websiteText) ? item : { ...item, source: "inferred" };
}

/** websiteText is given for freshly generated sections, so claims can be checked against what was read. */
export function groundIdentity(identity: BrandIdentity, websiteRead: boolean, websiteText?: string, hasNotes = true): BrandIdentity {
  const g = (item: BrandFact) => grounded(item, websiteRead, hasNotes, websiteText);
  return { ...identity, summary: g(identity.summary), primaryIndustry: g(identity.primaryIndustry), businessModel: g(identity.businessModel),
    positioning: g(identity.positioning), valueProposition: g(identity.valueProposition), mission: g(identity.mission), vision: g(identity.vision),
    differentiators: identity.differentiators.map(g).filter(item => item.value).map(item => supported(item, websiteText)) };
}
export function groundAudience(audience: BrandAudience, websiteRead: boolean, websiteText?: string, hasNotes = true): BrandAudience {
  return { ...audience, primary: grounded(audience.primary, websiteRead, hasNotes, websiteText),
    markets: audience.markets.map(item => grounded(item, websiteRead, hasNotes, websiteText)).filter(item => item.value).map(item => supported(item, websiteText)) };
}
export function normalizeVoice(voice: BrandVoice): BrandVoice {
  return { ...voice, tone: closestOption(voice.tone, BRAND_TONES) || "Friendly & Conversational" };
}
export function normalizeStrategy(strategy: BrandStrategy): BrandStrategy {
  const platform = (value: string) => { const id = value.toLowerCase().replace(/^twitter$/, "x"); return (STRATEGY_PLATFORMS as readonly string[]).includes(id) ? id : "" };
  return {
    ...strategy,
    objectives: [...new Set(strategy.objectives.map(goal => closestOption(goal, MARKETING_GOALS)).filter(Boolean))].slice(0, 3),
    hashtags: [...new Set(strategy.hashtags.map(tag => `#${tag.replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "")}`).filter(tag => tag.length > 2))].slice(0, 10),
    formats: strategy.formats.map(item => ({ ...item, platform: platform(item.platform) })).filter(item => item.platform && item.formats.length),
    channels: strategy.channels.map(item => ({ ...item, platform: platform(item.platform) })).filter(item => item.platform),
  };
}

/** Applies every evidence rule to a whole profile. Used on AI output and on anything a client submits. */
export function groundBrandIntelligence(profile: BrandIntelligence, context: EvidenceContext, mode: "generated" | "submitted" = "generated"): BrandIntelligence {
  const websiteRead = context.websiteRead;
  return { ...profile, identity: groundIdentity(profile.identity, websiteRead), offerings: groundOfferings(profile.offerings, context, mode),
    audience: groundAudience(profile.audience, websiteRead), voice: normalizeVoice(profile.voice), strategy: normalizeStrategy(profile.strategy) };
}

// ---- Merging. Regenerating one section never touches the others; a full re-analysis keeps edited sections
// and offerings the customer added or confirmed.
export function mergeSection<S extends BrandSection>(current: BrandIntelligence, section: S, generated: BrandIntelligence[S]): BrandIntelligence {
  const edited = current.edited.filter(item => item !== section);
  // Logos are chosen by the customer, never generated: a regenerated section keeps them.
  if (section === "identity") return { ...current, identity: { ...(generated as BrandIdentity), logoMediaId: current.identity.logoMediaId ?? null }, edited };
  if (section !== "offerings") return { ...current, [section]: generated, edited };
  const keep = current.offerings.filter(item => item.source === "user");
  const names = new Set(keep.map(item => normalize(item.name)));
  const logos = new Map(current.offerings.filter(item => item.logoMediaId).map(item => [normalize(item.name), item.logoMediaId]));
  const fresh = (generated as BrandOffering[]).filter(item => !names.has(normalize(item.name))).map(item => ({ ...item, logoMediaId: item.logoMediaId ?? logos.get(normalize(item.name)) ?? null }));
  return { ...current, offerings: [...keep, ...fresh].slice(0, 12), edited };
}
export function mergeAnalysis(current: BrandIntelligence | null, fresh: BrandIntelligence): BrandIntelligence {
  if (!current) return fresh;
  let merged: BrandIntelligence = { ...fresh, edited: current.edited };
  for (const section of current.edited) merged = { ...merged, [section]: current[section] };
  if (!current.edited.includes("identity")) merged = { ...merged, identity: { ...merged.identity, logoMediaId: current.identity.logoMediaId ?? null } };
  if (!current.edited.includes("offerings")) merged = { ...mergeSection({ ...merged, offerings: current.offerings }, "offerings", fresh.offerings), edited: current.edited };
  return merged;
}

// ---- Compatibility with the flat brand fields older screens, agents and media briefs read.
export function legacyBrandFields(profile: BrandIntelligence) {
  const offerLines = profile.offerings.map(item => item.description ? `${item.name}: ${item.description}` : item.name);
  return {
    industry: profile.identity.primaryIndustry.value.slice(0, 200),
    description: profile.identity.summary.value.slice(0, 4000),
    productsServices: offerLines.join("\n").slice(0, 4000),
    targetAudience: profile.audience.primary.value.slice(0, 2000),
    brandVoice: [profile.voice.personality.join(", "), profile.voice.writingStyle].filter(Boolean).join(". ").slice(0, 1000),
    tone: profile.voice.tone || "Friendly & Conversational",
    marketingGoals: profile.strategy.objectives,
    contentPillars: profile.strategy.pillars.map(item => item.name),
    suggestedHashtags: profile.strategy.hashtags,
  };
}
export function hasIntelligence(profile: BrandIntelligence | null | undefined): profile is BrandIntelligence {
  return !!profile && (!!profile.identity.summary.value || profile.offerings.length > 0 || !!profile.audience.primary.value);
}

/** A compact brief the content generators receive, so every post starts from the same understanding of the brand. */
export function brandBrief(brand: {
  name: string; industry?: string; description?: string; productsServices?: string; targetAudience?: string; brandVoice?: string;
  tone?: string; contentPillars?: string[]; intelligence?: unknown;
}, offeringId?: string | null) {
  const profile = brand.intelligence ? parseBrandIntelligence(brand.intelligence) : null;
  const line = (label: string, value: string | undefined) => value?.trim() ? `${label}: ${value.trim()}` : "";
  if (!hasIntelligence(profile)) {
    return [line("Brand", brand.name), line("Industry", brand.industry), line("About", brand.description), line("Products and services", brand.productsServices),
      line("Audience", brand.targetAudience), line("Voice", brand.brandVoice), line("Tone", brand.tone), line("Content pillars", brand.contentPillars?.join(", "))]
      .filter(Boolean).join("\n").slice(0, 2500);
  }
  const focus = offeringId ? profile.offerings.find(item => item.id === offeringId) : undefined;
  const { identity, audience, voice, strategy } = profile;
  return [
    line("Brand", brand.name),
    line("Industry", [identity.primaryIndustry.value, ...identity.secondaryIndustries].filter(Boolean).join(", ")),
    line("About", identity.summary.value), line("Value proposition", identity.valueProposition.value), line("Positioning", identity.positioning.value),
    line("Differentiators", identity.differentiators.map(item => item.value).join("; ")),
    focus ? [line("Focus offering", `${focus.name}${focus.category ? ` (${focus.category})` : ""}`), line("Offering description", focus.description),
      line("Offering value", focus.valueProposition), line("Offering benefits", focus.benefits.join("; ")), line("Offering audience", focus.audience),
      line("Offering status", focus.status !== "unknown" ? focus.status.replace("_", " ") : ""), line("Offering link", focus.url)].filter(Boolean).join("\n")
      : line("Offerings", profile.offerings.slice(0, 8).map(item => item.name + (item.category ? ` (${item.category})` : "")).join("; ")),
    line("Audience", [audience.primary.value, ...audience.secondary].filter(Boolean).join("; ")), line("Audience pain points", audience.painPoints.slice(0, 5).join("; ")),
    line("Tone", voice.tone), line("Personality", voice.personality.join(", ")), line("Writing style", voice.writingStyle),
    line("Preferred terms", voice.preferredTerms.join(", ")), line("Avoid", voice.avoid.join(", ")), line("Guidelines", voice.guidelines.slice(0, 5).join("; ")),
    line("Calls to action", voice.ctas.join("; ")), line("Content pillars", strategy.pillars.map(item => item.name).join(", ")),
  ].filter(Boolean).join("\n").slice(0, 3000);
}

/** Opens a brand saved before structured intelligence existed, keeping every value it had as the customer's own. */
export function fromLegacyBrand(brand: {
  name: string; websiteUrl?: string; industry?: string; description?: string; productsServices?: string; targetAudience?: string;
  brandVoice?: string; tone?: string; marketingGoals?: string[]; contentPillars?: string[]; suggestedHashtags?: string[]; intelligence?: unknown;
}, language = "en"): BrandIntelligence {
  if (brand.intelligence) return parseBrandIntelligence(brand.intelligence);
  const profile = emptyBrandIntelligence(language);
  const own = (value?: string): BrandFact => ({ value: (value ?? "").trim(), source: "user" });
  profile.identity.summary = own(brand.description);
  profile.identity.primaryIndustry = own(brand.industry);
  profile.audience.primary = own(brand.targetAudience);
  profile.voice.tone = (BRAND_TONES as readonly string[]).includes(brand.tone ?? "") ? brand.tone! : "Friendly & Conversational";
  profile.voice.writingStyle = (brand.brandVoice ?? "").trim();
  // Older profiles kept offerings as free text, one per line or comma-separated "Name: description".
  profile.offerings = (brand.productsServices ?? "").split(/\n+/).map(line => line.trim()).filter(Boolean).slice(0, 12).map((line, index) => {
    const [name, ...rest] = line.split(/:\s+/);
    return { id: `legacy-${index + 1}`, name: name.slice(0, 120), description: rest.join(": ").slice(0, 600), category: "", url: "", audience: "",
      valueProposition: "", benefits: [], status: "unknown" as const, source: "user" as const, sourceUrls: [] };
  });
  profile.strategy = normalizeStrategy({ ...profile.strategy, objectives: brand.marketingGoals ?? [],
    pillars: (brand.contentPillars ?? []).map(name => ({ name, why: "" })), hashtags: brand.suggestedHashtags ?? [] });
  profile.evidence.websiteUrl = brand.websiteUrl ?? "";
  return profile;
}
