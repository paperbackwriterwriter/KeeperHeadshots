// DEV/QA ONLY — the paid customer's screens after the 9 Dec review: the
// payment banner on return from checkout, the pinned next step on upload and
// photo check, the full drop area, the phone step line, results downloads
// (under the photo on phones, LinkedIn, one ZIP for "All", a download on each
// card), the viewer's pinned bar and swipe, plain grade names, the dashboard
// (one "New shoot", whole-portrait covers) and toasts under a resting pointer.
// In-process server on a throwaway store; the stand-in services
// (scripts/dev/mock-ai.js) run as a child process on their own ports.
//   node scripts/dev/paid-screens-tests.js
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, devices } from "playwright";
import sharp from "sharp";
import { portraitSVG } from "../../public/js/shared/portrait.js";
import { makeZip, crc32 } from "../../public/js/shared/zip.js";

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "keeper-paid-screens-"));
for (const key of Object.keys(process.env)) {
  if (/^(BLOB_|BACKUP_|ANTHROPIC_|GEMINI_|RESEND_|META_|STRIPE_|GOOGLE_|TURNSTILE_|SMTP_|IMPROVMX_|FREE_SHOOT_OFFERED$)/.test(key)) delete process.env[key];
}
const MOCK_PORT = 48000 + Math.floor(Math.random() * 900);
const SMTP_PORT = 28000 + Math.floor(Math.random() * 900);
const M = `http://127.0.0.1:${MOCK_PORT}`;
const mock = spawn(process.execPath, ["scripts/dev/mock-ai.js"], { env: { ...process.env, MOCK_PORT: String(MOCK_PORT), MOCK_SMTP_PORT: String(SMTP_PORT), MOCK_QA_FAIL: "none" }, stdio: "ignore" });
for (let i = 0; i < 60; i++) {
  if (await fetch(M).then(() => true, () => false)) break;
  await new Promise((r) => setTimeout(r, 100));
}
Object.assign(process.env, {
  DATA_DIR: dir, SESSION_SECRET: crypto.randomBytes(32).toString("hex"), VERCEL: "1", VERCEL_ENV: "preview", NODE_ENV: "test",
  ANTHROPIC_API_KEY: "sk-ant-test", ANTHROPIC_BASE_URL: M, GEMINI_API_KEY: "test", GEMINI_BASE_URL: M,
  RESEND_API_KEY: "re_test", RESEND_BASE_URL: M, STRIPE_SECRET_KEY: "sk_test_mock", STRIPE_API_BASE: M, STRIPE_PUBLISHABLE_KEY: "pk_test_mockmockmock", RENDER_SLOTS: "3",
});
const { default: app } = await import("../../server.js");
delete process.env.VERCEL;
const { seed, DEMO } = await import("../seed.js");
await seed();
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const BASE = `http://127.0.0.1:${server.address().port}`;
const localChromium = process.env.CHROMIUM || "/opt/pw-browsers/chromium";
const browser = await chromium.launch(existsSync(localChromium) ? { executablePath: localChromium } : {});
let passed = 0;
const pass = (name) => { passed++; console.log(`PASS ${name}`); };
const inView = (page, sel) => page.evaluate((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return !!r && r.top >= 0 && r.bottom <= innerHeight; }, sel);
const phone = async (opts = {}) => {
  const context = await browser.newContext({ ...devices["Pixel 7"], deviceScaleFactor: 1, ...opts });
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
  return context;
};
const selfies = [];
for (let i = 0; i < 6; i++) {
  const file = path.join(dir, `selfie-${i}.jpg`);
  await sharp(Buffer.from(portraitSVG(`ps${i}`, { outfit: "white-shirt" }))).resize(900, 1125).jpeg().toFile(file);
  selfies.push(file);
}

