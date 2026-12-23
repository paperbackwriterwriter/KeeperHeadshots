// Outgoing email from hello@keeperheadshots.com. Used by the contact form and
// account emails. With RESEND_API_KEY set, mail goes through Resend's API
// (domain verified in Resend, DKIM on the domain); otherwise through SMTP
// (ImprovMX) with SMTP_PASS. Incoming mail to hello@ is unaffected either way:
// ImprovMX still receives and forwards it.

import nodemailer from "nodemailer";
import { usd, FROM_PRICE, KEEP_ONE_PRICE, KEEP_ALL_PRICE } from "../public/js/shared/catalog.js";

export const SMTP_USER = process.env.SMTP_USER || "hello@keeperheadshots.com";
export const MAIL_FROM = process.env.MAIL_FROM || SMTP_USER;
const RESEND_URL = `${process.env.RESEND_BASE_URL || "https://api.resend.com"}/emails`;
const useResend = () => !!process.env.RESEND_API_KEY;
export const mailEnabled = () => useResend() || !!process.env.SMTP_PASS;

let transport;
const mailer = () =>
  (transport ??= nodemailer.createTransport({
    host: process.env.SMTP_HOST || "smtp.improvmx.com",
    port: Number(process.env.SMTP_PORT || 587),
    secure: Number(process.env.SMTP_PORT || 587) === 465,
    auth: { user: SMTP_USER, pass: process.env.SMTP_PASS },
    // A stalled mail server must not hold a request open for minutes.
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  }));

// Addresses come in as "a@b.com" or { name, address }.
// The display name is quoted (RFC 5322), so a name with a comma or "@" in it
// can't be read as more addresses.
const addr = (a) => (typeof a === "string" ? a : a.name ? `"${a.name.replace(/["\\<>\r\n]/g, "").trim()}" <${a.address}>` : a.address);

// A failed send carries `refused: true` when the provider definitely didn't
// take the message (it answered with an error, or was never reached). Without
// it (our 15 s abort, an answer cut off) the message may have gone out, so
// callers that would send it again later (reminders, offers) don't.
const NOT_REACHED = /^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT)$/;
async function sendResend(message) {
  const res = await fetch(RESEND_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      from: addr(message.from),
      to: [].concat(message.to).map(addr),
      subject: message.subject,
      text: message.text,
      ...(message.html ? { html: message.html } : {}),
      ...(message.replyTo ? { reply_to: addr(message.replyTo) } : {}),
      ...(message.headers ? { headers: message.headers } : {}),
    }),
    signal: AbortSignal.timeout(15000),
  }).catch((err) => {
    if (NOT_REACHED.test(err.cause?.code || err.code || "")) err.refused = true;
    throw err;
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`Resend ${res.status}: ${data.message || data.name || "send failed"}`), { status: res.status, refused: true });
  return { messageId: data.id, accepted: [].concat(message.to), rejected: [], response: `resend ${res.status} id=${data.id}` };
}

// Logs the provider's reply (Resend id, or SMTP "250 Ok: queued as …") with a
// masked recipient, so any message can be traced in the provider's logs.
const mask = (a) => String(a?.address || a).replace(/^(.)[^@]*(@.*)$/, "$1***$2");
export async function sendMail(message) {
  const info = useResend()
    ? await sendResend(message)
    : await mailer().sendMail(message).catch((err) => {
        // The server answered with an error, or the connection never opened.
        if (err.responseCode || err.command === "CONN") err.refused = true;
        throw err;
      });
  console.log("[mail]", `via=${useResend() ? "resend" : "smtp"}`, `to=${[].concat(message.to).map(mask).join(",")}`, `subject="${String(message.subject).replace(/^\d{6}(?= )/, "******")}"`, `accepted=${info.accepted?.length || 0}`, `rejected=${info.rejected?.length || 0}`, `id=${info.messageId}`, `response="${info.response}"`);
  return info;
}

