// The closing card of generated videos, composed with the real FFmpeg binary: logo, name, call to action and link.
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import "./register-ts.mjs";

const run = promisify(execFile);
const { appendEndCard, endCardAccent, endCardText } = await import("../src/lib/video-end-card.ts");
const { resolveFfmpegPath } = await import("../src/lib/ffmpeg-path.ts");
const { firstUrl } = await import("../src/lib/product-research.ts");
const { wrapLines, nameFromUrl, sameSite } = await import("../src/lib/media-card.ts");
const ffmpeg = resolveFfmpegPath();

async function make(args) {
  const { stdout } = await run(ffmpeg, ["-nostdin", "-hide_banner", "-loglevel", "error", ...args, "pipe:1"], { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}
async function seconds(video) {
  // Decode the whole file and read the last reported time (spawnSync, because only the sync API can feed stdin).
  const result = spawnSync(ffmpeg, ["-hide_banner", "-i", "pipe:0", "-f", "null", "-"], { input: video, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 });
  const match = result.stderr.toString().match(/time=(\d+):(\d+):(\d+\.\d+)/g)?.at(-1)?.match(/(\d+):(\d+):(\d+\.\d+)/);
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}
const clip = (size, duration) => make(["-f", "lavfi", "-i", `testsrc2=s=${size}:r=24:d=${duration}`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4"]);
const card = { name: "Pinity", cta: "Organize your internet: 100% free, it's \"easy\"", url: "https://pinity.uk/", accent: endCardAccent("#7C3AED"), link: endCardAccent("#06B6D4"), logoMediaId: 1 };

test("text and colours are prepared safely", () => {
  assert.deepEqual(endCardText({ name: " Pinity ", cta: "", url: "https://www.pinity.uk/" }), { name: "Pinity", cta: "", url: "pinity.uk" });
  assert.equal(endCardText({ name: "P", cta: "Forget the chaos. Discover Pinity at https://pinity.uk", url: "" }).cta, "Forget the chaos. Discover Pinity", "the link has its own line");
  assert.deepEqual(wrapLines("Remember what matters. Forget the chaos. Discover Pinity", 30), ["Remember what matters. Forget", "the chaos. Discover Pinity"]);
  assert.equal(nameFromUrl("https://www.pinity.uk/app"), "Pinity");
  assert.ok(sameSite("https://www.exagonsoft.uk/x", "https://exagonsoft.uk") && !sameSite("https://pinity.uk", "https://exagonsoft.uk"));
  assert.equal(endCardAccent("#06b6d4"), "0x06b6d4");
  assert.equal(endCardAccent("red; drawtext=x"), "0x7C3AED", "Only hex colours reach the filter");
  assert.equal(firstUrl("Ad for Pinity (https://pinity.uk). Vertical."), "https://pinity.uk/");
  assert.equal(firstUrl("No link here"), null);
});

test("a portrait clip gets a 2.5-second closing card with logo and special characters", async () => {
  const video = await clip("720x1280", 4);
  const logo = await make(["-f", "lavfi", "-i", "color=c=0x6D28D9:s=400x160", "-frames:v", "1", "-f", "image2", "-c:v", "png"]);
  const result = await appendEndCard(video, card, { portrait: true, logo });
  assert.ok(Math.abs(await seconds(result) - 6.5) < 0.3, "4 s clip + 2.5 s card (with a 0.6 s cross-fade)");
});

test("a landscape clip without a logo still closes with the name and link", async () => {
  const video = await clip("1280x720", 3);
  const result = await appendEndCard(video, { ...card, cta: "" }, { portrait: false, logo: null });
  assert.ok(Math.abs(await seconds(result) - 5.5) < 0.3);
});

test("nothing to show leaves the clip untouched; a broken clip is an error the worker can fall back from", async () => {
  const video = await clip("720x1280", 2);
  assert.equal(await appendEndCard(video, { ...card, name: "", url: "" }, { portrait: true }), video);
  await assert.rejects(appendEndCard(Buffer.from("not a video"), card, { portrait: true }));
});

test("the product's own pictures and logo are found in its page, best first", async () => {
  const { extractSiteImages } = await import("../src/lib/website-snapshot.ts");
  const html = `<html><head><meta property="og:image" content="https://shop.example/og.png"><link rel="apple-touch-icon" href="/touch.png"></head><body>
    <img alt="logo" width="90" height="45" srcSet="/_next/image?url=%2Fbranding_logo.png&amp;w=96&amp;q=75 1x, /_next/image?url=%2Fbranding_logo.png&amp;w=256&amp;q=75 2x">
    <img alt="English" width="18" height="18" src="/flags/gb.svg">
    <img alt="App dashboard" width="1600" height="1000" src="/_next/image?url=%2Fillustrations%2Fhero.png&amp;w=3840&amp;q=75">
    <img alt="Feature icon" width="64" height="64" src="/icons/pin.png">
    <img alt="Screenshot" src="data:image/png;base64,AAAA"></body></html>`;
  const found = extractSiteImages(html, "https://shop.example/");
  assert.deepEqual(found.images, [{ url: "https://shop.example/illustrations/hero.png", alt: "App dashboard" }, { url: "https://shop.example/og.png", alt: "Share image" }]);
  assert.equal(found.logo, "https://shop.example/branding_logo.png", "optimised logo resolved to its file; SVG flags and small icons skipped");
  assert.equal(extractSiteImages("<html></html>", "https://shop.example/").logo, null);
});

test("a landscape screenshot opens a vertical clip whole, over a blurred copy of itself", async () => {
  const { composeOpeningFrame, imagePreview } = await import("../src/lib/video-frame.ts");
  const screenshot = await make(["-f", "lavfi", "-i", "testsrc2=s=1600x1000", "-frames:v", "1", "-f", "image2", "-c:v", "png"]);
  const preview = await imagePreview(screenshot);
  assert.deepEqual([preview.width, preview.height], [1600, 1000]);
  const frame = await composeOpeningFrame(screenshot, { portrait: true });
  assert.deepEqual([...frame.subarray(0, 2)], [0xff, 0xd8], "a JPEG for Runway");
  assert.deepEqual(Object.values(await imagePreview(frame)).slice(1), [720, 1280]);
  // A website hero with large text: the band above it is a smooth gradient of its colours, not a blurred copy whose
  // shapes the video model would animate into invented lettering. The blurred copy showed 11 such shapes here.
  const lines = ["Your Social Media.", "Planned. Created.", "Scheduled."].map((text, index) => `drawtext=fontfile=assets/fonts/Poppins-Bold.ttf:text='${text}':x=80:y=${180 + index * 150}:fontsize=120:fontcolor=white`).join(",");
  const hero = await make(["-f", "lavfi", "-i", "color=c=0x1b1446:s=1600x900", "-vf", lines, "-frames:v", "1", "-f", "image2", "-c:v", "png"]);
  const heroFrame = await composeOpeningFrame(hero, { portrait: true });
  const band = spawnSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-vf", "crop=720:300:0:0,scale=72:30:flags=area,format=gray", "-f", "rawvideo", "pipe:1"], { input: heroFrame, encoding: "buffer", maxBuffer: 8 * 1024 * 1024 }).stdout;
  let shapes = 0;
  for (let y = 0; y < 30; y++) for (let x = 1; x < 71; x++) if (band[y * 72 + x] - band[y * 72 + x - 1] >= 2 && band[y * 72 + x] - band[y * 72 + x + 1] >= 2) shapes++;
  assert.equal(shapes, 0, "No shapes in the band above the picture");
  await assert.rejects(imagePreview(Buffer.from("not an image")));
});

test("captions follow the voice: short lines, sentence breaks, timed by length", async () => {
  const { captionChunks, captionTimings } = await import("../src/lib/video-end-card.ts");
  const chunks = captionChunks("Tus pestañas, por fin en orden. Pinity las guarda en tableros visuales. ¡Pruébalo gratis!", 26);
  assert.deepEqual(chunks, ["Tus pestañas,", "por fin en orden.", "Pinity las guarda en", "tableros visuales.", "¡Pruébalo gratis!"]);
  assert.ok(chunks.every(chunk => chunk.length <= 26));
  const timings = captionTimings(chunks, 4.6);
  assert.equal(timings[0].from, 0.15);
  assert.ok(Math.abs(timings.at(-1).to - 4.75) < 0.02, "the last caption ends with the speech");
  for (let i = 1; i < timings.length; i++) assert.equal(timings[i].from, timings[i - 1].to);
  const { fitNarration } = await import("../src/lib/video-direction.ts");
  assert.equal(fitNarration("One two three. Four five six seven eight", 5), "One two three.");
  assert.equal(fitNarration("One two three four five six seven", 4), "One two three four.");
  assert.equal(fitNarration("Short one.", 11), "Short one.");
  // The staging clip ended its voice-over on "con.": a cut never stops on a preposition, article or conjunction.
  assert.equal(fitNarration("Convierte una sola idea en una semana de publicaciones personalizadas con la voz de tu marca.", 11),
    "Convierte una sola idea en una semana de publicaciones personalizadas.");
  assert.equal(fitNarration("Plan a whole week of posts for every network with the voice of your brand", 10), "Plan a whole week of posts for every network.");
  assert.equal(fitNarration("Crea, programa y mide cada publicación de tu marca en minutos", 8), "Crea, programa y mide cada publicación.");
  assert.equal(fitNarration("Organiza, programa y publica todo tu contenido en un solo lugar", 6), "Organiza, programa y publica todo.");
});

test("a clip gets its hook, captions and voice-over in one pass, with and without the closing card", async () => {
  const { composeVideo } = await import("../src/lib/video-end-card.ts");
  const video = await clip("720x1280", 4);
  const audio = await make(["-f", "lavfi", "-i", "sine=frequency=440:duration=5", "-c:a", "libmp3lame", "-b:a", "64k", "-f", "mp3"]);
  const narration = { audio, seconds: 5, text: "Your tabs, finally organized. Pinity keeps them on visual boards. Try it free!" };
  const hook = "Too many tabs? \"Fix it\" now: 100%";
  const voiced = await composeVideo(video, { portrait: true, hook, narration });
  assert.ok(Math.abs(await seconds(voiced) - 4) < 0.3, "no card: the clip keeps its length");
  const streams = spawnSync(ffmpeg, ["-hide_banner", "-i", "pipe:0"], { input: voiced, encoding: "buffer" }).stderr.toString();
  assert.match(streams, /Audio: aac/, "the voice is mixed in");
  const full = await composeVideo(video, { portrait: true, hook, narration, card, logo: null });
  assert.ok(Math.abs(await seconds(full) - 6.5) < 0.3, "clip + closing card");
  assert.match(spawnSync(ffmpeg, ["-hide_banner", "-i", "pipe:0"], { input: full, encoding: "buffer" }).stderr.toString(), /Audio: aac/);
  // Only a hook (the voice failed): still finished, silent.
  const hooked = await composeVideo(video, { portrait: false, hook: "Meet Pinity" });
  assert.doesNotMatch(spawnSync(ffmpeg, ["-hide_banner", "-i", "pipe:0"], { input: hooked, encoding: "buffer" }).stderr.toString(), /Audio:/);
  assert.equal(await composeVideo(video, { portrait: true, hook: "  ", narration: null, card: null }), video, "nothing to add");
});

test("the product picture opens the clip untouched, then fades into it, before captions and the closing card", async () => {
  const { composeVideo, OPENING_SECONDS } = await import("../src/lib/video-end-card.ts");
  // The generated clip is solid red; the product picture is solid blue, so each second shows which one is on screen.
  const video = await make(["-f", "lavfi", "-i", "color=c=red:s=720x1280:r=24:d=4", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4"]);
  const picture = await make(["-f", "lavfi", "-i", "color=c=blue:s=720x1280", "-frames:v", "1", "-f", "image2", "-c:v", "png"]);
  const opened = await composeVideo(video, { portrait: true, opening: picture });
  assert.ok(Math.abs(await seconds(opened) - (4 + OPENING_SECONDS)) < 0.3, "the opening adds its seconds to the clip");
  // Seeks after decoding the whole input from stdin (spawnSync feeds it) and averages the frame down to one pixel.
  const colourAt = (input, time) => [...spawnSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-ss", String(time), "-frames:v", "1", "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { input, encoding: "buffer", maxBuffer: 1024 * 1024 }).stdout];
  const [r0, , b0] = colourAt(opened, 0.5);
  assert.ok(b0 > 150 && r0 < 80, `the picture is shown first (rgb ${r0},${b0})`);
  const [r1, , b1] = colourAt(opened, OPENING_SECONDS + 2);
  assert.ok(r1 > 150 && b1 < 80, `then the clip plays (rgb ${r1},${b1})`);
  const full = await composeVideo(video, { portrait: true, opening: picture, card, logo: null, hook: "Meet Pinity" });
  assert.ok(Math.abs(await seconds(full) - (4 + OPENING_SECONDS + 2.5)) < 0.3, "opening + clip + closing card");
});
