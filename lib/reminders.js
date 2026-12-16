// Reminder emails, sent by the daily clean-up cron (lib/cleanup.js). Each
// account gets at most one of each kind, ever:
//
//   develop — photos checked (a photo check ran) but nothing developed yet,
//             1 to 14 days after the shoot was last touched. An account with
//             no shoot to develop with is invited to choose a package.
//   checkout — started a checkout but didn't finish it (and has never
//             bought), 1 to 7 days later.
//   buy     — the free shoot is developed but nothing has been bought, 2 to 21
//             days after it finished.
//
//   start   — a paying customer who hasn't started a shoot of their own,
//             2 to 30 days after buying: one nudge to start it.
//   review  — a paying customer's shoot finished at least 3 days ago and they
//             haven't reviewed us: one request to rate the site (/app/review).
//
// "checkout" and "buy" are both about buying, so an account gets only one of
// them. Each kind is sent at most once, so an account can get up to four
// (develop, checkout or buy, start, review).
//
// Never sent to: unconfirmed addresses, or ones confirmed only through a team
// invitation (except "develop", "start" and "review", which a paying customer
// gets either way: owner's decisions, 13 and 14 Nov), the demo account, owners, anyone who
// has bought already (for "buy"), or anyone who turned reminders off (the
// unsubscribe link in every reminder, or the switch on the account page).
// At most REMINDERS_PER_DAY a day, so they can't use up the email allowance
// that confirmations and password resets need. A reminder is recorded on the
// account before it's sent, so two runs can't send it twice.

import crypto from "node:crypto";
import { list, getJSON, UNCHANGED } from "./storage.js";
import { users, shoots, accountDeleting } from "./store.js";
import { seatPaid } from "./teams.js";
import { planFor } from "./plan.js";
import { PACKAGES } from "../public/js/shared/catalog.js";
import { sendMail, mailEnabled, MAIL_FROM, reminderEmail } from "./mail.js";
import { canReview, paidPurchase, get as getReview } from "./reviews.js";

export const REMINDERS_PER_DAY = Number(process.env.REMINDERS_PER_DAY || 30);
const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOWS = { develop: [1, 14], checkout: [1, 7], buy: [2, 21], start: [2, 30], review: [3, 3650] }; // days since the shoot was last touched

// Unsubscribe links: the account id, signed, so a link only ever turns off
// that one account's reminders.
const secret = () => process.env.SESSION_SECRET || "dev-only-secret";
const sig = (uid) => crypto.createHmac("sha256", secret()).update(`unsubscribe:${uid}`).digest("base64url").slice(0, 32);
export const unsubscribeToken = (uid) => `${uid}.${sig(uid)}`;
export function checkUnsubscribeToken(token) {
  const m = /^(usr_[\w-]+)\.([\w-]{32})$/.exec(String(token || ""));
  if (!m) return null;
  const expected = sig(m[1]);
  return crypto.timingSafeEqual(Buffer.from(m[2]), Buffer.from(expected)) ? m[1] : null;
}

const within = (iso, [from, to], now) => {
  const age = (now - Date.parse(iso || "")) / DAY_MS;
  return age >= from && age <= to;
};

