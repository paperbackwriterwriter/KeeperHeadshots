// Stripe Checkout for one-time shoot packages.
//
// A purchase adds credits (one per shoot) to the buyer's account. Credits are
// granted from three places, all idempotent via a write-once record per
// Checkout Session:
//   1. confirm() — when the buyer lands back on the dashboard after paying
//   2. sync()    — on later dashboard visits, in case they closed the tab
//   3. the webhook, if STRIPE_WEBHOOK_SECRET is configured

import Stripe from "stripe";
import { users, shoots as shootStore, accountDeleting, id } from "./store.js";
import { mapLimit } from "./collections.js";
import { unlocksPreviews, keepCredits } from "./preview.js";
import * as showcase from "./showcase.js";
import * as reviews from "./reviews.js";
import * as teams from "./teams.js";
import { createJSON, getJSON, putJSON, updateJSON, del, UNCHANGED } from "./storage.js";
import { offerFor, isPreviewOffer, keepPlusPrice, MAX_LOOKS } from "../public/js/shared/catalog.js";
import { track } from "./meta.js";
import { recordStep, recordRefund, reverseRefund, countedAccount } from "./stats.js";
import { creditLots } from "./plan.js";

let stripe;
const client = () => {
  if (stripe) return stripe;
  // STRIPE_API_BASE is only for local QA against scripts/dev/mock-ai.js.
  const base = process.env.STRIPE_API_BASE ? new URL(process.env.STRIPE_API_BASE) : null;
  stripe = new Stripe(process.env.STRIPE_SECRET_KEY, base ? { host: base.hostname, port: Number(base.port), protocol: base.protocol.replace(":", "") } : {});
  return stripe;
};
// Live payments only on the live site; test-mode keys only on previews and
// local copies. A key in the wrong place turns payments off (and is logged
// once, which reaches the alert email) rather than taking a real card on a
// preview or a fake one on the live site.
const secretMode = () => (/^(sk|rk)_live_/.test(process.env.STRIPE_SECRET_KEY || "") ? "live" : "test");
const warned = new Set();
function keyAllowed() {
  const env = process.env.VERCEL_ENV;
  // Anything but the live site (a preview, a local copy) takes test keys only (23 Nov).
  const ok = env === "production" ? secretMode() === "live" : secretMode() === "test";
  if (!ok && !warned.has(`${env}:${secretMode()}`)) {
    warned.add(`${env}:${secretMode()}`);
    console.error(`[billing] a ${secretMode()}-mode Stripe key is set on ${env || "a local copy"}; payments are off there`);
  }
  return ok;
}
export const billingEnabled = () => !!process.env.STRIPE_SECRET_KEY && keyAllowed();
export const stripeMode = () => (billingEnabled() ? secretMode() : null);

// The account's email changed (owner, 9 Dec): Stripe's receipts follow it.
export async function updateCustomerEmail(user) {
  if (!billingEnabled() || !user?.stripeCustomerId) return;
  await client().customers.update(user.stripeCustomerId, { email: user.email });
}

async function ensureCustomer(user) {
  if (user.stripeCustomerId) return user.stripeCustomerId;
  // One customer per account even when two checkouts start at once: Stripe
  // returns the same customer for the same idempotency key, and the first
  // stored id wins.
  const customer = await client().customers.create({ email: user.email, name: user.name, metadata: { userId: user.id } }, { idempotencyKey: `customer-${user.id}` });
  let stored = customer.id;
  await users.update(user.id, (u) => {
    if (!u.stripeCustomerId) u.stripeCustomerId = customer.id;
    stored = u.stripeCustomerId;
  });
  return stored;
}

// Stripe's publishable key (pk_...). It's public by design; when it's set,
// checkout is embedded in our own page instead of redirecting to Stripe.
// Only when it's the same mode as the secret key (else checkout uses Stripe's
// hosted page, which needs only the secret key).
export const stripePublishableKey = () => {
  const pk = process.env.STRIPE_PUBLISHABLE_KEY || "";
  const m = /^pk_(live|test)_\w+$/.exec(pk);
  return m && billingEnabled() && m[1] === secretMode() ? pk : null;
};

// embedded: Stripe's payment form inside our /app/buy page (returns a client
// secret for Stripe.js); otherwise Stripe's hosted page (returns its URL).
// Either way the customer comes back to /app?checkout=success, which confirms
// the payment and grants the shoots (the webhook does too).
//
// A preview offer (catalog PREVIEW_OFFERS) is bought for one free-preview
// shoot (`shootId`, checked by the caller): it unlocks that shoot and may add
// looks to it, and the buyer comes back to that shoot.
// The promotion code as Stripe knows it ({ code, percentOff, amountOff, expiresAt }), or null.
export async function promotionCode(code) {
  const page = await client().promotionCodes.list({ code, active: true, limit: 1 });
  const p = page.data?.[0];
  if (!p) return null;
  return { code: p.code, percentOff: p.coupon?.percent_off ?? null, amountOff: p.coupon?.amount_off ?? null, expiresAt: p.expires_at ? new Date(p.expires_at * 1000).toISOString() : null };
}

