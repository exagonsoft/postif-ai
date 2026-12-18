import "./register-ts.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const { resolveFfmpegPath } = await import("../src/lib/ffmpeg-path.ts");
const { tiktokVideoDuration } = await import("../src/lib/tiktok-video-duration.ts");

test("TikTok video duration is measured from the actual MP4 and invalid data is rejected", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "postif-tiktok-test-"));
  const file = path.join(directory, "video.mp4");
  try {
    await promisify(execFile)(resolveFfmpegPath(), ["-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=32x32:r=10", "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p", file], { timeout: 15000 });
    const duration = await tiktokVideoDuration(await readFile(file));
    assert.ok(duration >= 1.9 && duration <= 2.1, `Unexpected video duration: ${duration}`);
    await assert.rejects(() => tiktokVideoDuration(Buffer.from("not an MP4")), /Cannot verify/);
  } finally {
    await rm(file, { force: true });
    await rmdir(directory);
  }
});
