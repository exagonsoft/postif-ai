// Browser smoke test of the real production build: temporary MongoDB replica set, `next start`, and headless
// Chrome/Edge driven over the DevTools protocol (no extra dependencies). Run `npm run build` first.
// Covers what unit tests cannot: sign-up through the UI, every main page rendering without errors or 5xx
// responses, content staying visible across a language switch, the saved light theme, and sign-out.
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
  const { initializeDatabase, closeDatabase } = await import("../src/db/index.ts");
  await initializeDatabase();
  await closeDatabase();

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
  const email = `e2e-${Date.now()}@example.test`;
  assert.ok(await page.evaluate(`(() => {
    const inputs = [...document.querySelectorAll("form input")];
    const values = ["E2E Customer", ${JSON.stringify(email)}, "e2e-password-not-real-123"];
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
  for (let index = 0; index < 2; index++) {
    await waitFor(() => page.evaluate(`!!document.querySelector("[data-onboarding=next]:not([disabled])")`), 10000, "Onboarding next step unavailable.");
    await page.evaluate(`document.querySelector("[data-onboarding=next]").click()`);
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

  await page.evaluate(`localStorage.setItem("postifai-theme", "light")`);
  await page.go(origin + "/app");
  assert.equal(await page.evaluate("document.documentElement.dataset.theme"), "light", "Saved light theme was not applied");
  assert.equal(await page.evaluate("getComputedStyle(document.body).backgroundColor"), "rgb(244, 246, 251)", "Light canvas color not applied");

  assert.equal(await page.evaluate(`fetch("/api/auth", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "logout" }) }).then(r => r.status)`), 200);
  await page.go(origin + "/app");
  assert.equal(await page.evaluate("location.pathname"), "/login", "Signed-out visitors must be sent to the login page");

  assert.deepEqual(page.problems, [], "Browser reported errors");
  console.log(`E2E smoke test passed: ${PUBLIC_PAGES.length} public and ${APP_PAGES.length} app pages, UI sign-up, onboarding, language switches, light theme and sign-out.`);
} finally {
  await page?.close();
  if (server) { const stopped = new Promise(resolve => server.once("exit", resolve)); server.kill(); await stopped; }
  await replica.stop();
  rmSync(mediaDirectory, { recursive: true, force: true });
}
