import { lookup } from "node:dns";
import { isIP } from "node:net";
import http from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";

// Reads a customer's public website for brand discovery. The page is untrusted input: only public
// addresses are contacted (checked at connect time, so DNS rebinding cannot reach internal hosts),
// redirects are re-validated, and size, time and content type are bounded.

export interface WebsiteSnapshot { url: string; title: string; description: string; headings: string[]; text: string }

const MAX_BYTES = 1_500_000;
const MAX_REDIRECTS = 3;
const TEXT_LIMIT = 4000;

function ipv4Blocked(address: string) {
  const [a, b] = address.split(".").map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
}
export function isBlockedAddress(address: string): boolean {
  if (isIP(address) === 4) return ipv4Blocked(address);
  const value = address.toLowerCase().replace(/^\[|\]$/g, "");
  const mapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return ipv4Blocked(mapped[1]);
  return value === "::" || value === "::1" || /^f[cd]/.test(value) || /^fe[89ab]/.test(value) || value.startsWith("ff") || value.startsWith("64:ff9b:") || value.startsWith("2001:db8");
}
export const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "", 4);
    const list = addresses as { address: string; family: number }[];
    if (!list.length || list.some(item => isBlockedAddress(item.address))) {
      return callback(Object.assign(new Error("Website resolves to a non-public address."), { code: "EBLOCKED" }), "", 4);
    }
    if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: typeof list) => void)(null, list);
    callback(null, list[0].address, list[0].family);
  });
};

export function normalizeWebsiteUrl(input: string): URL | null {
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > 2000) return null;
  let url: URL;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`); } catch { return null; }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
  if (url.port && !["80", "443"].includes(url.port)) return null;
  if (!url.hostname.includes(".") || /(^|\.)(localhost|local|internal)$/i.test(url.hostname)) return null;
  if (isIP(url.hostname.replace(/^\[|\]$/g, "")) && isBlockedAddress(url.hostname)) return null;
  url.hash = "";
  return url;
}

function request(url: URL, deadline: number): Promise<{ status: number; location?: string; type: string; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    const timeout = Math.max(1, deadline - Date.now());
    const req = client.request(url, { method: "GET", lookup: publicLookup, timeout, headers: {
      "User-Agent": "POSTIF-AI brand discovery (+https://postifai.app)", Accept: "text/html,application/xhtml+xml", "Accept-Encoding": "identity",
    } }, res => {
      const status = res.statusCode ?? 0;
      const type = String(res.headers["content-type"] || "");
      if (status >= 300 && status < 400) { res.resume(); return resolve({ status, location: res.headers.location, type, body: Buffer.alloc(0) }); }
      const chunks: Buffer[] = []; let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BYTES) { chunks.push(chunk.subarray(0, chunk.length - (size - MAX_BYTES))); res.destroy(); return; }
        chunks.push(chunk);
      });
      res.on("close", () => resolve({ status, type, body: Buffer.concat(chunks) }));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(Object.assign(new Error("Website request timed out."), { name: "TimeoutError" })));
    req.on("error", reject);
    req.end();
  });
}

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };
function decode(text: string) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
    if (code[0] === "#") {
      const point = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : " ";
    }
    return entities[code.toLowerCase()] ?? match;
  });
}
export const clean = (text: string) => decode(text.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
// Attribute values may be double-quoted, single-quoted or unquoted (valid HTML).
export function attribute(tag: string, name: string) {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i"));
  return match ? match[1] ?? match[2] ?? match[3] : undefined;
}
function meta(html: string, name: string) {
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const key = attribute(tag, "(?:name|property)")?.toLowerCase();
    if (key === name) return clean(attribute(tag, "content") ?? "");
  }
  return "";
}
export function extractWebsiteContent(html: string, url: string): WebsiteSnapshot {
  const body = html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1>/gi, " ");
  const title = clean(body.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "") || meta(body, "og:title");
  const description = meta(body, "description") || meta(body, "og:description");
  const headings = [...body.matchAll(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/gi)].map(match => clean(match[1])).filter(text => text.length > 1 && text.length < 200);
  const main = body.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1] ?? body.match(/<body\b[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? body;
  const text = clean(main.replace(/<(nav|footer|header|form)\b[\s\S]*?<\/\1>/gi, " ").replace(/<\/(p|div|li|h\d|section|article|br)>/gi, ". "));
  return { url, title: title.slice(0, 200), description: description.slice(0, 500), headings: [...new Set(headings)].slice(0, 15), text: text.slice(0, TEXT_LIMIT) };
}

/** Fetches one public HTML page, following up to three re-validated redirects. Null when it cannot be read safely. */
export async function fetchPublicHtml(input: string, deadline: number): Promise<{ url: string; html: string } | null> {
  let url = normalizeWebsiteUrl(input);
  try {
    for (let hop = 0; url && hop <= MAX_REDIRECTS; hop++) {
      const response = await request(url, deadline);
      if (response.location) { url = normalizeWebsiteUrl(new URL(response.location, url).toString()); continue; }
      if (response.status !== 200 || !/text\/html|application\/xhtml\+xml/i.test(response.type)) return null;
      const charset = response.type.match(/charset=([\w-]+)/i)?.[1]?.toLowerCase();
      const html = new TextDecoder(charset && ["utf-8", "utf8", "iso-8859-1", "latin1", "windows-1252"].includes(charset) ? charset : "utf-8").decode(response.body);
      return { url: url.toString(), html };
    }
  } catch { /* Unreachable, blocked or slow pages are skipped. */ }
  return null;
}

/** Returns null when the site cannot be read safely; discovery then relies on the customer's own description. */
export async function readWebsiteSnapshot(input: string, timeoutMs = 6000): Promise<WebsiteSnapshot | null> {
  const page = await fetchPublicHtml(input, Date.now() + timeoutMs);
  if (!page) return null;
  const snapshot = extractWebsiteContent(page.html, page.url);
  return snapshot.title || snapshot.description || snapshot.text ? snapshot : null;
}
