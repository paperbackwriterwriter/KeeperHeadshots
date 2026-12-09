// DEV/QA ONLY — reminder emails (lib/reminders.js): who is due which
// reminder, that each is sent once with a one-click unsubscribe, and that the
// unsubscribe link and the account-page switch turn them off.
// The first half runs in-process against a throwaway store; the second half
// needs a local server wired to scripts/dev/mock-ai.js (as in ci.sh):
//   node scripts/dev/reminder-tests.js
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const B = process.env.BASE || "http://localhost:3100", M = process.env.MOCK || "http://localhost:4010";
const SERVER_SECRET = process.env.SERVER_SESSION_SECRET || "ci-session-secret-ci-session-secret";
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "kh-reminders-"));
process.env.SESSION_SECRET = SERVER_SECRET; // so tokens made here work against the server
process.env.RESEND_API_KEY = "re_test";
process.env.RESEND_BASE_URL = M;
process.env.OWNER_EMAILS = "boss@example.com";
delete process.env.BLOB_READ_WRITE_TOKEN;
delete process.env.BLOB_STORE_ID;
delete process.env.SMTP_PASS;
const storage = await import("../../lib/storage.js");
const { users, shoots } = await import("../../lib/store.js");
const { dueReminder, runReminders, unsubscribeToken, checkUnsubscribeToken } = await import("../../lib/reminders.js");

const results = [];
const ok = (name, cond, extra = "") => (results.push(!!cond), console.log(cond ? "PASS" : "FAIL", name, extra));
const DAY = 24 * 60 * 60 * 1000;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
const t = Date.now();
const mails = () => fetch(`${M}/mock-mail`).then((r) => r.json());
const mailsTo = async (email) => (await mails()).filter((m) => m.to.includes(email));

let n = 0;
async function person(tag, extra = {}) {
  const u = { id: `usr_rem${t}${n++}`, name: tag, email: `${tag}${t}@x.com`, createdAt: ago(30), emailVerified: true, usage: {}, credits: 0, ...extra };
  await users.create(u);
  return u;
}
async function shoot(u, { days, status = "checked", developed = false, check = true }) {
  const sid = `sht_rem${t}${n++}`;
  await shoots.create({ id: sid, userId: u.id, name: sid, status, createdAt: ago(days), selfies: [], shots: developed ? [{ id: "shot_a" }] : [], ...(check ? { check: { at: ago(days), ok: true } } : {}) });
  await storage.putJSON(`shoots/${sid}.json`, { ...(await shoots.getMeta(sid)), updatedAt: ago(days) });
  return sid;
}
const fresh = (u) => users.byId(u.id);

