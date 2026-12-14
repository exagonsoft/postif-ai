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
async function videoSeconds(ffmpeg: string, input: string, deadline?: number) {
  // ffmpeg without an output exits with an error but prints the input duration.
  const output = await run(ffmpeg, ["-hide_banner", "-i", input], { timeout: timeout(deadline, 5000), windowsHide: true })
    .then(result => result.stderr, error => String((error as { stderr?: string }).stderr ?? ""));
  const match = output.match(/Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!match) throw new Error("The generated video has no readable duration.");
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

export async function appendEndCard(video: Buffer, card: EndCard, options: { portrait: boolean; logo?: Buffer | null; deadline?: number }) {
  const [width, height] = options.portrait ? [720, 1280] : [1280, 720];
  const text = endCardText(card);
  if (!text.name && !text.url) return video;
  const ffmpeg = resolveFfmpegPath();
  const directory = await mkdtemp(path.join(tmpdir(), "postif-endcard-"));
  try {
    // Inputs and text live in the scratch folder and are named relatively: no paths or quoting in the filter.
    await writeFile(path.join(directory, "video.mp4"), video);
    await copyFile(path.join(FONTS, "Poppins-Bold.ttf"), path.join(directory, "bold.ttf"));
    await copyFile(path.join(FONTS, "Poppins-Medium.ttf"), path.join(directory, "medium.ttf"));
    const seconds = await videoSeconds(ffmpeg, path.join(directory, "video.mp4"), options.deadline);
    if (seconds <= FADE_SECONDS) throw new Error("The generated video is too short for an end card.");
    const logo = !!options.logo?.length;
    if (logo) await writeFile(path.join(directory, "logo.img"), options.logo!);
    const lines: { file: string; value: string; font: string; size: number; y: number; colour: string }[] = [];
    const top = logo ? height * 0.54 : height * 0.42;
    const nameSize = fit(text.name, width, options.portrait ? 64 : 72);
    if (text.name) lines.push({ file: "name.txt", value: text.name, font: "bold.ttf", size: nameSize, y: top, colour: "white" });
    // The call to action wraps onto two lines at a readable size instead of shrinking to fit one.
    const ctaLines = text.cta ? wrapLines(text.cta, options.portrait ? 30 : 44) : [];
    const ctaSize = Math.min(...ctaLines.map(line => fit(line, width, options.portrait ? 34 : 38)), 38);
    ctaLines.forEach((value, index) => lines.push({ file: `cta${index}.txt`, value, font: "medium.ttf", size: ctaSize, y: top + nameSize * 1.5 + index * ctaSize * 1.4, colour: "0xE5E7EB" }));
    const urlTop = top + nameSize * 1.5 + (ctaLines.length ? ctaLines.length * ctaSize * 1.4 + 28 : 0);
    if (text.url) lines.push({ file: "url.txt", value: text.url, font: "bold.ttf", size: fit(text.url, width, options.portrait ? 36 : 38), y: urlTop, colour: card.link });
    for (const line of lines) await writeFile(path.join(directory, line.file), line.value);
    const draw = lines.map(line => `drawtext=fontfile=${line.font}:textfile=${line.file}:expansion=none:fontcolor=${line.colour}:fontsize=${line.size}:x=(w-text_w)/2:y=${Math.round(line.y)}`);
    const bar = `drawbox=x=(iw-160)/2:y=${Math.round(top - 40)}:w=160:h=6:color=${card.accent}:t=fill`;
    const offset = (seconds - FADE_SECONDS).toFixed(2);
    const filter = [
      `[0:v]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},fps=24,format=yuv420p,setsar=1[clip]`,
      `[1:v]${[bar, ...draw].join(",")}[base]`,
      logo
        ? `[2:v]format=rgba,scale=${Math.round(width * 0.36)}:-1[logo];[base][logo]overlay=(W-w)/2:${Math.round(top - 80)}-h,format=yuv420p,setsar=1[card]`
        : "[base]format=yuv420p,setsar=1[card]",
      `[clip][card]xfade=transition=fade:duration=${FADE_SECONDS}:offset=${offset}[out]`,
    ].join(";");
    const args = ["-nostdin", "-y", "-hide_banner", "-loglevel", "error", "-i", "video.mp4",
      "-f", "lavfi", "-i", `color=c=0x0B0A14:s=${width}x${height}:r=24:d=${CARD_SECONDS + FADE_SECONDS}`,
      ...(logo ? ["-loop", "1", "-t", String(CARD_SECONDS + FADE_SECONDS), "-i", "logo.img"] : []),
      "-filter_complex", filter, "-map", "[out]", "-an", "-c:v", "libx264", "-preset", "superfast", "-crf", "22", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "out.mp4"];
    try {
      await run(ffmpeg, args, { cwd: directory, timeout: timeout(options.deadline, 45000), killSignal: "SIGKILL", windowsHide: true, maxBuffer: 1024 * 1024 });
    } catch (error) {
      if ((error as { killed?: boolean }).killed) throw Object.assign(new Error("End card composition exceeded the remaining request budget; it is retried on a later sweep."), { name: "TimeoutError" });
      throw new Error("FFmpeg could not compose the end card.", { cause: error });
    }
    return await readFile(path.join(directory, "out.mp4"));
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}
