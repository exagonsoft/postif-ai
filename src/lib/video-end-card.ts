import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { resolveFfmpegPath } from "./ffmpeg-path";

const run = promisify(execFile);

/**
 * The closing card of a generated video: the product's real logo, its name, the call to action and the link.
 * Video models cannot draw a specific logo or spell a name reliably, so this part is composed by FFmpeg with a
 * bundled font (Poppins, SIL Open Font License, see assets/fonts/OFL.txt) instead of being generated.
 */
import { endCardText, wrapLines, type EndCard } from "./media-card";
export { endCardAccent, endCardText, type EndCard } from "./media-card";

const CARD_SECONDS = 2.5;
const FADE_SECONDS = 0.6;
const FONTS = path.join(process.cwd(), "assets", "fonts");

/** A font size that keeps the line inside 88% of the width (Poppins averages about 0.6 em per character). */
const fit = (text: string, width: number, base: number) => Math.max(18, Math.min(base, Math.floor((width * 0.88) / (Math.max(text.length, 1) * 0.6))));

function timeout(deadline: number | undefined, maximum: number) {
  const value = deadline === undefined ? maximum : Math.min(maximum, deadline - Date.now() - 300);
  if (value < 1) throw Object.assign(new Error("End card composition deferred because the request deadline was reached."), { name: "TimeoutError" });
  return Math.floor(value);
}
/**
 * Words grouped into short caption lines that fit the frame (about 26 characters in portrait, 40 in landscape). Each
 * sentence is its own group of lines, split into pieces of similar length so no line ends on a lonely word.
 */
export function captionChunks(text: string, maxChars: number) {
  const sentences = text.replace(/\s+/g, " ").trim().match(/[^.!?…]+[.!?…]*/g)?.map(part => part.trim()).filter(Boolean) ?? [];
  const chunks: string[] = [];
  for (const sentence of sentences) {
    const words = sentence.split(" ");
    const pieces = Math.ceil(sentence.length / maxChars);
    const target = sentence.length / pieces;
    let current = "";
    for (const [index, word] of words.entries()) {
      const next = current ? `${current} ${word}` : word;
      // Close the piece once it reaches its share, or before it would overflow the line.
      if (current && (next.length > maxChars || (current.length >= target * 0.85 && next.length > target * 1.15))) { chunks.push(current); current = word; }
      else current = next;
      // A comma is a natural pause: break there when the piece is already half its share.
      if (/[,;:]$/.test(word) && current.length >= target * 0.5 && index < words.length - 1) { chunks.push(current); current = ""; }
    }
    if (current) chunks.push(current);
  }
  return chunks;
}
/** Shows each caption for a share of the speech proportional to its length, starting when the voice starts. */
export function captionTimings(chunks: string[], speechSeconds: number, start = 0.15) {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length + 4, 0) || 1;
  let at = start;
  return chunks.map(text => {
    const from = at;
    at += (speechSeconds * (text.length + 4)) / total;
    return { text, from: Number(from.toFixed(2)), to: Number(at.toFixed(2)) };
  });
}

