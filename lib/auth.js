// Password hashing (scrypt) and stateless signed-cookie sessions.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { users, accountDeleting } from "./store.js";
import { UNCHANGED } from "./storage.js";
import { planFor } from "./plan.js";
import { photoFormat } from "../public/js/shared/catalog.js";
import { hasBought, unlocksPreviews, keepCredits } from "./preview.js";
import { canReview } from "./reviews.js";

// On Vercel the secret must come from the environment (the disk is ephemeral);
// locally a random one is generated once and kept in ./data.
function loadSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  if (process.env.VERCEL) throw new Error("SESSION_SECRET must be set on Vercel.");
  const dir = path.resolve(process.env.DATA_DIR || "data");
  const file = path.join(dir, ".session-secret");
  if (fs.existsSync(file)) return fs.readFileSync(file, "utf8");
  fs.mkdirSync(dir, { recursive: true });
  const s = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(file, s, { mode: 0o600 });
  return s;
}
const SECRET = loadSecret();

const COOKIE = "ahg_session";
const MAX_AGE_MS = 1000 * 60 * 60 * 24 * 30;

// Async so hashing doesn't block other requests on the same instance.
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = await new Promise((resolve, reject) => crypto.scrypt(password, salt, 64, (err, key) => (err ? reject(err) : resolve(key))));
  return `${salt}:${hash.toString("hex")}`;
}

// Async so a burst of sign-ins doesn't block the event loop.
export async function verifyPassword(password, stored) {
  const [salt, hash] = String(stored || "").split(":");
  if (!salt || !hash) return false;
  const test = await new Promise((resolve, reject) => crypto.scrypt(password, salt, 64, (err, key) => (err ? reject(err) : resolve(key))));
  const want = Buffer.from(hash, "hex");
  return want.length === test.length && crypto.timingSafeEqual(test, want);
}

function sign(value) {
  return crypto.createHmac("sha256", SECRET).update(value).digest("base64url");
}

// Sessions carry the user's session version ("sv"); bumping it (password
// reset, "sign out everywhere") invalidates every cookie issued before. Each
// sign-in also gets its own id ("sid"), so signing out can revoke just that
// one session (a copy of the cookie stops working too) without signing out
// the person's other devices.
export function setSession(res, user) {
  const payload = Buffer.from(JSON.stringify({ uid: user.id, sv: user.sessionVersion || 0, sid: crypto.randomBytes(12).toString("base64url"), exp: Date.now() + MAX_AGE_MS })).toString("base64url");
  res.cookie(COOKIE, `${payload}.${sign(payload)}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production" || !!process.env.VERCEL,
    maxAge: MAX_AGE_MS,
    path: "/",
  });
  res.cookie(DEVICE, `${user.id}.${deviceSig(user)}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production" || !!process.env.VERCEL,
    maxAge: DEVICE_MAX_AGE_MS,
    path: "/api/auth",
  });
}

