// DEV/QA ONLY — team orders (lib/teams.js): an admin sets up a team, invites
// colleagues (each invite sets aside a shoot), and each colleague accepts with
// their own account and develops a shoot in the team's looks.
// Run against a local server wired to scripts/dev/mock-ai.js:
//   node scripts/dev/team-tests.js
import sharp from "sharp";
import { portraitSVG } from "../../public/js/shared/portrait.js";
const B = process.env.BASE || "http://localhost:3100", M = process.env.MOCK || "http://localhost:4010";
const results = [];
const ok = (name, cond, extra = "") => (results.push(!!cond), console.log(cond ? "PASS" : "FAIL", name, extra));
function client() {
  let cookie = "";
  return async (p, o = {}) => {
    const r = await fetch(B + p, { redirect: "manual", ...o, headers: { "content-type": "application/json", cookie, ...(o.headers || {}) } });
    const sc = r.headers.get("set-cookie");
    if (sc) cookie = sc.split(";")[0];
    let j = null;
    try { j = await r.json(); } catch {}
    return { status: r.status, j };
  };
}
const mails = () => fetch(`${M}/mock-mail`).then((r) => r.json());
const verifyToken = async (email) => new URL((await mails()).filter((m) => m.to.includes(email.toLowerCase())).flatMap((m) => m.links).find((l) => l.includes("/verify?token="))).searchParams.get("token");
async function account(email, { verify = true } = {}) {
  const f = client();
  await f("/api/auth/signup", { method: "POST", body: JSON.stringify({ name: email.split("@")[0], email, password: "password123" }) });
  if (verify) await f("/api/auth/verify", { method: "POST", body: JSON.stringify({ created: true, token: await verifyToken(email) }) });
  return f;
}
async function buy(f, packageId) {
  const { j } = await f("/api/billing/checkout", { method: "POST", body: JSON.stringify({ packageId }) });
  const id = new URL(j.url).pathname.split("/").pop();
  await fetch(`${M}/mock-pay/${id}?promo=FREE`, { redirect: "manual" });
  return (await f("/api/billing/confirm", { method: "POST", body: JSON.stringify({ sessionId: id }) })).j;
}
const tokenOf = (link) => new URL(link).pathname.split("/").pop();
const credits = async (f) => (await f("/api/me")).j.user.plan.credits;
const t = Date.now();
const LOOKS = [{ backdrop: "studio-gray", outfit: "navy-suit" }];

const admin = await account(`admin${t}@x.com`);
await buy(admin, "starter"); // 3 shoots

// 1. Setting up a team.
{
  const bad = await admin("/api/team", { method: "POST", body: JSON.stringify({ name: "Acme", looks: [{ backdrop: "nope", outfit: "nope" }] }) });
  ok("a team needs a real look", bad.status === 400, String(bad.status));
  const r = await admin("/api/team", { method: "POST", body: JSON.stringify({ name: "Acme", looks: LOOKS }) });
  ok("team is created", r.status === 200 && r.j.team.name === "Acme" && r.j.team.looks.length === 1 && r.j.user.hasTeam === true, JSON.stringify(r.j?.team));
}

