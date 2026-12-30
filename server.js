import "./lib/env.js";
import { installErrorAlerts } from "./lib/alert.js";
import express from "express";
import sharp from "sharp";
import cookieParser from "cookie-parser";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { users, shoots, id, readMedia, writeMedia, deleteMedia, dropSelfies, shootFinished, freeClaimKey, mailboxChecks, canonicalEmail } from "./lib/store.js";
import { backend, createJSON, getJSON, putJSON, updateJSON, del, list as listKeys, UNCHANGED } from "./lib/storage.js";
import { runReminders, checkUnsubscribeToken, unsubscribeToken } from "./lib/reminders.js";
import { ogImage } from "./lib/og.js";
import * as showcase from "./lib/showcase.js";
import * as reviews from "./lib/reviews.js";
import { CONTACT_TO } from "./lib/contact.js";
import { knownDevice, originDevice, markOrigin, newOriginId, hashPassword, verifyPassword, setSession, clearSession, revokeSession, currentUser, requireUser, publicUser, emailToken, checkEmailToken, emailCode, checkEmailCode, emailVerified, ownsMailbox, resetToken, checkResetToken, resetFingerprint, markReauth, reauthed, clearReauth, emailChangeCode, checkEmailChangeCode, pendingEmailLive } from "./lib/auth.js";
import { mailEnabled, sendMail, verificationEmail, passwordResetEmail, teamInviteEmail, teamReminderEmail, emailChangeCodeEmail, emailChangedEmail, MAIL_FROM, ADDRESS_LIKE, isEmailAddress } from "./lib/mail.js";
import { checkHuman, turnstileSiteKey } from "./lib/turnstile.js";
import * as google from "./lib/google.js";
import { pageFor, blogIndexPage, blogArticlePage, blogNotFoundPage, blogSitemap, isCanonicalHost } from "./lib/seo.js";
import { blogIndex, blogPost, blogImage, syncBlog } from "./lib/blog.js";
import { searchSite } from "./lib/search.js";
import { isPreview, isKept, watermark } from "./lib/preview.js";
import { reviewShoots, sendOffer } from "./lib/outreach.js";
import { aiStatus, AIError, gateCheck, checkBlocks } from "./lib/ai.js";
import { shootQueueCallback, startLocalShootWorker, ensureShootJob, workerJob, runShootWorker, runDueShootJobs } from "./lib/shoot-jobs.js";
import { listShootPage } from "./lib/shoot-list.js";
import { background, ingestSelfie, beginCheck, checkRunStale, runCheck, statusWithoutCheck, advance, startGeneration, retryFailed, startReview, addLooks } from "./lib/pipeline.js";
import { lookFor, MAX_LOOKS, MAX_SELFIES, MAX_RESUMES, MIN_CHECK_SCORE, RECOMMENDED_CHECK_SCORE, PHOTO_FORMATS, isPreviewOffer } from "./public/js/shared/catalog.js";
import { seed, DEMO } from "./scripts/seed.js";
import { customersSection } from "./public/js/shared/customers.js";
import { reviewsSection } from "./public/js/shared/reviews.js";
import { planFor, ownerEmail, creditSource, PlanError, FREE, freeShootOffered, DEMO_READ_ONLY, NO_SHOOTS_LEFT, CHOOSE_PACKAGE, EMAIL_UNCONFIRMED } from "./lib/plan.js";
import { browserDetails, gpc, metaPixelId, track as trackMetaEvent } from "./lib/meta.js";
import { runCleanup, finishStuckDeletions } from "./lib/cleanup.js";
import { finishDeletion } from "./lib/account-deletion.js";
import { runBackup } from "./lib/backup.js";
import { BUILD, BUILD_FILES } from "./lib/build.js";
import { contactEnabled, validate as validateContact, atLimit as contactAtLimit, botAtLimit as contactBotAtLimit, noteBotFail as noteContactBotFail, rateLimited, submit as submitContact } from "./lib/contact.js";
import { JOBS as EXAMPLE_JOBS, status as exampleStatus, generate as generateExample, generateSquare as generateExampleSquare, generateSet as generateExampleSet, exampleImage, sheet as exampleSheet } from "./lib/examples.js";
import crypto from "node:crypto";
import { withCounter, readCounter, overLimit, hashId, DAY_MS } from "./lib/ratelimit.js";
import { recordStep, funnelReport, countedAccount } from "./lib/stats.js";
import * as teams from "./lib/teams.js";
import { billingEnabled, updateCustomerEmail, createCheckout, confirm as confirmCheckout, sync as syncPurchases, handleWebhook, stripePublishableKey, stripeMode, isSignatureError } from "./lib/billing.js";

// Errors logged in production are emailed as a short summary (lib/alert.js).
installErrorAlerts();

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();
app.disable("x-powered-by");
// One hop: Vercel's proxy sets the client address; anything a client adds
// to X-Forwarded-For before that isn't trusted.
app.set("trust proxy", 1);
app.use(cookieParser());

// Stripe webhook needs the raw body for signature checks, so it's registered
// before the JSON parser. Optional: purchases are also confirmed on return.
app.post("/api/billing/webhook", express.raw({ type: "application/json" }), async (req, res) => {
  if (!process.env.STRIPE_WEBHOOK_SECRET || !billingEnabled()) return res.status(404).end();
  try {
    await handleWebhook(req.body, req.headers["stripe-signature"]);
    res.json({ received: true });
  } catch (err) {
    (isSignatureError(err) ? console.warn : console.error)("[webhook]", err.message);
    res.status(400).json({ error: "Invalid webhook" });
  }
});
// Photos are uploaded one per request, which keeps every body well under
// Vercel's 4.5 MB request limit.
app.use(express.json({ limit: "4mb" }));
app.use((req, res, next) => {
  if (req.method === "POST" && req.headers["ce-type"] === "com.vercel.queue.v2beta") {
    if (req.headers["ce-vqsqueuename"] !== "keeper-shoots") return res.status(400).end();
    return shootQueueCallback(req, res);
  }
  next();
});
// A body value that is an object with its own toString/valueOf (or a prototype
// key) would make String() throw deep in a route; refuse it up front.
const BAD_KEYS = ["toString", "valueOf", "__proto__", "constructor", "prototype"];
function tainted(v, depth = 0) {
  if (!v || typeof v !== "object") return false;
  if (depth > 6) return true; // deeper than any real request: refuse rather than look further
  if (!Array.isArray(v) && BAD_KEYS.some((k) => Object.prototype.hasOwnProperty.call(v, k))) return true;
  return (Array.isArray(v) ? v : Object.values(v)).some((x) => tainted(x, depth + 1));
}
app.use((req, res, next) => (tainted(req.body) ? res.status(400).json({ error: "That request isn't valid." }) : next()));

// Every API response names the browser-code version, so tabs opened before a
// deploy notice and offer a reload (lib/build.js, public/js/core.js).
console.log(`[build] ${BUILD} (${BUILD_FILES} files)`);
app.use("/api", (req, res, next) => {
  res.set("X-App-Build", BUILD);
  // Not cached anywhere unless a route says otherwise (search, the public
  // showcase): most answers are one account's own data.
  res.set("Cache-Control", "private, no-store");
  next();
});
// Requests that change something come from this site's own pages. Browsers
// name the page's origin on them, so one sent from another site (or another
// subdomain) is refused, whatever its cookies would allow. Callers that
// aren't a page in a browser (Stripe, Vercel's jobs, mail apps' one-click
// unsubscribe) send no Origin.
app.use("/api", (req, res, next) => {
  const origin = req.headers.origin;
  if (["GET", "HEAD", "OPTIONS"].includes(req.method) || origin === undefined) return next();
  let host = null;
  try {
    host = new URL(origin).host;
  } catch {}
  // (Against the Host header only: a forwarded-host header could be set by
  // whoever sends the request, if a proxy passed it on.)
  if (host && host === req.headers.host) return next();
  // (Long path parts, such as an invitation's token, aren't logged.)
  console.warn("[origin] refused", req.method, req.path.replace(/[^/]{20,}/g, "…"), String(origin).slice(0, 100));
  res.status(403).json({ error: "This request didn't come from a Keeper Headshots page. Reload the page and try again.", code: "cross_origin" });
});
// One link of a shoot's worker chain (lib/shoot-jobs.js), started by a signed
// request from this deployment. It answers at once and works in the background.
app.post("/api/internal/shoot-worker", (req, res) => {
  const job = workerJob(req.body);
  if (!job) return res.status(404).end();
  res.status(202).json({ ok: true });
  background(runShootWorker(job));
});

// A shoot's delivery id is for the queue alone; browsers never need it.
app.use("/api/shoots", (req, res, next) => {
  const json = res.json.bind(res);
  res.json = (body) => {
    // (An earlier holder's selfies kept after a takeover: purgeForTakeover.)
    if (body?.shoot) body = { ...body, shoot: shown(body.shoot) };
    if (body?.shoot?.jobId) {
      const { jobId, ...shoot } = body.shoot;
      body = { ...body, shoot };
    }
    return json(body);
  };
  next();
});
// Site search: pages, FAQ answers, prices and blog articles (lib/search.js).
// Public and the same for everyone, so the CDN keeps answers for a minute.
app.get("/api/search", async (req, res) => {
  const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 80) : "";
  const index = q.length >= 2 ? await blogIndex().catch(() => null) : null;
  const results = q.length >= 2 ? searchSite(q, { posts: index?.posts }) : [];
  res.set("Cache-Control", "public, max-age=60").set("Vercel-CDN-Cache-Control", "max-age=300, stale-while-revalidate=3600");
  res.json({ q, results });
});
app.get("/api/version", (req, res) => res.set("Cache-Control", "no-store").json({ build: BUILD }));

// (Length first: on a long run of dots the pattern takes time that grows with
// the square of the length, which would stall every request on the server.)
const isEmail = isEmailAddress;
// Sign-in and password reset look up an address already on file, so they use
// the looser check sign-up used before 3 Nov 2026: an account made with, say,
// a quoted address then can still sign in. (No control characters; length
// first, as above.)
const isEmailOnFile = (s) => typeof s === "string" && s.trim().length <= 254 && !/[\u0000-\u001f\u007f]/.test(s) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());
// Links we email or hand to Stripe use a fixed origin in production, never the
// request's Host header (which a client controls).
const appOrigin = (req) => process.env.APP_ORIGIN || (process.env.VERCEL_ENV === "production" ? "https://keeperheadshots.com" : `${req.protocol}://${req.get("host")}`);

const SIGNIN_WINDOW_MS = 15 * 60 * 1000;
const SIGNIN_MAX_FAILS = 10; // per network (IP)
const SIGNIN_MAX_TOTAL = 100; // from everywhere (not for a browser that signed in to it before)
const SIGNIN_MAX_PER_IP = 60; // wrong passwords on any addresses from one network
const SIGNUP_MAX_PER_IP = 120; // new accounts from one network in a clock hour
// Addresses the per-network limit doesn't apply to: only the test servers
// (scripts/dev/ci.sh) set this, for their own localhost; never set in production.
// (Ignored on Vercel, so the live site can't lose the limit by a stray setting.)
const SIGNUP_LIMIT_EXEMPT = new Set(process.env.VERCEL ? [] : String(process.env.SIGNUP_LIMIT_EXEMPT_IPS || "").split(",").map((s) => s.trim()).filter(Boolean));
const SIGNUP_MAX_PER_MAILBOX = 3; // a day, counting Gmail dots and +tags as one inbox
const DUMMY_HASH = await hashPassword("not-a-real-password");

const LIVE = ["checking", "generating", "reviewing"];
// Funnel counting never fails the request it records (lib/stats.js).
const noteStats = (err) => console.warn("[stats]", err.message);

/* ------------------------------- Auth ------------------------------- */

// Email confirmation: the free shoot unlocks once the person clicks the link
// we email them, which stops throwaway sign-ups from claiming free shoots.
async function sendVerification(user, req) {
  const link = `${appOrigin(req)}/verify?token=${emailToken(user)}`;
  if (!mailEnabled()) {
    // Only print the link itself in local development; in production it's a sign-in link.
    console.warn("[verify] Email is not configured; no confirmation email sent for", user.id, process.env.VERCEL ? "" : link);
    return false;
  }
  const { subject, text, html } = verificationEmail({ name: user.name, link, code: emailCode(user) });
  await sendMail({ from: { name: "Keeper Headshots", address: MAIL_FROM }, to: { name: user.name, address: user.email }, subject, text, html });
  return true;
}

app.post("/api/auth/signup", async (req, res) => {
  const { name, email, password } = req.body || {};
  const errors = {};
  if (typeof name !== "string" || accountName(name).length < 2) errors.name = "Tell us what to call you.";
  else if (String(name).trim().length > 80 || nameBad(String(name))) errors.name = "Use just your name (2 to 80 characters, no links, web addresses or symbols like < >).";
  if (!isEmail(email)) errors.email = "Enter a valid email address.";
  if (!password || String(password).length < 8) errors.password = "Use at least 8 characters.";
  else if (String(password).length > 200) errors.password = "Use 200 characters or fewer.";
  if (Object.keys(errors).length) return res.status(400).json({ error: "Please fix the highlighted fields.", fields: errors });
  // Bot check first, so the "already exists" answer can't be scraped by scripts.
  const human = await checkHuman(req.body?.turnstileToken, { ip: req.ip, action: "signup" });
  if (!human.ok) return res.status(400).json({ error: "We couldn't confirm you're a person. Please complete the security check and try again.", code: "bot_check" });
  // A script making accounts to flood an inbox with codes (one mailbox under
  // many +tags) or to burn through email sends is stopped here.
  if (!SIGNUP_LIMIT_EXEMPT.has(req.ip) && (await overLimit("signup", req.ip, SIGNUP_MAX_PER_IP))) return res.status(429).json({ error: "Too many new accounts from your network right now. Please try again later." });
  const exists = () => res.status(400).json({ error: "Please fix the highlighted fields.", fields: { email: "An account with this email already exists. Sign in instead?" } });
  if (await users.byEmail(email)) return exists();
  if (await overLimit("signupmail", canonicalEmail(email), SIGNUP_MAX_PER_MAILBOX, DAY_MS)) return res.status(429).json({ error: "This inbox has created a few accounts today. Sign in to one of them, or try again tomorrow.", fields: { email: "This inbox has created a few accounts today. Sign in instead?" } });
  const user = await users.create({
    id: id("usr"),
    name: accountName(name),
    email: String(email).toLowerCase().trim(),
    password: await hashPassword(String(password)),
    createdAt: new Date().toISOString(),
    emailVerified: false,
    verifySends: [Date.now()],
    originDevice: newOriginId(),
  }).catch(async (err) => {
    // Nothing was made (a storage time-out, say: users.create removes its
    // record), so the inbox gets this sign-up back (A20-3).
    await withCounter("signupmail", canonicalEmail(email), DAY_MS, (r) => void (r.n = Math.max(0, (r.n || 0) - 1))).catch(() => {});
    throw err;
  });
  if (!user) return exists(); // the same address signed up a moment ago
  setSession(res, user);
  markOrigin(res, user, req);
  // Meta's CompleteRegistration fires when the email is confirmed (below).
  const verificationSent = await sendVerification(user, req).catch((err) => {
    console.error("[verify] send failed", user.id, err.message);
    return false;
  });
  if (!ownerEmail(user.email)) background(recordStep("signup", user).catch(noteStats));
  res.status(201).json({ user: publicUser(user), verificationSent });
});

app.post("/api/auth/signin", async (req, res) => {
  const { email, password } = req.body || {};
  // One network failing on many addresses (credential stuffing) is stopped
  // before anything else is looked up or written.
  const netKey = hashId(req.ip || "unknown").slice(0, 16);
  const netFails = await readCounter("signinnet", netKey, SIGNIN_WINDOW_MS).catch(() => ({}));
  if ((netFails.n || 0) >= SIGNIN_MAX_PER_IP) return res.status(429).json({ error: "Too many attempts. Wait up to 30 minutes and try again, or reset your password." });
  if (isEmailOnFile(email) && email.toLowerCase().trim() === DEMO.email) await seed();
  const user = isEmailOnFile(email) ? await users.byEmail(email) : null;
  const known = knownDevice(req, user);
  // Slow down password guessing without letting a stranger lock someone out:
  // per email address, 10 wrong passwords from one network (IP) refuse that
  // network, and 100 from everywhere refuse all sign-ins, counting the
  // current 15-minute window and the one before it, so guesses either side of
  // a window's start still add up (lib/ratelimit.js, shared by every server). The attempt is recorded atomically before the password is
  // checked (so a burst of parallel guesses counts every one) and taken back
  // on success. Unknown addresses are counted too, so neither the timing nor
  // a 429 reveals which addresses have accounts. The demo account's password
  // is public, so it isn't counted (nobody could lock it for everyone).
  const counted = isEmailOnFile(email) && !user?.demo;
  const addr = counted ? email.toLowerCase().trim() : null;
  const net = hashId(req.ip || "unknown").slice(0, 12);
  let locked = false;
  if (counted) {
    const prev = await readCounter("signin", addr, SIGNIN_WINDOW_MS, 1).catch(() => ({}));
    locked = await withCounter("signin", addr, SIGNIN_WINDOW_MS, (r) => {
      const fromHere = r.ips?.[net] || 0;
      if (fromHere + (prev.ips?.[net] || 0) >= SIGNIN_MAX_FAILS || (!known && (r.total || 0) + (prev.total || 0) >= SIGNIN_MAX_TOTAL)) return true;
      r.ips = { ...r.ips, [net]: fromHere + 1 };
      r.total = (r.total || 0) + 1;
      return false;
    }).catch((err) => (console.error("[signin] attempt counter", err.message), false));
  }
  if (locked) return res.status(429).json({ error: "Too many attempts. Wait up to 30 minutes and try again, or reset your password." });
  // Always run the (async) password hash, even for unknown emails, so timing
  // doesn't reveal which addresses have accounts.
  // An account made with Google (or taken over by its inbox's owner) has no
  // password: the dummy hash only keeps the timing the same, it never matches.
  const ok = (await verifyPassword(String(password || "").slice(0, 1000), user?.password || DUMMY_HASH)) && !!user?.password;
  if (!user || !password || !ok) {
    await withCounter("signinnet", netKey, SIGNIN_WINDOW_MS, (r) => void (r.n = (r.n || 0) + 1)).catch(() => {});
    return res.status(401).json({ error: "That email and password don't match an account." });
  }
  if (counted) {
    const forgive = (r) => {
      if (!r.ips?.[net]) return;
      r.total = Math.max(0, (r.total || 0) - r.ips[net]);
      r.ips = { ...r.ips, [net]: 0 };
    };
    await Promise.all([0, 1].map((back) => withCounter("signin", addr, SIGNIN_WINDOW_MS, forgive, back))).catch(() => {});
  }
  setSession(res, user);
  res.json({ user: publicUser(user) });
});

