import { z } from "zod";
import { AIRequestError } from "./ai-engine";
import { WorkflowError } from "./post-policy";
import { BRAND_SECTIONS, mergeAnalysis, mergeSection, parseBrandIntelligence, type BrandIntelligence } from "./brand-intelligence";
import { analyzeBrand, buildBrandStrategy, regenerateBrandSection, websiteInput } from "./brand-discovery";
import { discoverWebsite, type DiscoveredWebsite } from "./website-discovery";

// Request handling shared by onboarding (/api/onboarding) and the brand page (/api/brand-intelligence).
// Each action is one real stage the UI reports: reading the website (free), analysing the brand,
// building the strategy, or regenerating one section. Callers check who may act on which workspace.

export const DISCOVERY_ACTIONS = ["read_website", "analyze", "strategy", "regenerate"] as const;
export type DiscoveryAction = (typeof DISCOVERY_ACTIONS)[number];

const common = {
  brandName: z.string().trim().min(1, "Brand name is required.").max(300),
  websiteUrl: z.string().trim().max(2000).default(""),
  notes: z.string().trim().max(4000).default(""),
};
const platforms = z.array(z.string().max(20)).max(8).default([]);
const inputs = {
  read_website: z.object({ websiteUrl: z.string().trim().min(1).max(2000) }),
  analyze: z.object({ ...common, website: websiteInput.nullable().default(null), previous: z.unknown().optional() }),
  strategy: z.object({ brandName: common.brandName, profile: z.unknown(), platforms }),
  regenerate: z.object({ ...common, section: z.enum(BRAND_SECTIONS), website: websiteInput.nullable().default(null), profile: z.unknown(), platforms }),
};

// Missing or unusable AI access is an expected state during setup: the UI falls back to manual editing.
const UNAVAILABLE = /^(Configure a valid OpenAI key|Managed OpenAI is not configured|Insufficient AI credits|Managed AI is temporarily paused)/;

export async function runDiscoveryAction(action: DiscoveryAction, body: unknown, context: { workspaceId: number; userId: number; locale: string; requestKey?: string }) {
  try {
    if (action === "read_website") {
      const { websiteUrl } = inputs.read_website.parse(body);
      const website = await discoverWebsite(websiteUrl);
      return { status: 200, body: { ok: true, website } };
    }
    const stage = { workspaceId: context.workspaceId, userId: context.userId, requestKey: context.requestKey };
    if (action === "analyze") {
      const input = inputs.analyze.parse(body);
      const { profile, meta, failedSections } = await analyzeBrand(stage, { ...input, language: context.locale, website: input.website as DiscoveredWebsite | null });
      // A repeated analysis keeps the sections the customer edited and the offerings they added, and a section
      // that could not be produced this time keeps its previous content.
      const previous = input.previous === undefined || input.previous === null ? null : parseBrandIntelligence(input.previous);
      let merged = mergeAnalysis(previous, profile);
      if (previous) for (const section of failedSections) merged = { ...merged, [section]: previous[section] };
      return { status: 200, body: { ok: true, profile: merged, failedSections, meta } };
    }
    if (action === "strategy") {
      const input = inputs.strategy.parse(body);
      const profile = parseBrandIntelligence(input.profile);
      const { strategy, meta } = await buildBrandStrategy(stage, { brandName: input.brandName, language: context.locale, profile, preferredPlatforms: input.platforms });
      return { status: 200, body: { ok: true, strategy, meta } };
    }
    const input = inputs.regenerate.parse(body);
    const profile: BrandIntelligence = parseBrandIntelligence(input.profile);
    let website = input.website as DiscoveredWebsite | null;
    // Sections built from the site re-read it when the client no longer holds the pages (the brand page).
    const siteUrl = input.websiteUrl || profile.evidence.websiteUrl;
    if (!website && siteUrl && input.section !== "strategy" && input.section !== "voice") website = await discoverWebsite(siteUrl);
    const { value, meta } = await regenerateBrandSection(stage, input.section, { ...input, websiteUrl: siteUrl, language: context.locale, website, profile, preferredPlatforms: input.platforms });
    const updated = mergeSection(profile, input.section, value as never);
    if (website && input.section !== "strategy") updated.evidence = { ...updated.evidence, websiteUrl: website.url, websiteRead: true,
      pages: website.pages.map(({ url, title, kind }) => ({ url, title, kind })), socialLinks: website.socialLinks, languages: website.languages };
    return { status: 200, body: { ok: true, profile: updated, section: input.section, meta } };
  } catch (error) {
    if (error instanceof AIRequestError) return { status: error.status, body: { error: error.message, code: error.code, safeToRetry: error.safeToRetry } };
    if (error instanceof WorkflowError) return { status: error.status, body: { error: error.message, ...(UNAVAILABLE.test(error.message) ? { code: "AI_UNAVAILABLE" } : {}) } };
    if (error instanceof z.ZodError) return { status: 400, body: { error: error.issues[0]?.message || "Invalid brand details." } };
    if (error instanceof Error && UNAVAILABLE.test(error.message)) return { status: 409, body: { error: error.message, code: "AI_UNAVAILABLE" } };
    // The client keeps one key per request content, so this only happens to a tampered or stale client.
    if (error instanceof Error && /already used for different content/.test(error.message)) return { status: 409, body: { error: "This request was already sent with different details. Try again.", code: "AI_REQUEST_KEY_REUSED" } };
    throw error;
  }
}
