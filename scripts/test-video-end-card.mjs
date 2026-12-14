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
  await assert.rejects(imagePreview(Buffer.from("not an image")));
});
