// DEV/QA ONLY — refunds and team seats, through the Stripe webhook: refunding
// one package only touches the seats that package paid for, and a refund after
// the admin deleted their account marks that package's seats unpaid. A
// throwaway local store and a stand-in for Stripe's session lookup; no network.
//   node scripts/dev/billing-team-refund-tests.js
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "keeper-billing-team-"));
const sessions = new Map();
const stripeStub = http.createServer((req, res) => {
  res.setHeader("content-type", "application/json");
  const pi = new URL(req.url, "http://x").searchParams.get("payment_intent");
  const one = /^\/v1\/checkout\/sessions\/(cs_\w+)/.exec(req.url);
  if (one && sessions.has(one[1])) return res.end(JSON.stringify(sessions.get(one[1])));
  if (req.url.startsWith("/v1/checkout/sessions")) return res.end(JSON.stringify({ object: "list", data: [...sessions.values()].filter((s) => s.payment_intent.id === pi), has_more: false }));
  res.statusCode = 404;
  res.end("{}");
});
await new Promise((r) => stripeStub.listen(0, "127.0.0.1", r));
for (const key of Object.keys(process.env)) if (/^(BLOB_|BACKUP_|STRIPE_|STORAGE_NAMESPACE$)/.test(key)) delete process.env[key];
Object.assign(process.env, { DATA_DIR: dir, STRIPE_SECRET_KEY: "sk_test_team", STRIPE_WEBHOOK_SECRET: "whsec_team_tests", STRIPE_API_BASE: `http://127.0.0.1:${stripeStub.address().port}` });
const { default: Stripe } = await import("stripe");
const { users, shoots } = await import("../../lib/store.js");
const teams = await import("../../lib/teams.js");
const { getJSON, updateJSON } = await import("../../lib/storage.js");
const { handleWebhook, confirm } = await import("../../lib/billing.js");
const { BACKDROPS, OUTFITS } = await import("../../public/js/shared/catalog.js");

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log("PASS", name); };
let n = 0;
const send = (type, object) => {
  const payload = JSON.stringify({ id: `evt_${++n}`, object: "event", type, data: { object } });
  return handleWebhook(payload, new Stripe("sk_test_team").webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET }));
};
const buy = async (uid, sid, at) => {
  const s = {
    id: sid, object: "checkout.session", payment_status: "paid", status: "complete", amount_total: 2900, currency: "usd",
    client_reference_id: uid, metadata: { userId: uid, packageId: "starter", shoots: "3" }, total_details: {},
    payment_intent: { id: `pi_${sid}`, object: "payment_intent", latest_charge: { id: `ch_${sid}`, object: "charge", amount: 2900, amount_refunded: 0 } },
  };
  sessions.set(sid, s);
  await send("checkout.session.completed", s);
  // Purchases are ordered by time (lib/plan.js creditLots).
  await users.update(uid, (u) => void (u.purchases.find((p) => p.sessionId === sid).at = at));
};
const refund = async (sid, amount = 2900) => {
  const s = sessions.get(sid);
  s.payment_intent.latest_charge.amount_refunded = amount;
  await send("charge.refunded", { id: s.payment_intent.latest_charge.id, object: "charge", payment_intent: s.payment_intent.id, amount: 2900, amount_refunded: amount });
};
const person = async (uid, email) => {
  await users.create({ id: uid, email, name: uid, createdAt: new Date().toISOString(), emailVerified: true, usage: {} });
  return users.byId(uid);
};
const look = { backdrop: BACKDROPS[0].id, outfit: OUTFITS[0].id };

const deletedTeam = async (tag, count = 3) => {
  const uid = `usr_retry_${tag}`, a = `cs_retry_${tag}_A`, b = `cs_retry_${tag}_B`;
  await person(uid, `${tag}-admin@example.com`);
  await buy(uid, a, "2026-10-01T00:00:00Z");
  await teams.saveTeam(await users.byId(uid), { name: "Retry Team", looks: [look] });
  const joined = [];
  for (let i = 0; i <= count; i++) {
    if (i === count) {
      // Any remaining A credits were spent on the admin's own shoots.
      await users.update(uid, (u) => void (u.credits = 0));
      await buy(uid, b, "2026-10-03T00:00:00Z");
    }
    const admin = await users.byId(uid), email = `${tag}-member${i}@example.com`;
    const { invite } = await teams.invite(admin, email);
    const member = await person(`usr_${tag}_${i}`, email);
    joined.push((await teams.accept(member, invite.token)).shootId);
    assert.equal((await shoots.getMeta(joined.at(-1))).team.paidBy, i === count ? b : a);
    await updateJSON(`teams/${admin.teamId}.json`, (t) => {
      t.invites[invite.id].joinedAt = `2026-10-02T00:00:0${i}Z`;
      return t;
    });
  }
  const admin = await users.byId(uid);
  await teams.removeTeam(admin.teamId);
  await users.remove(admin);
  return {
    uid, a, b, joined,
    paid: () => Promise.all(joined.map(async (sid) => teams.seatPaid(await shoots.getMeta(sid)))),
    record: () => getJSON(`teams/gone/${uid}.json`),
  };
};