// A browser that has signed in to an account before carries a signed
// "known device" cookie for it. Sign-in from it skips the all-networks
// guess limit (lib/ratelimit.js via server.js), so strangers spraying wrong
// passwords from many networks can't lock the real person out.
const DEVICE = "kh_device";
// A takeover (server.js) moves the account to a new epoch, so the earlier
// holder's browsers stop counting as known. (Epoch 0 keeps the original form.)
const deviceSig = (user) => sign(user.deviceEpoch ? `device:${user.id}:${user.deviceEpoch}` : `device:${user.id}`);
const DEVICE_MAX_AGE_MS = 1000 * 60 * 60 * 24 * 365;
export function knownDevice(req, user) {
  const [uid, sig] = String(req.cookies?.[DEVICE] || "").split(".");
  if (!user || uid !== user.id || !sig) return false;
  const expected = deviceSig(user);
  return sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

// The browser that made an account carries a second signed cookie naming it
// (the account stores the random id). A takeover from that browser is the
// account's maker reclaiming it; one from any other browser, including one
// that merely signed in later, isn't (server.js purgeForTakeover).
const ORIGIN = "kh_origin";
export const newOriginId = () => crypto.randomBytes(12).toString("base64url");
// One browser can make several accounts: the cookie names each of them (the
// newest few), so making another doesn't unmark the first.
const ORIGIN_MAX = 5;
const originEntries = (req) => String(req?.cookies?.[ORIGIN] || "").split("~").filter(Boolean);
export function markOrigin(res, user, req) {
  if (!user.originDevice) return;
  const entry = `${user.id}.${user.originDevice}.${sign(`origin:${user.id}:${user.originDevice}`)}`;
  const others = originEntries(req).filter((e) => e.split(".")[0] !== user.id);
  res.cookie(ORIGIN, [entry, ...others].slice(0, ORIGIN_MAX).join("~"), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production" || !!process.env.VERCEL,
    maxAge: DEVICE_MAX_AGE_MS,
    path: "/api/auth",
  });
}
export function originDevice(req, user) {
  // Accounts made before this cookie existed: any browser that signed in.
  if (!user?.originDevice) return knownDevice(req, user);
  const mine = originEntries(req).find((e) => e.split(".")[0] === user.id);
  const [uid, nonce, sig] = String(mine || "").split(".");
  if (uid !== user.id || nonce !== user.originDevice || !sig) return false;
  const expected = sign(`origin:${uid}:${nonce}`);
  return sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

export function clearSession(res) {
  res.clearCookie(COOKIE, { path: "/" });
}

// "Confirm it's you with Google" before deleting an account that has no
// password: a short-lived mark tied to this user and this session (sid), so it
// can't be carried to another browser or outlive signing out.
const REAUTH = "kh_reauth";
export const REAUTH_MAX_AGE_MS = 5 * 60 * 1000;
const REAUTH_PATH = "/api/account/delete";
export function markReauth(res, req, user) {
  const sid = readSession(req)?.sid;
  if (!sid) return false;
  const exp = Date.now() + REAUTH_MAX_AGE_MS;
  res.cookie(REAUTH, `${exp}.${sign(`reauth:${user.id}:${sid}:${exp}`)}`, {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production" || !!process.env.VERCEL,
    maxAge: REAUTH_MAX_AGE_MS,
    path: REAUTH_PATH,
  });
  return true;
}
export function reauthed(req, user) {
  const sid = readSession(req)?.sid;
  const [exp, sig] = String(req.cookies?.[REAUTH] || "").split(".");
  if (!sid || !sig || !(Number(exp) > Date.now())) return false;
  const expected = sign(`reauth:${user.id}:${sid}:${exp}`);
  return sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}
export const clearReauth = (res) => res.clearCookie(REAUTH, { path: REAUTH_PATH });

// Email confirmation links: "<uid>.<expiry>.<signature>". The signature also
// covers the email address, so a link stops working if the address changes.
const VERIFY_TTL_MS = 1000 * 60 * 60 * 24 * 3;
const verifySig = (uid, exp, email) => sign(`verify:${uid}:${exp}:${email}`);

export function emailToken(user) {
  const exp = Date.now() + VERIFY_TTL_MS;
  return `${user.id}.${exp}.${verifySig(user.id, exp, user.email)}`;
}

// The same email also carries a 6-digit code, typed on the page the person is
// already signed in on. It confirms the address only for the account that's
// signed in (unlike the link, which works from any browser), so someone who
// signed up inside Facebook's or Instagram's in-app browser can confirm
// without losing their session. Derived from the day it was sent, so no state
// is stored; valid for 3 to 4 days (the day it was sent and the three after). Guessing is limited by the
// caller (a few tries an hour).
const DAY_MS = 24 * 60 * 60 * 1000;
const codeFor = (user, day) =>
  String(crypto.createHmac("sha256", SECRET).update(`verifycode:${user.id}:${user.email}:${day}`).digest().readUInt32BE(0) % 1_000_000).padStart(6, "0");
export const emailCode = (user, now = Date.now()) => codeFor(user, Math.floor(now / DAY_MS));
export function checkEmailCode(user, code, now = Date.now()) {
  const c = String(code || "").replace(/\D/g, "");
  if (c.length !== 6) return false;
  const today = Math.floor(now / DAY_MS);
  return [0, 1, 2, 3].some((back) => {
    const expected = codeFor(user, today - back);
    return crypto.timingSafeEqual(Buffer.from(c), Buffer.from(expected));
  });
}

// Changing the account's email (owner, 9 Dec): a 6-digit code sent to the new
// address, tied to that request (u.pendingEmail: { email, at }), so asking
// again replaces the code. Valid for a day; tries are limited by the caller.
export const EMAIL_CHANGE_TTL_MS = DAY_MS;
const changeCodeFor = (uid, email, at) =>
  String(crypto.createHmac("sha256", SECRET).update(`emailchange:${uid}:${email}:${at}`).digest().readUInt32BE(0) % 1_000_000).padStart(6, "0");
export const emailChangeCode = (uid, pending) => changeCodeFor(uid, pending.email, pending.at);
export const pendingEmailLive = (pending, now = Date.now()) => !!pending?.email && now - Date.parse(pending.at) < EMAIL_CHANGE_TTL_MS;
export function checkEmailChangeCode(uid, pending, code) {
  const c = String(code || "").replace(/\D/g, "");
  if (c.length !== 6 || !pendingEmailLive(pending)) return false;
  return crypto.timingSafeEqual(Buffer.from(c), Buffer.from(emailChangeCode(uid, pending)));
}

// Returns { user } for a valid link, { user, error: "expired" } for a genuine
// but expired one, or { error: "invalid" }.
export async function checkEmailToken(token) {
  const m = /^(usr_[\w-]+)\.(\d{10,16})\.([\w-]{20,})$/.exec(String(token || ""));
  if (!m) return { error: "invalid" };
  const [, uid, exp, sig] = m;
  const user = await users.byId(uid);
  if (!user) return { error: "invalid" };
  const expected = verifySig(uid, exp, user.email);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return { error: "invalid" };
  if (Date.now() > Number(exp)) return { user, error: "expired" };
  return { user };
}

// Password reset links: "<uid>.<expiry>.<signature>", valid for an hour. The
// signature covers the current password hash, so a link works only once: after
// the password changes (by this link or any other way) it no longer matches.
const RESET_TTL_MS = 1000 * 60 * 60;
const resetSig = (uid, exp, u) => sign(`reset:${uid}:${exp}:${u.email}:${u.password}`);

export function resetToken(user) {
  const exp = Date.now() + RESET_TTL_MS;
  return `${user.id}.${exp}.${resetSig(user.id, exp, user)}`;
}

// The reset that uses a link keeps this on the account (server.js resetUsed),
// with the time the password changed, so the link opened again (a retry of a
// reset that saved but timed out, say) says the password was changed rather
// than that the link isn't valid (A20-2). Hashed: the link itself isn't kept.
export const resetFingerprint = (token) => crypto.createHash("sha256").update(`reset-used:${token}`).digest("base64url");

// Returns { user } for a usable link, or { error: "invalid" | "expired" | "used" }
// ("used": it changed the password, which hasn't changed since).
export async function checkResetToken(token) {
  const m = /^(usr_[\w-]+)\.(\d{10,16})\.([\w-]{20,})$/.exec(String(token || ""));
  if (!m) return { error: "invalid" };
  const [, uid, exp, sig] = m;
  const user = await users.byId(uid);
  if (!user || user.demo) return { error: "invalid" };
  const expected = resetSig(uid, exp, user);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
    const used = user.resetUsed?.token === resetFingerprint(token) && user.resetUsed.at === user.passwordChangedAt;
    return { error: used ? "used" : "invalid" };
  }
  if (Date.now() > Number(exp)) return { error: "expired" };
  return { user };
}

