import { execFile } from "node:child_process";
import { mkdtemp, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { resolveFfmpegPath } from "./ffmpeg-path";

const execFileAsync = promisify(execFile);

export async function tiktokVideoDuration(bytes: Buffer): Promise<number> {
  const directory = await mkdtemp(path.join(tmpdir(), "postif-tiktok-"));
  const input = path.join(directory, "video.mp4");
  try {
    await writeFile(input, bytes, { mode: 0o600 });
    const { stderr } = await execFileAsync(resolveFfmpegPath(), [
      "-hide_banner", "-nostdin", "-i", input, "-t", "0", "-f", "null", "-",
    ], { timeout: 15000, maxBuffer: 1024 * 1024, windowsHide: true });
    if (!/Stream #[^\r\n]*Video:/.test(stderr)) throw new Error("The MP4 has no video stream.");
    const duration = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(stderr);
    if (!duration) throw new Error("Video duration was not available.");
    const seconds = Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]);
    if (!Number.isFinite(seconds) || seconds <= 0) throw new Error("Video duration was invalid.");
    return seconds;
  } catch {
    throw new Error("Cannot verify the TikTok video duration. Check FFmpeg and use a valid MP4 with a known duration.");
  } finally {
    await rm(input, { force: true });
    await rmdir(directory);
  }
}
