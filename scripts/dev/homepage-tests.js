// DEV/QA ONLY — homepage startup and navigation on a throwaway local store.
// Marketing images and the Meta SDK are fixtures; no external services run.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, webkit } from "playwright";
import sharp from "sharp";
import { portraitSVG } from "../../public/js/shared/portrait.js";

const OUT = process.argv[2] || "homepage-shots";
await fs.mkdir(OUT, { recursive: true });
const dir = await fs.mkdtemp(path.join(os.tmpdir(), "keeper-homepage-"));
for (const key of Object.keys(process.env)) {
  if (/^(BLOB_|BACKUP_|ANTHROPIC_|GEMINI_|RESEND_|META_|STRIPE_|GOOGLE_|TURNSTILE_|SMTP_|IMPROVMX_)/.test(key)) delete process.env[key];
}
Object.assign(process.env, { DATA_DIR: dir, SESSION_SECRET: crypto.randomBytes(32).toString("hex"), VERCEL: "1", VERCEL_ENV: "preview", NODE_ENV: "test", META_PIXEL_ID: "123456" });
const { default: app } = await import("../../server.js");
delete process.env.VERCEL;
const { seed, DEMO } = await import("../seed.js");
await seed();
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const BASE = `http://127.0.0.1:${server.address().port}`;
const images = new Map();
const localChromium = process.env.CHROMIUM || "/opt/pw-browsers/chromium";
let browser;
let passed = 0;
const pass = (name) => { passed++; console.log(`PASS ${name}`); };

async function contextFor({ width = 390, signedIn = false, scale = 1, stalledFrames = false, failedSession = false, adVisitor = true, motion = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: scale, reducedMotion: motion ? "no-preference" : "reduce" });
  // A returning ad visitor (Meta's cookie), so the browser SDK loads (pixel.js pixelWanted).
  if (adVisitor) await context.addCookies([{ name: "_fbp", value: "fb.1.1700000000000.1", url: BASE }]);
  await context.addInitScript((stalled) => {
    document.addEventListener("DOMContentLoaded", () => {
      window.__initialHeadline = document.querySelector(".hero h1");
      const customers = document.getElementById("customers");
      if (customers) {
        customers.textContent = "A previously shared result";
        customers.hidden = false;
        window.__initialCustomers = customers;
      }
    });
    window.__metaCalls = [];
    if (stalled) window.requestAnimationFrame = () => 0;
  }, stalledFrames);
  await context.route("**/api/me", async (route) => {
    if (failedSession) return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Local session unavailable" }) });
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, 500));
    await route.fulfill({ response });
  });
  await context.route("**/examples/**", async (route) => {
    const url = new URL(route.request().url());
    const key = url.pathname + url.search;
    if (!images.has(key)) images.set(key, sharp(Buffer.from(portraitSVG(url.pathname, { outfit: "navy-suit" }))).resize(Number(url.searchParams.get("w") || 600)).webp().toBuffer());
    await route.fulfill({ contentType: "image/webp", body: await images.get(key) });
  });
  await context.route(/https:\/\//, async (route) => {
    if (route.request().url().endsWith("/fbevents.js")) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      await route.fulfill({ contentType: "application/javascript", body: `
        window.__sdkKeptHeadline = document.querySelector('.hero h1') === window.__initialHeadline;
        window.__sdkSawPaint = performance.getEntriesByType('paint').some(p => p.name === 'first-contentful-paint');
        window.__metaCalls.push(...window.fbq.queue);
        window.fbq.callMethod = (...args) => window.__metaCalls.push(args);
        window.__sdkReady = true;
      ` });
    } else await route.abort();
  });
  if (signedIn) assert.equal((await context.request.post(BASE + "/api/auth/signin", { data: DEMO })).status(), 200);
  return context;
}

