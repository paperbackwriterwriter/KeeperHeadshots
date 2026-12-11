import { html, icon, api, state, busy, spinner, toast } from "../core.js";
import { lookFor } from "../shared/catalog.js";
import { portraitDataURL } from "../shared/portrait.js";

// /join: the page a team invitation links to (/join/<token>; app.js moves the
// token out of the address before anything else loads). Shows who invited you
// and to which team; signing in (or up) with the invited address and
// accepting creates your paid team shoot.
const savedToken = () => {
  try {
    return sessionStorage.getItem("ahg-join") || state.joinToken || "";
  } catch {
    return state.joinToken || "";
  }
};
const forgetToken = () => {
  try {
    for (const k of ["ahg-join", "ahg-join-team", "ahg-join-auto"]) sessionStorage.removeItem(k);
  } catch {}
  state.joinToken = null;
};
// What the sign-up and sign-in pages say while someone is on their way to
// join (views/auth.js), and whether to accept by itself on the way back.
const remember = (k, v) => {
  try {
    sessionStorage.setItem(k, v);
  } catch {}
};
const recall = (k) => {
  try {
    return sessionStorage.getItem(k);
  } catch {
    return null;
  }
};
// The team's looks as small preview cards, as the member's studio shows them.
const lookCards = (looks) => html`<ol class="look-cards join-look-cards">${looks.map((l, i) => {
  const x = lookFor(l.backdrop, l.outfit);
  return html`<li class="look-card is-set"><img src="${portraitDataURL("look-" + l.backdrop + l.outfit, { backdrop: l.backdrop, outfit: l.outfit, skin: 2, hair: "short", hairTone: 1 })}" alt="" /><span class="look-text"><b>Look ${i + 1}</b><span>${x ? `${x.backdrop.name} · ${x.outfit.name}` : ""}</span></span></li>`;
})}</ol>`;

