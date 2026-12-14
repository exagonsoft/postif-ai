import { db } from "@/db";
import type { MediaAssetsDocument } from "@/db/schema";
import { mediaNarrations } from "@/db/worker-schema";
import { mediaSeconds } from "./video-end-card";

/**
 * Voice-over for generated videos. The director writes a short script in the post's language; while the video model
 * renders, OpenAI text-to-speech reads it (gpt-4o-mini-tts, a fraction of a cent per clip). The finished clip gets
 * the voice mixed in and the same words burned in as captions, since most social video is watched muted.
 */
export const NARRATION_MODEL = "gpt-4o-mini-tts";
const VOICE = "coral";
const INSTRUCTIONS = "Warm, confident and upbeat voice-over for a short social media ad. Natural, clear pace with light energy; never shouting.";

/** Words that fit a clip when read at an ad's natural pace (about 2.3 words per second, leaving a breath at the end). */
export function narrationWordLimit(seconds: number) {
  return Math.max(6, Math.floor(seconds * 2.3));
}

function timeout(deadline: number, maximum: number) {
  const value = Math.min(maximum, deadline - Date.now() - 300);
  if (value < 500) throw Object.assign(new Error("Narration deferred: the request deadline was reached."), { name: "TimeoutError" });
  return value;
}

export async function synthesizeNarration(text: string, { deadline, key = process.env.OPENAI_API_KEY }: { deadline: number; key?: string }) {
  if (!key) throw new Error("Managed OpenAI is not configured.");
  const response = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: NARRATION_MODEL, voice: VOICE, input: text.slice(0, 600), instructions: INSTRUCTIONS, response_format: "mp3" }),
    signal: AbortSignal.timeout(timeout(deadline, 8000)),
  });
  if (!response.ok) throw new Error(`Speech returned HTTP ${response.status}.`);
  const audio = Buffer.from(await response.arrayBuffer());
  if (audio.length < 500 || audio.length > 2_000_000) throw new Error("Speech returned an unexpected audio size.");
  const seconds = await mediaSeconds(audio, "narration.mp3", deadline);
  return { audio, seconds };
}

/**
 * Makes the voice-over once per video, during a pass that is only waiting for the video model. A failure is recorded
 * (the clip is then finished without a voice) instead of being retried forever; a timeout is retried next pass
 * unless the clip is already waiting for it.
 */
export async function prepareNarration(asset: MediaAssetsDocument, deadline: number, { final = false } = {}) {
  if (asset.assetType !== "video" || !asset.narration) return;
  if ((await db.find(mediaNarrations, { assetId: asset.id }, { projection: { id: 1 }, limit: 1 })).length) return;
  try {
    const { audio, seconds } = await synthesizeNarration(asset.narration, { deadline });
    await db.insert(mediaNarrations, { workspaceId: asset.workspaceId, assetId: asset.id, status: "ready", audio, seconds }, { ignoreDuplicates: true });
  } catch (error) {
    // While the video renders a slow answer is retried; once the clip is ready it is finished without a voice.
    if (!final && error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)) return;
    await db.insert(mediaNarrations, { workspaceId: asset.workspaceId, assetId: asset.id, status: "failed", audio: null, seconds: 0 }, { ignoreDuplicates: true });
  }
}

/** The ready voice-over of a video, as bytes, or null. */
export async function readyNarration(assetId: number) {
  const [row] = await db.find(mediaNarrations, { assetId, status: "ready" });
  if (!row?.audio) return null;
  const audio = Buffer.isBuffer(row.audio) ? row.audio : Buffer.from((row.audio as { buffer: Uint8Array }).buffer);
  return { audio, seconds: row.seconds };
}

export async function discardNarration(assetId: number) {
  await db.remove(mediaNarrations, { assetId }).catch(() => undefined);
}
