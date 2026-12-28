// DEV/QA ONLY — the team pages after the 11 Dec review (owner's choices):
// "Include me" for the admin, reminders to people who joined but haven't
// finished, "Invite again" for an expired invitation, the invitation email's
// wording, the join page (already joined and signed out; sign-up that names
// the team and accepts by itself on the way back; ended links), look pictures
// and the People list on the team page, the member's dashboard and the note
// on which headshot the admin sees.
// In-process server on a throwaway store; the stand-in services
// (scripts/dev/mock-ai.js) run as a child process on their own ports.
//   node scripts/dev/team-pages-tests.js
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { existsSync } from "node:fs";
import { chromium, devices } from "playwright";
import sharp from "sharp";
import { portraitSVG } from "../../public/js/shared/portrait.js";

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "keeper-team-pages-"));
for (const key of Object.keys(process.env)) {
  if (/^(BLOB_|BACKUP_|ANTHROPIC_|GEMINI_|RESEND_|META_|STRIPE_|GOOGLE_|TURNSTILE_|SMTP_|IMPROVMX_|FREE_SHOOT_OFFERED$)/.test(key)) delete process.env[key];
}
const MOCK_PORT = 46000 + Math.floor(Math.random() * 900);
const SMTP_PORT = 26000 + Math.floor(Math.random() * 900);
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
  SIGNUP_LIMIT_EXEMPT_IPS: "127.0.0.1,::1,::ffff:127.0.0.1", OWNER_EMAILS: "owner-teampages@example.com",
});
const { default: app } = await import("../../server.js");
delete process.env.VERCEL;
const { users, shoots, id } = await import("../../lib/store.js");
const { setSession, hashPassword } = await import("../../lib/auth.js");
const { updateJSON, getJSON } = await import("../../lib/storage.js");
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const BASE = `http://127.0.0.1:${server.address().port}`;
const localChromium = process.env.CHROMIUM || "/opt/pw-browsers/chromium";
const browser = await chromium.launch(existsSync(localChromium) ? { executablePath: localChromium } : {});
let passed = 0;
const pass = (name) => { passed++; console.log(`PASS ${name}`); };