// 1. Who is due what.
const dev = await person("dev");
const devShoot = await shoot(dev, { days: 3 });
const buyer = await person("buyer");
const freeShoot = await shoot(buyer, { days: 5, status: "done", developed: true });
await users.update(buyer.id, (u) => void (u.usage = { freeShootUsed: freeShoot }));
{
  ok("checked but not developed → develop reminder", (await dueReminder(await fresh(dev)))?.kind === "develop");
  const retake = await person("retake");
  const retakeShoot = await shoot(retake, { days: 3 });
  await storage.putJSON(`shoots/${retakeShoot}.json`, { ...(await shoots.getMeta(retakeShoot)), check: { at: ago(3), ok: false, verdict: "retake" }, updatedAt: ago(3) });
  ok("photos that need a retake get no 'ready to develop' nudge", !(await dueReminder(await fresh(retake))));
  ok("free shoot done, nothing bought → buy reminder", (await dueReminder(await fresh(buyer)))?.kind === "buy");
  // Customers pay up front (lib/plan.js, without the FREE_SHOOT_OFFERED=1
  // that ci.sh sets): photos checked with nothing to develop them with get
  // the develop reminder as "choose a package"; a used free shoot doesn't.
  {
    const was = process.env.FREE_SHOOT_OFFERED;
    process.env.FREE_SHOOT_OFFERED = "0";
    const due = await dueReminder(await fresh(dev));
    ok("pay-first: checked, never bought → develop reminder to choose a package", due?.kind === "develop" && due.needsPackage === true, JSON.stringify(due));
    const used = await person("usedfree", { usage: { freeShootUsed: "sht_gone" } });
    await shoot(used, { days: 3 });
    ok("pay-first: but not after a used free shoot", !(await dueReminder(await fresh(used))));
    // A team member's checked team shoot is paid for by the team: the plain
    // develop reminder, not "choose a package".
    const member = await person("member");
    const teamShoot = await shoot(member, { days: 3 });
    await storage.putJSON(`shoots/${teamShoot}.json`, { ...(await shoots.getMeta(teamShoot)), team: "team_x", updatedAt: ago(3) });
    const mDue = await dueReminder(await fresh(member));
    ok("pay-first: a team member's checked team shoot → develop reminder, no package needed", mDue?.kind === "develop" && mDue.needsPackage === false, JSON.stringify(mDue));
    // …but not once a refund has left that seat unpaid (developing is refused).
    const unpaid = await person("unpaidseat");
    const unpaidShoot = await shoot(unpaid, { days: 3 });
    await storage.putJSON(`shoots/${unpaidShoot}.json`, { ...(await shoots.getMeta(unpaidShoot)), team: { id: "team_x", unpaid: true }, updatedAt: ago(3) });
    ok("no develop reminder for a team shoot a refund left unpaid", !(await dueReminder(await fresh(unpaid))));
    // …nor when the admin's package that paid for the seat was refunded (the
    // admin still has the account; no flag is set, the debt makes it unpaid).
    const adminR = await person("seatadmin", { creditsOwed: 1, purchases: [{ sessionId: "cs_paid_seat", shoots: 3, at: ago(9), refunded: true }], refunds: [{ sessionId: "cs_paid_seat", creditsTaken: 0, owedAdded: 1, at: ago(1) }] });
    const owedSeat = await person("owedseat");
    const owedShoot = await shoot(owedSeat, { days: 3 });
    await storage.putJSON(`shoots/${owedShoot}.json`, { ...(await shoots.getMeta(owedShoot)), team: { id: "team_y", ownerId: adminR.id, paidBy: "cs_paid_seat" }, updatedAt: ago(3) });
    ok("no develop reminder for a seat whose package was refunded (the admin owes it)", !(await dueReminder(await fresh(owedSeat))));
    const paidSeat = await person("paidseat");
    const paidShoot = await shoot(paidSeat, { days: 3 });
    await storage.putJSON(`shoots/${paidShoot}.json`, { ...(await shoots.getMeta(paidShoot)), team: { id: "team_y", ownerId: adminR.id, paidBy: "cs_other" }, updatedAt: ago(3) });
    ok("…while a seat paid by another package still gets it", (await dueReminder(await fresh(paidSeat)))?.kind === "develop");
    await users.update(paidSeat.id, (u) => void (u.remindersOff = ago(0))); // keeps the run counts in section 3
    // An account being deleted gets no reminder at all.
    const leaving = await person("leaving", { lastCheckout: { packageId: "professional", at: ago(2) } });
    await storage.putJSON(`cancelled/users/${leaving.id}.json`, { at: ago(0) });
    ok("no reminder for an account being deleted", !(await dueReminder(await fresh(leaving))));
    await users.update(member.id, (u) => void (u.remindersOff = ago(0))); // keeps the run counts in section 3
    // Another address for a mailbox whose free shoot was used is a new
    // customer now, not a returning one.
    const { freeClaimKey } = await import("../../lib/store.js");
    await storage.putJSON(freeClaimKey(`jo.claim${t}@gmail.com`), { userId: "usr_old", shootId: "sht_old" });
    const variant = await person("variant", { email: `joclaim${t}+new@gmail.com`, usage: {} });
    const vu = await fresh(variant);
    ok("pay-first: a sign-up on another form of a used address doesn't inherit the old free shoot", !vu.usage?.freeShootUsed, JSON.stringify(vu.usage));
    if (was === undefined) delete process.env.FREE_SHOOT_OFFERED;
    else process.env.FREE_SHOOT_OFFERED = was;
  }

  const tooSoon = await person("soon");
  await shoot(tooSoon, { days: 0.2 });
  ok("not within a day of the check", !(await dueReminder(await fresh(tooSoon))));
  const tooLate = await person("late");
  await shoot(tooLate, { days: 20 });
  ok("not after two weeks", !(await dueReminder(await fresh(tooLate))));
  const unchecked = await person("unchecked");
  await shoot(unchecked, { days: 3, status: "draft", check: false });
  ok("no reminder before a photo check", !(await dueReminder(await fresh(unchecked))));
  const developed = await person("developed");
  await shoot(developed, { days: 3 });
  await shoot(developed, { days: 4, status: "done", developed: true });
  ok("no develop reminder once something is developed", !(await dueReminder(await fresh(developed))));

  const paid = await person("paid", { purchases: [{ id: "cs_1" }] });
  const ps = await shoot(paid, { days: 5, status: "done", developed: true });
  await users.update(paid.id, (u) => void (u.usage = { freeShootUsed: ps }));
  ok("no buy reminder after a purchase (a customer is asked for a review instead: review-tests.js)", (await dueReminder(await fresh(paid)))?.kind === "review");
  await users.update(paid.id, (u) => void (u.reminders = { ...u.reminders, review: ago(1) })); // already asked, so the counts below stay about the others
  ok("…and nothing more once that was sent", !(await dueReminder(await fresh(paid))));
  const credited = await person("credited", { credits: 2 });
  const cs = await shoot(credited, { days: 5, status: "done", developed: true });
  await users.update(credited.id, (u) => void (u.usage = { freeShootUsed: cs }));
  ok("no buy reminder with shoots left", !(await dueReminder(await fresh(credited))));

  const cant = await person("cant", { usage: { freeShootUsed: "sht_gone" } });
  await shoot(cant, { days: 3 });
  ok("no develop reminder for someone who can't develop now", !(await dueReminder(await fresh(cant))));
  const invited = await person("invited", { emailVerifiedVia: "invite" });
  await shoot(invited, { days: 3 });
  ok("never to an address confirmed only by a team invitation", !(await dueReminder(await fresh(invited))));
  const unverified = await person("unverified", { emailVerified: false });
  await shoot(unverified, { days: 3 });
  ok("never to an unconfirmed address", !(await dueReminder(await fresh(unverified))));
  const off = await person("off", { remindersOff: ago(1) });
  await shoot(off, { days: 3 });
  ok("never after reminders are turned off", !(await dueReminder(await fresh(off))));
  const demo = await person("demo", { demo: true });
  await shoot(demo, { days: 3 });
  ok("never to the demo account", !(await dueReminder(await fresh(demo))));
  const owner = { id: `usr_rem${t}${n++}`, name: "boss", email: "boss@example.com", createdAt: ago(30), emailVerified: true, usage: {} };
  await users.create(owner);
  await shoot(owner, { days: 3 });
  ok("never to an owner", !(await dueReminder(await fresh(owner))));
}