// Stripe's payment form, styled to match the site (public/css/app.css:
// --paper-50 background, --flash-500 button). Stripe offers a fixed list of
// fonts; Inter is the closest to the site's Figtree.
export const CHECKOUT_BRANDING = {
  background_color: "#fbf8f2",
  button_color: "#7a2e2e",
  border_style: "rounded",
  font_family: "inter",
};
// The site's square icon (public/apple-touch-icon.png), fetched by Stripe from
// the live site: Stripe allows it on its own hosted page only, not on a form
// embedded in ours (where the site's header already shows the logo).
const CHECKOUT_ICON = { type: "url", url: "https://keeperheadshots.com/apple-touch-icon.png" };

export async function createCheckout(user, packageId, origin, { gpc = false, embedded = false, shootId = null, shotId = null, toTeam = false, browser = {} } = {}) {
  const pkg = offerFor(packageId);
  if (!pkg) throw Object.assign(new Error("That package doesn't exist."), { status: 400 });
  const offer = isPreviewOffer(pkg.id);
  if (offer && !shootId) throw Object.assign(new Error("Choose the shoot to keep first."), { status: 400 });
  // A package bought from the team page goes back there.
  const back = offer ? `${origin}/app/shoot/${shootId}` : toTeam ? `${origin}/app/team` : `${origin}/app`;
  // "Keep them all" after keeping a pick from the same shoot: what was paid
  // for the pick counts toward it (owner, 16 Nov; catalog keepPlusPrice).
  // Recorded on the session (keepCredit, cents) for the payment's records; a
  // refund of either purchase is still its own (reconcileRefund).
  const plus = pkg.id === "keep-plus" ? keepPlusPrice(keepCredits(user)[shootId]) : null;
  const price = plus ? plus.price : pkg.price;
  const credit = plus?.credit ? Math.round(plus.credit * 100) : 0;
  const customer = await ensureCustomer(user);
  const params = {
    mode: "payment",
    customer,
    client_reference_id: user.id,
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: Math.round(price * 100),
          product_data: { name: `Keeper Headshots — ${pkg.name}${credit ? ` (${plus.note})` : ""}`, description: offer ? pkg.features.join(" · ") : `${pkg.shoots} headshot shoots (up to ${pkg.shoots * 8} headshots)` },
        },
      },
    ],
    metadata: { userId: user.id, packageId: pkg.id, shoots: String(pkg.shoots || 0), ...(offer ? { shootId, looks: String(pkg.looks || 0), ...(shotId ? { shotId } : {}), ...(credit ? { keepCredit: String(credit) } : {}) } : {}), ...(gpc ? { gpc: "1" } : {}),
      // The buyer's browser details (lib/meta.js browserDetails), for the
      // Purchase sent to Meta when the payment is confirmed.
      ...Object.fromEntries(Object.entries(browser).map(([k, v]) => [`meta_${k}`, v])) },
    // Promotion codes are created in the Stripe dashboard (Product catalog →
    // Coupons); the payment form shows an "Add promotion code" field.
    allow_promotion_codes: true,
    // An offer is for a preview as it is now: a page left open for a day
    // shouldn't take a payment after the shoot was unlocked another way.
    ...(offer ? { expires_at: Math.floor(Date.now() / 1000) + 60 * 60 } : {}),
    ...(embedded
      ? { ui_mode: "embedded_page", return_url: `${back}?checkout=success&session_id={CHECKOUT_SESSION_ID}` }
      : { success_url: `${back}?checkout=success&session_id={CHECKOUT_SESSION_ID}`, cancel_url: `${back}?checkout=cancelled` }),
  };
  // The payment form in the site's own colours (owner's request, 14 Nov):
  // ivory background, oxblood button, rounded fields, a font close to the
  // site's. If Stripe ever refuses these settings, the checkout goes ahead
  // without them rather than failing a sale.
  // (A refusal about the styling is tried once more without it, so a styling
  // setting Stripe doesn't accept can never stop a sale; it's logged as an
  // error so it's noticed. Any other refusal is the real error.)
  let session;
  try {
    session = await client().checkout.sessions.create({ ...params, branding_settings: { ...CHECKOUT_BRANDING, ...(embedded ? {} : { icon: CHECKOUT_ICON }) } });
  } catch (err) {
    const styling = /branding|icon|logo|font|colou?r|border_style/i.test(`${err?.param || ""} ${err?.message || ""}`);
    if (!styling || (err?.type !== "StripeInvalidRequestError" && err?.rawType !== "invalid_request_error")) throw err;
    console.error("[billing] checkout styling refused; using Stripe's defaults:", err.message);
    session = await client().checkout.sessions.create(params);
  }
  // value: what this checkout charges (before any promotion code entered on it).
  return { url: session.url, clientSecret: session.client_secret || null, id: session.id, value: price };
}

// The browser details saved on the session at checkout (createCheckout).
const browserFrom = (md = {}) => ({ ip: md.meta_ip, ua: md.meta_ua, fbp: md.meta_fbp, fbc: md.meta_fbc });

// Paid, or complete with nothing to pay (a 100%-off promotion code).
const settled = (session) => session.payment_status === "paid" || (session.payment_status === "no_payment_required" && session.status === "complete");