const escape = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// "Confirm your email" message. Table layout and inline styles so it renders
// the same in Gmail, Outlook and Apple Mail.
// Both account emails share one branded layout: heading, a paragraph, one
// button, the raw link as a fallback, and a closing note.
// The postal address marketing law (CAN-SPAM) requires on reminder and
// offer emails: every email that carries an unsubscribe link shows it.
export const POSTAL_ADDRESS = "Keeper Headshots LLC, 7006 Peckham Street, Johnston, IA 50131";

function brandedEmail({ title, preheader, intro, button, link, note, unsubscribe }) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${escape(title)}</title></head>
<body style="margin:0;padding:0;background:#f5f1ea;">
<div style="display:none;max-height:0;overflow:hidden;">${escape(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f1ea;padding:32px 16px;">
  <tr><td align="center">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:16px;border:1px solid #e4dccd;">
      <tr><td style="padding:32px 36px 8px;font-family:Georgia,'Times New Roman',serif;">
        <span style="display:inline-block;border:2px solid #b8893b;padding:2px 8px;font-size:20px;font-weight:700;color:#14213d;">K</span>
        <span style="font-size:20px;font-weight:700;color:#14213d;vertical-align:middle;margin-left:8px;">Keeper</span>
        <span style="font-family:Arial,Helvetica,sans-serif;font-size:11px;font-weight:700;letter-spacing:3px;color:#8c6a2c;vertical-align:middle;margin-left:4px;">HEADSHOTS</span>
      </td></tr>
      <tr><td style="padding:16px 36px 0;font-family:Georgia,'Times New Roman',serif;font-size:28px;line-height:1.2;color:#14213d;overflow-wrap:anywhere;word-break:break-word;">${escape(title)}</td></tr>
      <tr><td style="padding:14px 36px 0;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.55;color:#3a4152;overflow-wrap:anywhere;word-break:break-word;">
        ${intro}
      </td></tr>
      <tr><td style="padding:28px 36px 8px;">
        <table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="border-radius:999px;background:#7a2e2e;">
          <a href="${escape(link)}" style="display:inline-block;padding:15px 30px;font-family:Arial,Helvetica,sans-serif;font-size:16px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:999px;">${escape(button)}</a>
        </td></tr></table>
      </td></tr>
      <tr><td style="padding:18px 36px 0;font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.55;color:#6b665b;">
        Button not working? Copy this link into your browser:<br><a href="${escape(link)}" style="color:#7a2e2e;word-break:break-all;">${escape(link)}</a>
      </td></tr>
      <tr><td style="padding:22px 36px 32px;font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.55;color:#6b665b;overflow-wrap:anywhere;word-break:break-word;">
        ${escape(note)}
      </td></tr>
    </table>
    ${unsubscribe ? `<p style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#8a8474;margin:18px 0 0;">You're getting this because you have a Keeper Headshots account. <a href="${escape(unsubscribe)}" style="color:#8a8474;">Stop these emails</a></p>` : ""}
    <p style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#8a8474;margin:18px 0 0;">Keeper Headshots &middot; <a href="https://keeperheadshots.com" style="color:#8a8474;">keeperheadshots.com</a>${unsubscribe ? `<br>${escape(POSTAL_ADDRESS)}` : ""}</p>
  </td></tr>
</table>
</body></html>`;
}

const firstName = (name) => String(name || "").trim().split(/\s+/)[0] || "there";
const plainText = (lines) => [...lines, "", "Keeper Headshots", "https://keeperheadshots.com"].join("\n");

export function verificationEmail({ name, link, code }) {
  const first = firstName(name);
  const note = "The code and link work for 3 days. If you didn't create a Keeper Headshots account, ignore this email and nothing will happen.";
  const spaced = code ? `${code.slice(0, 3)} ${code.slice(3)}` : "";
  return {
    subject: code ? `${code} is your Keeper Headshots code` : "Confirm your email for Keeper Headshots",
    text: plainText([`Hi ${first},`, "", ...(code ? [`Your code is ${spaced}. Enter it on your Account page at Keeper Headshots to confirm your email address.`, "", "Or confirm with this link:"] : ["Please confirm your email address for your Keeper Headshots account:"]), "", link, "", note]),
    html: brandedEmail({
      title: "Confirm your email",
      preheader: code ? `Your code is ${spaced}. Enter it to confirm your email address.` : "One click to confirm your email address.",
      intro: code
        ? `Hi ${escape(first)}, thanks for signing up. Enter this code on your Account page at Keeper Headshots to confirm this is your email address:<div style="margin:18px 0 4px;font-family:'Courier New',monospace;font-size:34px;font-weight:700;letter-spacing:6px;color:#14213d;">${escape(spaced)}</div>Or confirm with the button below.`
        : `Hi ${escape(first)}, thanks for signing up. Click the button below to confirm this is your email address.`,
      button: "Confirm my email",
      link,
      note,
    }),
  };
}

// Changing the account's email (owner, 9 Dec): a 6-digit code to the new
// address, entered on the Account page.
export function emailChangeCodeEmail({ name, code, link }) {
  const first = firstName(name);
  const spaced = `${code.slice(0, 3)} ${code.slice(3)}`;
  const note = "The code works for 24 hours. If you didn't ask to use this address for Keeper Headshots, ignore this email and nothing will change.";
  return {
    subject: `${code} is your code to change your Keeper Headshots email`,
    text: plainText([`Hi ${first},`, "", `Your code is ${spaced}. Enter it on your Account page at Keeper Headshots to make this your account's email address:`, "", link, "", note]),
    html: brandedEmail({
      title: "Confirm your new email",
      preheader: `Your code is ${spaced}. Enter it to change your Keeper Headshots email.`,
      intro: `Hi ${escape(first)}, enter this code on your Account page at Keeper Headshots to make this your account's email address:<div style="margin:18px 0 4px;font-family:'Courier New',monospace;font-size:34px;font-weight:700;letter-spacing:6px;color:#14213d;">${escape(spaced)}</div>`,
      button: "Open my account",
      link,
      note,
    }),
  };
}
// …and a note to the old address once it's changed.
export function emailChangedEmail({ name, newEmail, link }) {
  const first = firstName(name);
  const note = "If you didn't make this change, reply to this email or write to hello@keeperheadshots.com and we'll help straight away.";
  return {
    subject: "Your Keeper Headshots email was changed",
    text: plainText([`Hi ${first},`, "", `The email address for your Keeper Headshots account was changed to ${newEmail}. From now on, sign in with that address. Our emails go there too.`, "", link, "", note]),
    html: brandedEmail({
      title: "Your email was changed",
      preheader: "Your Keeper Headshots account now uses a new email address.",
      intro: `Hi ${escape(first)}, the email address for your Keeper Headshots account was changed to <b style="overflow-wrap:anywhere;">${escape(newEmail)}</b>. From now on, sign in with that address. Our emails go there too.`,
      button: "Open my account",
      link,
      note,
    }),
  };
}

