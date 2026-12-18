// Canonical brand-profile values. Stored in English (agents and prompts read them); the UI translates them.
export const BRAND_TONES = [
  "Innovative & Visionary",
  "Authoritative & Executive",
  "Friendly & Conversational",
  "Educational & Practical",
  "Bold & Provocative",
  "Empathetic & Community-First",
] as const;

export const BRAND_INDUSTRIES = [
  "AI & Developer Infrastructure",
  "B2B SaaS",
  "E-Commerce & Consumer Brands",
  "Health, Fitness & Wellness",
  "Marketing Agency",
  "FinTech & Financial Services",
] as const;

export const MARKETING_GOALS = [
  "Brand awareness",
  "Lead generation",
  "Sales",
  "Community engagement",
  "Website traffic",
  "Customer education",
] as const;

// Models sometimes translate or rephrase fixed identifiers; map them back to the closest offered option.
export function closestOption(value: string, options: readonly string[]) {
  const words = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(word => word.length > 3);
  if (options.includes(value)) return value;
  const wanted = new Set(words(value));
  let best = "", score = 0;
  for (const option of options) {
    const overlap = words(option).filter(word => wanted.has(word)).length;
    if (overlap > score) { best = option; score = overlap; }
  }
  return best;
}
