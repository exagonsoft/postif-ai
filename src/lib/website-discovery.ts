import { attribute, clean, extractWebsiteContent, fetchPublicHtml, normalizeWebsiteUrl } from "./website-snapshot";

// Bounded, same-domain discovery of a brand's public website. The homepage is read first; its links are
// ranked by what they are likely to say about the business (products, services, about, work, pricing, news)
// and only the best few are read, in parallel, under one deadline. Every page is untrusted data.

export const PAGE_KINDS = ["home", "products", "services", "about", "portfolio", "pricing", "blog", "other"] as const;
export type PageKind = (typeof PAGE_KINDS)[number];
export interface DiscoveredPage { url: string; kind: PageKind; title: string; description: string; headings: string[]; text: string }
export interface DiscoveredWebsite { url: string; pages: DiscoveredPage[]; socialLinks: string[]; languages: string[]; ctas: string[] }
export type PageFetcher = (url: string, deadline: number) => Promise<{ url: string; html: string } | null>;

export const DISCOVERY_LIMITS = { pages: 6, homeText: 4000, pageText: 2500, totalText: 14000, timeoutMs: 12000 } as const;

// Path and link words in the four supported languages (plus common English slugs used everywhere).
const KIND_WORDS: [Exclude<PageKind, "home" | "other">, number, RegExp][] = [
  ["products", 10, /\b(products?|apps?|games?|software|platforms?|shop|store|catalog(ue)?|collections?|tienda|productos?|juegos?|produkte?|spiele|produtos?|jogos?|loja)\b/i],
  ["services", 9, /\b(services?|solutions?|what-we-do|capabilities|offerings?|servicios?|soluciones|leistungen|loesungen|losungen|servicos?|solucoes)\b/i],
  ["about", 8, /\b(about(-us)?|company|who-we-are|our-story|story|mission|team|nosotros|quienes-somos|sobre(-nosotros|-nos)?|empresa|ueber-uns|uber-uns|unternehmen|quem-somos)\b/i],
  ["portfolio", 7, /\b(portfolio|work|projects?|case-studies|cases?|clients?|showcase|proyectos?|casos|referenzen|projekte|projetos?)\b/i],
  ["pricing", 6, /\b(pricing|plans|prices|precios|planes|preise|tarife|precos|planos)\b/i],
  ["blog", 3, /\b(blog|news|insights|articles|noticias|novedades|aktuelles|neuigkeiten|press)\b/i],
];
// Pages that say little about the business, or that a crawler should never open.
const SKIP = /\b(login|log-in|signin|sign-in|signup|sign-up|register|account|cart|carrito|carrinho|warenkorb|kasse|checkout|basket|privacy|terms|cookies?|legal|imprint|impressum|careers?|jobs|empleo|vagas|wp-admin|wp-login|feed|rss|tag|tags|author|page\/\d+|search|contact|contacto|kontakt|contato|privacidad|terminos|datenschutz|agb)\b/i;
const FILE = /\.(pdf|jpe?g|png|gif|svg|webp|zip|mp4|mp3|xml|json|txt|ico|css|js)$/i;
const SOCIAL_HOSTS = /(^|\.)(linkedin\.com|x\.com|twitter\.com|instagram\.com|facebook\.com|tiktok\.com|youtube\.com|pinterest\.[a-z.]+|threads\.(net|com)|github\.com)$/i;

const sameSite = (a: URL, b: URL) => a.hostname.replace(/^www\./i, "") === b.hostname.replace(/^www\./i, "");
const words = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function extractLinks(html: string, base: string) {
  const origin = new URL(base);
  const links: { url: string; text: string }[] = [];
  const social = new Set<string>();
  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = attribute(match[1], "href");
    if (!href || /^(mailto|tel|javascript|data):/i.test(href) || href.startsWith("#")) continue;
    let url: URL;
    try { url = new URL(href, origin); } catch { continue; }
    if (!["http:", "https:"].includes(url.protocol)) continue;
    url.hash = "";
    if (SOCIAL_HOSTS.test(url.hostname) && url.pathname.length > 1) { url.search = ""; social.add(url.toString().replace(/\/$/, "")); continue; }
    if (!sameSite(url, origin)) continue;
    url.search = "";
    links.push({ url: url.toString(), text: clean(match[2]).slice(0, 120) });
  }
  return { links, socialLinks: [...social].slice(0, 10) };
}

export function classifyLink(url: string, text: string): { kind: PageKind; score: number } | null {
  const path = new URL(url).pathname;
  if (path === "/" || SKIP.test(path) || FILE.test(path)) return null;
  const segments = path.split("/").filter(Boolean);
  const haystack = `${segments.join(" ")} ${words(text)}`;
  for (const [kind, weight, pattern] of KIND_WORDS) {
    // Section pages ("/case-studies") beat their detail pages ("/case-studies/x").
    if (pattern.test(segments.join(" ").replace(/-/g, " ")) || pattern.test(segments.join(" ")) || pattern.test(words(text))) return { kind, score: weight - (segments.length - 1) * 2 };
  }
  // A shallow page named like something on the homepage ("/kitchen-rivals") is usually an offering.
  return segments.length === 1 && haystack.length > 2 ? { kind: "other", score: 4 } : null;
}