// (first: the account has no password yet, e.g. it was made with Google.)
export function passwordResetEmail({ name, link, first: firstPassword = false, google = true }) {
  const first = firstName(name);
  if (firstPassword && !google) {
    // No password and no Google (e.g. the inbox's owner answered "No" to who
    // made the account): this sets the account's only way to sign in.
    const note = "The link works for 1 hour and only once. If you didn't ask for this, ignore this email.";
    return {
      subject: "Set a password for Keeper Headshots",
      text: plainText([`Hi ${first},`, "", "Someone (hopefully you) asked to set a password for your Keeper Headshots account. Choose one here:", "", link, "", note]),
      html: brandedEmail({
        title: "Set a password",
        preheader: "Choose a password for your Keeper Headshots account.",
        intro: `Hi ${escape(first)}, we got a request to set a password for your Keeper Headshots account. Click the button below to choose one.`,
        button: "Choose a password",
        link,
        note,
      }),
    };
  }
  if (firstPassword) {
    const note = "The link works for 1 hour and only once. If you didn't ask for this, ignore this email: you can keep signing in with Google as before.";
    return {
      subject: "Set a password for Keeper Headshots",
      text: plainText([`Hi ${first},`, "", "Someone (hopefully you) asked to set a password for your Keeper Headshots account, so you can sign in without Google too. Choose one here:", "", link, "", note]),
      html: brandedEmail({
        title: "Set a password",
        preheader: "Choose a password for your Keeper Headshots account.",
        intro: `Hi ${escape(first)}, we got a request to set a password for your Keeper Headshots account, so you can sign in without Google too. Click the button below to choose one.`,
        button: "Choose a password",
        link,
        note,
      }),
    };
  }
  const note = "The link works for 1 hour and only once. If you didn't ask to reset your password, ignore this email: your password stays the same.";
  return {
    subject: "Reset your Keeper Headshots password",
    text: plainText([`Hi ${first},`, "", "Someone (hopefully you) asked to reset the password for your Keeper Headshots account. Choose a new password here:", "", link, "", note]),
    html: brandedEmail({
      title: "Reset your password",
      preheader: "Choose a new password for your Keeper Headshots account.",
      intro: `Hi ${escape(first)}, we got a request to reset the password for your Keeper Headshots account. Click the button below to choose a new one.`,
      button: "Choose a new password",
      link,
      note,
    }),
  };
}

