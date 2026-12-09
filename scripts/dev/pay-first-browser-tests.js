// DEV/QA ONLY — customers pay up front (lib/plan.js FREE_SHOOT_OFFERED off),
// in the browser: a new account's "New shoot" page offers the packages
// instead of a photo picker, and a signed-out "Choose a package" button
// opens sign-up rather than sign-in. A throwaway local store; no external
// services run.
//   node scripts/dev/pay-first-browser-tests.js [outDir]
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, webkit } from "playwright";
import { emailSuggestion } from "../../public/js/shared/email-typo.js";

const OUT = process.argv[2] || "pay-first-shots";
await fs.mkdir(OUT, { recursive: true });
const dir = await fs.mkdtemp(path.join(os.tmpdir(), "keeper-payfirst-"));
for (const key of Object.keys(process.env)) {
  if (/^(BLOB_|BACKUP_|ANTHROPIC_|GEMINI_|RESEND_|META_|STRIPE_|GOOGLE_|TURNSTILE_|SMTP_|IMPROVMX_|FREE_SHOOT_OFFERED$)/.test(key)) delete process.env[key];
}
Object.assign(process.env, { DATA_DIR: dir, SESSION_SECRET: crypto.randomBytes(32).toString("hex"), NODE_ENV: "test" });
const { default: app } = await import("../../server.js");
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const BASE = `http://127.0.0.1:${server.address().port}`;
const localChromium = process.env.CHROMIUM || "/opt/pw-browsers/chromium";
const browserType = process.env.BROWSER === "webkit" ? webkit : chromium;
const browser = await browserType.launch(browserType === chromium && existsSync(localChromium) ? { executablePath: localChromium } : {});
let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log("PASS", name); };

