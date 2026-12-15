import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { resolveFfmpegPath } from "./ffmpeg-path";

const run = promisify(execFile);

/**
 * The first frame of a product video, made from a real picture of the product (a screenshot or hero image from its
 * website). Runway centre-crops any picture to the clip's shape, which would cut a landscape screenshot to a thin
 * slice in a vertical video; here the whole picture is fitted inside the frame over a blurred, dimmed copy of itself.
 */
async function withScratch<T>(work: (directory: string) => Promise<T>) {
  const directory = await mkdtemp(path.join(tmpdir(), "postif-frame-"));
  try { return await work(directory); } finally { await rm(directory, { recursive: true, force: true }).catch(() => undefined); }
}
function timeout(deadline: number | undefined, maximum: number) {
  const left = deadline ? deadline - Date.now() : maximum;
  if (left < 300) throw Object.assign(new Error("Not enough time to prepare the video frame."), { name: "TimeoutError" });
  return Math.min(left, maximum);
}
async function ffmpeg(directory: string, args: string[], deadline: number | undefined, maximum: number) {
  try {
    return await run(resolveFfmpegPath(), ["-nostdin", "-y", "-hide_banner", ...args], { cwd: directory, timeout: timeout(deadline, maximum), maxBuffer: 8 * 1024 * 1024 });
  } catch (error) {
    if ((error as { killed?: boolean }).killed) throw Object.assign(new Error("Preparing the video frame timed out."), { name: "TimeoutError" });
    throw error;
  }
}

/** A small JPEG preview for the director to look at, with the picture's real size. Throws if it is not an image. */
export async function imagePreview(image: Buffer, options: { deadline?: number } = {}) {
  return withScratch(async directory => {
    await writeFile(path.join(directory, "in.img"), image);
    const { stderr } = await ffmpeg(directory, ["-i", "in.img", "-frames:v", "1", "-vf", "scale='min(640,iw)':-2", "-q:v", "5", "preview.jpg"], options.deadline, 5000);
    const size = String(stderr).match(/Stream #[^\n]*Video:[^\n]*?(\d{2,5})x(\d{2,5})/);
    return { preview: await readFile(path.join(directory, "preview.jpg")), width: Number(size?.[1] ?? 0), height: Number(size?.[2] ?? 0) };
  });
}

/** The opening frame for Runway: the whole picture, full width in portrait (80% in landscape), over its own blurred copy. */
export async function composeOpeningFrame(image: Buffer, options: { portrait: boolean; deadline?: number }) {
  const [width, height] = options.portrait ? [720, 1280] : [1280, 720];
  const inner = Math.round(width * (options.portrait ? 1 : 0.8));
  const innerHeight = Math.round(height * 0.8);
  return withScratch(async directory => {
    await writeFile(path.join(directory, "in.img"), image);
    const filter = [
      `[0:v]format=rgb24,split[a][b]`,
      // The bands around the picture are a soft gradient of its own colours, not a blurred copy: blurred text and UI
      // in the bands is what the video model animates into invented lettering.
      `[a]scale=4:4:flags=area,scale=${width}:${height}:flags=bicubic,gblur=sigma=60,eq=brightness=-0.12:saturation=1.15[bg]`,
      `[b]scale=${inner}:${innerHeight}:force_original_aspect_ratio=decrease[fg]`,
      `[bg][fg]overlay=(W-w)/2:(H-h)/2,format=yuvj420p[out]`,
    ].join(";");
    await ffmpeg(directory, ["-i", "in.img", "-filter_complex", filter, "-map", "[out]", "-frames:v", "1", "-q:v", "3", "frame.jpg"], options.deadline, 6000);
    return readFile(path.join(directory, "frame.jpg"));
  });
}
