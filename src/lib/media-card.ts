// Pure helpers shared by the media brief (also bundled for the browser) and the server-only video code.
// Keep this module free of Node and database imports: ContentStudioClient reaches it through brand-media-brief.

/** accent: the bar above the name; link: the URL colour (the brand accent reads better on the dark card). */
export interface EndCard { name: string; cta: string; url: string; accent: string; link: string; logoMediaId: number | null }

export function endCardText(card: Pick<EndCard, "name" | "cta" | "url">) {
  const url = card.url.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/$/, "");
  // The link has its own line, so it is removed from the call to action with the word that led to it ("Visit us at").
  const cta = card.cta.replace(/https?:\/\/\S+/gi, "").replace(/\s+/g, " ").trim().replace(/\s*(\b(at|on|en|in|em|auf|bei)\b|[:→\-–—])\s*$/i, "").trim();
  return { name: card.name.trim().slice(0, 40), cta: cta.slice(0, 90), url: url.slice(0, 48) };
}
/** Splits text into at most `max` lines of about `width` characters, at word boundaries. */
export function wrapLines(text: string, width: number, max = 2) {
  const lines: string[] = [];
  for (const word of text.split(" ").filter(Boolean)) {
    const last = lines.at(-1);
    if (last != null && (last + " " + word).length <= width) lines[lines.length - 1] = last + " " + word;
    else lines.push(word);
  }
  if (lines.length <= max) return lines;
  const kept = lines.slice(0, max);
  kept[max - 1] = kept[max - 1].replace(/[\s.,;:]*$/, "") + "…";
  return kept;
}
/** "pinity.uk" -> "Pinity": a readable name for a product known only by its link. */
export function nameFromUrl(url: string | null | undefined) {
  try {
    const host = new URL(url ?? "").hostname.replace(/^www\./, "").split(".")[0];
    return host ? host.charAt(0).toUpperCase() + host.slice(1) : "";
  } catch { return ""; }
}
/** Same site? Compares hosts without "www.". */
export function sameSite(a: string | null | undefined, b: string | null | undefined) {
  try { return new URL(a ?? "").hostname.replace(/^www\./, "") === new URL(b ?? "").hostname.replace(/^www\./, ""); } catch { return false; }
}
/** Brand colour for the accent line; anything that is not a 6-digit hex colour falls back to violet. */
export function endCardAccent(colour: string | undefined) {
  return /^#[0-9a-f]{6}$/i.test(colour ?? "") ? `0x${colour!.slice(1)}` : "0x7C3AED";
}

const URL_PATTERN = /https?:\/\/[^\s)"'<>\]]+/i;
/** The first link in a request, without trailing punctuation. */
export function firstUrl(text: string) {
  const match = text.match(URL_PATTERN)?.[0]?.replace(/[.,;:!?]+$/, "");
  try { return match ? new URL(match).toString() : null; } catch { return null; }
}
