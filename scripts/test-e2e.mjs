// Browser smoke test of the real production build: temporary MongoDB replica set, `next start`, and headless
// Chrome/Edge driven over the DevTools protocol (no extra dependencies). Run `npm run build` first.
// Covers what unit tests cannot: sign-up and sign-in through the UI, the onboarding wizard, every main page rendering
// without errors or 5xx responses, content staying visible across a language switch, the saved light theme, a post's
// life in the posts manager (create, duplicate, delete), the Free plan's video notice, the worker health endpoint, and
// the operator console: every section, resolving an incident, verifying a customer's email (which grants the trial
// credits) and returning credits to a workspace. AI and video providers are never called: those flows are covered by
// the Mongo suites with mocked providers.
// Set E2E_BROWSER to a Chrome/Chromium/Edge executable if it is not found automatically.
import "./register-ts.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { MongoMemoryReplSet } from "mongodb-memory-server";

const APP_PAGES = ["/app", "/app/posts", "/app/calendar", "/app/studio", "/app/campaigns", "/app/analytics", "/app/media",
  "/app/social", "/app/agent", "/app/repurpose", "/app/workspaces", "/app/settings", "/app/billing"];
const PUBLIC_PAGES = ["/", "/features", "/pricing", "/about", "/contact", "/privacy", "/terms", "/login", "/register"];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const ADMIN_PAGES = ["/app/admin", "/app/admin/customers", "/app/admin/workspaces", "/app/admin/metrics", "/app/admin/payments",
  "/app/admin/subscriptions", "/app/admin/catalog", "/app/admin/ai-costs", "/app/admin/operations", "/app/admin/audit",
  "/app/admin/admins", "/app/admin/help"];
const en = JSON.parse(readFileSync("src/i18n/messages/en.json", "utf8"));

function findBrowser() {
  const candidates = [process.env.E2E_BROWSER,
    "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser",
    "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
  const found = candidates.find(candidate => candidate && existsSync(candidate));
  if (!found) throw new Error("No Chrome, Chromium or Edge found. Set E2E_BROWSER to its executable.");
  return found;
}

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function waitFor(check, timeoutMs, message) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) { if (await check()) return; await sleep(250); }
  throw new Error(message);
}

/** Minimal DevTools-protocol page driver that records exceptions, console errors and 5xx responses. */
async function openBrowser(executable) {
  const profile = mkdtempSync(path.join(tmpdir(), "postif-e2e-"));
  const args = ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--window-size=1366,900",
    "--no-first-run", "--no-default-browser-check", "about:blank"];
  // Ubuntu 24.04 runners block the unprivileged user namespaces Chrome's sandbox needs.
  if (process.platform === "linux") args.push("--no-sandbox");
  const child = spawn(executable, args, { stdio: "ignore" });
  const portFile = path.join(profile, "DevToolsActivePort");
  await waitFor(() => existsSync(portFile) && readFileSync(portFile, "utf8").includes("\n"), 20000, "Browser did not start.");
  const port = readFileSync(portFile, "utf8").split("\n")[0].trim();
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
  let sequence = 0;
  const pending = new Map();
  const problems = [];
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); return; }
    if (message.method === "Runtime.exceptionThrown") {
      const details = message.params.exceptionDetails;
      problems.push(`exception: ${String(details.exception?.description || details.text).split("\n")[0]}`);
    }
    if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error")
      problems.push(`console.error: ${message.params.args.map(arg => arg.value ?? arg.description ?? "").join(" ").slice(0, 300)}`);
    if (message.method === "Network.responseReceived" && message.params.response.status >= 500)
      problems.push(`HTTP ${message.params.response.status}: ${new URL(message.params.response.url).pathname}`);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, message => message.error ? reject(new Error(`${method}: ${message.error.message}`)) : resolve(message.result));
    socket.send(JSON.stringify({ id, method, params }));
  });
  await send("Runtime.enable"); await send("Page.enable"); await send("Network.enable");
  // A background tab throttles requestAnimationFrame, which would freeze entry animations mid-way.
  await send("Page.bringToFront"); await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  const evaluate = async expression => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(`Page evaluation failed: ${exceptionDetails.exception?.description || exceptionDetails.text}`);
    return result.value;
  };
  return {
    problems, evaluate, send,
    async go(url) { await send("Page.navigate", { url }); await waitFor(() => evaluate("document.readyState === 'complete'"), 30000, `${url} did not load.`); await sleep(1500); },
    async close() { socket.close(); child.kill(); await sleep(500); rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); },
  };
}