try {
  browser = process.env.BROWSER === "webkit" ? await webkit.launch() : await chromium.launch(existsSync(localChromium) ? { executablePath: localChromium } : {});
  // The new canonical size is a real resized image, not only browser markup.
  const response = await fetch(BASE + "/examples/hero-1.webp?w=180&v=5");
  // This store has no generated examples; populate only this local fixture.
  assert.equal(response.status, 404);
  const { putFile } = await import("../../lib/storage.js");
  await putFile("examples/hero-1.jpg", await sharp(Buffer.from(portraitSVG("size-check"))).resize(900, 1200).jpeg().toBuffer(), "image/jpeg");
  const resized = await fetch(BASE + "/examples/hero-1.webp?w=180&v=5");
  assert.equal(resized.status, 200);
  assert.equal((await sharp(Buffer.from(await resized.arrayBuffer())).metadata()).width, 180);
  // Versioned (?v=) example URLs are immutable for a year; unversioned ones a day.
  assert.match(resized.headers.get("cache-control"), /max-age=31536000, immutable/);
  const unversioned = await fetch(BASE + "/examples/hero-1.webp?w=180");
  assert.match(unversioned.headers.get("cache-control"), /max-age=86400,.*s-maxage/);
  const w300 = await fetch(BASE + "/examples/hero-1.webp?w=300&v=5");
  assert.equal((await sharp(Buffer.from(await w300.arrayBuffer())).metadata()).width, 300);
  pass("example variants (180 and 300px) keep real dimensions; versioned URLs cache for a year");
  for (const width of [390, 1280]) for (const signedIn of [false, true]) {
    const context = await contextFor({ width, signedIn });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(BASE + "/");
    await page.waitForFunction(() => window.fbq && !window.__sdkReady);
    await page.evaluate(async () => {
      const { pixel } = await import(new URL("./pixel.js", document.querySelector('script[type="module"][src*="app.js"]').src).href);
      pixel("Lead", { content_name: "startup fixture" }, "startup-lead");
    });
    await page.waitForFunction(() => window.__sdkReady);
    assert.equal(await page.evaluate(() => document.querySelector(".hero h1") === window.__initialHeadline), true);
    assert.equal(await page.evaluate(() => window.__sdkKeptHeadline), true);
    await page.waitForFunction(() => document.getElementById("customers").hidden);
    assert.equal(await page.evaluate(() => document.getElementById("customers") === window.__initialCustomers && !window.__initialCustomers.textContent), true);
    // Safari doesn't expose paint timing; the DOM identity check applies there.
    if (process.env.BROWSER !== "webkit") assert.equal(await page.evaluate(() => window.__sdkSawPaint), true);
    assert.equal(await page.evaluate(() => window.__metaCalls.filter((c) => c[0] === "track" && c[1] === "PageView").length), 1);
    assert.equal(await page.evaluate(() => window.__metaCalls.find((c) => c[1] === "Lead")?.[3]?.eventID), "startup-lead");
    assert.equal(await page.locator(".hero-ctas a").first().getAttribute("href"), signedIn ? "/app/new" : "/signup");
    await page.waitForFunction(() => [...document.querySelectorAll(".sheet-frame img")].every((im) => im.complete && im.naturalWidth));
    assert.equal(new URL(await page.locator(".sheet-frame img").first().evaluate((im) => im.currentSrc)).searchParams.get("w"), "180");
    if (width === 390) {
      await page.locator("#navToggle").click();
      assert.equal(await page.locator("#navToggle").getAttribute("aria-expanded"), "true");
      await page.keyboard.press("Escape");
      assert.equal(await page.locator("#navToggle").getAttribute("aria-expanded"), "false");
    }
    // (Owner, 19 Dec: the cycle opens on p1, then the original hero.)
    assert.match(await page.locator(".sheet-frame img").first().getAttribute("srcset"), /p1-1/);
    await page.locator('[data-set="1"]').click();
    await page.waitForFunction(() => document.querySelector('[data-set="1"]').getAttribute("aria-pressed") === "true");
    assert.match(await page.locator(".sheet-frame img").first().getAttribute("srcset"), /hero-1/);
    assert.match(await page.locator(".sheet-frame img").first().evaluate((im) => im.currentSrc), /hero-1/);
    await page.locator("#heroPause").click();
    assert.equal(await page.locator("#heroPause").getAttribute("aria-label"), "Pause examples");
    await page.locator("#heroPause").click();
    assert.equal(await page.locator("#heroPause").getAttribute("aria-label"), "Play examples");
    if (width === 390) await page.locator("#navToggle").click();
    await page.locator(`${width === 390 ? "#navSheet" : "#nav .nav-links"} a[data-link][href="/team-headshots"]`).click();
    await page.waitForURL(BASE + "/team-headshots");
    await page.locator("#main h1").waitFor();
    await page.goBack();
    await page.locator(".hero h1").waitFor();
    await page.locator('[data-set="2"]').click();
    await page.waitForFunction(() => document.querySelector('[data-set="2"]').getAttribute("aria-pressed") === "true");
    assert.equal(await page.evaluate(() => window.__metaCalls.filter((c) => c[0] === "track" && c[1] === "PageView").length), 3);
    assert.deepEqual(errors, []);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    pass(`${width}px ${signedIn ? "signed-in" : "anonymous"}: retained content, tracking, destinations, controls and SPA return`);
    await context.close();
  }
  for (const scale of [2, 3]) {
    const context = await contextFor({ scale });
    const page = await context.newPage();
    await page.goto(BASE + "/");
    await page.waitForFunction(() => window.__sdkReady);
    await page.waitForFunction(() => document.querySelector(".sheet-frame img").complete);
    const chosen = new URL(await page.locator(".sheet-frame img").first().evaluate((im) => im.currentSrc)).searchParams.get("w");
    assert.equal(chosen, scale === 2 ? "180" : "360");
    pass(`phone DPR ${scale}: appropriate responsive source`);
    await context.close();
  }
  for (const mode of ["stalled-frames", "failed-session", "late-privacy", "deferred-sdk"]) {
    const context = await contextFor({ stalledFrames: mode !== "failed-session", failedSession: mode === "failed-session" });
    const page = await context.newPage();
    await page.goto(BASE + "/");
    if (mode === "late-privacy") {
      const requests = [];
      page.on("request", (r) => r.url().endsWith("/fbevents.js") && requests.push(r.url()));
      await page.waitForFunction(() => window.fbq, null, { polling: 50 });
      await page.evaluate(() => Object.defineProperty(navigator, "globalPrivacyControl", { get: () => true }));
      await page.waitForTimeout(2200);
      assert.deepEqual(requests, []);
      assert.equal(await page.evaluate(() => Boolean(window.__sdkReady)), false);
    } else if (mode === "deferred-sdk") {
      // The ad SDK waits for the first interaction (or a few quiet seconds),
      // keeping its long tasks out of page load; its queued PageView survives.
      const requests = [];
      page.on("request", (r) => r.url().endsWith("/fbevents.js") && requests.push(Date.now()));
      await page.waitForFunction(() => window.fbq, null, { polling: 50 });
      await page.waitForTimeout(2500);
      assert.deepEqual(requests, [], "no SDK before interaction or idle");
      await page.evaluate(() => window.scrollBy(0, 300));
      await page.waitForFunction(() => window.__sdkReady, null, { polling: 50, timeout: 5000 });
      assert.equal(await page.evaluate(() => window.__metaCalls.filter((c) => c[0] === "track" && c[1] === "PageView").length), 1);
      // Meta's automatic event setup and its own PageViews on navigation are off.
      const setup = await page.evaluate(() => ({ calls: window.__metaCalls.map((c) => [...c].slice(0, 3)), pushState: window.fbq.disablePushState }));
      const order = setup.calls.findIndex((c) => c[0] === "set" && c[1] === "autoConfig" && c[2] === false);
      assert.ok(order >= 0 && order < setup.calls.findIndex((c) => c[0] === "init") && setup.pushState === true, JSON.stringify(setup));
    } else if (mode === "stalled-frames") {
      await page.waitForFunction(() => window.__sdkReady, null, { polling: 50 });
      assert.equal(await page.evaluate(() => window.__metaCalls.filter((c) => c[0] === "track" && c[1] === "PageView").length), 1);
    } else {
      await page.locator('[data-set="1"]').click();
      await page.waitForFunction(() => document.querySelector('[data-set="1"]').getAttribute("aria-pressed") === "true");
      assert.equal(await page.evaluate(() => typeof window.fbq), "undefined");
    }
    assert.equal(await page.evaluate(() => document.querySelector(".hero h1") === window.__initialHeadline), true);
    pass(`${mode}: homepage remains usable and queued tracking stays bounded`);
    await context.close();
  }
  // Meta's browser SDK loads for visitors from an ad (fbclid) and on sign-up
  // QA 21 Dec: the prerendered home footer shows the browser's year, not the build's.
  {
    const context = await contextFor({ width: 1280, adVisitor: false });
    const page = await context.newPage();
    await page.clock.install({ time: new Date("2027-01-02T12:00:00Z") });
    await page.goto(BASE + "/");
    await page.locator(".hero h1").waitFor();
    await page.waitForFunction(() => /2027/.test(document.querySelector("footer .footer-base span")?.textContent || ""), null, { timeout: 5000 });
    pass("the home footer shows the current year after the new year");
    await context.close();
  }

  // and checkout; an ordinary visitor's homepage visit never fetches it.
  {
    const context = await contextFor({ width: 1280, adVisitor: false });
    const page = await context.newPage();
    const requests = [];
    page.on("request", (r) => r.url().endsWith("/fbevents.js") && requests.push(r.url()));
    await page.goto(BASE + "/");
    await page.evaluate(() => window.scrollBy(0, 300));
    await page.waitForTimeout(5500);
    assert.deepEqual(requests, [], "no SDK for an ordinary visit");
    assert.equal(await page.evaluate(() => typeof window.fbq), "undefined");
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator('.nav-actions a[href="/signup"]').click();
    await page.waitForURL(/\/signup$/);
    await page.locator("#email").click(); // activity: the SDK loads once the browser is idle
    await page.waitForFunction(() => window.__sdkReady, null, { polling: 50, timeout: 8000 });
    const views = await page.evaluate(() => window.__metaCalls.filter((c) => c[0] === "track" && c[1] === "PageView").length);
    assert.equal(requests.length, 1);
    assert.equal(views, 1, "one PageView, for the sign-up page");
    pass("ordinary visitor: no ad SDK on the homepage; it loads on reaching sign-up");
    await context.close();
    const ad = await contextFor({ width: 390, adVisitor: false });
    const adPage = await ad.newPage();
    await adPage.goto(BASE + "/?fbclid=test-click");
    // Leaving the landing page in-app before the SDK loads keeps the click (_fbc).
    await adPage.waitForFunction(() => window.fbq && !window.__sdkReady, null, { polling: 50 });
    await adPage.evaluate(() => { history.pushState({}, "", "/signup"); });
    const fbc = (await ad.cookies(BASE)).find((c) => c.name === "_fbc")?.value || "";
    assert.match(fbc, /^fb\.1\.\d{13}\.test-click$/);
    await adPage.evaluate(() => window.scrollBy(0, 300));
    await adPage.waitForFunction(() => window.__sdkReady, null, { polling: 50, timeout: 8000 });
    pass("a visitor from a Meta ad (fbclid) gets the SDK on the homepage, and the click is kept");
    await ad.close();
  }
  // Back from checkout: a Purchase for a fresh order, none for a success link
  // reopened later (the order was applied back then).
  for (const [label, ageMs, want] of [["fresh order", 5_000, 1], ["reopened success link", 3 * 86_400_000, 0]]) {
    const context = await contextFor({ width: 1280, signedIn: true });
    const user = (await (await context.request.get(BASE + "/api/me")).json()).user;
    await context.route("**/api/billing/confirm", (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ granted: false, paid: true, eventId: "purchase-test", value: 29, packageId: "starter", added: 0, appliedAt: new Date(Date.now() - ageMs).toISOString(), user }) }));
    const page = await context.newPage();
    await page.goto(BASE + "/app?checkout=success&session_id=cs_test_reopen");
    // (A fresh order is said in a banner on the page since 9 Dec; a reopened
    // link still gets the "already applied" toast.)
    await page.locator(want ? "[data-paid-banner]" : ".toast").first().waitFor();
    await page.evaluate(() => window.scrollBy(0, 200));
    await page.waitForFunction(() => window.__sdkReady, null, { polling: 50, timeout: 8000 });
    const purchases = await page.evaluate(() => window.__metaCalls.filter((c) => c[0] === "track" && c[1] === "Purchase").length);
    assert.equal(purchases, want, label);
    pass(`checkout return, ${label}: ${want ? "one Purchase" : "no Purchase"}`);
    await context.close();
  }
  // 23 Nov (owner): a confirm that fails after paying says the payment went
  // through and offers Try again, which then adds it.
  {
    const context = await contextFor({ width: 1280, signedIn: true });
    const user = (await (await context.request.get(BASE + "/api/me")).json()).user;
    let calls = 0;
    await context.route("**/api/billing/confirm", (route) => (++calls === 1
      ? route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "That's taking longer than usual. Please try again." }) })
      : route.fulfill({ contentType: "application/json", body: JSON.stringify({ granted: true, paid: true, packageId: "starter", added: 3, user }) })));
    const page = await context.newPage();
    await page.goto(BASE + "/app?checkout=success&session_id=cs_test_retry");
    await page.locator("#confirmRetry").waitFor();
    // (Not "went through": Stripe may be down or the payment processing; 27 Nov.)
    assert.match(await page.locator("main h1").innerText(), /We couldn't confirm your payment yet/);
    // (7 Dec: focus starts at the message, not the page body.)
    assert.equal(await page.evaluate(() => document.activeElement?.tagName + "|" + document.activeElement?.textContent.trim()), "H1|We couldn't confirm your payment yet.");
    await page.locator("#confirmRetry").click();
    await page.locator("[data-paid-banner]").waitFor();
    assert.match(await page.locator("[data-paid-banner]").innerText(), /3 shoots added/);
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-paid-banner")), true, "focus goes to the banner");
    assert.equal(calls, 2);
    pass("a confirm that fails after paying says so and Try again adds it");
    await context.close();
  }
  // 7 Dec: a Try again that fails again shows the message again, with focus
  // back on it.
  {
    const context = await contextFor({ width: 390, signedIn: true });
    let calls = 0;
    await context.route("**/api/billing/confirm", (route) => (++calls, route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Busy" }) })));
    const page = await context.newPage();
    await page.goto(BASE + "/app?checkout=success&session_id=cs_test_retry_again");
    await page.locator("#confirmRetry").waitFor();
    await page.locator("#confirmRetry").click();
    await page.waitForFunction(() => document.activeElement?.tagName === "H1" && /couldn't confirm/.test(document.activeElement.textContent), null, { timeout: 8000 });
    assert.equal(calls, 2);
    pass("a Try again that fails again puts focus back on the message");
    await context.close();
  }
  // 27 Nov (owner): the same Try again on a shoot page's and the team page's
  // return from checkout (a preview offer, a package bought for the team).
  for (const [label, path] of [["team page", "/app/team"], ["shoot page", "/app/shoot/sht_retry_missing"]]) {
    const context = await contextFor({ width: 390, signedIn: true });
    const user = (await (await context.request.get(BASE + "/api/me")).json()).user;
    let calls = 0;
    await context.route("**/api/billing/confirm", (route) => (++calls === 1
      ? route.abort("internetdisconnected")
      : route.fulfill({ contentType: "application/json", body: JSON.stringify({ granted: true, paid: true, packageId: "starter", added: 3, user }) })));
    const page = await context.newPage();
    await page.goto(`${BASE}${path}?checkout=success&session_id=cs_test_retry_${calls}`);
    await page.locator("#confirmRetry").waitFor();
    assert.match(await page.locator("main h1").innerText(), /We couldn't confirm your payment yet/);
    // (7 Dec: focus starts at the message, not the page body.)
    assert.equal(await page.evaluate(() => document.activeElement?.tagName + "|" + document.activeElement?.textContent.trim()), "H1|We couldn't confirm your payment yet.");
    await page.locator("#confirmRetry").click();
    await page.locator(".toast.success").first().waitFor();
    assert.match(await page.locator(".toast.success").first().innerText(), /3 shoots added/);
    assert.equal(calls, 2);
    pass(`${label}: a confirm that fails offline offers Try again, which adds it`);
    await context.close();
  }
  // A sign-up completed on a page that doesn't load the SDK (a Google sign-up's
  // return to /app, a code typed there) still reaches Meta from the browser.
  {
    const context = await contextFor({ width: 1280, signedIn: true, adVisitor: false });
    const page = await context.newPage();
    await page.goto(BASE + "/app");
    await page.locator(".shoots").first().waitFor();
    assert.equal(await page.evaluate(() => typeof window.fbq), "undefined");
    await page.evaluate(async () => {
      const { pixel } = await import(new URL("./pixel.js", document.querySelector('script[type="module"][src*="app.js"]').src).href);
      pixel("CompleteRegistration", {}, "reg-test");
    });
    await page.evaluate(() => window.scrollBy(0, 200));
    await page.waitForFunction(() => window.__sdkReady, null, { polling: 50, timeout: 8000 });
    const regs = await page.evaluate(() => window.__metaCalls.filter((c) => c[0] === "track" && c[1] === "CompleteRegistration").length);
    assert.equal(regs, 1);
    pass("a sign-up confirmed on /app by an ordinary visitor still sends CompleteRegistration");
    await context.close();
  }
  // 20 Nov (owner): the hero rotates through 3 people, then stops on the
  // third; Play carries on through the rest.
  {
    const context = await contextFor({ width: 1280, adVisitor: false, motion: true });
    const page = await context.newPage();
    await page.clock.install();
    await page.goto(BASE + "/");
    await page.locator("#heroSheet").waitFor();
    const shown = () => page.evaluate(() => [...document.querySelectorAll(".sheet-dot")].findIndex((d) => d.getAttribute("aria-pressed") === "true"));
    const seen = [await shown()];
    for (let n = 0; n < 5; n++) {
      await page.clock.runFor(8000);
      // The swap waits for the photos to decode and a 520 ms fade.
      for (let k = 0; k < 20; k++) {
        await page.clock.runFor(100);
        await page.waitForTimeout(30);
      }
      seen.push(await shown());
    }
    assert.deepEqual([...new Set(seen)], [0, 1, 2], JSON.stringify(seen));
    assert.equal(seen.at(-1), 2);
    assert.equal(await page.locator("#heroPause").getAttribute("aria-label"), "Play examples");
    await page.locator("#heroPause").click();
    assert.equal(await page.locator("#heroPause").getAttribute("aria-label"), "Pause examples");
    await page.clock.runFor(8000);
    await page.waitForFunction(() => document.querySelector('[data-set="3"]').getAttribute("aria-pressed") === "true", null, { polling: 50, timeout: 5000 }).catch(async () => {
      for (let k = 0; k < 20; k++) {
        await page.clock.runFor(100);
        await page.waitForTimeout(30);
      }
    });
    assert.equal(await shown(), 3);
    pass("the hero rotates through 3 people, then stops; Play carries on");
    await context.close();
  }
  // 21 Nov: pressing Play before the rotation stops (here: a reduced-motion
  // visitor, who starts paused) carries on past the third person too.
  {
    const context = await contextFor({ width: 1280, adVisitor: false });
    const page = await context.newPage();
    await page.clock.install();
    await page.goto(BASE + "/");
    await page.locator("#heroSheet").waitFor();
    const shown = () => page.evaluate(() => [...document.querySelectorAll(".sheet-dot")].findIndex((d) => d.getAttribute("aria-pressed") === "true"));
    // (The page's own markup says "Pause"; the script, once running, starts it paused.)
    await page.waitForFunction(() => document.querySelector("#heroPause").getAttribute("aria-label") === "Play examples");
    await page.locator("#heroPause").click();
    const seen = [await shown()];
    for (let n = 0; n < 4; n++) {
      await page.clock.runFor(8000);
      for (let k = 0; k < 10; k++) {
        await page.clock.runFor(100);
        await page.waitForTimeout(30);
      }
      seen.push(await shown());
    }
    assert.deepEqual(seen, [0, 1, 2, 3, 4], JSON.stringify(seen));
    assert.equal(await page.locator("#heroPause").getAttribute("aria-label"), "Pause examples");
    pass("Play pressed before the rotation stops carries on past the third person");
    await context.close();
  }
  // 21 Nov: the Facebook-to-Chrome checkout link lands a signed-out visitor on
  // sign-in (its copy says so); an ordinary buy link still goes to sign-up.
  {
    const context = await contextFor({ width: 390, adVisitor: false });
    const page = await context.newPage();
    await page.goto(BASE + "/app/buy/starter?from=fb");
    await page.waitForURL(/\/signin\?next=/);
    assert.equal(new URL(page.url()).searchParams.get("next"), "/app/buy/starter?from=fb");
    await page.goto(BASE + "/app/buy/starter");
    await page.waitForURL(/\/signup\?next=/);
    pass("the Chrome checkout link lands on sign-in; an ordinary buy link on sign-up");
    await context.close();
  }
  {
    // The reviews section sits just above pricing (9 Dec). With none
    // approved it stays hidden, and pricing keeps its space below the dark
    // section above it.
    for (const width of [390, 1280]) {
      const context = await contextFor({ width, adVisitor: false });
      const page = await context.newPage();
      await page.goto(BASE + "/");
      await page.waitForFunction(() => document.getElementById("reviews")?.hidden === true);
      const gap = await page.evaluate(() => {
        const dark = document.querySelector(".section.inverse").getBoundingClientRect().bottom;
        const eyebrow = document.querySelector("#pricing .eyebrow").getBoundingClientRect().top;
        return { pad: parseFloat(getComputedStyle(document.getElementById("pricing")).paddingTop), space: eyebrow - dark };
      });
      assert.ok(gap.pad >= 64 && gap.space >= 64, `${width}: ${JSON.stringify(gap)}`);
      await context.close();
    }
    pass("with no approved review, pricing keeps its space below the dark section");
    // How it works sits close under the hero (9 Dec: the gap was tightened).
    for (const width of [390, 1280]) {
      const context = await contextFor({ width, adVisitor: false });
      const page = await context.newPage();
      await page.goto(BASE + "/");
      await page.locator("#how .eyebrow").waitFor();
      const gap = await page.evaluate(() => {
        const hero = document.querySelector(".hero");
        const bottom = Math.max(...[...hero.querySelectorAll("*")].map((e) => e.getBoundingClientRect().bottom));
        return document.querySelector("#how .eyebrow").getBoundingClientRect().top - bottom;
      });
      assert.ok(gap > 48 && gap < 140, `${width}: ${gap}px`);
      await context.close();
    }
    pass("How it works sits close under the hero");
    // A link to /#pricing from another page lands on pricing, though the
    // reviews above it appear after the scroll.
    const reviews = { count: 3, average: 5, reviews: [1, 2, 3].map((n) => ({ name: `Reviewer ${n}`, rating: 5, text: "Natural looking headshots with great backdrops and outfits. ".repeat(6), date: "2026-11-13" })) };
    for (const width of [390, 1280]) {
      const context = await contextFor({ width, adVisitor: false });
      await context.route("**/api/reviews", async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 600));
        await route.fulfill({ contentType: "application/json", body: JSON.stringify(reviews) });
      });
      const page = await context.newPage();
      await page.goto(BASE + "/team-headshots");
      await page.locator("main h1").waitFor();
      // An in-app link, the way the nav's Pricing link goes.
      await page.evaluate(() => {
        const a = Object.assign(document.createElement("a"), { href: "/#pricing", textContent: "Pricing" });
        document.querySelector("main").prepend(a);
        a.click();
      });
      await page.waitForFunction(() => !document.getElementById("reviews")?.hidden);
      await page.waitForTimeout(800);
      const top = await page.evaluate(() => document.getElementById("pricing").getBoundingClientRect().top);
      assert.ok(top >= 0 && top < 200, `${width}: pricing at ${top}px`);
      await context.close();
    }
    pass("a link to /#pricing lands on pricing after the reviews above it appear");
  }
  console.log(`${passed} homepage cases passed`);
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
  await fs.rm(dir, { recursive: true, force: true });
}
