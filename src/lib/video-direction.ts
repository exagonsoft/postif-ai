import { createHash } from "node:crypto";
import { z } from "zod";
import { executeStructured } from "./ai-engine";
import { narrationWordLimit } from "./video-narration";

/**
 * First layer of video generation: a language model turns the post text (or a brand brief) into what the media
 * models can follow. With the image-first pipeline (Runway gen4_turbo) it writes a still keyframe for the image
 * model and the motion for the video model; with text-to-video (gen4.5) it writes one complete shot.
 * Video models do best with one concrete scene told visually, written positively and with no words to render.
 */
export const VIDEO_DIRECTION_SYSTEM = [
  "You are a director preparing one silent clip for a social media post. Its length in seconds is given in durationSeconds. Plan ONE continuous take that fills that time.",
  "The request often starts with a creative brief written by the user. When it describes the visuals, follow it faithfully: keep its subjects, setting, transformations, camera movement, lighting, colours, style and exclusions. Rewrite it for the video model; never swap its idea for another one. A transformation (for example chaos becoming order) happens within the take.",
  "Turn exclusions into what is there instead: no people means a scene of only objects, light and space; no text means shapes and abstract symbols.",
  "Only when the request is vague, invent one concrete filmable moment that expresses the topic.",
  "If the request names a product, the product is the subject; the brand details are background context only.",
  "productFacts, when present, come from the product's own website or a web search. Turn at least two concrete details from them into things the viewer sees (for example: tabs pinned as glowing cards on a board, a search bar that finds one instantly, the same board appearing on a laptop and a phone), so the clip shows what this product does rather than a generic idea. Keep the user's requested look. Never add facts beyond them.",
  "images, when attached, are real pictures from the product's own website, described in imageNotes in the same order (index from 0). Set frame to the index of the one that best shows the product itself (its app, interface or dashboard, the physical product, or its hero illustration) and works as the opening frame of the clip. Never choose a logo alone, a portrait of a person, an icon or a decorative pattern. Use -1 when there are no images or none fits.",
  "When you choose a frame, the clip starts from that exact picture, shown whole over a blurred copy of itself. motion (30 to 80 words) then tells an image-to-video model how that picture comes alive, following the request's idea, mood and camera: keep the whole picture in view for the entire clip (video models garble small text seen up close, so the camera never moves into the screen: at most a slight push-in of about 10 percent, a gentle orbit or a parallax drift) and animate around the product (light sweeps, glows, particles, elements from the request flying in and settling into it). The product stays as it is, sharp, recognisable and stable; it never morphs into something else. A transformation the request asks for (such as chaos becoming order) is told by the elements around the product and ends on the product, clean and centred. Text already in that picture may stay; add none. Describe what you see in the chosen picture so the motion fits it.",
  "Answer only with JSON: {\"frame\": number, \"scene\": string, \"keyframe\": string, \"motion\": string, \"altText\": string, \"narration\": string, \"hook\": string}. Write scene, keyframe and motion in English. scene is always written in full: it is used when the picture cannot be loaded.",
  "narration (only when format is \"video clip\"; empty for a GIF): the voice-over read over the clip, at most narrationWords words, in the language of the request field. One or two short spoken sentences that say what the product does for the viewer and end with a light call to action; use the product or brand name, never a web address, hashtag, emoji or abbreviation that sounds odd read aloud. Only facts from the request or productFacts.",
  "hook (only when format is \"video clip\"; empty for a GIF): two to six words shown on screen during the first two seconds to stop the scroll, in the language of the request field: a question, a bold promise or the pain it solves. No hashtags, emojis or web addresses. It is drawn by the app, so it may be text even though the clip itself has none.",
  "Shared rules:",
  "- Describe only what should appear. Never use negative wording such as no, without, avoid or don't: the model may draw what is named.",
  "- Nothing to read anywhere: no text, letters, numbers, captions, signs, interfaces, screens with readable content or logos.",
  "- Colours: use the ones the request names; otherwise the brand colours, as named colours (for example deep violet, bright cyan), never as hex codes.",
  "- Show people only if the request explicitly asks for them (a product ad about software shows the product idea, not someone at a desk). Describe them by look only (age range, clothing, expression); never name or hint at real or famous people, and never write words like generic or non-famous. Never invent products, claims, awards or results that are not in the request.",
  "- Plain sentences in present tense. No lists, headings or quotation marks.",
  "scene (60 to 120 words): the whole take for a text-to-video model. Camera movement and framing first, then the setting, then the subject and what happens over time in order, then lighting, colour palette, mood and visual style.",
  "keyframe (40 to 80 words): the first frame as a still photograph for an image model. Framing and lens, setting, subject and pose at the start of the action, lighting, colour palette and style. Photorealistic unless the request asks for another style. Leave room around the subject for movement.",
  "motion (15 to 50 words): only what moves and changes after that frame, for an image-to-video model: the camera movement and how the subject moves or transforms. Do not describe the look of the scene again.",
  "- Portrait 9:16: close or medium framing with the subject centred. Landscape 16:9: wider framing is fine.",
  "- Only when format is \"looping GIF\": begin scene and motion with \"Locked-off static camera:\" (no zoom, pan or dolly) and use one gentle repeating motion that ends where it starts, so the loop is seamless.",
  "- When format is \"video clip\" the take does not loop: use the camera movement the request asks for (dynamic means a clear move such as a sweeping dolly, orbit or push-in), otherwise a slow purposeful move.",
  "altText: one sentence describing the clip for screen readers, written in the language of the request field (a Spanish request gets Spanish altText, a Portuguese one Portuguese, and so on), never in English unless the request is English.",
].join("\n");