// Which reminder (if any) this account is due, and the shoot it's about.
export async function dueReminder(u, now = Date.now()) {
  if (!u || u.demo || u.remindersOff) return null;
  // An address not confirmed by the person (unconfirmed, or confirmed only
  // through a team invitation) gets only the after-purchase emails, and only
  // when they paid (owner's decisions, 13 and 14 Nov).
  const unconfirmed = u.emailVerified === false || u.emailVerifiedVia === "invite";
  const customer = canReview(u);
  // (Real money: a purchase made with a 100%-off code doesn't let an
  // unconfirmed address, perhaps someone else's, receive these emails.)
  const paidMoney = (u.purchases || []).some(paidPurchase);
  if (unconfirmed && !paidMoney) return null;
  const plan = planFor(u);
  if (plan.tier === "owner") return null;
  if (await accountDeleting(u.id)) return null; // being deleted: nothing to remind about
  const sent = u.reminders || {};

  const metas = (await Promise.all((await list(`idx/${u.id}/`)).map((k) => shoots.getMeta(k.split("/").pop())))).filter(Boolean);
  const isTeam = teamShootIn(metas, u.teamId);
  const developed = metas.some((m) => (m.shots || []).length);

  // Only if they can develop now, or have never had a shoot and only need a
  // package (photos checked before customers paid up front); not, say, after
  // a used free shoot with no credits.
  const needsPackage = !plan.canDevelop && plan.tier === "none" && !plan.started;
  if ((!unconfirmed || paidMoney) && !sent.develop && !developed) {
    const checked = metas.filter((m) => m.status === "checked" && m.check && m.check.verdict !== "retake").sort((a, b) => String(b.updatedAt || b.check.at).localeCompare(String(a.updatedAt || a.check.at)))[0];
    // A team shoot is paid for by the team, whatever the member's own plan.
    // (A team seat a refund left unpaid can't be developed: no "already paid
    // for" nudge; the same rule as the develop button, lib/teams.js seatPaid.)
    const seatUnpaid = !!checked?.team && !(await seatPaid(checked).catch(() => true));
    if (checked && !seatUnpaid && (plan.canDevelop || checked.team || needsPackage) && within(checked.updatedAt || checked.check.at, WINDOWS.develop, now)) return { kind: "develop", shoot: checked, needsPackage: needsPackage && !checked.team };
  }
  // A paying customer who hasn't started a shoot of their own (none past a
  // draft with no photos), 2 to 30 days after their latest purchase.
  // (Not a team admin: their package is for the team's shoots.)
  if (!sent.start && customer && !u.teamId) {
    const own = metas.filter((m) => !isTeam(m) && !m.sample);
    const started = own.some((m) => m.status !== "draft" || (m.selfies || []).length);
    const bought = (u.purchases || []).filter((p) => !p.refunded && p.shoots > 0).map((p) => p.at || "").sort().pop();
    if (!started && bought && plan.canDevelop && within(bought, WINDOWS.start, now)) return { kind: "start" };
  }
  // A paying customer, 3 days after a shoot of their own finished (not a
  // team shoot someone else paid for), who hasn't reviewed us yet.
  if (!sent.review && canReview(u)) {
    const finished = (m) => m.updatedAt || m.createdAt;
    const done = metas.filter((m) => m.status === "done" && !isTeam(m) && !m.sample && (m.shots || []).length).sort((a, b) => String(finished(b)).localeCompare(String(finished(a))))[0];
    if (done && within(finished(done), WINDOWS.review, now) && !(await getReview(u.id))) return { kind: "review", shoot: done };
  }
  if (unconfirmed) return null;
  const sold = sent.buy || sent.checkout || (u.purchases || []).length > 0;
  const pkg = PACKAGES.find((p) => p.id === u.lastCheckout?.packageId);
  if (!sold && pkg && within(u.lastCheckout.at, WINDOWS.checkout, now)) return { kind: "checkout", pkg };
  if (!sold && !(u.credits > 0) && u.usage?.freeShootUsed) {
    const free = metas.find((m) => m.id === u.usage.freeShootUsed);
    if (free?.status === "done" && within(free.updatedAt || free.createdAt, WINDOWS.buy, now)) return { kind: "buy", shoot: free };
  }
  return null;
}

// A team shoot, or a free reshoot of one (it has no team field of its own
// until it takes over the seat: lib/teams.js moveSeat), isn't the member's
// own shoot (27 Nov, D27-6).
// (Not the admin's own "Include me" shoot on their own team: they paid for it.)
const teamShootIn = (metas, ownTeamId = null) => {
  const byId = new Map(metas.map((m) => [m.id, m]));
  return (m) => {
    for (let cur = m, hops = 0; cur && hops < 10; cur = byId.get(cur.reshootOf), hops++) if (cur.team) return !ownTeamId || cur.team.id !== ownTeamId;
    return false;
  };
};

// Why a paying customer who hasn't been asked for a review isn't due one now
// (for the job's log: account ids and reasons only, nothing personal).
export async function reviewSkipReason(u, now = Date.now()) {
  if (!u || !canReview(u) || u.reminders?.review) return null;
  if (u.remindersOff) return "reminders turned off";
  if (planFor(u).tier === "owner") return "owner account";
  if (await accountDeleting(u.id)) return "account being deleted";
  if (await getReview(u.id)) return "already reviewed";
  const metas = (await Promise.all((await list(`idx/${u.id}/`)).map((k) => shoots.getMeta(k.split("/").pop())))).filter(Boolean);
  const own = metas.filter((m) => !teamShootIn(metas, u.teamId)(m) && !m.sample);
  if (!own.length) return "no shoot of their own";
  const done = own.filter((m) => m.status === "done" && (m.shots || []).length);
  if (!done.length) return `no finished shoot (${own.map((m) => m.status).join(", ")})`;
  const newest = done.map((m) => m.updatedAt || m.createdAt).sort().pop();
  const days = (now - Date.parse(newest || "")) / DAY_MS;
  if (!(days >= WINDOWS.review[0])) return `shoot last changed ${days.toFixed(1)} days ago (asked after ${WINDOWS.review[0]})`;
  return "another reminder came first";
}

