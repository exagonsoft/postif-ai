import "./register-ts.mjs";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { JSDOM } from "jsdom";

globalThis.__socialRouter = { refresh() {}, replace() {} };
globalThis.__socialToasts = [];
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith("/src/app/app/settings/page.tsx")) {
      const modules = {
        "@/lib/auth": "export async function getAuthContext(){return {user:{id:1,name:'Test',email:'test@example.test',systemRole:'user'},workspace:{id:1},memberRole:'owner'};}",
        "@/i18n/server": "export async function getServerI18n(){return {t:key=>key};}",
        "@/components/NotificationSettings": "export function NotificationSettings(){return null;}",
      };
      if (modules[specifier]) return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(modules[specifier])}` };
    }
    // No saved gateway choice: the deployment keeps PayPal configured from the environment.
    if (context.parentURL?.endsWith("/src/lib/payments/settings.ts") && specifier === "@/db") return { shortCircuit: true,
      url: `data:text/javascript,${encodeURIComponent("export const db={async find(){return [];}};")}` };
    if (context.parentURL?.endsWith("/src/app/app/social/page.tsx")) {
      const modules = {
        "@/db": "export const db={async find(){return [];}};",
        "@/lib/auth": "export async function getAuthContext(){return {user:{id:1},workspace:{id:1},memberRole:'owner'};}",
        "@/lib/entitlements": "export async function getWorkspaceEntitlements(){return {plan:{maxChannels:3,name:'Test'}};}",
        "@/i18n/server": "export async function getServerI18n(){return {t:key=>key};}",
        "@/lib/social-managed-oauth": "export function managedSocialErrorCode(){return 'STATE_INVALID';} export async function readManagedSelection(){throw new Error('unexpected selection lookup');}",
      };
      if (modules[specifier]) return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(modules[specifier])}` };
    }
    if (specifier === "next/navigation") return { shortCircuit: true,
      url: "data:text/javascript,export function useRouter(){return globalThis.__socialRouter;} export function redirect(){throw new Error('unexpected redirect');}" };
    if (specifier === "next/link") return next("next/link.js", context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith("/src/components/ToastProvider.tsx")) return { shortCircuit: true, format: "module",
      source: "export function useToast(){return {toast(...args){globalThis.__socialToasts.push(args);}};}" };
    return next(url, context);
  },
});
const { ManagedSocialConnect, managedSocialErrorKey } = await import("../src/components/ManagedSocialConnect.tsx");
const { SocialAccountsClient } = await import("../src/components/SocialAccountsClient.tsx");
const { default: SocialAccountsPage } = await import("../src/app/app/social/page.tsx");
const { default: SettingsPage } = await import("../src/app/app/settings/page.tsx");
const { AppLanguageProvider } = await import("../src/i18n/provider.tsx");
const { translate, translations } = await import("../src/i18n/config.ts");
const platforms = ["facebook", "instagram", "linkedin", "x", "tiktok", "pinterest", "youtube", "threads"];
const availability = platforms.map(platform => ({ platform, status: "available", analyticsAvailable: false, organizationsAvailable: false, publicPostingAvailable: false }));
const defaultProps = { availability, accounts: [], canManage: true };
const wrap = (Component, props, locale = "en") => createElement(AppLanguageProvider, { initialLocale: locale, initialMessages: translations[locale] }, createElement(Component, props));
const text = key => translate("en", key);
const button = (container, key) => [...container.querySelectorAll("button")].find(item => item.textContent === text(key));
const change = async (dom, element, value) => act(async () => {
  const prototype = element.tagName === "SELECT" ? dom.window.HTMLSelectElement.prototype : dom.window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value").set.call(element, value);
  element.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
});
async function mount(props = {}, Component = ManagedSocialConnect) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: "https://app.example.test/app/social" });
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const oldFetch = globalThis.fetch;
  const requests = [];
  const navigation = [];
  globalThis.__socialToasts = [];
  globalThis.__socialRouter = { replace(url) { navigation.push(url); }, refresh() { navigation.push("refresh"); } };
  globalThis.fetch = async (url, init) => { requests.push({ url, body: JSON.parse(init.body) }); return { ok: false, json: async () => ({ code: "AUTHORIZATION_DENIED", error: "DO NOT DISPLAY RAW PROVIDER ERRORS" }) }; };
  const container = dom.window.document.getElementById("root");
  const root = createRoot(container);
  await act(async () => root.render(wrap(Component, { ...defaultProps, ...props })));
  return { dom, container, requests, navigation, async close() {
    await act(async () => root.unmount());
    globalThis.fetch = oldFetch;
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
    dom.window.close();
  } };
}
const selection = (platform, extra = {}) => ({ platform, ticket: "one-use-opaque-ticket", analyticsEnabled: false, publicPostingAvailable: false,
  destinations: [{ id: "real-provider-destination", name: "Authorized destination", handle: "@actual", accountType: "creator", permissions: ["publish"], privacyLevels: ["SELF_ONLY"] }], ...extra });