try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
  const page = await ctx.newPage();

  await test("a signed-out \"choose a package\" link opens sign-up, keeping the package", async () => {
    await page.goto(`${BASE}/app/buy/starter`);
    await page.waitForURL(/\/signup\?next=%2Fapp%2Fbuy%2Fstarter/);
    assert.match(await page.locator("main").innerText(), /check out and upload a few selfies/i);
  });

  await test("sign-up after \"Choose <package>\" shows that package and its price", async () => {
    const box = page.locator("#chosenPackage");
    assert.match(await box.innerText(), /Starter package[\s\S]*3 shoots · up to 24 headshots[\s\S]*\$14\.50[\s\S]*one-time/);
    // The full price crossed out, as on every other price of a package.
    assert.equal(await box.locator(".price-was del").innerText(), "$29");
    assert.equal(await page.locator(".auth-pkg-change a").getAttribute("href"), "/#pricing");
    await page.goto(`${BASE}/signup`);
    await page.locator("#authForm").waitFor();
    assert.equal(await page.locator("#chosenPackage").count(), 0, "plain sign-up names no package");
    await page.goto(`${BASE}/signup?next=${encodeURIComponent("/app/buy/executive?return=team")}`);
    assert.match(await page.locator("#chosenPackage").innerText(), /Executive package[\s\S]*\$24\.50/);
    await page.goto(`${BASE}/signin?next=${encodeURIComponent("/app/buy/starter")}`);
    await page.locator("#authForm").waitFor();
    assert.equal(await page.locator("#chosenPackage").count(), 0, "sign-in names no package");
  });

  await test("email typo suggestions: common domain mistakes only", async () => {
    const cases = {
      "a@yahoo.con": "a@yahoo.com", "a@gmial.com": "a@gmail.com", "a@gamil.com": "a@gmail.com", "a@gmail.co": "a@gmail.com",
      "a@hotmial.com": "a@hotmail.com", "a@outlok.com": "a@outlook.com", "A.B@GMAIL.CON": "A.B@gmail.com", "a@company.con": "a@company.com",
      "a@gmail.com": "", "a@ymail.com": "", "a@ymail.con": "a@ymail.com", "a@me.com": "", "a@live.com": "", "a@email.com": "",
      "a@company.co": "", "a@work.cm": "", "a@horizon.com": "", "a@gmail.co.uk": "", "a@mail.company.com": "", "not an email": "",
      "a@cloud.com": "", "a@wahoo.com": "", "a@gmail.cpm": "a@gmail.com", "a@yahoo.cim": "a@yahoo.com", "a@hotmail.c0m": "a@hotmail.com", "a@gmail.coml": "a@gmail.com", "a@firm.ccom": "a@firm.com",
    };
    for (const [typed, want] of Object.entries(cases)) assert.equal(emailSuggestion(typed), want, typed);
  });

  await test("sign-up suggests the fix for a mistyped email, fills it in on a tap, and stops a send only once", async () => {
    await page.goto(`${BASE}/signup?next=${encodeURIComponent("/app/buy/starter")}`);
    await page.locator("#authForm").waitFor();
    let sent = 0;
    page.on("request", (r) => r.url().endsWith("/api/auth/signup") && sent++);
    await page.fill("#name", "Typo Person");
    await page.fill("#email", `typo${Date.now()}@yahoo.con`);
    await page.fill("#password", "password123");
    assert.ok(await page.locator("#emailHint").isVisible(), "shown when the field loses focus");
    assert.match(await page.locator("#emailHint").innerText(), /^Did you mean typo\d+@yahoo\.com\?$/);
    await page.click("#useSuggestion");
    assert.match(await page.inputValue("#email"), /@yahoo\.com$/);
    assert.ok(await page.locator("#emailHint").isHidden());
    // Sent with a typo: stopped once with the suggestion, then sent as typed.
    await page.fill("#email", `typo${Date.now()}@company.con`);
    await page.click("#submit");
    await page.waitForTimeout(300);
    assert.equal(sent, 0, "the first send is held");
    assert.equal(await page.evaluate(() => document.activeElement.id), "email");
    assert.ok(await page.locator("#emailHint").isVisible());
    await page.click("#submit");
    await page.waitForURL(/\/app\/buy\/starter/);
    assert.equal(sent, 1, "the second send goes through");
  });

  await test("the email suggestion: described, hidden while typing, never for an invitation's address, and sign-in isn't held", async () => {
    const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await ctx2.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    const p = await ctx2.newPage();
    await p.goto(`${BASE}/signup`);
    await p.locator("#authForm").waitFor();
    await p.fill("#email", "jo@gmial.com");
    await p.press("#email", "Tab");
    assert.equal(await p.getAttribute("#email", "aria-describedby"), "emailHint");
    // Edited by hand: the old suggestion goes away until the field is left.
    await p.focus("#email");
    await p.fill("#email", "john@gmial.com");
    assert.ok(await p.locator("#emailHint").isHidden());
    assert.equal(await p.getAttribute("#email", "aria-describedby"), null);
    await p.press("#email", "Tab");
    await p.click("#useSuggestion");
    assert.equal(await p.inputValue("#email"), "john@gmail.com", "one tap after an edit fills it in");
    // A long suggested address wraps at 200% text on a phone.
    await p.addStyleTag({ content: "html{font-size:200%}" });
    await p.fill("#email", "someone.with.a.long.name@gmial.con");
    await p.press("#email", "Tab");
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scrolling");
    // A team invitation's address is used as given.
    await p.goto(`${BASE}/signup?next=%2Fjoin&email=${encodeURIComponent("pat@gmial.com")}`);
    await p.locator("#authForm").waitFor();
    await p.focus("#email");
    await p.press("#email", "Tab");
    assert.ok(await p.locator("#emailHint").isHidden(), "no suggestion for the invited address");
    // Sign-in shows the suggestion but sends at once (the address on file
    // may be the one with the typo).
    await p.goto(`${BASE}/signin`);
    await p.locator("#authForm").waitFor();
    let tries = 0;
    p.on("request", (r) => r.url().endsWith("/api/auth/signin") && tries++);
    await p.fill("#email", "someone@yahoo.con");
    await p.fill("#password", "password123");
    await p.click("#submit");
    await p.locator("#formAlert").waitFor({ state: "visible" });
    assert.equal(tries, 1, "sign-in isn't held");
    assert.ok(await p.locator("#emailHint").isVisible());
    // The forgot-password page suggests too, without holding the send.
    await p.goto(`${BASE}/forgot-password`);
    await p.locator("#forgotForm").waitFor();
    await p.fill("#email", "someone@hotmial.com");
    await p.press("#email", "Tab");
    assert.match(await p.locator("#emailHint").innerText(), /Did you mean someone@hotmail\.com\?/);
    await p.click("#useSuggestion");
    assert.equal(await p.inputValue("#email"), "someone@hotmail.com");
    await ctx2.close();
  });

  await test("a new account's New shoot page offers the packages, not a photo picker", async () => {
    const r = await page.request.post(`${BASE}/api/auth/signup`, { data: { name: "Pay First", email: `payfirst${Date.now()}@example.com`, password: "password123" } });
    assert.equal(r.status(), 201);
    await page.goto(`${BASE}/app/new`);
    await page.locator("#seePackages").waitFor();
    assert.equal(await page.locator("#dz, #file, #go").count(), 0);
    assert.equal(await page.locator("#seePackages").getAttribute("href"), "/#pricing");
    assert.match(await page.locator("[data-plan-banner]").innerText(), /Choose a package to start/);
    assert.match(await page.locator("main h1").innerText(), /Choose a package first/);
    assert.doesNotMatch(await page.locator("main").innerText(), /Start with a few selfies/);
    assert.doesNotMatch(await page.locator("main").innerText(), /free (preview|shoot)/i);
    await page.screenshot({ path: path.join(OUT, "new-shoot-390.png"), fullPage: true });
  });
  await ctx.close();
} finally {
  await browser.close();
  server.close();
  await fs.rm(dir, { recursive: true, force: true });
}
console.log(`\n${passed}/${passed} passed`);
process.exit(0);
