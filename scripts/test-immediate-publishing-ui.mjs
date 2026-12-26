import "./register-ts.mjs";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { JSDOM } from "jsdom";

globalThis.__immediateRouter = { refresh() {} };
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "next/navigation") return { shortCircuit: true, url: "data:text/javascript,export function useRouter(){return globalThis.__immediateRouter;}" };
    if (specifier === "@/i18n/provider") return { shortCircuit: true, url: "data:text/javascript,const t=key=>key; export function useAppLanguage(){return {t,formatDate:()=> 'date',formatNumber:String};}" };
    return next(specifier, context);
  },
});
const { PublicationResults } = await import("../src/components/PublicationResults.tsx");
const { ToastProvider } = await import("../src/components/ToastProvider.tsx");
const { CalendarClient } = await import("../src/components/CalendarClient.tsx");

test("calendar distinguishes immediate publication from scheduled jobs", () => {
  const job = { postId: 1, platform: "instagram", status: "processing", attempts: 1, maxAttempts: 3,
    scheduledFor: "2026-11-17T19:44:00.000Z", errorMessage: null, idempotencyKey: "test" };
  const html = renderToString(createElement(ToastProvider, null, createElement(CalendarClient, { posts: [], jobs: [
    { ...job, id: 1, deliveryMode: "immediate" },
    { ...job, id: 2, deliveryMode: "scheduled" },
  ] })));
  assert.match(html, /customer\.publish\.immediateStarted/);
  assert.equal((html.match(/customer\.text\.322/g) || []).length, 1);
});

const base = { id: 12, postId: 4, platform: "instagram", accountId: 1, accountName: "Shop", accountHandle: "@shop", status: "processing", deliveryMode: "immediate",
  scheduledFor: "2026-11-17T19:44:00.000Z", publishedAt: null, externalPostId: null, permalink: null, linkStatus: null, linkReason: null, errorMessage: null, retryable: false };
const live = { ...base, status: "completed", publishedAt: "2026-11-17T19:45:00.000Z", externalPostId: "99", permalink: "https://www.instagram.com/p/abc/", linkStatus: "available" };

async function setup(responses, result = base, props = {}) {
  const dom = new JSDOM('<div id="root"></div>', { url: "https://app.example.test" });
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const originalFetch = globalThis.fetch;
  const originalTimeout = globalThis.setTimeout;
  const originalClear = globalThis.clearTimeout;
  const timers = new Map();
  let nextTimer = 1;
  globalThis.setTimeout = callback => { const id = nextTimer++; timers.set(id, callback); return id; };
  globalThis.clearTimeout = id => timers.delete(id);
  const requests = [];
  let refreshes = 0;
  globalThis.__immediateRouter = { refresh() { refreshes++; } };
  globalThis.fetch = async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) });
    const response = responses.shift();
    assert.ok(response, "Unexpected polling request");
    return { ok: response.ok, json: async () => response.body };
  };
  const copied = [];
  Object.defineProperty(dom.window.navigator, "clipboard", { value: { writeText: async text => { copied.push(text); } } });
  const root = createRoot(dom.window.document.getElementById("root"));
  const results = [result];
  await act(async () => root.render(createElement(ToastProvider, null, createElement(PublicationResults, { results, canPublish: true, canRetry: true, ...props }))));
  return {
    dom, requests, timers, copied,
    find: selector => dom.window.document.querySelector(selector),
    async click(selector) { await act(async () => dom.window.document.querySelector(selector).click()); },
    get refreshes() { return refreshes; },
    async tick() { const [id, callback] = timers.entries().next().value; timers.delete(id); await act(async () => callback()); },
    async close() {
      await act(async () => root.unmount());
      globalThis.fetch = originalFetch; globalThis.setTimeout = originalTimeout; globalThis.clearTimeout = originalClear;
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
      }
      dom.window.close();
    },
  };
}

test("an open page follows processing until the post and its link are confirmed", async () => {
  const view = await setup([
    { ok: true, body: { ok: true, publication: base } },
    { ok: true, body: { ok: true, publication: { ...live, permalink: null, linkStatus: "pending", linkReason: "processing" } } },
    { ok: true, body: { ok: true, publication: live } },
  ]);
  try {
    assert.equal(view.requests.length, 0, "Showing saved results requests nothing");
    await view.tick();
    assert.deepEqual(view.requests, [{ url: "/api/jobs", body: { action: "check_publication", jobId: 12 } }]);
    assert.equal(view.find("[data-destination]").dataset.state, "pending");
    await view.tick();
    assert.equal(view.find("[data-destination]").dataset.state, "published", "A missing link does not make a published post fail");
    assert.equal(view.find("[data-link-status]").dataset.linkStatus, "pending");
    assert.ok(view.find("button[data-open-post]").disabled && view.find("[data-copy-link]").disabled, "No link, no action and no placeholder");
    assert.equal(view.find("a[data-open-post]"), null);
    await view.tick();
    assert.equal(view.find("a[data-open-post]").getAttribute("href"), live.permalink);
    assert.equal(view.timers.size, 0, "Polling stops once everything is confirmed");
    assert.equal(view.refreshes, 1);
    await view.click("[data-copy-link]");
    assert.deepEqual(view.copied, [live.permalink]);
    assert.match(view.find("[data-copy-link]").textContent, /publication\.copied/);
  } finally { await view.close(); }
});

test("provider failures and failed status checks stop polling and are visible", async () => {
  for (const response of [
    { ok: true, body: { ok: true, publication: { ...base, status: "failed", errorMessage: "Provider rejected media" } } },
    { ok: false, body: { error: "Publishing permission required" } },
  ]) {
    const view = await setup([response]);
    try {
      await view.tick();
      assert.equal(view.requests.length, 1);
      assert.equal(view.timers.size, 0);
      assert.match(view.find('[role="alert"]').textContent, /Provider rejected media|Publishing permission required/);
    } finally { await view.close(); }
  }
});

test("only a confirmed failure can be retried, by someone allowed to", async () => {
  const failed = { ...base, status: "failed", errorMessage: "No", retryable: true };
  let view = await setup([{ ok: true, body: { ok: true, publication: live } }], failed);
  try {
    await view.click("[data-retry-destination]");
    assert.deepEqual(view.requests.map(request => request.body), [{ action: "retry", jobId: 12 }]);
    assert.equal(view.find("[data-destination]").dataset.state, "published");
  } finally { await view.close(); }
  view = await setup([], failed, { canRetry: false });
  try { assert.equal(view.find("[data-retry-destination]"), null); } finally { await view.close(); }
  // Unknown outcome: look for it, never send it again.
  view = await setup([{ ok: true, body: { ok: true, publication: live } }], { ...base, status: "uncertain", errorMessage: "Timed out" });
  try {
    assert.equal(view.find("[data-retry-destination]"), null);
    assert.match(view.find("[data-destination]").textContent, /publication\.unconfirmedHint/);
    await view.click("[data-check-result]");
    assert.deepEqual(view.requests.map(request => request.body), [{ action: "check_publication", jobId: 12, force: true }]);
  } finally { await view.close(); }
});
