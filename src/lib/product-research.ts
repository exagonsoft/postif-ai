import { createHash } from "node:crypto";
import { db } from "@/db";
import { aiUsageRecords } from "@/db/schema";
import { extractSiteImages, extractWebsiteContent, fetchPublicHtml, type SiteImage } from "./website-snapshot";
import { deadlineSignal } from "./worker-budget";
import { firstUrl } from "./media-card";

/**
 * Facts about the product a video promotes, so the director picks visuals that fit what the product really is.
 * A URL in the request is read directly (no AI cost). Otherwise, or when that page cannot be read, an OpenAI web
 * search identifies the product. Every failure returns no facts: research never blocks a video.
 */
export type ResearchSource = "website" | "web_search" | "none";
export const PRODUCT_RESEARCH_OPERATION = "AI Product Research";
export const RESEARCH_MODEL = "gpt-4o-mini";

export const RESEARCH_SYSTEM = [
  "Identify the specific product, app, company or offer that this social media video request promotes, and search the web for it.",
  "Reply with up to 8 short factual lines in English: what it is, what it does, who it is for, what its product or interface looks like, and its visual identity (colours, style) when a source describes it.",
  "Use only facts you found on the web for that exact product. If you cannot identify it with confidence, reply exactly UNKNOWN.",
  "When you found the product's own website, end with one last line exactly like: Official website: https://example.com",
].join("\n");

export { firstUrl };

type ProductPage = { facts: string; images: SiteImage[]; logo: string | null };
/** The product's own page: its words as facts, plus its pictures and logo for the video's first frame and end card. */
async function readProductPage(url: string, deadline: number): Promise<ProductPage | null> {
  const page = await fetchPublicHtml(url, Date.now() + Math.max(1000, Math.min(6000, deadline - Date.now() - 1000))).catch(() => null);
  if (!page) return null;
  const snapshot = extractWebsiteContent(page.html, page.url);
  const { images, logo } = extractSiteImages(page.html, page.url);
  if (!snapshot.title && !snapshot.description && !snapshot.text && !images.length) return null;
  const facts = [
    `Website: ${snapshot.url}`,
    snapshot.title && `Title: ${snapshot.title}`,
    snapshot.description && `Description: ${snapshot.description}`,
    snapshot.headings.length ? `Headings: ${snapshot.headings.slice(0, 10).join(" | ")}` : "",
    snapshot.text && `Page text: ${snapshot.text.slice(0, 2500)}`,
  ].filter(Boolean).join("\n");
  return { facts, images, logo };
}

function responseText(data: unknown) {
  const output = (data as { output?: { type?: string; content?: { type?: string; text?: string }[] }[] }).output ?? [];
  return output.filter(item => item.type === "message").flatMap(item => item.content ?? [])
    .filter(part => part.type === "output_text" && typeof part.text === "string").map(part => part.text!.trim()).join("\n").trim();
}

async function searchProduct(request: string, workspaceId: number, deadline: number) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return "";
  const send = (tool: string) => fetch("https://api.openai.com/v1/responses", {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: RESEARCH_MODEL, tools: [{ type: tool }], max_output_tokens: 600,
      input: [{ role: "system", content: RESEARCH_SYSTEM }, { role: "user", content: request.slice(0, 1500) }],
      safety_identifier: createHash("sha256").update(`postif-workspace:${workspaceId}`).digest("hex"),
    }),
    signal: deadlineSignal(deadline - 500, 15000),
  });
  let response = await send("web_search");
  // Accounts that only expose the earlier tool name still get a search.
  if (response.status === 400) response = await send("web_search_preview");
  if (!response.ok) return "";
  const data: unknown = await response.json();
  const tokens = Number((data as { usage?: { total_tokens?: unknown } }).usage?.total_tokens);
  // Included in the video price: recorded for cost tracking at no credits.
  await db.insert(aiUsageRecords, { workspaceId, userId: null, operation: PRODUCT_RESEARCH_OPERATION, billingMode: "managed", creditsUsed: 0,
    model: RESEARCH_MODEL, executionSource: "openai_live", tokensEstimate: Number.isSafeInteger(tokens) && tokens > 0 ? tokens : 0 });
  const text = responseText(data);
  return /^UNKNOWN\b/i.test(text) ? "" : text.slice(0, 2500);
}

export type ProductResearch = { facts: string; source: ResearchSource; images: SiteImage[]; logo: string | null };
export async function researchProduct(input: { request: string; workspaceId: number; deadline: number }): Promise<ProductResearch> {
  const url = firstUrl(input.request);
  if (url) {
    const page = await readProductPage(url, input.deadline);
    if (page) return { ...page, source: "website" };
  }
  const facts = await searchProduct(input.request, input.workspaceId, input.deadline).catch(() => "");
  if (!facts) return { facts: "", source: "none", images: [], logo: null };
  // The search names the official site: its pictures give the video a real first frame, when there is time to read it.
  const site = firstUrl(facts.match(/Official website:\s*(\S+)/i)?.[1] ?? "");
  const page = site && input.deadline - Date.now() > 3500 ? await readProductPage(site, input.deadline) : null;
  return { facts, source: "web_search", images: page?.images ?? [], logo: page?.logo ?? null };
}
