// Data model on top of lib/storage.js. Layout:
//   users/id/<uid>.json            user record
//   users/email/<sha256>.json      { id } lookup by email
//   users/deleted/<sha256>.json    free-plan usage of a deleted account
//   usage/checks/<sha256>.json     free photo checks used by one mailbox
//   idx/<uid>/<sid>                one marker per shoot (for listing)
//   shoots/<sid>.json              shoot "meta": selfies, check, plan, review
//   shots/<sid>/<shotId>.json      one record per rendered frame
//   media/<sid>/<name>.jpg         images
// Each frame writes only its own record, so parallel renders never race on
// the shoot document.

import crypto from "node:crypto";
import * as storage from "./storage.js";
import { catalogShoot, uncatalogShoot, removeShootCatalog } from "./shoot-list.js";
import { MAX_RESUMES } from "../public/js/shared/catalog.js";
import { mapLimit } from "./collections.js";
import { purgeUserPhotos, purgeShootPhotos, purgePhoto } from "./photo-backup.js";
import { freeShootOffered } from "./plan.js";

// Erasure barriers contain only random IDs and a boolean, with no photos or
// account details. Keep them so an old delivery cannot restore erased data.
const cancelledShootKey = (sid) => `cancelled/shoots/${sid}.json`;
const cancelledUserKey = (uid) => `cancelled/users/${uid}.json`;
export const accountDeleting = async (uid) => !!(uid && await storage.getJSON(cancelledUserKey(uid)));
export async function shootCancelled(sid, uid = null) {
  if (await storage.getJSON(cancelledShootKey(sid))) return true;
  const owner = uid || (await storage.getJSON(`shoots/${sid}.json`))?.userId;
  return accountDeleting(owner);
}
const gone = () => Object.assign(new Error("This shoot or account has been deleted."), { status: 410 });
// Check on both sides of storage I/O. If deletion overlapped a write after
// its prefix was swept, that writer removes its own late object immediately.
async function shootWrite(sid, keys, write, uid = null) {
  if (await shootCancelled(sid, uid)) throw gone();
  const out = await write();
  if (await shootCancelled(sid, uid)) {
    await storage.del(keys);
    throw gone();
  }
  return out;
}
async function userWrite(uid, write) {
  if (await accountDeleting(uid)) throw gone();
  const out = await write();
  if (await accountDeleting(uid)) {
    if ((await storage.getJSON(cancelledUserKey(uid)))?.erased) await storage.del(`users/id/${uid}.json`);
    throw gone();
  }
  return out;
}

export const id = (prefix) => `${prefix}_${crypto.randomBytes(9).toString("base64url")}`;
const emailHash = (email) => crypto.createHash("sha256").update(email.toLowerCase().trim()).digest("hex");
const sameAddress = (a, b) => String(a || "").toLowerCase().trim() === String(b || "").toLowerCase().trim();
// An address's entry still belongs to its account while the account is on
// that address, or is moving to it (a change confirmed but not yet written:
// u.pendingEmail, live for a day).
const holds = (holder, addr) => !!holder && (sameAddress(holder.email, addr) || (sameAddress(holder.pendingEmail?.email, addr) && Date.now() - Date.parse(holder.pendingEmail.at) < 24 * 60 * 60 * 1000));
const emailKey = (email) => `users/email/${emailHash(email)}.json`;
const deletedKey = (email) => `users/deleted/${emailHash(email)}.json`;