// Grant a paid session exactly once: its shoot credits, or for a preview
// offer, the unlock (any purchase unlocks free previews: lib/preview.js) and
// extra looks for that shoot. Returns { shoots, granted } (nothing if unpaid
// or already granted).
const NONE = { shoots: 0, granted: false };
export async function fulfil(session) {
  if (!settled(session)) return NONE;
  const userId = session.metadata?.userId || session.client_reference_id;
  const shoots = Number(session.metadata?.shoots || 0);
  // keepCredit: cents of an earlier "Keep your pick" counted toward this "Keep them all" (createCheckout).
  const offer = isPreviewOffer(session.metadata?.packageId) ? { shootId: session.metadata?.shootId, shotId: session.metadata?.shotId || null, looks: Number(session.metadata?.looks || 0), keepCredit: Number(session.metadata?.keepCredit || 0) } : null;
  if (!userId || (!shoots && !offer?.shootId)) return NONE;
  const key = `payments/${session.id}.json`;
  await createJSON(key, {
    sessionId: session.id,
    userId,
    packageId: session.metadata?.packageId,
    shoots,
    amount: session.amount_total,
    discount: session.total_details?.amount_discount || 0,
    currency: session.currency,
    at: new Date().toISOString(),
    ...(offer ? { shootId: offer.shootId, looks: offer.looks, ...(offer.shotId ? { shotId: offer.shotId } : {}), ...(offer.keepCredit ? { keepCredit: offer.keepCredit } : {}) } : {}),
    granted: false,
  });
  // The record exists now (from this call or an earlier one). Grant unless it
  // says it's done; the grant itself is idempotent on the user's purchase list,
  // so a crash between the two writes is repaired by the next webhook/confirm/sync.
  if ((await getJSON(key))?.granted) return NONE;
  let granted = false;
  let redundant = "";
  // A preview offer for a shoot that's gone (deleted while checkout was open)
  // buys nothing: recorded, nothing attached to the missing shoot, flagged.
  const offerShoot = offer ? await shootStore.getMeta(offer.shootId).catch(() => true) : null;
  const shootGone = !!offer && !offerShoot;
  // Its selfies were removed (a takeover, server.js purgeForTakeover): looks
  // can't be developed from nothing, so they come as a shoot on the account,
  // as unused looks do when the selfies go (lib/store.js dropSelfies).
  const looksAsShoot = !!offer?.looks && !!offerShoot && typeof offerShoot === "object" && !(offerShoot.selfies || []).length;
  let paidOff = 0;
  // The purchase is on the account but its payment record says it isn't
  // granted: an earlier grant whose write timed out but landed (23 Nov,
  // C23-1). It's finished here: booked, counted and reported once.
  let resumed = false;
  // refundedFirst: refunded before the resumed grant (the refund booked
  // nothing, as the sale wasn't booked yet), so it isn't booked now either.
  let refundedFirst = false;
  const user = await users.update(userId, (u) => {
    granted = false;
    resumed = false;
    refundedFirst = false;
    redundant = "";
    paidOff = 0;
    const had = (u.purchases || []).find((p) => p.sessionId === session.id);
    if (had) {
      resumed = true;
      paidOff = had.paidOff || 0;
      refundedFirst = !!had.refunded || (u.refunds || []).some((r) => r.sessionId === session.id);
      return UNCHANGED;
    }
    // Paid twice (two tabs, or Back during checkout) for something the
    // account already had: still recorded, but flagged for a refund below.
    if (shootGone) redundant = "its shoot was deleted";
    // ("Keep all + 2 more looks" still adds its looks, so it isn't flagged,
    // unless the shoot has no room left for them.)
    else if (offer && !offer.looks && unlocksPreviews(u)) redundant = "the previews were already unlocked";
    else if (offer?.looks && !looksAsShoot && Array.isArray(offerShoot?.looks) && offerShoot.looks.length + (u.extraLooks?.[offer.shootId] || 0) + offer.looks > MAX_LOOKS) redundant = "its shoot already has every look it can take";
    else if (offer?.shotId && (u.kept?.[offer.shootId] || []).includes(offer.shotId)) redundant = "that headshot was already kept";
    const settle = Math.min(u.creditsOwed || 0, shoots);
    paidOff = settle;
    if (settle) u.creditsOwed -= settle;
    if (!u.creditsOwed) delete u.creditsOwed;
    u.credits = (u.credits || 0) + shoots - settle + (looksAsShoot ? 1 : 0);
    // "Keep your pick": that one headshot is unlocked (lib/preview.js).
    if (offer?.shotId && !shootGone) u.kept = { ...u.kept, [offer.shootId]: [...new Set([...(u.kept?.[offer.shootId] || []), offer.shotId])] };
    if (offer?.looks && !shootGone && !looksAsShoot) u.extraLooks = { ...u.extraLooks, [offer.shootId]: (u.extraLooks?.[offer.shootId] || 0) + offer.looks };
    // paidOff: how many of its shoots settled that debt, which a refund of it
    // puts back (reconcileRefund).
    u.purchases = [...(u.purchases || []), { sessionId: session.id, packageId: session.metadata?.packageId, shoots, ...(settle ? { paidOff: settle } : {}), ...(offer ? { shootId: offer.shootId, looks: offer.looks, ...(offer.shotId ? { shotId: offer.shotId } : {}), ...(offer.keepCredit ? { keepCredit: offer.keepCredit } : {}), ...(looksAsShoot ? { looksAsShoot: true } : {}) } : {}), amount: session.amount_total, ...(session.total_details?.amount_discount ? { discount: session.total_details.amount_discount } : {}), at: new Date().toISOString() }];
    granted = true;
  }).catch((err) => (err.status === 410 ? null : Promise.reject(err))); // deleted (or being deleted)
  if (!user) {
    // Paid, but there's no account to give it to: flagged for a refund.
    console.error(`[billing] payment ${session.id} (${session.metadata?.packageId}, ${(session.amount_total || 0) / 100}) for missing user ${userId} may need a refund: the account was deleted`);
    await updateJSON(key, (rec) => (rec.orphaned ? UNCHANGED : { ...rec, orphaned: true })).catch(() => {});
    return NONE;
  }
  // Logged as an error, so the owner is emailed to refund it.
  if (granted && redundant) console.error(`[billing] payment ${session.id} (${session.metadata?.packageId}, $${(session.amount_total || 0) / 100}) for user ${userId} may need a refund: ${redundant}`);
  // revenueCounted says the funnel booked this sale, so a refund of it is
  // only subtracted from revenue that was added (older records predate it).
  // added: the shoots that reached the balance, for a confirm() that comes
  // after the webhook granted it.
  // bookClaimed: the one call that books the sale and reports it to Meta
  // (claimed in the same write, so a resumed grant and the grant it resumes
  // can't both do it).
  let claimed = false;
  await updateJSON(key, (rec) => {
    claimed = false;
    const done = granted || resumed;
    const unbooked = resumed && refundedFirst && rec.revenueCounted === undefined;
    claimed = done && session.amount_total > 0 && !rec.bookClaimed && rec.revenueCounted === undefined && !unbooked;
    return { ...rec, granted: true, grantedAt: rec.grantedAt || new Date().toISOString(), ...(done && typeof rec.added !== "number" ? { added: shoots - paidOff } : {}), ...(claimed ? { revenueCounted: false, bookClaimed: true } : {}), ...(unbooked ? { revenueCounted: false } : {}) };
  });
  // A free (100%-off) order isn't a sale for the funnel either.
  if (claimed) {
    const booked = await recordStep("purchase", user, { amount: session.amount_total, first: (user.purchases || []).filter((p) => p.amount == null || p.amount > 0).length === 1 }).then(() => true, (err) => (console.warn("[stats]", err.message), false));
    if (booked) await updateJSON(key, (rec) => ({ ...rec, revenueCounted: true })).catch(() => {});
  }
  // A free (100%-off) order isn't a sale for ad measurement, nor is an owner's
  // or the demo's (they're left out of the funnel too).
  if (claimed && countedAccount(user)) track("Purchase", { eventId: `purchase_${session.id}`, user, value: (session.amount_total || 0) / 100, currency: (session.currency || "usd").toUpperCase(), url: "https://keeperheadshots.com/app", browser: browserFrom(session.metadata), optOut: session.metadata?.gpc === "1" });
  // (Shoots that paid off ones owed from an earlier refund aren't "added".)
  return granted || (resumed && claimed) ? { shoots: shoots - paidOff, granted: true } : NONE;
}