try {
  {
    // The ZIP itself: a valid archive (checked by its own reading below).
    const a = new TextEncoder().encode("hello");
    assert.equal(crc32(a), 0x3610a686);
    const z = makeZip([{ name: "portraits/headshot-01.jpg", data: a }, { name: "squares/headshot-01-square.jpg", data: new Uint8Array(70000).fill(7) }]);
    const view = new DataView(z.buffer);
    const end = z.length - 22;
    assert.equal(view.getUint32(end, true), 0x06054b50);
    assert.equal(view.getUint16(end + 10, true), 2, "two entries");
    pass("the ZIP writer makes a well-formed archive");
  }
  {
    // A new buyer: payment banner, then upload and photo check on a phone
    // (in dark mode, where the banner must stay readable).
    const context = await phone({ colorScheme: "dark" });
    const page = await context.newPage();
    const email = `buyer${Date.now()}@example.com`;
    assert.equal((await page.request.post(`${BASE}/api/auth/signup`, { data: { name: "Jo Buyer", email, password: "password123" } })).status(), 201);
    await page.goto(`${BASE}/app`);
    await page.locator("[data-empty-dash]").waitFor();
    assert.ok(await page.locator(".page-head > .btn").isHidden(), "the empty dashboard has one next-step button, not two");
    const co = await (await page.request.post(`${BASE}/api/billing/checkout`, { data: { packageId: "starter" } })).json();
    const sid = new URL(co.url).pathname.split("/").pop();
    await page.goto(`${M}/mock-pay/${sid}`);
    await page.locator("[data-paid-banner]").waitFor();
    assert.match(await page.locator("[data-paid-banner]").innerText(), /Payment received\.\s*3 shoots added to your account\./);
    assert.equal(await page.locator(".toast").count(), 0, "said on the page, not in a toast");
    const lum = (c) => { const [r, g, b] = c.match(/\d+/g).map(Number).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const colors = await page.locator("[data-paid-banner]").evaluate((el) => ({ fg: getComputedStyle(el).color, bg: getComputedStyle(el).backgroundColor }));
    const [hi, lo] = [lum(colors.fg), lum(colors.bg)].sort((a, b) => b - a);
    assert.ok((hi + 0.05) / (lo + 0.05) >= 4.5, `banner contrast in dark mode: ${JSON.stringify(colors)}`);
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-paid-banner")), true, "focus starts at the banner");
    pass("back from checkout: the payment is confirmed in a banner on the page");

    await page.goto(`${BASE}/app/new`);
    await page.locator("#file").waitFor({ state: "attached" });
    assert.match(await page.locator(".stepper-cap").innerText(), /Step 1 of 5 · Upload/i);
    assert.ok(await page.locator(".quick-tips").isVisible(), "short tips above the drop area on a phone");
    await page.focus("#file");
    await page.setInputFiles("#file", selfies);
    await page.waitForFunction(() => document.getElementById("count")?.textContent.startsWith("6 / 6") && !document.getElementById("go").disabled);
    assert.match(await page.locator("#dzTitle").innerText(), /6 of 6 photos added/);
    assert.equal(await page.locator("#file").isDisabled(), true, "the full drop area takes no more");
    assert.notEqual(await page.evaluate(() => document.activeElement?.tagName), "BODY", "focus isn't dropped as the drop area fills");
    assert.ok(await inView(page, "#go"), "Check my photos is on the first screen");
    pass("upload on a phone: short tips first, the drop area says when it's full, Check my photos stays in view");

    await page.click("#go");
    await page.locator("#toLooks").waitFor({ timeout: 60000 });
    await page.waitForTimeout(300);
    assert.ok(await inView(page, "#toLooks"), "Choose your looks is on the first screen after the check");
    assert.match(await page.locator(".stepper-cap").innerText(), /Step 2 of 5 · Photo check/i);
    assert.equal(await page.locator("#addMoreTitle").count(), 0, "no Add more photos panel for a set that's ready");
    // Delete is away from the main action, in the quiet row.
    assert.equal(await page.locator(".check-tools #delete").count(), 1);
    assert.equal(await page.locator(".check-go #delete").count(), 0);
    // A control reached with Tab while it sits under the pinned bar is
    // scrolled clear (scroll-padding alone doesn't do it for keyboard focus).
    await page.evaluate(() => {
      const bar = document.querySelector(".develop-bar");
      const [prev, el] = document.querySelectorAll(".rm-inline");
      scrollTo({ top: scrollY + el.getBoundingClientRect().top - bar.getBoundingClientRect().top - 10, behavior: "instant" });
      prev.focus({ preventScroll: true });
    });
    await page.keyboard.press("Tab");
    const covered = await page.evaluate(() => {
      const el = document.activeElement;
      if (el !== document.querySelectorAll(".rm-inline")[1]) return `focus on ${el.tagName}.${el.className}`;
      return el.getBoundingClientRect().bottom > document.querySelector(".develop-bar").getBoundingClientRect().top + 1;
    });
    assert.equal(covered, false, "the focused control is under the pinned bar");
    // A tap on a control half under the bar isn't moved away from the finger
    // between press and release (QA 11 Dec: the click landed on the page).
    const spot = await page.evaluate(() => {
      document.activeElement?.blur();
      const bar = document.querySelector(".develop-bar");
      const el = document.querySelector("#recheck");
      scrollTo({ top: scrollY + el.getBoundingClientRect().top - bar.getBoundingClientRect().top + el.offsetHeight / 2, behavior: "instant" });
      const r = el.getBoundingClientRect();
      window.__clicked = null;
      document.addEventListener("click", (e) => (window.__clicked = e.target.closest("button")?.id || e.target.tagName), { capture: true, once: true });
      return { x: r.left + r.width / 2, y: r.top + 3, scroll: scrollY };
    });
    await page.evaluate(() => document.querySelector("#recheck").addEventListener("click", (e) => e.stopImmediatePropagation(), { capture: true, once: true }));
    await page.touchscreen.tap(spot.x, spot.y);
    assert.equal(await page.evaluate(() => window.__clicked), "recheck", "the tap reaches Re-check photos");
    assert.equal(await page.evaluate(() => scrollY), spot.scroll, "a tap doesn't scroll the page");
    pass("photo check on a phone: the next step pinned in view, Delete away from it, no Add more for a ready set, nothing focused under the bar");
    // A usable (not ready) set at the 6-photo limit still shows the check's
    // tips and how to make room (QA 11 Dec: the panel was hidden at 6).
    await page.route(/\/api\/shoots\/[^/?]+$/, async (route) => {
      const res = await route.fetch();
      const data = await res.json();
      if (data.shoot?.check) Object.assign(data.shoot.check, { verdict: "usable", tips: ["Add one photo in daylight, facing a window."] });
      await route.fulfill({ response: res, json: data });
    });
    await page.reload();
    await page.locator("#toLooks").waitFor({ timeout: 60000 });
    assert.equal(await page.locator("#addMoreTitle").count(), 1, "Add more photos panel for a usable set");
    assert.match(await page.locator("#addMore").innerText(), /facing a window[\s\S]*Remove a photo to make room/);
    pass("photo check: a usable set at the 6-photo limit keeps the tips and says how to make room");
    await context.close();
  }
  {
    // Keyboard focus is never dropped to the page (H8-01): removing a photo
    // before upload, Fill remaining slots, and Develop.
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    const page = await context.newPage();
    const email = `focus${Date.now()}@example.com`;
    assert.equal((await page.request.post(`${BASE}/api/auth/signup`, { data: { name: "Kay Focus", email, password: "password123" } })).status(), 201);
    const co = await (await page.request.post(`${BASE}/api/billing/checkout`, { data: { packageId: "starter" } })).json();
    await page.goto(`${M}/mock-pay/${new URL(co.url).pathname.split("/").pop()}`);
    await page.locator("[data-paid-banner]").waitFor();
    await page.goto(`${BASE}/app/new`);
    await page.locator("#file").waitFor({ state: "attached" });
    await page.setInputFiles("#file", selfies);
    await page.waitForFunction(() => document.getElementById("count")?.textContent.startsWith("6 / ") && !document.getElementById("go").disabled);
    const focused = () => page.evaluate(() => { const a = document.activeElement; return a ? a.tagName + (a.id ? "#" + a.id : "") + [...a.attributes].filter((x) => x.name.startsWith("data-")).map((x) => `[${x.name}=${x.value}]`).join("") : ""; });
    await page.focus('[data-rm="5"]');
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.getElementById("count")?.textContent.startsWith("5 / "));
    assert.match(await focused(), /^BUTTON\[data-rm=4\]$/, "after removing the last photo, focus is on the next Remove");
    await page.setInputFiles("#file", selfies[5]);
    await page.waitForFunction(() => document.getElementById("count")?.textContent.startsWith("6 / ") && !document.getElementById("go").disabled);
    await page.click("#go");
    await page.locator("#toLooks").waitFor({ timeout: 60000 });
    await page.click("#toLooks");
    await page.locator("#fillAll").waitFor();
    await page.focus("#fillAll");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.getElementById("fillAll").hidden);
    await page.waitForTimeout(100);
    assert.notEqual(await focused(), "BODY", "Fill remaining slots doesn't drop focus");
    await page.focus("#develop");
    await page.keyboard.press("Enter");
    await page.locator("#devTitle").waitFor();
    await page.waitForTimeout(150);
    assert.equal(await focused(), "H1#devTitle", "after Develop, focus is on the progress heading");
    pass("keyboard focus: removing a photo, Fill remaining slots and Develop keep a place on the page");
    await context.close();
  }
  {
    // A finished shoot (the demo's sample): results, downloads, viewer.
    const context = await phone();
    const page = await context.newPage();
    assert.equal((await page.request.post(`${BASE}/api/auth/signin`, { data: DEMO })).status(), 200);
    await page.goto(`${BASE}/app`);
    const card = page.locator('a.shoot-card[href^="/app/shoot/"]').first();
    await card.waitFor();
    assert.equal(await page.locator(".new-card").count(), 0, "one New shoot (the button at the top)");
    assert.equal(await card.locator(".shoot-cover img").count(), 2, "the whole portrait over a blurred fill");
    assert.equal(await card.locator(".shoot-cover img:not(.cover-fill)").evaluate((i) => getComputedStyle(i).objectFit), "contain");
    const widths = await page.locator("a.shoot-card").evaluateAll((cards) => cards.map((c) => c.getBoundingClientRect().width));
    assert.ok(widths.every((w) => w > 330), `phone cards are full width: ${widths}`);
    pass("dashboard: one New shoot, covers show the whole portrait, full-width cards on a phone");

    const shootHref = await card.getAttribute("href");
    await page.goto(BASE + shootHref);
    await page.locator("#dlBest").waitFor();
    const top = await page.evaluate(() => ({ dl: document.querySelector("#dlBest").getBoundingClientRect().top, h1: document.querySelector(".proof-hero h1").getBoundingClientRect().top }));
    assert.ok(top.dl < top.h1, "on a phone, the downloads come before the verdict");
    assert.match(await page.locator("#dlBest").innerText(), /Download (best|your) pick\s+portrait \+ square|Download (best|your) pick\s+(3:4 portrait|1:1 square)/);
    assert.match(await page.locator('#dlRow a[href*="size=linkedin"]').innerText(), /LinkedIn photo/);
    assert.match(await page.locator("#dlAll").innerText(), /All \d+\s+ZIP/);
    assert.match(await page.getAttribute("#dlAll", "aria-label"), /^All \d+ ZIP: /, "the spoken name starts with the visible words");
    assert.deepEqual(await page.locator("[data-filter]").evaluateAll((b) => b.map((x) => x.firstChild.textContent.trim())), ["All", "Top", "Good", "Weaker"]);
    assert.ok((await page.locator(".proof .proof-dl").count()) > 0, "a download on each card");
    // The cards' downloads follow the chosen shape.
    await page.click('[data-format="square"]');
    await page.waitForFunction(() => /square=1/.test(document.querySelector(".proof .proof-dl")?.getAttribute("href") || ""));
    await page.click('[data-format="both"]');
    await page.waitForFunction(() => !/square=1/.test(document.querySelector(".proof .proof-dl")?.getAttribute("href") || "x"));
    // "All" saves one ZIP with every frame (both shapes in folders).
    const [download] = await Promise.all([page.waitForEvent("download"), page.click("#dlAll")]);
    assert.match(download.suggestedFilename(), /\.zip$/);
    const zip = await fs.readFile(await download.path());
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    const entries = view.getUint16(zip.length - 22 + 10, true);
    const frames = await page.locator(".proof").count();
    assert.equal(entries, frames * 2, `${entries} entries for ${frames} frames, portrait and square`);
    assert.ok(zip.includes(Buffer.from("portraits/headshot-01.jpg")) && zip.includes(Buffer.from("squares/headshot-01-square.jpg")));
    pass("results on a phone: downloads first, LinkedIn photo, Top/Good/Weaker, a download per card, All as one ZIP");
    // Offline, "All" says so instead of claiming the headshots were saved (H1225-6).
    await page.locator(".toast", { hasText: /downloaded/ }).waitFor({ state: "detached", timeout: 15000 });
    await context.setOffline(true);
    await page.click("#dlAll");
    await page.locator(".toast", { hasText: /offline/ }).waitFor();
    assert.equal(await page.locator(".toast", { hasText: /downloaded/ }).count(), 0, "no success message offline");
    await context.setOffline(false);
    // At 200% text the card download keeps its round 44 px target (H1225-2).
    await page.addStyleTag({ content: "html{font-size:200%}" });
    const dl = await page.locator(".proof .proof-dl").first().boundingBox();
    assert.ok(dl.width >= 44 && dl.height >= 44, `card download ${dl.width}x${dl.height}`);
    await page.addStyleTag({ content: "html{font-size:100%}" });
    // The developing wait text wraps a long address at 320 px (H1225-1).
    await page.setViewportSize({ width: 320, height: 700 });
    await page.evaluate(() => document.querySelector("main").insertAdjacentHTML("afterbegin", '<div class="develop-head" id="zzDev"><div><h1 class="display h-1">Developing your headshots</h1><p class="lede" id="devSub">Usually ready within 15 minutes. You can close this page; your headshots keep developing, and we\'ll email christopher.vanderberg@accenture.com when they\'re ready.</p></div><div><button class="btn">Back to shoots</button></div></div>'));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no sideways scrolling: ${await page.evaluate(() => document.documentElement.scrollWidth)}`);
    await page.evaluate(() => document.getElementById("zzDev").remove());
    await page.setViewportSize({ width: 412, height: 915 });
    pass("results: offline ZIP says so, card download keeps its size at 200% text, a long address wraps in the developing text");

    // The viewer: the download pinned at the bottom; swipe for the next.
    await page.locator("[data-open]").first().click();
    await page.locator(".lb-quick").waitFor();
    // A phone's Back closes the viewer and stays on the shoot (owner, 25 Dec).
    const shootUrl = page.url();
    // Closing goes back to where the page was, even opened right after a scroll (QA 28 Dec).
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector("#lb")?.open);
    // (Settled at one place, then scrolled and opened before that scroll was saved.)
    await page.evaluate(() => window.scrollTo({ top: 400, behavior: "instant" }));
    await page.waitForTimeout(800);
    await page.evaluate(() => { window.scrollTo({ top: 1200, behavior: "instant" }); setTimeout(() => document.querySelector("[data-open]").click(), 60); });
    await page.locator(".lb-quick").waitFor();
    const at = await page.evaluate(() => scrollY);
    await page.click("#lbClose");
    await page.waitForFunction(() => !document.querySelector("#lb")?.open && !history.state?.lb);
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => scrollY), at, "closing the viewer keeps the page where it was");
    // With an in-page anchor in the address (as after "More looks"), closing
    // doesn't jump to it (B1230-1).
    await page.evaluate(() => { location.hash = "#proofs"; });
    await page.waitForTimeout(300);
    await page.evaluate(() => window.scrollTo({ top: 200, behavior: "instant" }));
    await page.waitForTimeout(500);
    await page.evaluate(() => document.querySelector("[data-open]").click());
    await page.locator(".lb-quick").waitFor();
    const at2 = await page.evaluate(() => scrollY);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector("#lb")?.open && !history.state?.lb);
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => scrollY), at2, "closing the viewer doesn't jump to the page's anchor");
    // Reloaded with the viewer open: its leftover history entry is dropped (B1230-2).
    await page.evaluate(() => document.querySelector("[data-open]").click());
    await page.locator(".lb-quick").waitFor();
    await page.reload();
    await page.locator("#dlAll").waitFor();
    await page.waitForFunction(() => !history.state?.lb, null, { timeout: 5000 });
    await page.evaluate(() => history.replaceState(history.state, "", location.pathname));
    await page.locator("[data-open]").first().click();
    await page.locator(".lb-quick").waitFor();
    await page.goBack();
    await page.waitForFunction(() => !document.querySelector("#lb")?.open);
    assert.equal(page.url(), shootUrl, "Back closed the viewer, not the page");
    assert.equal(await page.locator("#dlAll").count(), 1, "still on the results");
    // Closed with its X, the viewer leaves no extra Back step behind.
    await page.locator("[data-open]").first().click();
    await page.locator(".lb-quick").waitFor();
    await page.click("#lbClose");
    await page.waitForFunction(() => !history.state?.lb);
    await page.locator("[data-open]").first().click();
    await page.locator(".lb-quick").waitFor();
    assert.ok(await inView(page, ".lb-quick a[download], .lb-quick [data-keep]"), "the viewer's download is on screen");
    const frameText = () => page.locator(".lb-side .eyebrow").innerText();
    const before = await frameText();
    // A mostly vertical drag scrolls; it doesn't change the headshot.
    await page.evaluate(() => {
      const img = document.querySelector(".lb-img");
      const touch = (x, y) => new Touch({ identifier: 1, target: img, clientX: x, clientY: y });
      img.dispatchEvent(new TouchEvent("touchstart", { touches: [touch(200, 500)], changedTouches: [touch(200, 500)], bubbles: true }));
      img.dispatchEvent(new TouchEvent("touchend", { touches: [], changedTouches: [touch(140, 280)], bubbles: true }));
    });
    assert.equal(await frameText(), before, "a vertical drag keeps the same headshot");
    await page.evaluate(() => {
      const img = document.querySelector(".lb-img");
      const touch = (x) => new Touch({ identifier: 1, target: img, clientX: x, clientY: 300 });
      img.dispatchEvent(new TouchEvent("touchstart", { touches: [touch(300)], changedTouches: [touch(300)], bubbles: true }));
      img.dispatchEvent(new TouchEvent("touchend", { touches: [], changedTouches: [touch(150)], bubbles: true }));
    });
    assert.notEqual(await frameText(), before, "a swipe left shows the next headshot");
    pass("viewer on a phone: the download pinned at the bottom, swipe for the next");
    // A phone held sideways: Prev, the download and Next stay on screen
    // (B3-5: settled by the 9 Dec pinned bar; checked 11 Dec).
    for (const [width, height] of [[844, 390], [780, 360], [640, 400]]) {
      await page.setViewportSize({ width, height });
      await page.goto(BASE + shootHref);
      await page.locator("[data-open]").first().click();
      await page.locator(".lb-quick").waitFor();
      await page.waitForTimeout(400);
      const r = await page.evaluate(() => {
        const q = document.querySelector(".lb-quick").getBoundingClientRect();
        return { top: q.top, bottom: q.bottom, h: innerHeight, shown: q.height > 0 };
      });
      assert.ok(r.shown && r.top >= 0 && r.bottom <= r.h, `${width}x${height}: the viewer's buttons end at ${r.bottom} of ${r.h}`);
      assert.ok(await inView(page, ".lb-quick a[download], .lb-quick [data-keep]"), `${width}x${height}: the download is on screen`);
    }
    pass("viewer on a phone held sideways: Prev, the download and Next on screen");
    await context.close();
    // On a desktop the viewer keeps its own buttons, without the phone bar.
    const desk = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await desk.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    const dp = await desk.newPage();
    assert.equal((await dp.request.post(`${BASE}/api/auth/signin`, { data: DEMO })).status(), 200);
    await dp.goto(BASE + shootHref);
    await dp.locator("[data-open]").first().click();
    await dp.locator("#lbNext").waitFor();
    assert.equal(await dp.locator(".lb-quick").isVisible(), false, "no phone bar on a desktop");
    assert.equal(await dp.locator(".lb-nav").isVisible(), true);
    pass("viewer on a desktop: its own Prev and Next, no phone bar");
    // The dashboard's last row is always full on a desktop: with 4, 5, 6 or 7
    // shoots the dashed New-shoot card fills what the cards leave (owner, 11
    // Dec: with 4 or 7 it left one empty space).
    for (const n of [4, 5, 6, 7]) {
      await dp.unroute(/\/api\/shoots$/).catch(() => {});
      await dp.route(/\/api\/shoots$/, async (route) => {
        const res = await route.fetch();
        const data = await res.json();
        const one = data.shoots[0];
        data.shoots = Array.from({ length: n }, (_, i) => ({ ...one, id: `${one.id}-${i}` }));
        data.nextCursor = null;
        await route.fulfill({ response: res, json: data });
      });
      await dp.goto(`${BASE}/app`);
      await dp.locator(".shoot-card").nth(n - 1).waitFor();
      const gap = await dp.evaluate(() => {
        const grid = document.querySelector(".shoots");
        const items = [...grid.children];
        const last = items.at(-1).getBoundingClientRect();
        return Math.round(grid.getBoundingClientRect().right - last.right);
      });
      assert.ok(gap <= 1, `${n} shoots: the last row ends ${gap}px short of the grid`);
    }
    pass("dashboard on a desktop: the last row is full with 4 to 7 shoots");
    await desk.close();
  }
  {
    // A toast that appears under a pointer that isn't moving still goes.
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    const page = await context.newPage();
    await page.goto(`${BASE}/`);
    await page.locator("main h1").waitFor();
    await page.mouse.move(640, 760);
    await page.evaluate(async () => (await import("/js/core.js")).toast("Testing a resting pointer.", "success", 1200));
    const t = page.locator(".toast", { hasText: "resting pointer" });
    await t.waitFor();
    const box = await t.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 1 });
    await page.mouse.move(box.x + box.width / 2 + 1, box.y + box.height / 2);
    // Moved over: it stays while the pointer is on it…
    await page.waitForTimeout(1800);
    assert.equal(await t.count(), 1, "a pointer moved over a toast keeps it");
    await page.mouse.move(10, 10);
    await t.waitFor({ state: "detached", timeout: 6000 });
    // …but one that appears under a pointer already resting where it shows
    // goes on time (it used to stay until the pointer moved off).
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.evaluate(async () => (await import("/js/core.js")).toast("Under a resting pointer.", "success", 1200));
    const t2 = page.locator(".toast", { hasText: "Under a resting pointer" });
    await t2.waitFor();
    await t2.waitFor({ state: "detached", timeout: 6000 });
    pass("a toast that appears under a resting pointer still goes");
    await context.close();
  }
  console.log(`\n${passed}/${passed} passed`);
} finally {
  await browser.close();
  server.close();
  mock.kill();
  await fs.rm(dir, { recursive: true, force: true });
}
process.exit(0);