/** Picks the pages worth reading: the best of each kind first, then the next best, within the page budget. */
export function rankLinks(links: { url: string; text: string }[], home: string, limit: number) {
  const seen = new Set([new URL(home).pathname.replace(/\/$/, "") || "/"]);
  const candidates: { url: string; kind: PageKind; score: number }[] = [];
  for (const link of links) {
    const path = new URL(link.url).pathname.replace(/\/$/, "") || "/";
    if (seen.has(path)) continue;
    const ranked = classifyLink(link.url, link.text);
    if (!ranked) continue;
    seen.add(path);
    candidates.push({ url: link.url, ...ranked });
  }
  candidates.sort((a, b) => b.score - a.score);
  const picked: typeof candidates = [];
  const perKind = new Map<PageKind, number>();
  for (let round = 0; round < 3 && picked.length < limit; round++) {
    for (const candidate of candidates) {
      if (picked.length >= limit) break;
      if (picked.includes(candidate) || (perKind.get(candidate.kind) ?? 0) !== round) continue;
      picked.push(candidate);
      perKind.set(candidate.kind, round + 1);
    }
  }
  return picked;
}

function ctasOf(html: string) {
  const found = new Set<string>();
  for (const match of html.matchAll(/<(a|button)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
    const isAction = match[1].toLowerCase() === "button" || /\b(btn|button|cta)\b/i.test(attribute(match[2], "class") ?? "");
    const label = clean(match[3]).replace(/[↗→›»]+/g, "").trim();
    if (isAction && label.length >= 3 && label.length <= 40 && !/^(menu|close|open|toggle|search)$/i.test(label)) found.add(label);
  }
  return [...found].slice(0, 8);
}

function pageFrom(html: string, url: string, kind: PageKind, limit: number): DiscoveredPage {
  const page = extractWebsiteContent(html, url);
  // Block-level breaks leave runs of ". . ." where layout elements were; they carry no meaning.
  const text = page.text.replace(/(\s*\.\s*){2,}/g, ". ").replace(/^\.\s*/, "").slice(0, limit);
  return { url, kind, title: page.title, description: page.description, headings: page.headings.slice(0, 12), text };
}
const languageOf = (html: string) => attribute(html.match(/<html\b[^>]*>/i)?.[0] ?? "", "lang")?.toLowerCase().slice(0, 12) || null;

/** Reads the homepage and up to five relevant same-site pages. Null when the homepage cannot be read. */
export async function discoverWebsite(input: string, options: { fetchPage?: PageFetcher; timeoutMs?: number; maxPages?: number } = {}): Promise<DiscoveredWebsite | null> {
  const fetchPage = options.fetchPage ?? fetchPublicHtml;
  const maxPages = Math.min(options.maxPages ?? DISCOVERY_LIMITS.pages, DISCOVERY_LIMITS.pages);
  const deadline = Date.now() + (options.timeoutMs ?? DISCOVERY_LIMITS.timeoutMs);
  const start = normalizeWebsiteUrl(input);
  if (!start) return null;
  // The homepage gets most of the time; the other pages share what is left.
  const home = await fetchPage(start.toString(), Math.min(deadline, Date.now() + 7000)).catch(() => null);
  if (!home) return null;
  const homeUrl = new URL(home.url);
  const homePage = pageFrom(home.html, home.url, "home", DISCOVERY_LIMITS.homeText);
  if (!homePage.title && !homePage.description && !homePage.text) return null;
  const { links, socialLinks } = extractLinks(home.html, home.url);
  const picked = rankLinks(links, home.url, maxPages - 1);
  const languages = new Set([languageOf(home.html)].filter((value): value is string => !!value));
  const results = await Promise.all(picked.map(async link => {
    const page = await fetchPage(link.url, deadline).catch(() => null);
    // A redirect off the site is not the brand's own content.
    if (!page || !sameSite(new URL(page.url), homeUrl)) return null;
    const language = languageOf(page.html);
    if (language) languages.add(language);
    return pageFrom(page.html, page.url, link.kind, DISCOVERY_LIMITS.pageText);
  }));
  const pages = [homePage];
  let budget = DISCOVERY_LIMITS.totalText - homePage.text.length;
  for (const page of results) {
    if (!page || !page.text || budget <= 200) continue;
    const text = page.text.slice(0, budget);
    budget -= text.length;
    pages.push({ ...page, text });
  }
  return { url: home.url, pages, socialLinks, languages: [...languages], ctas: ctasOf(home.html) };
}
