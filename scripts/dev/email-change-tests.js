// DEV/QA ONLY — changing an account's email (server.js /api/account/email,
// owner 9 Dec): password and code checks, limits, the address swap, Google
// unlinking, the notice to the old address and Stripe's customer email.
// In-process server on a throwaway store; the stand-in services
// (scripts/dev/mock-ai.js) run as a child process on their own ports.
//   node scripts/dev/email-change-tests.js
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { existsSync } from "node:fs";
import { chromium } from "playwright";

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "keeper-email-change-"));
for (const key of Object.keys(process.env)) {
  if (/^(BLOB_|BACKUP_|ANTHROPIC_|GEMINI_|RESEND_|META_|STRIPE_|GOOGLE_|TURNSTILE_|SMTP_|IMPROVMX_)/.test(key)) delete process.env[key];
}
const MOCK_PORT = 47000 + Math.floor(Math.random() * 900);
const SMTP_PORT = 27000 + Math.floor(Math.random() * 900);
const M = `http://127.0.0.1:${MOCK_PORT}`;
const mock = spawn(process.execPath, ["scripts/dev/mock-ai.js"], { env: { ...process.env, MOCK_PORT: String(MOCK_PORT), MOCK_SMTP_PORT: String(SMTP_PORT) }, stdio: "ignore" });
for (let i = 0; i < 60; i++) {
  if (await fetch(M).then(() => true, () => false)) break;
  await new Promise((r) => setTimeout(r, 100));
}
Object.assign(process.env, {
  DATA_DIR: dir, SESSION_SECRET: crypto.randomBytes(32).toString("hex"), VERCEL: "1", VERCEL_ENV: "preview", NODE_ENV: "test",
  RESEND_API_KEY: "re_test", RESEND_BASE_URL: M, STRIPE_SECRET_KEY: "sk_test_mock", STRIPE_API_BASE: M,
});
const { default: app } = await import("../../server.js");
delete process.env.VERCEL;
const { users, id } = await import("../../lib/store.js");
const { setSession, hashPassword } = await import("../../lib/auth.js");
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const BASE = `http://127.0.0.1:${server.address().port}`;
let passed = 0;
const pass = (name) => { passed++; console.log(`PASS ${name}`); };

const mails = async (to) => (await (await fetch(`${M}/mock-mail`)).json()).filter((m) => JSON.stringify(m.to).toLowerCase().includes(to.toLowerCase()));
const cookieFor = (user) => {
  let cookie;
  setSession({ cookie(name, value) { if (name === "ahg_session") cookie = `${name}=${value}`; } }, user);
  return cookie;
};
const post = async (cookie, url, body) => {
  const r = await fetch(BASE + url, { method: "POST", headers: { "content-type": "application/json", origin: BASE, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body || {}) });
  const set = (r.headers.getSetCookie?.() || []).map((c) => c.split(";")[0]).find((c) => c.startsWith("ahg_session="));
  return { status: r.status, j: await r.json().catch(() => ({})), cookie: set };
};
let n = 0;
async function person({ verified = true, google = false, password = true } = {}) {
  const tag = `${Date.now()}${++n}`;
  const user = await users.create({
    id: id("usr"), name: "Change QA", email: `old${tag}@example.com`, createdAt: new Date().toISOString(),
    emailVerified: verified, ...(password ? { password: await hashPassword("password123") } : {}), ...(google ? { googleSub: `g${tag}` } : {}),
  });
  return { user, cookie: cookieFor(user), tag };
}
const me = async (cookie) => (await (await fetch(`${BASE}/api/me`, { headers: { cookie } })).json()).user;
const emailKeyOf = (email) => `users/email/${crypto.createHash("sha256").update(email.toLowerCase().trim()).digest("hex")}.json`;
const storage = await import("../../lib/storage.js");
const codeFrom = async (to) => (await mails(to)).pop()?.subject.match(/\d{6}/)?.[0];