const text = (max: number) => z.string().trim().min(10).transform(value => value.replace(/\s+/g, " ").slice(0, max));
const direction = z.object({
  // Index of the chosen website picture; anything else (missing, text, out of range) means none.
  frame: z.unknown().optional().transform(value => { const index = Number(value); return Number.isInteger(index) && index >= 0 ? index : -1; }),
  scene: text(1000),
  keyframe: text(1000),
  motion: text(1000),
  // A missing alt text must not discard the shot; the asset then keeps its own alt text.
  altText: z.string().optional().transform(value => (value ?? "").trim().slice(0, 500)),
  // Voice-over and opening hook are extras: missing or odd values leave the clip without them, never fail it.
  narration: z.unknown().optional().transform(value => spoken(value, 600)),
  hook: z.unknown().optional().transform(value => spoken(value, 60)),
});
/** Text the app reads aloud or draws: no links, hashtags or emoji, whitespace collapsed. */
function spoken(value: unknown, max: number) {
  return (typeof value === "string" ? value : "")
    .replace(/https?:\/\/\S+|www\.\S+|#\S+/gi, "")
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "")
    .replace(/["“”«»]/g, "")
    .replace(/\s+/g, " ").trim().slice(0, max);
}
// Words a cut sentence must not end on (articles, prepositions, conjunctions, possessives) in the request languages.
const DANGLING = new Set(("a an the and or but nor of to in on at for with by from as into than that this these those your our their its my " +
  "al de del el la lo los las un una unos unas y e o u ni en con sin por para que su sus tu tus mi mis nuestro nuestra nuestros nuestras sobre entre como muy más " +
  "o os da do das dos em no na nos nas num numa um uma com pelo pela pelos pelas seu sua seus suas " +
  "der die das den dem des ein eine einen einem einer und oder aber mit für von zu zum zur im ins auf an am bei aus nach über unter dein deine unser unsere ihr ihre").split(" "));
/**
 * Keeps a voice-over within the words that fit the clip. It ends on a whole sentence when one fits, otherwise on the
 * last clause (a comma or colon), otherwise on the last word that can close a phrase, so it never stops on "with".
 */
export function fitNarration(text: string, maxWords: number) {
  const words = text.split(" ").filter(Boolean);
  if (words.length <= maxWords) return text;
  const cut = words.slice(0, maxWords).join(" ");
  const sentence = cut.match(/^.*[.!?](?=\s|$)/)?.[0];
  if (sentence && sentence.split(" ").length >= maxWords / 2) return sentence;
  const clause = cut.match(/^.*[,;:](?=\s)/)?.[0];
  const kept = (clause && clause.split(" ").length >= maxWords / 2 ? clause.slice(0, -1) : cut).split(" ");
  const bare = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  while (kept.length > 3 && (DANGLING.has(bare(kept.at(-1)!)) || !bare(kept.at(-1)!))) kept.pop();
  return `${kept.join(" ").replace(/[,;:¿¡]+$/, "")}.`;
}
export type VideoDirection = z.infer<typeof direction>;

/** Used when the direction step fails: the request becomes the keyframe and the motion stays gentle and generic. */
export function fallbackDirection(request: string, kind: "video" | "gif"): Omit<VideoDirection, "altText" | "frame" | "narration" | "hook"> {
  const motion = kind === "gif"
    ? "Locked-off static camera: gentle, subtle natural motion in the scene that returns to its starting position."
    : "Slow, smooth camera push-in while the subject moves naturally and the light shifts softly.";
  return { scene: request.slice(0, 1000), keyframe: request.slice(0, 1000), motion };
}

type DirectionBrand = { name: string; industry: string; description: string; tone: string; colorPrimary: string; colorAccent: string } | null;

export async function directVideoPrompt(input: {
  workspaceId: number; assetId: number; kind: "video" | "gif"; aspectRatio: string; durationSeconds: number; request: string; productFacts?: string; brand: DirectionBrand; deadline?: number;
  /** Website pictures the director may open the clip with: a small JPEG preview each, with the site's alt text. */
  pictures?: { url: string; alt: string; width: number; height: number; preview: Buffer }[];
}): Promise<VideoDirection> {
  const pictures = input.pictures ?? [];
  const brand = input.brand && {
    name: input.brand.name, industry: input.brand.industry, description: input.brand.description.slice(0, 300), tone: input.brand.tone,
    colours: [input.brand.colorPrimary, input.brand.colorAccent],
  };
  const { result } = await executeStructured(input.workspaceId, undefined, "video_direction", VIDEO_DIRECTION_SYSTEM, {
    // The pictures are part of the request: a retry that loaded a different set is a different request.
    requestKey: `media-direction:${input.assetId}${pictures.length ? `:${createHash("sha256").update(pictures.map(picture => picture.url).join("\n")).digest("hex").slice(0, 12)}` : ""}`, deadline: input.deadline,
    imageNotes: pictures.map((picture, index) => ({ index, description: picture.alt, size: `${picture.width}x${picture.height}` })),
    images: pictures.map(picture => `data:image/jpeg;base64,${picture.preview.toString("base64")}`),
    format: input.kind === "gif" ? "looping GIF" : "video clip", aspectRatio: input.aspectRatio, durationSeconds: input.durationSeconds, narrationWords: narrationWordLimit(input.durationSeconds), request: input.request.slice(0, 4000), productFacts: (input.productFacts ?? "").slice(0, 2500), brand,
  }, direction);
  const video = input.kind === "video";
  return { ...result, frame: result.frame < pictures.length ? result.frame : -1,
    narration: video ? fitNarration(result.narration, narrationWordLimit(input.durationSeconds)) : "", hook: video ? result.hook : "" };
}