test("settings reports billing configuration readiness instead of a hardcoded status", async () => {
  const values = { BILLING_ENABLED: "true", BILLING_APP_URL: "https://app.example.test", PAYPAL_CLIENT_ID: "test-client", PAYPAL_CLIENT_SECRET: "test-secret", PAYPAL_WEBHOOK_ID: "test-webhook", PAYPAL_ENVIRONMENT: "sandbox" };
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  try {
    Object.assign(process.env, values);
    const row = async () => {
      const html = renderToString(await SettingsPage());
      const document = new JSDOM(html).window.document;
      return [...document.querySelectorAll("span")].find(node => node.textContent === "customer.environment.checkout").parentElement;
    };
    assert.match((await row()).textContent, /customer\.text\.86/);
    process.env.PAYPAL_WEBHOOK_ID = "";
    assert.match((await row()).textContent, /customer\.environment\.unavailable/);
    Object.assign(process.env, values, { BILLING_ENABLED: "false" });
    assert.match((await row()).textContent, /customer\.environment\.unavailable/);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("managed strings have all four translations, matching placeholders, and render eight provider cards", () => {
  const keys = Object.keys(translations.en).filter(key => key.startsWith("social.managed."));
  for (const locale of ["en", "es", "de", "pt-BR"]) {
    for (const key of keys) {
      assert.ok(translations[locale][key]?.trim(), `${locale}/${key}`);
      assert.deepEqual([...translations[locale][key].matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort(),
        [...translations.en[key].matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort(), `${locale}/${key}`);
    }
    const html = renderToString(wrap(ManagedSocialConnect, defaultProps, locale));
    const document = new JSDOM(html).window.document;
    assert.equal(document.querySelectorAll("[data-managed-provider]").length, 8);
    assert.equal(document.querySelectorAll("[data-managed-provider] svg").length, 8);
    assert.ok(document.body.textContent.includes(translate(locale, "social.managed.intro")));
    assert.ok(!document.body.textContent.includes("social.managed."));
  }
});

test("unconfigured providers are disabled and unmanaged members cannot authorize", () => {
  const gated = availability.map(item => ({ ...item, status: "not_configured" }));
  const html = renderToString(wrap(ManagedSocialConnect, { ...defaultProps, availability: gated }));
  const document = new JSDOM(html).window.document;
  assert.equal(document.querySelectorAll("[data-managed-provider] button:disabled").length, 8);
  assert.ok(document.body.textContent.includes(text("social.managed.gate.not_configured")));
  const memberHtml = renderToString(wrap(ManagedSocialConnect, { ...defaultProps, canManage: false, selection: selection("facebook") }));
  assert.equal(new JSDOM(memberHtml).window.document.querySelectorAll("button,form").length, 0);
});

test("configured Facebook permits the consent flow without an approval list", async () => {
  const view = await mount({ availability });
  try {
    const card = view.container.querySelector('[data-managed-provider="facebook"]');
    assert.ok(card.textContent.includes(text("social.managed.status.available")));
    assert.equal(card.querySelector("button").disabled, false);
    await act(async () => card.querySelector("button").click());
    await act(async () => view.container.querySelector('input[type="checkbox"]').click());
    await act(async () => button(view.container, "social.managed.continue").click());
    assert.deepEqual(view.requests[0].body, { mode: "managed", analyticsEnabled: false, organizations: false });
  } finally { await view.close(); }
});

test("Facebook Business Login explains that Page discovery does not grant publishing", async () => {
  const view = await mount({ availability: availability.map(item => ({ ...item, facebookBusinessLogin: item.platform === "facebook" })) });
  try {
    await act(async () => view.container.querySelector('[data-managed-provider="facebook"] button').click());
    assert.ok(view.container.textContent.includes(text("social.managed.facebookBusinessNotice")));
    assert.ok(!view.container.textContent.includes(text("social.managed.permissionExplain")));
  } finally { await view.close(); }
});

test("social callback error is displayed instead of being replaced by an invalid selection error", async () => {
  const page = await SocialAccountsPage({ searchParams: Promise.resolve({ social_provider: "facebook", social_error: "FACEBOOK_PUBLISH_ACCESS_MISSING" }) });
  const html = renderToString(wrap(() => page, {}));
  assert.ok(html.includes(text("social.managed.error.FACEBOOK_PUBLISH_ACCESS_MISSING")));
  assert.ok(!html.includes(text("social.managed.error.INVALID_REQUEST")));
});

test("opening Connect does not fetch; consent is explicit and optional analytics defaults off", async () => {
  const view = await mount({ availability: availability.map(item => ({ ...item, analyticsAvailable: true })) });
  try {
    await act(async () => view.container.querySelector('[data-managed-provider="facebook"] button').click());
    assert.equal(view.requests.length, 0);
    assert.equal(button(view.container, "social.managed.continue").disabled, true);
    const checkboxes = [...view.container.querySelectorAll('input[type="checkbox"]')];
    assert.deepEqual(checkboxes.map(item => item.checked), [false, false]);
    await act(async () => checkboxes[1].click());
    await act(async () => button(view.container, "social.managed.continue").click());
    assert.deepEqual(view.requests, [{ url: "/api/social/oauth/facebook/start", body: { mode: "managed", analyticsEnabled: false, organizations: false } }]);
    assert.ok(view.container.querySelector('[role="alert"]').textContent.includes(text("social.managed.error.AUTHORIZATION_DENIED")));
    assert.ok(!view.container.textContent.includes("DO NOT DISPLAY"));
    assert.equal(view.navigation.length, 0);
  } finally { await view.close(); }
});

test("only approved analytics and LinkedIn organization choices are offered and sent", async () => {
  const view = await mount({ availability: availability.map(item => ({ ...item, analyticsAvailable: item.platform === "linkedin", organizationsAvailable: item.platform === "linkedin" })) });
  try {
    await act(async () => view.container.querySelector('[data-managed-provider="linkedin"] button').click());
    const choices = [...view.container.querySelectorAll('input[type="checkbox"]')];
    assert.deepEqual(choices.map(item => item.checked), [false, false, false]);
    for (const checkbox of choices) await act(async () => checkbox.click());
    await act(async () => button(view.container, "social.managed.continue").click());
    assert.deepEqual(view.requests[0].body, { mode: "managed", analyticsEnabled: true, organizations: true });
    await act(async () => view.container.querySelector('[data-managed-provider="threads"] button').click());
    assert.equal(view.container.querySelectorAll('input[type="checkbox"]').length, 1);
    assert.equal(button(view.container, "social.managed.continue").disabled, true);
  } finally { await view.close(); }
});

test("YouTube requires explicit private visibility and made-for-kids declaration before persistence", async () => {
  const view = await mount({ selection: selection("youtube") });
  try {
    const confirm = button(view.container, "social.managed.confirm");
    assert.equal(confirm.disabled, true);
    assert.equal(view.requests.length, 0);
    assert.equal(view.container.querySelectorAll('input[type="text"]').length, 0);
    await act(async () => view.container.querySelector('input[type="radio"]').click());
    const [privacy, declaration] = view.container.querySelectorAll("select");
    assert.deepEqual([...privacy.options].map(item => item.value), ["", "private"]);
    assert.equal(privacy.value, "");
    assert.equal(declaration.value, "");
    await change(view.dom, privacy, "private");
    assert.equal(confirm.disabled, true);
    await change(view.dom, declaration, "no");
    assert.equal(confirm.disabled, false);
    globalThis.fetch = async (url, init) => {
      view.requests.push({ url, body: JSON.parse(init.body) });
      return { ok: true, json: async () => ({ ok: true }) };
    };
    await act(async () => view.container.querySelector("form").dispatchEvent(new view.dom.window.Event("submit", { bubbles: true, cancelable: true })));
    assert.deepEqual(view.requests[0], { url: "/api/social/oauth/youtube/select", body: {
      ticket: "one-use-opaque-ticket", destinationId: "real-provider-destination", privacyLevel: "private", madeForKids: false,
    } });
    assert.deepEqual(view.navigation, ["/app/social", "refresh"]);
    assert.ok(view.container.querySelector('[role="status"]').textContent.includes(text("social.managed.success")));
    assert.ok(globalThis.__socialToasts[0].includes(text("social.managed.success")));
    assert.equal(view.container.querySelectorAll("form").length, 0);
  } finally { await view.close(); }
});

test("TikTok uses only creator-returned privacy levels and requires an explicit AI declaration", async () => {
  const pending = selection("tiktok");
  pending.destinations[0].permissions = ["user.info.basic", "video.publish"];
  const view = await mount({ selection: pending });
  try {
    await act(async () => view.container.querySelector('input[type="radio"]').click());
    const [privacy, declaration] = view.container.querySelectorAll("select");
    assert.deepEqual([...privacy.options].map(item => item.value), ["", "SELF_ONLY"]);
    await change(view.dom, privacy, "SELF_ONLY");
    assert.equal(button(view.container, "social.managed.confirm").disabled, true);
    await change(view.dom, declaration, "yes");
    await act(async () => view.container.querySelector("form").dispatchEvent(new view.dom.window.Event("submit", { bubbles: true, cancelable: true })));
    assert.equal(view.requests[0].body.aiGenerated, true);
    assert.equal(view.requests[0].body.privacyLevel, "SELF_ONLY");
    assert.ok(!Object.hasOwn(view.requests[0].body, "madeForKids"));
    assert.equal(view.navigation.length, 0, "Failed selections must keep the ticket and must not report success.");
    assert.equal(globalThis.__socialToasts.length, 0);
  } finally { await view.close(); }
});

test("TikTok upload-only selection does not invent a privacy setting or AI declaration", async () => {
  const pending = selection("tiktok");
  pending.destinations[0].permissions = ["user.info.basic", "video.upload"];
  delete pending.destinations[0].privacyLevels;
  const view = await mount({ selection: pending });
  try {
    await act(async () => view.container.querySelector('input[type="radio"]').click());
    assert.equal(view.container.querySelectorAll("select").length, 0);
    assert.equal(button(view.container, "social.managed.confirm").disabled, false);
    await act(async () => view.container.querySelector("form").dispatchEvent(new view.dom.window.Event("submit", { bubbles: true, cancelable: true })));
    assert.deepEqual(view.requests[0].body, { ticket: "one-use-opaque-ticket", destinationId: "real-provider-destination" });
  } finally { await view.close(); }
});

test("approved YouTube visibility is offered; choosing another destination clears declarations", async () => {
  const initial = selection("youtube", { publicPostingAvailable: true });
  initial.destinations.push({ ...initial.destinations[0], id: "another-authorized-channel", name: "Second channel" });
  const view = await mount({ selection: initial });
  try {
    const radios = view.container.querySelectorAll('input[type="radio"]');
    await act(async () => radios[0].click());
    const [privacy, declaration] = view.container.querySelectorAll("select");
    assert.deepEqual([...privacy.options].map(item => item.value), ["", "private", "unlisted", "public"]);
    await change(view.dom, privacy, "public");
    await change(view.dom, declaration, "no");
    await act(async () => radios[1].click());
    assert.equal(privacy.value, "");
    assert.equal(declaration.value, "");
    assert.equal(button(view.container, "social.managed.confirm").disabled, true);
  } finally { await view.close(); }
});

test("unknown errors never expose raw query input or provider messages", () => {
  assert.equal(managedSocialErrorKey("<script>secret</script>"), "social.managed.error.AUTHORIZATION_FAILED");
  const html = renderToString(wrap(ManagedSocialConnect, { ...defaultProps, errorCode: "raw-error-access_token=secret" }));
  assert.ok(!html.includes("raw-error-access_token"));
  assert.ok(html.includes(text("social.managed.error.AUTHORIZATION_FAILED")));
});

test("legacy credential forms stay collapsed; existing account actions and local-only disconnect note remain available", async () => {
  const account = { id: 42, platform: "youtube", accountName: "Existing channel", handle: "@channel", accountType: "channel",
    status: "expired", integrationMode: "managed_oauth", lastError: null };
  const view = await mount({ accounts: [account], managedAvailability: availability, maxChannels: 3, planName: "Starter", callbackOrigin: "https://app.example.test" }, SocialAccountsClient);
  try {
    const advanced = view.container.querySelector("details");
    assert.ok(advanced);
    assert.equal(advanced.open, false);
    assert.equal(advanced.querySelector("summary").textContent, text("social.managed.advanced"));
    assert.ok(advanced.querySelector('input[type="password"]'));
    assert.ok(view.container.querySelector('[data-managed-provider="youtube"] button').textContent.includes(text("social.managed.reconnect")));
    assert.equal(view.container.querySelector('[data-managed-provider="youtube"] a').getAttribute("href"), "#social-account-42");
    const accountsList = view.container.querySelector("#connected-social-accounts");
    assert.ok(accountsList);
    assert.equal(accountsList.open, false);
    assert.equal(accountsList.querySelector("summary").textContent, translate("en", "social.managed.accountCount", { count: "1" }));
    const accountCard = view.container.querySelector("#social-account-42");
    assert.deepEqual([...accountCard.querySelectorAll("button")].map(item => item.textContent),
      [text("social.managed.reconnect"), text("customer.text.667"), text("customer.text.668"), text("customer.text.669")]);
    assert.equal(accountCard.closest("details"), accountsList);
    assert.equal(accountCard.querySelector('input[type="checkbox"]'), null);
    globalThis.fetch = async (url, init) => {
      view.requests.push({ url, body: JSON.parse(init.body) });
      return { ok: true, json: async () => ({ ok: true, revocation: "local_only" }) };
    };
    await act(async () => [...accountCard.querySelectorAll("button")].find(item => item.textContent.includes(text("customer.text.669"))).click());
    assert.equal(view.requests.length, 0, "disconnect asks for confirmation first");
    assert.ok(accountCard.textContent.includes(translate("en", "social.managed.disconnectConfirm", { name: "Existing channel" })));
    assert.equal(accountCard.querySelector('input[type="checkbox"]').checked, false);
    await act(async () => [...accountCard.querySelectorAll("button")].find(item => item.textContent === text("social.managed.cancel")).click());
    assert.equal(accountCard.querySelector('input[type="checkbox"]'), null);
    await act(async () => [...accountCard.querySelectorAll("button")].find(item => item.textContent.includes(text("customer.text.669"))).click());
    await act(async () => [...accountCard.querySelectorAll("button")].find(item => item.textContent.includes(text("social.managed.disconnectConfirmAction"))).click());
    assert.deepEqual(view.requests[0], { url: "/api/social", body: { action: "disconnect", accountId: 42 } });
    assert.ok(globalThis.__socialToasts[0].includes(text("social.managed.localDisconnect")));
  } finally { await view.close(); }
});

test("provider revocation is explicit, warned, and offered only for documented managed providers", async () => {
  const accounts = ["youtube", "tiktok", "x", "facebook"].map((platform, index) => ({ id: index + 1, platform, accountName: platform,
    handle: `@${platform}`, accountType: "creator", status: "connected", integrationMode: "managed_oauth", lastError: null }));
  accounts.push({ ...accounts[0], id: 5, integrationMode: "customer_credentials" });
  const view = await mount({ accounts, managedAvailability: availability, maxChannels: 8, planName: "Starter", callbackOrigin: "https://app.example.test" }, SocialAccountsClient);
  try {
    for (const id of [1, 2]) {
      const card = view.container.querySelector(`#social-account-${id}`);
      assert.equal(card.closest("details").id, "connected-social-accounts");
      assert.equal(card.closest("details").open, false);
    }
    for (const id of [3, 4, 5]) assert.equal(view.container.querySelector(`#social-account-${id} input[type="checkbox"]`), null);
    const card = view.container.querySelector("#social-account-1");
    assert.ok(!card.textContent.includes(text("social.managed.revocationWarning")));
    await act(async () => [...card.querySelectorAll("button")].find(item => item.textContent.includes(text("customer.text.669"))).click());
    assert.ok(card.textContent.includes(text("social.managed.revocationWarning")));
    await act(async () => card.querySelector('input[type="checkbox"]').click());
    globalThis.fetch = async (url, init) => {
      view.requests.push({ url, body: JSON.parse(init.body) });
      return { ok: true, json: async () => ({ ok: true, revocation: "revoked" }) };
    };
    await act(async () => [...card.querySelectorAll("button")].find(item => item.textContent.includes(text("social.managed.disconnectConfirmAction"))).click());
    assert.deepEqual(view.requests[0], { url: "/api/social", body: { action: "disconnect", accountId: 1, revokeProvider: true } });
    assert.ok(globalThis.__socialToasts[0].includes(text("social.managed.providerDisconnected")));
  } finally { await view.close(); }
});

test("disconnected accounts offer only reconnection and stop counting as needing reconnection", async () => {
  const accounts = [
    { id: 7, platform: "youtube", accountName: "Old channel", handle: "@old", accountType: "channel", status: "disconnected", integrationMode: "managed_oauth", lastError: null },
    { id: 8, platform: "linkedin", accountName: "Own token", handle: "own", accountType: "member", status: "disconnected", integrationMode: "customer_credentials", lastError: null },
    { id: 9, platform: "tiktok", accountName: "Live", handle: "@live", accountType: "creator", status: "connected", integrationMode: "managed_oauth", lastError: null },
  ];
  const view = await mount({ accounts, managedAvailability: availability, maxChannels: 3, planName: "Starter", callbackOrigin: "https://app.example.test" }, SocialAccountsClient);
  try {
    const providerCard = view.container.querySelector('[data-managed-provider="youtube"]');
    assert.ok(providerCard.textContent.includes(text("social.managed.allDisconnected")));
    assert.equal(providerCard.querySelector("button").textContent, text("social.managed.connect"));
    assert.deepEqual([...view.container.querySelectorAll('[id^="social-account-"]')].map(card => card.id), ["social-account-9", "social-account-7", "social-account-8"]);
    const disconnected = view.container.querySelector("#social-account-7");
    assert.deepEqual([...disconnected.querySelectorAll("button")].map(item => item.textContent), [text("social.managed.reconnect")]);
    assert.ok(disconnected.textContent.includes(text("social.managed.disconnectedHint")));
    await act(async () => disconnected.querySelector("button").click());
    const permissions = view.container.querySelector('section[tabindex="-1"]');
    assert.ok(permissions.textContent.includes("YouTube"));
    assert.equal(document.activeElement, permissions);
    const advanced = view.container.querySelector("details");
    assert.equal(advanced.open, false);
    await act(async () => view.container.querySelector("#social-account-8 button").click());
    assert.equal(advanced.open, true);
    assert.equal(advanced.querySelector("select").value, "linkedin");
    assert.equal(view.requests.length, 0);
  } finally { await view.close(); }
});

test("account actions translate code-only failures instead of showing raw codes", async () => {
  const account = { id: 3, platform: "tiktok", accountName: "Live", handle: "@live", accountType: "creator", status: "connected", integrationMode: "managed_oauth", lastError: null };
  const view = await mount({ accounts: [account], managedAvailability: availability, maxChannels: 3, planName: "Starter", callbackOrigin: "https://app.example.test" }, SocialAccountsClient);
  try {
    globalThis.fetch = async () => ({ ok: false, json: async () => ({ error: "FORBIDDEN", code: "FORBIDDEN" }) });
    const card = view.container.querySelector("#social-account-3");
    await act(async () => [...card.querySelectorAll("button")].find(item => item.textContent.includes(text("customer.text.667"))).click());
    assert.equal(globalThis.__socialToasts[0][1], text("social.managed.error.FORBIDDEN"));
    globalThis.fetch = async () => ({ ok: false, json: async () => ({ error: "Token expired at the provider.", code: "TOKEN_EXPIRED" }) });
    await act(async () => [...card.querySelectorAll("button")].find(item => item.textContent.includes(text("customer.text.667"))).click());
    assert.equal(globalThis.__socialToasts[1][1], "Token expired at the provider.");
  } finally { await view.close(); }
});

test("an HTTP success without persisted ok:true never confirms a connection", async () => {
  const view = await mount({ selection: selection("facebook") });
  try {
    await act(async () => view.container.querySelector('input[type="radio"]').click());
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ url: "/not-persisted" }) });
    await act(async () => view.container.querySelector("form").dispatchEvent(new view.dom.window.Event("submit", { bubbles: true, cancelable: true })));
    assert.equal(view.navigation.length, 0);
    assert.equal(globalThis.__socialToasts.length, 0);
    assert.ok(view.container.querySelector('[role="alert"]').textContent.includes(text("social.managed.error.AUTHORIZATION_FAILED")));
    assert.ok(view.container.querySelector("form"));
  } finally { await view.close(); }
});