async function videoSeconds(ffmpeg: string, input: string, deadline?: number) {
  // ffmpeg without an output exits with an error but prints the input duration.
  const output = await run(ffmpeg, ["-hide_banner", "-i", input], { timeout: timeout(deadline, 5000), windowsHide: true })
    .then(result => result.stderr, error => String((error as { stderr?: string }).stderr ?? ""));
  const match = output.match(/Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!match) throw new Error("The generated video has no readable duration.");
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

/** Duration in seconds of an audio or video file. */
export async function mediaSeconds(bytes: Buffer, name: string, deadline?: number) {
  const directory = await mkdtemp(path.join(tmpdir(), "postif-probe-"));
  try {
    await writeFile(path.join(directory, name), bytes);
    return await videoSeconds(resolveFfmpegPath(), path.join(directory, name), deadline);
  } finally { await rm(directory, { recursive: true, force: true }).catch(() => undefined); }
}

export async function appendEndCard(video: Buffer, card: EndCard, options: { portrait: boolean; logo?: Buffer | null; deadline?: number }) {
  return composeVideo(video, { ...options, card });
}

/** How long the product picture opens a clip, and the fade from it into the clip. */
export const OPENING_SECONDS = 2;
const OPENING_FADE = 0.5;

export interface ComposeOptions {
  portrait: boolean; deadline?: number;
  /** Closing card with logo, name, call to action and link. */
  card?: EndCard | null; logo?: Buffer | null;
  /** Short opening line shown at the top for the first seconds. */
  hook?: string | null;
  /** A real product picture (JPEG/PNG, already fitted to the clip's shape) shown untouched before the clip, with a slow push-in. */
  opening?: Buffer | null;
  /** Voice-over (mp3) and the words it says, burned in as captions in time with it. */
  narration?: { audio: Buffer; seconds: number; text: string } | null;
}

/**
 * Finishes a generated clip in one FFmpeg pass: opening hook, captions and voice-over over the clip, then the closing
 * card. Text is drawn with the bundled font from files (expansion off), so nothing typed by a user reaches the filter
 * syntax. Returns the video unchanged when there is nothing to add.
 */
export async function composeVideo(video: Buffer, options: ComposeOptions) {
  const [width, height] = options.portrait ? [720, 1280] : [1280, 720];
  const card = options.card ?? null;
  const text = card ? endCardText(card) : { name: "", cta: "", url: "" };
  const withCard = !!card && !!(text.name || text.url);
  const hook = options.hook?.replace(/\s+/g, " ").trim().slice(0, 60) || "";
  const narration = options.narration?.audio.length && options.narration.seconds > 0 ? options.narration : null;
  const opening = !!options.opening?.length;
  if (!withCard && !hook && !narration && !opening) return video;
  const ffmpeg = resolveFfmpegPath();
  const directory = await mkdtemp(path.join(tmpdir(), "postif-endcard-"));
  try {
    // Inputs and text live in the scratch folder and are named relatively: no paths or quoting in the filter.
    await writeFile(path.join(directory, "video.mp4"), video);
    await copyFile(path.join(FONTS, "Poppins-Bold.ttf"), path.join(directory, "bold.ttf"));
    await copyFile(path.join(FONTS, "Poppins-Medium.ttf"), path.join(directory, "medium.ttf"));
    const clipSeconds = await videoSeconds(ffmpeg, path.join(directory, "video.mp4"), options.deadline);
    if (clipSeconds <= FADE_SECONDS) throw new Error("The generated video is too short to finish.");
    if (opening) await writeFile(path.join(directory, "opening.img"), options.opening!);
    // The opening picture plays first and fades into the clip; hook, captions and voice run over both.
    const seconds = clipSeconds + (opening ? OPENING_SECONDS : 0);
    const logo = withCard && !!options.logo?.length;
    if (logo) await writeFile(path.join(directory, "logo.img"), options.logo!);
    // Over the clip: the hook at the top, the captions in the lower third (above the networks' own buttons).
    const overlays: string[] = [];
    const box = "box=1:boxcolor=black@0.5:boxborderw=16";
    if (hook) {
      const hookLines = wrapLines(hook, options.portrait ? 22 : 36);
      const size = Math.min(...hookLines.map(line => fit(line, width, options.portrait ? 54 : 56)));
      for (const [index, line] of hookLines.entries()) {
        await writeFile(path.join(directory, `hook${index}.txt`), line);
        overlays.push(`drawtext=fontfile=bold.ttf:textfile=hook${index}.txt:expansion=none:fontcolor=white:fontsize=${size}:${box}:x=(w-text_w)/2:y=${Math.round(height * 0.1 + index * size * 1.7)}:enable='between(t,0.1,2.6)'`);
      }
    }
    // The voice is sped up slightly when it runs long, then fades out with the clip; captions follow the same clock.
    const clipEnd = Math.max(0.5, seconds - 0.25);
    const tempo = narration ? Math.min(1.25, Math.max(1, narration.seconds / clipEnd)) : 1;
    if (narration) {
      await writeFile(path.join(directory, "voice.mp3"), narration.audio);
      const chunks = captionChunks(narration.text, options.portrait ? 26 : 40);
      const size = options.portrait ? 40 : 38;
      for (const [index, caption] of captionTimings(chunks, Math.min(narration.seconds / tempo, clipEnd)).entries()) {
        await writeFile(path.join(directory, `caption${index}.txt`), caption.text);
        overlays.push(`drawtext=fontfile=bold.ttf:textfile=caption${index}.txt:expansion=none:fontcolor=white:fontsize=${fit(caption.text, width, size)}:${box}:x=(w-text_w)/2:y=h*${options.portrait ? "0.74" : "0.8"}:enable='between(t,${caption.from},${Math.min(caption.to, clipEnd)})'`);
      }
    }
    const lines: { file: string; value: string; font: string; size: number; y: number; colour: string }[] = [];
    const top = logo ? height * 0.54 : height * 0.42;
    const nameSize = fit(text.name, width, options.portrait ? 64 : 72);
    if (text.name) lines.push({ file: "name.txt", value: text.name, font: "bold.ttf", size: nameSize, y: top, colour: "white" });
    // The call to action wraps onto two lines at a readable size instead of shrinking to fit one.
    const ctaLines = text.cta ? wrapLines(text.cta, options.portrait ? 30 : 44) : [];
    const ctaSize = Math.min(...ctaLines.map(line => fit(line, width, options.portrait ? 34 : 38)), 38);
    ctaLines.forEach((value, index) => lines.push({ file: `cta${index}.txt`, value, font: "medium.ttf", size: ctaSize, y: top + nameSize * 1.5 + index * ctaSize * 1.4, colour: "0xE5E7EB" }));
    const urlTop = top + nameSize * 1.5 + (ctaLines.length ? ctaLines.length * ctaSize * 1.4 + 28 : 0);
    if (text.url) lines.push({ file: "url.txt", value: text.url, font: "bold.ttf", size: fit(text.url, width, options.portrait ? 36 : 38), y: urlTop, colour: card!.link });
    for (const line of lines) await writeFile(path.join(directory, line.file), line.value);
    const draw = lines.map(line => `drawtext=fontfile=${line.font}:textfile=${line.file}:expansion=none:fontcolor=${line.colour}:fontsize=${line.size}:x=(w-text_w)/2:y=${Math.round(line.y)}`);
    const bar = withCard ? `drawbox=x=(iw-160)/2:y=${Math.round(top - 40)}:w=160:h=6:color=${card!.accent}:t=fill` : "";
    const offset = (seconds - FADE_SECONDS).toFixed(2);
    const total = withCard ? seconds - FADE_SECONDS + CARD_SECONDS + FADE_SECONDS : seconds;
    // Inputs: 0 the clip, then the card background, the logo and the voice, each only when used.
    const inputs: string[] = ["-i", "video.mp4"];
    let next = 1;
    const cardInput = withCard ? next++ : -1;
    if (withCard) inputs.push("-f", "lavfi", "-i", `color=c=0x0B0A14:s=${width}x${height}:r=24:d=${CARD_SECONDS + FADE_SECONDS}`);
    const logoInput = logo ? next++ : -1;
    if (logo) inputs.push("-loop", "1", "-t", String(CARD_SECONDS + FADE_SECONDS), "-i", "logo.img");
    const openingInput = opening ? next++ : -1;
    if (opening) inputs.push("-i", "opening.img");
    const voiceInput = narration ? next++ : -1;
    if (narration) inputs.push("-i", "voice.mp3");
    const fitted = [`scale=${width}:${height}:force_original_aspect_ratio=increase`, `crop=${width}:${height}`, "fps=24", "format=yuv420p", "setsar=1"];
    const introFrames = Math.round((OPENING_SECONDS + OPENING_FADE) * 24);
    // Drawn at twice the size before the push-in so the slow zoom does not shimmer.
    const intro = opening ? [
      `[${openingInput}:v]scale=${width * 2}:${height * 2}:force_original_aspect_ratio=increase,crop=${width * 2}:${height * 2},` +
        `zoompan=z='1+0.06*on/${introFrames}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${introFrames}:s=${width}x${height}:fps=24,format=yuv420p,setsar=1[intro]`,
      `[0:v]${fitted.join(",")}[raw]`,
      `[intro][raw]xfade=transition=fade:duration=${OPENING_FADE}:offset=${OPENING_SECONDS}[body]`,
    ] : [];
    const clip = opening ? `[body]${overlays.length ? overlays.join(",") : "null"}` : `[0:v]${[...fitted, ...overlays].join(",")}`;
    const filter = [
      ...intro,
      withCard ? `${clip}[clip]` : `${clip}[vout]`,
      ...(withCard ? [
        `[${cardInput}:v]${[bar, ...draw].join(",")}[base]`,
        logo
          ? `[${logoInput}:v]format=rgba,scale=${Math.round(width * 0.36)}:-1[logo];[base][logo]overlay=(W-w)/2:${Math.round(top - 80)}-h,format=yuv420p,setsar=1[card]`
          : "[base]format=yuv420p,setsar=1[card]",
        `[clip][card]xfade=transition=fade:duration=${FADE_SECONDS}:offset=${offset}[vout]`,
      ] : []),
      ...(narration ? [`[${voiceInput}:a]aresample=44100,${tempo > 1 ? `atempo=${tempo.toFixed(3)},` : ""}atrim=0:${clipEnd.toFixed(2)},afade=t=out:st=${Math.max(0, clipEnd - 0.35).toFixed(2)}:d=0.35,apad,atrim=0:${total.toFixed(2)}[aout]`] : []),
    ].join(";");
    const args = ["-nostdin", "-y", "-hide_banner", "-loglevel", "error", ...inputs,
      "-filter_complex", filter, "-map", "[vout]", ...(narration ? ["-map", "[aout]", "-c:a", "aac", "-b:a", "128k"] : ["-an"]),
      "-c:v", "libx264", "-preset", "superfast", "-crf", "22", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "out.mp4"];
    try {
      await run(ffmpeg, args, { cwd: directory, timeout: timeout(options.deadline, 45000), killSignal: "SIGKILL", windowsHide: true, maxBuffer: 1024 * 1024 });
    } catch (error) {
      if ((error as { killed?: boolean }).killed) throw Object.assign(new Error("Video finishing exceeded the remaining request budget; it is retried on a later sweep."), { name: "TimeoutError" });
      const detail = String((error as { stderr?: string }).stderr ?? "").trim().slice(-1200);
      throw new Error(detail ? `FFmpeg could not finish the video: ${detail}` : "FFmpeg could not finish the video.", { cause: error });
    }
    return await readFile(path.join(directory, "out.mp4"));
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}