// 2. Unsubscribe tokens only work for their own account.
{
  const tok = unsubscribeToken(dev.id);
  ok("a token names its account", checkUnsubscribeToken(tok) === dev.id);
  ok("a changed token is refused", !checkUnsubscribeToken(tok.replace(dev.id, buyer.id)) && !checkUnsubscribeToken(tok.slice(0, -1) + (tok.endsWith("A") ? "B" : "A")) && !checkUnsubscribeToken("nonsense"));
}

// 3. A run sends each due reminder once, with one-click unsubscribe, and
// respects the daily limit.
{
  const before = (await mails()).length;
  const r1 = await runReminders({ origin: "https://example.test", limit: 1, state: {} });
  ok("the daily limit stops the run", r1.sent === 1 && r1.finished === false, JSON.stringify(r1));
  const state = {};
  const r2 = await runReminders({ origin: "https://example.test", state });
  ok("the next run sends the rest", r2.sent === 1 && r2.finished === true && state.cursor === null, JSON.stringify(r2));
  const r3 = await runReminders({ origin: "https://example.test", state });
  ok("nothing is sent twice", r3.sent === 0, JSON.stringify(r3));
  ok("exactly two emails went out", (await mails()).length - before === 2);

  const [dm] = await mailsTo(dev.email);
  ok("develop reminder links to the shoot", dm?.subject.includes("Ready to develop") && dm.links.includes(`https://example.test/app/shoot/${devShoot}`), JSON.stringify(dm));
  const unsub = dm.links.find((l) => l.includes("/unsubscribe?token="));
  ok("it has an unsubscribe link for that account", !!unsub && checkUnsubscribeToken(new URL(unsub).searchParams.get("token")) === dev.id);
  ok("it offers one-click unsubscribe", /^<https:\/\/example\.test\/api\/unsubscribe\?token=/.test(dm.headers?.["List-Unsubscribe"] || "") && dm.headers?.["List-Unsubscribe-Post"] === "List-Unsubscribe=One-Click", JSON.stringify(dm.headers));
  const [bm] = await mailsTo(buyer.email);
  ok("buy reminder links to the packages", bm?.subject === "Try a few more looks?" && bm.links.includes("https://example.test/#pricing"), JSON.stringify(bm));
  ok("each is recorded on the account", !!(await fresh(dev)).reminders?.develop && !!(await fresh(buyer)).reminders?.buy);
}