export async function confirm(user, sessionId) {
  const session = await client().checkout.sessions.retrieve(String(sessionId));
  const owner = session.metadata?.userId || session.client_reference_id;
  if (owner !== user.id) throw Object.assign(new Error("That purchase belongs to a different account."), { status: 403 });
  const { shoots: added, granted } = await fulfil(session);
  // Lets the browser Pixel send the matching Purchase (same event_id) once.
  // The event id lets the browser Pixel send the matching Purchase; Meta
  // de-duplicates on it, so it's fine to return it for any paid session.
  const paid = settled(session);
  // When this call didn't grant it, when it was granted (so a success page
  // opened again later can say "already applied" rather than "added").
  const rec = paid && !granted ? await getJSON(`payments/${session.id}.json`) : null;
  const appliedAt = rec?.grantedAt || null;
  // How many shoots it added, also when the webhook granted it first (older
  // records don't say: null, and the browser shows the package's count).
  const count = granted ? added : typeof rec?.added === "number" ? rec.added : null;
  return { added: count, granted, packageId: session.metadata?.packageId || null, paid, ...(appliedAt ? { appliedAt } : {}), ...(paid && session.amount_total > 0 ? { charged: true } : {}), ...(paid && session.amount_total > 0 && countedAccount(user) ? { eventId: `purchase_${session.id}`, value: session.amount_total / 100 } : {}) };
}