// 2. Invites set aside a shoot each; duplicates and bad addresses are refused.
const alice = `alice${t}@x.com`, bob = `bob${t}@x.com`;
let aliceLink, bobInvite;
{
  const r = await admin("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: `${alice}, ${bob}\nnot-an-email ${alice}` }) });
  const by = Object.fromEntries(r.j.results.map((x) => [x.email, x]));
  ok("two invites sent, one bad address refused", by[alice]?.ok && by[bob]?.ok && by["not-an-email"]?.ok === false && r.j.results.length === 3, JSON.stringify(r.j.results.map((x) => [x.email, x.ok])));
  ok("each invite sets aside a shoot", r.j.user.plan.credits === 1, String(r.j.user.plan.credits));
  aliceLink = by[alice].link;
  bobInvite = r.j.team.members.find((m) => m.email === bob);
  const dup = await admin("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: alice }) });
  ok("inviting the same person twice is refused", dup.j.results[0].ok === false && (await credits(admin)) === 1);
  const mail = (await mails()).filter((m) => m.to.includes(alice));
  ok("invite email is sent with the link", mail.some((m) => m.links.includes(aliceLink)), String(mail.length));
}

// 3. Cancelling an invite gives the shoot back and kills its link.
{
  const bobLink = (await admin(`/api/team/invites/${bobInvite.id}/link`)).j.link;
  const r = await admin(`/api/team/invites/${bobInvite.id}`, { method: "DELETE" });
  ok("cancelling returns the shoot", r.status === 200 && r.j.user.plan.credits === 2, String(r.j?.user?.plan?.credits));
  ok("a cancelled invite's link stops working", (await client()(`/api/join/${tokenOf(bobLink)}`)).status === 404);
  ok("an unknown invite link is refused", (await client()("/api/join/abcdefghijklmnopqrstuvwxyz")).status === 404);
}

// 4. Accepting needs the invited address.
const token = tokenOf(aliceLink);
{
  const look = await client()(`/api/join/${token}`);
  ok("invitation page shows the team", look.status === 200 && look.j.team.name === "Acme" && look.j.email === alice && look.j.status === "invited", JSON.stringify(look.j));
  const other = await account(`other${t}@x.com`);
  const r = await other(`/api/join/${token}`, { method: "POST" });
  ok("another account can't accept it", r.status === 403, String(r.status));
}

// 5. The invited person accepts (unverified: the link confirms the address),
// develops in the team's looks at no cost to them.
const member = await account(alice, { verify: false });
let shootId;
{
  const r = await member(`/api/join/${token}`, { method: "POST" });
  shootId = r.j?.shootId;
  ok("accepting creates a team shoot", r.status === 200 && !!shootId && r.j.user.emailVerified === true, JSON.stringify(r.j));
  ok("the invitation alone doesn't unlock the free shoot", r.j.user.plan.needsEmail === true && r.j.user.plan.canDevelop === false, JSON.stringify(r.j.user.plan));
  const again = await member(`/api/join/${token}`, { method: "POST" });
  ok("accepting again returns the same shoot", again.j?.shootId === shootId);
  ok("the invitation now points to their shoot", (await member(`/api/join/${token}`)).j.mine === shootId);
  const s = (await member(`/api/shoots/${shootId}`)).j.shoot;
  ok("the shoot carries the team's looks", s.team?.name === "Acme" && s.team.looks.length === 1, JSON.stringify(s.team));
}
const photo = async (i) => "data:image/jpeg;base64," + (await sharp(Buffer.from(portraitSVG("tm" + i, { outfit: "white-shirt" }))).resize(900, 1125).jpeg().toBuffer()).toString("base64");
let final;
{
  for (let i = 0; i < 2; i++) await member(`/api/shoots/${shootId}/selfies`, { method: "POST", body: JSON.stringify({ photo: await photo(i) }) });
  await member(`/api/shoots/${shootId}/check`, { method: "POST", body: "{}" });
  const before = (await member("/api/me")).j.user.plan;
  const g = await member(`/api/shoots/${shootId}/generate`, { method: "POST", body: JSON.stringify({ looks: [{ backdrop: "library", outfit: "camel-knit" }, { backdrop: "city", outfit: "white-shirt" }] }) });
  ok("develop uses the team's looks, not the member's", g.status === 202 && g.j.shoot.looks.length === 1 && g.j.shoot.looks[0].backdrop === "studio-gray", JSON.stringify(g.j?.shoot?.looks || g.j));
  const afterPlan = (await member("/api/me")).j.user.plan;
  ok("the member isn't charged (own free shoot kept)", afterPlan.credits === before.credits && afterPlan.freeShootAvailable === before.freeShootAvailable, JSON.stringify([before, afterPlan].map((p) => [p.credits, p.freeShootAvailable])));
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    final = (await member(`/api/shoots/${shootId}`)).j.shoot;
    if (!["generating", "reviewing"].includes(final.status)) break;
  }
  ok("the team shoot develops", final.status === "done", final.status);
}

// 6. The admin sees progress and can download finished headshots, never selfies.
{
  const status = (await admin("/api/team")).j;
  const r = status.team;
  ok("the team page gets the account as it is now", typeof status.user?.id === "string" && typeof status.user?.plan?.credits === "number" && status.user.plan.credits === status.credits, JSON.stringify({ user: status.user?.plan, credits: status.credits }));
  const m = r.members.find((x) => x.email === alice);
  ok("admin sees the member's progress", m?.status === "joined" && m.shootStatus === "done" && m.done > 0 && !!m.pick, JSON.stringify(m));
  const [sid, name] = m.pick.split("/");
  ok("admin can download the headshot", (await admin(`/media/${sid}/${name}`)).status === 200);
  ok("admin can download its sizes", (await admin(`/media/${sid}/${name}?size=linkedin`)).status === 200);
  const selfie = final.selfies[0].file.split("/")[1];
  ok("admin can't see the member's selfies", (await admin(`/media/${sid}/${selfie}`)).status === 404);
  const stranger = await account(`stranger${t}@x.com`);
  ok("a stranger can't download it", (await stranger(`/media/${sid}/${name}`)).status === 404);
  // Only the headshot shown for that person: when they choose another, the
  // earlier one is no longer the admin's to download (14 Nov).
  const other = final.shots.find((x) => x.status === "done" && x.file !== m.pick);
  if (other) {
    const otherName = other.file.split("/")[1];
    ok("admin can't download a frame the person didn't choose", (await admin(`/media/${sid}/${otherName}`)).status === 404);
    await member(`/api/shoots/${shootId}`, { method: "PATCH", body: JSON.stringify({ pickedShotId: other.id }) });
    const m2 = (await admin("/api/team")).j.team.members.find((x) => x.email === alice);
    ok("after the person chooses another, the admin gets that one and loses the earlier one", m2?.pick === other.file && (await admin(`/media/${sid}/${otherName}`)).status === 200 && (await admin(`/media/${sid}/${name}`)).status === 404, JSON.stringify([m2?.pick, other.file]));
    await member(`/api/shoots/${shootId}`, { method: "PATCH", body: JSON.stringify({ pickedShotId: final.shots.find((x) => x.file === m.pick)?.id }) });
  } else ok("(a second finished frame to test the admin's access with)", false);
  // A member's new name reaches the team page.
  await member("/api/account/preferences", { method: "POST", body: JSON.stringify({ name: "Alice Renamed" }) });
  ok("a member's change of name shows on the team page", (await admin("/api/team")).j.team.members.find((x) => x.email === alice)?.name === "Alice Renamed");
}

// 6b. More than 25 addresses at once is refused with a message, not cut short.
{
  const many = Array.from({ length: 26 }, (_, i) => `many${i}-${t}@x.com`).join(", ");
  const r = await admin("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: many }) });
  ok("26 addresses at once are refused, saying the limit", r.status === 400 && /26 addresses/.test(r.j?.error || "") && /25/.test(r.j?.error || ""), `${r.status} ${r.j?.error}`);
}

// 7. A team shoot deleted before developing gives the shoot back.
{
  const carol = `carol${t}@x.com`;
  const r = await admin("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: carol }) });
  const link = r.j.results[0].link;
  const c = await account(carol);
  const { shootId: sid } = (await c(`/api/join/${tokenOf(link)}`, { method: "POST" })).j;
  ok("while the team shoot is there, the member is told the team paid for it", (await c("/api/me")).j.user.plan.teamMember === true);
  const mid = await credits(admin);
  await c(`/api/shoots/${sid}`, { method: "DELETE" });
  ok("deleting an undeveloped team shoot returns the seat", (await credits(admin)) === mid + 1, `${mid} -> ${await credits(admin)}`);
  const m = (await admin("/api/team")).j.team.members.find((x) => x.email === carol);
  ok("the member shows as returned", m?.status === "returned", m?.status);
  ok("…and the member is no longer told their team paid for a shoot", (await c("/api/me")).j.user.plan.teamMember === false);
}

// 7a. On two teams: deleting one team's shoot leaves the other's paid for.
{
  const dee = `dee${t}@x.com`;
  const d = await account(dee);
  const first = (await admin("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: dee }) })).j.results[0].link;
  const keep = (await d(`/api/join/${tokenOf(first)}`, { method: "POST" })).j.shootId;
  const admin2 = await account(`admin2${t}@x.com`);
  await buy(admin2, "starter");
  await admin2("/api/team", { method: "POST", body: JSON.stringify({ name: "Beta Co", looks: LOOKS }) });
  const second = (await admin2("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: dee }) })).j.results[0].link;
  const drop = (await d(`/api/join/${tokenOf(second)}`, { method: "POST" })).j.shootId;
  await d(`/api/shoots/${drop}`, { method: "DELETE" });
  const me = (await d("/api/me")).j.user;
  ok("a member on two teams who deletes one team's shoot is still told the other team paid", !!keep && me.plan.teamMember === true, JSON.stringify(me.plan));
}

// 7b. Accepting an invitation to an owner address (made by someone who
// doesn't own that inbox) never gives owner access.
{
  const target = "invite-owner@example.com";
  const r = await admin("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: target }) });
  const link = r.j.results[0].link;
  const squatter = await account(target, { verify: false });
  const j = await squatter(`/api/join/${tokenOf(link)}`, { method: "POST" });
  ok("an invitation doesn't grant owner access", j.status === 200 && j.j.user.plan.tier !== "owner", JSON.stringify(j.j?.user?.plan));
  const again = (await squatter("/api/me")).j.user.plan;
  ok("nor a free shoot for the unproven address", again.tier !== "owner" && again.canDevelop === false, JSON.stringify(again));
}

// 8. With no shoots left, invites are refused.
{
  const f = await account(`broke${t}@x.com`);
  await f("/api/team", { method: "POST", body: JSON.stringify({ name: "Broke", looks: LOOKS }) });
  const r = await f("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: `someone${t}@x.com` }) });
  ok("an invite needs a shoot to give", r.j.results[0].ok === false, r.j.results[0].error);
}

// 9. An admin who deletes their account closes the team and its open links;
// a member deleting theirs before developing gives the shoot back first.
{
  const a = await account(`closer${t}@x.com`);
  await buy(a, "starter");
  await a("/api/team", { method: "POST", body: JSON.stringify({ name: "Closing", looks: LOOKS }) });
  const r = await a("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: `dan${t}@x.com, eve${t}@x.com` }) });
  const [danLink, eveLink] = r.j.results.map((x) => x.link);
  const dan = await account(`dan${t}@x.com`);
  await dan(`/api/join/${tokenOf(danLink)}`, { method: "POST" });
  const mid = await credits(a);
  await dan("/api/account/delete", { method: "POST", body: JSON.stringify({ password: "password123" }) });
  ok("a member deleting their account returns the seat", (await credits(a)) === mid + 1, `${mid} -> ${await credits(a)}`);
  const del = await a("/api/account/delete", { method: "POST", body: JSON.stringify({ password: "password123" }) });
  ok("an admin deleting their account closes the team's links", del.status === 200 && (await client()(`/api/join/${tokenOf(eveLink)}`)).status === 404);
}

// 9. A refund after the seats were spent: cancelling those invites can't
// hand the refunded credits back.
{
  const admin2 = await account(`refund-admin${t}@x.com`);
  const { j } = await admin2("/api/billing/checkout", { method: "POST", body: JSON.stringify({ packageId: "starter" }) });
  const sid = new URL(j.url).pathname.split("/").pop();
  await fetch(`${M}/mock-pay/${sid}`, { redirect: "manual" }); // paid in full, so it can be refunded
  await admin2("/api/billing/confirm", { method: "POST", body: JSON.stringify({ sessionId: sid }) });
  await admin2("/api/team", { method: "POST", body: JSON.stringify({ name: "Refunders", looks: LOOKS }) });
  const sent = (await admin2("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: [1, 2, 3].map((i) => `r${i}.${t}@x.com`).join(", ") }) })).j;
  ok("three seats spend the package", sent.results.filter((x) => x.ok).length === 3 && (await credits(admin2)) === 0, JSON.stringify(sent.results));
  await fetch(`${M}/mock-refund/${sid}`);
  const synced = (await admin2("/api/billing/sync", { method: "POST", body: "{}" })).j;
  ok("the refund finds nothing left to take back", synced.removed === 3 && (await credits(admin2)) === 0, JSON.stringify(synced));
  const members = (await admin2("/api/team")).j.team.members;
  ok("the refund withdraws the open invitations", members.filter((m) => m.status === "invited").length === 0 && members.filter((m) => m.status === "withdrawn").length === 3 && (await client()(`/api/join/${tokenOf(sent.results[0].link)}`)).status === 404, JSON.stringify(members.map((m) => m.status)));
  ok("nothing is handed back", (await credits(admin2)) === 0, String(await credits(admin2)));
  const again = await admin2("/api/billing/checkout", { method: "POST", body: JSON.stringify({ packageId: "starter" }) });
  const sid2 = new URL(again.j.url).pathname.split("/").pop();
  await fetch(`${M}/mock-pay/${sid2}`, { redirect: "manual" });
  await admin2("/api/billing/confirm", { method: "POST", body: JSON.stringify({ sessionId: sid2 }) });
  ok("a new package after a settled refund is all credits", (await credits(admin2)) === 3, String(await credits(admin2)));
}

// 9b. A refund after a colleague already accepted: their seat is no longer
// paid for until the admin buys again.
{
  const admin4 = await account(`debt-admin${t}@x.com`);
  const { j } = await admin4("/api/billing/checkout", { method: "POST", body: JSON.stringify({ packageId: "starter" }) });
  const sid = new URL(j.url).pathname.split("/").pop();
  await fetch(`${M}/mock-pay/${sid}`, { redirect: "manual" });
  await admin4("/api/billing/confirm", { method: "POST", body: JSON.stringify({ sessionId: sid }) });
  await admin4("/api/team", { method: "POST", body: JSON.stringify({ name: "Debtors", looks: LOOKS }) });
  const eve = `eve${t}@x.com`;
  const fay = `fay${t}@x.com`;
  const sent = (await admin4("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: `${eve}, ${fay}, spare2.${t}@x.com` }) })).j;
  // Fay develops her seat and shares a headshot before the refund.
  const fayC = await account(fay);
  const faySeat = (await fayC(`/api/join/${tokenOf(sent.results.find((r) => r.email === fay).link)}`, { method: "POST" })).j.shootId;
  for (let i = 0; i < 2; i++) await fayC(`/api/shoots/${faySeat}/selfies`, { method: "POST", body: JSON.stringify({ photo: await photo(40 + i) }) });
  await fayC(`/api/shoots/${faySeat}/check`, { method: "POST", body: "{}" });
  for (let w = 0; w < 60 && (await fayC(`/api/shoots/${faySeat}`)).j.shoot.status === "checking"; w++) await new Promise((r) => setTimeout(r, 250));
  await fayC(`/api/shoots/${faySeat}/generate`, { method: "POST", body: JSON.stringify({ looks: LOOKS }) });
  let fayShoot;
  for (let w = 0; w < 80; w++) {
    await new Promise((r) => setTimeout(r, 1000));
    fayShoot = (await fayC(`/api/shoots/${faySeat}`)).j.shoot;
    if (!["generating", "reviewing", "checking"].includes(fayShoot.status)) break;
  }
  const fayShot = (fayShoot?.shots || []).find((x) => x.status === "done");
  const shared = await fayC("/api/showcase", { method: "POST", body: JSON.stringify({ shootId: faySeat, shotId: fayShot?.id, name: "Fay", role: "Analyst", quote: "Great.", consent: true }) });
  ok("a colleague can share a headshot from a developed team seat", fayShoot?.status === "done" && shared.status === 200, `${fayShoot?.status} ${shared.status} ${JSON.stringify(shared.j)}`);
  const member = await account(eve);
  const seat = (await member(`/api/join/${tokenOf(sent.results.find((r) => r.email === eve).link)}`, { method: "POST" })).j.shootId;
  await member(`/api/shoots/${seat}/selfies`, { method: "POST", body: JSON.stringify({ photo: await photo(31) }) });
  await member(`/api/shoots/${seat}/check`, { method: "POST", body: "{}" });
  for (let w = 0; w < 60 && (await member(`/api/shoots/${seat}`)).j.shoot.status === "checking"; w++) await new Promise((r) => setTimeout(r, 250));
  await fetch(`${M}/mock-refund/${sid}`);
  await admin4("/api/billing/sync", { method: "POST", body: "{}" });
  const after = (await admin4("/api/team")).j.team.members;
  ok("the open invitation is withdrawn, the taken seats stay listed", after.filter((m) => m.status === "invited").length === 0 && after.some((m) => m.email === eve && m.status === "joined"), JSON.stringify(after.map((m) => [m.email === eve, m.status])));
  // The admin's team page can say what the refund changed (teamadmin.js refundNote).
  const withdrawn = after.find((m) => m.email === `spare2.${t}@x.com`);
  ok("the team page lists the invitation the refund withdrew, and when", withdrawn?.status === "withdrawn" && !!Date.parse(withdrawn.endedAt), JSON.stringify(withdrawn));
  ok("and marks the joined seat the refund left unpaid (not the developed one)", after.find((m) => m.email === eve)?.unpaid === true && !after.find((m) => m.email === fay)?.unpaid, JSON.stringify(after.map((m) => [m.email, m.status, m.unpaid])));
  ok("the colleague's shared headshot comes down with the admin's refund", (await fayC("/api/showcase/mine")).j.entry === null && (await fayC(`/showcase/${shared.j?.entry?.id}.webp`)).status === 404, JSON.stringify((await fayC("/api/showcase/mine")).j));
  const dev = await member(`/api/shoots/${seat}/generate`, { method: "POST", body: JSON.stringify({ looks: LOOKS }) });
  ok("the taken seat can't develop while the refund debt stands", dev.status === 402 && dev.j?.code === "team_unpaid", `${dev.status} ${JSON.stringify(dev.j)}`);
  {
    // Nor are its photo checks free any more: they're the colleague's own.
    const left = async () => (await member("/api/me")).j.user.plan.checksLeft;
    const before = await left();
    await member(`/api/shoots/${seat}/check`, { method: "POST", body: "{}" });
    for (let w = 0; w < 60 && (await member(`/api/shoots/${seat}`)).j.shoot.status === "checking"; w++) await new Promise((r) => setTimeout(r, 250));
    ok("an unpaid seat's photo check counts as the colleague's own", before != null && (await left()) === before - 1, `${before} → ${await left()}`);
  }
  const buy2 = await admin4("/api/billing/checkout", { method: "POST", body: JSON.stringify({ packageId: "starter" }) });
  const sid2 = new URL(buy2.j.url).pathname.split("/").pop();
  await fetch(`${M}/mock-pay/${sid2}?promo=FREE`, { redirect: "manual" });
  await admin4("/api/billing/confirm", { method: "POST", body: JSON.stringify({ sessionId: sid2 }) });
  ok("a new package settles the debt first", (await credits(admin4)) === 2, String(await credits(admin4)));
  const dev2 = await member(`/api/shoots/${seat}/generate`, { method: "POST", body: JSON.stringify({ looks: LOOKS }) });
  ok("and the seat develops again", dev2.status === 202, `${dev2.status} ${JSON.stringify(dev2.j)}`);
  ok("the team page no longer marks it unpaid once the debt is settled", !(await admin4("/api/team")).j.team.members.find((m) => m.email === eve)?.unpaid);
}

// 9c. An admin who deletes their account leaves colleagues' seats paid for:
// the credit went when the invitation was sent.
{
  const adm = await account(`gone-admin${t}@x.com`);
  await buy(adm, "starter");
  await adm("/api/team", { method: "POST", body: JSON.stringify({ name: "Leavers", looks: LOOKS }) });
  const gil = `gil${t}@x.com`;
  const sent = (await adm("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: gil }) })).j;
  const gilC = await account(gil);
  const seat = (await gilC(`/api/join/${tokenOf(sent.results[0].link)}`, { method: "POST" })).j.shootId;
  await gilC(`/api/shoots/${seat}/selfies`, { method: "POST", body: JSON.stringify({ photo: await photo(50) }) });
  await gilC(`/api/shoots/${seat}/check`, { method: "POST", body: "{}" });
  for (let w = 0; w < 60 && (await gilC(`/api/shoots/${seat}`)).j.shoot.status === "checking"; w++) await new Promise((r) => setTimeout(r, 250));
  const del = await adm("/api/account/delete", { method: "POST", body: JSON.stringify({ password: "password123" }) });
  const dev = await gilC(`/api/shoots/${seat}/generate`, { method: "POST", body: JSON.stringify({ looks: LOOKS }) });
  ok("a colleague's checked seat still develops after the admin deletes their account", del.status === 200 && dev.status === 202, `${del.status} ${dev.status} ${JSON.stringify(dev.j?.error)}`);
  const shown = (await gilC(`/api/shoots/${seat}`)).j.shoot;
  ok("…and the deleted admin's name no longer appears on it", shown?.team && !shown.team.ownerName, JSON.stringify(shown?.team));
}

// 9d. One address gets at most 3 invitation emails a day, however often it's
// invited, cancelled and invited again, or resent.
{
  const adm = await account(`cap-admin${t}@x.com`);
  await buy(adm, "starter");
  await adm("/api/team", { method: "POST", body: JSON.stringify({ name: "Cappers", looks: LOOKS }) });
  const who = `capped${t}@x.com`;
  const sends = [];
  for (let i = 0; i < 4; i++) {
    const r = (await adm("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: who }) })).j.results[0];
    sends.push(r.sent ? "sent" : r.capped ? "capped" : "no");
    const id = (await adm("/api/team")).j.team.members.find((m) => m.email === who && m.status === "invited")?.id;
    if (i < 3) await adm(`/api/team/invites/${id}`, { method: "DELETE" });
  }
  const id = (await adm("/api/team")).j.team.members.find((m) => m.email === who && m.status === "invited")?.id;
  const resend = await adm(`/api/team/invites/${id}/resend`, { method: "POST" });
  const got = (await mails()).filter((m) => m.to.includes(who)).length;
  ok("an address gets at most 3 invitation emails a day", sends.join(",") === "sent,sent,sent,capped" && resend.status === 429 && got === 3, `${sends.join(",")} resend=${resend.status} emails=${got}`);
}

// 9e. A member who deletes their account leaves the team's list without
// their name or address.
{
  const adm = await account(`scrub-admin${t}@x.com`);
  await buy(adm, "starter");
  await adm("/api/team", { method: "POST", body: JSON.stringify({ name: "Scrubbers", looks: LOOKS }) });
  const hal = `hal${t}@x.com`;
  const sent = (await adm("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: hal }) })).j;
  const halC = await account(hal);
  await halC(`/api/join/${tokenOf(sent.results[0].link)}`, { method: "POST" });
  await halC("/api/account/delete", { method: "POST", body: JSON.stringify({ password: "password123" }) });
  // A second member deletes their (undeveloped) team shoot first, then the account.
  const kit = `kit${t}@x.com`;
  const sent2 = (await adm("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: kit }) })).j;
  const kitC = await account(kit);
  const kitSeat = (await kitC(`/api/join/${tokenOf(sent2.results[0].link)}`, { method: "POST" })).j.shootId;
  await kitC(`/api/shoots/${kitSeat}`, { method: "DELETE" });
  await kitC("/api/account/delete", { method: "POST", body: JSON.stringify({ password: "password123" }) });
  ok("a member who deleted their team shoot before their account is forgotten too", !JSON.stringify((await adm("/api/team")).j.team.members).includes(kit));
  const members = (await adm("/api/team")).j.team.members;
  ok("a deleted member's name and address leave the team record", !JSON.stringify(members).includes(hal) && members.some((m) => m.status === "account_deleted" && m.name === "Deleted account"), JSON.stringify(members.map((m) => [m.email, m.status])));
}

// 9f. A refund while a colleague's photo check is running still counts that
// seat, so deleting the shoot afterwards doesn't hand the refunded credit back.
{
  const adm = await account(`checkref-admin${t}@x.com`);
  const { j } = await adm("/api/billing/checkout", { method: "POST", body: JSON.stringify({ packageId: "starter" }) });
  const sid = new URL(j.url).pathname.split("/").pop();
  await fetch(`${M}/mock-pay/${sid}`, { redirect: "manual" });
  await adm("/api/billing/confirm", { method: "POST", body: JSON.stringify({ sessionId: sid }) });
  await adm("/api/team", { method: "POST", body: JSON.stringify({ name: "Checkers", looks: LOOKS }) });
  const ivy = `ivy${t}@x.com`;
  const sent = (await adm("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: ivy }) })).j;
  const ivyC = await account(ivy);
  const seat = (await ivyC(`/api/join/${tokenOf(sent.results[0].link)}`, { method: "POST" })).j.shootId;
  await ivyC(`/api/shoots/${seat}/selfies`, { method: "POST", body: JSON.stringify({ photo: await photo(60) }) });
  const check = ivyC(`/api/shoots/${seat}/check`, { method: "POST", body: "{}" });
  for (let w = 0; w < 40 && (await ivyC(`/api/shoots/${seat}`)).j.shoot.status !== "checking"; w++) await new Promise((r) => setTimeout(r, 50));
  await fetch(`${M}/mock-refund/${sid}`);
  await adm("/api/billing/sync", { method: "POST", body: "{}" });
  await check;
  await ivyC(`/api/shoots/${seat}`, { method: "DELETE" });
  const left = await credits(adm);
  ok("a refund during a colleague's photo check doesn't hand a credit back later", left === 0, String(left));
}

// 9f2. A refund of an older package whose seats are taken, with a newer
// package's credits on the balance: no new invitation is charged while the
// taken seat is unpaid (it couldn't be accepted).
{
  const adm = await account(`owed-admin${t}@x.com`);
  const { j } = await adm("/api/billing/checkout", { method: "POST", body: JSON.stringify({ packageId: "starter" }) });
  const sid = new URL(j.url).pathname.split("/").pop();
  await fetch(`${M}/mock-pay/${sid}`, { redirect: "manual" });
  await adm("/api/billing/confirm", { method: "POST", body: JSON.stringify({ sessionId: sid }) });
  await adm("/api/team", { method: "POST", body: JSON.stringify({ name: "Owers", looks: LOOKS }) });
  const joe = `joe${t}@x.com`;
  const sent = (await adm("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: `${joe}, owed1.${t}@x.com, owed2.${t}@x.com` }) })).j;
  await (await account(joe))(`/api/join/${tokenOf(sent.results.find((r) => r.email === joe).link)}`, { method: "POST" });
  await new Promise((r) => setTimeout(r, 20)); // the second package is the newer one
  await buy(adm, "starter");
  await fetch(`${M}/mock-refund/${sid}`);
  await adm("/api/billing/sync", { method: "POST", body: "{}" });
  const before = await credits(adm);
  const inv = (await adm("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: `owed3.${t}@x.com` }) })).j;
  ok("an invitation isn't charged while a refund leaves a taken seat unpaid", before === 3 && inv?.results?.[0]?.ok === false && /unpaid/.test(inv.results[0].error) && (await credits(adm)) === 3, `${before} ${JSON.stringify(inv?.results)} → ${await credits(adm)}`);
}

// A refunded package's taken seats stay unpaid when the admin deletes their
// account; a newer seat another package paid for can still develop.
{
  const adm = await account(`delete-refund-admin${t}@x.com`);
  const order = await adm("/api/billing/checkout", { method: "POST", body: JSON.stringify({ packageId: "starter" }) });
  const sid = new URL(order.j.url).pathname.split("/").pop();
  await fetch(`${M}/mock-pay/${sid}`, { redirect: "manual" });
  await adm("/api/billing/confirm", { method: "POST", body: JSON.stringify({ sessionId: sid }) });
  await adm("/api/team", { method: "POST", body: JSON.stringify({ name: "Refund Deletion", looks: LOOKS }) });
  const seats = [];
  for (const i of [0, 1, 2, 3]) {
    if (i === 3) await buy(adm, "starter");
    const email = `delete-refund-member${i}.${t}@x.com`;
    const sent = await adm("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: email }) });
    const member = await account(email);
    const seat = (await member(`/api/join/${tokenOf(sent.j.results[0].link)}`, { method: "POST" })).j.shootId;
    seats.push({ member, seat });
  }
  for (const i of [0, 3]) {
    const { member, seat } = seats[i];
    await member(`/api/shoots/${seat}/selfies`, { method: "POST", body: JSON.stringify({ photo: await photo(80 + i) }) });
    await member(`/api/shoots/${seat}/check`, { method: "POST", body: "{}" });
    for (let w = 0; w < 60 && (await member(`/api/shoots/${seat}`)).j.shoot.status === "checking"; w++) await new Promise((r) => setTimeout(r, 250));
  }
  await fetch(`${M}/mock-refund/${sid}`);
  await adm("/api/billing/sync", { method: "POST", body: "{}" });
  const develop = ({ member, seat }) => member(`/api/shoots/${seat}/generate`, { method: "POST", body: JSON.stringify({ looks: LOOKS }) });
  const before = await develop(seats[0]);
  ok("a refunded package's older team seat is unpaid before admin deletion", before.status === 402 && before.j?.code === "team_unpaid", `${before.status} ${JSON.stringify(before.j)}`);
  const del = await adm("/api/account/delete", { method: "POST", body: JSON.stringify({ password: "password123" }) });
  const unpaid = await develop(seats[0]);
  const paid = await develop(seats[3]);
  ok("admin deletion keeps the refunded package's seat unpaid", del.status === 200 && unpaid.status === 402 && unpaid.j?.code === "team_unpaid", `${del.status} ${unpaid.status} ${JSON.stringify(unpaid.j)}`);
  ok("another package's newer team seat still develops after admin deletion", paid.status === 202, `${paid.status} ${JSON.stringify(paid.j?.error)}`);
}

// 9g. Each address counts towards the hourly invite limit, however they're batched.
{
  const adm = await account(`batch-admin${t}@x.com`);
  await buy(adm, "starter");
  await adm("/api/team", { method: "POST", body: JSON.stringify({ name: "Batchers", looks: LOOKS }) });
  const list = (n, k) => Array.from({ length: n }, (_, i) => `b${k}-${i}.${t}@x.com`).join(", ");
  await adm("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: list(25, 1) }) });
  const second = (await adm("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: list(6, 2) }) })).j.results;
  ok("the 31st address in an hour is refused, across batches", /lot of invites in one hour/.test(second[5]?.error || "") && !/lot of invites/.test(second[4]?.error || ""), JSON.stringify(second.map((r) => r.error || "ok")));
}

// 9h. An account confirmed only by a team invitation keeps its team shoot
// when the address's inbox resets the password from another device: it's a
// member's paid seat, and the admin mustn't win the seat back this way.
{
  const adm = await account(`squat-admin${t}@x.com`);
  await buy(adm, "starter");
  await adm("/api/team", { method: "POST", body: JSON.stringify({ name: "Squatters", looks: LOOKS }) });
  const vic = `victim${t}@x.com`;
  const sent = (await adm("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: vic }) })).j;
  const squatter = await account(vic, { verify: false });
  const seat = (await squatter(`/api/join/${tokenOf(sent.results[0].link)}`, { method: "POST" })).j.shootId;
  await squatter(`/api/shoots/${seat}/selfies`, { method: "POST", body: JSON.stringify({ photo: await photo(70) }) });
  const before = await credits(adm);
  const owner = client();
  await owner("/api/auth/password/forgot", { method: "POST", body: JSON.stringify({ email: vic }) });
  await new Promise((r) => setTimeout(r, 800));
  const link = (await mails()).filter((m) => m.to.includes(vic)).flatMap((m) => m.links).findLast((l) => l.includes("/reset?token="));
  const reset = await owner("/api/auth/password/reset", { method: "POST", body: JSON.stringify({ token: new URL(link).searchParams.get("token"), password: "the-real-owner-1" }) });
  const left = (await owner("/api/shoots")).j?.shoots || [];
  ok("an invitation-confirmed account reset from another device keeps its team shoot, and the admin gains no credit", !!seat && reset.status === 200 && left.length === 1 && (await credits(adm)) === before, `${reset.status} shoots=${left.length} credits ${before}->${await credits(adm)}`);
}

// 9i. An invitation is for an inbox, however its address is written (D-08):
// another spelling of it (case, Gmail dots, +tag) can accept once that
// account has confirmed its own address, and can't be invited a second time.
{
  const adm = await account(`inbox-admin${t}@x.com`);
  await buy(adm, "starter");
  await adm("/api/team", { method: "POST", body: JSON.stringify({ name: "Inboxes", looks: LOOKS }) });
  const invited = `Jo.Smith.${t}@gmail.com`;
  const sent = (await adm("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: invited }) })).j.results[0];
  const before = await credits(adm);
  const again = (await adm("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: `josmith${t}+team@gmail.com` }) })).j.results[0];
  ok("another spelling of an invited inbox isn't invited (or charged) again", again.ok === false && again.error.includes(`(as ${invited.toLowerCase()})`) && (await credits(adm)) === before, JSON.stringify(again));
  const self = (await adm("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: `INBOX-ADMIN${t}@x.com` }) })).j.results[0];
  ok("another spelling of the admin's own address is refused as their own", self.ok === false && /your own address/.test(self.error), JSON.stringify(self));
  const variant = `josmith${t}@gmail.com`;
  const jo = await account(variant, { verify: false });
  const page = (await jo(`/api/join/${tokenOf(sent.link)}`)).j;
  ok("the invitation page knows it's the same inbox", page.sameInbox === true && page.email === invited.toLowerCase(), JSON.stringify(page));
  ok("the invitation page says to confirm the address before starting", page.confirmNeeded === "code", JSON.stringify(page.confirmNeeded));
  const early = await jo(`/api/join/${tokenOf(sent.link)}`, { method: "POST" });
  ok("another spelling can't accept before confirming its address", early.status === 403 && /first confirm that address/.test(early.j?.error || ""), `${early.status} ${early.j?.error}`);
  await jo("/api/auth/verify", { method: "POST", body: JSON.stringify({ created: true, token: await verifyToken(variant) }) });
  const ready = (await jo(`/api/join/${tokenOf(sent.link)}`)).j;
  ok("once confirmed, the invitation page offers to start", ready.sameInbox === true && !("confirmNeeded" in ready), JSON.stringify(ready));
  const r = await jo(`/api/join/${tokenOf(sent.link)}`, { method: "POST" });
  ok("once confirmed, another spelling of the inbox accepts it", r.status === 200 && !!r.j.shootId, `${r.status} ${JSON.stringify(r.j)}`);
  const other = await account(`josmith${t}@x.com`);
  const sent2 = (await adm("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: `jo.smith${t}@x.com` }) })).j.results[0];
  const no = await other(`/api/join/${tokenOf(sent2.link)}`, { method: "POST" });
  ok("outside Gmail, dots still make a different address", no.status === 403 && (await other(`/api/join/${tokenOf(sent2.link)}`)).j.sameInbox === false, `${no.status} ${no.j?.error}`);
  // Outside Gmail a +tag can be someone else's inbox (or a catch-all): a
  // confirmed bob+x@ can't take an invitation sent to bob@.
  const sent3 = (await adm("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: `bob${t}@corp.example` }) })).j.results[0];
  const tagged = await account(`bob${t}+mallory@corp.example`);
  const taken = await tagged(`/api/join/${tokenOf(sent3.link)}`, { method: "POST" });
  ok("outside Gmail, a +tag address can't accept another address's invitation", taken.status === 403 && taken.j?.code === "invite_other_email" && (await tagged(`/api/join/${tokenOf(sent3.link)}`)).j.sameInbox === false, `${taken.status} ${taken.j?.code}`);
}

// 9j. The team page says when people who joined earlier have other looks
// (they keep theirs: D-02), so it doesn't claim everyone gets the new one.
{
  const adm = await account(`vary-admin${t}@x.com`);
  await buy(adm, "starter");
  await adm("/api/team", { method: "POST", body: JSON.stringify({ name: "Varied", looks: LOOKS }) });
  const who = `vary${t}@x.com`;
  const sent = (await adm("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: who }) })).j.results[0];
  await (await account(who))(`/api/join/${tokenOf(sent.link)}`, { method: "POST" });
  const same = (await adm("/api/team")).j.team;
  const renamed = (await adm("/api/team", { method: "POST", body: JSON.stringify({ name: "Varied Corp", looks: LOOKS }) })).j.team;
  const changed = (await adm("/api/team", { method: "POST", body: JSON.stringify({ name: "Varied Corp", looks: [{ backdrop: "library", outfit: "camel-knit" }] }) })).j.team;
  ok("the team page flags looks that vary only after a look change", !same.looksVary && !renamed.looksVary && changed.looksVary === true, JSON.stringify([same.looksVary, renamed.looksVary, changed.looksVary]));
}

// 9k. The 100-invitation cap counts only live invitations (invited or
// joined): cancelled, withdrawn, expired and returned ones gave their shoot
// back. Run in-process on a throwaway store (100 invites through the API
// would take hours of the hourly limit).
{
  const os = await import("node:os"), fs = await import("node:fs"), path = await import("node:path");
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "kh-cap-"));
  const storage = await import("../../lib/storage.js");
  const teamsLib = await import("../../lib/teams.js");
  const uid = "usr_capadmin";
  const owner = { id: uid, name: "Cap Admin", email: `cap-live${t}@x.com`, credits: 5, createdAt: new Date().toISOString(), emailVerified: true };
  await storage.putJSON(`users/id/${uid}.json`, owner);
  const team = await teamsLib.saveTeam(owner, { name: "Cappers Live", looks: LOOKS });
  const fill = (statuses) => storage.updateJSON(`teams/${team.id}.json`, (tm) => {
    const invites = {};
    statuses.forEach((status, i) => (invites[`inv_${status}${i}`] = { id: `inv_${status}${i}`, email: `${status}${i}@x.com`, token: `tok_${status}_${i}_xxxxxxxxxxxxxxxxxxxx`, status, invitedAt: new Date().toISOString(), charged: false }));
    return { ...tm, invites };
  });
  const ended = ["cancelled", "expired", "returned"];
  const fresh = () => storage.getJSON(`users/id/${uid}.json`);
  await fill(Array.from({ length: 120 }, (_, i) => ended[i % 3]));
  const afterEnded = await teamsLib.invite(await fresh(), `new-live${t}@x.com`).then(() => true, (e) => e.message);
  ok("cancelled, expired and returned invitations don't count toward the 100 cap", afterEnded === true, String(afterEnded));
  await fill([...Array.from({ length: 60 }, () => "invited"), ...Array.from({ length: 40 }, () => "joined"), ...ended]);
  const full = await teamsLib.invite(await fresh(), `one-more${t}@x.com`).then(() => "accepted", (e) => `${e.code}: ${e.message}`);
  ok("100 live invitations (invited or joined) reach the cap", full.startsWith("invite_max: A team can have up to 100 people invited or joined at once."), full);
  // Inviting and cancelling over and over stops at 300 stored invitations.
  await fill(Array.from({ length: 300 }, (_, i) => ended[i % 3]));
  const looped = await teamsLib.invite(await fresh(), `loop${t}@x.com`).then(() => "accepted", (e) => `${e.code}: ${e.message}`);
  ok("300 invitations in all (even if ended) stop further invites", looped.startsWith("invite_max: This team has sent a lot of invitations."), looped);
  // Two invitations at once with one place left: the cap is checked inside the
  // save, so only one gets in (and the other's shoot is given back).
  await fill(Array.from({ length: 99 }, () => "invited"));
  await storage.updateJSON(`users/id/${uid}.json`, (u) => ({ ...u, credits: 5 }));
  const both = await Promise.all([`race-a${t}@x.com`, `race-b${t}@x.com`].map(async (e) => teamsLib.invite(await fresh(), e).then(() => "ok", (err) => err.code)));
  const live = Object.values((await storage.getJSON(`teams/${team.id}.json`)).invites).filter((i) => i.status === "invited").length;
  ok("two invitations at once can't pass the 100 cap", both.filter((x) => x === "ok").length === 1 && both.includes("invite_max") && live === 100 && (await fresh()).credits === 4, JSON.stringify({ both, live, credits: (await fresh()).credits }));
  // An account from before confirmation existed (no emailVerified flag) counts
  // as confirmed elsewhere, but can't take another spelling's invitation: the
  // admin sends it to its own address.
  const legacy = { id: "usr_legacy", email: `jo.legacy${t}@gmail.com`, createdAt: "2026-01-01T00:00:00.000Z" };
  // What it's told to do works: the admin cancels the invitation to the other
  // spelling (told how when inviting this one), then invites this address.
  await fill([]);
  await teamsLib.invite(await fresh(), `jolegacy${t}@gmail.com`);
  const second = await teamsLib.invite(await fresh(), `jo.legacy${t}@gmail.com`).then(() => "accepted", (e) => e.message);
  ok("inviting another spelling of a waiting invitation says to cancel that one first", second === `jo.legacy${t}@gmail.com is already on the team (as jolegacy${t}@gmail.com). To invite this address instead, cancel that invitation first.`, second);
  await storage.updateJSON(`teams/${team.id}.json`, (tm) => ({ ...tm, invites: Object.fromEntries(Object.entries(tm.invites).map(([k, i]) => [k, { ...i, status: "cancelled" }])) }));
  const exact = await teamsLib.invite(await fresh(), `jo.legacy${t}@gmail.com`).then((r) => r.invite.email, (e) => e.message);
  ok("after cancelling it, the old account's own address can be invited (and accepted)", exact === `jo.legacy${t}@gmail.com` && teamsLib.inviteFor({ id: "usr_legacy", email: `jo.legacy${t}@gmail.com` }, exact) === true, exact);
  // A refund-withdrawn invitation is marked re-invited (and hidden) once the
  // same inbox, however it's spelled, was invited again, whatever happened
  // after; an earlier invitation doesn't count.
  const now = Date.now();
  const at = (m) => new Date(now + m * 60000).toISOString();
  await storage.updateJSON(`teams/${team.id}.json`, (tm) => ({ ...tm, invites: {
    inv_old: { id: "inv_old", email: `g.g${t}@gmail.com`, token: "tok_old_xxxxxxxxxxxxxxxxxxxxxxxx", status: "invited", invitedAt: at(-10), charged: false },
    inv_w: { id: "inv_w", email: `gg${t}@gmail.com`, token: "tok_w_xxxxxxxxxxxxxxxxxxxxxxxxxx", status: "cancelled", withdrawnByRefund: true, invitedAt: at(0), endedAt: at(1), charged: true },
    inv_w2: { id: "inv_w2", email: `solo${t}@x.com`, token: "tok_w2_xxxxxxxxxxxxxxxxxxxxxxxxx", status: "cancelled", withdrawnByRefund: true, invitedAt: at(0), endedAt: at(1), charged: true },
    inv_new: { id: "inv_new", email: `G.G${t}+team@gmail.com`, token: "tok_new_xxxxxxxxxxxxxxxxxxxxxxxx", status: "expired", invitedAt: at(5), charged: false },
  } }));
  const st = await teamsLib.teamStatus(await fresh());
  const row = (id) => st.members.find((m) => m.id === id);
  // …and stays marked when the re-invited person deletes their account.
  await storage.updateJSON(`teams/${team.id}.json`, (tm) => ({ ...tm, invites: { ...tm.invites, inv_new: { ...tm.invites.inv_new, status: "joined", userId: "usr_gone" }, inv_old: { ...tm.invites.inv_old, status: "cancelled", withdrawnByRefund: true, endedAt: at(-9) } } }));
  await teamsLib.forgetMember(team.id, "usr_gone");
  const gone = (await teamsLib.teamStatus(await fresh())).members;
  ok("…and stays hidden after the re-invited person deletes their account", gone.find((m) => m.id === "inv_w")?.reinvited === true && gone.find((m) => m.id === "inv_new")?.status === "account_deleted", JSON.stringify(gone.map((m) => [m.id, m.status, m.reinvited || false])));
  // Names (team and shoot): no right-to-left overrides or invisible characters;
  // the joiners and tags that emoji and some languages need stay.
  const ct = (s) => teamsLib.cleanText(s).trim();
  ok("names drop overrides and invisible characters, keep what emoji and languages need", ct("Team\u202eA") === "TeamA" && ct("a\u0007b\u2028c") === "a b c" && ct("Jo\u00adhn") === "John" && ct("Fam \u{1F468}\u200d\u{1F469}") === "Fam \u{1F468}\u200d\u{1F469}" && ct("\u0645\u06cc\u200c\u062e") === "\u0645\u06cc\u200c\u062e" && ct("\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}") === "\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}" && ct("a\u061cb\u2060c\u0085d") === "abc d");
  ok("names with nothing visible count as empty; stray tag characters go, flags stay", ct("\u200c") === "" && ct("\u200d") === "" && ct("\u{E0041}\u{E0042}\u{E0043}") === "" && ct("A\u{E0041}B") === "AB" && ct("Go \u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}!") === "Go \u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}!");
  ok("Hangul fillers and the braille blank count as nothing", ct("\u3164") === "" && ct("\u2800") === "" && ct("A\u3164B") === "AB");
  const flagged = teamsLib.cleanName("A".repeat(55) + "\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}");
  ok("cutting a name to 60 never leaves half a flag or half an emoji", !/[\u{E0020}-\u{E007F}]/u.test(flagged) && [...flagged].length <= 60 && !/[\ud800-\udbff]$/.test(teamsLib.cleanName("A".repeat(59) + "\u{1F680}")), JSON.stringify(flagged));
  await storage.updateJSON(`teams/${team.id}.json`, (tm0) => ({ ...tm0, name: "Old\u202e Name" }));
  ok("a team name saved before the cleaning rule is cleaned when read", (await teamsLib.getTeam(team.id)).name === "Old Name");
  // The first invitation email gets the cleaned name too (invite() returns the cleaned team).
  await storage.updateJSON(`users/id/${uid}.json`, (u0) => ({ ...u0, credits: 5 }));
  await storage.updateJSON(`teams/${team.id}.json`, (tm0) => ({ ...tm0, invites: {}, name: "Dirty\u202e\u3164 Name" }));
  const firstInvite = await teamsLib.invite(await fresh(), `first-clean${t}@x.com`);
  ok("the first invitation goes out with the cleaned team name", firstInvite.team.name === "Dirty Name", JSON.stringify(firstInvite.team.name));
  // Names are cut between whole characters as people see them (never through a
  // flag, a family emoji, an accent or a keycap), within 60 code points.
  const cuts = ["\u{1F468}\u200d\u{1F469}\u200d\u{1F467}", "\u{1F1FA}\u{1F1F8}", "\u2764\ufe0f", "\u{1F44D}\u{1F3FD}", "1\ufe0f\u20e3", "\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}"];
  const cutOk = cuts.every((g) => [57, 58, 59].every((n) => { const out = teamsLib.cleanName("a".repeat(n) + g); const tail = out.slice(n); return (tail === "" || tail === g) && [...out].length <= 60; }));
  ok("cutting a name to 60 never goes through a flag, a family emoji, an accent or a keycap", cutOk);
  ok("a pile of combining marks longer than the limit is cut, not emptied", teamsLib.cleanName("e" + "\u0301".repeat(70)) !== "" && [...teamsLib.cleanName("e" + "\u0301".repeat(70))].length <= 60);
  const ownerClean = teamsLib.cleanTeam({ name: "A", ownerName: "\u3164\u3164" }).ownerName === "" && teamsLib.cleanTeam({ name: "A", ownerName: "Ada\u202e" }).ownerName === "Ada";
  const teamsSrc = (await import("node:fs")).readFileSync(new URL("../../lib/teams.js", import.meta.url), "utf8");
  ok("a team's admin name is cleaned when read; the joiner's shoot name keeps the word headshot; members' names are cleaned", ownerClean && teamsSrc.includes('cleanName(`${cleanName(team.name, 50) || "Team"} headshot`)') && teamsSrc.includes("name: cleanName(user.name, 80) || null"));
  const fam = teamsLib.cleanName("\u{1F468}" + "\u200d\u{1F469}".repeat(60), 60);
  ok("a cut never leaves a joiner at the end, and a name can't start or end with one", !/[\u200c\u200d]$/.test(fam) && fam.isWellFormed() && teamsLib.cleanName("A\u200d") === "A" && teamsLib.cleanName("\u200cAda") === "Ada", JSON.stringify([fam.length, teamsLib.cleanName("A\u200d")]));
  const tm = await teamsLib.saveTeam(await fresh(), { name: "Acme\u202e\u061c Legal", looks: LOOKS });
  // Contact form: 20 failed bot checks from a network stop further ones
  // reaching Cloudflare this hour; other networks aren't affected.
  const contactLib = await import("../../lib/contact.js");
  for (let i = 0; i < 20; i++) await contactLib.noteBotFail(`203.0.113.${t % 50}`);
  ok("contact: 20 failed bot checks from one network stop further ones", (await contactLib.botAtLimit(`203.0.113.${t % 50}`)) === true && (await contactLib.botAtLimit(`203.0.113.${(t % 50) + 100}`)) === false);
  ok("team names (which become members' shoot names) are cleaned the same way", tm.name === "Acme Legal", JSON.stringify(tm.name));
  ok("a withdrawn invitation re-invited under another spelling is marked, whatever became of the new one", row("inv_w")?.status === "withdrawn" && row("inv_w")?.reinvited === true && row("inv_w2")?.status === "withdrawn" && !row("inv_w2")?.reinvited, JSON.stringify([row("inv_w"), row("inv_w2")]));
  ok("an old account without a confirmation flag can't accept another spelling's invitation", teamsLib.inviteFor(legacy, `jolegacy${t}@gmail.com`) === false && teamsLib.inviteFor(legacy, legacy.email) === true && teamsLib.variantBlock(legacy) === "exact" && teamsLib.variantBlock({ ...legacy, emailVerified: false }) === "code" && teamsLib.inviteFor({ ...legacy, emailVerified: true }, `jolegacy${t}@gmail.com`) === true);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
}

// 10. A team seat is paid for by the admin: the member's free photo checks
// don't gate it and aren't spent on it.
{
  const admin3 = await account(`seat-admin${t}@x.com`);
  await buy(admin3, "starter");
  await admin3("/api/team", { method: "POST", body: JSON.stringify({ name: "Seaters", looks: LOOKS }) });
  const dana = `dana${t}@x.com`;
  const member = await account(dana);
  const checksLeft = async () => (await member("/api/me")).j.user.plan.checksLeft;
  const settled = async (id) => { for (let w = 0; w < 60 && (await member(`/api/shoots/${id}`)).j.shoot.status === "checking"; w++) await new Promise((r) => setTimeout(r, 250)); };
  await admin3("/api/team/invites", { method: "POST", body: JSON.stringify({ emails: dana }) });
  const inv = (await admin3("/api/team")).j.team.members.find((m) => m.email === dana);
  const link = (await admin3(`/api/team/invites/${inv.id}/link`)).j.link;
  const seat = (await member(`/api/join/${tokenOf(link)}`, { method: "POST" })).j.shootId;
  await member(`/api/shoots/${seat}/selfies`, { method: "POST", body: JSON.stringify({ photo: await photo(22) }) });
  const before = await checksLeft();
  const first = await member(`/api/shoots/${seat}/check`, { method: "POST", body: "{}" });
  await settled(seat);
  ok("checking a paid team seat doesn't spend the member's free checks", [200, 202].includes(first.status) && (await checksLeft()) === before, `${first.status} ${before} -> ${await checksLeft()}`);
  // Dana then uses up her free checks on a draft of her own.
  const own = (await member("/api/shoots", { method: "POST", body: "{}" })).j.shoot.id;
  await member(`/api/shoots/${own}/selfies`, { method: "POST", body: JSON.stringify({ photo: await photo(21) }) });
  let last;
  for (let i = 0; i < 7; i++) {
    last = await member(`/api/shoots/${own}/check`, { method: "POST", body: "{}" });
    await settled(own);
  }
  // Her own free shoot isn't used yet, so a seventh comes from the daily
  // allowance before the free shoot (check-gate-tests.js), not her free checks.
  ok("her own seventh check comes from the daily allowance, not her free checks", last.status === 200 && (await checksLeft()) === 0, `${last.status} ${JSON.stringify(last.j?.error)}`);
  const again = await member(`/api/shoots/${seat}/check`, { method: "POST", body: "{}" });
  await settled(seat);
  ok("the paid team seat can still be checked", [200, 202].includes(again.status), `${again.status} ${JSON.stringify(again.j)}`);
}

// 11. The admin's pages: changing the look warns that people who already
// joined keep theirs, a refund's effect on the team is described, and the
// copy promises each person's chosen headshot, which is what the admin can
// download (teamadmin.js shows and downloads each member's pick only).
{
  const fs = await import("node:fs");
  const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
  const admin = read("public/js/views/teamadmin.js");
  ok("changing the look warns when people already joined", /id="lookWarn"/.test(admin) && admin.includes("They keep the look they started with. Only people who join from now on get the new look.") && admin.includes("Team saved. People who already joined keep the ${kept()} they started with.") && admin.includes('"look"'));
  ok("changing the name warns too, and says which name they keep", admin.includes("They keep the team name ${joined === 1 ? \"their shoot was\" : \"their shoots were\"} set up with. Only people who join from now on get the new name.") && admin.includes("They keep the look and team name they started with. Only people who join from now on get the new look and name.") && /nameChanged\(\) \? "team name"/.test(admin) && /\$\("#teamName"\)\.addEventListener\("input", \(\) => \{[^}]*keptNote\(\)/.test(admin));
  ok("the heading doesn't say everyone gets a look people who joined earlier don't", admin.includes('${t.looksVary ? "New joiners get" : "Everyone gets"}'));
  ok("the join page accepts the same inbox written differently", read("public/js/views/join.js").includes("me.email.toLowerCase() === inv.email || inv.sameInbox"));
  const join = read("public/js/views/join.js");
  ok("the join page says to confirm (or ask for a new invitation) before offering to start", join.indexOf('inv.confirmNeeded === "code"') > 0 && join.indexOf('inv.confirmNeeded === "exact"') > 0 && join.indexOf('inv.confirmNeeded === "code"') < join.indexOf('id="accept"') && join.includes('href="/app/account"') && join.includes("to cancel it and invite ${me.email} instead"));
  ok("a withdrawn invitation whose address was invited again isn't shown", admin.includes("const reinvited = (t, m) => m.status === \"withdrawn\" && !!m.reinvited;") && admin.includes("const shownMembers = (t) => t.members.filter((m) => !reinvited(t, m));") && admin.includes("const people = ordered(shownMembers(t));") && admin.includes("${people.map((m) =>") && admin.includes("const live = people.filter((m) => !ENDED.includes(m.status));") && admin.includes("People <span class=\"mono muted\">${live.length}</span>") && /m\.status === "withdrawn" && !reinvited\(t, m\)/.test(admin));
  // 27 Nov (D27-3): the 30-second refresh repaints the invite box empty, so it
  // waits while addresses are typed there (also when focus has moved on).
  ok("the team page's refresh keeps addresses typed in the invite box", /setInterval\(async \(\) => \{\s*(\/\/[^\n]*\n\s*)*if \(document\.hidden \|\| document\.activeElement\?\.id === "emails" \|\| \$\("#emails"\)\?\.value\.trim\(\)\) return;/.test(admin));
  ok("the team page describes what a refund changed", admin.includes("Your refund changed your team.") && admin.includes("Withdrawn · refund") && admin.includes("Unpaid since your refund"));
  const copy = ["public/js/views/team.js", "public/js/shared/faq.js", "public/js/views/account.js", "public/js/views/teamadmin.js", "lib/prerendered.js"].map(read).join("\n");
  ok("no page promises the admin everyone's finished headshots", !/everyone's finished headshots|Download everyone's headshots|download everyone's headshots|you'll see their finished headshots/.test(copy));
  const told = ["public/js/views/legal.js", "public/js/views/join.js", "lib/mail.js"].map(read).join("\n");
  ok("privacy, join page and invite email say the admin sees the headshot the person chooses", !/(your|their) finished headshots/.test(told) && told.includes("can view and download the headshot you choose") && told.includes("will see and can download the headshot you choose (or our pick of your best until you do).") && told.includes("sees`} the headshot you choose (or our pick of your best until you do).") && !told.includes("only the headshot you choose"));
  ok("the copy promises each person's chosen headshot", read("public/js/views/team.js").includes("Download each person's chosen headshot") && read("public/js/shared/faq.js").includes("download each person's chosen headshot"));
}

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