// 3b. An unfinished checkout gets one reminder that links back to that
// package, and then no "buy" reminder: only one reminder about buying.
{
  const shopper = await person("shopper", { lastCheckout: { packageId: "professional", at: ago(2) } });
  ok("unfinished checkout → checkout reminder", (await dueReminder(await fresh(shopper)))?.kind === "checkout");
  const soon = await person("cosoon", { lastCheckout: { packageId: "starter", at: ago(0.2) } });
  ok("not within a day of the checkout", !(await dueReminder(await fresh(soon))));
  const late = await person("colate", { lastCheckout: { packageId: "starter", at: ago(9) } });
  ok("not after a week", !(await dueReminder(await fresh(late))));
  const bought = await person("cobought", { lastCheckout: { packageId: "starter", at: ago(2) }, purchases: [{ id: "cs_9" }] });
  ok("not once they've bought", !(await dueReminder(await fresh(bought))));
  const junk = await person("cojunk", { lastCheckout: { packageId: "nope", at: ago(2) } });
  ok("not for an unknown package", !(await dueReminder(await fresh(junk))));

  const both = await person("both", { lastCheckout: { packageId: "starter", at: ago(3) } });
  const fs2 = await shoot(both, { days: 5, status: "done", developed: true });
  await users.update(both.id, (u) => void (u.usage = { freeShootUsed: fs2 }));
  ok("checkout comes before buy", (await dueReminder(await fresh(both)))?.kind === "checkout");

  const r = await runReminders({ origin: "https://example.test", state: {} });
  ok("the run sends both checkout reminders", r.sent === 2, JSON.stringify(r));
  const [m] = await mailsTo(shopper.email);
  ok("it names the package and links back to it", m?.subject === "Still deciding on your headshots?" && m.links.includes("https://example.test/signin?next=%2Fapp%2Fbuy%2Fprofessional"), JSON.stringify(m));
  ok("it offers one-click unsubscribe", /\/api\/unsubscribe\?token=/.test(m?.headers?.["List-Unsubscribe"] || ""));
  ok("then no buy reminder too", !(await dueReminder(await fresh(both))), JSON.stringify((await fresh(both)).reminders));
}