// Goes through every account (resuming where the last run stopped) and sends
// what's due, up to the day's limit and the time budget.
export async function runReminders({ origin, now = Date.now(), deadline = Date.now() + 60_000, limit = REMINDERS_PER_DAY, state = {} } = {}) {
  const report = { checked: 0, sent: 0, failed: 0, finished: true };
  if (!mailEnabled()) return { ...report, skipped: "email not set up" };
  const ids = (await list("users/id/")).map((k) => k.split("/").pop().replace(/\.json$/, "")).sort();
  const start = state.cursor ? ids.findIndex((id) => id > state.cursor) : 0;
  const order = start > 0 ? [...ids.slice(start), ...ids.slice(0, start)] : ids;
  for (const uid of order) {
    if (report.sent >= limit || Date.now() > deadline) {
      report.finished = false;
      break;
    }
    state.cursor = uid;
    report.checked++;
    try {
      const u = await getJSON(`users/id/${uid}.json`);
      const due = await dueReminder(u, now);
      if (due?.kind !== "review") {
        const why = await reviewSkipReason(u, now).catch(() => null);
        if (why && why !== "already reviewed" && why !== "reminders turned off") console.log("[reminders] review not due", uid, why);
      }
      if (!due) continue;
      // Record it first: if another run got here in between, it wins.
      const stamp = new Date(now).toISOString();
      // Gives the reminder back (only our own claim) so a later run sends it.
      const handBack = () =>
        users.update(uid, (x) => {
          if (x.reminders?.[due.kind] !== stamp) return UNCHANGED;
          delete x.reminders[due.kind];
        }).catch((err) => console.error("[reminders] hand-back failed: recorded as sent but not sent", uid, due.kind, err.message));
      let claimed = false;
      try {
        await users.update(uid, (x) => {
          claimed = false; // storage may run this again after a conflicting write
          if (x.reminders?.[due.kind] || x.remindersOff) return UNCHANGED;
          x.reminders = { ...x.reminders, [due.kind]: stamp };
          claimed = true;
        });
      } catch (err) {
        if (err.status === 410) throw err; // account being deleted
        // The write may have landed though the call failed (a storage
        // time-out): look again. Ours there means it's claimed, so send it;
        // if we can't tell, give it back rather than leave it unsent for good.
        const again = await getJSON(`users/id/${uid}.json`).catch(() => undefined);
        claimed = again?.reminders?.[due.kind] === stamp;
        if (!claimed && again === undefined) await handBack();
        if (!claimed) throw err;
        console.log("[reminders] claim reported an error but landed; sending", uid, due.kind, err.message);
      }
      if (!claimed) continue;
      const unsubscribe = `${origin}/unsubscribe?token=${unsubscribeToken(uid)}`;
      const oneClick = `${origin}/api/unsubscribe?token=${unsubscribeToken(uid)}`;
      // (Through sign-in: they have an account, and a signed-out visit to a
      // buy page would otherwise offer to create one.)
      const link = due.kind === "checkout" ? `${origin}/signin?next=${encodeURIComponent(`/app/buy/${due.pkg.id}`)}` : due.kind === "review" ? `${origin}/app/review` : due.kind === "start" ? `${origin}/app/new` : `${origin}/app/shoot/${due.shoot.id}`;
      const { subject, text, html } = reminderEmail({ kind: due.kind, name: u.name, link, pricing: `${origin}/#pricing`, unsubscribe, pkg: due.pkg, preview: due.kind === "buy" && !!due.shoot?.preview, needsPackage: !!due.needsPackage, team: due.kind === "develop" && !!due.shoot?.team });
      try {
        await sendMail({
          from: { name: "Keeper Headshots", address: MAIL_FROM },
          to: u.email,
          subject,
          text,
          html,
          // One-click unsubscribe (RFC 8058), which Gmail and Yahoo expect.
          headers: { "List-Unsubscribe": `<${oneClick}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
        });
        report.sent++;
        console.log("[reminders] sent", due.kind, uid);
      } catch (err) {
        report.failed++;
        // Refused by the mail provider: give the reminder back so tomorrow's
        // run can try again. Otherwise (no answer in time) it may have gone
        // out, so it stays recorded rather than risk sending it twice.
        if (err.refused) {
          await handBack();
          console.error("[reminders] send failed", uid, err.message);
        } else console.error("[reminders] send unconfirmed, kept as sent", uid, due.kind, err.message);
      }
    } catch (err) {
      report.failed++;
      console.error("[reminders]", uid, err.message);
    }
  }
  if (report.finished) state.cursor = null;
  return report;
}