// The verified contents of the session cookie ({ uid, sv, sid, exp }), or null.
export function readSession(req) {
  const raw = req.cookies?.[COOKIE];
  if (!raw) return null;
  const [payload, sig] = raw.split(".");
  if (!payload || !sig) return null;
  const expected = sign(payload);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const s = JSON.parse(Buffer.from(payload, "base64url").toString());
    return Date.now() > s.exp ? null : s;
  } catch {
    return null;
  }
}

export async function currentUser(req) {
  const s = readSession(req);
  if (!s) return null;
  const user = await users.byId(s.uid);
  if (!user || (user.sessionVersion || 0) !== (s.sv || 0)) return null;
  if (s.sid && (user.revokedSessions || []).some((r) => r.sid === s.sid)) return null;
  return user;
}

// Signing out: this session's id is kept on the account until the cookie
// would have expired anyway, so the cookie (or a copy of it) can't be reused.
// The list is capped; past the cap (or for a cookie from before sessions had
// ids) the account's session version moves on instead, which signs out every
// device. The shared demo account is read-only and its password is public, so
// its sessions aren't tracked (a sign-in/out loop would only grow its record).
const MAX_REVOKED = 50;
export async function revokeSession(req) {
  const s = readSession(req);
  if (!s) return;
  const now = Date.now();
  await users.update(s.uid, (u) => {
    if (u.demo || (u.sessionVersion || 0) !== (s.sv || 0)) return UNCHANGED;
    const live = (u.revokedSessions || []).filter((r) => r.exp > now && r.sid !== s.sid);
    if (!s.sid || live.length >= MAX_REVOKED) {
      u.sessionVersion = (u.sessionVersion || 0) + 1;
      u.revokedSessions = [];
    } else {
      u.revokedSessions = [...live, { sid: s.sid, exp: s.exp }];
    }
  });
}