// 3c. Storage time-outs and a slow or refusing mail provider: a reminder is
// never lost for good, and never sent twice (G17-1, G17-2).
const fsp = (await import("node:fs/promises")).default;
const realRename = fsp.rename;
// Makes the next (after `skip`) write to this account's record report a
// storage time-out, after landing (land) or without landing.
function writeTimesOut(uid, { land = true, skip = 0 } = {}) {
  const target = path.join("users", "id", `${uid}.json`);
  fsp.rename = async (from, to) => {
    if (!to.endsWith(target) || skip-- > 0) return realRename(from, to);
    fsp.rename = realRename;
    if (land) await realRename(from, to);
    else await fsp.rm(from, { force: true });
    throw new storage.StorageTimeoutError("write", `users/id/${uid}.json`, 20000);
  };
}
const mockSwitch = (what, body) => fetch(`${M}/${what}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
{
  const landed = await person("claimlands");
  await shoot(landed, { days: 3 });
  writeTimesOut(landed.id);
  const r = await runReminders({ origin: "https://example.test", state: {} });
  ok("a claim that lands but reports a time-out still sends the reminder", r.sent === 1 && (await mailsTo(landed.email)).length === 1 && !!(await fresh(landed)).reminders?.develop, JSON.stringify(r));

  const lost = await person("claimlost");
  await shoot(lost, { days: 3 });
  writeTimesOut(lost.id, { land: false });
  const r1 = await runReminders({ origin: "https://example.test", state: {} });
  ok("a claim that times out without landing isn't recorded as sent", r1.sent === 0 && !(await fresh(lost)).reminders?.develop && (await mailsTo(lost.email)).length === 0, JSON.stringify(r1));
  const r2 = await runReminders({ origin: "https://example.test", state: {} });
  ok("…and the next run sends it", r2.sent === 1 && (await mailsTo(lost.email)).length === 1, JSON.stringify(r2));

  const slow = await person("slowmail");
  await shoot(slow, { days: 3 });
  await mockSwitch("mock-mail-slow", { ms: 16000 });
  const s1 = await runReminders({ origin: "https://example.test", state: {} });
  ok("a send the provider accepts but answers after the 15 s abort stays recorded as sent", s1.failed === 1 && !!(await fresh(slow)).reminders?.develop, JSON.stringify(s1));
  const s2 = await runReminders({ origin: "https://example.test", state: {} });
  ok("…so it isn't sent a second time", s2.sent === 0 && (await mailsTo(slow.email)).length === 1, JSON.stringify(s2));

  const refused = await person("refusedmail");
  await shoot(refused, { days: 3 });
  await mockSwitch("mock-mail-refuse", { status: 500 });
  const f1 = await runReminders({ origin: "https://example.test", state: {} });
  ok("a definite refusal (HTTP error) hands the reminder back", f1.failed === 1 && !(await fresh(refused)).reminders?.develop && (await mailsTo(refused.email)).length === 0, JSON.stringify(f1));
  const f2 = await runReminders({ origin: "https://example.test", state: {} });
  ok("…and the next run sends it", f2.sent === 1 && (await mailsTo(refused.email)).length === 1, JSON.stringify(f2));

  const stuck = await person("handbackfails");
  await shoot(stuck, { days: 3 });
  await mockSwitch("mock-mail-refuse", { status: 500 });
  writeTimesOut(stuck.id, { land: false, skip: 1 }); // the claim lands, the hand-back doesn't
  const errors = [];
  const realError = console.error;
  console.error = (...a) => (errors.push(a.join(" ")), realError(...a));
  await runReminders({ origin: "https://example.test", state: {} });
  console.error = realError;
  ok("a failed hand-back is logged as an error naming the account and kind", errors.some((e) => /hand-back failed/.test(e) && e.includes(stuck.id) && e.includes("develop")), JSON.stringify(errors));
  await users.update(stuck.id, (u) => void (u.remindersOff = ago(0))); // keeps later runs about the others
}

// 4. Against the server: the unsubscribe page's call, mail apps' one-click
// POST, and the account-page switch.
{
  const f = await (async () => {
    let cookie = "";
    return async (p, o = {}) => {
      const r = await fetch(B + p, { ...o, headers: { "content-type": "application/json", cookie, ...(o.headers || {}) } });
      const sc = r.headers.get("set-cookie");
      if (sc) cookie = sc.split(";")[0];
      let j = null;
      try { j = await r.json(); } catch {}
      return { status: r.status, j };
    };
  })();
  const email = `switch${t}@x.com`;
  await f("/api/auth/signup", { method: "POST", body: JSON.stringify({ name: "Switch", email, password: "password123" }) });
  const me = async () => (await f("/api/me")).j.user;
  const u = await me();
  ok("reminders start on", u.emailReminders === true);

  const tok = unsubscribeToken(u.id);
  ok("a bad link is refused", (await fetch(`${B}/api/unsubscribe`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: tok.slice(0, -2) + "zz" }) })).status === 400);
  const r = await fetch(`${B}/api/unsubscribe`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: tok }) });
  ok("the unsubscribe page turns them off", r.status === 200 && (await me()).emailReminders === false, String(r.status));

  const on = await f("/api/account/preferences", { method: "POST", body: JSON.stringify({ reminders: true }) });
  ok("the account switch turns them back on", on.status === 200 && on.j.user.emailReminders === true);
  const oneClick = await fetch(`${B}/api/unsubscribe?token=${encodeURIComponent(tok)}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" });
  ok("mail apps' one-click unsubscribe works", oneClick.status === 200 && (await me()).emailReminders === false, String(oneClick.status));
  const again = await fetch(`${B}/api/unsubscribe?token=${encodeURIComponent(tok)}`, { method: "POST" });
  ok("unsubscribing twice is fine", again.status === 200);
  const offAgain = await f("/api/account/preferences", { method: "POST", body: JSON.stringify({ reminders: "maybe" }) });
  ok("the switch needs true or false", offAgain.status === 400);
  ok("the unsubscribe page isn't indexed", /noindex/.test((await (await fetch(`${B}/unsubscribe`)).text()) + ((await fetch(`${B}/unsubscribe`)).headers.get("x-robots-tag") || "")));
}