// Text that stays invisible (opacity ~0) after animations settle: the symptom of a stuck entry animation.
const HIDDEN_CONTENT = `(async () => {
  const height = document.body.scrollHeight;
  for (let y = 0; y < height; y += 450) { window.scrollTo(0, y); await new Promise(r => setTimeout(r, 80)); }
  window.scrollTo(0, 0); await new Promise(r => setTimeout(r, 1200));
  const root = document.querySelector("main") || document.body, hidden = [];
  for (const element of root.querySelectorAll("*")) {
    const style = getComputedStyle(element);
    if (parseFloat(style.opacity) < 0.05 && element.innerText?.trim().length > 2 && element.getBoundingClientRect().height > 0
      && !hidden.some(parent => parent.contains(element))) hidden.push(element);
  }
  return hidden.map(element => element.innerText.trim().replace(/\\s+/g, " ").slice(0, 60));
})()`;
/** Sets a React-controlled input's value the way typing does. */
const setValue = (selector, value) => `(() => {
  const element = document.querySelector(${JSON.stringify(selector)});
  if (!element) return false;
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value").set.call(element, ${JSON.stringify(value)});
  element.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
})()`;
/**
 * Clicks an enabled button whose text or tooltip is the label. With `within`, only inside the smallest element that
 * shows that text and holds such a button: the row of that item, not the first match on the page.
 */
const clickButton = (label, within = "") => `(() => {
  const label = ${JSON.stringify(label)}, within = ${JSON.stringify(within)};
  const matching = root => [...root.querySelectorAll("button")].filter(button => !button.disabled && (button.textContent.trim() === label || button.title === label));
  let scope = document.body;
  if (within) {
    const rows = [...document.body.querySelectorAll("*")].filter(element => element.innerText?.includes(within) && matching(element).length);
    if (!rows.length) return false;
    scope = rows.sort((a, b) => a.innerText.length - b.innerText.length)[0];
  }
  const [button] = matching(scope);
  if (!button) return false;
  button.click();
  return true;
})()`;
async function click(page, label, context, within) {
  await waitFor(() => page.evaluate(clickButton(label, within)), 15000, `${context}: no enabled "${label}" button`);
}
const bodyIncludes = text => `document.body.innerText.includes(${JSON.stringify(text)})`;
async function signIn(page, origin, email, password) {
  await page.go(origin + "/login");
  assert.ok(await page.evaluate(setValue("form input[type=email]", email)), "Login email field not found");
  assert.ok(await page.evaluate(setValue("form input[type=password]", password)), "Login password field not found");
  await page.evaluate(`document.querySelector("form").requestSubmit()`);
  await waitFor(() => page.evaluate("location.pathname.startsWith('/app')"), 20000, `Sign-in as ${email} did not reach the app`);
}
async function signOut(page, origin) {
  assert.equal(await page.evaluate(`fetch("/api/auth", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "logout" }) }).then(r => r.status)`), 200);
  await page.go(origin + "/app");
  assert.equal(await page.evaluate("location.pathname"), "/login", "Signed-out visitors must be sent to the login page");
}

const switchLanguage = locale => `(() => {
  const select = [...document.querySelectorAll("select")].find(s => [...s.options].some(o => o.value === ${JSON.stringify(locale)}));
  if (!select) return false;
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(select, ${JSON.stringify(locale)});
  select.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
})()`;