// Refunds are issued in the Stripe dashboard. For a credited session whose
// charge has been refunded (fully, or partly for a pro-rata refund), remove
// the matching share of that package's shoots, once.
// A dispute (chargeback) counts as a full refund of the disputed amount.
// A fully refunded preview offer or package (a partial, goodwill refund
// leaves it in place) also
// stops counting as a purchase: it no longer unlocks free previews
// (lib/preview.js), the headshot it kept goes back to a preview and its
// unused extra looks are removed.
async function reconcileRefund(session, { disputed = 0 } = {}) {
  const charge = session.payment_intent?.latest_charge;
  const none = { removed: 0, revoked: false };
  if (!charge || typeof charge !== "object") return none;
  // A dispute over what's left after a partial refund adds to it.
  const refunded = Math.min(charge.amount || Infinity, (charge.amount_refunded || 0) + disputed);
  if (!refunded) return none;
  const credited = await getJSON(`payments/${session.id}.json`);
  if (!credited) return none;
  // A dispute we've since won isn't taken again (a late or repeated event),
  // nor booked as a refund again.
  if (disputed && credited.disputesWon?.length) return none;
  // The funnel's refunds (counted once per amount, however often this runs).
  // (An account deleted since is still a customer's refund: counted from the payment record.)
  // Only a sale the funnel booked: not an orphaned payment (no account to
  // grant it to) or one whose booking failed.
  const booked = credited.revenueCounted ?? (credited.granted && !credited.orphaned);
  if (credited.amount > 0 && booked) await users.byId(credited.userId).then((u) => recordRefund(u || { id: credited.userId }, session.id, Math.min(refunded, credited.amount))).catch((err) => console.error("[stats] refund", session.id, err.message));
  // Whole shoots only, in cents: k shoots come back once the refund reaches
  // k shoots' share of the price, rounded down to the cent (so $4.83 of a
  // $14.50, 3-shoot package is one shoot, $9.66 two, and $4.82 none).
  const paid = charge.amount || credited.amount || 1;
  let target = 0;
  while (target < credited.shoots && refunded >= Math.floor(((target + 1) * paid) / credited.shoots)) target++;
  const revoke = refunded >= (charge.amount || credited.amount || 1);
  // Decide and apply the deduction inside one atomic update of the user, based
  // on what this session has already had removed, so concurrent syncs can't
  // deduct twice.
  // Only credits sitting on team seats can go into debt; credits spent on
  // developed shoots are gone, which the refund amount already allows for.
  // (Only the seats this package paid for: another package's seats are its own.)
  // A seat released while storage failed still owes its shoot back to the
  // balance (lib/teams.js giveBackDue): given back first, so this refund
  // takes it rather than leaving it to come back afterwards (30 Nov).
  await users.byId(credited.userId).then((u) => u?.teamId && teams.getTeam(u.teamId)).then((t) => t && teams.finishGiveBacks(t)).catch(() => 0);
  const seatsOnCredit = await teams.seatsOnCredit(credited.userId, session.id).catch(() => 0);
  // Shoots of this package that settled an earlier refund's debt (fulfil
  // paidOff) paid for that refund's seats: a refund of it puts the debt back,
  // for those seats still on credit.
  const owner = await users.byId(credited.userId).catch(() => null);
  const debtSids = [...new Set((owner?.refunds || []).map((r) => r.sessionId))].filter((sid) => sid !== session.id && teams.refundedPackage(owner, sid));
  const debtSeats = (owner?.purchases || []).find((p) => p.sessionId === session.id)?.paidOff
    ? (await Promise.all(debtSids.map((sid) => teams.seatsOnCredit(credited.userId, sid).catch(() => 0)))).reduce((n, k) => n + k, 0)
    : 0;
  let delta = 0;
  let ownerGone = false;
  let revoked = false;
  let shotRevoked = false;
  let owedAfter = 0;
  let excess = 0;
  let creditsTaken = 0;
  let owedAdded = 0;
  let settledBack = 0;
  let settledTaken = 0;
  let looksShootTaken = false;
  // This refund's own entry (below): a later update finds it by id, not by
  // payment, which a chargeback of the same payment shares.
  const entryId = id("rfd");
  await users.update(credited.userId, (u) => {
    delta = 0;
    revoked = false;
    shotRevoked = false;
    owedAfter = 0;
    excess = 0;
    creditsTaken = 0;
    owedAdded = 0;
    settledBack = 0;
    settledTaken = 0;
    looksShootTaken = false;
    // A dispute we've since won isn't taken again (a late or repeated event).
    if (disputed && (u.refunds || []).some((r) => r.sessionId === session.id && r.disputeWon)) return UNCHANGED;
    const prior = (u.refunds || []).filter((r) => r.sessionId === session.id).reduce((n, r) => n + (r.shootsRemoved || 0), 0);
    const purchase = (u.purchases || []).find((p) => p.sessionId === session.id);
    delta = Math.max(0, target - prior);
    revoked = revoke && !!purchase && !purchase.refunded;
    if (!delta && !revoked) return UNCHANGED;
    if (delta) {
      // Credits already spent on team seats can't be taken back now; a seat
      // returned later (lib/teams.js release) settles the debt first.
      // Only this package's own unused credits come back off the balance,
      // never another package's (lib/plan.js creditLots).
      const lots = creditLots(u);
      const lot = lots.left.get(session.id);
      // Credits on the balance that no package claims (a debt-settling shoot
      // that came back since, e.g. a returned team seat: lib/teams.js giveBack).
      const unclaimed = Math.max(0, (u.credits || 0) - [...lots.left.values()].reduce((n, k) => n + k, 0));
      const have = Math.min(u.credits || 0, lot ?? (u.credits || 0));
      const take = Math.min(have, delta);
      u.credits = Math.max(0, (u.credits || 0) - take);
      creditsTaken = take;
      excess = delta - take;
      owedAdded = excess > 0 ? Math.min(excess, seatsOnCredit) : 0;
      // (Not debt already owed again, nor what an earlier refund of it put back.)
      const putBack = (u.refunds || []).filter((r) => r.sessionId === session.id && !r.disputeWon).reduce((n, r) => n + (r.settledBack || 0) + (r.settledTaken || 0), 0);
      settledBack = Math.max(0, Math.min(excess - owedAdded, (purchase?.paidOff || 0) - putBack, debtSeats - (u.creditsOwed || 0)));
      owedAdded += settledBack;
      // The rest of what it settled, if it has come back to the balance since
      // (its seat was returned), is taken from there (16 Nov review).
      settledTaken = Math.max(0, Math.min(excess - owedAdded, (purchase?.paidOff || 0) - putBack - settledBack, unclaimed, u.credits || 0));
      if (settledTaken) {
        u.credits -= settledTaken;
        creditsTaken += settledTaken;
      }
      if (owedAdded) u.creditsOwed = (u.creditsOwed || 0) + owedAdded;
      if (!u.creditsOwed) delete u.creditsOwed;
      owedAfter = u.creditsOwed || 0;
    }
    if (revoked) {
      purchase.refunded = true;
      const sid = credited.shootId;
      const stillPaid = (u.purchases || []).some((p) => p !== purchase && !p.refunded && p.shootId === sid && p.shotId === credited.shotId);
      if (sid && credited.shotId && u.kept?.[sid] && !stillPaid) {
        shotRevoked = true;
        u.kept = { ...u.kept, [sid]: u.kept[sid].filter((id) => id !== credited.shotId) };
        if (!u.kept[sid].length) delete u.kept[sid];
      }
      if (sid && credited.looks && u.extraLooks?.[sid]) {
        u.extraLooks = { ...u.extraLooks, [sid]: Math.max(0, u.extraLooks[sid] - credited.looks) };
        if (!u.extraLooks[sid]) delete u.extraLooks[sid];
      }
      // Its looks became a shoot on the account (lib/store.js dropSelfies):
      // that shoot goes, if it's unused and no other paid looks still back it.
      const lookPaid = (u.purchases || []).some((p) => p !== purchase && !p.refunded && p.looksAsShoot && p.shootId === sid);
      // (Only a credit no package claims: never another package's shoots.)
      const unassigned = (u.credits || 0) - [...creditLots(u).left.values()].reduce((n, k) => n + k, 0);
      if (purchase.looksAsShoot && !lookPaid && unassigned > 0) {
        u.credits -= 1;
        looksShootTaken = true;
      }
    }
    // creditsTaken and owedAdded are what actually came off the account (the
    // rest of shootsRemoved was already spent): what a won dispute gives back.
    u.refunds = [...(u.refunds || []), { id: entryId, sessionId: session.id, shootsRemoved: delta, creditsTaken, owedAdded, ...(settledBack ? { settledBack } : {}), ...(settledTaken ? { settledTaken } : {}), ...(revoked ? { revoked: true } : {}), ...(looksShootTaken ? { looksShootTaken: true } : {}), amountRefunded: refunded, ...(disputed ? { disputed: true } : {}), at: new Date().toISOString() }];
  }).catch((err) => {
    if (err.status !== 410) throw err;
    // The account was deleted: nothing left to take back (a retry can't change that).
    console.warn(`[billing] refund ${session.id} for deleted user ${credited.userId}: nothing to take back`);
    delta = 0;
    revoked = false;
    ownerGone = true;
  });
  // Seats this package paid for on a deleted admin's team aren't paid for now.
  // A storage failure must reach the webhook handler so Stripe retries the
  // pending seat changes instead of accepting an incomplete refund update.
  if (ownerGone) await teams.unpaySeatsOfGoneOwner(credited.userId, session.id, target);
  // Nothing new to take, but the refunds record (written last, below) says
  // the clean-up after an earlier run didn't finish (its account write timed
  // out but landed, 23 Nov, C23-2): the shared headshot, review and
  // invitations are dealt with now. Nothing is taken from the account again.
  let resumed = false;
  if (!delta && !revoked && !ownerGone) {
    const u = owner; // read above; this run changed nothing on the account
    const mine = (u?.refunds || []).filter((r) => r.sessionId === session.id && !r.disputeWon);
    const wasRevoked = mine.some((r) => r.revoked);
    const done = mine.length ? await getJSON(`refunds/${session.id}.json`) : null;
    if (mine.length && (!done || (done.removed || 0) < target || (wasRevoked && !done.revoked))) {
      resumed = true;
      revoked = wasRevoked;
      shotRevoked = wasRevoked && !!credited.shootId && !!credited.shotId && !(u.kept?.[credited.shootId] || []).includes(credited.shotId) && !(u.purchases || []).some((p) => !p.refunded && p.shootId === credited.shootId && p.shotId === credited.shotId);
      looksShootTaken = mine.some((r) => r.looksShootTaken);
      owedAfter = u.creditsOwed || 0;
    }
  }
  if (!delta && !revoked && !resumed) return { removed: 0, revoked: false };
  // A seat charged while this ran (an invite sent at the same moment) wasn't
  // in the count above: count again, and add what the debt is short.
  if (excess > 0) {
    const later = await teams.seatsOnCredit(credited.userId, session.id).catch(() => seatsOnCredit);
    const extra = Math.min(excess - owedAdded - settledTaken, Math.min(excess, later) - Math.min(excess, seatsOnCredit));
    if (extra > 0) {
      const u2 = await users.update(credited.userId, (u) => {
        u.creditsOwed = (u.creditsOwed || 0) + extra;
        // On this refund's entry too, so a chargeback we win gives it back.
        const entry = (u.refunds || []).find((r) => r.id === entryId);
        if (entry) entry.owedAdded = (entry.owedAdded || 0) + extra;
      }).catch(() => null);
      if (u2) owedAfter = u2.creditsOwed || 0;
    }
  }
  if (shotRevoked) await showcase.removeForShot(credited.userId, credited.shootId, credited.shotId).catch((err) => console.error("[billing] showcase cleanup", session.id, err.message));
  else if (revoked) {
    await showcase.removeLocked(credited.userId).catch((err) => console.error("[billing] showcase cleanup", session.id, err.message));
    if (credited.shoots) {
      await showcase.removeForRefund(credited.userId, session.id).catch((err) => console.error("[billing] showcase cleanup", session.id, err.message));
      await showcase.removeForTeamRefund(credited.userId, session.id).catch((err) => console.error("[billing] showcase cleanup", session.id, err.message));
    }
    await reviews.removeIfNotCustomer(credited.userId).catch((err) => console.error("[billing] review cleanup", session.id, err.message));
    // It counted toward a "Keep them all" for the same shoot (createCheckout
    // keepCredit), which stays: logged as an error so the owner hears of it.
    const plus = credited.packageId === "keep" && credited.shootId ? (owner?.purchases || []).find((p) => p.packageId === "keep-plus" && p.shootId === credited.shootId && !p.refunded && p.keepCredit > 0) : null;
    if (plus) console.error(`[billing] refund ${session.id}: this "Keep your pick" counted $${(plus.keepCredit / 100).toFixed(2)} toward "Keep them all" ${plus.sessionId} for user ${credited.userId}, which still unlocks the whole shoot`);
  }
  // Seats the refund unpaid: open invitations are withdrawn; seats already
  // taken are reported, since the owner may need to follow up.
  if (owedAfter > 0) {
    const withdrawn = await teams.settleDebt(credited.userId, session.id).catch((err) => (console.error("[billing] seat settle", session.id, err.message), 0));
    if (owedAfter - withdrawn > 0) console.error(`[billing] refund ${session.id}: ${owedAfter - withdrawn} team seat(s) for user ${credited.userId} are taken but no longer paid for`);
  }
  await putJSON(`refunds/${session.id}.json`, { sessionId: session.id, userId: credited.userId, removed: target, ...(revoked ? { revoked: true } : {}), ...(looksShootTaken ? { looksShootTaken: true } : {}), amountRefunded: refunded, ...(disputed ? { disputed: true } : {}), at: new Date().toISOString() });
  // (A resumed clean-up took nothing now.)
  return resumed ? { removed: 0, revoked: false } : { removed: delta, revoked };
}