// The hand-sent discount offer: not to team members, one per inbox, and not
// to an inbox that has already bought under another address.
{
  const { offerRecipients } = await import("../../lib/outreach.js");
  const member = await person("offerteam", { joinedTeam: "team_x" });
  await person("offerbuyer", { email: `offer.buyer${t}@gmail.com`, purchases: [{ sessionId: "cs_x", shoots: 3, at: ago(5) }], credits: 3 });
  const other = await person("offerbuyer2", { email: `offerbuyer${t}+2@gmail.com` });
  const one = await person("offerfresh1", { email: `offer.fresh${t}@gmail.com` });
  const two = await person("offerfresh2", { email: `offerfresh${t}+x@gmail.com` });
  const ids = (await offerRecipients(`OFFER${t}`)).map((u) => u.id);
  ok("the discount offer skips team members", !ids.includes(member.id));
  ok("and an inbox that already bought under another address", !ids.includes(other.id));
  ok("and goes once per inbox", [one.id, two.id].filter((x) => ids.includes(x)).length === 1, JSON.stringify(ids.filter((x) => [one.id, two.id].includes(x))));
  const sentTo = ids.includes(one.id) ? one : two;
  await users.update(sentTo.id, (u) => void (u.offers = { [`OFFER${t}`]: new Date().toISOString() }));
  const later = (await offerRecipients(`OFFER${t}`)).map((u) => u.id);
  ok("and not again to that inbox's other address on a later send", !later.includes(one.id) && !later.includes(two.id));
  const going = await person("offergoing", { email: `offer.going${t}@x.com` });
  await storage.putJSON(`cancelled/users/${going.id}.json`, { at: new Date().toISOString() });
  ok("and not to an account being deleted (so the dry run counts what a send reaches)", !(await offerRecipients(`OFFER${t}`)).map((u) => u.id).includes(going.id));
}

// The nightly cron route: a cleanup step whose storage call times out
// doesn't stop the takeovers or the reminders, and the route still answers
// with its report (G17-6).
{
  Object.assign(process.env, { VERCEL: "1", CRON_SECRET: "rem-cron-secret-rem-cron-secret" });
  const { default: app } = await import("../../server.js");
  delete process.env.VERCEL;
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const late = await person("croncheck");
  await shoot(late, { days: 3 });
  const realReaddir = fsp.readdir;
  fsp.readdir = async (dir, ...rest) => {
    if (String(dir).endsWith(`${path.sep}contact`)) throw new storage.StorageTimeoutError("list", "contact/", 20000);
    return realReaddir(dir, ...rest);
  };
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/cron/cleanup`, { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } });
    const report = await res.json().catch(() => null);
    ok("a cleanup step that times out is reported, and the route answers with its report", res.status === 200 && report?.failedSteps?.includes("contact messages") && report.errors >= 1 && !!report.takeovers, `${res.status} ${JSON.stringify(report)}`);
    ok("…and the day's reminders still run", report?.reminders?.sent >= 1 && (await mailsTo(late.email)).length === 1, JSON.stringify(report?.reminders));
  } finally {
    fsp.readdir = realReaddir;
  }
  // Unsubscribing while storage fails is "try again", not "deleted" (9 Dec).
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const who = await person("unsubfail");
    const realUpdate = users.update;
    users.update = async () => {
      throw new storage.StorageTimeoutError("put", "users/id/x.json", 20000);
    };
    let res;
    try {
      res = await fetch(`${base}/api/unsubscribe?token=${unsubscribeToken(who.id)}`, { method: "POST" });
    } finally {
      users.update = realUpdate;
    }
    const body = await res.json().catch(() => ({}));
    ok("an unsubscribe that fails on storage says try again, not deleted", res.status === 503 && /try again/i.test(body.error || "") && !/deleted/i.test(body.error || ""), `${res.status} ${body.error}`);
    const again = await fetch(`${base}/api/unsubscribe?token=${unsubscribeToken(who.id)}`, { method: "POST" });
    ok("…and the retry turns the reminders off", again.status === 200 && !!(await users.byId(who.id)).remindersOff, `${again.status}`);
    const gone = await fetch(`${base}/api/unsubscribe?token=${unsubscribeToken("usr_neverexisted0")}`, { method: "POST" });
    ok("an account that doesn't exist is still 404", gone.status === 404, `${gone.status}`);
  } finally {
    server.close();
  }
}

fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