const mails = async (to) => (await (await fetch(`${M}/mock-mail`)).json()).filter((m) => JSON.stringify(m.to).toLowerCase().includes(to.toLowerCase()));
const cookieFor = (user) => {
  let cookie;
  setSession({ cookie(name, value) { if (name === "ahg_session") cookie = `${name}=${value}`; } }, user);
  return cookie;
};
const call = async (cookie, method, url, body) => {
  const r = await fetch(BASE + url, { method, headers: { "content-type": "application/json", origin: BASE, ...(cookie ? { cookie } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, j: await r.json().catch(() => ({})) };
};
const post = (cookie, url, body = {}) => call(cookie, "POST", url, body);
const get = (cookie, url) => call(cookie, "GET", url);
let n = 0;
const t = Date.now();
async function person(name, { email } = {}) {
  const tag = `${t}${++n}`;
  const user = await users.create({ id: id("usr"), name, email: email || `p${tag}@example.com`, createdAt: new Date().toISOString(), emailVerified: true, password: await hashPassword("password123") });
  return { user, cookie: cookieFor(user), email: user.email };
}
async function buy(cookie, packageId = "starter") {
  const { j } = await post(cookie, "/api/billing/checkout", { packageId });
  if (!j.url) throw new Error(`checkout: ${JSON.stringify(j)}`);
  const sid = new URL(j.url).pathname.split("/").pop();
  await fetch(`${M}/mock-pay/${sid}?promo=FREE`, { redirect: "manual" });
  return (await post(cookie, "/api/billing/confirm", { sessionId: sid })).j;
}
const LOOKS = [{ backdrop: "studio-gray", outfit: "navy-suit" }, { backdrop: "library", outfit: "camel-knit" }];
const tokenOf = (link) => new URL(link).pathname.split("/").pop();
const credits = async (cookie) => (await get(cookie, "/api/me")).j.user.plan.credits;

try {
  const admin = await person("Dana Whitfield");
  await buy(admin.cookie, "professional"); // 6 shoots
  assert.equal((await post(admin.cookie, "/api/team", { name: "Acme Robotics", looks: LOOKS })).status, 200);

  // The invitation email: one "paid for", the address to sign in with, and
  // the date it ends.
  const lee = `lee${t}@example.com`;
  const sent = (await post(admin.cookie, "/api/team/invites", { emails: lee })).j.results[0];
  assert.ok(sent.ok, JSON.stringify(sent));
  {
    const m = (await mails(lee)).pop();
    assert.equal((m.text.match(/paid for/g) || []).length, 1, m.text);
    assert.match(m.text, new RegExp(`Sign in with this address \\(${lee.replace(/\./g, "\\.")}\\) to accept`));
    assert.match(m.text, /The invitation works until [A-Z][a-z]+ \d{1,2}, \d{4}\./);
    pass("the invitation email says 'paid for' once, which address to sign in with, and the date it ends");
  }

  // Include me: one shoot, the team's looks, listed as the admin's own;
  // again returns the same shoot; the admin isn't made a team member.
  {
    const before = await credits(admin.cookie);
    const r = await post(admin.cookie, "/api/team/me");
    assert.equal(r.status, 200, JSON.stringify(r.j));
    assert.equal(await credits(admin.cookie), before - 1, "uses one shoot");
    const s = (await get(admin.cookie, `/api/shoots/${r.j.shootId}`)).j.shoot;
    assert.deepEqual(s.team.looks.map((l) => `${l.backdrop}/${l.outfit}`), LOOKS.map((l) => `${l.backdrop}/${l.outfit}`));
    const again = await post(admin.cookie, "/api/team/me");
    assert.equal(again.j.shootId, r.j.shootId);
    assert.equal(await credits(admin.cookie), before - 1, "not charged twice");
    const row = (await get(admin.cookie, "/api/team")).j.team.members.find((m) => m.self);
    assert.equal(row?.status, "joined");
    await get(admin.cookie, "/api/shoots");
    const u = (await get(admin.cookie, "/api/me")).j.user;
    assert.equal(u.plan.teamMember, undefined, "the admin isn't treated as a member");
    assert.equal((await users.byId(admin.user.id)).joinedTeam, undefined);
    const self = (await post(admin.cookie, "/api/team/invites", { emails: admin.email })).j.results[0];
    assert.equal(self.ok, false);
    assert.match(self.error, /your own address/);
    // Two tabs at once: one shoot, one charge, both answered with it.
    const other = await person("Tess Twotabs");
    await buy(other.cookie, "starter");
    await post(other.cookie, "/api/team", { name: "Tabs", looks: LOOKS.slice(0, 1) });
    const c0 = await credits(other.cookie);
    const both = await Promise.all([1, 2, 3].map(() => post(other.cookie, "/api/team/me")));
    assert.deepEqual(both.map((r) => r.status), [200, 200, 200], JSON.stringify(both.map((r) => r.j)));
    assert.equal(new Set(both.map((r) => r.j.shootId)).size, 1);
    assert.equal(await credits(other.cookie), c0 - 1);
    pass("Include me: one shoot with the team's looks, listed as the admin's own, once (also from three tabs at once); the admin isn't made a member");
  }
  // A self row left open (a failed Include me): no link to copy or resend, and
  // opening it through the join link still doesn't make the admin a member.
  {
    const solo = await person("Sol Admin");
    await buy(solo.cookie, "starter");
    await post(solo.cookie, "/api/team", { name: "Solo", looks: LOOKS.slice(0, 1) });
    const teamsLib = await import("../../lib/teams.js");
    const { invite } = await teamsLib.invite(await users.byId(solo.user.id), solo.email, { self: true });
    assert.equal((await post(solo.cookie, `/api/team/invites/${invite.id}/resend`)).status, 404);
    assert.equal((await post(solo.cookie, `/api/join/${invite.token}`)).status, 200);
    assert.equal((await users.byId(solo.user.id)).joinedTeam, undefined);
    pass("the admin's own open row can't be resent, and accepting it by its link keeps the admin a non-member");
  }

  // Remind: only someone who joined and hasn't developed; not twice a minute.
  const member = await person("Lee Park", { email: lee });
  const joined = await post(member.cookie, `/api/join/${tokenOf(sent.link)}`);
  assert.equal(joined.status, 200, JSON.stringify(joined.j));
  {
    const team = (await get(admin.cookie, "/api/team")).j.team;
    const row = team.members.find((m) => m.email === lee);
    const mine = team.members.find((m) => m.self);
    const sam = `sam${t}@example.com`;
    const open = (await post(admin.cookie, "/api/team/invites", { emails: sam })).j.team.members.find((m) => m.email === sam);
    const before = (await mails(lee)).length;
    const r = await post(admin.cookie, `/api/team/invites/${row.id}/remind`);
    assert.equal(r.status, 200, JSON.stringify(r.j));
    const m = (await mails(lee)).pop();
    assert.equal((await mails(lee)).length, before + 1);
    assert.match(m.subject, /reminder from Dana Whitfield/i);
    assert.ok(m.links.some((l) => l.endsWith(`/app/shoot/${joined.j.shootId}`)), JSON.stringify(m.links));
    assert.match(m.text, /Upload a few recent photos/);
    // (Owner, 17 Dec: like our other reminders, a stop link and one a day.)
    assert.match(m.text, /Don't want reminders like this\? Turn them off: \S+\/unsubscribe\?token=/);
    assert.ok(m.links.some((l) => l.includes("/unsubscribe?token=")), JSON.stringify(m.links));
    const twice = await post(admin.cookie, `/api/team/invites/${row.id}/remind`);
    assert.equal(twice.status, 429, "not twice a day");
    assert.equal(twice.j.code, "reminded_today");
    assert.ok(twice.j.error.includes(lee) && /last 24 hours/.test(twice.j.error), twice.j.error);
    const ago = (h) => updateJSON(`teams/${team.id}.json`, (tj) => ({ ...tj, invites: { ...tj.invites, [row.id]: { ...tj.invites[row.id], remindedAt: new Date(Date.now() - h * 3600e3).toISOString() } } }));
    await ago(23);
    assert.equal((await post(admin.cookie, `/api/team/invites/${row.id}/remind`)).status, 429, "23 hours later: still today's");
    await ago(25);
    assert.equal((await post(admin.cookie, `/api/team/invites/${row.id}/remind`)).status, 200, "the next day");
    assert.equal((await post(admin.cookie, `/api/team/invites/${mine.id}/remind`)).status, 404, "not the admin's own row");
    assert.equal((await post(admin.cookie, `/api/team/invites/${open.id}/remind`)).status, 404, "an open invitation is resent, not reminded");
    assert.equal((await post(member.cookie, `/api/team/invites/${row.id}/remind`)).status, 404, "only the admin");
    await users.update(member.user.id, (u) => void (u.remindersOff = true));
    await updateJSON(`teams/${team.id}.json`, (tj) => ({ ...tj, invites: { ...tj.invites, [row.id]: { ...tj.invites[row.id], remindedAt: null } } }));
    const off = await post(admin.cookie, `/api/team/invites/${row.id}/remind`);
    assert.equal(off.status, 409);
    assert.match(off.j.error, /turned off reminder emails/);
    await users.update(member.user.id, (u) => void delete u.remindersOff);
    pass("Remind: a joined person who hasn't developed gets a nudge to their shoot, with a stop link; once a day, not the admin's own row or an open invitation");
  }

  // An ended link: 404 with words that say why links end.
  {
    const gone = `gone${t}@example.com`;
    const r = (await post(admin.cookie, "/api/team/invites", { emails: gone })).j;
    const row = r.team.members.find((m) => m.email === gone);
    await call(admin.cookie, "DELETE", `/api/team/invites/${row.id}`);
    const j = await get(null, `/api/join/${tokenOf(r.results[0].link)}`);
    assert.equal(j.status, 404);
    assert.match(j.j.error, /cancelled, or it expired: invitations work for 90 days/);
    pass("a cancelled invitation's link answers 404 and says why links end");
  }

  // The join page, signed out, for an invitation already accepted: sign in.
  {
    const ctx = await browser.newContext({ ...devices["Pixel 7"], deviceScaleFactor: 1 });
    await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    const page = await ctx.newPage();
    await page.goto(`${BASE}/join/${tokenOf(sent.link)}`);
    await page.locator("h1").filter({ hasText: "You've already joined." }).waitFor();
    assert.equal(await page.locator(".lede").filter({ hasText: "Upload a few recent photos" }).count(), 0, "no upload pitch");
    const href = await page.locator('#main a[href^="/signin?next"]').getAttribute("href");
    assert.match(href, /next=%2Fjoin/);
    assert.match(await page.locator(".lede").innerText(), /Sign in with the account you joined with/);
    await page.click('#main a[href^="/signin?next"]');
    await page.fill("#password", "password123");
    await page.fill("#email", lee);
    await page.click("#submit");
    await page.waitForURL(new RegExp(`/app/shoot/${joined.j.shootId}`));
    pass("join page: an invitation already accepted, opened signed out, offers sign-in and opens the shoot");
    await ctx.close();
  }

  // Sign-up from an invitation names the team, keeps the address, and the
  // invitation is accepted on the way back, with the looks as pictures.
  {
    const kim = `kim${t}@example.com`;
    const inv = (await post(admin.cookie, "/api/team/invites", { emails: kim })).j.results[0];
    const ctx = await browser.newContext({ ...devices["Pixel 7"], deviceScaleFactor: 1 });
    await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    const page = await ctx.newPage();
    await page.goto(`${BASE}/join/${tokenOf(inv.link)}`);
    await page.locator("#main .join-look-cards img").first().waitFor();
    assert.equal(await page.locator("#main .join-look-cards li").count(), 2, "the team's two looks as pictures");
    await page.click('#main a[href^="/signup?next"]');
    await page.locator("h1").filter({ hasText: "Create your account to join Acme Robotics" }).waitFor();
    assert.equal(await page.inputValue("#email"), kim);
    assert.equal(await page.locator("#email").getAttribute("readonly"), "");
    await page.fill("#name", "Kim Lane");
    await page.fill("#password", "password123");
    await page.click("#submit");
    await page.waitForURL(/\/app\/shoot\/sht_/, { timeout: 15000 });
    const team = (await get(admin.cookie, "/api/team")).j.team;
    assert.equal(team.members.find((m) => m.email === kim)?.status, "joined");
    pass("sign-up from an invitation: names the team, keeps the invited address, and joins on the way back");

    // That member's dashboard leads with the team shoot.
    await page.goto(`${BASE}/app`);
    await page.locator("[data-team-waiting]").waitFor();
    assert.match(await page.locator("[data-team-waiting]").innerText(), /Your Acme Robotics headshot is waiting[\s\S]*Add your photos/);
    assert.ok(await page.locator("[data-plan-banner]").isHidden(), "not twice with the plan banner");
    assert.ok(await page.locator(".page-head > .btn").evaluate((b) => b.classList.contains("btn-ghost")), "New shoot steps back for a member");
    pass("a team member's dashboard leads with their team shoot");
    await ctx.close();
  }

  // The team page: looks as pictures, People ordered with a summary, Remind,
  // Invite again on an expired row, the admin's own row as "You".
  {
    // An invitation past its 90 days lapses when the page is read.
    const old = `old${t}@example.com`;
    const r = (await post(admin.cookie, "/api/team/invites", { emails: old })).j;
    const row = r.team.members.find((m) => m.email === old);
    await updateJSON(`teams/${r.team.id}.json`, (tj) => ({ ...tj, invites: { ...tj.invites, [row.id]: { ...tj.invites[row.id], invitedAt: new Date(Date.now() - 91 * 24 * 3600 * 1000).toISOString() } } }));
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    await ctx.addCookies([{ name: "ahg_session", value: admin.cookie.split("=").slice(1).join("="), url: BASE }]);
    const page = await ctx.newPage();
    // While the team loads, the page shows a placeholder announced as busy (H1225-7).
    await page.goto(`${BASE}/app`);
    await page.locator("main h1").waitFor();
    let release;
    const held = new Promise((r) => (release = r));
    await page.route(/\/api\/team$/, async (route) => (await held, route.continue().catch(() => {})), { times: 1 });
    await page.evaluate(() => { const a = document.createElement("a"); a.href = "/app/team"; a.dataset.link = ""; document.body.appendChild(a); a.click(); });
    await page.locator('.loading-page[aria-busy="true"][aria-label="Loading your team"]').waitFor();
    assert.match(await page.locator('.loading-page[aria-label="Loading your team"]').textContent(), /Team headshots/);
    release();
    await page.locator(".team-members").waitFor();
    // A direct load leaves focus alone, as on every other page (QA 28 Dec).
    await page.reload();
    await page.locator(".team-members").waitFor();
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), "BODY", "the team page doesn't take focus on a direct load");
    const order = await page.locator(".team-member b").allInnerTexts();
    assert.equal(order.at(-1), old, `ended last: ${order}`);
    assert.match(await page.locator("#teamSummary").innerText(), /0 of \d+ ready · \d+ waiting to accept/);
    assert.ok(order.includes("You"), "the admin's own row");
    assert.equal(await page.locator(".team-member").filter({ hasText: "Lee Park" }).locator("[data-remind]").count(), 1);
    assert.equal(await page.locator(".team-member").filter({ hasText: "You" }).locator("[data-remind]").count(), 0);
    assert.match(await page.locator(".team-me").innerText(), /You're on the team too/);
    const again = page.locator(`[data-reinvite="${old}"]`);
    await again.click();
    await page.locator(".toast").filter({ hasText: "Invitation sent to" }).waitFor();
    assert.equal(await page.locator(`[data-reinvite="${old}"]`).count(), 0, "gone once invited again");
    // Looks as pictures, and the picture follows the choice.
    await page.click("#editTeam");
    await page.locator(".team-look-img").first().waitFor();
    assert.equal(await page.locator(".team-look-img").count(), 2);
    const src = await page.locator('[data-preview="0"]').getAttribute("src");
    await page.selectOption("#bd-0", "glass-office");
    assert.notEqual(await page.locator('[data-preview="0"]').getAttribute("src"), src, "the picture follows the backdrop");
    pass("team page: looks as pictures, People ordered with a summary, Remind, Invite again on an expired row, the admin as You");
    // Keyboard focus is kept through the settings (H8-04).
    const focused = () => page.evaluate(() => { const a = document.activeElement; return a ? a.tagName + (a.id ? "#" + a.id : "") + [...a.attributes].filter((x) => x.name.startsWith("data-")).map((x) => `[${x.name}=${x.value}]`).join("") : ""; });
    await page.focus('#looks [data-remove="1"]');
    await page.keyboard.press("Enter");
    assert.match(await focused(), /^SELECT#bd-0/, "removing the last look moves focus to the remaining look");
    await page.focus("#addLook");
    await page.keyboard.press("Enter");
    assert.equal(await focused(), "SELECT#bd-1[data-i=1][data-k=backdrop]", "a new look's backdrop takes focus");
    await page.focus("#cancelSetup");
    await page.keyboard.press("Enter");
    await page.locator(".team-members").waitFor();
    await page.waitForTimeout(100);
    assert.match(await focused(), /^H1/, "after Cancel, focus is on the team heading");
    pass("team page: removing or adding a look and Cancel keep keyboard focus on the page");
    await ctx.close();
  }

  // A finished team shoot says which headshot the admin sees.
  {
    const sid = joined.j.shootId;
    for (let i = 0; i < 3; i++) {
      const photo = "data:image/jpeg;base64," + (await sharp(Buffer.from(portraitSVG(`tp${i}`, { outfit: "white-shirt" }))).resize(900, 1125).jpeg().toBuffer()).toString("base64");
      assert.equal((await post(member.cookie, `/api/shoots/${sid}/selfies`, { photo })).status, 201);
    }
    assert.equal((await post(member.cookie, `/api/shoots/${sid}/check`)).status, 200);
    const dev = await post(member.cookie, `/api/shoots/${sid}/generate`, { looks: LOOKS });
    assert.equal(dev.status, 202, JSON.stringify(dev.j));
    let st;
    for (let i = 0; i < 120; i++) {
      st = (await get(member.cookie, `/api/shoots/${sid}`)).j.shoot.status;
      if (!["generating", "reviewing"].includes(st)) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    assert.equal(st, "done");
    const ctx = await browser.newContext({ ...devices["Pixel 7"], deviceScaleFactor: 1 });
    await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    await ctx.addCookies([{ name: "ahg_session", value: member.cookie.split("=").slice(1).join("="), url: BASE }]);
    const page = await ctx.newPage();
    await page.goto(`${BASE}/app/shoot/${sid}`);
    await page.locator("#teamPickNote").waitFor();
    assert.match(await page.locator("#teamPickNote").innerText(), /This is the headshot Dana Whitfield sees for Acme Robotics\. To change it, choose Make this my pick on another\./);
    pass("a finished team shoot says which headshot the admin sees");
    await ctx.close();
  }

  // QA 14 Dec: the admin's own team shoot developed, then deleted: Include me
  // says the seat was used (it sent them to a missing shoot), and the team
  // page says so instead of offering it; no Open link on a row with no shoot.
  {
    const own = await person("Uma Usedit");
    await buy(own.cookie, "starter");
    await post(own.cookie, "/api/team", { name: "Used", looks: LOOKS.slice(0, 1) });
    const sid = (await post(own.cookie, "/api/team/me")).j.shootId;
    // (Developed: a frame recorded on the shoot is what makes the seat spent.)
    await updateJSON(`shoots/${sid}.json`, (m) => ({ ...m, status: "done", shots: [{ id: "shot_x", status: "done" }] }));
    assert.equal((await call(own.cookie, "DELETE", `/api/shoots/${sid}`)).status, 200);
    const again = await post(own.cookie, "/api/team/me");
    assert.equal(again.status, 409, JSON.stringify(again.j));
    assert.equal(again.j.code, "self_used");
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    await ctx.addCookies([{ name: "ahg_session", value: own.cookie.split("=").slice(1).join("="), url: BASE }]);
    const page = await ctx.newPage();
    await page.goto(`${BASE}/app/team`);
    await page.locator(".team-me").waitFor();
    assert.match(await page.locator(".team-me").innerText(), /You've used your team shoot/);
    assert.equal(await page.locator("#includeMe").count(), 0);
    assert.equal(await page.locator('.team-member a[href="/app/shoot/"]').count(), 0, "no Open link to nowhere");
    pass("Include me after the admin's own developed team shoot was deleted: says the seat was used, no link to a missing shoot");
    await ctx.close();
  }

  // QA 14 Dec: a set that failed the photo check isn't "one step left".
  {
    const sid = joined.j.shootId;
    const kim = (await get(admin.cookie, "/api/team")).j.team.members.find((m) => m.email.startsWith("kim"));
    const kimUser = await users.byEmail(kim.email);
    const kimCookie = cookieFor(kimUser);
    const kimShoot = (await get(kimCookie, "/api/shoots")).j.shoots.find((x) => x.team);
    await updateJSON(`shoots/${kimShoot.id}.json`, (m) => ({ ...m, status: "checked", selfies: [{ file: `${kimShoot.id}/s1.jpg` }], check: { overall_score: 40, verdict: "retake", photos: [] } }));
    const ctx = await browser.newContext({ ...devices["Pixel 7"], deviceScaleFactor: 1 });
    await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    await ctx.addCookies([{ name: "ahg_session", value: kimCookie.split("=").slice(1).join("="), url: BASE }]);
    const page = await ctx.newPage();
    await page.goto(`${BASE}/app`);
    await page.locator("[data-team-waiting]").waitFor();
    const text = await page.locator("[data-team-waiting]").innerText();
    assert.doesNotMatch(text, /one step left|Develop my headshots/, text);
    assert.match(text, /Continue my headshot/);
    await ctx.close();
    const row = kim;
    await updateJSON(`teams/${(await get(admin.cookie, "/api/team")).j.team.id}.json`, (tj) => ({ ...tj, invites: { ...tj.invites, [row.id]: { ...tj.invites[row.id], remindedAt: null } } }));
    assert.equal((await post(admin.cookie, `/api/team/invites/${row.id}/remind`)).status, 200);
    const m = (await mails(kim.email)).pop();
    assert.doesNotMatch(m.text, /press Develop/);
    assert.ok(sid);
    pass("a team shoot whose photos failed the check: the banner and the reminder don't say 'press Develop'");
  }

  // QA 14 Dec: an admin who deletes their account with their own team shoot
  // undeveloped: that shoot counts as unspent (it was counted as spent, so a
  // later refund could mark a colleague's paid seat unpaid instead).
  {
    const gone = await person("Gil Gone");
    await buy(gone.cookie, "starter");
    await post(gone.cookie, "/api/team", { name: "Gone", looks: LOOKS.slice(0, 1) });
    await post(gone.cookie, "/api/team/me");
    for (const name of ["ann", "bo"]) {
      const addr = `${name}${t}@example.com`;
      const inv = (await post(gone.cookie, "/api/team/invites", { emails: addr })).j.results[0];
      const who = await person(name, { email: addr });
      assert.equal((await post(who.cookie, `/api/join/${tokenOf(inv.link)}`)).status, 200);
    }
    assert.equal((await post(gone.cookie, "/api/account/delete", { password: "password123" })).status, 200);
    const rec = await getJSON(`teams/gone/${gone.user.id}.json`);
    assert.ok(rec, "the closed team's seat record");
    assert.equal(Object.values(rec.left).reduce((a, b) => a + b, 0), 1, JSON.stringify(rec.left));
    pass("an admin deleting their account with their own team shoot undeveloped: it counts as unspent");
  }

  // QA 14 Dec: the funnel's net revenue for a period holding only a refund of
  // an older sale reads "−$14.50", not "$-14.50".
  {
    const owner = await person("Owen Owner", { email: "owner-teampages@example.com" });
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    await ctx.addCookies([{ name: "ahg_session", value: owner.cookie.split("=").slice(1).join("="), url: BASE }]);
    const page = await ctx.newPage();
    const zero = { signup: 0, verified: 0, checked: 0, developed: 0, buyer: 0, purchases: 0, revenue: 0, refunded: 1, refunds: 1450 };
    await page.route("**/api/owner/funnel*", (route) => route.fulfill({ json: { days: 7, rows: [{ date: "2026-12-14", ...zero }], totals: zero } }));
    await page.goto(`${BASE}/app/funnel`);
    await page.locator(".funnel-sum").first().waitFor();
    const sum = (await page.locator(".funnel-sum").first().innerText()).replace(/\s+/g, " ");
    assert.doesNotMatch(sum, /\$-/, sum);
    assert.match(sum, /−\$14\.50 net revenue/, sum);
    pass("the funnel's net revenue for a refund-only period reads −$14.50");
    await ctx.close();
  }

  // QA 16 Dec: a seat a refund left unpaid isn't offered "Develop" on the
  // dashboard (develop answers team_unpaid), for a member or the admin's own.
  {
    const rae = await person("Rae Refund");
    await buy(rae.cookie, "starter");
    await post(rae.cookie, "/api/team", { name: "Refundco", looks: LOOKS.slice(0, 1) });
    const addr = `m1${t}@example.com`;
    const inv = (await post(rae.cookie, "/api/team/invites", { emails: addr })).j.results[0];
    const m1 = await person("Mo One", { email: addr });
    const sid = (await post(m1.cookie, `/api/join/${tokenOf(inv.link)}`)).j.shootId;
    const mine = (await post(rae.cookie, "/api/team/me")).j.shootId;
    for (const x of [sid, mine]) await updateJSON(`shoots/${x}.json`, (m) => ({ ...m, status: "checked", selfies: [{ file: `${x}/s1.jpg` }], check: { overall_score: 90, verdict: "keeper", photos: [] } }));
    const team = await getJSON(`teams/${(await get(rae.cookie, "/api/team")).j.team.id}.json`);
    const paidBy = Object.values(team.invites).find((i) => i.paidBy)?.paidBy;
    assert.ok(paidBy, "seats record their package");
    await users.update(rae.user.id, (u) => void Object.assign(u, { creditsOwed: 2, refunds: [...(u.refunds || []), { sessionId: paidBy, owedAdded: 2, creditsTaken: 1 }] }));
    assert.equal((await get(m1.cookie, "/api/shoots")).j.shoots.find((x) => x.id === sid).teamUnpaid, "member");
    assert.equal((await get(rae.cookie, "/api/shoots")).j.shoots.find((x) => x.id === mine).teamUnpaid, "own");
    const ctx = await browser.newContext({ ...devices["Pixel 7"], deviceScaleFactor: 1 });
    await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    await ctx.addCookies([{ name: "ahg_session", value: m1.cookie.split("=").slice(1).join("="), url: BASE }]);
    const page = await ctx.newPage();
    await page.goto(`${BASE}/app`);
    await page.locator("[data-team-waiting]").waitFor();
    const text = await page.locator("[data-team-waiting]").innerText();
    assert.doesNotMatch(text, /one step left|Develop my headshots/, text);
    assert.match(text, /isn't paid for right now/);
    await ctx.close();
    pass("a team seat a refund left unpaid: the dashboard doesn't offer Develop (member and admin's own)");
  }

  // QA 16 Dec: one person, one seat per team, also after they change their
  // email; and "Invite again" only where the server would accept it.
  {
    const ada = await person("Ada Admin");
    await buy(ada.cookie, "professional");
    await post(ada.cookie, "/api/team", { name: "Oneseat", looks: LOOKS.slice(0, 1) });
    const oldAddr = `kimold${t}@example.com`;
    const newAddr = `kimnew${t}@example.com`;
    const inv = (await post(ada.cookie, "/api/team/invites", { emails: oldAddr })).j.results[0];
    const kim = await person("Kim Lo", { email: oldAddr });
    assert.equal((await post(kim.cookie, `/api/join/${tokenOf(inv.link)}`)).status, 200);
    assert.equal((await post(kim.cookie, "/api/account/email", { email: newAddr, password: "password123" })).status, 200);
    const code = (await mails(newAddr)).pop().subject.match(/^(\d{6})/)[1];
    assert.equal((await post(kim.cookie, "/api/account/email/confirm", { code })).status, 200);
    assert.ok((await get(ada.cookie, "/api/team")).j.team.members.some((m) => m.email === newAddr && m.status === "joined"), "the row shows the member's address now");
    const before = await credits(ada.cookie);
    const again = (await post(ada.cookie, "/api/team/invites", { emails: newAddr })).j.results[0];
    assert.ok(!again.ok && /already on the team/.test(again.error || ""), JSON.stringify(again));
    assert.equal(await credits(ada.cookie), before, "nothing charged");
    // (An invitation that got through anyway, say sent before the change: accepting is refused.)
    const tid = (await get(ada.cookie, "/api/team")).j.team.id;
    const other = `kimx${t}@example.com`;
    const late = (await post(ada.cookie, "/api/team/invites", { emails: other })).j.results[0];
    await users.update(kim.user.id, (u) => void (u.email = other));
    const r = await post(cookieFor(await users.byId(kim.user.id)), `/api/join/${tokenOf(late.link)}`);
    assert.equal(r.status, 409, JSON.stringify(r.j));
    assert.equal(r.j.code, "invite_dup_member");
    await users.update(kim.user.id, (u) => void (u.email = newAddr));
    pass("one person takes one seat per team, also after changing their email");

    // Invite again: hidden for another Gmail spelling of a live invitation.
    const g1 = `ma.ry${t}@gmail.com`;
    const g2 = `mary${t}@gmail.com`;
    await post(ada.cookie, "/api/team/invites", { emails: g1 });
    const t1 = await getJSON(`teams/${tid}.json`);
    const row = Object.values(t1.invites).find((i) => i.email === g1);
    await updateJSON(`teams/${tid}.json`, (tj) => ({ ...tj, invites: { ...tj.invites, [row.id]: { ...tj.invites[row.id], status: "expired" } } }));
    assert.equal((await post(ada.cookie, "/api/team/invites", { emails: g2 })).j.results[0].ok, true);
    const members = (await get(ada.cookie, "/api/team")).j.team.members;
    assert.ok(!members.find((m) => m.email === g1).reinvitable, "not offered while another spelling is live");
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    await ctx.addCookies([{ name: "ahg_session", value: ada.cookie.split("=").slice(1).join("="), url: BASE }]);
    const page = await ctx.newPage();
    await page.goto(`${BASE}/app/team`);
    await page.locator(".team-admin").waitFor();
    await page.waitForTimeout(300);
    assert.equal(await page.locator(`[data-reinvite="${g1}"]`).count(), 0);
    await ctx.close();
    pass("Invite again isn't offered for an expired spelling of a live invitation");
  }

  // QA 14 Dec (owner, 17 Dec): after a free reshoot of a team shoot, only the
  // shoot whose pick the admin is shown says so.
  {
    const kai = await person("Kai Reshoot");
    const A = id("sht"), B = id("sht"), now = new Date().toISOString();
    const base = { userId: kai.user.id, createdAt: now, updatedAt: now, selfies: [], looks: LOOKS.slice(0, 1), check: null, review: null, error: null };
    await shoots.create({ ...base, id: A, name: "Team", status: "done", team: { id: "team_x", name: "Pickco", ownerId: "usr_nobody", ownerName: "Dana Whitfield" }, shots: [{ id: "a1", status: "done", file: `${A}/a1.jpg` }], reshootId: B });
    await shoots.create({ ...base, id: B, name: "Team · reshoot", status: "done", reshootOf: A, shots: [{ id: "b1", status: "done", file: `${B}/b1.jpg` }] });
    await shoots.saveShot(A, { id: "a1", status: "done", file: `${A}/a1.jpg` });
    await shoots.saveShot(B, { id: "b1", status: "done", file: `${B}/b1.jpg` });
    const pick = async (sid) => (await get(kai.cookie, `/api/shoots/${sid}`)).j.shoot?.teamPick;
    assert.deepEqual(await pick(A), { team: { id: "team_x", name: "Pickco", ownerName: "Dana Whitfield" }, shown: true });
    await shoots.updateMeta(A, (m) => void (m.reshootUsed = B));
    assert.equal((await pick(A)).shown, false, "the first shoot isn't what the admin sees now");
    assert.equal((await pick(B)).shown, true, "the reshoot is");
    // QA 18 Dec: choosing a pick (PATCH) keeps the note's facts in the answer.
    const patched = await call(kai.cookie, "PATCH", `/api/shoots/${B}`, { pickedShotId: "b1" });
    assert.equal(patched.status, 200, JSON.stringify(patched.j));
    assert.equal(patched.j.shoot.teamPick?.shown, true, "a pick doesn't drop the note");
    pass("after a team shoot's free reshoot, only the shoot the admin sees says so");
  }

  // QA 18 Dec: five Remind presses at once send one reminder (once a day).
  {
    const ann = await person("Ann Admin");
    await buy(ann.cookie, "starter");
    await post(ann.cookie, "/api/team", { name: "Onceco", looks: LOOKS.slice(0, 1) });
    const addr = `once${t}@example.com`;
    const inv = (await post(ann.cookie, "/api/team/invites", { emails: addr })).j.results[0];
    const mo = await person("Mo Once", { email: addr });
    assert.equal((await post(mo.cookie, `/api/join/${tokenOf(inv.link)}`)).status, 200);
    const row = (await get(ann.cookie, "/api/team")).j.team.members.find((m) => m.email === addr);
    const before = (await mails(addr)).length;
    const codes = (await Promise.all(Array.from({ length: 5 }, () => post(ann.cookie, `/api/team/invites/${row.id}/remind`)))).map((r) => r.status).sort();
    assert.deepEqual(codes, [200, 429, 429, 429, 429], JSON.stringify(codes));
    assert.equal((await mails(addr)).length, before + 1, "one reminder sent");
    pass("five Remind presses at once send one reminder");
  }

  // Owner, 19 Dec: "Include me" from several tabs with one shoot left opens
  // the same shoot in every tab (the others said "no shoots left").
  {
    const una = await person("Una Tabs");
    await buy(una.cookie, "starter"); // 3 shoots
    await post(una.cookie, "/api/team", { name: "Tabco", looks: LOOKS.slice(0, 1) });
    for (const n of ["x1", "x2"]) assert.ok((await post(una.cookie, "/api/team/invites", { emails: `${n}${t}@example.com` })).j.results[0].ok);
    assert.equal(await credits(una.cookie), 1);
    const tabs = await Promise.all(Array.from({ length: 4 }, () => post(una.cookie, "/api/team/me")));
    assert.deepEqual(tabs.map((r) => r.status), [200, 200, 200, 200], JSON.stringify(tabs.map((r) => r.j.error || r.status)));
    assert.equal(new Set(tabs.map((r) => r.j.shootId)).size, 1, "one shoot");
    assert.equal(await credits(una.cookie), 0, "one charge");
    // QA 21 Dec: other refusals answer at once (no wait for another tab).
    const vic = await person("Vic Owes");
    await buy(vic.cookie, "starter");
    await post(vic.cookie, "/api/team", { name: "Oweco", looks: LOOKS.slice(0, 1) });
    await users.update(vic.user.id, (u) => void (u.creditsOwed = 1));
    const t0 = Date.now();
    const owed = await post(vic.cookie, "/api/team/me");
    assert.equal(owed.j.code, "seats_unpaid", JSON.stringify(owed.j));
    assert.ok(Date.now() - t0 < 1000, `answered in ${Date.now() - t0} ms`);
    pass("Include me from several tabs with one shoot left: every tab opens the same shoot; other refusals answer at once");
  }

  // Owner, 19 Dec: Warm Gray replaces Charcoal in the pickers; looks chosen
  // with Charcoal still work.
  {
    const { BACKDROPS, lookFor } = await import("../../public/js/shared/catalog.js");
    assert.ok(lookFor("charcoal", "navy-suit") && lookFor("warm-gray", "navy-suit"));
    assert.ok(BACKDROPS.find((b) => b.id === "charcoal").retired && !BACKDROPS.find((b) => b.id === "warm-gray").retired);
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    const page = await ctx.newPage();
    await page.goto(`${BASE}/`);
    await page.locator(".step-meta .chip").first().waitFor({ state: "attached" });
    assert.match(await page.locator(".step-meta").allTextContents().then((x) => x.join(" ")), /\b14 backdrops/);
    await ctx.close();
    pass("Warm Gray is offered instead of Charcoal; Charcoal looks still work");
  }

  // A team page with nothing included yet offers "Include me".
  {
    const other = await person("Ola Admin");
    await buy(other.cookie, "starter");
    await post(other.cookie, "/api/team", { name: "Beta", looks: LOOKS.slice(0, 1) });
    const ctx = await browser.newContext({ ...devices["Pixel 7"], deviceScaleFactor: 1 });
    await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    await ctx.addCookies([{ name: "ahg_session", value: other.cookie.split("=").slice(1).join("="), url: BASE }]);
    const page = await ctx.newPage();
    await page.goto(`${BASE}/app/team`);
    await page.locator("#includeMe").click();
    await page.waitForURL(/\/app\/shoot\/sht_/);
    pass("Include me from the team page opens the admin's own team shoot");
    await ctx.close();
  }
} finally {
  await browser.close().catch(() => {});
  server.close();
  mock.kill();
}
console.log(`\n${passed}/${passed} passed`);
process.exit(0);