try {
  await test("refunding one package leaves the team seats another package paid for", async () => {
    await person("usr_teamadmin01", "admin1@example.com");
    await buy("usr_teamadmin01", "cs_test_pkgA", "2026-10-01T00:00:00Z");
    // Package A's 3 shoots spent on the admin's own shoots.
    await users.update("usr_teamadmin01", (u) => void (u.credits = 0));
    await buy("usr_teamadmin01", "cs_test_pkgB", "2026-10-02T00:00:00Z");
    await teams.saveTeam(await users.byId("usr_teamadmin01"), { name: "Team One", looks: [look] });
    for (const i of [1, 2, 3]) await teams.invite(await users.byId("usr_teamadmin01"), `member${i}@example.com`);
    await refund("cs_test_pkgA");
    const admin = await users.byId("usr_teamadmin01");
    const team = await teams.getTeam(admin.teamId);
    const statuses = Object.values(team.invites).map((i) => i.status);
    assert.deepEqual(statuses, ["invited", "invited", "invited"]);
    assert.ok(!(admin.creditsOwed > 0), JSON.stringify(admin.creditsOwed));
  });

  await test("a refund after the admin deleted their account marks that package's seats unpaid", async () => {
    await person("usr_teamadmin02", "admin2@example.com");
    await buy("usr_teamadmin02", "cs_test_pkgC", "2026-10-03T00:00:00Z");
    await teams.saveTeam(await users.byId("usr_teamadmin02"), { name: "Team Two", looks: [look] });
    const joined = [];
    for (const i of [1, 2]) {
      const { invite: inv } = await teams.invite(await users.byId("usr_teamadmin02"), `seat${i}@example.com`);
      const member = await person(`usr_seatmember${i}`, `seat${i}@example.com`);
      joined.push((await teams.accept(member, inv.token)).shootId);
    }
    const admin = await users.byId("usr_teamadmin02");
    await teams.removeTeam(admin.teamId);
    await users.remove(admin);
    const before = await Promise.all(joined.map(async (sid) => teams.seatPaid(await shoots.getMeta(sid))));
    assert.deepEqual(before, [true, true]);
    await refund("cs_test_pkgC");
    // The package's 3 shoots: 1 was still unspent, and 2 were on these seats.
    const after = await Promise.all(joined.map(async (sid) => teams.seatPaid(await shoots.getMeta(sid))));
    assert.deepEqual(after, [false, false]);
    await refund("cs_test_pkgC"); // a repeated webhook changes nothing
  });

  for (const [kind, amount, legacy] of [["full", 2900, false], ["partial", 966, false], ["legacy", 2900, true]]) {
    await test(`admin deletion after a ${kind} refund preserves another package's paid seat`, async () => {
      const uid = `usr_delete_${kind}`;
      const a = `cs_delete_${kind}_A`, b = `cs_delete_${kind}_B`;
      await person(uid, `${kind}-admin@example.com`);
      await buy(uid, a, "2026-10-01T00:00:00Z");
      await teams.saveTeam(await users.byId(uid), { name: "Deletion Team", looks: [look] });
      const joined = [];
      for (const [i, at] of [[1, "2026-10-02T00:00:00Z"], [2, "2026-10-04T00:00:00Z"]]) {
        if (i === 2) {
          // The other two A credits were spent on the admin's own shoots.
          await users.update(uid, (u) => void (u.credits = 0));
          await buy(uid, b, "2026-10-03T00:00:00Z");
        }
        const admin = await users.byId(uid);
        const email = `${kind}-member${i}@example.com`;
        const { invite: inv } = await teams.invite(admin, email);
        const member = await person(`usr_${kind}_member${i}`, email);
        const { shootId } = await teams.accept(member, inv.token);
        assert.equal((await shoots.getMeta(shootId)).team.paidBy, i === 1 ? a : b);
        // Make B the newer seat, without depending on clock resolution.
        await updateJSON(`teams/${admin.teamId}.json`, (t) => {
          t.invites[inv.id].joinedAt = at;
          if (legacy && i === 1) delete t.invites[inv.id].paidBy;
          return t;
        });
        if (legacy && i === 1) await shoots.updateMeta(shootId, (m) => void delete m.team.paidBy);
        joined.push(shootId);
      }
      const paid = () => Promise.all(joined.map(async (sid) => teams.seatPaid(await shoots.getMeta(sid))));
      await refund(a, amount);
      const admin = await users.byId(uid);
      assert.equal(admin.creditsOwed, 1);
      assert.deepEqual(await paid(), [false, true]);
      // Same ordering as POST /api/account/delete.
      await users.beginRemoval(uid);
      await teams.removeTeam(admin.teamId);
      await users.remove(admin);
      assert.equal(await users.byId(uid), null);
      assert.deepEqual(await paid(), [false, true], "deletion must not move the refund restriction onto package B's seat");
      await refund(a, amount); // webhook retries after deletion must preserve it too
      assert.deepEqual(await paid(), [false, true]);
    });
  }

  await test("a failed refund webhook retries its pending seats without touching another package", async () => {
    const f = await deletedTeam("webhook", 2);
    const session = sessions.get(f.a);
    session.payment_intent.latest_charge.amount_refunded = 2900;
    const payload = JSON.stringify({ id: "evt_retry_same_delivery", object: "event", type: "charge.refunded", data: { object: {
      id: session.payment_intent.latest_charge.id, object: "charge", payment_intent: session.payment_intent.id, amount: 2900, amount_refunded: 2900,
    } } });
    // Exercise the real HTTP handler, with the exact same signed event retried.
    Object.assign(process.env, { VERCEL: "1", SESSION_SECRET: "team-refund-retry-test-session-secret" });
    const { default: app } = await import("../../server.js");
    const server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const deliver = () => fetch(`http://127.0.0.1:${server.address().port}/api/billing/webhook`, {
      method: "POST", headers: { "content-type": "application/json", "stripe-signature": new Stripe("sk_test_team").webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET }) }, body: payload,
    });
    const original = shoots.updateMeta;
    let failures = 0;
    shoots.updateMeta = async (...args) => {
      if (args[0] === f.joined[0] && failures++ === 0) throw new Error("temporary seat storage failure");
      return original(...args);
    };
    try {
      const first = await deliver();
      assert.ok(first.status >= 400, "a storage failure must not acknowledge the webhook as successful");
      assert.deepEqual(await f.paid(), [true, false, true]);
      const pending = await f.record();
      assert.equal(pending.handled[f.a] || 0, 0);
      assert.equal(pending.pending[f.a].seats.length, 2);
      shoots.updateMeta = original;
      assert.equal((await deliver()).status, 200);
      assert.deepEqual(await f.paid(), [false, false, true]);
      assert.equal((await f.record()).handled[f.a], 3);
      assert.ok(!(await f.record()).pending?.[f.a]);
      assert.equal((await deliver()).status, 200);
      assert.deepEqual(await f.paid(), [false, false, true]);
    } finally {
      shoots.updateMeta = original;
      await new Promise((r) => server.close(r));
    }
  });

  await test("a failed completion write retries a partial refund without taking an extra seat", async () => {
    const f = await deletedTeam("checkpoint");
    const original = fs.rename;
    let writes = 0;
    fs.rename = async (from, to) => {
      if (to === path.join(dir, `teams/gone/${f.uid}.json`) && ++writes === 2) throw new Error("temporary refund checkpoint failure");
      return original(from, to);
    };
    try {
      await assert.rejects(refund(f.a, 966), /temporary refund checkpoint failure/);
    } finally { fs.rename = original; }
    assert.equal(writes, 2);
    assert.deepEqual(await f.paid(), [true, true, false, true]);
    assert.equal((await f.record()).pending[f.a].refundedShoots, 1);
    await refund(f.a, 966);
    await refund(f.a, 966);
    assert.deepEqual(await f.paid(), [true, true, false, true]);
    assert.equal((await f.record()).handled[f.a], 1);
    assert.ok(!(await f.record()).pending?.[f.a]);
  });

  await test("concurrent larger and older refunds resume pending work without double deductions", async () => {
    const f = await deletedTeam("concurrent");
    const original = shoots.updateMeta;
    shoots.updateMeta = async () => { throw new Error("temporary pending refund failure"); };
    try { await assert.rejects(refund(f.a, 966), /temporary pending refund failure/); }
    finally { shoots.updateMeta = original; }
    assert.deepEqual(await f.paid(), [true, true, true, true]);
    await Promise.all([1, 3, 2, 3].map((target) => teams.unpaySeatsOfGoneOwner(f.uid, f.a, target)));
    assert.deepEqual(await f.paid(), [false, false, false, true]);
    assert.equal((await f.record()).handled[f.a], 3);
    assert.ok(!(await f.record()).pending?.[f.a]);
    assert.equal(await teams.unpaySeatsOfGoneOwner(f.uid, f.a, 1), 0);
    assert.deepEqual(await f.paid(), [false, false, false, true]);
  });
  await test("one package's refund debt doesn't block seats of a package whose refund left no debt", async () => {
    const uid = "usr_debt_split";
    await person(uid, "split-admin@example.com");
    await buy(uid, "cs_split_A", "2026-10-05T00:00:00Z");
    await buy(uid, "cs_split_B", "2026-10-06T00:00:00Z");
    await teams.saveTeam(await users.byId(uid), { name: "Split Team", looks: [look] });
    const join = async (i) => {
      const { invite } = await teams.invite(await users.byId(uid), `split${i}@example.com`);
      return (await teams.accept(await person(`usr_split_${i}`, `split${i}@example.com`), invite.token)).shootId;
    };
    const aSeat = await join(1); // paid by A (the oldest package with shoots left)
    await refund("cs_split_A", 967); // one of A's shoots, out of its unused ones: no debt
    await join(2); // A's last shoot
    const bSeat = await join(3); // paid by B
    await users.update(uid, (u) => void (u.credits = 0)); // B's other two spent on the admin's own shoots
    await refund("cs_split_B"); // B fully refunded: its seat is now owed
    assert.ok((await users.byId(uid)).creditsOwed > 0);
    assert.equal(await teams.seatPaid(await shoots.getMeta(aSeat)), true, "A's seat");
    assert.equal(await teams.seatPaid(await shoots.getMeta(bSeat)), false, "B's seat");
  });

  await test("a won chargeback's package doesn't count as owing when another package's refund leaves debt", async () => {
    const uid = "usr_won_dispute";
    await person(uid, "won-admin@example.com");
    await buy(uid, "cs_won_A", "2026-10-08T00:00:00Z");
    await teams.saveTeam(await users.byId(uid), { name: "Won Team", looks: [look] });
    const join = async (i) => {
      const { invite } = await teams.invite(await users.byId(uid), `won${i}@example.com`);
      return (await teams.accept(await person(`usr_won_${i}`, `won${i}@example.com`), invite.token)).shootId;
    };
    const aSeat = await join(1); // paid by A
    await users.update(uid, (u) => void (u.credits = 0)); // A's other two spent on the admin's own shoots
    const pi = sessions.get("cs_won_A").payment_intent;
    const dispute = (status) => ({ id: "dp_won_A", object: "dispute", amount: 2900, charge: pi.latest_charge.id, payment_intent: pi.id, status });
    await send("charge.dispute.funds_withdrawn", dispute("needs_response")); // A's seat now owed
    assert.equal((await users.byId(uid)).creditsOwed, 1);
    await send("charge.dispute.closed", dispute("won")); // and settled again
    assert.ok(!(await users.byId(uid)).creditsOwed);
    await buy(uid, "cs_won_B", "2026-10-09T00:00:00Z");
    const bSeat = await join(2); // paid by B
    await users.update(uid, (u) => void (u.credits = 0));
    await refund("cs_won_B"); // B fully refunded: its seat is owed
    assert.ok((await users.byId(uid)).creditsOwed > 0);
    assert.equal(await teams.seatPaid(await shoots.getMeta(aSeat)), true, "A's seat");
    assert.equal(await teams.seatPaid(await shoots.getMeta(bSeat)), false, "B's seat");
  });

  // C4-1: A's refund leaves A's seat owed; package B settles it; B's refund
  // puts that debt back (not only debt for seats B itself paid for).
  const settledByB = async (tag) => {
    const uid = `usr_settle_${tag}`, a = `cs_settle_${tag}_A`, b = `cs_settle_${tag}_B`;
    await person(uid, `settle-${tag}@example.com`);
    await buy(uid, a, "2026-10-10T00:00:00Z");
    await teams.saveTeam(await users.byId(uid), { name: "Settle Team", looks: [look] });
    const { invite } = await teams.invite(await users.byId(uid), `settle-${tag}-m@example.com`);
    const seat = (await teams.accept(await person(`usr_settle_${tag}_m`, `settle-${tag}-m@example.com`), invite.token)).shootId;
    assert.equal((await shoots.getMeta(seat)).team.paidBy, a);
    await users.update(uid, (u) => void (u.credits = 0)); // A's other two spent on the admin's own shoots
    await refund(a);
    assert.equal((await users.byId(uid)).creditsOwed, 1);
    assert.equal(await teams.seatPaid(await shoots.getMeta(seat)), false);
    await buy(uid, b, "2026-10-12T00:00:00Z");
    const admin = await users.byId(uid);
    assert.ok(!admin.creditsOwed);
    assert.equal(admin.credits, 2);
    assert.equal(admin.purchases.find((p) => p.sessionId === b).paidOff, 1);
    assert.equal(await teams.seatPaid(await shoots.getMeta(seat)), true);
    return { uid, b, seat, paid: async () => teams.seatPaid(await shoots.getMeta(seat)) };
  };

  await test("a refund of a package that settled an earlier refund's debt makes that seat unpaid again (C4-1)", async () => {
    const f = await settledByB("refund");
    // An older package with shoots of its own: B's refund mustn't take them.
    await buy(f.uid, "cs_settle_refund_C", "2026-10-11T00:00:00Z");
    assert.equal((await users.byId(f.uid)).credits, 5);
    await refund(f.b);
    let admin = await users.byId(f.uid);
    assert.equal(admin.creditsOwed, 1);
    assert.equal(admin.credits, 3, "package C's shoots stay");
    assert.equal(await f.paid(), false);
    await refund(f.b); // a repeated webhook changes nothing
    admin = await users.byId(f.uid);
    assert.equal(admin.creditsOwed, 1);
    assert.equal(admin.credits, 3);
  });

  await test("a partial then full refund of the settling package puts the debt back once (C4-1)", async () => {
    const f = await settledByB("partial");
    await refund(f.b, 967); // one of B's two unused shoots
    let admin = await users.byId(f.uid);
    assert.equal(admin.credits, 1);
    assert.ok(!admin.creditsOwed);
    assert.equal(await f.paid(), true);
    await refund(f.b);
    admin = await users.byId(f.uid);
    assert.equal(admin.credits, 0);
    assert.equal(admin.creditsOwed, 1);
    assert.equal(await f.paid(), false);
  });

  await test("a won chargeback of the settling package settles the debt again (C4-1)", async () => {
    const f = await settledByB("dispute");
    const pi = sessions.get(f.b).payment_intent;
    const dispute = (status) => ({ id: "dp_settle_B", object: "dispute", amount: 2900, charge: pi.latest_charge.id, payment_intent: pi.id, status });
    await send("charge.dispute.funds_withdrawn", dispute("needs_response"));
    let admin = await users.byId(f.uid);
    assert.equal(admin.creditsOwed, 1);
    assert.equal(admin.credits, 0);
    assert.equal(await f.paid(), false);
    await send("charge.dispute.closed", dispute("won"));
    admin = await users.byId(f.uid);
    assert.ok(!admin.creditsOwed, JSON.stringify(admin.creditsOwed));
    assert.equal(admin.credits, 2);
    assert.equal(await f.paid(), true);
  });

  await test("confirm after the webhook granted it reports the shoots actually added (C4-2)", async () => {
    const uid = "usr_confirm_owed";
    await person(uid, "confirm-owed@example.com");
    await users.update(uid, (u) => void (u.creditsOwed = 2));
    await buy(uid, "cs_confirm_owed", "2026-10-13T00:00:00Z"); // the webhook grants it
    const res = await confirm(await users.byId(uid), "cs_confirm_owed");
    assert.equal(res.granted, false);
    assert.equal(res.added, 1, JSON.stringify(res));
    assert.equal((await users.byId(uid)).credits, 1);
    assert.equal((await getJSON("payments/cs_confirm_owed.json")).added, 1);
    // An older record without the count: none reported (the browser shows the package's).
    await updateJSON("payments/cs_confirm_owed.json", (r) => { delete r.added; return r; });
    assert.equal((await confirm(await users.byId(uid), "cs_confirm_owed")).added, null);
  });

  await test("a deleted admin's earlier refund isn't counted twice when the refund grows", async () => {
    const uid = "usr_grown_refund";
    await person(uid, "grown-admin@example.com");
    await buy(uid, "cs_grown", "2026-10-07T00:00:00Z");
    await teams.saveTeam(await users.byId(uid), { name: "Grown Team", looks: [look] });
    const { invite } = await teams.invite(await users.byId(uid), "grown1@example.com");
    const seat = (await teams.accept(await person("usr_grown_1", "grown1@example.com"), invite.token)).shootId;
    await refund("cs_grown", 967); // 1 shoot, out of the 2 unused
    const admin = await users.byId(uid);
    await teams.removeTeam(admin.teamId);
    await users.remove(admin);
    await refund("cs_grown", 1934); // 2 shoots: the second is the last unused one
    assert.equal(await teams.seatPaid(await shoots.getMeta(seat)), true);
    await refund("cs_grown"); // the whole package: now the seat isn't paid for
    assert.equal(await teams.seatPaid(await shoots.getMeta(seat)), false);
  });

  // 17 Nov review of C4-1: the seat B's shoot paid for was returned before B
  // was refunded; that shoot is on the balance, claimed by no package.
  await test("a seat returned between the settling package and its refund leaves no free shoot", async () => {
    const f = await settledByB("returned");
    assert.equal(await teams.returnSeat(await shoots.getMeta(f.seat)), true);
    assert.equal((await users.byId(f.uid)).credits, 3);
    await refund(f.b);
    let admin = await users.byId(f.uid);
    assert.equal(admin.credits, 0, "both packages refunded: nothing left");
    assert.ok(!admin.creditsOwed);
    await refund(f.b); // a repeated webhook changes nothing
    admin = await users.byId(f.uid);
    assert.equal(admin.credits, 0);
    assert.ok(!admin.creditsOwed);
  });

  // 17 Nov review: a refunded "Keep your pick" whose price counted toward a
  // "Keep them all" for the same shoot is reported to the owner.
  await test("refunding a pick that counted toward 'Keep them all' is logged for the owner", async () => {
    const uid = "usr_keep_credit";
    await person(uid, "keep-credit@example.com");
    const offer = (sid, packageId, amount, extra) => ({
      id: sid, object: "checkout.session", payment_status: "paid", status: "complete", amount_total: amount, currency: "usd",
      client_reference_id: uid, metadata: { userId: uid, packageId, shoots: "0", shootId: "sht_keepcredit1", ...extra }, total_details: {},
      payment_intent: { id: `pi_${sid}`, object: "payment_intent", latest_charge: { id: `ch_${sid}`, object: "charge", amount, amount_refunded: 0 } },
    });
    const pick = offer("cs_kc_pick", "keep", 450, { shotId: "sht_keepcredit1_1", looks: "0" });
    const all = offer("cs_kc_all", "keep-plus", 300, { looks: "2", keepCredit: "450" });
    const other = offer("cs_kc_other", "keep", 450, { shootId: "sht_keepcredit2", shotId: "sht_keepcredit2_1", looks: "0" });
    for (const s of [pick, all, other]) {
      sessions.set(s.id, s);
      await send("checkout.session.completed", s);
    }
    const logged = [];
    const error = console.error;
    console.error = (...a) => logged.push(a.join(" "));
    try {
      for (const s of [other, pick]) {
        s.payment_intent.latest_charge.amount_refunded = s.amount_total;
        await send("charge.refunded", { id: s.payment_intent.latest_charge.id, object: "charge", payment_intent: s.payment_intent.id, amount: s.amount_total, amount_refunded: s.amount_total });
      }
    } finally {
      console.error = error;
    }
    const notes = logged.filter((l) => /toward "Keep them all"/.test(l));
    assert.equal(notes.length, 1, logged.join("\n"));
    assert.match(notes[0], /refund cs_kc_pick: this "Keep your pick" counted \$4\.50 toward "Keep them all" cs_kc_all/);
  });
  // 23 Nov (owner): a storage write that times out but lands. The account
  // write is made to land, then report a time-out, once.
  const landThenTimeOut = (uid) => {
    const original = users.update;
    let armed = true;
    users.update = async (id, fn) => {
      const out = await original.call(users, id, fn);
      if (armed && id === uid) {
        armed = false;
        users.update = original;
        throw Object.assign(new Error("Storage timed out"), { status: 503, code: "storage_timeout" });
      }
      return out;
    };
  };
  // The day's stats file is named by the date in the stats time zone
  // (lib/stats.js, Chicago), which differs from the UTC date in the evening.
  const { TIME_ZONE } = await import("../../lib/stats.js");
  const today = () => `stats/days/${new Date().toLocaleDateString("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" })}.json`;

  await test("a purchase whose account write timed out but landed is booked once on the retry", async () => {
    const uid = "usr_land_buy";
    await person(uid, "land-buy@example.com");
    const before = (await getJSON(today())) || {};
    const s = {
      id: "cs_land_buy", object: "checkout.session", payment_status: "paid", status: "complete", amount_total: 1450, currency: "usd",
      client_reference_id: uid, metadata: { userId: uid, packageId: "starter", shoots: "3" }, total_details: {},
      payment_intent: { id: "pi_cs_land_buy", object: "payment_intent", latest_charge: { id: "ch_cs_land_buy", object: "charge", amount: 1450, amount_refunded: 0 } },
    };
    sessions.set(s.id, s);
    landThenTimeOut(uid);
    await assert.rejects(send("checkout.session.completed", s));
    assert.equal((await users.byId(uid)).credits, 3, "the grant landed");
    await send("checkout.session.completed", s); // Stripe's retry
    await send("checkout.session.completed", s); // and a repeat
    const rec = await getJSON("payments/cs_land_buy.json");
    assert.equal(rec.granted, true);
    assert.equal(rec.added, 3);
    assert.equal(rec.revenueCounted, true, JSON.stringify(rec));
    const after = await getJSON(today());
    assert.equal((after.purchases || 0) - (before.purchases || 0), 1, "booked once");
    assert.equal((after.revenue || 0) - (before.revenue || 0), 1450);
    assert.equal((await users.byId(uid)).credits, 3, "nothing granted twice");
  });

  await test("a refund whose account write timed out but landed still finishes its clean-up on the retry", async () => {
    const uid = "usr_land_refund";
    await person(uid, "land-refund@example.com");
    await buy(uid, "cs_land_refund", "2026-10-01T00:00:00Z");
    landThenTimeOut(uid);
    const s = sessions.get("cs_land_refund");
    s.payment_intent.latest_charge.amount_refunded = 2900;
    const event = { id: s.payment_intent.latest_charge.id, object: "charge", payment_intent: s.payment_intent.id, amount: 2900, amount_refunded: 2900 };
    await assert.rejects(send("charge.refunded", event));
    let u = await users.byId(uid);
    assert.equal(u.credits, 0, "the refund landed");
    assert.ok(u.purchases[0].refunded);
    assert.equal(await getJSON("refunds/cs_land_refund.json"), null, "its clean-up didn't run");
    await send("charge.refunded", event); // Stripe's retry
    const done = await getJSON("refunds/cs_land_refund.json");
    assert.ok(done && done.revoked && done.removed === 3, JSON.stringify(done));
    u = await users.byId(uid);
    assert.equal(u.credits, 0);
    assert.equal(u.refunds.filter((r) => r.sessionId === "cs_land_refund").length, 1, "nothing taken twice");
  });

  // 27 Nov (V2): refunded before the resumed grant ran: nothing booked.
  await test("a sale refunded before its timed-out grant resumes isn't booked as revenue", async () => {
    const uid = "usr_land_then_refund";
    await person(uid, "land-then-refund@example.com");
    const before = (await getJSON(today())) || {};
    const s = {
      id: "cs_land_then_refund", object: "checkout.session", payment_status: "paid", status: "complete", amount_total: 1450, currency: "usd",
      client_reference_id: uid, metadata: { userId: uid, packageId: "starter", shoots: "3" }, total_details: {},
      payment_intent: { id: "pi_cs_land_then_refund", object: "payment_intent", latest_charge: { id: "ch_cs_land_then_refund", object: "charge", amount: 1450, amount_refunded: 0 } },
    };
    sessions.set(s.id, s);
    landThenTimeOut(uid);
    await assert.rejects(send("checkout.session.completed", s));
    s.payment_intent.latest_charge.amount_refunded = 1450;
    await send("charge.refunded", { id: s.payment_intent.latest_charge.id, object: "charge", payment_intent: s.payment_intent.id, amount: 1450, amount_refunded: 1450 });
    await send("checkout.session.completed", s); // Stripe's retry
    const rec = await getJSON("payments/cs_land_then_refund.json");
    assert.equal(rec.granted, true);
    assert.equal(rec.revenueCounted, false, JSON.stringify(rec));
    assert.ok(!rec.bookClaimed, JSON.stringify(rec));
    const after = (await getJSON(today())) || {};
    assert.equal((after.purchases || 0) - (before.purchases || 0), 0, "not booked");
    assert.equal((after.revenue || 0) - (before.revenue || 0), 0, "no revenue");
    assert.equal((await users.byId(uid)).credits || 0, 0, "the refund still took the shoots");
  });

  // 27 Nov (V3): two clean-ups of one refund at once settle one seat once.
  await test("two debt settlements at once withdraw one invitation and give no credit", async () => {
    const uid = "usr_settle_race";
    await person(uid, "settle-race@example.com");
    await buy(uid, "cs_settle_race", "2026-10-12T00:00:00Z");
    await teams.saveTeam(await users.byId(uid), { name: "Race Team", looks: [look] });
    for (const i of [1, 2, 3]) await teams.invite(await users.byId(uid), `race${i}@example.com`);
    await users.update(uid, (u) => void (u.creditsOwed = 1));
    const n = await Promise.all([teams.settleDebt(uid), teams.settleDebt(uid)]);
    const team = await teams.getTeam((await users.byId(uid)).teamId);
    const cancelled = Object.values(team.invites).filter((i) => i.status === "cancelled").length;
    const u = await users.byId(uid);
    assert.equal(cancelled, 1, JSON.stringify(n));
    assert.equal(n[0] + n[1], 1);
    assert.ok(!u.creditsOwed, "debt settled");
    assert.equal(u.credits || 0, 0, "no free credit");
  });

  // 27 Nov (D27-2): an invitation whose link couldn't be saved leaves no row.
  await test("a failed invitation leaves no row, can be sent again and costs nothing", async () => {
    const uid = "usr_inv_fail";
    await person(uid, "inv-fail@example.com");
    await buy(uid, "cs_inv_fail", "2026-10-13T00:00:00Z");
    await teams.saveTeam(await users.byId(uid), { name: "Fail Team", looks: [look] });
    const realWrite = fs.writeFile;
    let armed = true;
    fs.writeFile = async (p, body, opts, ...rest) => {
      if (armed && String(p).includes(`${path.sep}invites${path.sep}`)) {
        armed = false;
        await realWrite(p, body, opts, ...rest); // lands, then times out
        throw Object.assign(new Error("Storage timed out"), { status: 503 });
      }
      return realWrite(p, body, opts, ...rest);
    };
    try { await assert.rejects(teams.invite(await users.byId(uid), "fail1@example.com")); } finally { fs.writeFile = realWrite; }
    let team = await teams.getTeam((await users.byId(uid)).teamId);
    assert.equal(Object.keys(team.invites || {}).length, 0, JSON.stringify(team.invites));
    assert.equal((await users.byId(uid)).credits, 3, "the credit came back");
    const { invite } = await teams.invite(await users.byId(uid), "fail1@example.com");
    assert.equal((await users.byId(uid)).credits, 2);
    await teams.cancelInvite(await users.byId(uid), invite.id);
    assert.equal((await users.byId(uid)).credits, 3, "cancelling gives back one credit, not two");
  });

  // 27 Nov (D27-1): accepting when the shoot or the account couldn't be saved.
  await test("an accept whose shoot couldn't be saved can be retried and makes a real shoot", async () => {
    const uid = "usr_acc_fail";
    await person(uid, "acc-fail@example.com");
    await buy(uid, "cs_acc_fail", "2026-10-14T00:00:00Z");
    await teams.saveTeam(await users.byId(uid), { name: "Accept Team", looks: [look] });
    const { invite } = await teams.invite(await users.byId(uid), "acc1@example.com");
    await users.create({ id: "usr_acc_m1", email: "acc1@example.com", name: "m1", createdAt: new Date().toISOString(), emailVerified: false, usage: {} });
    const member = await users.byId("usr_acc_m1");
    const realCreate = shoots.create;
    shoots.create = async () => { shoots.create = realCreate; throw Object.assign(new Error("Storage timed out"), { status: 503 }); };
    try { await assert.rejects(teams.accept(member, invite.token)); } finally { shoots.create = realCreate; }
    let team = await teams.getTeam((await users.byId(uid)).teamId);
    assert.equal(team.invites[invite.id].status, "invited", "back to waiting");
    landThenTimeOut("usr_acc_m1"); // and this time the member's account write times out after landing
    await assert.rejects(teams.accept(member, invite.token));
    const { shootId } = await teams.accept(member, invite.token);
    assert.ok(await shoots.getMeta(shootId), "the shoot exists");
    team = await teams.getTeam((await users.byId(uid)).teamId);
    assert.equal(team.invites[invite.id].shootId, shootId);
    assert.equal((await users.byId(uid)).credits, 2, "one credit spent, none lost");
    const m = await users.byId("usr_acc_m1");
    assert.equal(m.joinedTeam, team.id);
    assert.equal(m.emailVerifiedVia, "invite");
  });

  await test("an accept whose account write failed records the join on the retry", async () => {
    const uid = "usr_acc_fail2";
    await person(uid, "acc-fail2@example.com");
    await buy(uid, "cs_acc_fail2", "2026-10-15T00:00:00Z");
    await teams.saveTeam(await users.byId(uid), { name: "Accept Team 2", looks: [look] });
    const { invite } = await teams.invite(await users.byId(uid), "acc2@example.com");
    await users.create({ id: "usr_acc_m2", email: "acc2@example.com", name: "m2", createdAt: new Date().toISOString(), emailVerified: false, usage: {} });
    const member = await users.byId("usr_acc_m2");
    const realUpdate = users.update;
    users.update = async (id, fn) => { if (id === "usr_acc_m2") { users.update = realUpdate; throw Object.assign(new Error("Storage timed out"), { status: 503 }); } return realUpdate.call(users, id, fn); };
    try { await assert.rejects(teams.accept(member, invite.token)); } finally { users.update = realUpdate; }
    assert.ok(!(await users.byId("usr_acc_m2")).joinedTeam, "not recorded yet");
    const { shootId } = await teams.accept(member, invite.token);
    assert.ok(await shoots.getMeta(shootId));
    const m = await users.byId("usr_acc_m2");
    assert.ok(m.joinedTeam && m.emailVerified === true && m.emailVerifiedVia === "invite", JSON.stringify(m));
  });

  // 27 Nov (D27-4): a cancel whose give-back write fails gives it back on the
  // retry (or the nightly clean-up), exactly once.
  await test("a cancel whose give-back failed gives the shoot back on the retry, once", async () => {
    const uid = "usr_giveback";
    await person(uid, "giveback@example.com");
    await buy(uid, "cs_giveback", "2026-10-16T00:00:00Z");
    await teams.saveTeam(await users.byId(uid), { name: "Give Team", looks: [look] });
    const a = (await teams.invite(await users.byId(uid), "gb1@example.com")).invite;
    const b = (await teams.invite(await users.byId(uid), "gb2@example.com")).invite;
    assert.equal((await users.byId(uid)).credits, 1);
    landThenTimeOut(uid); // the give-back lands, then reports a time-out
    await assert.rejects(teams.cancelInvite(await users.byId(uid), a.id));
    assert.equal((await users.byId(uid)).credits, 2, "it landed");
    assert.equal(await teams.cancelInvite(await users.byId(uid), a.id), true, "the retry succeeds");
    assert.equal((await users.byId(uid)).credits, 2, "not given back twice");
    const realUpdate = users.update;
    users.update = async (id, fn) => { if (id === uid) { users.update = realUpdate; throw Object.assign(new Error("Storage timed out"), { status: 503 }); } return realUpdate.call(users, id, fn); };
    try { await assert.rejects(teams.cancelInvite(await users.byId(uid), b.id)); } finally { users.update = realUpdate; }
    assert.equal((await users.byId(uid)).credits, 2, "this one didn't land");
    const team = await getJSON(`teams/${(await users.byId(uid)).teamId}.json`);
    assert.equal(team.invites[b.id].giveBackDue, true);
    assert.equal(await teams.finishGiveBacks(team), 1, "the nightly clean-up finishes it");
    assert.equal((await users.byId(uid)).credits, 3);
    assert.ok(!(await getJSON(`teams/${team.id}.json`)).invites[b.id].giveBackDue);
    assert.equal(await teams.cancelInvite(await users.byId(uid), b.id), false, "nothing left to do");
    assert.equal((await users.byId(uid)).credits, 3);
  });

  // 27 Nov (D27-5): an invite whose charge landed before a time-out goes ahead.
  await test("an invite whose charge timed out but landed is still made, for one credit", async () => {
    const uid = "usr_charge_land";
    await person(uid, "charge-land@example.com");
    await buy(uid, "cs_charge_land", "2026-10-17T00:00:00Z");
    await teams.saveTeam(await users.byId(uid), { name: "Charge Team", looks: [look] });
    landThenTimeOut(uid);
    const { invite } = await teams.invite(await users.byId(uid), "cl1@example.com");
    assert.equal((await users.byId(uid)).credits, 2, "one credit spent");
    const team = await getJSON(`teams/${(await users.byId(uid)).teamId}.json`);
    assert.equal(team.invites[invite.id].status, "invited");
    const realUpdate = users.update;
    users.update = async (id, fn) => { if (id === uid) { users.update = realUpdate; throw Object.assign(new Error("Storage timed out"), { status: 503 }); } return realUpdate.call(users, id, fn); };
    try { await assert.rejects(teams.invite(await users.byId(uid), "cl2@example.com")); } finally { users.update = realUpdate; }
    assert.equal((await users.byId(uid)).credits, 2, "a charge that didn't land costs nothing");
  });

  // 30 Nov: a refund that comes while a released seat's give-back is still
  // due takes that shoot (it isn't given back afterwards as a free credit),
  // and doesn't withdraw an invitation it didn't need to.
  const failNextUpdate = (uid) => {
    const realUpdate = users.update;
    users.update = async (id, fn) => { if (id === uid) { users.update = realUpdate; throw Object.assign(new Error("Storage timed out"), { status: 503 }); } return realUpdate.call(users, id, fn); };
  };
  await test("a full refund while a give-back is due leaves no free credit", async () => {
    const uid = "usr_due_refund";
    await person(uid, "due-refund@example.com");
    await buy(uid, "cs_due_refund", "2026-10-18T00:00:00Z");
    await teams.saveTeam(await users.byId(uid), { name: "Due Team", looks: [look] });
    const a = (await teams.invite(await users.byId(uid), "due1@example.com")).invite;
    failNextUpdate(uid);
    await assert.rejects(teams.cancelInvite(await users.byId(uid), a.id));
    assert.equal((await users.byId(uid)).credits, 2, "the give-back didn't land");
    await refund("cs_due_refund");
    const team = await getJSON(`teams/${(await users.byId(uid)).teamId}.json`);
    await teams.finishGiveBacks(team);
    const u = await users.byId(uid);
    assert.equal(u.credits || 0, 0, "no free credit");
    assert.ok(!u.creditsOwed, "no debt");
  });
  await test("a partial refund while a give-back is due withdraws no invitation", async () => {
    const uid = "usr_due_partial";
    await person(uid, "due-partial@example.com");
    await buy(uid, "cs_due_partial", "2026-10-19T00:00:00Z");
    await teams.saveTeam(await users.byId(uid), { name: "Due Team 2", looks: [look] });
    const inv = [];
    for (const i of [1, 2, 3]) inv.push((await teams.invite(await users.byId(uid), `dp${i}@example.com`)).invite);
    failNextUpdate(uid);
    await assert.rejects(teams.cancelInvite(await users.byId(uid), inv[0].id));
    await refund("cs_due_partial", 967); // one shoot's worth
    const team = await getJSON(`teams/${(await users.byId(uid)).teamId}.json`);
    assert.equal(team.invites[inv[1].id].status, "invited");
    assert.equal(team.invites[inv[2].id].status, "invited");
    await teams.finishGiveBacks(team);
    const u = await users.byId(uid);
    assert.equal(u.credits || 0, 0, "the refunded shoot was the cancelled one");
    assert.ok(!u.creditsOwed);
  });

  // 30 Nov: a give-back that failed still kills the cancelled invitation's link.
  await test("a cancelled invitation's link stops working after a failed give-back", async () => {
    const uid = "usr_due_link";
    await person(uid, "due-link@example.com");
    await buy(uid, "cs_due_link", "2026-10-20T00:00:00Z");
    await teams.saveTeam(await users.byId(uid), { name: "Link Team", looks: [look] });
    const a = (await teams.invite(await users.byId(uid), "dl1@example.com")).invite;
    const b = (await teams.invite(await users.byId(uid), "dl2@example.com")).invite;
    // (The give-back fails before the link is reached.)
    failNextUpdate(uid);
    await assert.rejects(teams.cancelInvite(await users.byId(uid), a.id));
    assert.equal(await teams.cancelInvite(await users.byId(uid), a.id), true);
    assert.equal(await teams.readInvite(a.token), null, "the retry removed the link");
    failNextUpdate(uid);
    await assert.rejects(teams.cancelInvite(await users.byId(uid), b.id));
    await teams.finishGiveBacks(await getJSON(`teams/${(await users.byId(uid)).teamId}.json`));
    assert.equal(await teams.readInvite(b.token), null, "the nightly clean-up removed it");
  });

  // 30 Nov: two invites at once, the first's charge landing then timing out.
  await test("an invite whose charge landed is still made while another invite runs", async () => {
    const uid = "usr_two_invites";
    await person(uid, "two-invites@example.com");
    await buy(uid, "cs_two_invites", "2026-10-21T00:00:00Z");
    await teams.saveTeam(await users.byId(uid), { name: "Two Team", looks: [look] });
    const realUpdate = users.update;
    let second;
    users.update = async (id, fn) => {
      const out = await realUpdate.call(users, id, fn);
      if (id === uid && !second) {
        users.update = realUpdate;
        second = await teams.invite(await users.byId(uid), "two2@example.com"); // meanwhile
        throw Object.assign(new Error("Storage timed out"), { status: 503 });
      }
      return out;
    };
    let first;
    try { first = await teams.invite(await users.byId(uid), "two1@example.com"); } finally { users.update = realUpdate; }
    assert.ok(first?.invite && second?.invite, "both made");
    assert.equal((await users.byId(uid)).credits, 1, "two credits for two invitations");
  });
} finally {
  stripeStub.close();
  await fs.rm(dir, { recursive: true, force: true });
}
console.log(`\n${passed}/${passed} passed`);
