import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { executeStructured } from "./ai-engine";
import { resolveFfmpegPath } from "./ffmpeg-path";
import { mediaSeconds } from "./video-end-card";

const run = promisify(execFile);

/**
 * Last layer of video generation: before a clip is delivered, a vision model looks at frames from it. Video models
 * sometimes melt the product, scramble its interface into gibberish or drift away from the request; such a clip is
 * regenerated once, at the platform's cost, with a correction added to the prompt. Minor flaws pass.
 */
export const VIDEO_REVIEW_SYSTEM = [
  "You review frames from a short AI-generated social media clip before it is delivered to a customer.",
  "images are frames from the beginning, middle and end of the clip, in order. request is what the customer asked for; productFacts describe the product when known; productPicture tells whether the clip was started from a real picture of the product.",
  "Answer retry only for a severe, clearly visible defect that makes the clip unusable for an ad:",
  "- the product, its app interface or screen is deformed, melting, morphing into something else, or its text turned into scrambled gibberish that dominates the frame;",
  "- the clip shows something unrelated to the request (a different subject, product or setting);",
  "- broken anatomy (extra or fused fingers, distorted faces), or heavy glitches, smearing or flicker across the frame.",
  "Everything else passes: small or background text that is soft, stylisation, imperfect details, a different camera move than requested, or anything you are unsure about. A wrong rejection doubles the cost, so when in doubt answer pass.",
  "Answer only with JSON: {\"verdict\": \"pass\" | \"retry\", \"problem\": string, \"fix\": string}. problem: one short English sentence naming the defect (empty when passing). fix: one English sentence for the video model, written positively, that prevents it on the next attempt (for example: The camera stays wide and steady so the dashboard stays crisp and unchanged.). Empty when passing.",
].join("\n");

const review = z.object({
  verdict: z.unknown().transform(value => value === "retry" ? "retry" as const : "pass" as const),
  problem: z.unknown().optional().transform(value => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 300) : ""),
  fix: z.unknown().optional().transform(value => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 300) : ""),
});
export type VideoReview = z.infer<typeof review>;

function timeout(deadline: number, maximum: number) {
  const value = Math.min(maximum, deadline - Date.now() - 300);
  if (value < 500) throw Object.assign(new Error("Frame sampling deferred: the request deadline was reached."), { name: "TimeoutError" });
  return value;
}

/** Small JPEG frames from the start, middle and end of a clip. */
export async function sampleFrames(video: Buffer, { deadline, at = [0.15, 0.5, 0.88] }: { deadline: number; at?: number[] }) {
  const seconds = await mediaSeconds(video, "clip.mp4", deadline);
  const ffmpeg = resolveFfmpegPath();
  const directory = await mkdtemp(path.join(tmpdir(), "postif-frames-"));
  try {
    await writeFile(path.join(directory, "clip.mp4"), video);
    const frames: Buffer[] = [];
    for (const [index, share] of at.entries()) {
      await run(ffmpeg, ["-nostdin", "-y", "-hide_banner", "-loglevel", "error", "-ss", (seconds * share).toFixed(2), "-i", "clip.mp4",
        "-frames:v", "1", "-vf", "scale=480:-2", "-q:v", "5", `frame${index}.jpg`], { cwd: directory, timeout: timeout(deadline, 4000), windowsHide: true });
      frames.push(await readFile(path.join(directory, `frame${index}.jpg`)));
    }
    return frames;
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function reviewVideoQuality(input: {
  workspaceId: number; assetId: number; taskId: string; request: string; productFacts?: string | null; productPicture: boolean; frames: Buffer[]; deadline: number;
}): Promise<VideoReview> {
  const { result } = await executeStructured(input.workspaceId, undefined, "video_review", VIDEO_REVIEW_SYSTEM, {
    // One review per rendered task: a regenerated clip has a new task and is never reviewed with the old answer.
    requestKey: `media-review:${input.assetId}:${input.taskId}`, deadline: input.deadline,
    request: input.request.slice(0, 2000), productFacts: (input.productFacts ?? "").slice(0, 1500), productPicture: input.productPicture,
    imageNotes: input.frames.map((_, index) => ({ index, position: ["beginning", "middle", "end"][index] ?? "frame" })),
    images: input.frames.map(frame => `data:image/jpeg;base64,${frame.toString("base64")}`),
  }, review);
  // A retry needs something to tell the video model; without it there is nothing to improve.
  return result.verdict === "retry" && result.fix ? result : { verdict: "pass", problem: result.problem, fix: "" };
}
