import "./register-ts.mjs";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { JSDOM } from "jsdom";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "next/navigation") return { shortCircuit: true, url: "data:text/javascript,export function useRouter(){return globalThis.studioRouter;}" };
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
const { createRoot } = await import("react-dom/client");
const { AppLanguageProvider } = await import("../src/i18n/provider.tsx");
const { translations } = await import("../src/i18n/config.ts");
const { ContentStudioClient } = await import("../src/components/ContentStudioClient.tsx");
const { PostsManagerClient } = await import("../src/components/PostsManagerClient.tsx");
const { ToastProvider } = await import("../src/components/ToastProvider.tsx");
const originalFetch = globalThis.fetch;
const calls = [];
let currentKind = "image";
let preflightResponse = null;
const variant = { content: "Generated copy", hashtags: [], cta: "", formatLabel: "Text", characterCount: 14 };
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  calls.push({ url, method: init.method || "GET", body: typeof init.body === "string" ? JSON.parse(init.body) : null, key: new Headers(init.headers).get("Idempotency-Key") });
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
      const timeSelector = document.querySelector(`select[aria-label="${translations.en["customer.schedule.time"]}"]`);
      assert.deepEqual([...timeSelector.options].map(option => option.value), ["06:00", "09:00", "12:00", "15:00", "18:00", "21:00"]);
      assert.ok(document.querySelector(`input[type="date"][aria-label="${translations.en["customer.schedule.date"]}"]`));
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(topic, "A subject");
        topic.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
        [...document.querySelectorAll("button")].find(button => button.textContent.trim() === "Facebook Pages").click();
      });
      if (kind !== "none") {
        await act(async () => document.querySelector(`input[name="automatic-media-kind"][value="${kind}"]`).click());
        assert.ok(document.querySelector(`input[name="studio-generation-media"]:checked`).parentElement.textContent.includes(translations.en[`customer.text.${kind === "image" ? "286" : kind === "video" ? "287" : "288"}`]));
        // The creative brief and, for video, the chosen length travel with the media request.
        const briefLabel = [...document.querySelectorAll("label")].find(label => label.textContent.trim() === translations.en["customer.text.413"]);
        const briefField = briefLabel.parentElement.querySelector("textarea");
        await act(async () => {
          Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value").set.call(briefField, "Chaotic browser tabs become an ordered space. No people.");
          briefField.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
        });
        if (kind === "video") {
          assert.equal(document.querySelectorAll("input[name=automatic-media-duration]").length, 2, "The scheduling selector also offers the length");
          await act(async () => document.querySelector("input[name=studio-video-duration][data-duration=\"10\"]").click());
        } else assert.equal(document.querySelector("input[name=studio-video-duration]"), null, "Only video has a length");
      }
      const publishNow = [...document.querySelectorAll("button")].find(button => button.textContent.trim() === translations.en["customer.text.478"]);
      assert.ok(publishNow && !publishNow.disabled, `${kind}: immediate publishing is not hidden behind automatic media settings`);
      const generate = [...document.querySelectorAll("button")].find(button => button.textContent.trim() === translations.en["customer.text.436"]);
      await act(async () => { generate.click(); await new Promise(resolve => setTimeout(resolve, 30)); });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
      assert.equal(calls.filter(call => call.url === "/api/ai/generate").length, 1, `${kind}: text request`);
      const mediaCall = calls.find(call => call.url === "/api/posts" && call.method === "POST");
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
        assert.ok(document.body.textContent.includes(translations.en["customer.mediaDraft.ready"]));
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
    const publishNow = [...document.querySelectorAll("button")].find(button => button.textContent.trim() === translations.en["customer.text.478"]);
    assert.ok(publishNow && !publishNow.disabled, "Team review defaults do not hide direct user intent");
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
    await act(async () => {
      [...document.querySelectorAll("button")].find(button => button.textContent.trim() === "TikTok").click();
      control("Generated").click();
      document.querySelector('input[name="automatic-media-kind"][value="video"]').click();
    });
    await select("account", "7");
    await select("mode", "direct");
    await select("privacy", "SELF_ONLY");
    await act(async () => control(translations.en["social.tiktok.aiGenerated"]).click());
    const consent = control(translations.en["social.tiktok.consent"]);
    assert.equal(consent.disabled, false, "Automatic generation does not mask an attached, ready TikTok video");
    await act(async () => consent.click());
    const publish = [...document.querySelectorAll("button")].find(button => button.textContent.trim() === translations.en["customer.text.478"]);
    assert.equal(publish.disabled, false);
    await act(async () => publish.click());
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
      document.querySelector('input[name="automatic-media-kind"][value="image"]').click();
    });
    await act(async () => {
      [...document.querySelectorAll("button")].find(button => button.textContent.trim() === translations.en["customer.text.436"]).click();
    });
    assert.ok([...document.querySelectorAll("button")].find(button => button.textContent.trim() === translations.en["customer.text.473"]).disabled, "Draft saving is disabled during preflight");
    await act(async () => {
      resolvePreflight(Response.json({ error: "Provider unavailable" }, { status: 409 }));
      await new Promise(resolve => setTimeout(resolve, 30));
    });
    assert.ok(document.body.textContent.includes("Provider unavailable"), "Preflight rejection is visible");
    assert.equal(calls.filter(call => call.url === "/api/ai/generate" || (call.url === "/api/posts" && call.method === "POST")).length, 0, "A rejected preflight makes no generation or draft request");
  } finally { await act(async () => root.unmount()); }
  preflightResponse = null;
  calls.length = 0;
  const postsRoot = createRoot(document.getElementById("root"));
  try {
    await act(async () => postsRoot.render(createElement(AppLanguageProvider, { initialLocale: "en", initialMessages: translations["en"] }, createElement(ToastProvider, null, createElement(PostsManagerClient, {
      isTeamWorkspace: false, memberRole: "owner", posts: [{
        id: 12, title: "Waiting draft", baseContent: "Generated copy", contentType: "Post", status: "waiting_media", platforms: ["facebook"],
        scheduledAt: null, createdByAgent: false, approvalNote: null, requiresApproval: false, media: [], variants: {}, timezone: "UTC",
        automaticMedia: { kind: "image" }, automaticMediaStatus: "queued", mediaDraft: true, publishingIssues: [],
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
        tiktokOptions: null, variants: {}, timezone: "UTC", automaticMedia: { kind: "image" }, automaticMediaStatus: "ready", mediaDraft: false, publishingIssues: [],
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
          variants: {}, timezone: "UTC", automaticMedia: null, automaticMediaStatus: null, mediaDraft: false, publishingIssues: [],
        },
        {
          id: 15, title: "Failed across channels", brandId: 3, baseContent: "Post text", contentType: "Post", status: "failed", platforms: ["facebook", "x"],
          scheduledAt: null, createdByAgent: false, approvalNote: null, requiresApproval: false, media: [], mediaIds: [], tiktokOptions: null,
          variants: {}, timezone: "UTC", automaticMedia: null, automaticMediaStatus: null, mediaDraft: false,
          publishingIssues: [
            { id: 150, platform: "facebook", status: "failed", errorMessage: "Facebook rejected the post" },
            { id: 151, platform: "x", status: "blocked", errorMessage: "Connect an X account" },
          ],
        },
      ],
    })))));
    const issues = document.querySelector("#post-15 [role=alert]");
    assert.ok(issues);
    assert.equal(issues.querySelectorAll("p").length, 2, "Every failed platform has its own message");
    assert.match(issues.textContent, /FACEBOOK.*Facebook rejected the post/);
    assert.match(issues.textContent, /X.*Connect an X account/);
    assert.ok(document.querySelector("#post-15 input[name='automatic-media-kind']"), "The linked post is expanded on arrival");
    const publishNow = [...document.querySelectorAll("button")].find(button => button.textContent.trim() === translations.en["customer.text.478"]);
    assert.ok(publishNow?.disabled, "TikTok consent remains a genuine API blocker");
    assert.equal(publishNow.parentElement.title, translations.en["social.tiktok.reviewRequired"]);
    assert.ok(publishNow.querySelector("svg"), "A blocked action shows the missing requirement icon");
  } finally { await act(async () => blockedPostsRoot.unmount()); }
  console.log("Studio UI checks passed: text-only and image/video/GIF requests, shared selection, idempotency, draft attachment and preview. Providers were mocked.");
} finally {
  globalThis.fetch = originalFetch;
  dom.window.close();
}