export async function renderJoin({ root, navigate }) {
  const token = savedToken();
  const shell = (body) => (root.innerHTML = html`<main id="main" class="container app-main view-enter"><div class="join-card">${body}</div></main>`.v);
  if (!token) {
    shell(html`<p class="eyebrow">${icon("users")} Team invitation</p><h1 class="display h-2">Open the link from your invitation email.</h1><p class="lede">This page needs the link your team admin sent you. If it doesn't work, ask them for a new one.</p><div class="btn-row"><a class="btn btn-flash btn-lg" href="/" data-link>Go to Keeper Headshots</a></div>`);
    return;
  }
  shell(html`<div style="display:flex;justify-content:center">${spinner()}</div>`);
  let inv;
  try {
    inv = await api(`/api/join/${encodeURIComponent(token)}`);
  } catch (err) {
    // A time-out or no connection says nothing about the invitation itself:
    // say we couldn't load it and offer to try again (the router re-runs this page).
    if (err.status >= 500 || err.status === 0) {
      shell(html`<p class="eyebrow">${icon("users")} Team invitation</p><h1 class="display h-2">We couldn't load this invitation.</h1><p class="lede">${err.message}</p><div class="btn-row"><button class="btn btn-flash btn-lg" type="button" id="joinRetry">${icon("refresh-cw")} Try again</button><a class="btn btn-ghost btn-lg" href="/" data-link>Go to Keeper Headshots</a></div>`);
      root.querySelector("#joinRetry").addEventListener("click", () => navigate(location.pathname + location.search, { replace: true }));
      return;
    }
    shell(html`<p class="eyebrow">${icon("users")} Team invitation</p><h1 class="display h-2">This invitation link no longer works.</h1><p class="lede">${err.message}</p>${state.user ? html`<div class="btn-row"><a class="btn btn-ghost btn-lg" href="/app" data-link>Go to my shoots</a></div>` : ""}`);
    return;
  }
  if (inv.mine) {
    forgetToken();
    return void navigate(`/app/shoot/${inv.mine}`, { replace: true });
  }

  const here = "/join";
  const me = state.user;
  const admin = inv.team.ownerName || "your team admin";
  const Admin = inv.team.ownerName || "Your team admin";
  // (Or the same inbox written differently: lib/teams.js inviteFor.)
  const sameEmail = me && (me.email.toLowerCase() === inv.email || inv.sameInbox);
  const intro = html`<p class="eyebrow">${icon("users")} Team invitation</p>
    <h1 class="display h-2">${Admin} invited you to get your ${inv.team.name} headshot.</h1>
    <p class="lede">Your shoot is already paid for and set to the team's looks, so everyone matches. Upload a few recent photos of just you, and your headshots are ready in minutes.</p>
    ${inv.team.lookIds?.length ? lookCards(inv.team.lookIds) : html`<div class="join-looks">${inv.team.looks.map((l) => html`<span class="chip">${l}</span>`)}</div>`}
    <p class="small muted">Your photos stay private. ${Admin} will see and can download the headshot you choose (or our pick of your best until you do).</p>`;
  const ended = (title, text, actions = "") => shell(html`<p class="eyebrow">${icon("users")} ${inv.team.name}</p><h1 class="display h-2">${title}</h1><p class="lede">${text}</p>${actions}`);

  // Already accepted. Signed out (a new device, say): sign in to open the
  // shoot (11 Dec: this used to say the link was dead).
  if (inv.status === "joined") {
    if (!me) {
      return void ended("You've already joined.", `Sign in with the account you joined with to open your ${inv.team.name} headshot shoot.`, html`<div class="btn-row"><a class="btn btn-flash btn-lg" href="/signin?next=${encodeURIComponent(here)}" data-link>Sign in ${icon("arrow-right")}</a></div>`);
    }
    return void ended("This invitation has already been accepted.", `It was accepted from another account. If that wasn't you, ask ${admin} for a new invitation.`, html`<div class="btn-row"><a class="btn btn-ghost btn-lg" href="/app" data-link>Go to my shoots</a></div>`);
  }
  if (inv.status !== "invited") return void ended("This invitation can't be used any more.", `Ask ${admin} for a new invitation.`);
  remember("ahg-join-team", inv.team.name);
  if (!me) {
    const q = `?next=${encodeURIComponent(here)}&email=${encodeURIComponent(inv.email)}`;
    shell(html`${intro}<p>Sent to <b>${inv.email}</b>. Use that address to continue.</p>
      <div class="btn-row"><a class="btn btn-flash btn-lg" href="/signup${q}" data-link>Create my account ${icon("arrow-right")}</a><a class="btn btn-ghost btn-lg" href="/signin${q}" data-link>I have an account</a></div>`);
    // Back here signed in with the invited address: accept straight away
    // (one step less; owner, 11 Dec).
    root.querySelectorAll(".btn-row a").forEach((a) => a.addEventListener("click", () => remember("ahg-join-auto", token)));
    return;
  }
  if (!sameEmail) {
    shell(html`${intro}<div class="banner banner-warn">${icon("info")}<div><b>This invitation is for a different email address.</b>It was sent to ${inv.email}. You're signed in as ${me.email}. Sign out, then sign in or create an account with the invited address.</div></div>
      <div class="btn-row"><button class="btn btn-flash btn-lg" id="switch" type="button">Sign out and continue</button></div>`);
    root.querySelector("#switch").addEventListener("click", async (e) => {
      busy(e.currentTarget, "Signing out…");
      await api("/api/auth/signout", { method: "POST" }).catch(() => {});
      location.reload(); // header and page both as signed out
    });
    return;
  }
  // The same inbox written differently, but this account can't accept it yet
  // (server.js GET /api/join confirmNeeded), so say so before offering to start.
  if (inv.confirmNeeded === "code") {
    shell(html`${intro}<div class="banner banner-warn">${icon("info")}<div><b>First confirm your email address.</b>This invitation was sent to ${inv.email}. To accept it as ${me.email}, enter the 6-digit code from our email on your Account page, then open this link again.</div></div>
      <div class="btn-row"><a class="btn btn-flash btn-lg" href="/app/account" data-link>Go to my Account page ${icon("arrow-right")}</a></div>`);
    return;
  }
  if (inv.confirmNeeded === "exact") {
    shell(html`${intro}<div class="banner banner-warn">${icon("info")}<div><b>Ask for an invitation to this address.</b>This invitation was sent to ${inv.email}. To accept it as ${me.email}, ask ${admin} to cancel it and invite ${me.email} instead, then open the new link.</div></div>`);
    return;
  }
  shell(html`${intro}<div class="btn-row"><button class="btn btn-flash btn-lg" id="accept">Start my headshot ${icon("arrow-right")}</button></div>`);
  const auto = recall("ahg-join-auto") === token;
  try {
    sessionStorage.removeItem("ahg-join-auto");
  } catch {}
  const accept = async (button) => {
    const restore = busy(button, "Setting up…");
    try {
      const r = await api(`/api/join/${encodeURIComponent(token)}`, { method: "POST" });
      state.user = r.user;
      forgetToken();
      toast(`Welcome to ${inv.team.name}. Add a few photos to start.`, "success");
      navigate(`/app/shoot/${r.shootId}`);
    } catch (err) {
      restore();
      toast(err.message, "error", 7000);
    }
  };
  root.querySelector("#accept").addEventListener("click", (e) => accept(e.currentTarget));
  if (auto) accept(root.querySelector("#accept"));
}
