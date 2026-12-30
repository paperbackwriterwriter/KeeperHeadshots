import { $, $$, html, raw, icon, api, state, toast, busy, media, squareMedia, sizeMedia } from "../core.js";
import { BACKDROPS, OUTFITS, MAX_LOOKS, PACKAGES } from "../shared/catalog.js";
import { downloadAll } from "./format.js";
import { portraitDataURL } from "../shared/portrait.js";
import { planBanner, confirmOnReturn, emailTypoBanner } from "./dashboard.js";

// /app/team: a team admin sets the team's look, invites colleagues by email
// (each invite uses one of their shoots) and collects each person's chosen
// headshot (their pick, or the retoucher's best: lib/teams.js teamStatus).
// Server side: lib/teams.js and the /api/team routes.

const STATUS = {
  invited: ["Invited", "badge badge-muted"],
  joined: ["Joined", "badge badge-info"],
  returned: ["Shoot returned", "badge badge-muted"],
  deleted: ["Shoot deleted", "badge badge-muted"],
  account_deleted: ["Account deleted", "badge badge-muted"],
  expired: ["Expired · shoot returned", "badge badge-muted"],
  withdrawn: ["Withdrawn · refund", "badge badge-muted"],
};
const shootLabel = (m) => {
  if (m.status !== "joined") return STATUS[m.status] || [m.status, "badge"];
  if (m.unpaid) return ["Unpaid since your refund", "badge badge-warn"];
  if (m.shootStatus === "done") return ["Headshots ready", "badge badge-success"];
  if (["generating", "reviewing"].includes(m.shootStatus)) return ["Developing", "badge badge-warn"];
  if (m.shootStatus === "checked" || m.shootStatus === "checking") return ["Photos checked · needs to develop", "badge badge-info"];
  return [m.selfies ? `Uploading (${m.selfies} photo${m.selfies === 1 ? "" : "s"})` : "Joined, no photos yet", "badge badge-info"];
};
// What a refund did to the team (lib/teams.js teamStatus): invitations it
// withdrew in the last 30 days, and joined seats it left unpaid until a new
// package settles them (lib/billing.js reconcileRefund).
const RECENT_MS = 30 * 24 * 60 * 60 * 1000;
const who = (list) => list.map((m) => (m.self ? "you" : m.name || m.email)).join(", ");
// A withdrawn invitation whose address was invited again (or joined) is old news.
// (The server marks it: the same inbox, however it's spelled, invited again
// afterwards, whatever became of that invitation; lib/teams.js teamStatus.)
const reinvited = (t, m) => m.status === "withdrawn" && !!m.reinvited;
const shownMembers = (t) => t.members.filter((m) => !reinvited(t, m));
function refundNote(t) {
  const withdrawn = t.members.filter((m) => m.status === "withdrawn" && !reinvited(t, m) && Date.now() - Date.parse(m.endedAt || 0) < RECENT_MS);
  // (The admin's own "Include me" seat is said separately, as "your own".)
  const unpaid = t.members.filter((m) => m.unpaid && !m.self);
  const ownUnpaid = t.members.some((m) => m.unpaid && m.self);
  if (!withdrawn.length && !unpaid.length && !ownUnpaid) return "";
  const one = (list) => list.length === 1;
  return html`<div class="banner banner-warn" id="refundNote">${icon("info")}<div><b>Your refund changed your team.</b>
    ${withdrawn.length ? html`${one(withdrawn) ? "The invitation" : `${withdrawn.length} invitations`} to ${who(withdrawn)} ${one(withdrawn) ? "was" : "were"} withdrawn: ${one(withdrawn) ? "its shoot" : "their shoots"} went toward the refund, and ${one(withdrawn) ? "the link no longer works" : "the links no longer work"}.` : ""}
    ${unpaid.length ? html`${who(unpaid)} ${one(unpaid) ? "has" : "have"} joined but can't develop ${one(unpaid) ? "their headshots" : "headshots"} now: the refund took back the ${one(unpaid) ? "shoot" : "shoots"} that paid for ${one(unpaid) ? "their seat" : "their seats"}. Buying a package pays for ${one(unpaid) ? "it" : "them"} again.` : ""}
    ${ownUnpaid ? "Your own team shoot can't be developed now either: buying a package pays for it again, or you can delete it." : ""}</div></div>`;
}
// The People list, most useful first (owner, 11 Dec): ready, in progress,
// waiting to accept, then ended.
const ENDED = ["returned", "deleted", "account_deleted", "expired", "withdrawn"];
const rank = (m) => (m.pick ? 0 : m.status === "joined" ? 1 : m.status === "invited" ? 2 : 3);
const ordered = (list) => list.map((m, i) => [m, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([m]) => m);
// A joined person who hasn't developed yet can be reminded (server.js
// /remind): no photos, some, or checked.
const remindable = (m) => m.status === "joined" && !m.self && !m.unpaid && ["draft", "checking", "checked", undefined, null].includes(m.shootStatus) && !m.pick;
const lookPreview = (l) => portraitDataURL("look-" + l.backdrop + l.outfit, { backdrop: l.backdrop, outfit: l.outfit, skin: 2, hair: "short", hairTone: 1 });
const lookLabel = (l) => `${BACKDROPS.find((b) => b.id === l.backdrop)?.name || l.backdrop} · ${OUTFITS.find((o) => o.id === l.outfit)?.name || l.outfit}`;

export async function renderTeamAdmin({ root, navigate }) {
  let data;
  let disposed = false;
  // Back from Stripe after buying from this page: confirm it here.
  const q = new URLSearchParams(location.search);
  const outcome = q.get("checkout");
  if (outcome) {
    navigate("/app/team", { replace: true, silent: true });
    if (outcome === "cancelled") toast("Checkout cancelled. You haven't been charged.", "info");
    else await confirmOnReturn(root, q.get("session_id"), () => !disposed);
  }
  const load = async () => {
    data = await api("/api/team");
    if (data.user) state.user = data.user; // a lapsed invitation may just have handed a shoot back
    return data;
  };
  // Something on screen, announced as loading, while the team loads (H1225-7).
  if (!disposed) root.innerHTML = html`<main id="main" class="container app-main"><div class="loading-page" aria-busy="true" aria-label="Loading your team"><p class="eyebrow">Team headshots</p><div class="skel" style="height:56px;width:min(520px,90%)"></div><div class="skel" style="height:320px;border-radius:18px"></div></div></main>`.v;
  try {
    await load();
  } catch (err) {
    // A time-out or no connection may pass: offer to load the page again.
    const retry = err.status >= 500 || err.status === 0;
    root.innerHTML = html`<main id="main" class="container app-main"><div class="banner banner-danger">${icon("circle-alert")}<div><b>Couldn't load your team.</b> ${err.message}</div>${retry ? html`<button class="btn btn-sm btn-ink" type="button" id="teamRetry">Try again</button>` : ""}</div></main>`.v;
    root.querySelector("#teamRetry")?.addEventListener("click", () => navigate(location.pathname + location.search, { replace: true }));
    return;
  }
  if (disposed) return;

  const u = state.user;
  // Read fresh: confirming the email on this page (the code box) or in another
  // tab unlocks it without a reload (app.js "ahg:user-changed").
  const lockedNow = () => (state.user?.demo ? "The demo account can't order for a team. Create an account to order for yours." : state.user?.plan?.needsEmail ? "email" : state.user && state.user.mailboxConfirmed === false ? html`Confirm your email address before setting up a team: enter the 6-digit code from our email on your <a class="link" href="/app/account" data-link>Account page</a>.` : "");
  // An unconfirmed email gets the banner with the 6-digit code box.
  const lockBanner = () => {
    const locked = lockedNow();
    // A likely mistyped address can't get the code: offer to fix it (owner, 25 Dec).
    // A likely mistyped address can't get our code, so don't ask for it: point
    // to the fix in the banner instead (owner, 30 Dec).
    const typo = locked ? emailTypoBanner() : "";
    if (typo) return html`${typo}<div class="banner banner-warn" data-team-typo-lock>${icon("info")}<div>Fix your email address first. We'll then send a code to the new address, and once it's confirmed you can set up your team.</div></div>`;
    return html`${locked === "email" ? planBanner("blocked") : locked ? html`<div class="banner banner-warn">${icon("info")}<div>${locked}</div></div>` : ""}`;
  };

  // Keyboard focus across repaints (H8-04): a control is found again by its id
  // or first data-* attribute; when it's gone, the page heading takes focus.
  const focusKey = () => {
    const a = document.activeElement;
    if (!a || a === document.body || !root.contains(a)) return null;
    // (data-link marks every in-app link, so links are found by their address.)
    const d = [...a.attributes].find((x) => x.name.startsWith("data-") && x.name !== "data-link");
    const href = a.tagName === "A" && a.getAttribute("href");
    return a.id ? `#${CSS.escape(a.id)}` : d ? `[${d.name}="${CSS.escape(d.value)}"]` : href ? `a[href="${CSS.escape(href)}"]` : null;
  };
  const focusHeading = () => {
    const h = root.querySelector("main h1");
    if (h) (h.setAttribute("tabindex", "-1"), h.focus({ preventScroll: true }));
  };
  // After a repaint started by the person (not the 30 s refresh): if focus
  // fell to the page, the heading takes it.
  const keepFocus = () => requestAnimationFrame(() => !disposed && (!document.activeElement || document.activeElement === document.body) && focusHeading());

  function paintSetup(team, quiet = false) {
    if (!quiet) keepFocus();
    let looks = team?.looks?.length ? team.looks.map((l) => ({ ...l })) : [{ backdrop: "glass-office", outfit: "navy-suit" }];
    // People who already joined keep the looks and team name their shoot was
    // made with (lib/teams.js accept copies them; the name is also in the
    // shoot's title): a change only reaches new joiners.
    const joined = (team?.members || []).filter((m) => m.status === "joined").length;
    // (In any order, as the server compares them: lib/teams.js lookSet.)
    const lookKey = (list) => JSON.stringify((list || []).map((l) => `${l.backdrop}/${l.outfit}`).sort());
    const looksChanged = () => !!team && lookKey(looks) !== lookKey(team.looks);
    // (Spaces as the server saves them: lib/teams.js saveTeam.)
    const nameChanged = () => !!team && $("#teamName").value.replace(/\s+/g, " ").trim() !== team.name;
    const kept = () => (looksChanged() && nameChanged() ? "look and team name" : looksChanged() ? "look" : nameChanged() ? "team name" : "");
    const keptNote = () => {
      const k = kept();
      $("#lookWarn").hidden = !k;
      $("#lookWarnText").innerHTML = html`<b>${joined === 1 ? "1 person has" : `${joined} people have`} already joined.</b> ${
        k === "look and team name"
          ? "They keep the look and team name they started with. Only people who join from now on get the new look and name."
          : k === "look"
            ? "They keep the look they started with. Only people who join from now on get the new look."
            : `They keep the team name ${joined === 1 ? "their shoot was" : "their shoots were"} set up with. Only people who join from now on get the new name.`
      }`.v;
    };
    root.innerHTML = html`<main id="main" class="container app-main view-enter team-admin">
      <div class="page-head"><div><p class="eyebrow">Team headshots</p><h1 class="display h-1" style="margin-top:8px">${team ? "Team settings" : "Set up your team"}</h1>
      <p class="lede" style="margin-top:12px">Choose the looks everyone gets, so your team page matches. Then invite people by email: each invite uses one of your shoots, and each person uploads their own selfies.</p></div></div>
      ${lockBanner()}
      <form class="panel team-form" id="teamForm" novalidate>
        <div class="field"><label for="teamName">Team name</label><input class="input" id="teamName" name="name" maxlength="60" required value="${team?.name || ""}" placeholder="Acme Inc." aria-describedby="teamNameErr" /><span class="field-hint">Shown in the invitation email.</span><span class="field-error" id="teamNameErr" role="alert" hidden></span></div>
        <fieldset class="field"><legend>Team look${MAX_LOOKS > 1 ? html` <span class="muted">(up to ${MAX_LOOKS}; each person gets 2 headshots per look)</span>` : ""}</legend>
          <ol class="team-looks" id="looks"></ol>
          <button type="button" class="btn btn-ghost btn-sm" id="addLook">${icon("plus")} Add a look</button>
        </fieldset>
        ${joined ? html`<div class="banner banner-warn" id="lookWarn" role="status" hidden>${icon("info")}<div id="lookWarnText"></div></div>` : ""}
        <div style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn btn-flash" id="saveTeam" ${lockedNow() ? raw("disabled") : ""}>${team ? "Save" : "Create team"} ${icon("arrow-right")}</button>${team ? html`<button type="button" class="btn btn-ghost" id="cancelSetup">Cancel</button>` : ""}</div>
      </form>
    </main>`.v;
    const drawLooks = () => {
      // Each look as a picture, as members see it, with its backdrop and
      // outfit below (owner, 11 Dec: two bare lists before).
      $("#looks").innerHTML = html`${looks.map(
        (l, i) => html`<li class="team-look">
          <img class="team-look-img" src="${lookPreview(l)}" alt="" data-preview="${i}" />
          <div class="team-look-fields">
            <b class="team-look-name">Look ${i + 1}</b>
            <label class="sr-only" for="bd-${i}">Backdrop for look ${i + 1}</label>
            <select class="input" id="bd-${i}" data-i="${i}" data-k="backdrop"><optgroup label="Scenes">${BACKDROPS.filter((b) => !b.color).map((b) => html`<option value="${b.id}" ${b.id === l.backdrop ? raw("selected") : ""}>${b.name}</option>`)}</optgroup><optgroup label="Studio colors">${BACKDROPS.filter((b) => b.color && (!b.retired || b.id === l.backdrop)).map((b) => html`<option value="${b.id}" ${b.id === l.backdrop ? raw("selected") : ""}>${b.name}</option>`)}</optgroup></select>
            <label class="sr-only" for="of-${i}">Outfit for look ${i + 1}</label>
            <select class="input" id="of-${i}" data-i="${i}" data-k="outfit">${OUTFITS.map((o) => html`<option value="${o.id}" ${o.id === l.outfit ? raw("selected") : ""}>${o.name}</option>`)}</select>
          </div>
          ${looks.length > 1 ? html`<button type="button" class="btn btn-ghost btn-icon btn-sm team-look-remove" data-remove="${i}" aria-label="Remove look ${i + 1}">${icon("x")}</button>` : ""}
        </li>`,
      )}`.v;
      $("#addLook").hidden = looks.length >= MAX_LOOKS;
      if ($("#lookWarn")) keptNote();
    };
    drawLooks();
    $("#looks").addEventListener("change", (e) => {
      const el = e.target.closest("[data-k]");
      if (el) {
        const i = Number(el.dataset.i);
        looks[i][el.dataset.k] = el.value;
        const img = $(`[data-preview="${i}"]`);
        if (img) img.src = lookPreview(looks[i]);
      }
      if ($("#lookWarn")) keptNote();
    });
    $("#looks").addEventListener("click", (e) => {
      const b = e.target.closest("[data-remove]");
      if (!b) return;
      const i = Number(b.dataset.remove);
      looks.splice(i, 1), drawLooks();
      // Focus stays in the list: the next look's Remove, or its backdrop (H8-04).
      const at = Math.min(i, looks.length - 1);
      ($(`#looks [data-remove="${at}"]`) || $(`#bd-${at}`))?.focus();
    });
    $("#addLook").addEventListener("click", () => {
      const used = new Set(looks.map((l) => l.backdrop));
      looks.push({ backdrop: (BACKDROPS.find((b) => !used.has(b.id)) || BACKDROPS[0]).id, outfit: looks[0].outfit });
      drawLooks();
      // (Add look may now hide: focus goes to the new look's backdrop.)
      $(`#bd-${looks.length - 1}`)?.focus();
    });
    $("#cancelSetup")?.addEventListener("click", () => paintTeam());
    // A refused name's error goes once the name is edited, like the other forms.
    $("#teamName").addEventListener("input", () => {
      $("#teamNameErr").hidden = true;
      $("#teamName").setAttribute("aria-invalid", "false");
      if ($("#lookWarn")) keptNote();
    });
    $("#teamForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const nameErr = (msg = "") => {
        $("#teamNameErr").textContent = msg;
        $("#teamNameErr").hidden = !msg;
        $("#teamName").setAttribute("aria-invalid", msg ? "true" : "false");
      };
      nameErr();
      const restore = busy($("#saveTeam"), "Saving…");
      try {
        const r = await api("/api/team", { method: "POST", body: { name: $("#teamName").value, looks } });
        state.user = r.user;
        data.team = r.team;
        toast(!team ? "Team created. Now invite your colleagues." : joined && kept() ? `Team saved. People who already joined keep the ${kept()} they started with.` : "Team saved.", "success", joined && kept() ? 7000 : undefined);
        paintTeam();
      } catch (err) {
        restore();
        // A name the server refused is shown at the field, like the sign-up form.
        if (err.data?.code === "team_name") {
          nameErr(err.message);
          return $("#teamName").focus();
        }
        toast(err.message, "error", 7000);
      }
    });
  }

  function paintTeam(quiet = false) {
    if (!quiet) keepFocus();
    const t = data.team;
    if (!t) return paintSetup(null, quiet);
    const credits = state.user.plan?.tier === "owner" ? "unlimited" : String(state.user.plan?.credits || 0);
    const ready = t.members.filter((m) => m.pick);
    const me = t.members.find((m) => m.self && m.status === "joined" && m.shootId);
    // (Developed, then deleted: the seat was used; server.js /api/team/me.)
    const meUsed = !me && t.members.some((m) => m.self && m.status === "deleted");
    const people = ordered(shownMembers(t));
    const live = people.filter((m) => !ENDED.includes(m.status));
    const liveInbox = new Set(people.filter((m) => m.status === "invited" || m.status === "joined").map((m) => String(m.email || "").toLowerCase()));
    root.innerHTML = html`<main id="main" class="container app-main view-enter team-admin">
      <div class="page-head">
        <div><p class="eyebrow">Team headshots</p><h1 class="display h-1" style="margin-top:8px">${t.name}</h1>
        <p class="lede" style="margin-top:12px">${t.looksVary ? "New joiners get" : "Everyone gets"} ${t.looks.map(lookLabel).join("; ")}. <button type="button" class="link" id="editTeam" style="background:none;border:0;padding:0;font:inherit;cursor:pointer">Change</button></p></div>
        ${ready.length ? html`<button class="btn btn-flash btn-lg" id="dlTeam">${icon("download")} Download ${ready.length} headshot${ready.length === 1 ? "" : "s"}</button>` : ""}
      </div>
      ${lockBanner()}
      ${refundNote(t)}

      <section class="panel team-invite" aria-labelledby="inviteTitle">
        <div class="team-invite-head"><h2 class="h-4" id="inviteTitle">Invite people</h2><span class="chip">${icon("ticket")} ${credits} shoot${credits === "1" ? "" : "s"} to give</span></div>
        <p class="small muted">One shoot per person. They'll get an email with a link; their photos stay private, and you'll see the headshot each person chose here (or our retoucher's best pick until they choose). An invitation not accepted within 90 days lapses and the shoot comes back to you.${data.email ? "" : " Email isn't set up here, so copy each person's link and send it yourself."}</p>
        <form id="inviteForm" class="team-invite-form" novalidate>
          <label class="sr-only" for="emails">Email addresses</label>
          <textarea class="input" id="emails" rows="2" placeholder="alex@company.com, sam@company.com"></textarea>
          <button class="btn btn-ink" id="sendInvites" ${lockedNow() ? raw("disabled") : ""}>${icon("send")} Send invites</button>
        </form>
        ${meUsed
          ? html`<p class="small team-me muted">You've used your team shoot (it was developed, then deleted).</p>`
          : me
          ? html`<p class="small team-me">${icon("user-round")} You're on the team too. <a class="link" href="/app/shoot/${me.shootId}" data-link>Open my headshot shoot</a></p>`
          : html`<p class="small team-me">Want your own headshot to match? <button type="button" class="link link-btn" id="includeMe" ${lockedNow() || credits === "0" ? raw("disabled") : ""}>Include me</button> <span class="muted">(uses one shoot)</span></p>`}
        ${credits === "0" ? html`<p class="small">No shoots left to give. <a class="link" href="/app/buy/${PACKAGES[PACKAGES.length - 1].id}?return=team" data-link>Buy ${PACKAGES[PACKAGES.length - 1].name} (${PACKAGES[PACKAGES.length - 1].shoots} shoots)</a> or <a class="link" href="/#pricing">see all packages</a>.</p>` : ""}
      </section>

      <section aria-labelledby="membersTitle" style="margin-top:32px">
        <h2 class="h-3" id="membersTitle">People <span class="mono muted">${live.length}</span></h2>
        ${live.length ? html`<p class="muted team-summary" id="teamSummary">${ready.length} of ${live.length} ready${people.some((m) => m.status === "invited") ? ` · ${people.filter((m) => m.status === "invited").length} waiting to accept` : ""}</p>` : ""}
        ${ready.length
          ? html`<ul class="team-ready" aria-label="Ready headshots">${ready.map((m) => html`<li><img src="${media(m.pick)}" alt="${m.self ? "Your headshot" : `Headshot of ${m.name || m.email}`}" loading="lazy" /><span>${m.self ? "You" : m.name || m.email}</span></li>`)}</ul>`
          : ""}
        ${people.length
          ? html`<ul class="team-members">${people.map((m) => {
              const [label, cls] = shootLabel(m);
              const who = m.self ? "You" : m.name || m.email;
              return html`<li class="team-member${ENDED.includes(m.status) ? " is-ended" : ""}">
                <div class="tm-who">${m.pick ? html`<img src="${media(m.pick)}" alt="" loading="lazy" />` : html`<span class="avatar" aria-hidden="true">${String(m.name || m.email || who)[0].toUpperCase()}</span>`}
                  <div><b title="${who}">${who}</b>${m.name || m.self ? html`<span class="muted small">${m.email}</span>` : ""}<span class="${cls} tm-badge">${label}</span></div></div>
                <div class="tm-actions">
                  ${m.pick ? html`<a class="btn btn-ghost btn-sm" href="${media(m.pick, true)}" download>Portrait</a><a class="btn btn-ghost btn-sm" href="${squareMedia(m.pick)}" download>Square</a><a class="btn btn-ghost btn-sm" href="${sizeMedia(m.pick, "linkedin")}" download>LinkedIn</a>` : ""}
                  ${m.self && !m.pick && m.status === "joined" && m.shootId ? html`<a class="btn btn-ghost btn-sm" href="/app/shoot/${m.shootId}" data-link>Open</a>` : ""}
                  ${remindable(m) && data.email ? html`<button class="btn btn-ghost btn-sm" data-remind="${m.id}">Remind</button>` : ""}
                  ${m.status === "invited" && !m.self
                    ? html`<button class="btn btn-ghost btn-sm" data-copy="${m.id}">Copy link</button>${data.email ? html`<button class="btn btn-ghost btn-sm" data-resend="${m.id}">Resend</button>` : ""}<button class="btn btn-ghost btn-sm" data-cancel="${m.id}">Cancel</button>`
                    : m.status === "invited"
                      ? html`<button class="btn btn-ghost btn-sm" data-cancel="${m.id}">Cancel</button>`
                      : ""}
                  ${m.status === "expired" && m.email && m.reinvitable && !liveInbox.has(m.email.toLowerCase()) ? html`<button class="btn btn-ghost btn-sm" data-reinvite="${m.email}">Invite again</button>` : ""}
                </div>
              </li>`;
            })}</ul>`
          : html`<p class="muted">No one yet. Invite your first colleague above.</p>`}
      </section>
    </main>`.v;

    $("#editTeam").addEventListener("click", () => paintSetup(t));
    $("#dlTeam")?.addEventListener("click", async (e) => {
      const restore = busy(e.currentTarget, "Downloading…");
      await downloadAll(ready.flatMap((m) => [media(m.pick, true), squareMedia(m.pick)]));
      restore();
    });
    $("#inviteForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const restore = busy($("#sendInvites"), "Sending…");
      try {
        const r = await api("/api/team/invites", { method: "POST", body: { emails: $("#emails").value } });
        state.user = r.user;
        data.team = r.team;
        const ok = r.results.filter((x) => x.ok);
        const bad = r.results.filter((x) => !x.ok);
        paintTeam();
        if (ok.length) toast(`${ok.length} invite${ok.length === 1 ? "" : "s"} ${ok.every((x) => x.sent) ? "sent" : "created; copy the links to send them"}.`, "success", 6000);
        for (const x of ok.filter((x) => x.capped)) toast(`We've already emailed ${x.email} 3 times today, so this one wasn't emailed. Copy their link and send it yourself.`, "info", 9000);
        for (const x of bad) toast(x.error, "error", 9000);
        if (bad.length) $("#emails").value = bad.map((x) => x.email).join(", ");
      } catch (err) {
        restore();
        toast(err.message, "error", 7000);
      }
    });
    $("#includeMe")?.addEventListener("click", async (e) => {
      const restore = busy(e.currentTarget, "Adding you…");
      try {
        const r = await api("/api/team/me", { method: "POST" });
        state.user = r.user;
        toast(`You're on ${t.name}. Add a few photos to start.`, "success");
        navigate(`/app/shoot/${r.shootId}`);
      } catch (err) {
        restore();
        toast(err.message, "error", 7000);
      }
    });
    $$("[data-remind]").forEach((b) =>
      b.addEventListener("click", async () => {
        const restore = busy(b, "Sending…");
        try {
          await api(`/api/team/invites/${b.dataset.remind}/remind`, { method: "POST" });
          restore();
          toast("Reminder sent.", "success");
        } catch (err) {
          restore();
          toast(err.message, "error", 7000);
        }
      }),
    );
    // An expired invitation: the same address again, as the invite box would.
    $$("[data-reinvite]").forEach((b) =>
      b.addEventListener("click", async () => {
        const restore = busy(b, "Inviting…");
        try {
          const r = await api("/api/team/invites", { method: "POST", body: { emails: b.dataset.reinvite } });
          state.user = r.user;
          data.team = r.team;
          const x = r.results[0];
          paintTeam();
          if (x?.ok) toast(x.sent ? `Invitation sent to ${x.email} again.` : `Invitation created for ${x.email}; copy the link to send it.`, "success", 6000);
          else toast(x?.error || "Couldn't invite them again.", "error", 9000);
        } catch (err) {
          restore();
          toast(err.message, "error", 7000);
        }
      }),
    );
    $$("[data-copy]").forEach((b) =>
      b.addEventListener("click", async () => {
        try {
          const { link } = await api(`/api/team/invites/${b.dataset.copy}/link`);
          await navigator.clipboard.writeText(link);
          toast("Invite link copied.", "success", 2500);
        } catch (err) {
          toast(err.message || "Couldn't copy the link.", "error");
        }
      }),
    );
    $$("[data-resend]").forEach((b) =>
      b.addEventListener("click", async () => {
        const restore = busy(b, "Sending…");
        try {
          await api(`/api/team/invites/${b.dataset.resend}/resend`, { method: "POST" });
          restore();
          toast("Invite sent again.", "success");
        } catch (err) {
          restore();
          toast(err.message, "error", 7000);
        }
      }),
    );
    $$("[data-cancel]").forEach((b) =>
      b.addEventListener("click", async () => {
        const restore = busy(b, "Cancelling…");
        const before = state.user?.plan?.credits || 0;
        try {
          const r = await api(`/api/team/invites/${b.dataset.cancel}`, { method: "DELETE" });
          state.user = r.user;
          data.team = r.team;
          paintTeam();
          // A seat a refund already took back doesn't come back as a shoot.
          // (The owner's shoots aren't counted, so there's nothing to give back.)
          toast(r.user?.plan?.tier === "owner" ? "Invite cancelled." : (r.user?.plan?.credits || 0) > before ? "Invite cancelled. The shoot is back in your balance." : "Invite cancelled. That shoot went toward your refund.", "success");
        } catch (err) {
          restore();
          toast(err.message, "error", 7000);
          // Accepted in the meantime: show the team as it is now.
          if (err.status === 409) await load().then(() => !disposed && data.team && paintTeam(), () => {});
        }
      }),
    );
  }

  // (The first paint leaves focus where the browser put it, as on every other
  // page: app.js handles focus after in-app navigation. QA 28 Dec.)
  paintTeam(true);
  // Progress changes while people upload and develop; refresh now and then.
  const timer = setInterval(async () => {
    // (Nor while addresses are typed in the invite box: repainting empties it.)
    if (document.hidden || document.activeElement?.id === "emails" || $("#emails")?.value.trim()) return;
    try {
      const before = JSON.stringify(data);
      await load();
      // (Only when something changed, and focus stays where it was.)
      if (disposed || !data.team || $("#teamForm") || JSON.stringify(data) === before) return;
      // (Controls without an id are found again too: item 105.)
      const key = focusKey();
      paintTeam(true);
      const same = key ? root.querySelectorAll(key) : [];
      if (same.length === 1) same[0].focus({ preventScroll: true });
    } catch {}
  }, 30_000);
  const onUser = () => {
    if (lockedNow()) return;
    for (const id of ["#saveTeam", "#sendInvites"]) $(id)?.removeAttribute("disabled");
  };
  document.addEventListener("ahg:user-changed", onUser);
  return () => {
    document.removeEventListener("ahg:user-changed", onUser);
    disposed = true;
    clearInterval(timer);
  };
}
