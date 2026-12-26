import "./register-ts.mjs";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { JSDOM } from "jsdom";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "next/navigation") return { shortCircuit: true, url: "data:text/javascript,export function useRouter(){return globalThis.studioRouter;}" };
    if (specifier === "next/link") return { shortCircuit: true, url: "data:text/javascript,export default function Link(props){return globalThis.studioLink(props)}" };
    if (specifier === "next/image") return { shortCircuit: true, url: "data:text/javascript,export default function Image({unoptimized,...props}){return globalThis.studioImage(props)}" };
    return next(specifier, context);
  },
});
const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { url: "https://studio.example.test/app/studio" });
for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true })) {
  Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
}
globalThis.studioRouter = { refresh() {} };
const { act, createElement } = await import("react");
globalThis.studioImage = props => createElement("img", props);
globalThis.studioLink = props => createElement("a", props);
const { createRoot } = await import("react-dom/client");
const { AppLanguageProvider } = await import("../src/i18n/provider.tsx");
const { translations } = await import("../src/i18n/config.ts");
const { ContentStudioClient } = await import("../src/components/ContentStudioClient.tsx");
const { PostsManagerClient } = await import("../src/components/PostsManagerClient.tsx");
const { ToastProvider } = await import("../src/components/ToastProvider.tsx");
const originalFetch = globalThis.fetch;
// The media check waits 5 seconds between requests; the test only shortens that wait.
const originalSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (callback, delay, ...args) => originalSetTimeout(callback, delay === 5000 ? 5 : delay, ...args);
const settle = (ms = 30) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
const buttonNamed = key => [...document.querySelectorAll("button")].find(button => button.textContent.trim() === translations.en[key]);
const type = (field, value) => act(async () => {
  Object.getOwnPropertyDescriptor((field.tagName === "TEXTAREA" ? dom.window.HTMLTextAreaElement : dom.window.HTMLInputElement).prototype, "value").set.call(field, value);
  field.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
});
const buttonNamed2 = text => [...document.querySelectorAll("button")].find(button => button.textContent.trim() === text);
const stepState = id => document.querySelector(`[data-studio-step="${id}"]`).dataset.state;
const stages = () => Object.fromEntries([...document.querySelectorAll("[data-stage]")].map(item => [item.dataset.stage, item.dataset.state]));
const choose = id => act(async () => document.querySelector(`input[name="studio-action"][value="${id}"]`).click());
const confirmButton = () => document.querySelector("[data-studio-confirm]");
const aiCalls = () => calls.filter(call => call.url === "/api/ai/generate").length;
const draftCalls = () => calls.filter(call => call.body?.action === "create_media_draft");
/** Lets a scenario answer a request in its own way: return undefined to keep the default answer. */
let intercept = null;
const calls = [];
let currentKind = "image";
let preflightResponse = null;
const variant = { content: "Generated copy", hashtags: [], cta: "", formatLabel: "Text", characterCount: 14 };
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  calls.push({ url, method: init.method || "GET", body: typeof init.body === "string" ? JSON.parse(init.body) : null, key: new Headers(init.headers).get("Idempotency-Key") });
  const special = intercept && await intercept(url, calls.at(-1));
  if (special) return special;
  if (url === "/api/media") return Response.json({ assets: [{ id: 42, title: "Generated", assetType: currentKind, ...(currentKind === "video" ? { mimeType: "video/mp4" } : {}), generationStatus: "ready", url: "/api/media/42/content" }] });
  if (url === "/api/social/tiktok/creator-info?brandId=3") return Response.json({ accounts: [{ id: 7, accountName: "Creator", handle: "@creator", modes: ["direct"] }] });
  if (url === "/api/social/tiktok/creator-info") {
    const ready = calls.at(-1).body.mediaIds.includes(42);
    return Response.json({ creator: { creatorNickname: "Creator", privacyLevelOptions: ["SELF_ONLY"], maxVideoPostDurationSec: 60 },
      duration: ready ? 30 : null, creatorProof: ready ? "creator-proof" : null, mediaIssue: null, requiresAiDisclosure: ready });
  }
  if (url.startsWith("/api/media/generate?")) return preflightResponse ? await preflightResponse : Response.json({ ok: true });
  if (url === "/api/ai/generate") return Response.json({ ok: true, baseContent: "Generated copy", variants: { facebook: variant }, meta: { executionSource: "openai_live", model: "test", creditsCharged: 10 } });
  if (url === "/api/posts" && init.method === "POST" && JSON.parse(init.body).action === "create_media_draft") return Response.json({ ok: true, mediaAssetId: 42, post: { id: 12, status: "waiting_media", automaticMediaId: 42 } });
  if (url === "/api/posts" && init.method === "POST" && JSON.parse(init.body).action === "advance_media_draft") return Response.json({ ok: true, mediaAssetId: 42, post: { id: 12, status: "draft", mediaIds: [42] } });
  if (url === "/api/posts" && calls.at(-1).body?.status === "published") return Response.json({ ok: true, post: { id: 12, status: "published" }, publishing: [] });
  throw new Error(`Unexpected mock request ${url}`);
};
try {
  for (const kind of ["none", "image", "video", "gif"]) {
    currentKind = kind;
    calls.length = 0;
    const root = createRoot(document.getElementById("root"));
    try {
      await act(async () => root.render(createElement(AppLanguageProvider, { initialLocale: "en", initialMessages: translations["en"] }, createElement(ToastProvider, null, createElement(ContentStudioClient, {
        brands: [{ id: 3, name: "Brand", tone: "Professional", targetAudience: "", suggestedHashtags: [] }],
        defaultBrandId: 3, isTeamWorkspace: false, memberRole: "owner",
      })))));
      const topic = document.querySelector("input:not([type])");
      assert.equal(stepState("setup"), "active"); assert.equal(stepState("review"), "pending");
      assert.ok(document.querySelector("[data-studio-setup]"), "The Studio opens on Content Setup");
      assert.equal(document.querySelector("[data-studio-review]"), null, "No editor, previews or publishing controls in Step 1");
      assert.equal(buttonNamed("customer.text.478"), undefined);
      assert.ok(document.querySelector('[data-studio-step="review"]').disabled, "Step 2 opens only with content");
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(topic, "A subject");
        topic.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
        [...document.querySelectorAll("button")].find(button => button.textContent.trim() === "Facebook Pages").click();
      });
      if (kind !== "none") {
        await act(async () => document.querySelectorAll('input[name="studio-generation-media"]')[["none", "image", "video", "gif"].indexOf(kind)].click());
        assert.ok(document.querySelector(`input[name="studio-generation-media"]:checked`).parentElement.textContent.includes(translations.en[`customer.text.${kind === "image" ? "286" : kind === "video" ? "287" : "288"}`]));
        // The creative brief and, for video, the chosen length travel with the media request.
        const briefLabel = [...document.querySelectorAll("label")].find(label => label.textContent.trim() === translations.en["customer.text.413"]);
        const briefField = briefLabel.parentElement.querySelector("textarea");
        await act(async () => {
          Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value").set.call(briefField, "Chaotic browser tabs become an ordered space. No people.");
          briefField.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
        });
        if (kind === "video") {
          await act(async () => document.querySelector("input[name=studio-video-duration][data-duration=\"10\"]").click());
        } else assert.equal(document.querySelector("input[name=studio-video-duration]"), null, "Only video has a length");
      }
      // The text answer and then the media are held, to look at the Studio while each one is really pending.
      let releaseText; let mediaReady = false;
      const textHeld = new Promise(resolve => { releaseText = resolve; });
      intercept = async (url, call) => {
        if (url === "/api/ai/generate") await textHeld;
        if (call.body?.action === "advance_media_draft" && !mediaReady) return Response.json({ ok: true, mediaAssetId: 42, post: { id: 12, status: "waiting_media", mediaIds: [] } });
      };
      const generate = buttonNamed("customer.text.436");
      await act(async () => { generate.click(); generate.click(); });
      await settle();
      assert.equal(stages().text, "running", `${kind}: the legend follows the text request`);
      assert.equal(Object.keys(stages()).length, kind === "none" ? 1 : 5, "Media stages are listed only when media was requested");
      assert.ok(document.querySelector("[data-studio-overlay]").closest(".relative"), "The overlay belongs to the Studio workspace");
      assert.ok(document.querySelector("[data-generation-tip]").textContent.includes(translations.en["help.user.channels.tip"]), "The Help guide's tips are shown while generating");
      await act(async () => releaseText());
      await settle();
      if (kind !== "none") {
        assert.deepEqual(stages(), { check: "done", text: "done", request: "done", media: "running", attach: "pending" }, `${kind}: finished text does not finish the publication`);
        assert.ok(document.querySelector("[data-generation-tip]"), "Tips stay during media generation");
        assert.equal(document.querySelector("[data-studio-review]"), null, `${kind}: Step 2 waits for the media`);
        mediaReady = true;
        await settle(60);
      }
      intercept = null;
      assert.equal(document.querySelector("[data-studio-overlay]"), null);
      assert.equal(stepState("setup"), "completed"); assert.equal(stepState("review"), "active");
      assert.equal(document.querySelector("[data-studio-setup]"), null, "The form leaves the screen in Step 2");
      assert.equal(document.querySelector("[data-studio-review] textarea").value, "Generated copy");
      // Choosing is not doing: each action shows only what it needs, and has its own confirmation.
      assert.equal(confirmButton(), null, "Nothing is chosen by default");
      assert.equal(document.querySelector("[data-schedule-settings]"), null, "Scheduling settings are hidden by default");
      const beforeChoosing = calls.length;
      await choose("draft"); await settle(400);
      assert.equal(confirmButton().dataset.studioConfirm, "draft");
      assert.equal(document.querySelector("[data-schedule-settings], [data-destinations]"), null);
      await choose("publish"); await settle(400);
      assert.equal(confirmButton().textContent.trim(), translations.en["customer.text.478"]);
      assert.equal(confirmButton().disabled, false, `${kind}: immediate publishing is available in Step 2`);
      assert.equal(document.querySelector("[data-schedule-settings]"), null, "Publishing now asks for no schedule");
      await choose("schedule"); await settle(400);
      assert.equal(calls.slice(beforeChoosing).filter(call => call.url === "/api/posts").length, 0, "Choosing an action sends nothing");
      assert.ok(document.querySelector("[data-approval]") && document.querySelector("[data-notify]"));
      assert.equal(confirmButton().disabled, false, "The suggested date is ready to confirm");
      const dateField = document.querySelector('input[type="date"]'); const suggested = dateField.value;
      await type(dateField, "");
      assert.equal(confirmButton().disabled, true, "A schedule needs a date");
      await type(document.querySelector('input[type="date"]'), suggested);
      const timeSelector = document.querySelector(`select[aria-label="${translations.en["customer.schedule.time"]}"]`);
      assert.deepEqual([...timeSelector.options].map(option => option.value), ["06:00", "09:00", "12:00", "15:00", "18:00", "21:00"]);
      assert.ok(document.querySelector(`input[type="date"][aria-label="${translations.en["customer.schedule.date"]}"]`));
      if (kind === "none") assert.ok(document.querySelector('input[name="automatic-media-kind"][value="none"]').checked, "Deferred media starts empty");
      else {
        assert.equal(document.querySelector('input[name="automatic-media-kind"]'), null, "Existing media is not offered for generation again");
        assert.ok(document.querySelector("[data-existing-media]"));
      }
      assert.equal(calls.filter(call => call.url === "/api/ai/generate").length, 1, `${kind}: text request`);
      const mediaCall = calls.find(call => call.url === "/api/posts" && call.method === "POST");
      assert.equal(draftCalls().length, kind === "none" ? 0 : 1, "A double click requests one generation");
      // Going back and forward keeps everything and requests nothing.
      const paidBefore = aiCalls() + draftCalls().length;
      await type(document.querySelector("[data-studio-review] textarea"), "Edited copy");
      await act(async () => document.querySelector("[data-studio-back]").click());
      assert.equal(document.querySelector("input:not([type])").value, "A subject", "The setup is kept");
      assert.ok(document.querySelectorAll('input[name="studio-generation-media"]')[["none", "image", "video", "gif"].indexOf(kind)].checked, "The media preference is kept");
      await act(async () => document.querySelector('[data-studio-step="review"]').click());
      assert.equal(document.querySelector("[data-studio-review] textarea").value, "Edited copy", "The generated and edited text is kept");
      if (kind !== "none") assert.ok(document.querySelector('[data-attachment="42"]'), "The generated media is kept");
      assert.equal(aiCalls() + draftCalls().length, paidBefore, "Moving between steps does not generate anything");
      if (kind === "none") {
        assert.equal(mediaCall, undefined, "Text-only does not enqueue media");
      } else {
        assert.ok(calls.some(call => call.url.includes(`kind=${kind}`)), `${kind}: preflight`);
        assert.equal(mediaCall.body.automaticMedia.kind, kind);
        assert.equal(mediaCall.body.automaticMedia.brief, "Chaotic browser tabs become an ordered space. No people.", `${kind}: the creative brief reaches the media`);
        assert.equal(mediaCall.body.automaticMedia.duration, kind === "video" ? 10 : undefined);
        if (kind === "video") assert.ok(calls.some(call => call.url.includes("duration=10")), "The preflight checks the 10-second price");
        assert.equal(mediaCall.body.mediaLanguage, calls.find(call => call.url === "/api/ai/generate").body.language);
        assert.equal(mediaCall.body.action, "create_media_draft");
        assert.ok(mediaCall.key, "Media draft request is idempotent");
        assert.equal(mediaCall.body.baseContent, "Generated copy");
        assert.ok(document.querySelector(kind === "video" ? "video" : 'img[alt="Generated"]'), "Attached media is visible in the preview");
        if (kind === "video") {
          assert.ok(document.querySelector("[data-attachment=\"42\"]"), "The generated video is listed as an attachment");
          await act(async () => document.querySelector(`[data-attachment="42"] button[aria-label="${translations.en["customer.mediaDraft.remove"]}"]`).click());
          assert.equal(document.querySelector("[data-attachment]"), null, "Attached media can be removed from the post");
        }
        if (kind === "image") {
          await act(async () => document.querySelector('img[alt="Generated"]').dispatchEvent(new dom.window.Event("error")));
          assert.ok(document.body.textContent.includes(translations.en["customer.mediaDraft.previewFailed"]), "Preview errors are visible");
        }
      }
    } finally { await act(async () => root.unmount()); }
  }
  const teamRoot = createRoot(document.getElementById("root"));
  try {
    await act(async () => teamRoot.render(createElement(AppLanguageProvider, { initialLocale: "en", initialMessages: translations["en"] }, createElement(ToastProvider, null, createElement(ContentStudioClient, {
      brands: [{ id: 3, name: "Brand", tone: "Professional", targetAudience: "", suggestedHashtags: [] }],
      defaultBrandId: 3, isTeamWorkspace: true, memberRole: "editor",
    })))));
    await act(async () => document.querySelector("[data-studio-skip]").click());
    assert.ok(document.querySelector("[data-studio-setup]"), "Step 2 needs at least one channel");
    await act(async () => buttonNamed2("Facebook Pages").click());
    await act(async () => document.querySelector("[data-studio-skip]").click());
    await choose("publish");
    assert.equal(confirmButton().disabled, false, "Team review defaults do not hide direct user intent");
    await choose("schedule");
    assert.equal(document.querySelector("[data-approval]").value, "review");
    assert.equal(confirmButton().textContent.trim(), translations.en["customer.text.475"]);
    assert.equal(confirmButton().disabled, false, "A team can ask for approval before choosing the date");
  } finally { await act(async () => teamRoot.unmount()); }
  const byokRoot = createRoot(document.getElementById("root"));
  try {
    await act(async () => byokRoot.render(createElement(AppLanguageProvider, { initialLocale: "en", initialMessages: translations["en"] }, createElement(ToastProvider, null, createElement(ContentStudioClient, {
      brands: [{ id: 3, name: "Brand", tone: "Professional", targetAudience: "", suggestedHashtags: [] }],
      defaultBrandId: 3, isTeamWorkspace: false, memberRole: "owner", videoGeneration: false,
    })))));
    const kinds = [...document.querySelectorAll("input[name=studio-generation-media]")];
    assert.deepEqual(kinds.map(input => input.disabled), [false, false, true, true], "Video and GIF cannot be requested where they cannot be generated");
    assert.ok(document.querySelector("[data-video-unavailable]")?.textContent.includes(translations.en["customer.mediaDraft.videoNeedsManaged"]));
  } finally { await act(async () => byokRoot.unmount()); }
  // A generation started before a reload is picked up again; its media belongs to that saved draft, not to the editor.
  const resumedRoot = createRoot(document.getElementById("root"));
  try {
    const before = calls.length;
    await act(async () => resumedRoot.render(createElement(AppLanguageProvider, { initialLocale: "en", initialMessages: translations["en"] }, createElement(ToastProvider, null, createElement(ContentStudioClient, {
      brands: [{ id: 3, name: "Brand", tone: "Professional", targetAudience: "", suggestedHashtags: [] }],
      defaultBrandId: 3, isTeamWorkspace: false, memberRole: "owner", pendingMediaDraft: { postId: 12, assetId: 42, title: "Earlier post" },
    })))));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    assert.ok(calls.slice(before).some(call => call.body?.action === "advance_media_draft" && call.body.postId === 12), "The Studio resumes the pending generation");
    assert.ok(document.body.textContent.includes(translations.en["customer.mediaDraft.resumedReady"].replace("{title}", "Earlier post")));
    assert.equal(document.querySelector('[data-attachment="42"]'), null, "The resumed media is not mixed into the current editor");
  } finally { await act(async () => resumedRoot.unmount()); }
  currentKind = "video";
  const tiktokRoot = createRoot(document.getElementById("root"));
  try {
    await act(async () => tiktokRoot.render(createElement(AppLanguageProvider, { initialLocale: "en", initialMessages: translations["en"] }, createElement(ToastProvider, null, createElement(ContentStudioClient, {
      brands: [{ id: 3, name: "Brand", tone: "Professional", targetAudience: "", suggestedHashtags: [] }],
      defaultBrandId: 3, isTeamWorkspace: false, memberRole: "owner",
    })))));
    const control = label => [...document.querySelectorAll("label")].find(element =>
      [...element.childNodes].some(node => node.nodeType === 3 && node.textContent === label))?.querySelector("input, select");
    const select = async (key, value) => {
      const field = control(translations.en[`social.tiktok.${key}`]);
      await act(async () => { field.value = value; field.dispatchEvent(new dom.window.Event("change", { bubbles: true })); });
    };
    await act(async () => buttonNamed2("TikTok").click());
    await act(async () => document.querySelector("[data-studio-skip]").click());
    await settle();
    await choose("publish");
    await settle();
    await act(async () => control("Generated").click());
    await settle();
    await select("account", "7");
    await select("mode", "direct");
    await select("privacy", "SELF_ONLY");
    await act(async () => control(translations.en["social.tiktok.aiGenerated"]).click());
    const consent = control(translations.en["social.tiktok.consent"]);
    assert.equal(consent.disabled, false, "Automatic generation does not mask an attached, ready TikTok video");
    await act(async () => consent.click());
    assert.equal(confirmButton().disabled, false);
    await act(async () => confirmButton().click());
    const request = calls.find(call => call.body?.status === "published");
    assert.deepEqual(request?.body.mediaIds, [42]);
    assert.equal(request.body.automaticMedia, null);
    assert.equal(request.body.tiktokOptions.consent, true);
  } finally { await act(async () => tiktokRoot.unmount()); }
  calls.length = 0;
  let resolvePreflight;
  preflightResponse = new Promise(resolve => { resolvePreflight = resolve; });
  const root = createRoot(document.getElementById("root"));
  try {
    await act(async () => root.render(createElement(AppLanguageProvider, { initialLocale: "en", initialMessages: translations["en"] }, createElement(ToastProvider, null, createElement(ContentStudioClient, {
      brands: [{ id: 3, name: "Brand", tone: "Professional", targetAudience: "", suggestedHashtags: [] }],
      defaultBrandId: 3, isTeamWorkspace: false, memberRole: "owner",
    })))));
    await act(async () => {
      const topic = document.querySelector("input:not([type])");
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(topic, "A subject");
      topic.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      [...document.querySelectorAll("button")].find(button => button.textContent.trim() === "Facebook Pages").click();
      document.querySelectorAll('input[name="studio-generation-media"]')[1].click();
    });
    await act(async () => {
      [...document.querySelectorAll("button")].find(button => button.textContent.trim() === translations.en["customer.text.436"]).click();
    });
    assert.equal(stages().check, "running", "The preflight is a real stage");
    assert.ok(document.querySelector("[data-studio-setup]").hasAttribute("inert"), "The form cannot be changed during generation");
    assert.ok(buttonNamed("customer.text.436").disabled);
    await act(async () => {
      resolvePreflight(Response.json({ error: "Provider unavailable" }, { status: 409 }));
      await new Promise(resolve => setTimeout(resolve, 30));
    });
    assert.ok(document.body.textContent.includes("Provider unavailable"), "Preflight rejection is visible");
    assert.equal(calls.filter(call => call.url === "/api/ai/generate" || (call.url === "/api/posts" && call.method === "POST")).length, 0, "A rejected preflight makes no generation or draft request");
    assert.equal(stages().check, "failed");
    await act(async () => document.querySelector("[data-run-back]").click());
    assert.equal(document.querySelector("[data-studio-overlay]"), null);
    assert.equal(document.querySelector("input:not([type])").value, "A subject", "A failure keeps the setup");
  } finally { await act(async () => root.unmount()); }
  preflightResponse = null;

  // Failure and recovery: only the failed stage is repeated, and nothing waits forever.
  const withStudio = async (kindIndex, scenario) => {
    calls.length = 0; currentKind = "image";
    const studio = createRoot(document.getElementById("root"));
    try {
      await act(async () => studio.render(createElement(AppLanguageProvider, { initialLocale: "en", initialMessages: translations["en"] }, createElement(ToastProvider, null, createElement(ContentStudioClient, {
        brands: [{ id: 3, name: "Brand", tone: "Professional", targetAudience: "", suggestedHashtags: [] }],
        defaultBrandId: 3, isTeamWorkspace: false, memberRole: "owner",
      })))));
      await type(document.querySelector("input:not([type])"), "A subject");
      await act(async () => buttonNamed2("Facebook Pages").click());
      await act(async () => document.querySelectorAll('input[name="studio-generation-media"]')[kindIndex].click());
      await scenario(async () => { await act(async () => buttonNamed("customer.text.436").click()); await settle(80); });
    } finally { intercept = null; await act(async () => studio.unmount()); }
  };
  const retry = async () => { await act(async () => document.querySelector("[data-run-retry]").click()); await settle(80); };
  const inReview = () => !!document.querySelector("[data-studio-review]") && !document.querySelector("[data-studio-overlay]");

  await withStudio(0, async generate => {
    intercept = url => url === "/api/ai/generate" ? Response.json({ error: "Text provider down", code: "AI_REQUEST_FAILED", safeToRetry: true }, { status: 502 }) : undefined;
    await generate();
    assert.equal(stages().text, "failed");
    assert.ok(document.querySelector("[role=alert]").textContent.includes("Text provider down"));
    assert.equal(document.querySelector("[data-run-continue]"), null, "Without text there is nothing to continue with");
    intercept = null;
    await retry();
    assert.ok(inReview(), "A text failure recovers with a retry");
    assert.equal(aiCalls(), 2);
  });
  await withStudio(1, async generate => {
    let failMedia = true;
    intercept = (url, call) => call.body?.action === "advance_media_draft" && failMedia ? Response.json({ ok: true, mediaAssetId: 42, post: { id: 12, status: "media_failed", mediaIds: [], approvalNote: "Image provider failed" } }) : undefined;
    await generate();
    assert.deepEqual(stages(), { check: "done", text: "done", request: "done", media: "failed", attach: "pending" });
    assert.ok(document.querySelector("[role=alert]").textContent.includes("Image provider failed"));
    await act(async () => document.querySelector("[data-run-continue]").click());
    assert.equal(document.querySelector("[data-studio-review] textarea").value, "Generated copy", "The text survives a media failure");
    failMedia = false;
    await act(async () => document.querySelector("[data-run-notice] button").click());
    await settle(80);
    assert.ok(inReview());
    assert.ok(document.querySelector('[data-attachment="42"]'));
    assert.equal(aiCalls(), 1, "Retrying the media does not write the text again");
    assert.equal(draftCalls().length, 2);
    assert.equal(draftCalls()[1].body.postId, 12, "The retry goes into the same draft, not a second post");
    assert.notEqual(draftCalls()[1].key, draftCalls()[0].key, "A new attempt is a new request");
  });
  await withStudio(1, async generate => {
    let drop = true;
    intercept = (url, call) => call.body?.action === "create_media_draft" && drop ? Response.json({ error: "Gateway" }, { status: 502 }) : undefined;
    await generate();
    assert.equal(stages().request, "failed");
    assert.equal(document.querySelector("[data-run-continue]"), null, "An unconfirmed request must be settled first");
    drop = false;
    await retry();
    assert.ok(inReview());
    assert.equal(draftCalls()[1].key, draftCalls()[0].key, "An unconfirmed request is repeated with the same key");
    assert.equal(aiCalls(), 1);
  });
  await withStudio(1, async generate => {
    let offline = true;
    intercept = (url, call) => call.body?.action === "advance_media_draft" && offline ? Response.json({ error: "Status unavailable" }, { status: 503 }) : undefined;
    await generate(); await settle(200);
    assert.equal(stages().media, "failed", "Repeated check failures stop instead of loading forever");
    const checks = calls.filter(call => call.body?.action === "advance_media_draft").length;
    assert.equal(checks, 6);
    await settle(60);
    assert.equal(calls.filter(call => call.body?.action === "advance_media_draft").length, checks, "Checking has stopped");
    assert.equal(document.querySelector("[data-run-retry]").textContent, translations.en["studioFlow.checkAgain"]);
    await act(async () => document.querySelector("[data-run-back]").click());
    assert.ok(buttonNamed("customer.text.436").disabled, "A second generation cannot start while the first may be running");
    offline = false;
    await act(async () => document.querySelector("[data-run-notice] button").click());
    await settle(80);
    assert.ok(inReview());
    assert.equal(draftCalls().length, 1, "Checking again never requests another generation");
  });
  await withStudio(1, async generate => {
    let broken = true;
    intercept = url => url === "/api/media" && broken ? Response.json({ error: "x" }, { status: 500 }) : undefined;
    await generate();
    assert.equal(stages().attach, "failed", "Step 2 does not open with media it cannot show");
    broken = false;
    await retry();
    assert.ok(inReview());
    assert.equal(draftCalls().length, 1);
  });
  await withStudio(1, async generate => {
    const realNow = Date.now; let offset = 0;
    Date.now = () => realNow() + offset;
    try {
      intercept = (url, call) => call.body?.action === "advance_media_draft" && offset < 5e6 ? Response.json({ ok: true, mediaAssetId: 42, post: { id: 12, status: "waiting_media", mediaIds: [] } }) : undefined;
      await generate();
      assert.equal(stages().media, "running");
      offset = 21 * 60 * 1000;
      await settle(60);
      assert.ok(document.querySelector("[role=alert]").textContent.includes(translations.en["studioFlow.timedOut"]), "A very long wait asks what to do");
      offset = 6e6;
      await retry();
      assert.ok(inReview());
    } finally { Date.now = realNow; }
  });
  // Publishing, scheduling and saving: real requests, saved results, one submission.
  const result = (id, extra = {}) => ({ id, postId: 12, platform: "facebook", accountId: id, accountName: `Page ${id}`, accountHandle: null, status: "queued", deliveryMode: "immediate",
    scheduledFor: "2026-12-01T10:00:00.000Z", publishedAt: null, externalPostId: null, permalink: null, linkStatus: null, linkReason: null, errorMessage: null, retryable: false, ...extra });
  const link = id => `https://www.facebook.com/${id}_1`;
  const published = id => result(id, { status: "completed", publishedAt: "2026-12-01T10:00:01.000Z", externalPostId: `${id}_1`, permalink: link(id), linkStatus: "available" });
  const failedResult = id => result(id, { status: "failed", errorMessage: "Provider said no", retryable: true });
  const pages = [7, 8].map(id => ({ id, brandId: 3, platform: "facebook", accountName: `Page ${id}`, handle: "" }));
  const inPublishing = async (props, scenario) => {
    calls.length = 0;
    const studio = createRoot(document.getElementById("root"));
    try {
      await act(async () => studio.render(createElement(AppLanguageProvider, { initialLocale: "en", initialMessages: translations["en"] }, createElement(ToastProvider, null, createElement(ContentStudioClient, {
        brands: [{ id: 3, name: "Brand", tone: "Professional", targetAudience: "", suggestedHashtags: [] }],
        defaultBrandId: 3, isTeamWorkspace: false, memberRole: "owner", ...props,
      })))));
      await type(document.querySelector("input:not([type])"), "A subject");
      await act(async () => buttonNamed2("Facebook Pages").click());
      await act(async () => document.querySelector("[data-studio-skip]").click());
      await type(document.querySelector("[data-studio-review] textarea"), "My words");
      await scenario();
    } finally { intercept = null; await act(async () => studio.unmount()); }
  };
  const saves = () => calls.filter(call => call.url === "/api/posts" && call.method === "POST");
  const jobCalls = action => calls.filter(call => call.url === "/api/jobs" && call.body.action === action);
  const card = id => document.querySelector(`[data-destination="${id}"]`);

  await inPublishing({ accounts: pages }, async () => {
    await choose("publish");
    assert.equal(confirmButton().disabled, true, "Two pages are connected: the customer decides where it goes");
    await act(async () => document.querySelector('[data-account="7"]').click());
    await act(async () => document.querySelector('[data-account="8"]').click());
    let release; const held = new Promise(resolve => { release = resolve; });
    let retried = false;
    intercept = async (url, call) => {
      if (url === "/api/posts" && call.method === "POST") return Response.json({ ok: true, post: { id: 12, status: "publishing" }, publishing: [result(7), result(8)] });
      if (url !== "/api/jobs") return;
      if (call.body.action === "retry") { retried = true; return Response.json({ ok: true, publication: published(8) }); }
      if (call.body.jobId === 8) await held;
      return Response.json({ ok: true, publication: call.body.jobId === 7 ? published(7) : failedResult(8) });
    };
    await act(async () => { confirmButton().click(); confirmButton().click(); });
    await settle();
    assert.equal(saves().length, 1, "A double click publishes once");
    assert.equal(saves()[0].body.deferPublishing, true);
    assert.deepEqual(saves()[0].body.accountIds, [7, 8]);
    assert.equal(saves()[0].body.scheduledAt, null);
    assert.equal(saves()[0].body.automaticMedia, null);
    assert.ok(saves()[0].key, "Publishing is idempotent");
    assert.deepEqual(stages(), { save: "done", "destination-7": "done", "destination-8": "running" }, "Each destination shows its own saved state");
    assert.ok(document.querySelector("[data-generation-tip]"), "The same tips are used while publishing");
    assert.ok(document.querySelector("[data-studio-review]").hasAttribute("inert"));
    await act(async () => release());
    await settle();
    assert.equal(document.querySelector("[data-studio-overlay]"), null);
    assert.equal(document.querySelector("[data-studio-outcome]").dataset.studioOutcome, "partial");
    assert.deepEqual(["total", "published", "failed", "pending"].map(name => document.querySelector(`[data-count="${name}"]`).textContent), ["2", "1", "1", "0"]);
    const open = card(7).querySelector("a[data-open-post]");
    assert.equal(open.getAttribute("href"), link(7)); assert.equal(open.target, "_blank"); assert.match(open.rel, /noopener/);
    assert.equal(card(7).querySelector("[data-retry-destination]"), null, "A published destination cannot be retried");
    assert.ok(card(8).textContent.includes("Provider said no"));
    assert.ok(document.querySelector("[data-view-publications]").getAttribute("href").endsWith("/app/posts?postId=12"));
    await act(async () => card(8).querySelector("[data-retry-destination]").click());
    await settle();
    assert.ok(retried);
    assert.deepEqual(jobCalls("retry").map(call => call.body.jobId), [8], "Only the failed destination is sent again");
    assert.equal(saves().length, 1);
    assert.equal(document.querySelector("[data-studio-outcome]").dataset.studioOutcome, "success");
    await act(async () => document.querySelector("[data-create-another]").click());
    assert.equal(document.querySelector("[data-studio-setup] input:not([type])").value, "", "Another post starts clean");
    assert.equal(document.querySelector("[data-studio-outcome]"), null);
  });
  await inPublishing({ accounts: pages.slice(0, 1) }, async () => {
    let lose = true;
    intercept = (url, call) => {
      if (url === "/api/jobs") return Response.json({ ok: true, publication: published(7) });
      if (url === "/api/posts" && call.method === "POST") return lose ? Response.json({ error: "Gateway" }, { status: 502 }) : Response.json({ ok: true, post: { id: 12, status: "publishing" }, publishing: [result(7)] });
    };
    await choose("publish");
    await act(async () => confirmButton().click()); await settle();
    assert.equal(stages().save, "failed");
    lose = false;
    await act(async () => document.querySelector("[data-submit-retry]").click()); await settle();
    assert.equal(saves().length, 2);
    assert.equal(saves()[1].key, saves()[0].key, "A lost answer is repeated as the same request, so it cannot publish twice");
    assert.equal(document.querySelector("[data-studio-outcome]").dataset.studioOutcome, "success");
  });
  await inPublishing({ accounts: pages.slice(0, 1) }, async () => {
    intercept = (url, call) => url === "/api/posts" && call.method === "POST" ? Response.json({ ok: true, post: { id: 12, status: call.body.status, scheduledAt: call.body.scheduledAt } }) : undefined;
    await choose("draft");
    await act(async () => confirmButton().click()); await settle();
    assert.equal(saves()[0].body.status, "draft"); assert.equal(saves()[0].body.scheduledAt, null); assert.equal(saves()[0].body.automaticMedia, null);
    assert.ok(document.querySelector("[data-draft-saved]"));
    assert.equal(document.querySelector("[data-studio-review] textarea").value, "My words");
    await choose("schedule"); await settle(400);
    const setField = async (field, value) => act(async () => {
      Object.getOwnPropertyDescriptor((field.tagName === "SELECT" ? dom.window.HTMLSelectElement : dom.window.HTMLInputElement).prototype, "value").set.call(field, value);
      field.dispatchEvent(new dom.window.Event(field.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
    });
    await setField(document.querySelector('input[type="date"]'), `${new Date().getFullYear() + 1}-06-15`);
    await setField(document.querySelector(`select[aria-label="${translations.en["customer.schedule.time"]}"]`), "15:00");
    assert.equal(confirmButton().disabled, false);
    await act(async () => confirmButton().click()); await settle();
    assert.equal(saves()[1].body.action, "update", "The saved draft is scheduled, not copied");
    assert.equal(saves()[1].body.status, "scheduled");
    assert.equal(document.querySelector("[data-studio-outcome]").dataset.studioOutcome, "scheduled");
    assert.match(document.querySelector('[data-scheduled="date"]').textContent, /June 15/);
    assert.ok(document.querySelector('[data-scheduled="timezone"]') && document.querySelector('[data-scheduled="preference"]'));
    assert.ok(document.querySelector("[data-studio-outcome]").textContent.includes("Page 7"));
    assert.equal(document.querySelector("[data-open-post]"), null, "A scheduled post is not shown as published");
    assert.equal(jobCalls("check_publication").length, 0);
  });
  calls.length = 0;
  const postsRoot = createRoot(document.getElementById("root"));
  try {
    await act(async () => postsRoot.render(createElement(AppLanguageProvider, { initialLocale: "en", initialMessages: translations["en"] }, createElement(ToastProvider, null, createElement(PostsManagerClient, {
      isTeamWorkspace: false, memberRole: "owner", posts: [{
        id: 12, title: "Waiting draft", baseContent: "Generated copy", contentType: "Post", status: "waiting_media", platforms: ["facebook"],
        scheduledAt: null, createdByAgent: false, approvalNote: null, requiresApproval: false, media: [], variants: {}, timezone: "UTC",
        automaticMedia: { kind: "image" }, automaticMediaStatus: "queued", mediaDraft: true, publications: [],
      }],
    })))));
    await act(async () => {
      [...document.querySelectorAll("button")].find(button => button.textContent.trim() === translations.en["customer.mediaDraft.resume"]).click();
      await new Promise(resolve => setTimeout(resolve, 30));
    });
    assert.ok(calls.some(call => call.body?.action === "advance_media_draft" && call.body.postId === 12), "Posts resumes the existing draft");
    assert.ok(document.body.textContent.includes(translations.en["customer.mediaDraft.ready"]));
  } finally { await act(async () => postsRoot.unmount()); }
  const attachedRoot = createRoot(document.getElementById("root"));
  try {
    await act(async () => attachedRoot.render(createElement(AppLanguageProvider, { initialLocale: "en", initialMessages: translations["en"] }, createElement(ToastProvider, null, createElement(PostsManagerClient, {
      isTeamWorkspace: true, memberRole: "editor", posts: [{
        id: 14, title: "Attached generated image", brandId: 3, baseContent: "Ready to publish", contentType: "Post", status: "pending_approval", platforms: ["facebook"],
        scheduledAt: null, createdByAgent: false, approvalNote: null, requiresApproval: true,
        media: [{ id: 140, title: "Generated image", assetType: "image", url: "/media/140", generationStatus: "ready" }], mediaIds: [140],
        tiktokOptions: null, variants: {}, timezone: "UTC", automaticMedia: { kind: "image" }, automaticMediaStatus: "ready", mediaDraft: false, publications: [],
      }],
    })))));
    const publishNow = [...document.querySelectorAll("button")].find(button => button.textContent.trim() === translations.en["customer.text.478"]);
    assert.ok(publishNow && !publishNow.disabled, "Attached media can publish immediately despite review and automatic-media settings");
  } finally { await act(async () => attachedRoot.unmount()); }
  const blockedPostsRoot = createRoot(document.getElementById("root"));
  try {
    await act(async () => blockedPostsRoot.render(createElement(AppLanguageProvider, { initialLocale: "en", initialMessages: translations["en"] }, createElement(ToastProvider, null, createElement(PostsManagerClient, {
      isTeamWorkspace: false, memberRole: "owner", focusPostId: 15, posts: [
        {
          id: 13, title: "TikTok post", brandId: 3, baseContent: "TikTok caption", contentType: "Post", status: "draft", platforms: ["tiktok"],
          scheduledAt: null, createdByAgent: false, approvalNote: null, requiresApproval: false, media: [], mediaIds: [], tiktokOptions: null,
          variants: {}, timezone: "UTC", automaticMedia: null, automaticMediaStatus: null, mediaDraft: false, publications: [],
        },
        {
          id: 15, title: "Failed across channels", brandId: 3, baseContent: "Post text", contentType: "Post", status: "failed", platforms: ["facebook", "x"],
          scheduledAt: null, createdByAgent: false, approvalNote: null, requiresApproval: false, media: [], mediaIds: [], tiktokOptions: null,
          variants: {}, timezone: "UTC", automaticMedia: null, automaticMediaStatus: null, mediaDraft: false,
          publications: [
            { ...failedResult(150), postId: 15, errorMessage: "Facebook rejected the post" },
            { ...result(151), postId: 15, platform: "x", status: "blocked", errorMessage: "Connect an X account" },
            { ...published(152), postId: 15 },
          ],
        },
      ],
    })))));
    assert.equal(document.querySelectorAll("#post-15 [data-destination] [role=alert]").length, 2, "Every failed platform has its own message");
    assert.match(card(150).textContent, /Facebook.*Facebook rejected the post/);
    assert.match(card(151).textContent, /X.*Connect an X account/);
    assert.equal(card(152).querySelector("a[data-open-post]").getAttribute("href"), link(152), "Posts keeps the published link");
    assert.ok(document.querySelector("#post-15").textContent.includes(translations.en["publication.outcome.partial"]));
    assert.ok(document.querySelector("#post-15 input[name='automatic-media-kind']"), "The linked post is expanded on arrival");
    const publishNow = [...document.querySelectorAll("button")].find(button => button.textContent.trim() === translations.en["customer.text.478"]);
    assert.ok(publishNow?.disabled, "TikTok consent remains a genuine API blocker");
    assert.equal(publishNow.parentElement.title, translations.en["social.tiktok.reviewRequired"]);
    assert.ok(publishNow.querySelector("svg"), "A blocked action shows the missing requirement icon");
  } finally { await act(async () => blockedPostsRoot.unmount()); }
  console.log("Studio UI checks passed: two-step flow for text-only and image/video/GIF, real stage legend, back navigation, recovery without repeating finished work, idempotency, attachment and preview, contextual actions, per-destination results, independent retry and schedule confirmation. Providers were mocked.");
} finally {
  globalThis.fetch = originalFetch;
  dom.window.close();
}