export async function requireUser(req, res, next) {
  try {
    const user = await currentUser(req);
    if (!user) return res.status(401).json({ error: "Please sign in to continue.", code: "signed_out" });
    if (req.path !== "/api/account/delete" && await accountDeleting(user.id)) return res.status(409).json({ error: "Your account is being deleted.", code: "account_deleting" });
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

export const emailVerified = (u) => u.emailVerified !== false; // accounts made before confirmation existed count as confirmed
// Proven by the person themselves (the link or code we emailed them). Accepting
// a team invitation also marks an address confirmed, so the team shoot can go
// ahead, but the invite link was handed to the team's admin, so it doesn't
// prove who owns the inbox: that isn't enough for the free shoot, owner access
// or reminder emails (lib/plan.js, lib/reminders.js).
export const ownsMailbox = (u) => emailVerified(u) && u.emailVerifiedVia !== "invite";
export const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email, createdAt: u.createdAt, demo: !!u.demo, emailVerified: emailVerified(u), mailboxConfirmed: ownsMailbox(u), pendingEmail: pendingEmailLive(u.pendingEmail) ? u.pendingEmail.email : null, hasPassword: !!u.password, google: !!u.googleSub, photoFormat: photoFormat(u.photoFormat), plan: planFor(u), hasTeam: !!u.teamId, teamId: u.teamId || null, emailReminders: !u.remindersOff, purchased: hasBought(u), canReview: canReview(u), previewsUnlocked: unlocksPreviews(u), kept: u.kept || {}, keepCredit: keepCredits(u), extraLooks: Object.fromEntries(Object.entries(u.extraLooks || {}).filter(([, n]) => n > 0)), refundNotice: refundNotice(u), refundNoticeAt: refundNoticeAt(u) || null });
// Shoots taken off by refunds the customer hasn't been told about yet (the
// app shows a one-time notice): what actually came off the balance, not
// shoots already spent. Chargebacks aren't announced: the customer started
// those with their bank. Refunds from before notices existed aren't either.
const NOTICES_FROM = "2026-10-24T13:17:00.000Z";
const unseenRefunds = (u) => (u.refunds || []).filter((r) => !r.disputed && !r.noticeSeenAt && (r.at || "") >= NOTICES_FROM);
const refundNotice = (u) => unseenRefunds(u).reduce((n, r) => n + (r.creditsTaken ?? r.shootsRemoved ?? 0) + (r.looksShootTaken ? 1 : 0), 0);
// The newest refund the notice covers: marking it seen (server.js) leaves any
// that arrived after the page loaded for the next notice.
const refundNoticeAt = (u) => unseenRefunds(u).reduce((at, r) => (r.at > at ? r.at : at), "");
