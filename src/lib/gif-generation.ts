import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, readFile, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { getWorkerDeadline } from "./worker-network";
import { resolveFfmpegPath } from "./ffmpeg-path";

const run = promisify(execFile);
type ConversionOptions = { deadline?: number };
function conversionTimeout(options: ConversionOptions, maximum: number) {
  const deadline = options.deadline ?? getWorkerDeadline();
  const timeout = deadline === undefined ? maximum : Math.min(maximum, deadline - Date.now() - 300);
  if (timeout < 1) throw Object.assign(new Error("Media conversion deferred because the request deadline was reached."), { name: "TimeoutError" });
  return Math.floor(timeout);
}
export async function verifyGifEncoder(options: ConversionOptions = {}) {
  try { await run(resolveFfmpegPath(), ["-version"], { timeout: conversionTimeout(options, 2000), killSignal: "SIGKILL", windowsHide: true }); }
  catch (error) {
    if ((error as { name?: string; killed?: boolean }).name === "TimeoutError" || (error as { killed?: boolean }).killed) {
      throw Object.assign(new Error("FFmpeg verification exceeded the remaining request budget."), { name: "TimeoutError" });
    }
    if (error instanceof Error && error.message.startsWith("The bundled FFmpeg binary is unavailable.")) throw error;
    throw new Error("GIF generation needs an executable FFmpeg binary in the Next.js runtime (or FFMPEG_PATH configured).");
  }
}
async function cleanupConversion(input: string, output: string, directory: string) {
  let failed = false;
  for (const file of [input, output]) {
    await unlink(file).catch(error => { if (error.code !== "ENOENT") failed = true; });
  }
  await rmdir(directory).catch(error => { if (error.code !== "ENOENT") failed = true; });
  if (failed) throw new Error("Media conversion intermediate cleanup failed. Verify writable runtime scratch storage.");
}
async function convertMedia(bytes: Buffer, extension: "gif" | "jpg", arguments_: string[], options: ConversionOptions) {
  conversionTimeout(options, 60000);
  const directory = await mkdtemp(path.join(tmpdir(), "postif-convert-"));
  const input = path.join(directory, "source.media");
  const output = path.join(directory, `result.${extension}`);
  try {
    await writeFile(input, bytes);
    try {
      await run(resolveFfmpegPath(), ["-nostdin", "-y", "-i", input, ...arguments_, output], { timeout: conversionTimeout(options, 60000), killSignal: "SIGKILL", windowsHide: true, maxBuffer: 1024 * 1024 });
    } catch (error) {
      if ((error as { killed?: boolean }).killed) throw Object.assign(new Error("FFmpeg conversion exceeded the remaining request budget; retry the same provider task on a later sweep."), { name: "TimeoutError" });
      throw new Error("FFmpeg conversion failed. Verify the input, executable compatibility, and writable runtime storage.", { cause: error });
    }
    return await readFile(output);
  } finally {
    await cleanupConversion(input, output, directory);
  }
}

// The strictest publishing target (X simple media upload) accepts GIFs up to 5 MB.
export const GIF_MAX_BYTES = 5 * 1024 * 1024;
function gifArguments(longestSide: number, colors: number, dither: string) {
  // Fit the longest side so portrait video does not become an oversized 480px-wide GIF.
  const scale = `scale='if(gt(iw,ih),${longestSide},-2)':'if(gt(iw,ih),-2,${longestSide})':flags=lanczos`;
  return ["-t", "5", "-an", "-filter_complex",
    `fps=10,${scale},split[a][b];[a]palettegen=max_colors=${colors}:stats_mode=diff[p];[b][p]paletteuse=dither=${dither}:diff_mode=rectangle`, "-loop", "0"];
}
export async function videoToGif(video: Buffer, options: ConversionOptions = {}) {
  const gif = await convertMedia(video, "gif", gifArguments(480, 256, "none"), options);
  if (gif.length <= GIF_MAX_BYTES) return gif;
  // Very detailed footage: one smaller pass; the caller's size gates still apply to the result.
  return convertMedia(video, "gif", gifArguments(360, 128, "bayer:bayer_scale=3"), options);
}
export function imageToJpeg(image: Buffer, options: ConversionOptions = {}) {
  return convertMedia(image, "jpg", ["-frames:v", "1", "-q:v", "2"], options);
}

/** Instagram accepts JPEG images; convert unsupported image formats without invoking FFmpeg or writing temp files. */
export function instagramImageToJpeg(image: Buffer) {
  return sharp(image, { failOn: "error", limitInputPixels: 100_000_000 })
    .rotate()
    .toColourspace("srgb")
    .jpeg({ quality: 90, mozjpeg: true })
    .toBuffer();
}