try {
  {
    const r = await post(null, "/api/account/email", { email: "x@example.com", password: "password123" });
    assert.equal(r.status, 401);
    pass("changing the email needs a signed-in account");
  }
  {
    const { user, cookie, tag } = await person();
    const other = await person();
    const checks = [
      [{ email: "not-an-email", password: "password123" }, 400, "email"],
      [{ email: user.email.toUpperCase(), password: "password123" }, 400, "email"],
      [{ email: `new${tag}@example.com`, password: "" }, 400, "password"],
      [{ email: `new${tag}@example.com`, password: "wrong-password" }, 400, "password"],
      [{ email: other.user.email, password: "password123" }, 409, "email"],
    ];
    for (const [body, status, field] of checks) {
      const r = await post(cookie, "/api/account/email", body);
      assert.equal(r.status, status, JSON.stringify(r.j));
      assert.ok(r.j.fields?.[field], JSON.stringify(r.j));
    }
    assert.equal((await mails(`new${tag}@example.com`)).length, 0, "no code sent for a refused request");
    pass("a bad address, the same address, a missing or wrong password and a taken address are refused, sending nothing");
  }
  {
    const { cookie } = await person({ password: false, google: true });
    const r = await post(cookie, "/api/account/email", { email: "someone@example.com", password: "x" });
    assert.equal(r.status, 400);
    assert.equal(r.j.code, "needs_password");
    pass("a Google-only account is asked to set a password first");
  }
  {
    // A reset from another browser (a takeover) drops the earlier holder's
    // pending change: the new holder isn't shown it or asked to finish it (A28-1).
    const { user, cookie, tag } = await person({ verified: false });
    const to = `other${tag}@example.com`;
    assert.equal((await post(cookie, "/api/account/email", { email: to, password: "password123" })).status, 200);
    assert.equal((await users.byId(user.id)).pendingEmail?.email, to);
    assert.equal((await post(null, "/api/auth/password/forgot", { email: user.email })).status, 200);
    let link;
    for (let i = 0; i < 50 && !link; i++) {
      link = (await mails(user.email)).flatMap((m) => m.links || []).find((l) => l.includes("/reset?token="));
      if (!link) await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(link, "a reset link was sent");
    const reset = await post(null, "/api/auth/password/reset", { token: new URL(link).searchParams.get("token"), password: "newpassword123" });
    assert.equal(reset.status, 200, JSON.stringify(reset.j));
    assert.equal((await users.byId(user.id)).pendingEmail, undefined, "the pending change is gone");
    pass("a takeover by reset from another browser drops the earlier holder's pending email change");
  }
  {
    // The whole change, on an unconfirmed account that's also linked to
    // Google and has a Stripe customer.
    const { user, cookie, tag } = await person({ verified: false, google: true });
    await users.update(user.id, (u) => void (u.stripeCustomerId = `cus_change${tag}`));
    const otherDevice = cookieFor(await users.byId(user.id));
    const to = `New${tag}@Example.com`;
    const lower = to.toLowerCase();
    const start = await post(cookie, "/api/account/email", { email: to, password: "password123" });
    assert.equal(start.status, 200, JSON.stringify(start.j));
    assert.equal(start.j.email, lower);
    assert.equal(start.j.user.pendingEmail, lower);
    assert.equal(start.j.user.email, user.email, "nothing changes before the code");
    const code = await codeFrom(lower);
    assert.match(code || "", /^\d{6}$/);
    assert.match((await mails(lower)).pop().text, /Enter it on your Account page/);
    const wrong = await post(cookie, "/api/account/email/confirm", { code: code === "000000" ? "111111" : "000000" });
    assert.equal(wrong.status, 400);
    assert.ok(wrong.j.fields?.code);
    const ok = await post(cookie, "/api/account/email/confirm", { code });
    assert.equal(ok.status, 200, JSON.stringify(ok.j));
    assert.equal(ok.j.user.email, lower);
    assert.equal(ok.j.user.mailboxConfirmed, true, "the new address is confirmed");
    assert.equal(ok.j.user.pendingEmail, null);
    assert.equal(ok.j.user.google, false);
    assert.equal(ok.j.googleUnlinked, true);
    assert.equal(ok.j.user.plan && typeof ok.j.user.plan, "object");
    // This browser stays signed in (with a new session); every other device
    // is signed out.
    assert.ok(ok.cookie, "a new session for this browser");
    assert.equal((await me(ok.cookie))?.email, lower);
    assert.equal(await me(otherDevice), null, "other devices are signed out");
    // Sign in with the new address; the old one no longer finds the account,
    // and is free for someone else.
    const signin = (email) => post(null, "/api/auth/signin", { email, password: "password123" });
    assert.equal((await signin(lower)).status, 200);
    assert.equal((await signin(user.email)).status, 401);
    assert.equal((await users.byEmail(user.email)), null);
    assert.equal((await users.byEmail(lower))?.id, user.id);
    // An unconfirmed old address (likely the mistyped one, maybe a
    // stranger's) isn't told; Stripe's customer follows.
    await new Promise((r) => setTimeout(r, 300));
    assert.equal((await mails(user.email)).filter((m) => /email was changed/.test(m.subject)).length, 0, "no notice to an unconfirmed old address");
    const customers = await (await fetch(`${M}/mock-customer-emails`)).json();
    assert.equal(customers[`cus_change${tag}`], lower);
    // The code can't be used again.
    const again = await post(ok.cookie, "/api/account/email/confirm", { code });
    assert.equal(again.status, 400);
    assert.equal(again.j.code, "no_pending");
    pass("the code changes the address: confirmed, Google unlinked, other devices signed out, sign-in moves, old address freed, Stripe updated");
  }
  {
    // A confirmed old address is told, naming the new one.
    const { user, cookie, tag } = await person();
    const to = `told${tag}@example.com`;
    await post(cookie, "/api/account/email", { email: to, password: "password123" });
    assert.equal((await post(cookie, "/api/account/email/confirm", { code: await codeFrom(to) })).status, 200);
    await new Promise((r) => setTimeout(r, 300));
    const notice = (await mails(user.email)).find((m) => /email was changed/.test(m.subject));
    assert.ok(notice && notice.text.includes(to), "the confirmed old address gets a notice naming the new one");
    // An entry for the old address left behind (a delete that failed) leads
    // nowhere: no sign-in, no Google link, and the address is free.
    await storage.putJSON(emailKeyOf(user.email), { id: user.id });
    assert.equal(await users.byEmail(user.email), null);
    assert.equal((await post(null, "/api/auth/signin", { email: user.email, password: "password123" })).status, 401);
    assert.equal((await post(null, "/api/auth/signup", { name: "Next Holder", email: user.email, password: "password123" })).status, 201);
    assert.notEqual((await users.byEmail(user.email))?.id, user.id);
    assert.equal((await users.byId(user.id)).email, to, "the moved account is untouched");
    pass("a confirmed old address is told; a left-behind entry for it leads nowhere");
  }
  {
    // Someone else's wrong-password requests for an address don't use up
    // its allowance.
    const owner = await person();
    const stranger = await person();
    const to = `wanted${owner.tag}@example.com`;
    for (let i = 0; i < 4; i++) assert.equal((await post(stranger.cookie, "/api/account/email", { email: to, password: "wrong-password" })).status, 400);
    assert.equal((await post(owner.cookie, "/api/account/email", { email: to, password: "password123" })).status, 200);
    pass("wrong-password requests from someone else don't block an address");
    // Nor do real codes sent to it from someone else's account.
    const pest = await person();
    const target = `target${owner.tag}@example.com`;
    for (let i = 0; i < 3; i++) assert.equal((await post(pest.cookie, "/api/account/email", { email: target, password: "password123" })).status, 200);
    // Refused tries don't count against the mailbox either (QA 11 Dec: 10
    // refused tries used to use up its whole day's allowance).
    for (let i = 0; i < 10; i++) assert.equal((await post(pest.cookie, "/api/account/email", { email: target, password: "password123" })).status, 429, "3 codes a day from one account to one mailbox");
    assert.equal((await post(owner.cookie, "/api/account/email", { email: target, password: "password123" })).status, 200, "the mailbox's owner can still ask");
    pass("codes sent to a mailbox from someone else's account don't block it");
  }
  {
    // A sign-up for the address while a confirmed change is being written
    // (the address claimed, the account not yet moved) is refused.
    const { user, cookie, tag } = await person();
    const to = `moving${tag}@example.com`;
    await post(cookie, "/api/account/email", { email: to, password: "password123" });
    await storage.putJSON(emailKeyOf(to), { id: user.id });
    const r = await post(null, "/api/auth/signup", { name: "Racer Two", email: to, password: "password123" });
    assert.notEqual(r.status, 201, JSON.stringify(r.j));
    assert.equal((await storage.getJSON(emailKeyOf(to)))?.id, user.id, "the claim stays with the account moving to it");
    pass("a sign-up can't take an address an account is moving to");
  }
  {
    // A second request replaces the first one's code.
    const { cookie, tag } = await person();
    const a = `a${tag}@example.com`;
    const b = `b${tag}@example.com`;
    assert.equal((await post(cookie, "/api/account/email", { email: a, password: "password123" })).status, 200);
    const codeA = await codeFrom(a);
    assert.equal((await post(cookie, "/api/account/email", { email: b, password: "password123" })).status, 200);
    const codeB = await codeFrom(b);
    if (codeA !== codeB) assert.equal((await post(cookie, "/api/account/email/confirm", { code: codeA })).status, 400);
    const r = await post(cookie, "/api/account/email/confirm", { code: codeB });
    assert.equal(r.status, 200);
    assert.equal(r.j.user.email, b);
    pass("asking again replaces the earlier code");
  }
  {
    // Guessing: 8 tries per code, then a new code is needed.
    const { cookie, tag } = await person();
    const to = `guess${tag}@example.com`;
    await post(cookie, "/api/account/email", { email: to, password: "password123" });
    const code = await codeFrom(to);
    const bad = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 8; i++) assert.equal((await post(cookie, "/api/account/email/confirm", { code: bad })).status, 400);
    const r = await post(cookie, "/api/account/email/confirm", { code });
    assert.equal(r.status, 429, "the right code after 8 wrong ones is refused");
    pass("a code allows 8 tries");
  }
  {
    // Someone else takes the address between the code and the confirmation.
    const { cookie, tag } = await person();
    const to = `race${tag}@example.com`;
    await post(cookie, "/api/account/email", { email: to, password: "password123" });
    const code = await codeFrom(to);
    await users.create({ id: id("usr"), name: "Racer", email: to, createdAt: new Date().toISOString(), emailVerified: true });
    const r = await post(cookie, "/api/account/email/confirm", { code });
    assert.equal(r.status, 409);
    pass("an address taken meanwhile is refused at confirmation");
  }
  {
    // At most 5 requests a day per account.
    const { cookie, tag } = await person();
    let last;
    for (let i = 0; i < 6; i++) last = await post(cookie, "/api/account/email", { email: `lim${i}${tag}@example.com`, password: "password123" });
    assert.equal(last.status, 429);
    pass("at most 5 requests a day per account");
  }
  {
    const { user, cookie } = await person();
    await users.update(user.id, (u) => void (u.demo = true));
    const r = await post(cookie, "/api/account/email", { email: "demo-change@example.com", password: "password123" });
    assert.equal(r.status, 403);
    pass("the demo account can't change its email");
  }
  {
    // The Account page: Change, the typo hint, the code, the result.
    const localChromium = process.env.CHROMIUM || "/opt/pw-browsers/chromium";
    const browser = await chromium.launch(existsSync(localChromium) ? { executablePath: localChromium } : {});
    try {
      const { user, cookie, tag } = await person({ verified: false });
      const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
      await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
      const [name, value] = cookie.split("=");
      await context.addCookies([{ name, value: cookie.slice(name.length + 1), url: BASE }]);
      const page = await context.newPage();
      await page.goto(`${BASE}/app/account`);
      await page.locator("#editEmail").waitFor();
      assert.ok(await page.locator("#emailChange").isHidden(), "closed until Change is pressed");
      // The unconfirmed account's "Wrong address?" link opens it too.
      await page.click("[data-open-email-change]");
      assert.ok(await page.locator("#emailChange").isVisible());
      assert.equal(await page.evaluate(() => document.activeElement.id), "newEmail");
      await page.fill("#newEmail", `ui${tag}@gmial.com`);
      await page.press("#newEmail", "Tab");
      assert.match(await page.locator("#newEmailHint").innerText(), /Did you mean ui\d+@gmail\.com\?/);
      await page.click("#useSuggestion");
      await page.fill("#currentPassword", "password123");
      await page.click("#sendEmailCode");
      await page.locator("#emailCodeForm").waitFor({ state: "visible" });
      assert.equal(await page.evaluate(() => document.activeElement.id), "changeCode");
      assert.equal(await page.locator("#pendingEmail").innerText(), `ui${tag}@gmail.com`);
      // Reloaded with a code waiting: the code form is open by itself.
      await page.reload();
      await page.locator("#emailCodeForm").waitFor({ state: "visible" });
      await page.fill("#changeCode", "12345");
      await page.click("#confirmEmailCode");
      assert.match(await page.locator("#err-changeCode").innerText(), /6-digit/);
      // The error is announced with the field's own note, which stays linked
      // once the error clears (QA 11 Dec).
      assert.equal(await page.getAttribute("#changeCode", "aria-describedby"), "err-changeCode emailCodeNote");
      await page.type("#changeCode", "9");
      assert.equal(await page.getAttribute("#changeCode", "aria-describedby"), "emailCodeNote");
      await page.fill("#changeCode", await codeFrom(`ui${tag}@gmail.com`));
      await page.click("#confirmEmailCode");
      await page.waitForFunction((to) => document.getElementById("emailText")?.textContent === to, `ui${tag}@gmail.com`);
      assert.equal(await page.locator("[data-verify-panel]").count(), 0, "the confirm-your-email panel is gone");
      assert.equal(await page.getAttribute(".user-chip", "title"), `Your account (ui${tag}@gmail.com)`, "the header's tooltip names the new address (H1225-4)");
      // The reminders box keeps keyboard focus while it saves (H8-01).
      await page.focus("#remindersOn");
      await page.keyboard.press("Space");
      await page.locator(".toast", { hasText: /Reminder emails are/ }).waitFor();
      assert.equal(await page.evaluate(() => document.activeElement?.id), "remindersOn", "focus stays on the reminders box");
      await page.keyboard.press("Space");
      await page.locator(".toast", { hasText: "Reminder emails are on." }).waitFor();
      assert.ok(await page.locator("#emailChange").isHidden());
      // Nothing scrolls sideways at 200% text with a long address.
      await page.click("#editEmail");
      await page.addStyleTag({ content: "html{font-size:200%}" });
      await page.fill("#newEmail", "someone.with.a.very.long.address@gmial.com");
      await page.press("#newEmail", "Tab");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scrolling");
      assert.equal((await users.byId(user.id)).email, `ui${tag}@gmail.com`);
      await context.close();
      pass("the Account page changes the email: hint, code, reload, result");
      // An unconfirmed account on a mistyped address is asked to check it
      // after sign-in; "It's right" hides it; a confirmed one isn't asked.
      const typo = await users.create({ id: id("usr"), name: "Typo QA", email: `typo${tag}@yahoo.con`, createdAt: new Date().toISOString(), emailVerified: false, password: await hashPassword("password123") });
      const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 } });
      await ctx2.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
      const tc = cookieFor(typo);
      await ctx2.addCookies([{ name: "ahg_session", value: tc.slice("ahg_session=".length), url: BASE }]);
      const p2 = await ctx2.newPage();
      await p2.goto(`${BASE}/app`);
      await p2.locator("[data-typo-banner]").waitFor();
      assert.match(await p2.locator("[data-typo-banner]").innerText(), /Did you mean typo\d+@yahoo\.com\?/);
      assert.ok(await p2.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "the banner fits a phone");
      await p2.click("[data-typo-banner] a");
      await p2.locator("#emailChange").waitFor({ state: "visible" });
      assert.equal(await p2.evaluate(() => document.activeElement.id), "newEmail", "the change form opens");
      assert.equal(new URL(p2.url()).search, "", "the opening parameter is removed");
      // The team page offers the fix too: its code can't reach a mistyped address (owner, 25 Dec).
      await p2.goto(`${BASE}/app/team`);
      await p2.locator("[data-typo-banner]").waitFor();
      // …and doesn't also ask for a code that can't arrive (owner, 30 Dec).
      await p2.locator("[data-team-typo-lock]").waitFor();
      assert.doesNotMatch(await p2.locator("main").innerText(), /6-digit code|code from our email/i, "no code line under the typo banner");
      await p2.goto(`${BASE}/app/new`);
      await p2.locator("[data-typo-banner]").waitFor();
      await p2.focus("[data-typo-ok]");
      await p2.keyboard.press("Enter");
      assert.equal(await p2.locator("[data-typo-banner]").count(), 0);
      assert.equal(await p2.evaluate(() => document.activeElement?.tagName), "H1", "focus stays on the page, not lost (H1225-5)");
      await p2.goto(`${BASE}/app`);
      await p2.locator("main h1").waitFor();
      await p2.waitForTimeout(300);
      assert.equal(await p2.locator("[data-typo-banner]").count(), 0, "\"It's right\" is remembered");
      await p2.goto(`${BASE}/app/team`);
      await p2.locator("main h1").waitFor();
      await p2.waitForTimeout(500);
      assert.equal(await p2.locator("[data-team-typo-lock]").count(), 0, "after \"It's right\" the team page shows its usual message");
      // (Owner, 22 Dec: no email address is kept in the browser.)
      const stored = await p2.evaluate(() => JSON.stringify(Object.entries(localStorage)));
      assert.doesNotMatch(stored, /@/, stored);
      await ctx2.close();
      const fine = await person({ verified: false });
      const ctx3 = await browser.newContext({ viewport: { width: 390, height: 844 } });
      await ctx3.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
      await ctx3.addCookies([{ name: "ahg_session", value: fine.cookie.slice("ahg_session=".length), url: BASE }]);
      // Answers saved the old way (the address in the key) go, even when no banner shows.
      await ctx3.addInitScript(() => { if (!sessionStorage.getItem("seeded")) { sessionStorage.setItem("seeded", "1"); localStorage.setItem("kh-typo-ok:usr_other:someone@yahoo.con", "1"); } });
      const p3 = await ctx3.newPage();
      await p3.goto(`${BASE}/app`);
      await p3.locator("main h1").waitFor();
      await p3.waitForTimeout(300);
      assert.equal(await p3.locator("[data-typo-banner]").count(), 0, "no banner for an ordinary address");
      const stored3 = await p3.evaluate(() => JSON.stringify(Object.entries(localStorage)));
      assert.doesNotMatch(stored3, /@/, stored3);
      await ctx3.close();
      // An old-style "It's right" for this account and address is carried over.
      const typo2 = await users.create({ id: id("usr"), name: "Typo QA", email: `typo2${tag}@yahoo.con`, createdAt: new Date().toISOString(), emailVerified: false, password: await hashPassword("password123") });
      const ctx4 = await browser.newContext({ viewport: { width: 390, height: 844 } });
      await ctx4.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
      await ctx4.addCookies([{ name: "ahg_session", value: cookieFor(typo2).slice("ahg_session=".length), url: BASE }]);
      await ctx4.addInitScript(([k]) => { if (!sessionStorage.getItem("seeded")) { sessionStorage.setItem("seeded", "1"); localStorage.setItem(k, "1"); } }, [`kh-typo-ok:${typo2.id}:${typo2.email}`]);
      const p4 = await ctx4.newPage();
      await p4.goto(`${BASE}/app`);
      await p4.locator("main h1").waitFor();
      await p4.waitForTimeout(300);
      assert.equal(await p4.locator("[data-typo-banner]").count(), 0, "an earlier \"It's right\" still counts");
      const stored4 = await p4.evaluate(() => JSON.stringify(Object.entries(localStorage)));
      assert.doesNotMatch(stored4, /@/, stored4);
      await ctx4.close();
      pass("a mistyped, unconfirmed address is flagged after sign-in, opens the change form, and can be dismissed");
    } finally {
      await browser.close();
    }
  }
  console.log(`\n${passed}/${passed} passed`);
} finally {
  server.close();
  mock.kill();
  await fs.rm(dir, { recursive: true, force: true });
}
process.exit(0);