// Returns { added, removed } shoot credits, and revoked: purchases refunded
// since the last check.
export async function sync(user, { automatic = false } = {}) {
  const empty = { added: 0, removed: 0, revoked: 0 };
  if (!user.stripeCustomerId || await accountDeleting(user.id)) return empty;
  const key = `billing-sync/${user.id}.json`;
  if (!await getJSON(key)) await createJSON(key, { leaseUntil: 0, nextAutoAt: 0, historyCursor: null });
  const token = id("sync");
  let claimed = false;
  const state = await updateJSON(key, (s) => {
    claimed = false;
    if (s.leaseUntil > Date.now() || (automatic && s.nextAutoAt > Date.now())) return UNCHANGED;
    claimed = true;
    return { ...s, token, leaseUntil: Date.now() + 300_000 };
  });
  let complete = false;
  let historyCursor = state?.historyCursor || null;
  try {
    if (await accountDeleting(user.id)) { await del(key); return empty; }
    if (!claimed || !state) return empty;
    const options = { customer: user.stripeCustomerId, limit: 50, expand: ["data.payment_intent.latest_charge"] };
    // Check recent purchases every pass, plus one rotating history page.
    // Refund webhooks remain immediate; old purchases are revisited across
    // passes without making each dashboard visit walk up to 500 sessions.
    const recent = await client().checkout.sessions.list(options);
    let history = null;
    if (recent.has_more && recent.data.length) {
      const after = historyCursor || recent.data.at(-1).id;
      history = await client().checkout.sessions.list({ ...options, starting_after: after });
    }
    const sessions = [...new Map([...recent.data, ...(history?.data || [])].map((s) => [s.id, s])).values()];
    let refundsOk = true;
    const results = await mapLimit(sessions, 4, async (s) => {
      if (await accountDeleting(user.id)) return empty;
      const added = (await fulfil(s)).shoots;
      const refund = await reconcileRefund(s).catch((err) => {
        refundsOk = false;
        console.error("[billing] refund check", s.id, err.message);
        return { removed: 0, revoked: false };
      });
      return { added, removed: refund.removed, revoked: refund.revoked ? 1 : 0 };
    });
    if (refundsOk) historyCursor = history?.has_more && history.data.length ? history.data.at(-1).id : null;
    complete = refundsOk;
    return results.reduce((sum, r) => ({ added: sum.added + r.added, removed: sum.removed + r.removed, revoked: sum.revoked + r.revoked }), empty);
  } finally {
    if (claimed) await updateJSON(key, (s) => s.token !== token ? UNCHANGED : {
      ...s, leaseUntil: 0, historyCursor,
      nextAutoAt: complete ? Date.now() + 60_000 : 0,
    });
    if (await accountDeleting(user.id)) await del(key);
  }
}