async function checkLanguageSwitch(page, label) {
  for (const locale of ["es", "en"]) {
    assert.ok(await page.evaluate(switchLanguage(locale)), `${label}: language selector not found`);
    await waitFor(() => page.evaluate(`document.documentElement.lang === ${JSON.stringify(locale)}`), 15000, `${label}: language did not change to ${locale}`);
    await sleep(1500);
    assert.deepEqual(await page.evaluate(HIDDEN_CONTENT), [], `${label}: content stayed hidden after switching to ${locale}`);
  }
}

if (!existsSync(".next/BUILD_ID")) throw new Error("No production build found. Run `npm run build` first.");
const replica = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
const mediaDirectory = mkdtempSync(path.join(tmpdir(), "postif-e2e-media-"));
let server;
let page;
try {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  Object.assign(process.env, {
    MONGODB_URI: replica.getUri(), MONGODB_DB: "postif_e2e", MONGO_TEST_DATABASE: "true",
    ENCRYPTION_SECRET: process.env.ENCRYPTION_SECRET || "e2e-encryption-secret-not-for-production-000",
    WORKER_SECRET: process.env.WORKER_SECRET || "e2e-worker-secret-not-for-production-111111",
    APP_URL: origin, NEXT_TELEMETRY_DISABLED: "1",
    // No email, managed social OAuth or payments: the smoke test must never reach a real provider.
    SMTP_URL: "", MAIL_FROM: "", SOCIAL_MANAGED_PROVIDERS: "", BILLING_ENABLED: "false",
    // Local media in a throwaway folder, so uploads never reach the configured S3 bucket.
    MEDIA_STORAGE_PROVIDER: "local", MEDIA_STORAGE_DIR: mediaDirectory,
  });
  const { initializeDatabase, getMongoDatabase } = await import("../src/db/index.ts");
  await initializeDatabase();
  const database = await getMongoDatabase();

  server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)], { stdio: ["ignore", "ignore", "inherit"], env: process.env });
  await waitFor(async () => { try { return (await fetch(`${origin}/api/health`)).ok; } catch { return false; } }, 60000, "App did not become healthy.");

  page = await openBrowser(findBrowser());

  for (const route of PUBLIC_PAGES) {
    await page.go(origin + route);
    assert.ok((await page.evaluate("document.body.innerText.length")) > 100, `${route} rendered almost no text`);
  }
  await page.go(origin + "/");
  await checkLanguageSwitch(page, "home");

  // Sign up through the real form, as a visitor would.
  await page.go(origin + "/register");
  const email = `e2e-${Date.now()}@example.test`, password = "e2e-password-not-real-123";
  assert.ok(await page.evaluate(`(() => {
    const inputs = [...document.querySelectorAll("form input")];
    const values = ["E2E Customer", ${JSON.stringify(email)}, ${JSON.stringify(password)}];
    if (inputs.length !== 3) return false;
    inputs.forEach((input, index) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, values[index]);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    document.querySelector("form button[type=submit]").click();
    return true;
  })()`), "Registration form not found");
  await waitFor(() => page.evaluate("location.pathname === '/onboarding'"), 20000, "Sign-up did not reach onboarding.");

  // Drive the real wizard: brand step, AI step skipped (no key on Free), manual profile, finish.
  await waitFor(() => page.evaluate(`!!document.querySelector("#onboarding-brand input")`), 15000, "Onboarding brand step did not render.");
  await page.evaluate(`(() => { const input = document.querySelector("#onboarding-brand input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "E2E Brand");
    input.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  // Discover, then the AI step when the plan offers a choice, then the profile review, until the activation step.
  for (let index = 0; index < 4 && !await page.evaluate(`!!document.querySelector("[data-onboarding=finish]")`); index++) {
    await waitFor(() => page.evaluate(`!!document.querySelector("[data-onboarding=next]:not([disabled]), [data-onboarding=finish]")`), 10000, "Onboarding next step unavailable.");
    await page.evaluate(`document.querySelector("[data-onboarding=next]")?.click()`);
    await sleep(600);
  }
  await waitFor(() => page.evaluate(`!!document.querySelector("[data-onboarding=finish]:not([disabled])")`), 10000, "Onboarding profile step did not render.");
  await page.evaluate(`document.querySelector("[data-onboarding=finish]").click()`);
  await waitFor(() => page.evaluate("location.pathname === \x27/app\x27"), 20000, "Onboarding did not finish on the dashboard.");
  await waitFor(() => page.evaluate(`!!document.getElementById("getting-started-title")`), 10000, "Getting-started checklist missing after onboarding.");

  for (const route of APP_PAGES) {
    await page.go(origin + route);
    assert.equal(await page.evaluate("location.pathname"), route, `${route} redirected instead of rendering`);
    assert.ok((await page.evaluate("(document.querySelector('main')?.innerText || '').length")) > 50, `${route} rendered almost no content`);
    assert.deepEqual(await page.evaluate(HIDDEN_CONTENT), [], `${route}: content stayed hidden`);
  }
  await page.go(origin + "/app");
  await checkLanguageSwitch(page, "dashboard");

  const customer = await database.collection("users").findOne({ email });
  const workspace = await database.collection("workspaces").findOne({ ownerId: customer.id });
  const brand = await database.collection("brands").findOne({ workspaceId: workspace.id });
  assert.ok(brand, "Onboarding did not create the brand");
  assert.equal(workspace.aiCreditsBalance, 0, "No trial credits before the email is verified");

  // A post's life in the posts manager. It is saved through the same endpoint Studio uses after generating text.
  const content = "Our launch post, written by the end-to-end test.";
  const saved = await page.evaluate(`fetch("/api/posts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
    action: "create", brandId: ${brand.id}, title: "E2E launch post", topic: "E2E launch", baseContent: ${JSON.stringify(content)}, tone: "Professional",
    status: "draft", scheduledAt: null, requiresApproval: false, notifyOnPublish: false, mediaIds: [], automaticMedia: null, mediaLanguage: "English",
    timezone: "UTC", platforms: ["linkedin"], variants: { linkedin: { content: ${JSON.stringify(content)}, hashtags: [], cta: "", formatLabel: "Post", characterCount: ${content.length} } },
  }) }).then(async response => ({ status: response.status, body: await response.json() }))`);
  assert.equal(saved.status, 200, `Saving a draft failed: ${JSON.stringify(saved.body)}`);
  await page.go(origin + "/app/posts");
  await waitFor(() => page.evaluate(bodyIncludes("E2E launch post")), 10000, "The saved draft is not listed in the posts manager");
  await click(page, en["customer.text.605"], "posts manager");
  await waitFor(async () => (await database.collection("posts").countDocuments({ workspaceId: workspace.id })) === 2, 10000, "Duplicating the post did not create a copy");
  await page.go(origin + "/app/posts");
  await waitFor(() => page.evaluate(bodyIncludes("E2E launch post (Copy)")), 10000, "The copy is not listed");
  await click(page, en["customer.text.607"], "posts manager", "E2E launch post (Copy)");
  await waitFor(async () => (await database.collection("posts").countDocuments({ workspaceId: workspace.id })) === 1, 10000, "Deleting the copy did not remove it");
  assert.equal((await database.collection("posts").findOne({ workspaceId: workspace.id })).title, "E2E launch post", "The original post must survive deleting its copy");

  // Free plans generate text and images; video and GIF are offered with the reason they are unavailable.
  await page.go(origin + "/app/studio");
  await waitFor(() => page.evaluate(`document.querySelector("[data-video-unavailable]")?.innerText === ${JSON.stringify(en["customer.mediaDraft.videoNeedsPlan"])}`), 10000, "Studio does not explain that video needs a paid plan");
  assert.equal(await page.evaluate(`[...document.querySelectorAll("input[name=studio-generation-media]")].filter(input => input.disabled).length`), 2, "Video and GIF must be disabled on Free");

  // The Studio's two steps, without AI: setup, review, a saved draft, and back with everything kept.
  assert.equal(await page.evaluate(`!!document.querySelector("[data-studio-review]")`), false, "Studio must open on Content Setup");
  assert.ok(await page.evaluate(setValue("[data-studio-setup] input:not([type])", "E2E two steps")));
  await click(page, "LinkedIn", "Studio channels");
  await click(page, en["studioFlow.withoutAi"], "Studio setup");
  await waitFor(() => page.evaluate(`!!document.querySelector("[data-studio-review] textarea")`), 5000, "Studio did not open Review & Publish");
  await sleep(500);
  assert.ok(await page.evaluate(`document.querySelector("[data-studio-review]").getBoundingClientRect().top >= 0`), "Step 2 must start at its top");
  assert.ok(await page.evaluate(setValue("[data-studio-review] textarea", "Written in step two.")));
  await page.evaluate(`document.querySelector('input[name="studio-action"][value="draft"]').click()`);
  await waitFor(() => page.evaluate(`!!document.querySelector("[data-studio-confirm=draft]")`), 5000, "Choosing the draft action did not offer its confirmation");
  await click(page, en["customer.text.473"], "Studio review");
  await waitFor(() => page.evaluate(`!!document.querySelector("[data-draft-saved]") && !document.querySelector("[data-studio-overlay]")`), 10000, "The Studio did not confirm the saved draft");
  await waitFor(async () => (await database.collection("posts").findOne({ workspaceId: workspace.id, title: "E2E two steps" }))?.baseContent === "Written in step two.", 10000, "Saving the draft from Step 2 did not record it");
  await click(page, en["studioFlow.back"], "Studio review");
  assert.equal(await page.evaluate(`document.querySelector("[data-studio-setup] input:not([type])").value`), "E2E two steps", "Going back must keep the setup");

  // The brand can be renamed after onboarding, from its profile page.
  await page.go(origin + "/app/brand");
  await waitFor(() => page.evaluate(`!!document.querySelector("[data-brand-name]")`), 10000, "Brand name field missing on the brand page");
  assert.ok(await page.evaluate(setValue("[data-brand-name]", "E2E Renamed Brand")));
  await waitFor(() => page.evaluate(`!document.querySelector("[data-save]").disabled`), 5000, "Saving is not offered after renaming");
  await page.evaluate(`document.querySelector("[data-save]").click()`);
  await waitFor(async () => (await database.collection("brands").findOne({ id: brand.id })).name === "E2E Renamed Brand", 10000, "Renaming the brand was not saved");

  // Plans without AI planning say so on the agent page instead of offering a button the server refuses.
  await page.go(origin + "/app/agent");
  await waitFor(() => page.evaluate(`document.querySelector("[data-planning-unavailable]")?.innerText.includes(${JSON.stringify(en["customer.agent.planningNeedsPlan"])})`), 10000, "The agent page does not explain that planning needs another plan");
  assert.ok(await page.evaluate(`[...document.querySelectorAll("button")].find(button => button.innerText.trim() === ${JSON.stringify(en["customer.text.236"])})?.disabled`), "Regenerating the weekly plan must be disabled without planning");

  await page.evaluate(`localStorage.setItem("postifai-theme", "light")`);
  await page.go(origin + "/app");
  assert.equal(await page.evaluate("document.documentElement.dataset.theme"), "light", "Saved light theme was not applied");
  assert.equal(await page.evaluate("getComputedStyle(document.body).backgroundColor"), "rgb(244, 246, 251)", "Light canvas color not applied");

  await signOut(page, origin);
  await signIn(page, origin, email, password);
  assert.equal(await page.evaluate("location.pathname"), "/app", "A customer signs in to the dashboard");
  await signOut(page, origin);

  // For the external uptime monitor: no sweep has run here, so it reports the worker as stopped, without details.
  const health = await fetch(`${origin}/api/health/worker`);
  assert.equal(health.status, 503);
  assert.deepEqual(Object.keys(await health.json()).sort(), ["lastSweepSecondsAgo", "ok"]);

  // The operator console. Operators are created from the terminal only, never through the app.
  const { createPlatformOperator } = await import("../src/lib/operator-accounts.ts");
  const { recordIncident } = await import("../src/lib/platform-incidents.ts");
  const operator = { name: "E2E Operator", email: `operator-${Date.now()}@example.test`, password: "e2e-operator-password-not-real-456" };
  await createPlatformOperator(operator);
  await recordIncident({ source: "e2e", key: "check", message: "E2E incident for the operator console" });
  await signIn(page, origin, operator.email, operator.password);
  for (const route of ADMIN_PAGES) {
    await page.go(origin + route);
    assert.equal(await page.evaluate("location.pathname"), route, `${route} redirected instead of rendering`);
    assert.ok((await page.evaluate("(document.querySelector('main')?.innerText || '').length")) > 50, `${route} rendered almost no content`);
    assert.deepEqual(await page.evaluate(HIDDEN_CONTENT), [], `${route}: content stayed hidden`);
  }

  await page.go(origin + "/app/admin/operations");
  await waitFor(() => page.evaluate(`document.querySelector("[data-incidents]")?.innerText.includes("E2E incident for the operator console")`), 10000, "The open incident is not listed in Operations");
  await click(page, en["admin.incidents.resolve"], "incidents", "E2E incident for the operator console");
  await waitFor(async () => (await database.collection("platform_incidents").findOne({ key: "e2e:check" }))?.status === "resolved", 10000, "Resolving the incident did not record it");

  await page.go(`${origin}/app/admin/customers/${customer.id}`);
  await click(page, en["admin.verifyEmail.action"], "customer detail");
  await click(page, en["dialog.continue"], "verify email dialog");
  await waitFor(async () => (await database.collection("users").findOne({ id: customer.id })).emailVerified === true, 10000, "Verifying the email did not record it");
  await waitFor(async () => (await database.collection("workspaces").findOne({ id: workspace.id })).aiCreditsBalance === 100, 10000, "Verifying the email did not grant the trial credits");

  await page.go(`${origin}/app/admin/workspaces/${workspace.id}`);
  await waitFor(() => page.evaluate(`!!document.querySelector("[data-return-credits]")`), 10000, "Return credits form missing on the workspace");
  assert.ok(await page.evaluate(setValue("[data-return-credits] input[type=number]", "30")));
  assert.ok(await page.evaluate(setValue("[data-return-credits] input[type=text]", "E2E: failed generation returned")));
  await click(page, en["admin.returnCredits.action"], "return credits");
  await waitFor(async () => (await database.collection("workspaces").findOne({ id: workspace.id })).aiCreditsBalance === 130, 10000, "Returning credits did not update the balance");
  await signOut(page, origin);

  // No PayPal credentials exist here, so the admin catalog's read-only PayPal browser gets a 503 and shows its error.
  assert.deepEqual(page.problems.filter(problem => problem !== "HTTP 503: /api/admin/catalog/paypal"), [], "Browser reported errors");
  console.log(`E2E test passed: ${PUBLIC_PAGES.length} public, ${APP_PAGES.length} app and ${ADMIN_PAGES.length} admin pages; UI sign-up, onboarding, `
    + "sign-in, a post's create/duplicate/delete, the Free video notice, language switches, light theme, the worker health check, "
    + "and the operator's incident, email verification with trial credits and credit return.");
} finally {
  await page?.close();
  await (await import("../src/db/index.ts")).closeDatabase().catch(() => {});
  if (server) { const stopped = new Promise(resolve => server.once("exit", resolve)); server.kill(); await stopped; }
  await replica.stop();
  rmSync(mediaDirectory, { recursive: true, force: true });
}