// A team admin invites a colleague (lib/teams.js). `looks` are display names.
// The admin's name and team name go out from our address, so one that reads
// like a web address ("keeper-pay.xyz") is left out rather than sent.
// (Also the rule for account, team and showcase names: server.js,
// lib/teams.js, lib/showcase.js. Initials like "J.R. Smith" pass; "word.word"
// doesn't, in any script, with any of the dots browsers read as one, and
// neither does a numeric address like 192.0.2.7.)
const ADDRESS_RE = /(?:^|[^\p{L}\p{N}_-])[\p{L}\p{N}_-]+\.\p{L}{2,}(?![\p{L}\p{N}])|\d{1,3}(?:\.\d{1,3}){3}/iu;
// One plain mailbox: name@domain.tld, at most 254 characters, without the
// display-name or list syntax ("Name <a@b.c>", "a@b.c,x") that would make one
// inbox count as many, or put text of the sender's choosing in a To: header.
// (Length first: the pattern's time grows with the square of the input.)
export const isEmailAddress = (s) => typeof s === "string" && s.trim().length <= 254 && !/[<>()[\]\\,;:"\u0000-\u001f\u007f]/.test(s.trim()) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());
export const ADDRESS_LIKE = { test: (s) => ADDRESS_RE.test(String(s).normalize("NFKC").replace(/[\u3002\uff0e\uff61]/g, ".").replace(/[\p{Default_Ignorable_Code_Point}\p{M}]/gu, "")) };
// (to: the invited address, to sign in with; until: when the invitation
// lapses, as a date. Owner, 11 Dec: say each once, plainly.)
export function teamInviteEmail({ ownerName, teamName, link, looks, to = null, until = null }) {
  const named = String(ownerName || "").trim();
  const who = named && !ADDRESS_LIKE.test(named.normalize("NFKC")) ? named : "Your team admin";
  const team = teamName && !ADDRESS_LIKE.test(String(teamName).normalize("NFKC")) ? String(teamName) : null;
  const lookText = looks.length === 1 ? looks[0] : `${looks.slice(0, -1).join(", ")} and ${looks[looks.length - 1]}`;
  const lookWord = looks.length === 1 ? "look" : "looks";
  const day = until ? new Date(until).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/Chicago" }) : null;
  const note = `${to ? `Sign in with this address (${to}) to accept. ` : ""}You'll need a few recent photos of just you; your photos stay private, and ${who === "Your team admin" ? "they see" : `${firstName(who)} sees`} the headshot you choose (or our pick of your best until you do). ${day ? `The invitation works until ${day}.` : "The invitation works for 90 days."} If you weren't expecting this, you can ignore it.`;
  return {
    subject: `${who} invited you to get your ${team || "team"} headshot`,
    text: plainText([`Hi,`, "", `${who} is getting professional headshots for ${team || "the team"} with Keeper Headshots, and invited you. Your shoot is paid for and set to the team's ${lookWord} (${lookText}), so everyone matches.`, "", "Start here:", "", link, "", note]),
    html: brandedEmail({
      title: `Your ${team || "team"} headshot`,
      preheader: `${who} invited you to a team headshot shoot. It's already paid for.`,
      intro: `${escape(who)} is getting professional headshots for ${team ? `<b>${escape(team)}</b>` : "the team"} and invited you. Your shoot is paid for and set to the team's ${lookWord} (${escape(lookText)}), so everyone matches. Upload a few selfies and your headshots are ready in minutes.`,
      button: "Start my headshot",
      link,
      note,
    }),
  };
}

// A team admin's nudge to someone who joined but hasn't finished (owner, 11
// Dec): "joined" (no photos yet), "uploading" (some photos), "checked"
// (photos checked, not developed).
export function teamReminderEmail({ ownerName, teamName, link, stage, unsubscribe = null }) {
  const named = String(ownerName || "").trim();
  const who = named && !ADDRESS_LIKE.test(named.normalize("NFKC")) ? named : "Your team admin";
  const team = teamName && !ADDRESS_LIKE.test(String(teamName).normalize("NFKC")) ? String(teamName) : null;
  const next =
    stage === "checked"
      ? "Your photos are checked. One step left: press Develop, and your headshots are ready in about 15 minutes."
      : stage === "uploading"
        ? "You've started. Add the rest of your photos, run the photo check, then develop: your headshots are ready in about 15 minutes."
        : "Upload a few recent photos of just you, run the photo check, then develop: your headshots are ready in about 15 minutes.";
  const note = `Your shoot is already paid for. Sign in with the address this email was sent to. ${who === "Your team admin" ? "They see" : `${firstName(who)} sees`} the headshot you choose (or our pick of your best until you do).`;
  return {
    subject: `A reminder from ${who}: your ${team || "team"} headshot`,
    text: plainText([`Hi,`, "", `${who} sent a reminder about your ${team || "team"} headshot. ${next}`, "", link, "", note, ...(unsubscribe ? ["", `Don't want reminders like this? Turn them off: ${unsubscribe}`, POSTAL_ADDRESS] : [])]),
    html: brandedEmail({
      title: `Your ${team || "team"} headshot`,
      preheader: `${who} sent a reminder about your team headshot.`,
      intro: `${escape(who)} sent a reminder about your ${team ? `<b>${escape(team)}</b>` : "team"} headshot. ${escape(next)}`,
      button: stage === "checked" ? "Develop my headshots" : "Continue my headshot",
      link,
      note,
      unsubscribe,
    }),
  };
}

// One-time nudges (lib/reminders.js). "develop": photos checked, nothing
// developed (with `needsPackage`, nothing to develop with yet). "buy": free
// shoot done, nothing bought.
// (team: a team shoot, whose looks the team admin already chose.)
export function reminderEmail({ kind, name, link, pricing, unsubscribe, pkg, preview = false, needsPackage = false, team = false }) {
  const first = firstName(name);
  const stop = `Don't want reminders like this? Turn them off: ${unsubscribe}\n${POSTAL_ADDRESS}`;
  // Photos checked, but no shoot to develop them with yet: choose a package.
  if (kind === "develop" && needsPackage) {
    const note = "Every package is a one-time payment, and your first one is covered by our money-back guarantee. This is the only reminder we'll send about this shoot.";
    return {
      subject: "Your photos passed the check. Choose a package to develop them",
      text: plainText([`Hi ${first},`, "", "Your photos are checked and saved in your account. Choose a package, pick your looks, and your headshots will be developed in a few minutes. Each shoot has up to 4 looks and 8 headshots.", "", pricing, "", "Your photos:", link, "", note, "", stop]),
      html: brandedEmail({
        title: "Choose a package for your headshots",
        preheader: "Your photos are checked. Choose a package and develop them.",
        intro: `Hi ${escape(first)}, your photos passed the check and are saved in your account. Choose a package, pick your backdrops and outfits, and your headshots will be developed in a few minutes: up to <b>4 looks and 8 headshots</b> in every shoot, each one checked for likeness before you see it.`,
        button: "Choose a package",
        link: pricing,
        note,
        unsubscribe,
      }),
    };
  }
  if (kind === "develop") {
    // (A team admin can also send a reminder from the team page: G1223-1.)
    const note = team ? "This is the only automatic reminder we'll send about this shoot; your team admin may also remind you." : "This is the only reminder we'll send about this shoot.";
    return {
      subject: "Your photos passed the check. Ready to develop?",
      text: plainText([`Hi ${first},`, "", team ? "Your photos are checked and ready, and your team's looks are already chosen. Develop your headshots in a few minutes:" : "Your photos are checked and ready. Pick your looks and your headshots will be developed in a few minutes:", "", link, "", note, "", stop]),
      html: brandedEmail({
        title: "Your headshots are one step away",
        preheader: team ? "Your photos are checked. Your team's looks are ready to develop." : "Your photos are checked. Pick your looks and develop.",
        intro: team
          ? `Hi ${escape(first)}, your photos passed the check and your team's looks are already chosen and paid for. Develop your headshots and they'll be ready in a few minutes, each one checked for likeness before you see it.`
          : `Hi ${escape(first)}, your photos passed the check and are ready to go. Pick your backdrops and outfits, and your headshots will be developed in a few minutes, each one checked for likeness before you see it.`,
        button: team ? "Develop my headshots" : "Choose my looks",
        link,
        note,
        unsubscribe,
      }),
    };
  }
  if (kind === "start") {
    const note = "This is the only reminder we'll send about it. Questions? Just reply to this email.";
    return {
      subject: "Your headshot shoot is ready when you are",
      text: plainText([`Hi ${first},`, "", "Thanks for your purchase. Your shoot is paid for and waiting. Upload a few recent photos of yourself, pick your looks, and your headshots will be ready in a few minutes:", "", link, "", note, "", stop]),
      html: brandedEmail({
        title: "Your shoot is waiting",
        preheader: "Your shoot is paid for. Upload a few photos and your headshots are ready in minutes.",
        intro: `Hi ${escape(first)}, thanks for your purchase. Your shoot is paid for and waiting. Upload a few recent photos of yourself, pick your backdrops and outfits, and your headshots will be ready in a few minutes, each one checked for likeness before you see it.`,
        button: "Start my shoot",
        link,
        note,
        unsubscribe,
      }),
    };
  }
  if (kind === "review") {
    const note = "It takes about a minute. This is the only time we'll ask.";
    return {
      subject: "How did your headshots turn out?",
      text: plainText([`Hi ${first},`, "", "Thank you for choosing Keeper Headshots. Would you rate us and say a few words about your headshots? Honest feedback helps other people decide, and helps us improve.", "", link, "", "If something wasn't right, just reply to this email and we'll help.", "", note, "", stop]),
      html: brandedEmail({
        title: "How did your headshots turn out?",
        preheader: "Rate Keeper Headshots and say a few words. It takes a minute.",
        intro: `Hi ${escape(first)}, thank you for choosing Keeper Headshots. Would you rate us and say a few words about your headshots? Honest feedback helps other people decide, and helps us improve. If something wasn't right, just reply to this email and we'll help.`,
        button: "Leave a review",
        link,
        note,
        unsubscribe,
      }),
    };
  }
  if (kind === "checkout" && pkg) {
    const note = "It's a one-time payment, and it's covered by our money-back guarantee. This is the only reminder we'll send about it.";
    const what = `${pkg.name} package (${pkg.shoots} shoots, ${usd(pkg.price)})`;
    return {
      subject: "Still deciding on your headshots?",
      text: plainText([`Hi ${first},`, "", `You started checking out the ${what} but didn't finish. Nothing was charged. If you'd still like it, you can pick up where you left off:`, "", link, "", "Questions first? Just reply to this email.", "", note, "", stop]),
      html: brandedEmail({
        title: "Your package is still here",
        preheader: `You didn't finish checking out the ${pkg.name} package. Nothing was charged.`,
        intro: `Hi ${escape(first)}, you started checking out the <b>${escape(what)}</b> but didn't finish, so nothing was charged. If you'd still like it, you can pick up where you left off. Questions first? Just reply to this email.`,
        button: "Finish checkout",
        link,
        note,
        unsubscribe,
      }),
    };
  }
  const note = preview
    ? "Every option is a one-time payment. Your first package is covered by our money-back guarantee; keeping preview headshots isn't, since you see them before you buy. This is the only reminder we'll send about it."
    : "Every package is a one-time payment, and your first one is covered by our money-back guarantee. This is the only reminder we'll send about it.";
  return {
    subject: preview ? `Keep your headshots from ${KEEP_ONE_PRICE}` : "Try a few more looks?",
    text: plainText(
      preview
        ? [`Hi ${first},`, "", `Thanks for trying Keeper Headshots. Your free preview is ready to keep: your favorite headshot in full resolution, in every size, for ${KEEP_ONE_PRICE}. Or keep all of them and add 2 more looks to the same shoot for ${KEEP_ALL_PRICE}.`, "", "Keep your headshots:", link, "", `Want more shoots? Packages from ${FROM_PRICE} include it too:`, pricing, "", note, "", stop]
        : [`Hi ${first},`, "", "Thanks for trying Keeper Headshots. Want more looks? A paid shoot has up to 4 backdrop-and-outfit looks and 8 headshots:", "", pricing, "", "Your free shoot is still here:", link, "", note, "", stop],
    ),
    html: brandedEmail({
      title: preview ? "Keep your headshots" : "Try a few more looks",
      preheader: preview ? `Keep your favorite headshot for ${KEEP_ONE_PRICE}, or all of them plus 2 more looks for ${KEEP_ALL_PRICE}.` : "A paid shoot has up to 4 looks and 8 headshots.",
      intro: preview
        ? `Hi ${escape(first)}, thanks for trying Keeper Headshots. Your free preview is ready to keep: your favorite headshot in full resolution, in every size, for <b>${KEEP_ONE_PRICE}</b>. Or keep all of them and add 2 more looks to the same shoot for <b>${KEEP_ALL_PRICE}</b>. Packages with more shoots start at ${FROM_PRICE} and include it too.`
        : `Hi ${escape(first)}, thanks for trying Keeper Headshots. If you'd like more to choose from, a paid shoot has up to <b>4 looks and 8 headshots</b>: say, a studio portrait for LinkedIn and a warmer one for your website. Your free shoot stays in your account.`,
      button: preview ? "Keep your headshots" : "See packages",
      link: preview ? link : pricing,
      note,
      unsubscribe,
    }),
  };
}

// A one-time follow-up with a discount code, sent by the owner from the
// sales funnel page (lib/outreach.js). Personal in tone: replies go to the
// owner's inbox.
export function offerEmail({ name, code, discount, until, link, pricing, usedFree, preview, checked = false, unsubscribe }) {
  const first = firstName(name);
  const deal = `${discount ? `${discount} ` : ""}any package${until ? ` until ${until}` : ""}`;
  const what = preview
    ? "Every package includes your free preview's headshots in full resolution, and adds paid shoots with up to 4 looks and 8 headshots each."
    : usedFree
      ? "A paid shoot has up to 4 backdrop-and-outfit looks and 8 headshots, so you can try a few different styles."
      : checked
        ? "Your photos passed the check and are still saved in your account: choose a package, pick your looks and see your headshots in a few minutes. Each shoot has up to 4 looks and 8 headshots."
        : "Choose a package, upload a few selfies and see your headshots in a few minutes. Each shoot has up to 4 backdrop-and-outfit looks and 8 headshots.";
  const how = `Enter ${code} on the payment page, under "Add promotion code".`;
  return {
    subject: usedFree ? "How did your headshots turn out?" : "Your headshots are a few selfies away",
    text: plainText([
      `Hi ${first},`,
      "",
      usedFree ? "Thanks for trying Keeper Headshots. How did your headshots turn out? Just reply to this email: I read every message, and I'd love to hear what worked and what didn't." : "Thanks for signing up for Keeper Headshots. Is anything stopping you from trying it? Just reply to this email: I read every message.",
      "",
      `${usedFree ? "If you'd like more, use" : "Use"} code ${code} for ${deal}. ${what}`,
      how,
      "",
      usedFree ? "Your headshots:" : checked ? "Your photos:" : "Choose a package:",
      link,
      "",
      "Packages:",
      pricing,
      "",
      "Christian",
      "Keeper Headshots",
      "",
      `Don't want emails like this? Turn them off: ${unsubscribe}`,
      POSTAL_ADDRESS,
    ]),
    html: brandedEmail({
      title: usedFree ? "How did your headshots turn out?" : "Your headshots are a few selfies away",
      preheader: `Code ${code}: ${deal}.`,
      intro: `Hi ${escape(first)}, ${usedFree ? "thanks for trying Keeper Headshots. How did your headshots turn out? Just reply to this email: I read every message, and I'd love to hear what worked and what didn't." : "thanks for signing up for Keeper Headshots. Is anything stopping you from trying it? Just reply to this email: I read every message."}<br><br>${usedFree ? "If you'd like more, use" : "Use"} code <b>${escape(code)}</b> for <b>${escape(deal)}</b>. ${escape(what)} ${escape(how)}<br><br>Christian<br>Keeper Headshots`,
      button: usedFree ? "See your headshots" : checked ? "Back to your photos" : "Choose a package",
      link,
      note: `Every package is a one-time payment, and your first one is covered by our money-back guarantee.`,
      unsubscribe,
    }),
  };
}

// Sent once when a shoot has finished developing and grading, so people who
// left the page know to come back. An account email (it's about work they
// asked for), so it has no reminder unsubscribe link.
// `preview`: a free preview (watermarked until kept), which is looked at, not
// downloaded, until something is bought.
export function readyEmail({ name, shootName, count, link, graded = true, preview = false }) {
  const how = count === 1 ? (graded ? "checked for likeness and graded" : "checked for likeness") : graded ? "each checked for likeness and graded, with the best one picked out for you" : "each checked for likeness";
  const first = firstName(name);
  const n = `${count} headshot${count === 1 ? "" : "s"}`;
  const note = preview
    ? `Your preview stays in your account until you delete it. Keep your favorite for ${KEEP_ONE_PRICE}, or all of them plus 2 more looks for ${KEEP_ALL_PRICE}.`
    : "Your headshots stay in your account until you delete them. Happy with them? You can share one on our home page from the results page.";
  return {
    subject: "Your headshots are ready",
    text: plainText([`Hi ${first},`, "", `${shootName ? `Your shoot "${shootName}"` : "Your shoot"} is developed: ${n}, ${how}.`, "", link, "", note]),
    html: brandedEmail({
      title: "Your headshots are ready",
      preheader: graded ? `${n}, graded, with your best pick.` : preview ? `${n}, ready to see.` : `${n}, ready to download.`,
      intro: `Hi ${escape(first)}, your shoot ${shootName ? `<b>${escape(shootName)}</b> ` : ""}is developed: <b>${escape(n)}</b>, ${how}. ${preview ? "Have a look and see how you came out." : (count === 1 ? "Download it as a portrait, a square for LinkedIn, or both." : "Download them as portraits, squares for LinkedIn, or both.")}`,
      button: "See my headshots",
      link,
      note,
    }),
  };
}
