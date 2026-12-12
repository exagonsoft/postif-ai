import "./register-ts.mjs";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "next/image") return next("next/image.js", context);
    if (specifier === "@/i18n/provider") {
      return { shortCircuit: true, url: "data:text/javascript,const t=(key,values)=>values ? `${key}:${values.seconds ?? values.requirements}` : key; export function useAppLanguage(){return {t,formatNumber:String};}" };
    }
    return next(specifier, context);
  },
});
const { TikTokPostControls } = await import("../src/components/TikTokPostControls.tsx");

const endpoint = "/api/social/tiktok/creator-info";
const media = [{ id: 12, title: "Test video", assetType: "video", mimeType: "video/mp4", generationStatus: "ready", url: "/api/media/12/content" }];
const directCreator = {
  creatorUsername: "creator", creatorNickname: "Current TikTok creator",
  privacyLevelOptions: ["MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"], commentDisabled: true, duetDisabled: false,
  stitchDisabled: true, maxVideoPostDurationSec: 60,
};

async function setup(t, { directDetails = {}, caption = "Editable caption" } = {}) {
  const dom = new JSDOM('<div id="root"></div>', { url: "https://app.example.test" });
  const requests = [];
  const changes = [];
  const globals = {
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator, IS_REACT_ACT_ENVIRONMENT: true,
    fetch: async (url, init) => {
      const body = init.body && JSON.parse(init.body);
      requests.push({ url, cache: init.cache, body });
      if (url === `${endpoint}?brandId=4`) {
        return Response.json({ accounts: [{ id: 7, accountName: "Saved account", handle: "@creator", modes: ["direct", "inbox"] }] });
      }
      if (url === endpoint && body?.mode === "direct") {
        return Response.json({ creator: directCreator, creatorProof: "direct-proof", duration: 30, mediaIssue: null, requiresAiDisclosure: true, ...directDetails });
      }
      if (url === endpoint && body?.mode === "inbox") {
        return Response.json({
          creator: { ...directCreator, privacyLevelOptions: [], maxVideoPostDurationSec: null },
          creatorProof: "inbox-proof", duration: null, mediaIssue: null, requiresAiDisclosure: true,
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    },
  };
  const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

  const host = dom.window.document.getElementById("root");
  const root = createRoot(host);
  t.after(async () => {
    try { await act(async () => root.unmount()); }
    finally {
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
      }
      dom.window.close();
    }
  });
  await act(async () => root.render(createElement(TikTokPostControls, {
    brandId: 4, title: "Test video", caption, revision: "v1", media, mediaIds: [12], onChange: value => changes.push(value),
  })));
  const control = key => Array.from(host.querySelectorAll("label"))
    .find(label => Array.from(label.childNodes).some(node => node.nodeType === 3 && node.textContent === `social.tiktok.${key}`))
    ?.querySelector("input, select");
  const select = async (key, value) => {
    const input = control(key);
    assert.ok(input, `expected select ${key}`);
    await act(async () => { input.value = value; input.dispatchEvent(new dom.window.Event("change", { bubbles: true })); });
  };
  const click = async key => {
    const input = control(key);
    assert.ok(input, `expected checkbox ${key}`);
    await act(async () => input.click());
  };
  return { host, requests, changes, control, select, click };
}

test("Direct Post uses fresh creator choices, requires disclosures and emits options only on explicit consent", async t => {
  const { host, requests, changes, control, select, click } = await setup(t);
  assert.equal(control("privacy"), undefined);
  await select("account", "7");
  await select("mode", "direct");
  assert.deepEqual(requests, [
    { url: `${endpoint}?brandId=4`, cache: "no-store", body: undefined },
    { url: endpoint, cache: "no-store", body: { brandId: 4, accountId: 7, mode: "direct", mediaIds: [12] } },
  ]);
  assert.match(host.textContent, /Current TikTok creator \(@creator\)/);
  assert.equal(host.querySelector("video")?.getAttribute("src"), media[0].url);
  assert.match(host.textContent, /social\.tiktok\.maxDuration:60/);
  const privacy = control("privacy");
  assert.deepEqual(Array.from(privacy.options, option => option.value), ["", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"]);
  assert.equal(privacy.value, "");
  for (const [key, disabled] of [["allowComment", true], ["allowDuet", false], ["allowStitch", true]]) {
    assert.equal(control(key).checked, false);
    assert.equal(control(key).disabled, disabled);
  }
  assert.equal(control("consent").disabled, true);
  await select("privacy", "SELF_ONLY");
  await click("disclosure");
  assert.equal(control("brandContent").disabled, true);
  await select("privacy", "MUTUAL_FOLLOW_FRIENDS");
  await click("aiGenerated");
  assert.equal(control("consent").disabled, true, "Commercial disclosure needs at least one brand choice");
  await click("aiGenerated");
  await click("brandContent");
  assert.equal(privacy.querySelector('[value="SELF_ONLY"]').disabled, true);
  assert.match(host.textContent, /social\.tiktok\.partnershipLabel/);
  assert.ok(host.querySelector('a[href$="/bc-policy/en"]'));
  assert.ok(host.querySelector('a[href$="/music-usage-confirmation/en"]'));
  assert.equal(control("consent").disabled, true, "Generated media requires the AI declaration");
  await click("aiGenerated");
  assert.equal(control("consent").disabled, false);
  assert.equal(control("consent").checked, false);
  assert.ok(changes.every(value => value === undefined));
  await click("consent");
  assert.deepEqual(changes.at(-1), {
    mode: "direct", accountId: 7, creatorProof: "direct-proof", consent: true, privacyLevel: "MUTUAL_FOLLOW_FRIENDS",
    allowComment: false, allowDuet: false, allowStitch: false, brandOrganic: false, brandContent: true, aiGenerated: true,
  });
  await click("allowDuet");
  assert.equal(control("consent").checked, false);
  assert.equal(changes.at(-1), undefined);
});

test("Switching to inbox drops Direct Post restrictions and requires new draft-specific consent", async t => {
  const { host, requests, changes, control, select, click } = await setup(t, { directDetails: { requiresAiDisclosure: false } });
  await select("account", "7");
  await select("mode", "direct");
  await select("privacy", "SELF_ONLY");
  await click("consent");
  assert.equal(changes.at(-1).mode, "direct");

  await select("mode", "inbox");
  assert.deepEqual(requests.at(-1).body, { brandId: 4, accountId: 7, mode: "inbox", mediaIds: [12] });
  for (const key of ["privacy", "allowComment", "allowDuet", "allowStitch", "disclosure", "aiGenerated", "consent"]) {
    assert.equal(control(key), undefined);
  }
  assert.match(host.textContent, /social\.tiktok\.inboxNotice/);
  assert.doesNotMatch(host.textContent, /social\.tiktok\.maxDuration|social\.tiktok\.musicTerms/);
  assert.equal(control("consentInbox").checked, false);
  assert.equal(control("consentInbox").disabled, false);
  assert.equal(changes.at(-1), undefined);
  await click("consentInbox");
  assert.deepEqual(changes.at(-1), {
    mode: "inbox", accountId: 7, creatorProof: "inbox-proof", consent: true, privacyLevel: null,
    allowComment: false, allowDuet: false, allowStitch: false, brandOrganic: false, brandContent: false, aiGenerated: false,
  });
});

test("A blank caption permits direct consent once the visible privacy requirement is resolved", async t => {
  const { host, changes, control, select, click } = await setup(t, { caption: "" });
  await select("account", "7");
  await select("mode", "direct");
  await click("aiGenerated");
  const consent = control("consent");
  const reason = host.ownerDocument.getElementById(consent.getAttribute("aria-describedby"));
  assert.equal(consent.disabled, true);
  assert.match(reason?.textContent, /social\.tiktok\.choosePrivacy/);
  assert.match(consent.parentElement.title, /social\.tiktok\.choosePrivacy/);
  await select("privacy", "SELF_ONLY");
  assert.equal(consent.disabled, false);
  assert.equal(consent.hasAttribute("aria-describedby"), false);
  await click("consent");
  assert.equal(changes.at(-1)?.consent, true);
});

test("An unverified video duration is explained next to the disabled checkbox", async t => {
  const { host, control, select, click } = await setup(t, { directDetails: { creatorProof: null, mediaIssue: "duration" } });
  await select("account", "7");
  await select("mode", "direct");
  await select("privacy", "SELF_ONLY");
  await click("aiGenerated");
  const consent = control("consent");
  assert.equal(consent.disabled, true);
  assert.match(host.ownerDocument.getElementById(consent.getAttribute("aria-describedby"))?.textContent, /social\.tiktok\.duration/);
});