// One inbox, one free shoot: "Jo.Smith+x@gmail.com" and "josmith@gmail.com"
// are the same mailbox, so the free-shoot claim is keyed on this form.
export function canonicalEmail(email) {
  let [local = "", domain = ""] = String(email).toLowerCase().trim().split("@");
  // '"jo"@gmail.com', '"jo"+x@gmail.com' and 'jo@gmail.com.' reach the same
  // inbox as jo@gmail.com.
  local = local.replace(/"/g, "").split("+")[0];
  domain = domain.replace(/\.+$/, "");
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.replace(/\./g, "");
  return `${local}@${domain}`;
}
export const freeClaimKey = (email) => `claims/free/${emailHash(canonicalEmail(email))}.json`;

// The free photo checks are counted per mailbox as well as per account, so
// me+1@… and me+2@… share one allowance (like the free shoot).
const checksKey = (email) => `usage/checks/${emailHash(canonicalEmail(email))}.json`;
export const mailboxChecks = {
  used: async (email) => (await storage.getJSON(checksKey(email)))?.checks || 0,
  // Counts one check if the mailbox has any left. Returns the new total, or
  // null when the allowance is used up. \`seed\` is this account's own count,
  // for mailboxes that checked photos before this record existed.
  // \`hold\`: a key naming this reservation (a running photo check), kept on
  // the record until unhold() settles it, so it's given back at most once.
  async reserve(email, limit, seed = 0, hold = null) {
    await storage.createJSON(checksKey(email), { checks: seed });
    let total = null;
    await storage.updateJSON(checksKey(email), (r) => {
      const used = Math.max(r.checks || 0, seed);
      total = used < limit ? used + 1 : null;
      return total === null ? storage.UNCHANGED : { ...r, checks: total, ...(hold ? { holds: { ...r.holds, [hold]: { at: new Date().toISOString() } } } : {}) };
    });
    return total;
  },
  release: (email) => storage.updateJSON(checksKey(email), (r) => ({ ...r, checks: Math.max(0, (r.checks || 0) - 1) })).catch(() => {}),
  // Checks past the free allowance, before the free shoot: counted per mailbox
  // per day (UTC). Returns false when today's are used up.
  async reserveToday(email, limit, date, hold = null) {
    await storage.createJSON(checksKey(email), { checks: 0 });
    let ok = false;
    await storage.updateJSON(checksKey(email), (r) => {
      const n = r.day?.date === date ? r.day.n : 0;
      ok = n < limit;
      return ok ? { ...r, day: { date, n: n + 1 }, ...(hold ? { holds: { ...r.holds, [hold]: { at: new Date().toISOString(), day: date } } } : {}) } : storage.UNCHANGED;
    });
    return ok;
  },
  releaseToday: (email, date) => storage.updateJSON(checksKey(email), (r) => (r.day?.date === date ? { ...r, day: { date, n: Math.max(0, r.day.n - 1) } } : storage.UNCHANGED)).catch(() => {}),
  // Settles a held reservation: the check it was for finished (kept), or
  // didn't (given back). \`giveBack\`: true for either kind, "free" for a free
  // check only (a retake gives back the free check, not the day's). A
  // reservation already settled is left alone. Returns its kind ("free" or
  // "day"), or null.
  async unhold(email, hold, giveBack) {
    let kind = null;
    await storage.updateJSON(checksKey(email), (r) => {
      const h = r.holds?.[hold];
      kind = h ? (h.day ? "day" : "free") : null;
      if (!h) return storage.UNCHANGED;
      const holds = { ...r.holds };
      delete holds[hold];
      const out = { ...r, holds };
      if (!Object.keys(holds).length) delete out.holds;
      if (giveBack === true || giveBack === kind) {
        if (kind === "free") out.checks = Math.max(0, (r.checks || 0) - 1);
        else if (r.day?.date === h.day) out.day = { date: h.day, n: Math.max(0, r.day.n - 1) };
      }
      return out;
    });
    return kind;
  },
};

export const users = {
  // Only the account whose address this is: an address's entry left behind
  // after the account moved to another address (users.changeEmail) leads
  // nowhere, so its old holder can't sign in to it, link Google to it or be
  // refused a sign-up (9 Dec).
  async byEmail(email) {
    const ref = await storage.getJSON(emailKey(email));
    const user = ref ? await this.byId(ref.id) : null;
    return user && sameAddress(user.email, email) ? user : null;
  },
  byId: (uid) => (uid ? storage.getJSON(`users/id/${uid}.json`) : null),
  // Atomic: concurrent updates (a purchase landing while a shoot is charged,
  // two tabs) can't overwrite each other. fn mutates the user and may run more
  // than once; it may throw to abort without saving.
  // fn edits the record in place; returning storage.UNCHANGED skips the write.
  update: (uid, fn) => (uid ? userWrite(uid, () => storage.updateJSON(`users/id/${uid}.json`, (u) => (fn(u) === storage.UNCHANGED ? storage.UNCHANGED : u))) : null),
  async create(user) {
    // Re-creating a deleted account doesn't hand out a second free shoot.
    const prior = await storage.getJSON(deletedKey(user.email));
    // (Only while a free shoot is offered: otherwise a used one means nothing
    // here, and would make a new customer look like a returning one.)
    const { freeShootUsed: priorFree, ...priorUsage } = prior?.usage || {};
    if (prior?.usage) user.usage = { ...priorUsage, ...(priorFree && freeShootOffered() ? { freeShootUsed: priorFree } : {}), ...user.usage };
    // So does another address for the same mailbox (dots, +tags) whose free
    // shoot was already claimed: the plan says so up front, instead of the
    // studio refusing at develop time.
    if (freeShootOffered() && (await storage.getJSON(freeClaimKey(user.email)))) user.usage = { ...user.usage, freeShootUsed: true };
    // Another address for the same mailbox starts with that mailbox's checks used.
    const mailboxUsed = await mailboxChecks.used(user.email);
    if (mailboxUsed > (user.usage?.checks || 0)) user.usage = { ...user.usage, checks: mailboxUsed };
    // The account record (unique id) is written first, then the address is
    // claimed write-once, so two sign-ups for the same email at the same moment
    // can't both succeed. A claim pointing at a missing account (an interrupted
    // sign-up) is taken over; the loser's record is removed.
    // A write that fails (a storage time-out, say) removes the record again, so
    // no account is left without its address; a claim that landed anyway
    // points at a missing account, which the next sign-up takes over (A20-3).
    try {
      await storage.putJSON(`users/id/${user.id}.json`, user);
      if (!(await storage.createJSON(emailKey(user.email), { id: user.id }))) {
        const ref = await storage.getJSON(emailKey(user.email));
        const holder = ref && ref.id !== user.id ? await this.byId(ref.id) : null;
        if (holds(holder, user.email)) {
          await storage.del([`users/id/${user.id}.json`]).catch(() => {});
          return null;
        }
        await storage.putJSON(emailKey(user.email), { id: user.id });
      }
    } catch (err) {
      await storage.del([`users/id/${user.id}.json`]).catch(() => {});
      throw err;
    }
    return user;
  },
  // Move an account to another address (owner, 9 Dec): the new address is
  // claimed write-once first (null if another live account holds it), then
  // the account is changed by `edit`, which must set u.email = to and may
  // throw to abort (the claim is then given back), and last the old
  // address's claim is released if it still points here.
  async changeEmail(uid, from, to, edit) {
    if (!(await storage.createJSON(emailKey(to), { id: uid }))) {
      const ref = await storage.getJSON(emailKey(to));
      const holder = ref && ref.id !== uid ? await this.byId(ref.id) : null;
      if (holds(holder, to)) return null;
      await storage.putJSON(emailKey(to), { id: uid });
    }
    let updated;
    try {
      updated = await this.update(uid, (u) => {
        if (!u || u.email !== from) throw Object.assign(new Error("The account's email changed meanwhile."), { status: 409 });
        return edit(u);
      });
    } catch (err) {
      // (A write that timed out may have landed: the claim stays unless the
      // account is seen still on its old address.)
      const now = await this.byId(uid).catch(() => undefined);
      if (now !== undefined && now?.email !== to && (await storage.getJSON(emailKey(to)).catch(() => null))?.id === uid) await storage.del(emailKey(to)).catch(() => {});
      throw err;
    }
    // (Tried twice; one left behind leads nowhere anyway: byEmail checks the
    // account's address.)
    for (let i = 0; i < 2; i++) {
      try {
        if ((await storage.getJSON(emailKey(from)))?.id === uid) await storage.del(emailKey(from));
        break;
      } catch (err) {
        if (i) console.warn("[email-change] old claim left", uid, err.message);
      }
    }
    return updated;
  },
  // Delete the account and every shoot, selfie and headshot in it. The only
  // account usage kept is under a hash of the email (see the privacy policy).
  // Random-ID erasure barriers stop late workers; payment records live under
  // payments/ for accounting.
  // The marker records when the deletion started (`at`), kept when it's
  // written again, and `erased` once it finished (lib/account-deletion.js
  // finishes one that stopped partway).
  // deletions/pending/<uid>.json lists a deletion until it finishes, so the
  // every-10-minutes check (lib/cleanup.js finishStuckDeletions) needn't read
  // every marker ever written (owner, 23 Nov).
  async beginRemoval(uid) {
    const prev = await storage.getJSON(cancelledUserKey(uid));
    if (!prev?.erased) {
      const at = prev?.at || new Date().toISOString();
      // Listed first, so a marker is never left with nothing to finish it
      // (27 Nov: the marker written, the list's write failed).
      await storage.putJSON(`deletions/pending/${uid}.json`, { at });
      await storage.putJSON(cancelledUserKey(uid), { cancelled: true, at });
    }
    await purgeUserPhotos(uid);
  },
  async remove(user) {
    await this.beginRemoval(user.id);
    for (const key of await storage.list(`idx/${user.id}/`)) {
      const sid = key.split("/").pop();
      const meta = await storage.getJSON(`shoots/${sid}.json`);
      await shoots.remove(meta || { id: sid, userId: user.id });
    }
    await storage.del(await storage.list(`idx/${user.id}/`));
    await removeShootCatalog(user.id);
    await storage.del(`billing-sync/${user.id}.json`);
    const usage = user.usage || {};
    // (No email: finishing a deletion whose account record already went.)
    if (user.email && (usage.freeShootUsed || usage.checks)) {
      await storage.putJSON(deletedKey(user.email), { usage: { freeShootUsed: !!usage.freeShootUsed, checks: usage.checks || 0 }, deletedAt: new Date().toISOString() });
    }
    await storage.del([...(user.email ? [emailKey(user.email)] : []), `users/id/${user.id}.json`]);
    const started = (await storage.getJSON(cancelledUserKey(user.id)))?.at;
    await storage.putJSON(cancelledUserKey(user.id), { cancelled: true, erased: true, ...(started ? { at: started } : {}), erasedAt: new Date().toISOString() });
    await storage.del([`users/id/${user.id}.json`, `deletions/pending/${user.id}.json`]);
  },
};

const SHOT_RUNTIME = ["status", "file", "error", "startedAt", "finishedAt", "stage", "attempt", "qa", "square"];

function merge(meta, docs) {
  const byId = new Map(docs.filter(Boolean).map((d) => [d.id, d]));
  return {
    ...meta,
    shots: (meta.shots || []).map((plan) => {
      const doc = byId.get(plan.id);
      return { ...plan, status: "pending", file: null, error: null, ...(doc ? Object.fromEntries(SHOT_RUNTIME.map((k) => [k, doc[k] ?? null])) : {}) };
    }),
  };
}

// Finished frames don't change once their render is long over (a retry only
// resets failed frames, and every new develop plans new frame ids), so each
// server instance keeps them in memory instead of re-reading them on every
// progress check or page view.
const SETTLED_MS = 10 * 60 * 1000;
const settled = new Map();
async function readShot(sid, shotId) {
  const key = `${sid}/${shotId}`;
  if (settled.has(key)) return settled.get(key);
  const doc = await storage.getJSON(`shots/${key}.json`);
  if (doc?.status === "done" && Date.now() - Date.parse(doc.finishedAt || doc.updatedAt || "") > SETTLED_MS) {
    if (settled.size >= 5000) settled.delete(settled.keys().next().value);
    settled.set(key, doc);
  }
  return doc;
}

export const shoots = {
  async getMeta(sid) {
    const meta = await storage.getJSON(`shoots/${sid}.json`);
    return !meta || await shootCancelled(sid, meta.userId) ? null : meta;
  },
  cancel: (sid) => storage.putJSON(cancelledShootKey(sid), { cancelled: true }),
  async get(sid) {
    const meta = await this.getMeta(sid);
    if (!meta) return null;
    const docs = await Promise.all((meta.shots || []).map((s) => readShot(sid, s.id)));
    return merge(meta, docs);
  },
  async saveMeta(meta) {
    meta.updatedAt = new Date().toISOString();
    // Only the plan is stored on the meta; runtime state lives in shot records.
    const clean = { ...meta, shots: (meta.shots || []).map(({ id, lookId, backdrop, outfit, take }) => ({ id, lookId, backdrop, outfit, take })) };
    await shootWrite(meta.id, [`shoots/${meta.id}.json`], () => storage.putJSON(`shoots/${meta.id}.json`, clean), meta.userId);
    return meta;
  },
  // Atomic read-modify-write of the meta (see storage.updateJSON). fn gets the
  // stored meta (plan only, no runtime shot state) and returns it, or returns
  // false to leave it unchanged.
  updateMeta: (sid, fn) =>
    shootWrite(sid, [`shoots/${sid}.json`], () => storage.updateJSON(`shoots/${sid}.json`, (m) => {
      const out = fn(m);
      if (out === false) return storage.UNCHANGED;
      return { ...m, updatedAt: new Date().toISOString(), shots: (m.shots || []).map(({ id, lookId, backdrop, outfit, take }) => ({ id, lookId, backdrop, outfit, take })) };
    })).catch((err) => { if (err.status === 410) return null; throw err; }),
  getShot: (sid, shotId) => storage.getJSON(`shots/${sid}/${shotId}.json`),
  saveShot: (sid, shot) => shootWrite(sid, [`shots/${sid}/${shot.id}.json`], () => storage.putJSON(`shots/${sid}/${shot.id}.json`, { ...shot, updatedAt: new Date().toISOString() })),

  // Rendering a frame is claimed atomically, so two server instances polling
  // the same shoot can't both render it. The winner's claim token is stored on
  // the frame, and every later write by that worker must present it
  // (writeShot), so a worker that lost its claim (timed out and retried) can't
  // overwrite the newer attempt.
  //
  // claimShot: pending -> rendering. True only for the one caller that won.
  async claimShot(sid, shotId, claim, startedAt) {
    const key = `shots/${sid}/${shotId}.json`;
    const doc = { id: shotId, status: "rendering", file: null, error: null, startedAt, claim, updatedAt: startedAt };
    // No record yet (a frame that has never been attempted): create-if-absent.
    if (await shootCancelled(sid)) return false;
    if (await shootWrite(sid, [key], () => storage.createJSON(key, doc)).catch((err) => { if (err.status === 410) return false; throw err; })) return true;
    let won = false;
    await storage.updateJSON(key, (d) => {
      won = d.status === "pending";
      // (A frame queued again after a dead worker keeps that mark: lib/pipeline.js.)
      return won ? (d.requeued ? { ...doc, requeued: true } : doc) : storage.UNCHANGED;
    });
    if (await shootCancelled(sid)) { await storage.del(key); return false; }
    return won;
  },
  // Writes fields to a frame only while `claim` still owns it. Returns false
  // if the claim was lost (or the frame was cleared).
  async writeShot(sid, shotId, claim, fields) {
    if (await shootCancelled(sid)) return false;
    let owned = false;
    await storage.updateJSON(`shots/${sid}/${shotId}.json`, (d) => {
      owned = d.claim === claim;
      return owned ? { ...d, ...fields, id: shotId, claim, updatedAt: new Date().toISOString() } : storage.UNCHANGED;
    });
    if (await shootCancelled(sid)) { await storage.del(`shots/${sid}/${shotId}.json`); return false; }
    return owned;
  },
  // Conditional update: fn gets the stored frame and returns true to save
  // its changes. Returns whether it saved.
  async updateShot(sid, shotId, fn) {
    if (await shootCancelled(sid)) return false;
    let saved = false;
    await storage.updateJSON(`shots/${sid}/${shotId}.json`, (d) => {
      saved = fn(d) === true;
      return saved ? { ...d, updatedAt: new Date().toISOString() } : storage.UNCHANGED;
    });
    if (await shootCancelled(sid)) { await storage.del(`shots/${sid}/${shotId}.json`); return false; }
    return saved;
  },
  async clearShots(sid) {
    await storage.del(await storage.list(`shots/${sid}/`));
  },
  async create(meta) {
    await this.saveMeta(meta);
    try {
      await shootWrite(meta.id, [`idx/${meta.userId}/${meta.id}`], () => storage.putJSON(`idx/${meta.userId}/${meta.id}`, { createdAt: meta.createdAt }), meta.userId);
      await catalogShoot(meta);
    } catch (err) {
      // Creation has not consumed any allowance. A failed secondary index
      // write must not leave an invisible draft in the account's history.
      await this.remove(meta).catch((cleanup) => console.error("[shoot-catalog] create cleanup", meta.id, cleanup.message));
      throw err;
    }
    return meta;
  },
  async forUser(uid) {
    const keys = await storage.list(`idx/${uid}/`);
    const metas = await mapLimit(keys, 8, (k) => storage.getJSON(`shoots/${k.split("/").pop()}.json`));
    return metas.filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },
  async remove(meta) {
    await this.cancel(meta.id);
    await purgeShootPhotos(meta.id, meta.userId);
    const media = await storage.list(`media/${meta.id}/`);
    const shots = await storage.list(`shots/${meta.id}/`);
    const jobs = await storage.list(`jobs/shoots/${meta.id}/`);
    await storage.del([...media, ...shots, ...jobs, `shoots/${meta.id}.json`, `idx/${meta.userId}/${meta.id}`, `claims/develop/${meta.id}.json`]);
    await uncatalogShoot(meta).catch((err) => console.warn("[shoot-catalog] remove", meta.id, err.message));
  },
};

export async function saveMedia(sid, buffer, ext = "jpg") {
  const file = `${sid}/${crypto.randomBytes(12).toString("base64url")}.${ext}`;
  await shootWrite(sid, [`media/${file}`], () => storage.putFile(`media/${file}`, buffer, ext === "svg" ? "image/svg+xml" : ext === "png" ? "image/png" : "image/jpeg"));
  return file;
}

export const readMedia = (file) => storage.getFile(`media/${file}`);
export const writeMedia = (file, buffer) => shootWrite(file.split("/")[0], [`media/${file}`], () => storage.putFile(`media/${file}`, buffer, file.endsWith(".png") ? "image/png" : "image/jpeg"));
export async function deleteMedia(file, listed = undefined) {
  await purgePhoto(`media/${file}`);
  await storage.del(`media/${file}`);
  // Its cached square and sizes (server.js /media: <name>-sq.jpg, -li.jpg,
  // -banner.jpg, -sig.png) go with it.
  const stem = `media/${file.replace(/\.\w+$/, "")}-`;
  const copies = (listed || (await storage.list(`media/${file.split("/")[0]}/`).catch(() => []))).filter((k) => k.startsWith(stem) && /^(sq|li|banner)\.jpg$|^sig\.png$/.test(k.slice(stem.length)));
  for (const key of copies) {
    await purgePhoto(key);
    await storage.del(key);
  }
}
// A shoot's uploaded selfies go (with their photo-check entries), keeping its
// headshots: a takeover's earlier holder's photos (server.js purgeForTakeover).
// `only`: just these files (the ones there at the takeover). `whenFinished`:
// only a shoot marked for it (dropSelfies, the files to drop) once it has
// developed; one still developing, or failed and waiting for a retry, needs
// them for its frames.
export async function dropSelfies(sid, { whenFinished = false, only = null } = {}) {
  // Finished: developed with no frame left to retry (failed frames get free
  // retries, rendered from these selfies), or out of retries.
  if (whenFinished && !(await shootFinished(sid))) return 0;
  let files = [];
  let owner = null;
  let none = false;
  await shoots.updateMeta(sid, (m) => {
    files = [];
    if (whenFinished && (!m.dropSelfies || !["done", "error"].includes(m.status))) return false;
    const mine = new Set(whenFinished ? (Array.isArray(m.dropSelfies) ? m.dropSelfies : (m.selfies || []).map((s) => s.file)) : only || (m.selfies || []).map((s) => s.file));
    files = (m.selfies || []).map((s) => s.file).filter((f) => mine.has(f));
    if (!files.length && !m.dropSelfies) return false;
    m.selfies = (m.selfies || []).filter((s) => !mine.has(s.file));
    // The photo check refers to selfies by position, and describes the person.
    if (m.check?.photos) m.check.photos = [];
    if (m.check?.subject) delete m.check.subject;
    // With none of its selfies left, the check (and its score) was of someone else's photos.
    if (!m.selfies.length) m.check = null;
    owner = m.userId;
    none = !m.selfies.length;
    delete m.dropSelfies;
  });
  // Extra looks bought for this shoot can't be developed without selfies:
  // they become a shoot on the account instead (4 looks, more than they were).
  if (files.length && none && owner) {
    let moved = 0;
    await users.update(owner, (u) => {
      moved = u.extraLooks?.[sid] || 0;
      if (!moved) return storage.UNCHANGED;
      delete u.extraLooks[sid];
      u.credits = (u.credits || 0) + 1;
      // Marked on the payments that bought them, so a refund takes the shoot
      // back (lib/billing.js reconcileRefund) and a won dispute returns it.
      // (Only the newest purchases whose looks are still unused: those
      // already developed aren't part of it.)
      let left = moved;
      for (const p of [...(u.purchases || [])].reverse()) {
        if (left <= 0) break;
        if (p.refunded || p.shootId !== sid || !p.looks) continue;
        p.looksAsShoot = true;
        left -= p.looks;
      }
    }).catch((err) => console.error("[selfies] extra looks", sid, err.message));
    if (moved) console.log(`[selfies] ${sid}: ${moved} extra look(s) without selfies became 1 shoot for ${owner}`);
  }
  // The shoot's folder is listed once for the cached copies of all of them.
  const listed = files.length ? await storage.list(`media/${sid}/`).catch(() => null) : null;
  for (const file of files) await deleteMedia(file, listed).catch((err) => console.error("[selfies] delete", file, err.message));
  return files.length;
}
export async function shootFinished(sid) {
  const full = await shoots.get(sid);
  if (!full || !["done", "error"].includes(full.status)) return false;
  const retryable = (full.shots || []).some((s) => s.status === "error" || s.status === "pending");
  return !retryable || (full.resumes || 0) >= MAX_RESUMES;
}