// A chargeback we won gives back what the dispute took (reconcileRefund):
// the shoots, and for a fully disputed purchase, the purchase itself with its
// kept headshot and extra looks. Once per dispute.
async function restoreDispute(session, amount = 0, disputeId = "") {
  const credited = await getJSON(`payments/${session.id}.json`);
  if (!credited) return { restored: 0 };
  // Marked on the payment first, so a late or repeated dispute event for it
  // takes nothing and books nothing (reconcileRefund).
  await updateJSON(`payments/${session.id}.json`, (rec) => ((rec.disputesWon || []).includes(disputeId || "won") ? UNCHANGED : { ...rec, disputesWon: [...(rec.disputesWon || []), disputeId || "won"] }));
  let restored = 0;
  let unrevoked = false;
  // Looks can't come back to a shoot whose selfies were removed meanwhile:
  // they come back as a shoot on the account instead.
  const looksShoot = credited.shootId && credited.looks ? await shootStore.getMeta(credited.shootId).catch(() => null) : null;
  const looksNoSelfies = !!looksShoot && !(looksShoot.selfies || []).length;
  await users.update(credited.userId, (u) => {
    restored = 0;
    unrevoked = false;
    const lost = (u.refunds || []).filter((r) => r.sessionId === session.id && r.disputed && !r.disputeWon);
    if (!lost.length) return UNCHANGED;
    // Only what actually came off the account: credits taken plus debt added
    // (shoots already spent before the dispute were never taken back).
    // Older entries don't record it: their shootsRemoved, as before.
    restored = lost.reduce((n, r) => n + (r.creditsTaken === undefined ? r.shootsRemoved || 0 : r.creditsTaken + (r.owedAdded || 0)), 0);
    const at = new Date().toISOString();
    u.refunds = u.refunds.map((r) => (lost.includes(r) ? { ...r, shootsRemoved: 0, shootsRestored: r.shootsRemoved || 0, disputeWon: at } : r));
    // Shoots the dispute left owing (spent on team seats) are settled first.
    const settle = Math.min(u.creditsOwed || 0, restored);
    if (settle) u.creditsOwed -= settle;
    if (!u.creditsOwed) delete u.creditsOwed;
    u.credits = (u.credits || 0) + restored - settle;
    const purchase = (u.purchases || []).find((p) => p.sessionId === session.id);
    if (purchase?.refunded && lost.some((r) => r.revoked)) {
      unrevoked = true;
      delete purchase.refunded;
      const sid = credited.shootId;
      if (sid && credited.shotId) u.kept = { ...u.kept, [sid]: [...new Set([...(u.kept?.[sid] || []), credited.shotId])] };
      // Looks that had become a shoot come back as that shoot.
      if (purchase.looksAsShoot) u.credits += lost.some((r) => r.looksShootTaken) ? 1 : 0;
      else if (sid && credited.looks && looksNoSelfies) {
        u.credits += 1;
        purchase.looksAsShoot = true;
      } else if (sid && credited.looks) u.extraLooks = { ...u.extraLooks, [sid]: (u.extraLooks?.[sid] || 0) + credited.looks };
    }
  }).catch((err) => (err.status === 410 ? null : Promise.reject(err)));
  // Off the funnel's refund total too (once per dispute, even one too small to
  // have taken a shoot). Only the dispute's share: an ordinary refund of the
  // same payment (the charge's amount_refunded) stays a refund, and a dispute
  // won before its chargeback was ever booked takes nothing off.
  const charge = session.payment_intent?.latest_charge;
  const ordinary = (charge && typeof charge === "object" && charge.amount_refunded) || 0;
  await reverseRefund(session.id, amount, disputeId, ordinary).catch((err) => console.error("[stats] dispute won", session.id, err.message));
  if (restored || unrevoked) console.log(`[billing] dispute won for ${session.id}: ${restored} shoot(s) back${unrevoked ? ", purchase restored" : ""} for user ${credited.userId}`);
  return { restored, unrevoked };
}

