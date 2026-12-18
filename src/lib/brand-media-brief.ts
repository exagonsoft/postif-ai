import type { BrandIntelligence, BrandOffering } from "./brand-intelligence";
import { endCardAccent, firstUrl, nameFromUrl, sameSite, type EndCard } from "./media-card";

const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };
/**
 * The product a media request promotes: the one chosen in the Studio, otherwise a product of the brand profile
 * whose site the request links to or whose name it mentions.
 */
export function promotedOffering(intelligence: BrandIntelligence | null, offeringId: string | undefined, request: string): BrandOffering | undefined {
  const offerings = intelligence?.offerings ?? [];
  const chosen = offeringId ? offerings.find(item => item.id === offeringId) : undefined;
  if (chosen) return chosen;
  const linked = host(firstUrl(request) ?? "");
  const text = request.toLowerCase();
  return offerings.find(item => (linked && item.url && host(item.url) === linked) || (item.name.length > 2 && text.includes(item.name.toLowerCase())));
}
/** Closing card of a video: the product (or brand) name, its logo and link, and the Studio call to action. */
export function closingCard(brand: { name: string; websiteUrl?: string; colorPrimary: string; colorAccent: string; intelligence?: BrandIntelligence | null },
  product: BrandOffering | undefined, media: { brief?: string; cta?: string }): EndCard {
  // A link to another site in the request means it promotes that product, not the brand itself: close with its name.
  const link = firstUrl(media.brief ?? "");
  const linked = !product && link && !sameSite(link, brand.websiteUrl) ? nameFromUrl(link) : "";
  return {
    name: product?.name || linked || brand.name, cta: media.cta ?? "", url: product?.url || link || brand.websiteUrl || "",
    accent: endCardAccent(brand.colorPrimary), link: endCardAccent(brand.colorAccent),
    logoMediaId: product?.logoMediaId ?? brand.intelligence?.identity.logoMediaId ?? null,
  };
}

export const MEDIA_LANGUAGES = ["English", "Spanish", "French", "German", "Portuguese"] as const;
export type MediaLanguage = (typeof MEDIA_LANGUAGES)[number];

type Brand = {
  name: string; industry: string; description: string; productsServices: string;
  targetAudience: string; brandVoice: string; tone: string; colorPrimary: string;
  colorAccent: string; marketingGoals: string[]; contentPillars: string[];
};
export function buildBrandMediaBrief(input: {
  kind: "image" | "video" | "gif"; request?: string; product?: BrandOffering; topic: string; title: string; text: string;
  platforms: string[]; workspaceName: string; brand: Brand; language?: MediaLanguage;
}) {
  const { brand, kind, platforms } = input;
  const portrait = platforms.some(platform => ["instagram", "tiktok", "pinterest"].includes(platform));
  const aspectRatio = portrait ? "9:16" : kind === "image" && !platforms.includes("youtube") ? "1:1" : "16:9";
  const short = (text: string, max: number) => text.trim().slice(0, max);
  // Provider brief is built exclusively from persisted brand/workspace context and post content.
  const request = input.request?.trim();
  const prompt = [
    // The user's own request leads and is never shortened by the brand details that follow.
    request && `Creative request from the user. Follow it faithfully; it takes priority over everything below:\n${request.slice(0, 2000)}`,
    // Worded as context: a bare "Post <title>" line was painted as a "Post:" headline.
    `${request ? "The post is about" : `Create ${kind === "gif" ? "a seamless looping animation for a GIF" : `a social ${kind}`} about`} ${short(input.topic || input.title, 120)}.`,
    input.language && (kind === "image"
      ? `Use ${input.language} for all visible text. Translate source wording if needed; preserve brand names.`
      : `Post language: ${input.language} (for the alt text; keep the clip free of visible text).`),
    `Post context: ${short(input.text, 400)}.`,
    input.product && [`Product promoted: ${input.product.name}${input.product.category ? ` (${input.product.category})` : ""}.`, input.product.description && `What it is: ${short(input.product.description, 300)}.`,
      input.product.valueProposition && `Value: ${short(input.product.valueProposition, 200)}.`, input.product.benefits.length ? `Benefits: ${short(input.product.benefits.join("; "), 200)}.` : "",
      input.product.url && `Product site: ${input.product.url}`].filter(Boolean).join(" "),
    request && "Brand context below: use it only where it fits the request (colours when the request names none).",
    `Brand: ${short(brand.name, 70)}. Workspace: ${short(input.workspaceName, 60)}. Industry: ${short(brand.industry, 60)}.`,
    `Brand identity: ${short(brand.description, 110)}. Products/services: ${short(brand.productsServices, 100)}.`,
    `Audience: ${short(brand.targetAudience, 100)}. Voice: ${short(brand.brandVoice, 80)}. Tone: ${short(brand.tone, 50)}.`,
    `Use brand colors ${brand.colorPrimary} and ${brand.colorAccent}. Channels: ${platforms.join(", ")}. Format: ${aspectRatio}.`,
    `Goals: ${short(brand.marketingGoals.join(", "), 70)}. Themes: ${short(brand.contentPillars.join(", "), 70)}.`,
    "Use a clear visual concept aligned with the topic. Avoid invented logos, claims, and tiny text.",
  ].filter(Boolean).join("\n");
  return { kind, aspectRatio, prompt: prompt.slice(0, 4000) };
}