// "Continue with Google" (lib/google.js). Google has confirmed the address, so
// the account counts as confirmed straight away. An existing account with the
// same address is signed in (and linked). If that account was never confirmed,
// whoever made it never proved the inbox was theirs, so its password is
// removed and its other sessions end: the inbox's owner takes it over.
const safeNextPath = (next) => (typeof next === "string" && /^\/(app(\/|$|\?)|join$)/.test(next) ? next : null);
const googleRedirectUri = (req) => `${appOrigin(req)}/api/auth/google/callback`;
// (Checked in NFKC form, so look-alike dots and letters count as the real ones.)
// (Zero-width and direction marks \u200b-\u200f aren't refused here: the name is
// cleaned, which keeps the joiners Persian, Hindi or Sinhala names need and
// removes the rest. Overrides and isolates are still refused.)
const NAME_CHARS = /https?:|www\.|[<>@\u0000-\u001f\u00ad\u202a-\u202e\u2066-\u2069\ufeff]/i;
// Anything shaped like a web address ("refunds.xyz") counts as one (lib/mail.js).
const NAME_BAD = { test: (s) => NAME_CHARS.test(s) || ADDRESS_LIKE.test(s) };
// (A name as people see it: invisible characters removed, spaces collapsed; at
// least 2 visible characters.)
const accountName = (s) => teams.cleanName(typeof s === "string" ? s : "", 80);
// (Checked as typed and as cleaned, so an invisible character inside "refunds.xyz" can't hide it.)
const nameBad = (s) => [s, accountName(s), accountName(s).replace(/[\u200c\u200d]/g, "")].some((v) => NAME_BAD.test(v.normalize("NFKC")));
const nameOk = (s) => typeof s === "string" && s.trim().length <= 80 && accountName(s).length >= 2 && !nameBad(s);
const googleCookie = { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production" || !!process.env.VERCEL, path: "/api/auth/google" };

const REAUTH_FRESH_S = 5 * 60;
app.get("/api/auth/google", async (req, res) => {
  if (!google.googleEnabled()) return res.status(404).end();
  // Confirming who you are before deleting an account that has no password.
  let reauth = null;
  if (req.query.mode === "reauth") {
    const me = await currentUser(req);
    if (!me?.googleSub || me.password || me.demo) return res.set("Cache-Control", "no-store").redirect(302, "/app/account?reauth=failed");
    reauth = me.id;
  }
  const { url, cookie } = google.begin({ redirectUri: googleRedirectUri(req), next: safeNextPath(req.query.next), signup: req.query.mode === "signup", reauth });
  res.cookie(google.STATE_COOKIE, cookie, { ...googleCookie, maxAge: google.STATE_MAX_AGE_MS });
  res.set("Cache-Control", "no-store").redirect(302, url);
});

// Back to where the Google sign-in started, which says why (google=<code>).
const googleBack = (res, flow, code) =>
  flow?.reauth
    ? res.redirect(302, `/app/account?reauth=${code === "cancelled" ? "cancelled" : "failed"}`)
    : res.redirect(302, `${flow?.signup ? "/signup" : "/signin"}?google=${code}${safeNextPath(flow?.next) ? `&next=${encodeURIComponent(flow.next)}` : ""}`);
app.get("/api/auth/google/callback", async (req, res) => {
  if (!google.googleEnabled()) return res.status(404).end();
  const flow = google.readFlow(req.cookies?.[google.STATE_COOKIE]);
  res.clearCookie(google.STATE_COOKIE, googleCookie);
  res.set("Cache-Control", "no-store");
  const back = (code) => googleBack(res, flow, code);
  // Pressing Cancel on Google's page comes back with error=access_denied.
  if (req.query.error) return back("cancelled");
  if (!flow || !google.stateMatches(flow, req.query.state)) return back("expired");
  // The flow cookie isn't signed, so its destination is checked again here.
  const next = safeNextPath(flow.next);
  let profile;
  try {
    profile = await google.finish({ code: req.query.code, flow, redirectUri: googleRedirectUri(req) });
  } catch (err) {
    console.warn("[google]", err instanceof google.GoogleError ? err.message : err);
    return back("failed");
  }
  // Confirming who you are: only the Google account linked to the account
  // signed in here counts, and nothing about the account changes.
  if (flow.reauth) {
    const me = await currentUser(req);
    // A Google sign-in from more than a few minutes ago doesn't count.
    // (No sign-in time from Google, which is rare: not proof of a fresh
    // sign-in, so the person is asked to sign in again, owner's decision 6 Nov.)
    const fresh = !!profile.authTime && Date.now() / 1000 - profile.authTime < REAUTH_FRESH_S;
    const confirmed = fresh && me?.id === flow.reauth && !!me.googleSub && me.googleSub === profile.sub && !me.password && markReauth(res, req, me);
    console.log("[google] reauth", flow.reauth, confirmed ? "confirmed" : "refused");
    // (The right Google account, but no fresh sign-in: said so, not "wrong account".)
    const stale = !fresh && me?.googleSub === profile.sub;
    return res.redirect(302, `/app/account?reauth=${confirmed ? "ok" : stale ? "stale" : "failed"}`);
  }
  if (profile.email === DEMO.email) return back("failed");
  const now = new Date().toISOString();
  let user = await users.byEmail(profile.email);
  let created = false;
  let newlyVerified = false;
  let passwordDropped = false;
  let takenOverHere = false;
  if (!user) {
    // (Dots become spaces: "jo.ann" would read as a web address to nameOk.)
    const local = profile.email.split("@")[0].replace(/[^\p{L}\p{N} _'-]/gu, " ").replace(/\s+/g, " ").trim();
    const name = accountName([profile.name, profile.givenName, local].find(nameOk)) || "Keeper member";
    user = await users.create({ id: id("usr"), name, email: profile.email, googleSub: profile.sub, createdAt: now, emailVerified: true, emailVerifiedAt: now, signupMethod: "google" });
    if (user) created = newlyVerified = true;
    else user = await users.byEmail(profile.email); // the same address signed up a moment ago
    if (!user) return back("failed");
  }
  if (!created) {
    // Already linked to a different Google account with this address (a
    // reassigned work address, say): don't hand that account over.
    if (user.googleSub && user.googleSub !== profile.sub) {
      console.warn("[google] address linked to another Google account", user.id);
      return back("failed");
    }
    // Taken over from the browser that made the account: it's the same person.
    const sameDevice = originDevice(req, user);
    // Listed for the nightly clean-up before the takeover is recorded, so a
    // purge that fails before it starts is still finished later.
    if (!sameDevice && user.emailVerified === false && !paidWithMoney(user)) await putJSON(`${TAKEOVERS}${user.id}.json`, { at: now });
    let purge = false;
    user = await users.update(user.id, (u) => {
      newlyVerified = false;
      purge = false;
      passwordDropped = false;
      if (u.googleSub && u.googleSub !== profile.sub) throw new google.GoogleError("linked to another Google account");
      if (u.googleSub === profile.sub && ownsMailbox(u)) return UNCHANGED;
      const firstLink = !u.googleSub;
      u.googleSub = profile.sub;
      // Google linked for the first time, from a browser that didn't make
      // the account: a password someone else set on this address (and their
      // sessions) mustn't outlive the inbox owner signing in. The owner can
      // set a password again with a reset link.
      if (firstLink && ownsMailbox(u) && u.password && !sameDevice) {
        delete u.password;
        delete u.pendingEmail; // (the earlier holder's change: A28-1)
        u.sessionVersion = (u.sessionVersion || 0) + 1;
        u.revokedSessions = [];
        u.deviceEpoch = (u.deviceEpoch || 0) + 1;
        passwordDropped = true;
      }
      // Nobody had proved this inbox was theirs (never confirmed, or only
      // confirmed by accepting a team invitation someone else sent): whoever
      // set the password may not be its owner, so it goes, with their sessions
      // (unless this is the browser that made the account: the same person).
      if (!ownsMailbox(u)) {
        newlyVerified = u.emailVerified === false;
        if (!sameDevice) {
          if (u.password) passwordDropped = true;
          delete u.password;
          delete u.pendingEmail; // (A28-1)
          u.sessionVersion = (u.sessionVersion || 0) + 1;
          u.revokedSessions = [];
        }
        u.emailVerified = true;
        u.emailVerifiedAt = now;
        delete u.emailVerifiedVia;
        if (newlyVerified && !sameDevice) {
          purge = !paidWithMoney(u);
          takenOver(u, now, purge);
        }
        // Confirmed only by an invitation: the earlier holder's browsers stop
        // counting as known devices too.
        else if (!sameDevice) u.deviceEpoch = (u.deviceEpoch || 0) + 1;
      }
    }).catch((err) => (err instanceof google.GoogleError ? null : Promise.reject(err)));
    if (!user) return back("failed"); // deleted meanwhile, or linked elsewhere
    if (newlyVerified && !sameDevice) {
      if (purge) await purgeForTakeover(user.id).catch((err) => console.error("[takeover] purge (resumed tonight)", user.id, err.message));
      takenOverHere = true;
    }
  }
  if (created) background(recordStep("signup", user).catch(noteStats));
  if (newlyVerified) {
    trackMeta("CompleteRegistration", { eventId: `reg_${user.id}`, user, req });
    background(recordStep("verified", user).catch(noteStats));
  }
  setSession(res, user);
  // After a takeover this browser counts as the one that made it (takenOver).
  if (takenOverHere) markOrigin(res, user, req);
  console.log("[google]", created ? "signed up" : "signed in", user.id);
  // The page shows a welcome and, for a new account, sends the Pixel's
  // CompleteRegistration with the server's event id (deduplicated); an
  // existing account confirmed this way is counted by the server's event.
  const dest = next || (created ? "/app/new" : "/app");
  res.redirect(302, `${dest}${dest.includes("?") ? "&" : "?"}auth=${created ? "google-new" : passwordDropped ? "google-secured" : newlyVerified ? "google-verified" : "google"}`);
});
// A storage failure (a time-out, say) part-way through the callback: back to
// the sign-in page's "couldn't sign you in with Google" (google=failed), not a
// raw JSON error page (A20-4).
app.use("/api/auth/google/callback", (err, req, res, next) => {
  if (err?.status < 500 || res.headersSent) return next(err);
  // A storage failure is a warning; anything without a status is a bug, logged
  // as an error so the owner hears of it (27 Nov).
  if (err?.status >= 500) console.warn("[google] callback failed", err.message);
  else console.error("[google] callback failed", err);
  res.set("Cache-Control", "no-store");
  googleBack(res, google.readFlow(req.cookies?.[google.STATE_COOKIE]), "failed");
});

app.post("/api/auth/verify", async (req, res) => {
  const { user, error } = await checkEmailToken(req.body?.token);
  if (error === "invalid") return res.status(400).json({ error: "This confirmation link isn't valid. Make sure you copied the whole link, or ask for a new one.", code: "invalid" });
  const me = await currentUser(req);
  // (No password and no Google: a "No, it wasn't me" that saved but timed
  // out. The page offers to set a password, since signing in can't work: A20-5.)
  if (ownsMailbox(user)) return res.json({ status: "already", user: me ? publicUser(me) : null, ...(!user.password && !user.googleSub && me?.id !== user.id ? { setPassword: true, email: user.email } : {}) });
  // The link confirms the address; it never signs anyone in. (Signing in from
  // it would let someone send their own unclicked link to another person and
  // have that person work, and upload photos, inside the sender's account.)
  if (error === "expired") return res.status(410).json({ error: "This confirmation link has expired. Ask for a new one below.", code: "expired", signedIn: me?.id === user.id });
  // Opened in a browser that didn't make the account (and isn't signed in to
  // it): the inbox's owner may not be who signed up with this address, so
  // the page asks first. "No" hands the account to the inbox's owner, as a
  // reset or Google sign-in from another browser does (purgeForTakeover).
  // (Only the browser that made it: one that's merely signed in is asked too.)
  const sameDevice = originDevice(req, user);
  const created = req.body?.created;
  // (purges: whether "No" also removes what the maker added; an account
  // confirmed by a team invitation keeps its shoots, as with a reset.)
  if (!sameDevice && created !== true && created !== false) return res.json({ status: "ask", purges: user.emailVerified === false });
  if (!sameDevice && created === false) {
    const at = new Date().toISOString();
    const unconfirmed = user.emailVerified === false;
    if (unconfirmed) await putJSON(`${TAKEOVERS}${user.id}.json`, { at });
    let newlyVerified = false;
    let raced = false;
    const updated = await users.update(user.id, (u) => {
      newlyVerified = false;
      // Confirmed meanwhile ("Yes" from another tab, or the code): that stands.
      raced = ownsMailbox(u);
      if (raced) return UNCHANGED;
      newlyVerified = u.emailVerified === false;
      delete u.password;
      delete u.pendingEmail; // (A28-1)
      u.sessionVersion = (u.sessionVersion || 0) + 1;
      u.revokedSessions = [];
      confirmEmail(u);
      if (newlyVerified) takenOver(u, at);
      else u.deviceEpoch = (u.deviceEpoch || 0) + 1; // confirmed only by an invitation
    });
    if (raced) {
      if (unconfirmed) await del(`${TAKEOVERS}${user.id}.json`).catch(() => {});
      return res.json({ status: "already", user: me ? publicUser(me) : null });
    }
    if (newlyVerified) {
      await purgeForTakeover(user.id).catch((err) => console.error("[takeover] purge (resumed tonight)", user.id, err.message));
      markOrigin(res, updated, req); // this browser now counts as the one that made it (takenOver)
    }
    console.log("[verify] taken over by the inbox's owner", user.id);
    const eventId = newlyVerified ? afterVerified(updated, req) : undefined;
    // (A browser signed in to this account was signed out with the rest.)
    const signedOut = me?.id === user.id;
    return res.json({ status: "secured", purged: newlyVerified, email: updated.email, user: me && !signedOut ? publicUser(me) : null, signedOut, eventId });
  }
  const { updated, eventId } = await markVerified(user, req);
  res.json({ status: "verified", user: me?.id === user.id ? publicUser(updated) : me ? publicUser(me) : null, eventId });
});

function confirmEmail(u) {
  u.emailVerified = true;
  u.emailVerifiedAt = new Date().toISOString();
  delete u.emailVerifiedVia;
}
// Owner and demo accounts send nothing to Meta, as they're left out of the
// funnel (lib/stats.js countedAccount; owner's decision, 6 Nov).
function trackMeta(name, opts) {
  if (opts?.user && !countedAccount(opts.user)) return;
  trackMetaEvent(name, opts);
}
function afterVerified(updated, req) {
  const eventId = countedAccount(updated) ? `reg_${updated.id}` : undefined;
  if (eventId) trackMeta("CompleteRegistration", { eventId, user: updated, req });
  background(recordStep("verified", updated).catch(noteStats));
  return eventId;
}
async function markVerified(user, req) {
  const updated = await users.update(user.id, confirmEmail);
  return { updated, eventId: afterVerified(updated, req) };
}

// The 6-digit code from the same email (lib/auth.js), typed on the page the
// person is signed in on. It confirms only the signed-in account.
app.post("/api/auth/verify/code", requireUser, async (req, res) => {
  if (ownsMailbox(req.user)) return res.json({ status: "already", user: publicUser(req.user) });
  // Guessing limits: a few tries an hour per account and per connection, and
  // 20 in all per account, after which only the emailed link works. A daily
  // limit per mailbox (Gmail dots and +tags count as one) stops someone
  // deleting and re-creating the account to get fresh tries.
  const tooMany = { error: "Too many tries. Use the link in the email instead, or wait a while.", code: "rate_limited" };
  // The four counters are independent writes: made together, not one by one.
  const limits = await Promise.all([overLimit("verifycode", req.user.id, 8), overLimit("verifycodeaddr", hashId(req.user.email), 8), overLimit("verifycodeip", req.ip || "unknown", 30), overLimit("verifycodemailbox", canonicalEmail(req.user.email), 20, DAY_MS)]);
  if (limits.some(Boolean)) return res.status(429).json(tooMany);
  // Counting the try and confirming the address are one write.
  let spent = false;
  let right = false;
  const updated = await users.update(req.user.id, (u) => {
    spent = (u.verifyCodeTries || 0) >= 20;
    right = false;
    if (spent) return UNCHANGED;
    u.verifyCodeTries = (u.verifyCodeTries || 0) + 1;
    right = checkEmailCode(u, req.body?.code);
    if (right) confirmEmail(u);
  });
  if (spent) return res.status(429).json(tooMany);
  if (!right) {
    return res.status(400).json({ error: "That code isn't right. Check the latest email from us, or use its link.", fields: { code: "That code isn't right." } });
  }
  const eventId = afterVerified(updated, req);
  console.log("[verify] confirmed by code", req.user.id);
  res.json({ status: "verified", user: publicUser(updated), eventId });
});

app.post("/api/auth/verify/resend", requireUser, async (req, res) => {
  if (ownsMailbox(req.user)) return res.json({ status: "already", user: publicUser(req.user) });
  if (!mailEnabled()) return res.status(503).json({ error: "Email isn't set up on this site yet. Please contact us." });
  const now = Date.now();
  let status;
  // Reserve before contacting the provider. The atomic update rechecks fresh
  // account data on every storage retry, so concurrent requests cannot reuse
  // the same allowance or overwrite another request's timestamps.
  const user = await users.update(req.user.id, (u) => {
    const sends = (u.verifySends || []).filter((t) => now - t < 24 * 60 * 60 * 1000);
    status = ownsMailbox(u) ? "already" : sends.some((t) => now - t < 60 * 1000) ? "recent" : sends.length >= 5 ? "daily" : "send";
    if (status !== "send") return UNCHANGED;
    u.verifySends = [...sends, now];
  });
  if (status === "already") return res.json({ status: "already", user: publicUser(user) });
  if (status === "recent") return res.status(429).json({ error: "A confirmation email was requested recently. Wait a minute before trying again, and check your spam folder too." });
  if (status === "daily") return res.status(429).json({ error: "You've requested several confirmation emails today. Check your spam folder, or contact us and we'll help." });
  try {
    if (!(await sendVerification(user, req))) return res.status(503).json({ error: "Email isn't set up on this site yet. Please contact us." });
  } catch (err) {
    // Keep the reservation: a provider can accept an email before its reply
    // fails. Refunding that attempt would let retries bypass the send limits.
    console.error("[verify] resend failed", req.user.id, err.message);
    return res.status(502).json({ error: "We couldn't send the email just now. Please try again in a few minutes." });
  }
  res.json({ status: "sent", email: user.email });
});

/* Changing the account's email (owner, 9 Dec). Step 1: the new address and
   the current password; a 6-digit code goes to the new address. Step 2: the
   code makes the change, which also confirms the new address. An account
   without a password (Google only) sets one first: Google sign-in finds
   accounts by their address, so the change unlinks Google until the person
   signs in with a Google account on the new address. The old address is
   told, and Stripe's receipts follow. */
app.post("/api/account/email", requireUser, async (req, res) => {
  const u = req.user;
  if (u.demo) return res.status(403).json({ error: DEMO_READ_ONLY, code: "demo_read_only" });
  if (!u.password) return res.status(400).json({ error: "Set a password first (Password and sign-in, below), then change your email.", code: "needs_password" });
  const to = String(req.body?.email || "").toLowerCase().trim();
  const password = String(req.body?.password || "").slice(0, 1000);
  const fields = {};
  if (!isEmail(to)) fields.email = "Enter a valid email address.";
  else if (to === u.email.toLowerCase()) fields.email = "That's already your email address.";
  else if (to === DEMO.email) fields.email = "That address can't be used.";
  if (!password) fields.password = "Enter your current password.";
  if (Object.keys(fields).length) return res.status(400).json({ error: Object.values(fields)[0], fields });
  const tooMany = { error: "Too many tries today. Please try again tomorrow, or contact us and we'll help.", code: "rate_limited" };
  // Each try counts against the account (guessing the password). The
  // connection's and the new mailbox's allowances count only codes actually
  // sent, so nobody can use them up to block someone else's change: 3 a day
  // from one account to one mailbox, 10 a day to a mailbox from everyone.
  if (await overLimit("emailchange", u.id, 10, DAY_MS)) return res.status(429).json(tooMany);
  if (!(await verifyPassword(password, u.password))) return res.status(400).json({ error: "That password isn't right.", fields: { password: "That password isn't right." } });
  const holder = await users.byEmail(to);
  if (holder && holder.id !== u.id) return res.status(409).json({ error: "Another account already uses that address.", fields: { email: "Another account already uses that address." } });
  if (!mailEnabled()) return res.status(503).json({ error: "Email isn't set up on this site yet. Please contact us." });
  // One at a time, narrowest first, stopping at the first refusal: a request
  // refused by the account's own allowances never counts against the
  // connection or the mailbox (QA 11 Dec: with all four counted together, one
  // account could use up a stranger's mailbox allowance with refused tries).
  const sendLimits = [
    ["emailchangesent", u.id, 5],
    ["emailchangeto", hashId(`${u.id}:${canonicalEmail(to)}`), 3],
    ["emailchangeip", req.ip || "unknown", 20],
    ["emailchangetoall", canonicalEmail(to), 10],
  ];
  for (const [bucket, id, limit] of sendLimits) if (await overLimit(bucket, id, limit, DAY_MS)) return res.status(429).json(tooMany);
  const pending = { email: to, at: new Date().toISOString() };
  const { subject, text, html } = emailChangeCodeEmail({ name: u.name, code: emailChangeCode(u.id, pending), link: `${appOrigin(req)}/app/account` });
  try {
    await sendMail({ from: { name: "Keeper Headshots", address: MAIL_FROM }, to: { name: u.name, address: to }, subject, text, html });
  } catch (err) {
    console.error("[email-change] code not sent", u.id, err.message);
    return res.status(502).json({ error: "We couldn't send the code just now. Please try again in a few minutes." });
  }
  // Saved once the code is on its way, so the page never waits for a code
  // that wasn't sent.
  const updated = await users.update(u.id, (x) => void (x.pendingEmail = pending));
  console.log("[email-change] code sent", u.id);
  res.json({ status: "sent", email: to, user: publicUser(updated) });
});

app.post("/api/account/email/confirm", requireUser, async (req, res) => {
  const pending = req.user.pendingEmail;
  if (!pendingEmailLive(pending)) return res.status(400).json({ error: "That code has expired. Enter your new address again to get a new one.", code: "no_pending" });
  const tooMany = { error: "Too many tries. Enter your new address again to get a new code.", code: "rate_limited" };
  if (await overLimit("emailchangecodeip", req.ip || "unknown", 30)) return res.status(429).json(tooMany);
  // Counting the try and checking the code are one write.
  let spent = false;
  let right = false;
  await users.update(req.user.id, (u) => {
    const p = u.pendingEmail;
    spent = !p || p.email !== pending.email || p.at !== pending.at || (p.tries || 0) >= 8;
    right = false;
    if (spent) return UNCHANGED;
    p.tries = (p.tries || 0) + 1;
    right = checkEmailChangeCode(u.id, p, req.body?.code);
  });
  if (spent) return res.status(429).json(tooMany);
  if (!right) return res.status(400).json({ error: "That code isn't right. Check the latest email we sent to your new address.", fields: { code: "That code isn't right." } });
  const from = req.user.email;
  const to = pending.email;
  const wasConfirmed = ownsMailbox(req.user);
  // The new mailbox's free-shoot use and photo checks come with it, as they
  // would for a new account on that mailbox (users.create).
  const [claimed, mailboxUsed] = await Promise.all([getJSON(freeClaimKey(to)).catch(() => null), mailboxChecks.used(to).catch(() => 0)]);
  let googleUnlinked = false;
  let updated;
  try {
    updated = await users.changeEmail(req.user.id, from, to, (u) => {
      if (u.pendingEmail?.email !== to) throw Object.assign(new Error("Another change was started."), { status: 409 });
      // Signed out meanwhile everywhere (a reset, a Google takeover, "No, it
      // wasn't me"): this session no longer speaks for the account.
      if ((u.sessionVersion || 0) !== (req.user.sessionVersion || 0)) throw Object.assign(new Error("Signed out meanwhile."), { status: 409 });
      u.email = to;
      confirmEmail(u);
      googleUnlinked = !!u.googleSub;
      delete u.googleSub;
      delete u.pendingEmail;
      u.verifySends = [];
      u.verifyCodeTries = 0;
      if (claimed && freeShootOffered()) u.usage = { ...u.usage, freeShootUsed: true };
      if (mailboxUsed > (u.usage?.checks || 0)) u.usage = { ...u.usage, checks: mailboxUsed };
      // Every other device is signed out (this one is signed in again below),
      // so someone who got in with the password can't keep a session the
      // owner doesn't know about.
      u.sessionVersion = (u.sessionVersion || 0) + 1;
      u.revokedSessions = [];
      u.emailChangedAt = new Date().toISOString();
    });
  } catch (err) {
    if (err?.status === 409) return res.status(409).json({ error: "Your account changed in another window. Reload the page.", code: "conflict" });
    throw err;
  }
  if (!updated) return res.status(409).json({ error: "Another account now uses that address.", fields: { code: "Another account now uses that address." } });
  setSession(res, updated);
  console.log("[email-change] changed", updated.id, googleUnlinked ? "(google unlinked)" : "");
  // The old address is told only if it was confirmed as this account's: an
  // unconfirmed one may be a stranger's (a mistyped sign-up, the usual reason
  // to change).
  if (mailEnabled() && wasConfirmed) {
    const { subject, text, html } = emailChangedEmail({ name: updated.name, newEmail: to, link: `${appOrigin(req)}/app/account` });
    background(sendMail({ from: { name: "Keeper Headshots", address: MAIL_FROM }, to: { name: updated.name, address: from }, subject, text, html }).catch((err) => console.warn("[email-change] notice to the old address failed", updated.id, err.message)));
  }
  background(updateCustomerEmail(updated).catch((err) => console.warn("[email-change] Stripe customer email not updated", updated.id, err.message)));
  const eventId = wasConfirmed ? undefined : afterVerified(updated, req);
  res.json({ status: "changed", user: publicUser(updated), googleUnlinked, eventId });
});

app.post("/api/auth/signout", async (req, res) => {
  try {
    await revokeSession(req);
  } catch (err) {
    // An account part-way through deletion has no sessions worth keeping:
    // let the browser sign out rather than trapping it in a signed-in state.
    if (err.status !== 410) {
      console.error("[signout] revoke", err.message);
      return res.status(503).json({ error: "Sign-out is temporarily unavailable. Please try again." });
    }
  }
  clearSession(res);
  res.json({ ok: true });
});

// Password reset. Step 1 emails a one-hour, single-use link (lib/auth.js
// resetToken). The answer is the same whether or not the address has an
// account, and each account gets at most 3 emails an hour, a minute apart.
const RESET_WINDOW_MS = 60 * 60 * 1000;
const RESET_MAX_SENDS = 3;
// And one network may ask for at most 30 reset emails an hour, whichever
// addresses they're for: the bot check is the main guard, but when it's off
// or Cloudflare can't be reached, this stops one network mailing many people.
const RESET_MAX_PER_IP = 30;

app.post("/api/auth/password/forgot", async (req, res) => {
  const email = req.body?.email;
  if (!isEmailOnFile(email)) return res.status(400).json({ error: "Please fix the highlighted fields.", fields: { email: "Enter a valid email address." } });
  // (Counted for every address, so a 429 doesn't reveal which have accounts.)
  if (!SIGNUP_LIMIT_EXEMPT.has(req.ip) && (await overLimit("resetnet", req.ip || "unknown", RESET_MAX_PER_IP))) return res.status(429).json({ error: "Too many reset requests from your network. Please wait a little and try again." });
  const human = await checkHuman(req.body?.turnstileToken, { ip: req.ip, action: "reset" });
  if (!human.ok) return res.status(400).json({ error: "We couldn't confirm you're a person. Please complete the security check and try again.", code: "bot_check" });
  if (!mailEnabled()) return res.status(503).json({ error: "Email isn't set up on this site yet. Please contact us to reset your password." });
  // Everything after the lookup happens after answering, so neither the
  // response nor its timing reveals whether the address has an account.
  const user = await users.byEmail(email);
  res.json({ status: "sent" });
  if (!user || user.demo) return;
  const origin = appOrigin(req);
  background(
    (async () => {
      // Record the send atomically first, so parallel requests can't get past the limit.
      const now = Date.now();
      let allowed = false;
      await users.update(user.id, (u) => {
        const sends = (u.resetSends || []).filter((t) => now - t < RESET_WINDOW_MS);
        allowed = sends.length < RESET_MAX_SENDS && !(sends.length && now - sends[sends.length - 1] < 60 * 1000);
        if (!allowed) return UNCHANGED;
        u.resetSends = [...sends, now];
      });
      if (!allowed) return;
      const link = `${origin}/reset?token=${resetToken(user)}`;
      const { subject, text, html } = passwordResetEmail({ name: user.name, link, first: !user.password, google: !!user.googleSub });
      await sendMail({ from: { name: "Keeper Headshots", address: MAIL_FROM }, to: { name: user.name, address: user.email }, subject, text, html });
    })().catch((err) => console.error("[reset] send failed", user.id, err.message)),
  );
});

// Step 2 sets the new password, signs out every other device (by bumping the
// session version) and signs this browser in.
// The reset page checks its link when it opens, so an expired or used link
// says so straight away rather than after a new password has been typed.
// Nothing changes here; the link is only used by the reset itself.
// The link already changed the password (lib/auth.js checkResetToken "used"):
// a retry of a reset that saved but timed out, say (A20-2).
const resetChanged = (res) => res.status(400).json({ error: "Your password was already changed with this link. Sign in with your new password.", code: "changed" });
app.post("/api/auth/password/reset/check", async (req, res) => {
  if (await overLimit("resetcheck", req.ip || "unknown", 60)) return res.status(429).json({ error: "Too many attempts. Please wait a little and try again." });
  const { user, error } = await checkResetToken(req.body?.token);
  if (error === "expired") return res.status(410).json({ error: "This reset link has expired. Ask for a new one below.", code: "expired" });
  if (error === "used") return resetChanged(res);
  if (error) return res.status(400).json({ error: "This reset link isn't valid or has already been used. Ask for a new one below.", code: "invalid" });
  // No password yet (made with Google, or one removed in a takeover): the page says "set", not "change".
  res.json({ ok: true, firstPassword: !user?.password });
});

app.post("/api/auth/password/reset", async (req, res) => {
  const { token, password } = req.body || {};
  if (!password || String(password).length < 8) return res.status(400).json({ error: "Please fix the highlighted fields.", fields: { password: "Use at least 8 characters." } });
  if (String(password).length > 200) return res.status(400).json({ error: "Please fix the highlighted fields.", fields: { password: "Use at most 200 characters." } });
  const invalid = () => res.status(400).json({ error: "This reset link isn't valid or has already been used. Ask for a new one below.", code: "invalid" });
  const { user, error } = await checkResetToken(token);
  if (error === "expired") return res.status(410).json({ error: "This reset link has expired. Ask for a new one below.", code: "expired" });
  if (error === "used") return resetChanged(res);
  if (error) return invalid();
  const hash = await hashPassword(String(password));
  const at = new Date().toISOString();
  let used = false;
  let newlyVerified = false;
  // Reset from the browser that made the account: it's the same person.
  const sameDevice = originDevice(req, user);
  // Listed for the nightly clean-up first (purgeForTakeover).
  if (!sameDevice && user.emailVerified === false && !paidWithMoney(user)) await putJSON(`${TAKEOVERS}${user.id}.json`, { at });
  let purge = false;
  const updated = await users.update(user.id, (u) => {
    purge = false;
    // Another request already used this link (the password changed since we checked).
    used = u.password !== user.password;
    if (used) return;
    u.password = hash;
    u.passwordChangedAt = at;
    u.resetUsed = { token: resetFingerprint(token), at };
    u.sessionVersion = (u.sessionVersion || 0) + 1;
    // From another browser, the earlier holder's email change goes too (A28-1).
    if (!sameDevice) delete u.pendingEmail;
    delete u.signinFails; // replaced by the shared counter below
    u.resetSends = [];
    // The link came from their inbox, so this also confirms the email address.
    newlyVerified = u.emailVerified === false;
    if (newlyVerified) {
      u.emailVerified = true;
      u.emailVerifiedAt = at;
      if (!sameDevice) {
        purge = !paidWithMoney(u);
        takenOver(u, at, purge);
      }
    } else if (!sameDevice) u.deviceEpoch = (u.deviceEpoch || 0) + 1; // the browsers that knew the old password stop counting as known devices
    delete u.emailVerifiedVia;
  }).catch(async (err) => {
    // A write that timed out may still have saved (lib/storage.js): if the
    // account now holds this reset, it worked (A20-2).
    if (!(err?.status >= 500)) throw err;
    const now = await users.byId(user.id).catch(() => null);
    if (now?.passwordChangedAt !== at || now.password !== hash) throw err;
    return now;
  });
  if (used) return invalid();
  if (purge) await purgeForTakeover(user.id).catch((err) => console.error("[takeover] purge (resumed tonight)", user.id, err.message));
  // Proving they own the inbox lifts any sign-in lock on the address.
  const lift = (r) => {
    r.ips = {};
    r.total = 0;
  };
  await Promise.all([0, 1].map((back) => withCounter("signin", user.email.toLowerCase(), SIGNIN_WINDOW_MS, lift, back))).catch(() => {});
  if (newlyVerified) {
    trackMeta("CompleteRegistration", { eventId: `reg_${user.id}`, user: updated, req });
    background(recordStep("verified", updated).catch(noteStats));
  }
  setSession(res, updated);
  // After a takeover this browser counts as the one that made it (takenOver).
  if (newlyVerified && !sameDevice) markOrigin(res, updated, req);
  res.json({ user: publicUser(updated) });
});

// Signs out every other browser and device; this one stays signed in.
app.post("/api/auth/signout-all", requireUser, async (req, res) => {
  if (req.user.demo) return res.status(403).json({ error: "The demo account is shared, so it can't sign out other devices." });
  const updated = await users.update(req.user.id, (u) => (u.sessionVersion = (u.sessionVersion || 0) + 1));
  setSession(res, updated);
  res.json({ ok: true });
});

app.get("/api/me", async (req, res) => {
  // (A photo check or extra looks a stopped request took come back here.)
  const user = await settleInterrupted(await currentUser(req));
  const { vision, imaging } = aiStatus();
  const optOut = gpc(req);
  // Session and privacy settings belong to this request, never a shared cache.
  res.set("Cache-Control", "private, no-store");
  res.json({ user: user ? publicUser(user) : null, ai: { vision, imaging }, meta: { pixelId: optOut ? null : metaPixelId(), optOut }, turnstile: { siteKey: turnstileSiteKey() }, google: google.googleEnabled(), stripe: { publishableKey: stripePublishableKey(), mode: stripeMode() } });
});

/* ------------------------------ Shoots ------------------------------ */

async function ownShoot(req, res, { full = true } = {}) {
  if (!/^sht_[\w-]{6,40}$/.test(String(req.params.id))) {
    res.status(404).json({ error: "We couldn't find that shoot." });
    return null;
  }
  const shoot = full ? await shoots.get(req.params.id) : await shoots.getMeta(req.params.id);
  if (!shoot || shoot.userId !== req.user.id) {
    res.status(404).json({ error: "We couldn't find that shoot." });
    return null;
  }
  return shoot;
}

const summary = (s) => summaryOf(shown(s));
const summaryOf = (s) => ({
  id: s.id,
  name: s.name,
  status: s.status,
  sample: !!s.sample,
  createdAt: s.createdAt,
  updatedAt: s.updatedAt,
  selfieCount: s.selfies.length,
  shotCount: (s.shots || []).length,
  doneCount: s.doneCount || 0,
  cover: s.cover || s.selfies[0]?.file || null,
  checkScore: s.check?.overall_score ?? null,
  bestScore: s.bestScore ?? null,
  team: s.team ? teams.cleanName(s.team.name) || "Team" : null,
});

app.get("/api/shoots", requireUser, async (req, res) => {
  const page = await listShootPage(req.user.id, { cursor: req.query.cursor ?? null, limit: req.query.limit === undefined ? 24 : Number(req.query.limit) });
  // Members who joined a team before accounts recorded it (lib/teams.js
  // accept sets joinedTeam): a team shoot here says they're on one.
  // (Not the admin's own "Include me" shoot: they aren't a member.)
  const teamShoot = !req.user.joinedTeam && page.shoots.find((s) => s.team?.id && s.team.id !== req.user.teamId);
  const user = teamShoot ? await users.update(req.user.id, (u) => (u.joinedTeam ? UNCHANGED : void (u.joinedTeam = teamShoot.team.id))).catch(() => null) : null;
  // A team seat a refund left unpaid can't be developed (develop: team_unpaid):
  // the dashboard mustn't offer it. ("own": the admin's own Include-me seat.)
  const unpaid = new Map();
  for (const s of page.shoots) if (s.team && ["draft", "checking", "checked"].includes(s.status) && !(await teams.seatPaid(s).catch(() => true))) unpaid.set(s.id, s.team.id === req.user.teamId ? "own" : "member");
  res.json({ shoots: page.shoots.map((s) => ({ ...summary(s), ...(unpaid.has(s.id) ? { teamUnpaid: unpaid.get(s.id) } : {}) })), nextCursor: page.nextCursor, ...(user ? { user: publicUser(user) } : {}) });
});

// Managed shoots move through durable deliveries even with no open browser.
// An earlier holder's selfies kept on a shoot developing after a takeover
// (purgeForTakeover) aren't listed (nor served: /media).
function shown(shoot) {
  // (A team shoot's name for the team was written when the person joined, perhaps
  // before names were cleaned.)
  if (shoot?.team && typeof shoot.team.name === "string") shoot = { ...shoot, team: { ...shoot.team, name: teams.cleanName(shoot.team.name) || "Team", ...(typeof shoot.team.ownerName === "string" ? { ownerName: teams.cleanName(shoot.team.ownerName, 80) } : {}) } };
  if (!Array.isArray(shoot?.dropSelfies)) return shoot;
  // (Its photo check, score included, is of those selfies.)
  return { ...shoot, selfies: (shoot.selfies || []).filter((p) => !shoot.dropSelfies.includes(p.file)), check: null, dropSelfies: undefined };
}
app.get("/api/shoots/:id", requireUser, async (req, res) => {
  const shoot = await ownShoot(req, res);
  if (!shoot) return;
  // The durable delivery normally does the work. If no frame is being worked
  // on (the queue is slow or not delivering), an open page moves the shoot on
  // itself; frame and review claims keep any frame from rendering twice.
  const busy = (shoot.shots || []).some((s) => s.status === "rendering" && Date.now() - Date.parse(s.startedAt) < 90_000)
    || (shoot.status === "reviewing" && shoot.reviewWorkerAt && Date.now() - Date.parse(shoot.reviewWorkerAt) < 90_000);
  if (!LIVE.includes(shoot.status) || (shoot.jobId && busy)) return res.json({ shoot: await withTeamPick(shown(shoot)) });
  // Upgrade earlier live shoots to a durable delivery.
  if (!shoot.jobId) await ensureShootJob(shoot.id).catch((err) => console.error("[shoot-job] upgrade", shoot.id, err.message));
  const moved = await advance(shoot.id, shoot).catch((err) => (console.error("[advance]", shoot.id, err.message), null));
  res.json({ shoot: await withTeamPick(shown(await shoots.get(shoot.id) || moved || shoot)) });
});
// A finished team shoot or its free reshoot: the team, and whether this is the
// shoot whose pick the admin sees (lib/teams.js teamPickFor). On every answer
// that returns such a shoot (QA 18 Dec: a pick dropped the note).
async function withTeamPick(s) {
  const teamPick = s?.status === "done" && (s.team || s.reshootOf) ? await teams.teamPickFor(s).catch(() => null) : null;
  return teamPick ? { ...s, teamPick } : s;
}

app.post("/api/shoots", requireUser, async (req, res) => {
  const plan = planFor(req.user);
  if (plan.tier === "demo") throw new PlanError(DEMO_READ_ONLY, "demo_read_only", 403);
  if (plan.needsEmail) throw new PlanError(EMAIL_UNCONFIRMED, "email_unconfirmed", 403);
  if (!plan.canDevelop) throw new PlanError(plan.started ? NO_SHOOTS_LEFT : CHOOSE_PACKAGE);
  const mine = await shoots.forUser(req.user.id);
  const drafts = mine.filter((s) => !s.sample && !(s.shots || []).length).length;
  if (drafts >= MAX_DRAFTS) return res.status(409).json({ error: `You have ${drafts} shoots that haven't been developed yet. Develop or delete one to start another.`, code: "too_many_drafts" });
  const count = mine.length + 1;
  const now = new Date().toISOString();
  const shoot = await shoots.create({
    id: id("sht"),
    userId: req.user.id,
    name: (typeof req.body?.name === "string" && teams.cleanName(req.body.name)) || `Shoot No. ${String(count).padStart(2, "0")}`,
    status: "draft",
    createdAt: now,
    selfies: [],
    check: null,
    looks: [],
    shots: [],
    review: null,
    error: null,
  });
  res.status(201).json({ shoot });
});

// Undeveloped shoots an account can have at once, and photos it can upload
// an hour: far above real use, but each photo is decoded and stored, so
// there's a ceiling.
const MAX_DRAFTS = 20;
const UPLOADS_PER_HOUR = 150;

// Photo checks per day for accounts past the free allowance (each is a paid
// AI call). Generous for real use: about seven re-checks of every shoot.
const DAILY_CHECKS = 40;

// Photos can be added or removed until developing starts, so a person can
// top up their set after the photo check without losing what they uploaded.
const canEditPhotos = (meta) => !meta.sample && ["draft", "checked", "error"].includes(meta.status) && !(meta.shots || []).length;

app.post("/api/shoots/:id/selfies", requireUser, async (req, res) => {
  if (req.user.demo) throw new PlanError(DEMO_READ_ONLY, "demo_read_only", 403);
  const meta = await ownShoot(req, res, { full: false });
  if (!meta) return;
  if (!canEditPhotos(meta)) return res.status(400).json({ error: "Photos can't be changed once developing has started. Start a new shoot instead." });
  if (meta.selfies.length >= MAX_SELFIES) return res.status(400).json({ error: `Up to ${MAX_SELFIES} photos per shoot. Remove one to make room.` });
  if (await overLimit("uploads", req.user.id, UPLOADS_PER_HOUR)) return res.status(429).json({ error: "That's a lot of photos in one hour. Please wait a little and try again." });
  const m = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(req.body?.photo || "");
  if (!m) return res.status(400).json({ error: "Photos must be JPG, PNG or WebP." });
  const selfie = await ingestSelfie(meta.id, Buffer.from(m[2], "base64"));
  // Added atomically, re-checking the rules against the stored shoot, so
  // parallel uploads can't drop each other or go past the limit.
  let refused = null;
  let count = 0;
  await shoots.updateMeta(meta.id, (fresh) => {
    if (!canEditPhotos(fresh)) refused = "Photos can't be changed once developing has started. Start a new shoot instead.";
    else if (fresh.selfies.length >= MAX_SELFIES) refused = `Up to ${MAX_SELFIES} photos per shoot. Remove one to make room.`;
    if (refused) return false;
    fresh.selfies.push(selfie);
    count = fresh.selfies.length;
    // The set changed, so the old check no longer describes it.
    Object.assign(fresh, { check: null, status: "draft", error: null });
  });
  if (refused) {
    await deleteMedia(selfie.file).catch(() => {});
    return res.status(400).json({ error: refused });
  }
  res.status(201).json({ selfie, count });
});

app.delete("/api/shoots/:id/selfies/:name", requireUser, async (req, res) => {
  const meta = await ownShoot(req, res, { full: false });
  if (!meta) return;
  if (!canEditPhotos(meta)) return res.status(400).json({ error: "Photos can't be changed once developing has started." });
  const file = `${meta.id}/${req.params.name}`;
  let problem = null;
  let removed = null;
  await shoots.updateMeta(meta.id, (m) => {
    const index = m.selfies.findIndex((s) => s.file === file);
    if (!canEditPhotos(m)) problem = [400, "Photos can't be changed once developing has started."];
    else if (index < 0) problem = [404, "That photo isn't in this shoot."];
    else if (m.selfies.length <= 1) problem = [400, "A shoot needs at least one photo."];
    if (problem) return false;
    [removed] = m.selfies.splice(index, 1);
    // Keep the rest of the photo check, re-pointed at the remaining photos.
    if (m.check?.photos) {
      m.check.photos = m.check.photos.filter((p) => p.index !== index).map((p) => (p.index > index ? { ...p, index: p.index - 1 } : p));
    }
  });
  if (problem) return res.status(problem[0]).json({ error: problem[1] });
  // (Nothing changed: the shoot was deleted meanwhile.)
  if (!removed) return res.status(404).json({ error: "We couldn't find that shoot." });
  await deleteMedia(removed.file);
  res.json({ shoot: await shoots.get(meta.id) });
});

function requireAI(kind, res) {
  const s = aiStatus();
  if (kind === "vision" && !s.vision) {
    res.status(503).json({ error: "The AI studio is temporarily unavailable. Please try again later.", code: "ai_not_configured" });
    return false;
  }
  if (kind === "imaging" && !s.imaging) {
    res.status(503).json({ error: "The AI studio is temporarily unavailable. Please try again later.", code: "ai_not_configured" });
    return false;
  }
  return true;
}

// A develop claim older than this with nothing developed is one a crashed
// instance left behind (see the generate route).
const STALE_CLAIM_MS = Number(process.env.STALE_CLAIM_MS || 2 * 60 * 1000);

// A free photo check, or an extra look, counts as used only once its step
// completes. Taking one records it on the account with the time
// (u.checking, u.addingLooks), and finishing the step clears the record. A
// record older than any request can run (Vercel stops a function at 300 s)
// was left by one that was stopped partway: the next request from that
// account settles it, giving back what the step didn't finish (or keeping
// it if the step did). Each settlement is conditional on the record, in the
// same atomic write, so nothing is given back twice.
const PENDING_TAKE_MS = Number(process.env.PENDING_TAKE_MS || 6 * 60 * 1000);
const pendingStale = (p) => !(Date.now() - Date.parse(p?.at) <= PENDING_TAKE_MS);
async function settleInterrupted(user) {
  if (!user || ![...Object.values(user.checking || {}), ...Object.values(user.addingLooks || {})].some(pendingStale)) return user;
  for (const [key, p] of Object.entries(user.checking || {})) if (pendingStale(p)) await settleCheck(user.id, key, p).catch((e) => console.error("[check] settle", key, e.message));
  for (const [sid, p] of Object.entries(user.addingLooks || {})) if (pendingStale(p)) await settleLooks(user.id, sid, p).catch((e) => console.error("[more-looks] settle", sid, e.message));
  return (await users.byId(user.id).catch(() => null)) || user;
}
function dropPending(u, key) {
  delete u.checking[key];
  if (!Object.keys(u.checking).length) delete u.checking;
}
// A photo check the request didn't see through: it finished if the shoot
// holds a result from this run; otherwise its free check (and its place in
// the day's count) comes back. A finished retake is given back as the check
// endpoint would have.
async function settleCheck(uid, key, p) {
  // (A failed read throws: the record stays for a later request.)
  const m = p.sid ? await shoots.getMeta(p.sid) : null;
  const done = !!m && m.checkStartedAt === p.at && m.status !== "checking" && !!m.check?.at && Date.parse(m.check.at) >= Date.parse(p.at);
  const retake = done && m.check.verdict === "retake";
  const held = p.email ? await mailboxChecks.unhold(p.email, key, done ? (retake ? "free" : false) : true) : null;
  await users.update(uid, (u) => {
    const q = u.checking?.[key];
    if (!q) return UNCHANGED;
    dropPending(u, key);
    if (q.account && (!done || retake)) u.usage = { ...u.usage, checks: Math.max(0, (u.usage?.checks || 0) - 1) };
    const d = u.usage?.checkDay;
    if (q.daily && !done && d?.date === q.day) u.usage = { ...u.usage, checkDay: { date: d.date, n: Math.max(0, d.n - 1) } };
  });
  if (retake && held === "free") await shoots.updateMeta(p.sid, (x) => (x.check && x.checkStartedAt === p.at ? void (x.check.refunded = true) : false)).catch(() => {});
}
// Extra looks taken for a shoot that didn't get them come back.
async function settleLooks(uid, sid, p) {
  const m = await shoots.getMeta(sid);
  const have = new Set((m?.looks || []).map((l) => lookFor(l.backdrop, l.outfit)?.id));
  const added = !!m && (p.looks || []).length > 0 && p.looks.every((id) => have.has(id));
  await users.update(uid, (u) => {
    const q = u.addingLooks?.[sid];
    if (!q || q.at !== p.at) return UNCHANGED;
    delete u.addingLooks[sid];
    if (!Object.keys(u.addingLooks).length) delete u.addingLooks;
    // (A shoot deleted since takes its unused extra looks with it.)
    if (!added && m && q.n > 0) u.extraLooks = { ...u.extraLooks, [sid]: (u.extraLooks?.[sid] || 0) + q.n };
  });
}

app.post("/api/shoots/:id/check", requireUser, async (req, res) => {
  const meta = await ownShoot(req, res, { full: false });
  if (!meta || !requireAI("vision", res)) return;
  req.user = await settleInterrupted(req.user);
  if (meta.sample) return res.status(400).json({ error: "Sample shoots are read-only. Start a new shoot to use your own photos." });
  if (!meta.selfies.length) return res.status(400).json({ error: "Add at least one photo first." });
  const staleCheck = checkRunStale(meta);
  if (meta.status === "checking" && !staleCheck) return res.status(409).json({ error: "A photo check is already running for this shoot." });
  if (!canEditPhotos(meta) && !staleCheck) return res.status(409).json({ error: "This shoot has already been developed. Start a new shoot to check new photos." });
  const plan = planFor(req.user);
  if (plan.tier === "demo") throw new PlanError(DEMO_READ_ONLY, "demo_read_only", 403);
  // A team seat was paid for by the admin (lib/teams.js), and a free reshoot
  // costs nothing (see /reshoot), so the free allowance neither gates it nor is
  // spent on it; only the daily cap applies. A reshoot's first few checks are
  // free; after that they count like any other. They're counted on the
  // original, so deleting and remaking the reshoot doesn't start them again.
  const reshootOriginal = await reshootGrant(meta, req.user.id);
  // A team shoot (and its free reshoot) can go ahead on the invitation alone (lib/teams.js).
  if (plan.needsEmail && !((meta.team || reshootOriginal?.team) && emailVerified(req.user))) throw new PlanError(EMAIL_UNCONFIRMED, "email_unconfirmed", 403);
  const limitMsg = `Free accounts include ${FREE.checks} photo checks, and you've used them. Buy a package to keep going.`;
  const freeReshoot = !!reshootOriginal && (reshootOriginal.reshootChecks || 0) < RESHOOT_FREE_CHECKS;
  // (A seat the admin's refund left unpaid is the person's own check again.)
  const teamSeat = (!!meta.team && meta.paidWith === "team" && (await teams.seatPaid(meta).catch(() => false))) || freeReshoot;
  // Customers pay up front: with no package (and no free shoot), a shoot
  // can't be developed, so its photos aren't checked either (each check is a
  // paid AI call). Team shoots and free reshoots still are.
  // (A free reshoot's checks are used up: the person has had a shoot, team
  // members too, so it's never "your first shoot".)
  if (plan.tier === "none" && !teamSeat) throw new PlanError(reshootOriginal ? `Your free reshoot's ${RESHOOT_FREE_CHECKS} photo checks are used. Buy a package to check photos and develop this shoot.` : plan.started ? "Buy a package to check photos and develop this shoot." : CHOOSE_PACKAGE);
  // Before the free shoot (no address for this mailbox has had it), checks
  // past the free allowance come from a daily one instead, so nobody is left
  // unable to see a result without buying.
  const beforeShoot = async () => plan.tier === "trial" && !plan.needsEmail && !(await getJSON(freeClaimKey(req.user.email)).catch(() => null));
  let extra = false;
  if (plan.checksLeft === 0 && !teamSeat) {
    if (!(await beforeShoot())) throw new PlanError(limitMsg);
    extra = true;
  }
  const extraDayMsg = `That's ${FREE.checksPerDayBeforeShoot} photo checks today. You can check more photos tomorrow, or start your free shoot with photos that passed.`;
  // One check at a time per shoot: a double-click doesn't run (or count) twice.
  const startedAt = await beginCheck(meta.id);
  if (!startedAt) return res.status(409).json({ error: "A photo check is already running for this shoot." });
  // Reserve the check before the (paid) AI call so parallel requests can't
  // exceed the allowance; give it back if the check fails. Free accounts have
  // a lifetime allowance; paid accounts a generous daily one (each check is a
  // paid AI call, and a package alone shouldn't make them unlimited).
  const counted = plan.tier !== "owner";
  // Free checks are shared by every address for the same mailbox.
  const perMailbox = plan.checksLeft != null && !teamSeat;
  let mailboxReserved = false;
  let mailboxTotal = 0;
  const today = new Date().toISOString().slice(0, 10);
  const dayMsg = `That's ${DAILY_CHECKS} photo checks today. You can check more photos tomorrow.`;
  // What this check takes is recorded on the account first (see
  // settleInterrupted), named by the run, and the mailbox reservations carry
  // the same name: if the request is stopped partway, they come back.
  const pendingKey = `${meta.id}@${startedAt}`;
  const takes = counted || perMailbox || extra;
  let marked = false;
  try {
    if (takes) {
      await users.update(req.user.id, (u) => void (u.checking = { ...u.checking, [pendingKey]: { sid: meta.id, at: startedAt, email: req.user.email, day: today } }));
      marked = true;
    }
    if (perMailbox && !extra) {
      const total = await mailboxChecks.reserve(req.user.email, FREE.checks, req.user.usage?.checks || 0, pendingKey);
      if (total === null) {
        await users.update(req.user.id, (u) => (u.usage = { ...u.usage, checks: Math.max(u.usage?.checks || 0, FREE.checks) })).catch(() => {});
        // The last free check went to another request just now.
        if (!(await beforeShoot())) throw new PlanError(limitMsg);
        extra = true;
      } else {
        mailboxReserved = true;
        mailboxTotal = total;
      }
    }
    if (extra) {
      if (!(await mailboxChecks.reserveToday(req.user.email, FREE.checksPerDayBeforeShoot, today, pendingKey))) throw new PlanError(extraDayMsg, "daily_checks", 429);
    }
    if (counted) {
      await users.update(req.user.id, (u) => {
        // (A reserved mailbox check is this request's, whatever another
        // request has just written to the account's count.)
        if (!teamSeat && !extra && !mailboxReserved && planFor(u).checksLeft === 0) throw new PlanError(limitMsg);
        const day = u.usage?.checkDay?.date === today ? u.usage.checkDay.n : 0;
        if (day >= DAILY_CHECKS) throw new PlanError(dayMsg, "daily_checks", 429);
        // Shows what's left for the whole mailbox, not just this address.
        u.usage = { ...u.usage, ...(teamSeat || extra ? {} : { checks: Math.max((u.usage?.checks || 0) + 1, mailboxTotal) }), checkDay: { date: today, n: day + 1 } };
        // (In the same write: what a stopped request gives back.)
        if (u.checking?.[pendingKey]) Object.assign(u.checking[pendingKey], { account: !(teamSeat || extra), daily: true });
      });
    }
  } catch (err) {
    if (marked) {
      await mailboxChecks.unhold(req.user.email, pendingKey, true).catch(() => {});
      await users.update(req.user.id, (u) => (u.checking?.[pendingKey] ? void dropPending(u, pendingKey) : UNCHANGED)).catch(() => {});
    }
    await shoots.updateMeta(meta.id, (m) => (m.status === "checking" && m.checkStartedAt === startedAt ? void Object.assign(m, { status: statusWithoutCheck(m) }) : false)).catch(() => {});
    throw err;
  }
  try {
    await runCheck(meta.id, startedAt);
    background(recordStep("checked", req.user).catch(noteStats));
    if (freeReshoot) await shoots.updateMeta(reshootOriginal.id, (m) => void (m.reshootChecks = (m.reshootChecks || 0) + 1)).catch(() => {});
    // A check that asks for new selfies doesn't use up a free check: retaking
    // them isn't held against anyone. (It still counts toward the daily cap.)
    const checked = await shoots.getMeta(meta.id).catch(() => null);
    const retake = checked?.check?.verdict === "retake" && checked.checkStartedAt === startedAt;
    // The check is done: what it took is kept (the account's record goes
    // last, so a request stopped before then is settled the same way).
    if (marked) await mailboxChecks.unhold(req.user.email, pendingKey, retake && mailboxReserved ? "free" : false).catch(() => {});
    // (A check past the free allowance, before the free shoot, still counts
    // toward that day's allowance: it's the cap on these.)
    const giveBack = retake && counted && !teamSeat && !extra;
    if (marked || giveBack)
      await users
        .update(req.user.id, (u) => {
          const had = !!u.checking?.[pendingKey];
          if (had) dropPending(u, pendingKey);
          if (giveBack) u.usage = { ...u.usage, checks: Math.max(0, (u.usage?.checks || 0) - 1) };
          else if (!had) return UNCHANGED;
        })
        .catch(() => {});
    // Going ahead with these photos anyway (generate) counts it after all.
    if (retake && mailboxReserved) await shoots.updateMeta(meta.id, (m) => (m.check && m.checkStartedAt === startedAt ? void (m.check.refunded = true) : false)).catch(() => {});
  } catch (err) {
    // Given back once: only while this check's record is on the account.
    if (marked) {
      await mailboxChecks.unhold(req.user.email, pendingKey, true).catch(() => {});
      await users
        .update(req.user.id, (u) => {
          const q = u.checking?.[pendingKey];
          if (!q) return UNCHANGED;
          dropPending(u, pendingKey);
          const d = u.usage?.checkDay;
          u.usage = { ...u.usage, ...(q.account ? { checks: Math.max(0, (u.usage?.checks || 0) - 1) } : {}), ...(q.daily && d?.date === today ? { checkDay: { date: today, n: Math.max(0, d.n - 1) } } : {}) };
        })
        .catch(() => {});
    }
    throw err;
  }
  res.json({ shoot: await shoots.get(meta.id) });
});

app.post("/api/shoots/:id/generate", requireUser, async (req, res) => {
  const meta = await ownShoot(req, res, { full: false });
  if (!meta || !requireAI("imaging", res) || !requireAI("vision", res)) return;
  if (meta.sample) return res.status(400).json({ error: "Sample shoots are read-only." });
  if (!meta.check) return res.status(400).json({ error: "Run the photo check first." });
  // Under MIN_CHECK_SCORE a set never develops: new selfies first. A retake
  // above it (under RECOMMENDED_CHECK_SCORE, or judged one) goes ahead only
  // when the person chose to continue anyway. Older checks are held to this too.
  if (checkBlocks(meta.check)) return res.status(400).json({ error: `These photos scored ${meta.check.overall_score}, and a shoot needs at least ${MIN_CHECK_SCORE} so your headshots look like you. Follow the directions on this page, add new selfies and re-check.`, code: "retake_needed" });
  if (gateCheck({ ...meta.check }).verdict === "retake" && !req.body?.override) return res.status(400).json({ error: `These photos scored ${meta.check.overall_score}; we recommend ${RECOMMENDED_CHECK_SCORE} or more. Add new selfies, or continue with these anyway.`, code: "retake_recommended" });
  if (LIVE.includes(meta.status)) return res.status(409).json({ error: "This shoot is already in progress." });
  // A shoot is developed once; retries of failed frames go through /resume.
  if (meta.status !== "checked" || (meta.shots || []).length) return res.status(409).json({ error: "This shoot has already been developed. Start a new shoot for new looks." });
  // A team shoot always uses the team's looks, whatever is sent, and a free
  // reshoot the original shoot's looks (copied onto it when it was made).
  const reshootFrom = meta.reshootOf && !meta.team ? await reshootGrant(meta, req.user.id) : null;
  const asked = meta.team ? meta.team.looks : reshootFrom ? meta.looks : req.body?.looks;
  const looks = (Array.isArray(asked) ? asked : []).map((l) => (l && typeof l === "object" ? lookFor(String(l.backdrop), String(l.outfit)) : null)).filter(Boolean);
  const unique = [...new Map(looks.map((l) => [l.id, l])).values()];
  if (!unique.length) return res.status(400).json({ error: "Pick at least one look." });
  if (unique.length > MAX_LOOKS) return res.status(400).json({ error: `Pick up to ${MAX_LOOKS} looks.` });
  // Pay for the shoot: owner free; the free trial covers up to FREE.looks
  // looks; otherwise it uses one credit. The shoot is claimed first (write-once)
  // so two clicks can't charge twice, and the charge is re-checked inside an
  // atomic update of the user record so two shoots can't share one credit.
  const plan = planFor(req.user);
  if (plan.tier === "demo") throw new PlanError(DEMO_READ_ONLY, "demo_read_only", 403);
  const claimKey = `claims/develop/${meta.id}.json`;
  if (!(await createJSON(claimKey, { userId: req.user.id, at: new Date().toISOString() }))) {
    // A claim left behind by a develop that died between charging and writing
    // the plan (the shoot is still "checked" with nothing developed) is taken
    // over after a couple of minutes; the charge it made is reused below.
    // Taken over atomically: of several requests at once, exactly one wins.
    let won = false;
    await updateJSON(claimKey, (left) => {
      won = false; // the callback may run again after a write conflict
      const stale = left && left.userId === req.user.id && Date.now() - Date.parse(left.at || 0) > STALE_CLAIM_MS;
      if (!stale) return UNCHANGED;
      won = true;
      return { userId: req.user.id, at: new Date().toISOString(), retaken: true };
    }).catch(() => null);
    if (!won) return res.status(409).json({ error: "This shoot is already in progress." });
  }
  let charged = null;
  let paidBy = null;
  let reshootMarked = null;
  try {
    // A team shoot was paid for when its invite was sent, unless a refund since took that back.
    if (meta.team && !(await teams.seatPaid(meta))) throw new PlanError(meta.team.id === req.user.teamId ? "Your refund took back the shoot that paid for your own team seat. Buy a package to pay for it again, or delete this shoot." : "This team shoot is no longer paid for. Ask your team admin to buy a package or get in touch with us.", "team_unpaid", 402);
    const original = await reshootGrant(meta, req.user.id);
    // A reshoot whose original is gone (deleted) develops like any other shoot.
    if (meta.reshootOf && !original) {
      delete meta.reshootOf;
      delete meta.reshootLooks;
    }
    if (original) {
      if (unique.length > (meta.reshootLooks || 1)) throw new PlanError(`Your free reshoot includes up to ${meta.reshootLooks || 1} look${(meta.reshootLooks || 1) === 1 ? "" : "s"}. Remove ${unique.length - (meta.reshootLooks || 1)} to continue.`, "too_many_looks", 400);
      // The free reshoot is used once it develops (deleting it doesn't give it
      // back): marked before developing, and given back below if that fails.
      let marked = false;
      await shoots.updateMeta(original.id, (m) => {
        marked = false; // the callback may run again after a write conflict
        if (m.reshootId !== meta.id || (m.reshootUsed && m.reshootUsed !== meta.id)) return false;
        m.reshootUsed = meta.id;
        marked = true;
      });
      if (!marked) throw new PlanError("This free reshoot has already been used.", "reshoot_used", 409);
      reshootMarked = original.id;
      meta.paidWith = "reshoot";
      if (original.preview) meta.preview = true;
    } else if (plan.tier !== "owner" && !meta.team) {
      if (plan.needsEmail && !plan.credits) throw new PlanError(EMAIL_UNCONFIRMED, "email_unconfirmed", 403);
      // One free shoot per mailbox, however the address is written.
      // Only a mailbox its owner confirmed can claim it (a paid but unconfirmed
      // account develops from its credits instead).
      const wantsFree = plan.freeShootAvailable && ownsMailbox(req.user) && unique.length <= FREE.looks;
      let freeOk = false;
      if (wantsFree) {
        const key = freeClaimKey(req.user.email);
        freeOk = (await createJSON(key, { userId: req.user.id, shootId: meta.id, at: new Date().toISOString() })) || (await getJSON(key))?.userId === req.user.id;
      }
      await users.update(req.user.id, (u) => {
        charged = null; // the callback may run again after a write conflict
        paidBy = null;
        const p = planFor(u);
        // Charged by an earlier try that died before the plan was written: don't charge again.
        const before = u.developing?.[meta.id];
        const kind = typeof before === "object" ? before?.charged : before;
        if (kind === "free" || kind === "credit") {
          charged = kind;
          paidBy = before?.paidBy || null;
          return UNCHANGED;
        }
        if (freeOk && p.freeShootAvailable && ownsMailbox(u)) {
          u.usage = { ...u.usage, freeShootUsed: meta.id };
          charged = "free";
        } else if (p.credits > 0) {
          paidBy = creditSource(u);
          u.credits = p.credits - 1;
          charged = "credit";
        } else if (wantsFree && !freeOk) {
          throw new PlanError("The free shoot has already been used for this email address. Buy a package to keep going.", "free_used");
        } else if (p.freeShootAvailable && unique.length > FREE.looks) {
          throw new PlanError(`Your free shoot includes up to ${FREE.looks} looks. Remove ${unique.length - FREE.looks} to continue.`, "too_many_looks", 400);
        } else {
          throw new PlanError(p.started ? NO_SHOOTS_LEFT : CHOOSE_PACKAGE);
        }
        u.developing = { ...u.developing, [meta.id]: paidBy ? { charged, paidBy, at: new Date().toISOString() } : charged };
      });
      meta.paidWith = charged;
      if (paidBy) meta.paidBy = paidBy;
      // The free shoot is a watermarked preview until a package is bought (lib/preview.js).
      if (charged === "free") meta.preview = true;
    }
    const started = await startGeneration(meta, unique);
    reshootMarked = null;
    // A photo check given back as a retake counts after all when the person
    // goes ahead with those photos.
    if (meta.check?.refunded && req.body?.override && planFor(req.user).checksLeft != null) background(countRefundedCheck(req.user).catch(() => {}));
    // (developed: the dashboard says "your next shoot", not "your first",
    // lib/plan.js; whoever paid, the account, its team or a free reshoot.)
    if (charged || !req.user.developed)
      await users
        .update(req.user.id, (u) => {
          if (!u.developing?.[meta.id] && u.developed) return UNCHANGED;
          if (u.developing?.[meta.id]) delete u.developing[meta.id];
          u.developed = true;
        })
        .catch(() => {});
    background(recordStep("developed", req.user).catch(noteStats));
    res.status(202).json({ shoot: started });
  } catch (err) {
    // Nothing was developed: give back what was charged, once. The charge is
    // recorded on the account (u.developing) until the shoot starts, so the
    // refund and the record's removal are one write: two failing requests
    // can't both refund it, and a charge the shoot did use is never refunded.
    if (charged) {
      let refunded = null;
      await users.update(req.user.id, (u) => {
        refunded = null;
        const memo = u.developing?.[meta.id];
        if (!memo) return UNCHANGED;
        const kind = typeof memo === "object" ? memo.charged : memo;
        if (kind === "credit") teams.undoDevelopCharge(u, meta.id);
        else delete u.developing[meta.id];
        if (kind === "free" && u.usage?.freeShootUsed === meta.id) u.usage = { ...u.usage, freeShootUsed: null };
        refunded = kind;
      }).catch((e) => console.error("[generate] refund", e.message));
      if (refunded === "free") {
        // The mailbox's free-shoot claim comes back with it.
        const freeKey = freeClaimKey(req.user.email);
        if ((await getJSON(freeKey).catch(() => null))?.shootId === meta.id) await del(freeKey).catch(() => {});
      }
    }
    if (reshootMarked) await shoots.updateMeta(reshootMarked, (m) => (m.reshootUsed === meta.id ? void delete m.reshootUsed : false)).catch(() => {});
    await del(claimKey).catch(() => {});
    throw err;
  }
});

// Counts one free photo check (see the check endpoint's retake refund).
async function countRefundedCheck(user) {
  const total = await mailboxChecks.reserve(user.email, FREE.checks, user.usage?.checks || 0);
  if (total === null) return;
  await users.update(user.id, (u) => void (u.usage = { ...u.usage, checks: Math.max((u.usage?.checks || 0) + 1, total) }));
}

// Extra looks bought with a preview offer ("Preview + 2 more looks"): they're
// added to that shoot and developed. The credit is taken first, atomically,
// and given back if the shoot can't take them (or the request is stopped
// before it could: settleInterrupted).
// Frames are rendered from the shoot's selfies: without them (removed at a
// takeover, server.js purgeForTakeover) there's nothing to render from.
const NO_SELFIES = "This shoot's selfies were removed, so it can't develop more headshots. Start a new shoot with your own selfies.";
app.post("/api/shoots/:id/more-looks", requireUser, async (req, res) => {
  req.user = await settleInterrupted(req.user);
  const meta = await ownShoot(req, res, { full: false });
  if (!meta || !requireAI("imaging", res) || !requireAI("vision", res)) return;
  if (!(meta.selfies || []).length) return res.status(409).json({ error: NO_SELFIES, code: "no_selfies" });
  const have = req.user.extraLooks?.[meta.id] || 0;
  if (!have) return res.status(400).json({ error: "This shoot has no extra looks to add." });
  if (LIVE.includes(meta.status)) return res.status(409).json({ error: "This shoot is still in progress." });
  const existing = new Set((meta.looks || []).map((l) => lookFor(l.backdrop, l.outfit)?.id));
  const asked = Array.isArray(req.body?.looks) ? req.body.looks : [];
  const looks = [...new Map(asked.map((l) => (l && typeof l === "object" ? lookFor(String(l.backdrop), String(l.outfit)) : null)).filter((l) => l && !existing.has(l.id)).map((l) => [l.id, l])).values()];
  if (!looks.length) return res.status(400).json({ error: "Pick a look this shoot doesn't have yet." });
  if (looks.length > have) return res.status(400).json({ error: `Pick up to ${have} look${have === 1 ? "" : "s"}.` });
  if (existing.size + looks.length > MAX_LOOKS) return res.status(400).json({ error: `A shoot has at most ${MAX_LOOKS} looks. Pick ${Math.max(0, MAX_LOOKS - existing.size)} or fewer.` });
  // Taken with a record of what was taken (settleInterrupted), in one write,
  // and the record is cleared once the shoot has the looks: a request
  // stopped in between gives them back. While a record is there, the shoot's
  // looks are being added.
  let taken = false;
  let busy = false;
  const at = new Date().toISOString();
  await users.update(req.user.id, (u) => {
    taken = busy = false;
    if (u.addingLooks?.[meta.id]) {
      busy = true;
      return UNCHANGED;
    }
    const left = u.extraLooks?.[meta.id] || 0;
    if (left < looks.length) return UNCHANGED;
    u.extraLooks = { ...u.extraLooks, [meta.id]: left - looks.length };
    if (!u.extraLooks[meta.id]) delete u.extraLooks[meta.id];
    u.addingLooks = { ...u.addingLooks, [meta.id]: { n: looks.length, looks: looks.map((l) => l.id), at } };
    taken = true;
  });
  if (busy) return res.status(409).json({ error: "This shoot is busy. Try again in a moment." });
  if (!taken) return res.status(409).json({ error: "Those looks have already been added." });
  // Settles this request's record: given back (refund) or kept.
  const settle = (refund) =>
    users
      .update(req.user.id, (u) => {
        if (u.addingLooks?.[meta.id]?.at !== at) return UNCHANGED;
        delete u.addingLooks[meta.id];
        if (!Object.keys(u.addingLooks).length) delete u.addingLooks;
        if (refund) u.extraLooks = { ...u.extraLooks, [meta.id]: (u.extraLooks?.[meta.id] || 0) + looks.length };
      })
      .catch((e) => console.error("[more-looks] settle", e.message));
  try {
    if (!(await addLooks(meta.id, looks))) {
      await settle(true);
      return res.status(409).json({ error: "This shoot is busy. Try again in a moment." });
    }
  } catch (err) {
    await settle(true);
    throw err;
  }
  await settle(false);
  res.status(202).json({ shoot: await shoots.get(meta.id), user: publicUser(await users.byId(req.user.id)) });
});

app.post("/api/shoots/:id/resume", requireUser, async (req, res) => {
  if (req.user.demo) throw new PlanError(DEMO_READ_ONLY, "demo_read_only", 403);
  const shoot = await ownShoot(req, res);
  if (!shoot || !requireAI("imaging", res)) return;
  if (LIVE.includes(shoot.status)) return res.status(409).json({ error: "This shoot is still in progress." });
  // Pending frames on a stopped shoot (an interrupted retry) are resumable too.
  if (!shoot.shots.some((s) => s.status === "error" || s.status === "pending")) return res.status(400).json({ error: "Nothing to resume." });
  if (!(shoot.selfies || []).length) return res.status(409).json({ error: NO_SELFIES, code: "no_selfies" });
  if (await paidForRefunded(shoot, req.user)) return res.status(402).json({ error: REFUNDED_SHOOT, code: "refunded" });
  // Retries are free, but capped so a shoot that keeps failing can't loop forever.
  // Counted atomically; a second click in the same moment is ignored, not counted.
  let refused = null;
  const now = Date.now();
  await shoots.updateMeta(shoot.id, (m) => {
    refused = null; // the callback may run again after a write conflict
    if (LIVE.includes(m.status)) refused = "busy";
    else if (m.resumeStartedAt && now - Date.parse(m.resumeStartedAt) < 15_000) refused = "soon";
    else if ((m.resumes || 0) >= MAX_RESUMES) refused = "limit";
    if (refused) return false;
    m.resumes = (m.resumes || 0) + 1;
    m.resumeStartedAt = new Date(now).toISOString();
  });
  if (refused === "busy") return res.status(409).json({ error: "This shoot is still in progress." });
  // (A double click, or frames that failed again within seconds.)
  if (refused === "soon") return res.status(429).json({ error: "That was just retried. Give it a few seconds, then try again.", code: "retry_soon" });
  if (refused === "limit") return res.status(429).json({ error: "These frames still didn't develop after several tries. Contact us and we'll sort it out.", code: "resume_limit" });
  res.status(202).json({ shoot: await retryFailed(shoot.id) });
});

// A free reshoot: when our quality check held back several frames because
// they didn't look enough like the person, the selfies are usually why, so a
// new shoot with new selfies costs nothing (no credit, free shoot or free
// photo check). One per developed shoot, with the same looks; the new shoot
// keeps the original's preview status. Team shoots get one too: the reshoot
// is the member's own shoot (not a team seat), so it uses no other seat and
// none of the admin's shoots, and the admin's team page shows it once done
// (lib/teams.js teamStatus). The original records the reshoot
// (reshootId) and the reshoot points back (reshootOf): both must match for
// the reshoot to develop free.
const heldForLikeness = (shoot) => (shoot.shots || []).filter((t) => t.status === "error" && (t.qa?.history?.at(-1)?.likeness ?? 10) < 8).length;
const RESHOOT_MIN_HELD = 2;
// Photo checks on a reshoot that don't use the free allowance.
const RESHOOT_FREE_CHECKS = 3;

async function reshootGrant(meta, userId) {
  if (!meta?.reshootOf) return null;
  const original = await shoots.getMeta(meta.reshootOf).catch(() => null);
  if (!original || original.userId !== userId || original.reshootId !== meta.id) return null;
  // (The original's package was refunded since: the reshoot isn't free.)
  return (await reshootRefunded(original, await users.byId(userId))) ? null : original;
}
// A team shoot's free reshoot also goes when the admin's package that paid
// for the seat was refunded in full, as a customer's own shoot's does. (Its
// free retries still follow the seat: paidForRefunded.)
const reshootRefunded = async (meta, user) => (await paidForRefunded(meta, user)) || (!!meta.team && (await teams.seatPackageRefunded(meta).catch(() => false)));

// The package that paid for this shoot was refunded in full (or, for a team
// shoot, the team's seat is no longer paid for): its free retries and free
// reshoot go with it. (A partial refund leaves the shoots it paid for alone.)
async function paidForRefunded(meta, user) {
  if (meta.reshootOf && meta.paidWith === "reshoot") {
    const original = await shoots.getMeta(meta.reshootOf).catch(() => null);
    return !!original && original.id !== meta.id && (await paidForRefunded({ ...original, reshootOf: null }, user));
  }
  if (meta.team) return !(await teams.seatPaid(meta).catch(() => true));
  if (meta.paidWith !== "credit" || !meta.paidBy) return false;
  return !!(user?.purchases || []).find((p) => p.sessionId === meta.paidBy)?.refunded;
}
const REFUNDED_SHOOT = "The package that paid for this shoot was refunded, so it can't be retried or reshot free. Contact us if you think that's wrong.";

app.post("/api/shoots/:id/reshoot", requireUser, async (req, res) => {
  if (req.user.demo) throw new PlanError(DEMO_READ_ONLY, "demo_read_only", 403);
  const shoot = await ownShoot(req, res);
  if (!shoot) return;
  // (A reshoot that took over a team seat, teams.moveSeat, was this seat's free reshoot.)
  if (shoot.reshootUsed || shoot.team?.seatUsed) return res.status(409).json({ error: "This shoot's free reshoot has already been used.", code: "reshoot_used" });
  if (shoot.sample || shoot.reshootOf) return res.status(400).json({ error: "This shoot can't be reshot free. Contact us and we'll sort it out.", code: "reshoot_unavailable" });
  if (LIVE.includes(shoot.status)) return res.status(409).json({ error: "This shoot is still in progress." });
  if (heldForLikeness(shoot) < RESHOOT_MIN_HELD) return res.status(400).json({ error: "A free reshoot is for shoots where several headshots were held back for likeness.", code: "reshoot_unavailable" });
  if (await reshootRefunded(shoot, req.user)) return res.status(402).json({ error: REFUNDED_SHOOT, code: "refunded" });
  // Asked again: the reshoot already made, while it's still waiting for photos.
  if (shoot.reshootId) {
    const made = await shoots.getMeta(shoot.reshootId).catch(() => null);
    if (made && made.userId === req.user.id) {
      if ((made.shots || []).length) return res.status(409).json({ error: "This shoot's free reshoot has already been used.", code: "reshoot_used" });
      return res.json({ shoot: made });
    }
  }
  const sid = id("sht");
  const was = shoot.reshootId || null;
  let won = false;
  await shoots.updateMeta(shoot.id, (m) => {
    won = false; // the callback may run again after a write conflict
    if ((m.reshootId || null) !== was) return false;
    m.reshootId = sid;
    won = true;
  });
  if (!won) return res.status(409).json({ error: "A reshoot is already being set up. Refresh the page.", code: "reshoot_busy" });
  const looks = (shoot.looks || []).filter((l) => lookFor(l.backdrop, l.outfit)).map((l) => ({ backdrop: l.backdrop, outfit: l.outfit })).slice(0, MAX_LOOKS);
  try {
    const made = await shoots.create({
      id: sid,
      userId: req.user.id,
      name: `${teams.cleanName(String(shoot.name || "Shoot"), 49) || "Shoot"} · reshoot`,
      status: "draft",
      createdAt: new Date().toISOString(),
      selfies: [],
      check: null,
      looks,
      shots: [],
      review: null,
      error: null,
      reshootOf: shoot.id,
      reshootLooks: Math.max(1, looks.length),
    });
    console.log("[reshoot]", shoot.id, "->", sid, "held", heldForLikeness(shoot));
    res.status(201).json({ shoot: made });
  } catch (err) {
    await shoots.updateMeta(shoot.id, (m) => (m.reshootId === sid ? void (m.reshootId = was) : false)).catch(() => {});
    throw err;
  }
});

app.post("/api/shoots/:id/review", requireUser, async (req, res) => {
  const shoot = await ownShoot(req, res);
  if (!shoot || !requireAI("vision", res)) return;
  if (!shoot.shots.some((s) => s.status === "done")) return res.status(400).json({ error: "There are no finished headshots to grade yet." });
  if (!(shoot.selfies || []).length) return res.status(409).json({ error: "This shoot's selfies were removed, so its headshots can't be graded against them again.", code: "no_selfies" });
  if (LIVE.includes(shoot.status)) return res.status(409).json({ error: "This shoot is still in progress." });
  const plan = planFor(req.user);
  if (plan.tier === "demo") throw new PlanError(DEMO_READ_ONLY, "demo_read_only", 403);
  // Retrying a grading that didn't finish ("Retry grading") isn't a regrade:
  // it doesn't count toward the limit (18 Nov).
  if (!shoot.reviewError && plan.tier !== "owner" && (shoot.regrades || 0) >= FREE.regradesPerShoot) throw new PlanError(`You can re-grade a shoot up to ${FREE.regradesPerShoot} times.`, "regrade_limit", 429);
  // Counted in the same write that starts the grading, so a start that's
  // refused (already grading, or developing again) doesn't use one.
  const next = await startReview(shoot.id, (m) => {
    if (m.reviewError) return;
    if (plan.tier !== "owner" && (m.regrades || 0) >= FREE.regradesPerShoot) throw new PlanError(`You can re-grade a shoot up to ${FREE.regradesPerShoot} times.`, "regrade_limit", 429);
    m.regrades = (m.regrades || 0) + 1;
  });
  res.status(202).json({ shoot: next });
});

// Rename a shoot, or set/clear the person's own best pick.
app.patch("/api/shoots/:id", requireUser, async (req, res) => {
  const shoot = await ownShoot(req, res);
  if (!shoot) return;
  if (shoot.sample) return res.status(400).json({ error: "Sample shoots are read-only." });
  const body = req.body || {};
  let name;
  if ("name" in body) {
    name = teams.cleanName(typeof body.name === "string" ? body.name : "");
    if (!name) return res.status(400).json({ error: "Give the shoot a name." });
  }
  let pick;
  if ("pickedShotId" in body) {
    const pickId = body.pickedShotId;
    pick = pickId ? shoot.shots.find((s) => s.id === pickId && s.status === "done") : null;
    if (pickId && !pick) return res.status(400).json({ error: "That headshot isn't available to pick." });
  }
  // Atomic, so a grading result landing at the same moment isn't lost.
  await shoots.updateMeta(shoot.id, (meta) => {
    if (name !== undefined) meta.name = name;
    if (pick !== undefined) {
      meta.pickedShotId = pick ? pick.id : null;
      const featured = pick || shoot.shots.find((s) => s.id === meta.review?.bestShotId);
      if (featured) {
        meta.cover = featured.file;
        meta.bestScore = meta.review?.shots?.[featured.id]?.overall ?? null;
      }
    }
  });
  res.json({ shoot: await withTeamPick(await shoots.get(shoot.id)) });
});

app.delete("/api/shoots/:id", requireUser, async (req, res) => {
  const meta = await ownShoot(req, res, { full: false });
  if (!meta) return;
  if (meta.sample) return res.status(400).json({ error: "Sample shoots are read-only." });
  await shoots.remove(meta);
  // A team shoot's free reshoot takes over the team seat (teams.moveSeat).
  // (Not when the package that paid for the seat was refunded in full and the
  // reshoot hasn't developed: it has no free develop left, as before the move.)
  const reshootMeta = meta.team && meta.reshootId ? await shoots.getMeta(meta.reshootId).catch(() => null) : null;
  const mayMove = !!reshootMeta && ((reshootMeta.shots || []).length > 0 || !(await reshootRefunded(meta, req.user)));
  const reseated = mayMove && (await teams.moveSeat(meta, meta.reshootId).catch((err) => (console.error("[team] move seat", meta.id, err.message), false)));
  // Otherwise its free reshoot, if not yet developed, becomes an ordinary shoot.
  if (!reseated && meta.reshootId && !meta.reshootUsed) await shoots.updateMeta(meta.reshootId, (m) => (m.reshootOf === meta.id && !(m.shots || []).length ? void (delete m.reshootOf, delete m.reshootLooks) : false)).catch(() => {});
  // Headshots kept from it and unused extra looks for it go with it.
  // So does a develop charge left on the account by a develop that died
  // before the shoot started: it comes back.
  await users.update(req.user.id, (u) => {
    const released = !(meta.shots || []).length && teams.releaseDeveloping(u, meta.id);
    if (!u.kept?.[meta.id] && !u.extraLooks?.[meta.id]) return released ? undefined : UNCHANGED;
    if (u.kept) delete u.kept[meta.id];
    if (u.extraLooks) delete u.extraLooks[meta.id];
  }).catch((err) => console.error("[shoot] delete cleanup", meta.id, err.message));
  await showcase.removeForShoot(meta.id).catch((err) => console.error("[showcase] remove", meta.id, err.message));
  // A team shoot deleted before developing gives the shoot back to the admin.
  if (meta.team && !(meta.shots || []).length) await teams.returnSeat(meta).catch((err) => console.error("[team] return seat", meta.id, err.message));
  res.json({ ok: true });
});

/* ------------------------------- Teams ------------------------------ */

// Team orders (lib/teams.js): an admin buys shoots and invites colleagues.
const lookNames = (looks) => looks.map((l) => {
  const x = lookFor(l.backdrop, l.outfit);
  return x ? `${x.backdrop.name} · ${x.outfit.name}` : "";
});

function teamAdminOnly(req, res) {
  if (req.user.demo) throw new PlanError(DEMO_READ_ONLY, "demo_read_only", 403);
  if (planFor(req.user).needsEmail) throw new PlanError(EMAIL_UNCONFIRMED, "email_unconfirmed", 403);
  // Invitations go out in this person's name with their address to reply
  // to, so the address must be theirs (customers no longer confirm it to
  // get started, so this is checked here).
  if (!ownsMailbox(req.user)) throw new PlanError("Confirm your email address before setting up a team: enter the 6-digit code from our email on your Account page.", "email_unconfirmed", 403);
  return true;
}

// Invitations: at most INVITES_PER_HOUR a team admin, and at most
// INVITE_EMAILS_PER_DAY emails to one address a day (inviting, cancelling and
// inviting again, or resending), so the form can't be used to flood a mailbox.
const INVITES_PER_HOUR = 30;
const INVITE_EMAILS_PER_DAY = 3;
const inviteMailCapped = (team, inv) => overLimit("invite-mail", canonicalEmail(inv.email), INVITE_EMAILS_PER_DAY, DAY_MS);
async function sendInvite(req, team, inv) {
  if (!mailEnabled()) return false;
  if (await inviteMailCapped(team, inv)) return "capped";
  const link = `${appOrigin(req)}/join/${inv.token}`;
  // (The 90 days restart when it's sent: lib/teams.js markSent.)
  const until = new Date(Date.now() + teams.INVITE_TTL_DAYS * DAY_MS).toISOString();
  const { subject, text, html } = teamInviteEmail({ ownerName: accountName(req.user.name), teamName: team.name, link, looks: lookNames(team.looks), to: inv.email, until });
  await sendMail({ from: { name: "Keeper Headshots", address: MAIL_FROM }, replyTo: { name: accountName(req.user.name) || "Keeper member", address: req.user.email }, to: inv.email, subject, text, html });
  await teams.markSent(team.id, inv.id);
  return true;
}

// The admin's team: its looks and each person's progress.
app.get("/api/team", requireUser, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const team = await teams.teamStatus(req.user);
  // Listing can lapse an invitation and hand its shoot back, so the page
  // gets the account as it is now, not as it was when it loaded.
  const user = (await users.byId(req.user.id)) || req.user;
  res.json({ team, credits: planFor(user).credits || 0, email: mailEnabled(), user: publicUser(user) });
});

app.post("/api/team", requireUser, async (req, res) => {
  teamAdminOnly(req, res);
  await teams.saveTeam(req.user, { name: req.body?.name, looks: req.body?.looks });
  const user = await users.byId(req.user.id);
  res.json({ team: await teams.teamStatus(user), user: publicUser(user) });
});

// Invites one or more addresses (comma, space or line separated). Each uses
// one of the admin's shoots; the answer lists what happened to each address.
app.post("/api/team/invites", requireUser, async (req, res) => {
  teamAdminOnly(req, res);
  const all = [...new Set(String(req.body?.emails || "").split(/[\s,;]+/).map((e) => e.trim()).filter(Boolean))];
  if (!all.length) return res.status(400).json({ error: "Add at least one email address." });
  // (More than 25 at once: refused, not silently cut short.)
  if (all.length > 25) return res.status(400).json({ error: `That's ${all.length} addresses. Invite up to 25 at a time.` });
  const emails = all;
  const results = [];
  for (const email of emails) {
    // Each address counts towards the hourly limit, however they're batched.
    if (await overLimit("invites", req.user.id, INVITES_PER_HOUR)) {
      results.push({ email, ok: false, error: "That's a lot of invites in one hour. Please wait a little and try again." });
      continue;
    }
    try {
      const user = await users.byId(req.user.id); // fresh balance and team for each
      const { team, invite: inv } = await teams.invite(user, email);
      const sent = await sendInvite(req, team, inv).catch((err) => (console.error("[team] invite email", err.message), false));
      results.push({ email: inv.email, ok: true, sent: sent === true, ...(sent === "capped" ? { capped: true } : {}), link: `${appOrigin(req)}/join/${inv.token}` });
    } catch (err) {
      if (!(err instanceof PlanError)) throw err;
      results.push({ email, ok: false, error: err.message });
    }
  }
  const user = await users.byId(req.user.id);
  res.json({ results, team: await teams.teamStatus(user), user: publicUser(user) });
});

app.post("/api/team/invites/:inviteId/resend", requireUser, async (req, res) => {
  teamAdminOnly(req, res);
  const team = await teams.getTeam(req.user.teamId);
  const inv = team?.invites?.[req.params.inviteId];
  if (!inv || inv.status !== "invited" || inv.self) return res.status(404).json({ error: "That invite isn't open any more." });
  // Past its 90 days (the nightly clean-up may not have got to it yet): it
  // lapses now, giving the shoot back, rather than being sent or shared again.
  if (teams.inviteLapsed(inv)) {
    await teams.expireInvites(team);
    return res.status(404).json({ error: "That invite lapsed after 90 days and its shoot is back in your balance. Invite them again to send a new one." });
  }
  if (inv.sentAt && Date.now() - Date.parse(inv.sentAt) < 60_000) return res.status(429).json({ error: "We just sent it. Give it a minute, and ask them to check their spam folder." });
  const sent = await sendInvite(req, team, inv);
  if (sent === "capped") return res.status(429).json({ error: `We've emailed ${inv.email} ${INVITE_EMAILS_PER_DAY} times today. Copy the invite link and send it yourself instead.` });
  if (!sent) return res.status(503).json({ error: "Email isn't set up here. Copy the invite link and send it yourself." });
  res.json({ ok: true });
});

// A nudge to someone who joined but hasn't finished: no photos yet, some, or
// checked but not developed (owner, 11 Dec). The same email allowance as
// invitations to that address, and not twice in a minute.
app.post("/api/team/invites/:inviteId/remind", requireUser, async (req, res) => {
  teamAdminOnly(req, res);
  const team = await teams.getTeam(req.user.teamId);
  const inv = team?.ownerId === req.user.id ? team.invites?.[req.params.inviteId] : null;
  if (!inv || inv.status !== "joined" || !inv.shootId || inv.forgotten || inv.self) return res.status(404).json({ error: "There's no one to remind there." });
  const s = await shoots.get(inv.shootId).catch(() => null);
  if (!s || !["draft", "checking", "checked"].includes(s.status)) return res.status(409).json({ error: "Their headshots are already developing or done." });
  // A seat a refund left unpaid can't be developed: no "already paid for" nudge.
  if (inv.charged && (req.user.creditsOwed || 0) > 0 && !(await teams.seatPaid({ team: { ...team, ...(inv.paidBy ? { paidBy: inv.paidBy } : {}) } }).catch(() => true))) return res.status(409).json({ error: "That seat is unpaid since your refund. Buying a package pays for it again." });
  // Like our other reminders (owner, 17 Dec): at most one a day per person,
  // with a link to stop them.
  // (Looked up first: the reminder goes to their address now, with their stop
  // link, and only if they haven't turned reminders off; QA 18 Dec.)
  const member = inv.userId ? await users.byId(inv.userId).catch(() => undefined) : null;
  if (member === undefined) return res.status(503).json({ error: "We couldn't send that just now. Try again in a minute." });
  const to = member?.email || inv.email;
  if (inv.remindedAt && Date.now() - Date.parse(inv.remindedAt) < DAY_MS) return res.status(429).json({ error: `You reminded ${to} in the last 24 hours. You can send another after that.`, code: "reminded_today" });
  if (!mailEnabled()) return res.status(503).json({ error: "Email isn't set up here." });
  if (member?.remindersOff) return res.status(409).json({ error: "They've turned off reminder emails." });
  const claim = await teams.claimReminded(team.id, inv.id, DAY_MS);
  if (!claim) return res.status(429).json({ error: `You reminded ${to} in the last 24 hours. You can send another after that.`, code: "reminded_today" });
  const release = () => teams.releaseReminded(team.id, inv.id, claim).catch(() => {});
  if (await overLimit("invite-mail", canonicalEmail(to), INVITE_EMAILS_PER_DAY, DAY_MS)) return (await release(), res.status(429).json({ error: `We've emailed ${to} ${INVITE_EMAILS_PER_DAY} times today. Try again tomorrow.` }));
  // (A set under the minimum score needs new selfies, not Develop.)
  const stage = s.status === "checked" && !(s.check?.overall_score < MIN_CHECK_SCORE) ? "checked" : s.selfies.length ? "uploading" : "joined";
  const unsubscribe = member ? `${appOrigin(req)}/unsubscribe?token=${unsubscribeToken(member.id)}` : null;
  const oneClick = member ? `${appOrigin(req)}/api/unsubscribe?token=${unsubscribeToken(member.id)}` : null;
  const { subject, text, html } = teamReminderEmail({ ownerName: accountName(req.user.name), teamName: team.name, link: `${appOrigin(req)}/app/shoot/${s.id}`, stage, unsubscribe });
  try {
    await sendMail({ from: { name: "Keeper Headshots", address: MAIL_FROM }, replyTo: { name: accountName(req.user.name) || "Keeper member", address: req.user.email }, to, subject, text, html, ...(oneClick ? { headers: { "List-Unsubscribe": `<${oneClick}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } } : {}) });
  } catch (err) {
    await release();
    throw err;
  }
  res.json({ ok: true });
});

// "Include me": the admin takes one of the team's shoots for themselves, with
// the team's looks, listed and downloaded with everyone else's (owner, 11
// Dec). Uses one shoot, like any invitation; again returns the same shoot.
app.post("/api/team/me", requireUser, async (req, res) => {
  teamAdminOnly(req, res);
  const team = await teams.getTeam(req.user.teamId);
  if (!team || team.ownerId !== req.user.id) return res.status(400).json({ error: "Set up your team first." });
  const mine = Object.values(team.invites || {}).find((i) => i.self && i.status === "joined" && i.userId === req.user.id && i.shootId);
  // (Its shoot deleted after it was developed: the seat was used, so there's
  // no second one; QA 14 Dec: this sent the admin to a missing shoot.)
  if (mine && !(await shoots.getMeta(mine.shootId).catch(() => null))) return res.status(409).json({ error: "You've used your team shoot: it was developed, then deleted. Buy a package to start a shoot of your own.", code: "self_used" });
  if (mine) return res.json({ shootId: mine.shootId, user: publicUser(req.user) });
  // (Invited but not taken: a failed try. It's accepted now.)
  const open = (t) => Object.values(t?.invites || {}).find((i) => i.self && (i.status === "invited" || (i.status === "joined" && i.userId === req.user.id)));
  let inv = open(team);
  if (!inv) {
    try {
      inv = (await teams.invite(req.user, req.user.email, { self: true })).invite;
    } catch (err) {
      // Another tab included them at the same moment (a duplicate, or that
      // tab used the last shoot): that one's row is used, once it's saved
      // (owner, 19 Dec; it can land a moment after its shoot was taken).
      // Other refusals answer at once (QA 21 Dec).
      if (!["invite_dup", "no_shoots_left"].includes(err.code)) throw err;
      for (let i = 0; i < 6 && !inv; i++) {
        if (i) await new Promise((r) => setTimeout(r, 250));
        inv = open(await teams.getTeam(req.user.teamId));
      }
      if (!inv) throw err;
    }
  }
  const { shootId } = await teams.accept(req.user, inv.token, { self: true });
  const user = await users.byId(req.user.id);
  res.json({ shootId, team: await teams.teamStatus(user), user: publicUser(user) });
});

// The invite link, for sending it yourself.
app.get("/api/team/invites/:inviteId/link", requireUser, async (req, res) => {
  const team = await teams.getTeam(req.user.teamId);
  const inv = team?.ownerId === req.user.id ? team.invites?.[req.params.inviteId] : null;
  if (!inv || inv.status !== "invited") return res.status(404).json({ error: "That invite isn't open any more." });
  // Past its 90 days (the nightly clean-up may not have got to it yet): it
  // lapses now, giving the shoot back, rather than being sent or shared again.
  if (teams.inviteLapsed(inv)) {
    await teams.expireInvites(team);
    return res.status(404).json({ error: "That invite lapsed after 90 days and its shoot is back in your balance. Invite them again to send a new one." });
  }
  res.json({ link: `${appOrigin(req)}/join/${inv.token}` });
});

app.delete("/api/team/invites/:inviteId", requireUser, async (req, res) => {
  teamAdminOnly(req, res);
  if (!(await teams.cancelInvite(req.user, req.params.inviteId))) return res.status(409).json({ error: "Only invites that haven't been accepted can be cancelled." });
  const user = await users.byId(req.user.id);
  res.json({ team: await teams.teamStatus(user), user: publicUser(user) });
});

// The invitation page: who invited you, for which team. No sign-in needed to
// look; accepting needs the invited address, or the same inbox written
// differently (lib/teams.js inviteFor): `sameInbox` tells the page.
app.get("/api/join/:token", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const found = await teams.readInvite(req.params.token);
  // (A cancelled or lapsed invitation's link is deleted, so nothing about the
  // team is told to whoever holds it: the page just says why links end.)
  if (!found) return res.status(404).json({ error: "It may have been cancelled, or it expired: invitations work for 90 days. Ask the person who invited you for a new one." });
  const { team, invite: inv } = found;
  const me = await currentUser(req);
  res.json({
    team: { name: team.name, ownerName: team.ownerName, looks: lookNames(team.looks), lookIds: team.looks },
    email: inv.email,
    status: inv.status,
    mine: !!me && inv.status === "joined" && inv.userId === me.id ? inv.shootId : null,
    sameInbox: !!me && teams.sameInbox(me.email, inv.email),
    // (Another spelling of the inbox: "code" when the account must confirm its
    // address first, "exact" when it can't (an account from before
    // confirmation), so the page says so before offering to start.)
    ...(me && inv.status === "invited" && teams.sameInbox(me.email, inv.email) && !teams.inviteFor(me, inv.email) ? { confirmNeeded: teams.variantBlock(me) } : {}),
  });
});

app.post("/api/join/:token", requireUser, async (req, res) => {
  if (req.user.demo) throw new PlanError(DEMO_READ_ONLY, "demo_read_only", 403);
  const { shootId } = await teams.accept(req.user, req.params.token);
  res.json({ shootId, user: publicUser(await users.byId(req.user.id)) });
});

/* ------------------------------ Account ----------------------------- */

// The inbox's owner took over, from another device, an account someone else
// made with their address and never confirmed (password reset or Google
// sign-in). What that person uploaded isn't theirs to keep: drafts go, with
// their photos, and so do the uploaded selfies of finished shoots. Shoots
// that were developed (paid for) stay, with their headshots: customers pay
// before confirming their address now, so those are most likely the owner's
// own paid work. (A shoot still developing keeps its selfies until it's done:
// its frames are rendered from them.) Purchases stay (they're payment
// records), and so does the balance. A takeover from the device that made the account is its
// owner, and keeps everything. An account confirmed by a team invitation keeps
// its shoots too: they're a member's paid work, and the admin can't win a seat
// back by taking over an address they invited.
// The account records the takeover (takeoverPurge, set with the
// confirmation) and a marker lists it for the nightly clean-up, so a purge
// that fails partway, or a shoot still developing, is finished later. Only
// shoots made before the takeover are touched: never the new holder's own.
const TAKEOVERS = "takeovers/";
// Recorded with the confirmation itself: what the purge removes is what came
// before this moment. Browsers the earlier holder signed in from stop counting
// as known devices for the sign-in limits (lib/auth.js knownDevice).
// An account that has paid real money is kept whole when its address is
// confirmed from another browser by a reset or Google sign-in (owner's
// decision, 3 Nov 2026): it's almost certainly the same person, on another
// device. It's still secured (other sessions and the old password end as
// before); only the purge is skipped. ("No" to "did you create this
// account?" still removes what the maker added.)
const paidWithMoney = (u) => (u.purchases || []).some((p) => p.amount > 0);
function takenOver(u, at, purge = true) {
  if (purge) u.takeoverPurge = at;
  u.deviceEpoch = (u.deviceEpoch || 0) + 1;
  // The earlier holder's browser no longer counts as the one that made the
  // account; the new holder's browser gets the new marker (markOrigin).
  u.originDevice = newOriginId();
}
async function purgeForTakeover(userId) {
  const user = await users.byId(userId);
  if (!user) return 0;
  const since = user.takeoverPurge || new Date().toISOString();
  // What the earlier holder left, recorded the first time: each shoot made
  // before the takeover, with the selfies it had then. A later run (the
  // nightly clean-up) touches only those, never the new holder's own photos.
  const markerKey = `${TAKEOVERS}${userId}.json`;
  // (A failed read stops here, to be tried again: a plan made later would
  // count the new holder's photos as the earlier holder's.)
  const marker = await getJSON(markerKey);
  let plan = marker?.plan;
  if (!plan) {
    plan = {};
    for (const meta of await shoots.forUser(userId)) if ((meta.createdAt || "") < since) plan[meta.id] = (meta.selfies || []).map((p) => p.file);
    await putJSON(markerKey, { at: since, plan });
  }
  const list = [];
  const kept = [];
  // Their drafts removed by an earlier, unfinished run: what goes with them
  // (a charge caught mid-develop, kept headshots) is settled below too.
  const removedBefore = [];
  for (const [sid, files] of Object.entries(plan)) {
    const meta = await shoots.getMeta(sid);
    if (!meta) removedBefore.push(sid);
    if (!meta || meta.userId !== userId) continue;
    const theirs = new Set(files);
    // A draft with photos the new holder added since is theirs now: left alone.
    if (!(meta.shots || []).length) {
      if ((meta.selfies || []).every((p) => theirs.has(p.file))) list.push(meta);
      // A draft the new holder has added photos to stays theirs, without the
      // earlier holder's.
      else await dropSelfies(sid, { only: files });
    } else kept.push({ meta, files });
  }
  // Their headshots stay; the selfies go now, or once the shoot has developed
  // (lib/pipeline.js): one still developing, or failed and waiting for a
  // retry, renders its frames from them.
  // A month on, whatever is still waiting (a retry never asked for) goes.
  const overdue = Date.now() - Date.parse(since) > 30 * DAY_MS;
  let developing = 0;
  for (const { meta, files } of kept) {
    if (!(meta.selfies || []).some((p) => files.includes(p.file))) continue;
    if (overdue || (await shootFinished(meta.id))) await dropSelfies(meta.id, { only: files });
    else {
      developing++;
      await shoots.updateMeta(meta.id, (m) => (Array.isArray(m.dropSelfies) ? false : void (m.dropSelfies = files)));
      // It may have finished meanwhile.
      if (await dropSelfies(meta.id, { whenFinished: true })) developing--;
    }
  }
  // Their shared headshot (name and words) goes too.
  await showcase.removeForUserBefore(userId, since);
  await reviews.removeBefore(userId, since);
  const gone = new Set([...list.map((meta) => meta.id), ...removedBefore]);
  for (const meta of list) if (meta.team && !(meta.shots || []).length) await teams.returnSeat(meta).catch((err) => console.error("[takeover] return seat", meta.id, err.message));
  for (const meta of list) await shoots.remove(meta);
  // A develop caught mid-charge (its shoot is gone now) gives its charge back,
  // as a failed develop would: the balance stays with the account.
  let freeBack = null;
  const owner = await users.update(userId, (u) => {
    freeBack = null;
    for (const field of ["kept", "extraLooks"]) {
      if (u[field]) u[field] = Object.fromEntries(Object.entries(u[field]).filter(([sid]) => !gone.has(sid)));
    }
    for (const [sid, memo] of Object.entries(u.developing || {})) {
      if (!gone.has(sid)) continue;
      const kind = typeof memo === "object" ? memo?.charged : memo;
      // (Not if a refund of its package counted it as taken: lib/teams.js.)
      if (kind === "credit") teams.undoDevelopCharge(u, sid);
      if (kind === "free" && u.usage?.freeShootUsed === sid) {
        u.usage = { ...u.usage, freeShootUsed: null };
        freeBack = sid;
      }
    }
    if (u.developing) for (const sid of gone) delete u.developing[sid];
    // Done, unless a shoot is still developing (the clean-up checks again).
    if (!developing) delete u.takeoverPurge;
  });
  if (freeBack && owner) {
    const freeKey = freeClaimKey(owner.email);
    if ((await getJSON(freeKey).catch(() => null))?.shootId === freeBack) await del(freeKey).catch(() => {});
  }
  if (!developing) await del(markerKey).catch(() => {});
  if (list.length) console.log("[takeover] removed", list.length, "shoot(s) made before the address was confirmed", userId);
  return list.length;
}
// The nightly clean-up finishes takeovers left part-done.
async function resumeTakeovers(deadline) {
  const report = { checked: 0, finished: 0, failed: 0 };
  for (const key of await listKeys(TAKEOVERS)) {
    if (Date.now() > deadline) break;
    const uid = key.slice(TAKEOVERS.length).replace(/\.json$/, "");
    report.checked++;
    try {
      const user = await users.byId(uid);
      if (!user?.takeoverPurge) await del(key);
      else await purgeForTakeover(uid);
      if (!(await users.byId(uid))?.takeoverPurge) report.finished++;
    } catch (err) {
      report.failed++;
      console.error("[takeover] resume", uid, err.message);
    }
  }
  return report;
}

app.post("/api/account/delete", requireUser, async (req, res) => {
  if (req.user.demo) return res.status(403).json({ error: DEMO_READ_ONLY, code: "demo_read_only" });
  // An account made with Google has no password: signing in with Google
  // again, in this browser in the last few minutes, confirms (markReauth).
  if (!req.user.password) {
    if (!reauthed(req, req.user)) {
      const error = req.user.googleSub ? "Please confirm it's you with Google first." : "Please set a password first (use the link on this page), then delete your account with it.";
      return res.status(401).json({ error, code: "reauth_needed" });
    }
  } else {
    const password = String(req.body?.password || "");
    // Not a place to guess the password from a borrowed session.
    if (await overLimit("delete", req.user.id, 10)) return res.status(429).json({ error: "Too many attempts. Please wait a little and try again." });
    if (!password || !(await verifyPassword(password, req.user.password))) {
      return res.status(401).json({ error: "That password isn't right.", fields: { password: "That password isn't right." } });
    }
  }
  // The marker first, then everything the account holds (lib/account-deletion.js;
  // the daily clean-up finishes a deletion that stops partway).
  await finishDeletion(req.user.id, req.user);
  clearSession(res);
  clearReauth(res);
  console.log("[account] deleted", req.user.id);
  res.json({ ok: true });
});

// Account preferences. photoFormat sets which shape the download buttons give
// (every headshot is always available as both).
app.post("/api/account/preferences", requireUser, async (req, res) => {
  if (req.user.demo) return res.status(403).json({ error: DEMO_READ_ONLY, code: "demo_read_only" });
  if (await overLimit("prefs", req.user.id, 60)) return res.status(429).json({ error: "Too many changes in a short time. Please wait a little and try again." });
  const want = req.body?.photoFormat;
  const reminders = req.body?.reminders;
  const name = req.body?.name;
  // The refund notice was shown (lib/auth.js refundNotice): don't show it again.
  // (Up to the newest refund the notice showed: lib/auth.js refundNoticeAt.)
  const refundSeen = typeof req.body?.refundSeen === "string" && req.body.refundSeen.length <= 40 ? req.body.refundSeen : req.body?.refundSeen === true ? new Date().toISOString() : null;
  if (want === undefined && typeof reminders !== "boolean" && name === undefined && !refundSeen) return res.status(400).json({ error: "Nothing to change." });
  if (want !== undefined && !PHOTO_FORMATS.some((f) => f.id === want)) return res.status(400).json({ error: "Choose portrait, square or both." });
  if (name !== undefined && !nameOk(name)) return res.status(400).json({ error: "Use just your name (2 to 80 characters, no links, web addresses or symbols like < >).", field: "name" });
  const at = new Date().toISOString();
  const user = await users.update(req.user.id, (u) => {
    if (want !== undefined) u.photoFormat = want;
    if (reminders === true) delete u.remindersOff;
    if (reminders === false) u.remindersOff = u.remindersOff || at;
    if (name !== undefined) u.name = accountName(name);
    if (refundSeen) u.refunds = (u.refunds || []).map((r) => (r.noticeSeenAt || (r.at || "") > refundSeen ? r : { ...r, noticeSeenAt: at }));
  });
  res.json({ user: publicUser(user) });
});

/* ------------------------------ Billing ----------------------------- */

function requireBilling(req, res) {
  if (!billingEnabled()) {
    res.status(503).json({ error: "Payments aren't set up yet. Please check back soon.", code: "billing_not_configured" });
    return false;
  }
  if (req.user.demo) {
    res.status(403).json({ error: DEMO_READ_ONLY, code: "demo_read_only" });
    return false;
  }
  return true;
}

app.post("/api/billing/checkout", requireUser, async (req, res) => {
  if (!requireBilling(req, res)) return;
  const origin = appOrigin(req);
  // At most 30 checkouts started an hour per account: every visit to a buy
  // page (and each "different package?" link) starts one, so a person
  // comparing packages needs several; this still stops scripts flooding
  // Stripe with sessions.
  // (Only checkouts that start count: a refused request or a Stripe error
  // doesn't use one up.)
  const now = Date.now();
  const recentStarts = (u) => (u.checkoutStarts || []).filter((t) => now - t < 60 * 60 * 1000);
  if (recentStarts(req.user).length >= 30) return res.status(429).json({ error: "You've started several checkouts in the last hour. Please try again a little later, or contact us." });
  const embedded = req.body?.embedded === true && !!stripePublishableKey();
  const packageId = String(req.body?.packageId || "");
  // A preview offer is for one of this account's finished free previews that
  // nothing has unlocked yet; "Keep your pick" also names the one headshot.
  let shootId = null;
  let shotId = null;
  if (isPreviewOffer(packageId)) {
    shootId = String(req.body?.shootId || "");
    const meta = /^sht_[\w-]{6,40}$/.test(shootId) ? await shoots.getMeta(shootId) : null;
    if (!meta || meta.userId !== req.user.id) return res.status(400).json({ error: "Choose the shoot to keep first." });
    if (!isPreview(meta, req.user)) return res.status(400).json({ error: "This shoot is already yours to keep. Pick a package to keep shooting.", code: "not_preview" });
    if (meta.status !== "done") return res.status(400).json({ error: "Wait for this shoot to finish, then keep it." });
    if (packageId === "keep") {
      shotId = String(req.body?.shotId || "");
      const shot = (await shoots.get(shootId))?.shots.find((s) => s.id === shotId && s.status === "done");
      if (!shot) return res.status(400).json({ error: "Pick the headshot to keep first." });
      if (isKept(req.user, shootId, shotId)) return res.status(400).json({ error: "That headshot is already yours. Pick another one, or keep them all.", code: "kept" });
    }
  }
  // (Claimed in the same save as the check, so requests sent at once can't
  // all pass it; given back if Stripe or the package refuses the checkout.)
  const stamp = now + Math.random(); // this request's own entry
  let full = false;
  await users.update(req.user.id, (u) => {
    full = recentStarts(u).length >= 30;
    if (full) return UNCHANGED;
    u.checkoutStarts = [...recentStarts(u), stamp];
  });
  if (full) return res.status(429).json({ error: "You've started several checkouts in the last hour. Please try again a little later, or contact us." });
  let checkout;
  try {
    checkout = await createCheckout(req.user, packageId, origin, { gpc: gpc(req), embedded, shootId, shotId, toTeam: req.body?.returnTo === "team", browser: browserDetails(req) });
  } catch (err) {
    await users.update(req.user.id, (u) => void (u.checkoutStarts = (u.checkoutStarts || []).filter((t) => t !== stamp))).catch((e) => console.error("[checkout] give back start", e.message));
    throw err;
  }
  // For the one "unfinished checkout" reminder (lib/reminders.js).
  // (Packages only: an offer is reminded about by the preview's "buy" email.)
  if (!shootId) await users.update(req.user.id, (u) => void (u.lastCheckout = { packageId, at: new Date().toISOString() })).catch((err) => console.error("[checkout] record", err.message));
  // (No event for an owner's or the demo's checkout: lib/stats.js countedAccount.
  // Without an eventId the buy page sends no Pixel event either.)
  const eventId = countedAccount(req.user) ? `checkout_${checkout.id}` : undefined;
  if (eventId) trackMeta("InitiateCheckout", { eventId, user: req.user, req, value: checkout.value });
  res.json(embedded ? { clientSecret: checkout.clientSecret, eventId, value: checkout.value } : { url: checkout.url, eventId, value: checkout.value });
});

// The buy page reports here when Stripe's embedded form fails to load (it
// then falls back to the hosted page), so the reason reaches the logs.
app.post("/api/billing/embed-error", requireUser, async (req, res) => {
  // (At most 20 an hour per account reach the logs; the page doesn't wait on it.)
  if (await overLimit("embederr", req.user.id, 20).catch(() => false)) return res.json({ ok: true });
  // (Printable text only: the message comes from the browser.)
  console.warn("[checkout] embedded form failed for", req.user.id, "-", String(req.body?.message || "").slice(0, 300).replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " "));
  res.json({ ok: true });
});

// Both call Stripe, whose API rate limit the whole site shares, so each
// account gets a ceiling. A skipped sync is silent (the webhook and the next
// visit catch up).
app.post("/api/billing/confirm", requireUser, async (req, res) => {
  if (!requireBilling(req, res)) return;
  const sessionId = req.body?.sessionId;
  if (typeof sessionId !== "string" || !/^cs_\w{4,200}$/.test(sessionId)) return res.status(400).json({ error: "That checkout link isn't valid." });
  if (await overLimit("confirm", req.user.id, 30)) return res.status(429).json({ error: "Please wait a minute, then refresh this page." });
  const result = await confirmCheckout(req.user, sessionId);
  res.json({ ...result, user: publicUser(await users.byId(req.user.id)) });
});

app.post("/api/billing/sync", requireUser, async (req, res) => {
  if (!billingEnabled() || req.user.demo || !req.user.stripeCustomerId || (await overLimit("sync", req.user.id, 20))) return res.json({ added: 0, removed: 0, user: publicUser(req.user) });
  const { added, removed, revoked } = await syncPurchases(req.user, { automatic: req.body?.automatic === true });
  res.json({ added, removed, user: publicUser(added || removed || revoked ? await users.byId(req.user.id) : req.user) });
});

/* ------------------------------ Contact ----------------------------- */

app.post("/api/contact", async (req, res) => {
  // Honeypot: people never see or fill this field; bots usually do.
  if (req.body?.company) return res.json({ ok: true });
  const { msg, fields } = validateContact(req.body);
  if (Object.keys(fields).length) return res.status(400).json({ error: "Please fix the highlighted fields.", fields });
  // (Counted only once the message can actually go: a failed security check
  // or the form being offline doesn't use up someone's hourly allowance.)
  if (!contactEnabled()) return res.status(503).json({ error: "Our contact form is offline right now.", code: "contact_not_configured" });
  // (Refused before the bot check: a network that has sent its 5 messages, or
  // failed the check 20 times this hour, so a flood of fake messages stops
  // costing Cloudflare calls.)
  if (await contactAtLimit(req.ip || "unknown")) return res.status(429).json({ error: "You've sent several messages already. Please try again later." });
  if (await contactBotAtLimit(req.ip || "unknown")) return res.status(429).json({ error: "Too many attempts from your network. Please try again later." });
  const human = await checkHuman(req.body?.turnstileToken, { ip: req.ip, action: "contact" });
  // (Only checks Cloudflare was asked about count: a missing token costs no
  // call, and counting it would let anyone lock a shared network out.)
  if (!human.ok && human.reason !== "missing") await noteContactBotFail(req.ip || "unknown");
  if (!human.ok) return res.status(400).json({ error: "We couldn't confirm you're a person. Please complete the security check and try again.", code: "bot_check" });
  if (await rateLimited(req.ip || "unknown")) return res.status(429).json({ error: "You've sent several messages already. Please try again later." });
  try {
    await submitContact(msg, { user: await currentUser(req).catch(() => null), ip: req.ip });
  } catch (err) {
    console.error("[contact]", err.message);
    return res.status(502).json({ error: "We couldn't send your message just now." });
  }
  res.json({ ok: true });
});

/* ------------------------------- Media ------------------------------ */

// Headshots are 3:4 head-and-shoulders portraits; the square is shown by
// LinkedIn and Teams as a circle, so its corners are lost. With the head
// position from the quality check, the square centres the face (a touch above
// the middle, as portrait photographers do) and keeps room above the hair.
// Without it (older shoots) it falls back to full width from the top, which
// kept the whole head inside the circle on the example set. Never upscaled.
async function squareCrop(buf, head) {
  const img = sharp(buf);
  const { width: W, height: H } = await img.metadata();
  const side = Math.min(W, H);
  const clamp = (v, max) => Math.round(Math.min(Math.max(v, 0), max));
  let top = 0;
  let left = (W - side) / 2;
  if (head) {
    const cy = ((head.top + head.bottom) / 2) * H;
    top = Math.min(cy - side * 0.46, head.top * H - side * 0.1); // at least 10% headroom when the photo has it
    left = ((head.left + head.right) / 2) * W - side / 2;
  }
  return img
    .extract({ left: clamp(left, W - side), top: clamp(top, H - side), width: side, height: side })
    .jpeg({ quality: 92, mozjpeg: true })
    .toBuffer();
}

// The square crop of a headshot: a widened square made by the pipeline
// (lib/pipeline.js widenSquare) wins; otherwise a face-centered crop of the
// portrait, cached next to it.
async function squareOf(sid, name, shot) {
  const base = name.replace(/\.\w+$/, "");
  let sq = shot?.square ? await readMedia(shot.square) : null;
  if (!sq) sq = await readMedia(`${sid}/${base}-sq.jpg`);
  if (!sq) {
    const src = await readMedia(`${sid}/${name}`);
    if (!src) return null;
    sq = await squareCrop(src, shot?.qa?.head || null);
    await writeMedia(`${sid}/${base}-sq.jpg`, sq);
  }
  return sq;
}

// Ready-made sizes, made on first download and cached next to the headshot:
//   linkedin  800×800 JPEG profile photo (LinkedIn asks for at least 400×400)
//   banner    1584×396 LinkedIn background in the colors of this headshot's
//             backdrop (the area above the head, softly blurred), so the
//             profile photo sits on a matching banner
//   signature 256×256 round PNG with transparent corners, for email
//             signatures, Slack and badges
const SIZES = {
  linkedin: { suffix: "li.jpg", type: "image/jpeg", label: "linkedin" },
  banner: { suffix: "banner.jpg", type: "image/jpeg", label: "linkedin-banner" },
  signature: { suffix: "sig.png", type: "image/png", label: "signature" },
};
async function makeSize(size, sid, name, shot) {
  if (size === "linkedin") {
    const sq = await squareOf(sid, name, shot);
    return sq && sharp(sq).resize(800, 800).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
  }
  if (size === "signature") {
    const sq = await squareOf(sid, name, shot);
    if (!sq) return null;
    const d = 256;
    const circle = Buffer.from(`<svg width="${d}" height="${d}"><circle cx="${d / 2}" cy="${d / 2}" r="${d / 2}" fill="#fff"/></svg>`);
    return sharp(sq).resize(d, d).composite([{ input: circle, blend: "dest-in" }]).png({ compressionLevel: 9 }).toBuffer();
  }
  if (size === "banner") {
    const src = await readMedia(`${sid}/${name}`);
    if (!src) return null;
    const { width: W, height: H } = await sharp(src).metadata();
    // The backdrop above the head (from the quality check's head box), or the
    // top tenth of the frame when there's no box.
    const headTop = shot?.qa?.head?.top;
    const h = Math.max(24, Math.round(H * Math.min(0.3, Math.max(0.08, (Number.isFinite(headTop) ? headTop : 0.1) * 0.85))));
    return sharp(await sharp(src).extract({ left: 0, top: 0, width: W, height: h }).toBuffer())
      .resize(1584, 396, { fit: "cover" })
      .blur(24)
      .jpeg({ quality: 88, mozjpeg: true })
      .toBuffer();
  }
  return null;
}

// Watermarked previews, most recently used last (see /media below).
const previewCache = new Map();
// A download link opened after signing out is a page navigation, so it goes
// to the sign-in page (and back to the shoot) instead of saving an error as a file.
async function mediaUser(req, res, next) {
  try {
    const user = await currentUser(req);
    if (user) {
      req.user = user;
      return next();
    }
    if (req.method === "GET" && (req.query.download || /text\/html/.test(req.headers.accept || ""))) return res.redirect(302, `/signin?next=${encodeURIComponent(`/app/shoot/${req.params.sid}`)}`);
    res.status(401).json({ error: "Please sign in to continue.", code: "signed_out" });
  } catch (err) {
    next(err);
  }
}
app.get("/media/:sid/:name", mediaUser, async (req, res) => {
  const { sid, name } = req.params;
  if (!/^[\w-]+$/.test(sid) || !/^[\w-]+\.(jpg|png)$/.test(name)) return res.status(404).end();
  const derived = /-(sq|li|banner|sig)\.(jpg|png)$/.test(name);
  if ((req.query.square || req.query.size) && derived) return res.status(404).end();
  const meta = await shoots.getMeta(sid);
  if (!meta) return res.status(404).end();
  // The member, or their team admin for a finished headshot (never selfies).
  if (meta.userId !== req.user.id && !(await teams.adminMayView(req.user, meta, `${sid}/${name}`))) return res.status(404).end();
  const base = name.replace(/\.\w+$/, "");
  // Squares and sizes are for headshots: a selfie's would be a copy that
  // outlives the selfie when it's deleted.
  if ((req.query.square || req.query.size) && (meta.selfies || []).some((p) => p.file === `${sid}/${name}`)) return res.status(404).end();
  // An earlier holder's selfies on a shoot still developing after a takeover
  // (purgeForTakeover): kept only for its frames, not shown.
  if (Array.isArray(meta.dropSelfies) && meta.dropSelfies.includes(`${sid}/${name}`)) return res.status(404).end();
  const shotFor = async () => (await shoots.get(sid))?.shots.find((s) => s.file === `${sid}/${name}`);
  // A free preview's files get the watermark until the account buys
  // (lib/preview.js): every file of the shoot except its selfies, including
  // the cached squares and sizes (<base>-sq.jpg, -li.jpg…) and the widened
  // square, whatever name they're asked for by. Only a headshot bought on its
  // own ("Keep your pick") is served clean. Not cached for long, so the clean
  // copy shows as soon as they buy.
  const owner = meta.preview ? (meta.userId === req.user.id ? req.user : await users.byId(meta.userId)) : null;
  let preview = false;
  if (isPreview(meta, owner)) {
    const full = await shoots.get(sid);
    const path = `${sid}/${name}`;
    if (!(full?.selfies || []).some((p) => p.file === path)) {
      const stem = base.replace(/-(sq|li|banner|sig)$/, "");
      const shot = full?.shots.find((t) => t.file === path || t.square === path || (derived && t.file?.replace(/\.\w+$/, "") === `${sid}/${stem}`));
      preview = !shot || !isKept(owner, sid, shot.id);
    }
  }
  const send = async (buf, type, filename, cache) => {
    if (preview) {
      // The same preview is asked for on every view; keep the last few.
      const key = `${sid}/${name}|${req.query.square ? "sq" : ""}|${req.query.size || ""}|${buf.length}`;
      buf = previewCache.get(key) || (await watermark(buf, { png: type === "image/png", band: req.query.size !== "signature" }));
      previewCache.delete(key);
      previewCache.set(key, buf);
      if (previewCache.size > 60) previewCache.delete(previewCache.keys().next().value);
      res.set("Cache-Control", "private, no-cache");
      filename = filename?.replace(/^headshot-/, "headshot-preview-");
    } else res.set("Cache-Control", cache);
    res.type(type);
    if (req.query.download) {
      res.attachment(filename);
      if (meta.userId === req.user.id && !meta.downloadedAt) background(shoots.updateMeta(sid, (m) => (m.downloadedAt ? false : ((m.downloadedAt = new Date().toISOString()), m))).catch(() => {}));
    }
    res.send(buf);
  };
  if (req.query.square) {
    // 1:1 square for LinkedIn / Microsoft Teams profile photos (see squareCrop).
    const sq = await squareOf(sid, name, await shotFor());
    if (!sq) return res.status(404).end();
    // Revalidate: a widened square can replace the crop shortly after a frame finishes.
    return send(sq, "image/jpeg", `headshot-${base}-square.jpg`, "private, no-cache");
  }
  if (req.query.size) {
    const spec = SIZES[req.query.size];
    if (!spec) return res.status(404).end();
    const key = `${sid}/${base}-${spec.suffix}`;
    let buf = await readMedia(key);
    if (!buf) {
      buf = await makeSize(req.query.size, sid, name, await shotFor());
      if (!buf) return res.status(404).end();
      await writeMedia(key, buf);
    }
    return send(buf, spec.type, `headshot-${base}-${spec.label}.${spec.suffix.split(".").pop()}`, "private, no-cache");
  }
  const buf = await readMedia(`${sid}/${name}`);
  if (!buf) return res.status(404).end();
  // A preview's clean headshot can go back to the watermark (a refunded keep
  // or package), so it's cached for an hour rather than a year.
  const revertible = meta.preview && !(meta.selfies || []).some((p) => p.file === `${sid}/${name}`);
  return send(buf, name.endsWith(".png") ? "image/png" : "image/jpeg", `headshot-${base}.${name.split(".").pop()}`, revertible ? "private, max-age=3600" : "private, max-age=31536000, immutable");
});

/* ----------------------------- Examples ----------------------------- */

// Marketing example headshots (see lib/examples.js).
// /examples/<id>.jpg is the original; /examples/<id>.webp?w=180|300|360|600|900 is a
// resized WebP for the pages. Either way the CDN caches the response.
const EXAMPLE_WIDTHS = [180, 300, 360, 600, 900];
app.get(/^\/examples\/([a-z0-9-]+)\.(jpg|webp)$/, async (req, res) => {
  const [id, ext] = [req.params[0], req.params[1]];
  // Each distinct URL misses the CDN cache and costs a storage read and a
  // resize, so anything but the canonical query (w, then v) is redirected to
  // it before doing any work.
  const w = EXAMPLE_WIDTHS.includes(Number(req.query.w)) ? Number(req.query.w) : 600;
  const v = /^\w{1,12}$/.test(String(req.query.v || "")) ? String(req.query.v) : "";
  const query = new URLSearchParams({ ...(ext === "webp" ? { w: String(w) } : {}), ...(v ? { v } : {}) }).toString();
  const asked = req.originalUrl.split("?")[1] || "";
  if (asked !== query) return res.redirect(301, `/examples/${id}.${ext}${query ? `?${query}` : ""}`);
  const buf = await exampleImage(id);
  if (!buf) return res.status(404).end();
  // A versioned URL (?v=, bumped whenever an example is replaced; see the
  // README) never changes, so browsers keep it for a year; others for a day.
  res.set("Cache-Control", v ? "public, max-age=31536000, immutable" : "public, max-age=86400, s-maxage=2592000, stale-while-revalidate=86400");
  if (ext === "jpg") return res.type("image/jpeg").send(buf);
  const out = await sharp(buf).resize({ width: w, withoutEnlargement: true }).webp({ quality: 78, effort: 4 }).toBuffer();
  res.type("image/webp").send(out);
});

// Customer results (lib/showcase.js): offered by customers, shown on the home
// page only once an owner approves them.
const isOwner = (u) => !!u && planFor(u).tier === "owner";
app.get("/api/showcase", async (req, res) => {
  res.set("Cache-Control", "public, max-age=60, s-maxage=300, stale-while-revalidate=60");
  res.json({ entries: await showcase.approved() });
});
app.get(/^\/showcase\/(shc_[\w-]{10,30})\.webp$/, async (req, res) => {
  const e = await showcase.get(req.params[0]);
  const shown = e?.status === "approved";
  // Anything not yet approved is only visible to an owner or its own customer.
  const viewer = shown ? null : await currentUser(req);
  if (!e || (!shown && !isOwner(viewer) && viewer?.id !== e.userId)) return res.status(404).end();
  const buf = await showcase.image(e.id);
  if (!buf) return res.status(404).end();
  const w = [360, 600].includes(Number(req.query.w)) ? Number(req.query.w) : 360;
  // Short CDN lifetime, so a customer taking theirs down is honoured quickly.
  res.set("Cache-Control", shown ? "public, max-age=300, s-maxage=600" : "private, no-store");
  res.type("image/webp").send(await sharp(buf).resize({ width: w, withoutEnlargement: true }).webp({ quality: 80 }).toBuffer());
});
app.get("/api/showcase/mine", requireUser, async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ entry: showcase.ownEntry(await showcase.forUser(req.user.id)) });
});
app.post("/api/showcase", requireUser, async (req, res) => {
  if (req.user.demo) return res.status(403).json({ error: DEMO_READ_ONLY, code: "demo_read_only" });
  if (req.body?.consent !== true) return res.status(400).json({ error: "Tick the box to give your permission.", fields: { consent: "Tick the box to give your permission." } });
  if (await overLimit("showcase", req.user.id, 10)) return res.status(429).json({ error: "Too many attempts. Please wait a little and try again." });
  req.params.id = String(req.body?.shootId || "");
  const shoot = await ownShoot(req, res);
  if (!shoot) return;
  if (shoot.sample) return res.status(400).json({ error: "Sample shoots can't be shared." });
  // A preview's headshot can be shared once it's bought on its own ("Keep your pick").
  if (isPreview(shoot, req.user) && !isKept(req.user, shoot.id, String(req.body?.shotId || ""))) return res.status(402).json({ error: "Keep this headshot first to share it from your free preview.", code: "preview" });
  try {
    const { entry, first } = await showcase.submit(req.user, shoot, String(req.body?.shotId || ""), req.body || {});
    console.log("[showcase] offered", entry.id, req.user.id);
    if (first && mailEnabled()) {
      sendMail({
        from: { name: "Keeper Headshots website", address: MAIL_FROM },
        to: CONTACT_TO,
        subject: `[Customer results] ${entry.name} offered a headshot`,
        text: [`${entry.name}${entry.role ? `, ${entry.role}` : ""} offered a headshot for the home page.`, entry.quote ? `\n"${entry.quote}"` : "", `\nReview it: ${appOrigin(req)}/app/showcase`].join("\n"),
      }).catch((err) => console.error("[showcase] notify", err.message));
    }
    res.json({ entry: showcase.ownEntry(entry) });
  } catch (err) {
    if (!err.status) throw err;
    res.status(err.status).json({ error: err.message, ...(err.field ? { fields: { [err.field]: err.message } } : {}) });
  }
});
app.delete("/api/showcase/mine", requireUser, async (req, res) => {
  await showcase.removeForUser(req.user.id);
  console.log("[showcase] withdrawn", req.user.id);
  res.json({ ok: true });
});
app.get("/api/owner/showcase", requireUser, async (req, res) => {
  if (!isOwner(req.user)) return res.status(404).json({ error: "Not found" });
  res.set("Cache-Control", "no-store");
  const entries = await showcase.forOwner();
  const owners = await Promise.all(entries.map((e) => users.byId(e.userId).catch(() => null)));
  res.json({ entries: entries.map((e, i) => ({ ...showcase.ownEntry(e), decidedAt: e.decidedAt, email: owners[i]?.email || null })) });
});
app.post("/api/owner/showcase/:id", requireUser, async (req, res) => {
  if (!isOwner(req.user)) return res.status(404).json({ error: "Not found" });
  if (req.body?.remove === true) return res.json({ ok: await showcase.remove(req.params.id) });
  const e = await showcase.decide(req.params.id, String(req.body?.status || ""));
  if (!e) return res.status(404).json({ error: "That entry is gone." });
  console.log("[showcase]", e.status, e.id);
  res.json({ entry: showcase.ownEntry(e) });
});

// Customer reviews (lib/reviews.js): a star rating and a few words from a
// paying customer, at /app/review. An owner approves them at /app/reviews.
app.get("/api/review/mine", requireUser, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const review = reviews.ownReview(await reviews.get(req.user.id));
  // A happy customer is invited to share a headshot too (lib/showcase.js):
  // their newest finished shoot of their own, unless they already shared one.
  let shareShootId = null;
  if (review?.rating >= 4 && !req.user.demo && !(await showcase.forUser(req.user.id))) {
    const mine = (await shoots.forUser(req.user.id)).filter((m) => m.status === "done" && !m.sample && (m.shots || []).length && !isPreview(m, req.user));
    shareShootId = mine.sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)))[0]?.id || null;
  }
  res.json({ eligible: reviews.canReview(req.user), review, shareShootId });
});
app.post("/api/review", requireUser, async (req, res) => {
  if (req.user.demo) return res.status(403).json({ error: DEMO_READ_ONLY, code: "demo_read_only" });
  if (!reviews.canReview(req.user)) return res.status(403).json({ error: "Reviews are for customers who have bought a package or a headshot.", code: "not_customer" });
  if (await overLimit("review", req.user.id, 30)) return res.status(429).json({ error: "Too many attempts. Please wait a little and try again." });
  try {
    const { review, first } = await reviews.submit(req.user, req.body || {});
    console.log("[review] sent", req.user.id, review.rating);
    // (At most once a day per customer, so deleting and re-sending can't
    // flood the owner's inbox.)
    if (first && mailEnabled() && !(await overLimit("reviewnotice", req.user.id, 1, DAY_MS))) {
      sendMail({
        from: { name: "Keeper Headshots website", address: MAIL_FROM },
        to: CONTACT_TO,
        subject: `[Review] ${review.name} gave ${review.rating} of 5 stars`,
        text: [`${review.name} rated Keeper Headshots ${review.rating} of 5.`, review.text ? `\n"${review.text}"` : "", `\nApprove or decline it: ${appOrigin(req)}/app/reviews`].join("\n"),
      }).catch((err) => console.error("[review] notify", err.message));
    }
    res.json({ review: reviews.ownReview(review) });
  } catch (err) {
    if (!err.status) throw err;
    res.status(err.status).json({ error: err.message, ...(err.field ? { fields: { [err.field]: err.message } } : {}) });
  }
});
app.delete("/api/review/mine", requireUser, async (req, res) => {
  if (req.user.demo) return res.status(403).json({ error: DEMO_READ_ONLY, code: "demo_read_only" });
  await reviews.remove(req.user.id);
  console.log("[review] deleted", req.user.id);
  res.json({ ok: true });
});
app.get("/api/reviews", async (req, res) => {
  // (Browsers don't keep it; the CDN does for a few minutes, so a deleted or
  // declined review is gone within the 10 minutes the privacy policy promises.)
  res.set("Cache-Control", "public, max-age=0, s-maxage=240, stale-while-revalidate=60");
  res.json(await reviews.approved());
});
app.get("/api/owner/reviews", requireUser, async (req, res) => {
  if (!isOwner(req.user)) return res.status(404).json({ error: "Not found" });
  res.set("Cache-Control", "no-store");
  const all = await reviews.forOwner();
  const people = await Promise.all(all.map((r) => users.byId(r.userId).catch(() => null)));
  res.json({ reviews: all.map((r, i) => ({ ...reviews.ownReview(r), id: r.userId, decidedAt: r.decidedAt, email: people[i]?.email || null })) });
});
app.post("/api/owner/reviews/:id", requireUser, async (req, res) => {
  if (!isOwner(req.user)) return res.status(404).json({ error: "Not found" });
  if (req.body?.remove === true) return res.json({ ok: await reviews.remove(req.params.id) });
  let r;
  try {
    r = await reviews.decide(req.params.id, String(req.body?.status || ""), typeof req.body?.seen === "string" ? req.body.seen : null);
  } catch (err) {
    if (!err.status) throw err;
    return res.status(err.status).json({ error: err.message });
  }
  if (!r) return res.status(404).json({ error: "That review is gone." });
  console.log("[review]", r.status, r.userId);
  res.json({ review: reviews.ownReview(r) });
});

// Social preview images for the landing pages (lib/og.js).
app.get(/^\/og\/([a-z-]+)\.png$/, async (req, res) => {
  const og = await ogImage(req.params[0]);
  if (!og) return res.status(404).end();
  // A preview with a missing example is retried soon rather than kept a week.
  res.set("Cache-Control", og.complete ? "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400" : "public, max-age=300, s-maxage=300");
  res.type("image/png").send(og.buf);
});

// The sign-up funnel (lib/stats.js), for owner accounts (OWNER_EMAILS) only.
app.get("/api/owner/funnel", requireUser, async (req, res) => {
  if (planFor(req.user).tier !== "owner") return res.status(404).json({ error: "Not found" });
  const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  res.set("Cache-Control", "no-store");
  // (The analytics link names the Vercel account, so it's sent to the owner
  // only, not kept in the public page code: owner, 25 Dec.)
  res.json({ ...(await funnelReport(days)), analyticsUrl: "https://vercel.com/christianswebsites/keeperheadshots/analytics" });
});

// Owner: recent customer shoots and how each went (lib/outreach.js).
app.get("/api/owner/shoots", requireUser, async (req, res) => {
  if (!isOwner(req.user)) return res.status(404).json({ error: "Not found" });
  const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  res.set("Cache-Control", "no-store");
  res.json(await reviewShoots(days));
});

// Owner: a one-time follow-up email with a Stripe promotion code. POST with
// send: false only counts who'd get it.
app.post("/api/owner/offer", requireUser, async (req, res) => {
  if (!isOwner(req.user)) return res.status(404).json({ error: "Not found" });
  const code = String(req.body?.code || "").trim().toUpperCase();
  const discount = String(req.body?.discount || "").trim().slice(0, 40);
  const until = String(req.body?.until || "").trim().slice(0, 40);
  const report = await sendOffer({ code, discount, until, origin: appOrigin(req), dryRun: req.body?.send !== true });
  if (req.body?.send === true) console.log("[offer]", code, JSON.stringify(report));
  res.json(report);
});

// Owner-only generator, enabled only while ADMIN_TOKEN is set.
function adminOnly(req, res, next) {
  const want = process.env.ADMIN_TOKEN || "";
  // Header only: a token in the query string would end up in request logs.
  const got = String(req.get("x-admin-token") || "");
  const digest = (v) => crypto.createHash("sha256").update(v).digest();
  const ok = want.length >= 24 && crypto.timingSafeEqual(digest(got), digest(want));
  if (!ok) return res.status(404).json({ error: "Not found" });
  next();
}
app.get("/api/admin/examples", adminOnly, async (req, res) => res.json({ examples: await exampleStatus() }));
app.get("/api/admin/examples-set/:set", adminOnly, async (req, res) => {
  res.status(202).json({ started: generateExampleSet(req.params.set, { force: req.query.force === "1" }) });
});
app.get("/api/admin/examples-sheet", adminOnly, async (req, res) => {
  const ids = String(req.query.ids || Object.keys(EXAMPLE_JOBS).join(",")).split(",");
  const jpg = await exampleSheet(ids, Math.min(900, Number(req.query.w) || 240), Math.max(1, Number(req.query.cols) || 4), req.query.labels !== "0");
  res.json({ jpeg: jpg ? jpg.toString("base64") : null });
});
app.get("/api/admin/examples/:id/square", adminOnly, async (req, res) => {
  if (!Object.hasOwn(EXAMPLE_JOBS, req.params.id)) return res.status(404).json({ error: "Unknown example." });
  const started = Date.now();
  const bytes = await generateExampleSquare(req.params.id);
  res.json({ ok: true, id: `${req.params.id}-sq`, bytes, ms: Date.now() - started });
});
app.get("/api/admin/examples/:id", adminOnly, async (req, res) => {
  if (!Object.hasOwn(EXAMPLE_JOBS, req.params.id)) return res.status(404).json({ error: "Unknown example." });
  const started = Date.now();
  const bytes = await generateExample(req.params.id);
  res.json({ ok: true, id: req.params.id, bytes, ms: Date.now() - started });
});

/* -------------------------------- Cron ------------------------------ */

// Scheduled jobs (vercel.json "crons": daily, and the shoot worker every
// minute). Vercel sends
// "Authorization: Bearer $CRON_SECRET"; without CRON_SECRET the routes are off.
function cronOnly(req, res, next) {
  const secret = process.env.CRON_SECRET;
  const got = String(req.get("authorization") || "");
  const want = `Bearer ${secret}`;
  const digest = (v) => crypto.createHash("sha256").update(v).digest();
  if (!secret || secret.length < 24 || !crypto.timingSafeEqual(digest(got), digest(want))) return res.status(404).json({ error: "Not found" });
  next();
}

// Storage clean-up (lib/cleanup.js), then takeovers, then reminders. Each of
// the three always runs, whatever happened to the one before, and each has a
// hard stop (175 s, 35 s, 70 s, then 10 s to save the reminders' place) so a
// stalled store can't push the run past the function's 300 s limit. The
// clean-up's own budget (150 s) leaves its last steps and saving its place
// room before its hard stop.
const stopAfter = (promise, ms, what) =>
  Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve({ error: `${what} stopped after ${ms / 1000} s` }), ms).unref())]);
app.get("/api/cron/cleanup", cronOnly, async (req, res) => {
  const report = await stopAfter(runCleanup({ budgetMs: 150_000 }), 175_000, "cleanup").catch((err) => ({ error: err.message }));
  if (report.error) console.error("[cleanup] failed, so its remaining steps are skipped until tomorrow (takeovers and reminders still run):", report.error);
  report.takeovers = await stopAfter(resumeTakeovers(Date.now() + 30_000), 35_000, "takeovers").catch((err) => (console.error("[takeover] resume", err.message), { error: err.message }));
  console.log("[cleanup]", JSON.stringify(report));
  // Then the day's reminder emails (lib/reminders.js), resuming where the
  // last run stopped. A problem here never undoes the clean-up.
  const state = {};
  const reminders = async () => {
    Object.assign(state, (await getJSON(REMINDER_STATE).catch(() => null)) || {});
    return runReminders({ origin: appOrigin(req), deadline: Date.now() + 60_000, state });
  };
  report.reminders = await stopAfter(reminders(), 70_000, "reminders").catch((err) => ({ error: err.message }));
  if (report.reminders.error) console.error("[reminders]", report.reminders.error);
  await stopAfter(putJSON(REMINDER_STATE, state), 10_000, "saving the reminders' place")
    .then((r) => r?.error && console.error("[reminders] state", r.error))
    .catch((err) => console.error("[reminders] state", err.message));
  console.log("[reminders]", JSON.stringify(report.reminders));
  res.json(report);
});

// Unsubscribing from reminder emails. The email's footer link opens
// /unsubscribe (which posts here); mail apps' one-click unsubscribe
// (List-Unsubscribe-Post, RFC 8058) posts here directly, form-encoded.
const REMINDER_STATE = "cron/reminders-state.json";
app.post("/api/unsubscribe", express.urlencoded({ extended: false, limit: "2kb" }), async (req, res) => {
  const uid = checkUnsubscribeToken(req.query.token || req.body?.token);
  if (!uid) return res.status(400).json({ error: "This unsubscribe link isn't valid. You can turn reminders off on your account page." });
  // A storage failure (a time-out, say) is "try again", not "deleted" (9 Dec).
  let user;
  try {
    user = await users.update(uid, (u) => {
      if (!u || u.remindersOff) return UNCHANGED;
      u.remindersOff = new Date().toISOString();
    });
  } catch (err) {
    if (!(err?.status < 500)) {
      console.error("[reminders] unsubscribe failed", uid, err?.message);
      return res.status(503).json({ error: "We couldn't save that just now. Please try again in a minute." });
    }
    user = null; // the account is being deleted
  }
  if (!user) return res.status(404).json({ error: "We couldn't find that account. It may have been deleted." });
  console.log("[reminders] unsubscribed", uid);
  res.json({ ok: true });
});

// Every minute: unfinished shoots keep developing with no page open
// (lib/shoot-jobs.js). Quiet when there's nothing to do.
app.get("/api/cron/shoots", cronOnly, async (req, res) => {
  const report = await runDueShootJobs();
  if (report.jobs) console.log("[shoot-cron]", JSON.stringify(report));
  // Every 10 minutes: finish account deletions that stopped partway, so the
  // privacy policy's "within a day" always holds (owner, 23 Nov). One list
  // call when nothing is pending.
  if (new Date().getUTCMinutes() % 10 === 0 || req.query.deletions === "1") {
    report.deletions = await finishStuckDeletions({ until: Date.now() + 60_000 }).catch((err) => (console.error("[shoot-cron] deletions", err.message), { finished: 0, errors: 1 }));
    if (report.deletions.finished || report.deletions.errors) console.log("[shoot-cron] deletions", JSON.stringify(report.deletions));
  }
  res.json(report);
});

// Nightly backup of accounts, payments and shoot records (lib/backup.js).
app.get("/api/cron/backup", cronOnly, async (req, res) => {
  const report = await runBackup();
  console.log("[backup]", JSON.stringify(report));
  res.json(report);
});

// The blog's articles from Soro's feed (lib/blog.js), when SORO_FEED_URL is set.
// No longer scheduled (Soro was discontinued); the site also reads the
// feed when someone opens the blog and the copy is an hour old.
app.get("/api/cron/blog", cronOnly, async (req, res) => {
  const report = await syncBlog();
  console.log("[blog] cron", JSON.stringify(report));
  res.json(report);
});

/* ------------------------------- Static ----------------------------- */

// Scripts are addressed by version, /v/<build>/js/... (lib/seo.js). The
// folder only changes when the code does, so browsers keep them for a year.
// (On Vercel the CDN serves these through a rewrite in vercel.json; this is
// for local runs, and a fallback.)
app.use((req, res, next) => {
  const m = /^\/v\/[\w-]{1,40}(\/js\/.*)$/.exec(req.path);
  if (!m) return next();
  req.url = m[1];
  if (process.env.NODE_ENV === "production") res.set("Cache-Control", "public, max-age=31536000, immutable");
  express.static(path.join(__dirname, "public"), { fallthrough: false, cacheControl: process.env.NODE_ENV !== "production", maxAge: 0 })(req, res, next);
});

// On Vercel, files in public/ are served by the CDN before reaching Express.
app.use(express.static(path.join(__dirname, "public"), { extensions: ["html"], maxAge: process.env.NODE_ENV === "production" ? "1h" : 0 }));

app.use("/api", (req, res) => res.status(404).json({ error: "Not found" }));
app.use("/media", (req, res) => res.status(404).end());
// SPA fallback for client routes.
// Every other GET is the single-page app. lib/seo.js gives each path its own
// title, description, canonical URL and robots rule (plus prerendered content
// for public pages), and unknown paths a real 404 status.
// Content Security Policy for pages. Scripts come from our origin plus
// Turnstile (sign-up, contact), the Meta pixel and Stripe.js (embedded checkout); styles allow inline for
// the style="" attributes the views use.
const CSP = [
  "default-src 'self'",
  "script-src 'self' https://challenges.cloudflare.com https://connect.facebook.net https://js.stripe.com https://*.js.stripe.com",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data: blob: https://www.facebook.com https://*.stripe.com",
  // Exact primary/fallback hosts in Pixel 1088231967271424's Meta openbridge
  // configuration. Keep cloud-provider wildcards out of this policy.
  "connect-src 'self' https://www.facebook.com https://connect.facebook.net https://api.stripe.com https://*.stripe.com https://xd-f1cf3d4fdb19408ea770fc6f80817dcb.ecs.us-east-1.on.aws https://bded8a3c6ae-1-1053047382554.us-central1.run.app",
  // www.facebook.com: the Meta Pixel's fallback when its normal send is
  // blocked (a hidden frame that posts the event there).
  "frame-src https://challenges.cloudflare.com https://js.stripe.com https://*.js.stripe.com https://checkout.stripe.com https://hooks.stripe.com https://www.facebook.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https://www.facebook.com",
  "frame-ancestors 'none'",
].join("; ");
// Images of stored Soro articles (lib/blog.js); the site's own articles,
// the copied Soro ones included, use /blog-covers/ instead.
// The name is a hash of the original address, so a file never changes.
app.get("/blog/img/:name", async (req, res) => {
  const buf = await blogImage(req.params.name).catch(() => null);
  if (!buf) return res.status(404).end();
  // s-maxage: Vercel's CDN keeps a copy too (max-age alone is only for browsers).
  res.set("Cache-Control", "public, max-age=31536000, s-maxage=31536000, immutable").type(req.params.name.endsWith(".webp") ? "image/webp" : "image/jpeg").send(buf);
});
// The articles' own sitemap (robots.txt lists it next to /sitemap.xml).
app.get("/blog/sitemap.xml", async (req, res) => {
  const index = await blogIndex().catch(() => null);
  // (Not kept while the stored articles can't be read: it may be short.)
  res.set("Cache-Control", index?.degraded ? "no-store" : "public, max-age=0, s-maxage=3600").type("application/xml").send(blogSitemap(index));
});

// The blog: /blog lists the articles, /blog/<slug> is one, and the old
// addresses of Soro's embed (/blog?post=<slug>) move there. Returns false
// only if there are no articles at all.
async function serveBlog(req, res, clean) {
  if (clean !== "/blog" && !clean.startsWith("/blog/")) return false;
  const index = await blogIndex().catch((err) => (console.error("[blog]", err.message), null));
  if (!index) return false;
  res.set("Content-Security-Policy", CSP);
  if (!isCanonicalHost(req.get("host"))) res.set("X-Robots-Tag", "noindex");
  // The stored articles couldn't be read (a storage outage): nothing is kept
  // by the CDN, and an article that can't be found is "try again" (503), not
  // "not found", so search engines don't drop it (2 Dec).
  const unavailable = () => res.status(503).set("Retry-After", "120").set("Vercel-CDN-Cache-Control", "no-store").set("Cache-Control", "no-store").type("html").send(blogNotFoundPage(index).html);
  if (index.degraded) res.set("Vercel-CDN-Cache-Control", "no-store").set("Cache-Control", "no-store");
  const notFound = () => (index.degraded ? unavailable() : res.status(404).type("html").send(blogNotFoundPage(index).html));
  if (clean === "/blog") {
    const post = req.query.post;
    if (typeof post !== "string") res.status(200).type("html").send(blogIndexPage(index).html);
    else if (index.posts.some((p) => p.slug === post.toLowerCase())) res.redirect(301, `/blog/${post.toLowerCase()}`);
    else notFound();
    return true;
  }
  const slug = clean.slice("/blog/".length);
  let post;
  try {
    post = await blogPost(slug);
  } catch (err) {
    console.error("[blog] article read failed:", slug, err.message);
    unavailable();
    return true;
  }
  if (post) res.status(200).type("html").send(blogArticlePage(post, index).html);
  else if (slug !== slug.toLowerCase() && index.posts.some((p) => p.slug === slug.toLowerCase())) res.redirect(301, `/blog/${slug.toLowerCase()}`);
  else notFound();
  return true;
}

const EMPTY_CUSTOMERS = /<section class="section" id="customers"[^>]*>\s*<\/section>/;
async function withCustomers(html) {
  if (!EMPTY_CUSTOMERS.test(html)) return html;
  const entries = await showcase.approved().catch(() => []);
  // A function, not a string: "$`" or "$'" in a customer's words must not be
  // read as a replacement pattern (which would paste the page into itself).
  return entries.length ? html.replace(EMPTY_CUSTOMERS, () => customersSection(entries)) : html;
}
// The same for approved reviews (lib/reviews.js).
const EMPTY_REVIEWS = /<section class="section" id="reviews"[^>]*>\s*<\/section>/;
async function withReviews(html) {
  if (!EMPTY_REVIEWS.test(html)) return html;
  const data = await reviews.approved().catch(() => null);
  return data?.count ? html.replace(EMPTY_REVIEWS, () => reviewsSection(data)) : html;
}

// Public pages are the same for everyone (accounts load in the browser), so
// Vercel's CDN may serve them for a minute and refresh in the background:
// visitors (and bots probing for WordPress) rarely wait on a cold function.
// Browsers still revalidate every time; each deploy clears the CDN.
const PAGE_CDN_CACHE = "max-age=60, stale-while-revalidate=86400";
// The home page carries customers' shared headshots and reviews: a copy at
// most 10 minutes old in all, as the privacy policy promises when one is taken
// down (9 minutes here, plus up to a minute each server keeps the lists:
// lib/reviews.js and lib/showcase.js approved()).
const HOME_CDN_CACHE = "max-age=60, stale-while-revalidate=480";
app.get(/.*/, async (req, res) => {
  res.set("Vercel-CDN-Cache-Control", PAGE_CDN_CACHE);
  res.set("Content-Security-Policy", CSP);
  // "//evil.com/" or "/\\evil.com" must never become a redirect to another site.
  if (/^\/[\/\\]/.test(req.path) || req.path.includes("\\")) return res.status(404).type("html").send(pageFor("/__not_found__").html);
  const clean = req.path.length > 1 ? "/" + req.path.replace(/\/+$/, "").replace(/^\/+/, "") : "/";
  if (clean !== req.path) return res.redirect(301, clean + req.url.slice(req.path.length));
  // Guessed addresses for sections of the home page.
  // (The query string, such as an ad's tracking tags, comes along.)
  if (clean === "/pricing" || clean === "/faq") return res.redirect(308, `/${req.url.slice(req.path.length)}#${clean.slice(1)}`);
  if (await serveBlog(req, res, clean)) return;
  let { status, html } = pageFor(clean);
  // The home page carries the approved customer headshots in its HTML, so
  // search engines see them (the browser fills the same section in later).
  if (clean === "/") {
    html = await withReviews(await withCustomers(html));
    res.set("Vercel-CDN-Cache-Control", HOME_CDN_CACHE);
  }
  if (!isCanonicalHost(req.get("host"))) res.set("X-Robots-Tag", "noindex");
  res.status(status).type("html").send(html);
});

app.use((err, req, res, next) => {
  if (err instanceof PlanError) return res.status(err.status).json({ error: err.message, code: err.code });
  if (err?.type === "StripeInvalidRequestError" && err.statusCode === 404) return res.status(404).json({ error: "We couldn't find that checkout." });
  if (err?.type?.startsWith?.("Stripe")) {
    console.error("[stripe]", err.type, err.message);
    return res.status(502).json({ error: "The payment provider couldn't complete that request. Please try again." });
  }
  if (err?.type === "entity.too.large") return res.status(413).json({ error: req.path.includes("/selfies") ? "That photo is too large. Try a smaller one." : "That's too much to send at once. Please shorten it and try again." });
  if (err?.type === "entity.parse.failed") return res.status(400).json({ error: "That request couldn't be read. Please try again." });
  if (err?.status && err.status < 500 && !(err instanceof AIError)) return res.status(err.status).json({ error: err.message });
  // Storage busy (lib/storage.js gives up after repeated write conflicts): a
  // retryable 503 with its own message, not a generic 500.
  if (err?.status === 503 && !(err instanceof AIError)) {
    console.warn("[503]", req.method, req.path, err.message);
    return res.status(503).json({ error: err.message });
  }
  const status = err instanceof AIError ? err.status : 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status === 500 && !(err instanceof AIError) ? "Something went wrong on our side. Please try again." : err.message });
});

export default app;

if (!process.env.VERCEL) {
  await seed();
  startLocalShootWorker();
  const port = Number(process.env.PORT || 3000);
  app.listen(port, () => {
    const s = aiStatus();
    console.log(`Keeper Headshots running at http://localhost:${port} (storage: ${backend})`);
    console.log(`  Claude (${s.visionModel}): ${s.vision ? "ready" : "missing ANTHROPIC_API_KEY"}`);
    console.log(`  Gemini (${s.imageModel}): ${s.imaging ? "ready" : "missing GEMINI_API_KEY"}`);
  });
}