const sessionFor = async (paymentIntent) =>
  (await client().checkout.sessions.list({ payment_intent: String(paymentIntent), limit: 1, expand: ["data.payment_intent.latest_charge"] })).data[0];

// A webhook request that didn't come from Stripe: no signature, or a wrong one
// (server.js logs those as warnings, not errors).
export const isSignatureError = (err) => err?.type === "StripeSignatureVerificationError";

export async function handleWebhook(rawBody, signature) {
  const event = client().webhooks.constructEvent(rawBody, signature, process.env.STRIPE_WEBHOOK_SECRET);
  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    await fulfil(event.data.object);
  }
  // Refunds and chargebacks take the matching shoots back straight away,
  // rather than waiting for the buyer's next visit (sync). An inquiry (a
  // dispute whose status starts "warning_") moves no money, so it takes
  // nothing; if it becomes a chargeback, the money leaving (funds_withdrawn)
  // takes the shoots then.
  const obj = event.data.object;
  const inquiry = String(obj?.status || "").startsWith("warning_");
  const disputeTakes = (event.type === "charge.dispute.created" && !inquiry) || event.type === "charge.dispute.funds_withdrawn";
  if (event.type === "charge.refunded" || disputeTakes) {
    if (!obj.payment_intent) return;
    const session = await sessionFor(obj.payment_intent);
    if (session) await reconcileRefund(session, { disputed: disputeTakes ? obj.amount || 0 : 0 });
  }
  // A chargeback we won: the money came back, and so does what it took.
  const won = (event.type === "charge.dispute.closed" && obj.status === "won") || event.type === "charge.dispute.funds_reinstated";
  if (won && obj.payment_intent) {
    const session = await sessionFor(obj.payment_intent);
    if (session) await restoreDispute(session, obj.amount || 0, obj.id || "");
  }
}
