import { $, $$, html, raw, esc, icon, state, api, toast, busy, initials, refreshUserChip } from "../core.js";
import { CONTACT_EMAIL } from "./contact.js";
import { PHOTO_FORMATS } from "../shared/catalog.js";
import { currentFormat, formatName, saveFormat } from "./format.js";
import { shareStatus, wireShareRemove } from "./share.js";
import { emailHint } from "./email-hint.js";

const plural = (n) => `${n} ${n === 1 ? "shoot" : "shoots"}`;
function shootsLeft(plan, credits) {
  if (plan?.tier === "owner") return "Unlimited";
  if (plan?.freeShootAvailable) return credits ? `${plural(credits)} + 1 free` : "1 free shoot";
  return plural(credits);
}
const date = (iso) => new Date(iso).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });

// Back from "Confirm with Google" (server.js, mode=reauth): ?reauth=ok means
// this browser may delete the account for the next few minutes.
const REAUTH_MS = 4.5 * 60 * 1000;
let reauthAt = 0;
let reauthReturn = "";
const googleConfirmed = () => Date.now() - reauthAt < REAUTH_MS;
function takeReauthReturn() {
  const params = new URLSearchParams(location.search);
  const r = params.get("reauth");
  if (!r) return;
  params.delete("reauth");
  history.replaceState(history.state, "", `${location.pathname}${params.size ? `?${params}` : ""}`);
  if (r === "ok") reauthAt = Date.now();
  reauthReturn = r;
}
const REAUTH_ERRORS = {
  cancelled: "Google sign-in was cancelled, so nothing was deleted.",
  failed: "That didn't confirm it's you. Use the Google account you sign in to Keeper Headshots with.",
  stale: "Google didn't ask you to sign in again, so it didn't confirm it's you. Try again, and enter your Google password if it asks.",
};

// Changing the account's email (server.js /api/account/email, owner 9 Dec):
// the new address and the current password, then the 6-digit code sent to
// the new address. Opened by "Change" beside the address; open by itself
// while a code is waiting.
function emailChangePanel(u) {
  const waiting = !!u.pendingEmail && u.hasPassword !== false;
  return html`<section class="panel prefs" id="emailChange" aria-labelledby="email-change-title" ${waiting ? "" : raw("hidden")}>
      <h2 class="h-3" id="email-change-title">Change your email</h2>
      ${u.hasPassword === false
        ? html`<p class="muted">You sign in with Google, which finds your account by its address. To change it, first set a password: under Password and sign-in, choose "Email me a link to set a password". Then come back here.</p>
      <div class="security-actions"><button class="btn btn-ghost" type="button" data-close-email-change>Close</button></div>`
        : html`<form class="form email-change" id="emailChangeForm" novalidate ${u.pendingEmail ? raw("hidden") : ""}>
        <p class="muted">We'll send a 6-digit code to the new address to make sure it's yours. Once it's changed, you sign in with the new address, and your other devices are signed out.${u.google ? " Your account will no longer be linked to Google: sign in with the new address and your password." : ""}</p>
        <div class="field"><label for="newEmail">New email</label><input class="input" id="newEmail" name="email" type="email" autocomplete="email" inputmode="email" placeholder="you@company.com" required /><span class="field-error" id="err-newEmail" hidden></span><span class="field-hint email-hint" id="newEmailHint" role="status" hidden></span></div>
        <div class="field"><label for="currentPassword">Current password</label><input class="input" id="currentPassword" name="password" type="password" autocomplete="current-password" required /><span class="field-error" id="err-currentPassword" hidden></span></div>
        <div class="security-actions"><button class="btn btn-flash" type="submit" id="sendEmailCode">Send code</button><button class="btn btn-ghost" type="button" data-close-email-change>Cancel</button></div>
      </form>
      <form class="form email-change" id="emailCodeForm" novalidate ${u.pendingEmail ? "" : raw("hidden")}>
        <p class="muted" id="emailCodeNote">We sent a 6-digit code to <b id="pendingEmail" style="overflow-wrap:anywhere">${u.pendingEmail || ""}</b>. Enter it to finish. Check your spam folder too.</p>
        <div class="field"><label for="changeCode">6-digit code</label><input class="input" id="changeCode" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]*" maxlength="7" placeholder="123 456" aria-describedby="emailCodeNote" required /><span class="field-error" id="err-changeCode" hidden></span></div>
        <div class="security-actions"><button class="btn btn-flash" type="submit" id="confirmEmailCode">Change my email</button><button class="btn btn-ghost" type="button" id="emailChangeAgain">Use a different address</button></div>
      </form>`}
    </section>`;
}

export function renderAccount({ root, navigate }) {
  takeReauthReturn();
  const u = state.user;
  const credits = u.plan?.credits || 0;

  root.innerHTML = html`
  <main id="main" class="container app-main view-enter account-page">
    <div class="page-head"><div><p class="eyebrow">Account</p><h1 class="display h-1" style="margin-top:8px">Your account</h1></div></div>

    <section class="panel account-card">
      <span class="avatar avatar-lg" aria-hidden="true">${initials(u.name)}</span>
      <dl class="account-facts">
        <div><dt>Name</dt><dd><span id="nameText">${u.name}</span>${u.demo ? "" : html` <button class="link-btn" type="button" id="editName">Edit</button>`}
          <form class="name-edit" id="nameForm" novalidate hidden>
            <label class="sr-only" for="nameInput">Your name</label>
            <input class="input" id="nameInput" name="name" autocomplete="name" maxlength="80" value="${u.name}" aria-describedby="nameErr" />
            <button class="btn btn-flash btn-sm" type="submit">Save</button>
            <button class="btn btn-ghost btn-sm" type="button" id="cancelName">Cancel</button>
            <span class="field-error" id="nameErr" role="alert" hidden></span>
          </form></dd></div>
        <div><dt>Email</dt><dd><span id="emailText">${raw(esc(u.email).replace("@", "@<wbr>"))}</span>${u.demo ? "" : html` <button class="link-btn" type="button" id="editEmail" aria-expanded="${u.pendingEmail && u.hasPassword !== false ? "true" : "false"}" aria-controls="emailChange">Change</button>`}</dd></div>
        <div><dt>Member since</dt><dd>${u.createdAt ? date(u.createdAt) : "—"}</dd></div>
        <div><dt>Shoots left</dt><dd>${shootsLeft(u.plan, credits)}</dd></div>
      </dl>
    </section>
    ${u.plan?.tier === "owner" ? html`<p class="small" style="margin-top:12px"><a class="link" href="/app/funnel" data-link>Sales funnel</a>: sign-ups, photo checks, shoots and purchases by day. <a class="link" href="/app/showcase" data-link>Customer results</a>: headshots offered for the home page. <a class="link" href="/app/reviews" data-link>Customer reviews</a>: ratings and reviews to approve (owner only).</p>` : ""}
    ${u.canReview ? html`<p class="small" style="margin-top:12px"><a class="link" href="/app/review" data-link>Review Keeper Headshots</a>: rate us and say a few words about your headshots.</p>` : ""}
    ${u.demo || u.mailboxConfirmed !== false
      ? ""
      : html`<section class="panel prefs" data-verify-panel aria-labelledby="verify-title">
      <h2 class="h-3" id="verify-title">Confirm your email</h2>
      <p class="muted">${u.emailVerified
        ? html`Your team invitation let you start your team shoot. To set up a team of your own or get our emails, confirm ${u.email} yourself: press "Send another" below, then enter the 6-digit code from that email.`
        : html`Confirm ${u.email} with the 6-digit code or link in the email we sent when you signed up. Check your spam folder too. Confirming shows the address is yours, so this account and its headshots stay with you.`}</p>
      <p class="small muted">Wrong address? <button class="link-btn" type="button" data-open-email-change>Change your email</button> and confirm the new one instead.</p>
      <form class="verify-code" data-verify-code novalidate>
        <label class="sr-only" for="verifyCode">6-digit code</label>
        <input class="input" id="verifyCode" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]*" maxlength="7" placeholder="123 456" aria-describedby="verifyCodeErr" />
        <button class="btn btn-flash" type="submit">Confirm</button>
        <span class="field-error" id="verifyCodeErr" role="alert" hidden></span>
      </form>
      <p class="verify-resend">Didn't get it? <button class="link-btn" type="button" data-resend-verify>Send another</button></p>
    </section>`}
    ${u.demo ? "" : emailChangePanel(u)}
    <p class="small muted" style="margin-top:12px">Your data and rights are explained in our <a class="link" href="/privacy" data-link>Privacy Policy</a>.</p>

    ${u.demo
      ? ""
      : html`<section class="panel prefs" aria-labelledby="team-title">
      <h2 class="h-3" id="team-title">Team headshots</h2>
      <p class="muted">${u.hasTeam ? "Invite colleagues, follow their progress and download each person's chosen headshot." : "Buying for a team? Pick the team's looks and invite colleagues by email. Each person adds their own selfies, and everyone's headshots match."}</p>
      <div class="security-actions"><a class="btn btn-ghost" href="/app/team" data-link>${icon("users")} ${u.hasTeam ? "Open my team" : "Set up a team"}</a></div>
    </section>`}

    <div id="shareSlot"></div>

    <section class="panel prefs" aria-labelledby="prefs-title">
      <h2 class="h-3" id="prefs-title">Download format</h2>
      <p class="muted">Choose the shape your download buttons give you. Every headshot is always available in both, and you can switch at any time.</p>
      <div class="fmt-options" role="radiogroup" aria-labelledby="prefs-title">
        ${PHOTO_FORMATS.map(
          (f) => html`<label class="fmt-option">
            <input type="radio" name="photoFormat" value="${f.id}" ${f.id === currentFormat() ? raw("checked") : ""} />
            <span class="fmt-shape fmt-${f.id}" aria-hidden="true"><i></i><i></i></span>
            <span><b>${f.name}</b><small>${f.blurb}</small></span>
          </label>`,
        )}
      </div>
    </section>

    ${u.demo
      ? ""
      : html`<section class="panel prefs" aria-labelledby="reminders-title">
      <h2 class="h-3" id="reminders-title">Reminder emails</h2>
      <p class="muted">At most one of each reminder: one if your photos pass the check but you haven't developed them, and one after an unfinished checkout (or, if you have one, after a free preview shoot). After you buy, we may send one note if you haven't started your shoot, and we ask once for a review. If you're on a team, your team admin can ask us to send you a reminder, at most once a day. If you haven't bought, we may occasionally email an offer, such as a discount code; this switch stops those too. Emails about your account and orders always arrive.</p>
      <label class="check"><input type="checkbox" id="remindersOn" ${u.emailReminders !== false ? raw("checked") : ""} /> <span>Send me reminder emails</span></label>
    </section>`}

    ${u.demo
      ? ""
      : html`<section class="panel prefs" aria-labelledby="security-title">
      <h2 class="h-3" id="security-title">Password and sign-in</h2>
      <p class="muted">${u.hasPassword === false
        ? "You sign in with Google. To also sign in with a password, we'll email you a link to choose one."
        : u.google
          ? "You can sign in with Google or your password. To change your password, we'll email you a link to choose a new one."
          : "To change your password, we'll email you a link to choose a new one."} If you signed in on a shared or lost device, sign out of it from here.</p>
      <div class="security-actions">
        <a class="btn btn-ghost" href="/forgot-password?email=${encodeURIComponent(u.email)}" data-link>${icon("mail")} ${u.hasPassword === false ? "Email me a link to set a password" : "Email me a password link"}</a>
        <button class="btn btn-ghost" id="signoutAll" type="button">${icon("log-out")} Sign out of other devices</button>
      </div>
    </section>`}

    <section class="danger-zone" aria-labelledby="dz-title">
      <h2 class="h-3" id="dz-title">Delete your account</h2>
      ${u.demo
        ? html`<p>The demo account can't be deleted. Create your own account to try Keeper Headshots with your photos.</p>`
        : html`
      <p>This cancels any shoots still developing and permanently deletes your account, every shoot, and all of your selfies and headshots. It can't be undone, so download any headshots you want to keep first.${u.hasTeam ? " Your team closes, but colleagues keep the shoots you've already given them." : ""}</p>
      ${credits > 0
        ? html`<div class="banner banner-danger" style="margin:16px 0">${icon("circle-alert")}<div><b>You have ${credits} unused ${credits === 1 ? "shoot" : "shoots"}.</b>They'll be lost when you delete your account. If you bought them in the last 30 days, <a class="link" href="/refunds" data-link>check whether you qualify for a refund</a> first.</div></div>`
        : ""}
      <button class="btn btn-danger" id="startDelete" type="button">${icon("trash-2")} Delete my account</button>
      <form id="deleteForm" class="delete-form" hidden novalidate>
        <div class="field">
          ${u.hasPassword !== false
            ? html`<label for="delPassword">Enter your password to confirm</label>
          <input class="input" id="delPassword" name="password" type="password" autocomplete="current-password" aria-describedby="err-delPassword" required />`
            : !u.google
              ? html`<p class="small">To confirm it's you, first set a password with the link under “Password and sign-in” above, then come back here.</p>`
              : googleConfirmed()
                ? html`<p class="small">Google confirmed it's you. Finish within a few minutes.</p>`
                : html`<p class="small">To confirm it's you, sign in with Google again. You'll come back here to finish.</p>`}
          <span class="field-error" id="err-delPassword" role="alert" hidden></span>
        </div>
        <label class="check"><input type="checkbox" id="delConfirm" aria-describedby="err-delPassword" /> <span>I understand any developing shoots will be cancelled and all my photos deleted for good.</span></label>
        <div class="delete-actions">
          ${u.hasPassword === false && u.google && !googleConfirmed()
            ? html`<button class="btn btn-danger" id="confirmDelete" type="submit" disabled>Confirm with Google</button>`
            : html`<button class="btn btn-danger" id="confirmDelete" type="submit" disabled>${icon("trash-2")} Permanently delete</button>`}
          <button class="btn btn-ghost" id="cancelDelete" type="button">Cancel</button>
        </div>
      </form>
      <p class="small muted" style="margin-top:16px">Prefer to ask us? Email <a class="link" href="mailto:${CONTACT_EMAIL}?subject=Delete%20my%20account">${CONTACT_EMAIL}</a> from this address and we'll delete it within 30 days.</p>`}
    </section>
  </main>`.v;

  $$('input[name="photoFormat"]', root).forEach((r) =>
    r.addEventListener("change", async () => {
      try {
        await saveFormat(r.value);
        toast(`Downloads set to ${formatName(r.value).toLowerCase()}.`, "success", 2500);
      } catch {
        $(`input[name="photoFormat"][value="${currentFormat()}"]`, root).checked = true;
      }
    }),
  );

  if (u.demo) return;
  // A headshot shared for the home page, if any (views/share.js).
  const slot = $("#shareSlot", root);
  api("/api/showcase/mine")
    .then(({ entry }) => {
      if (!entry || !slot.isConnected) return;
      slot.innerHTML = html`<section class="panel prefs" aria-labelledby="share-title">
        <h2 class="h-3" id="share-title">Your shared headshot</h2>
        ${shareStatus(entry)}
      </section>`.v;
      wireShareRemove(slot, () => (slot.innerHTML = ""));
    })
    .catch(() => {});
  // Name: edited in place.
  const nameForm = $("#nameForm", root);
  const nameErr = $("#nameErr", root);
  const editName = $("#editName", root);
  const showNameForm = (open) => {
    nameForm.hidden = !open;
    $("#nameText", root).hidden = open;
    editName.hidden = open;
    nameErr.hidden = true;
    // Changed in another tab meanwhile: show it as it is now.
    $("#nameText", root).textContent = state.user.name;
    $(".avatar", root).textContent = initials(state.user.name);
    if (open) {
      $("#nameInput", root).value = state.user.name;
      $("#nameInput", root).focus();
    } else editName.focus();
  };
  editName?.addEventListener("click", () => showNameForm(true));
  $("#cancelName", root)?.addEventListener("click", () => showNameForm(false));
  nameForm?.addEventListener("keydown", (e) => e.key === "Escape" && showNameForm(false));
  $("#nameInput", root)?.addEventListener("input", () => (nameErr.hidden = true));
  nameForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("#nameInput", root).value.trim();
    const save = $('button[type="submit"]', nameForm);
    const restore = busy(save, "Saving…");
    try {
      const r = await api("/api/account/preferences", { method: "POST", body: { name } });
      state.user = r.user;
      $("#nameText", root).textContent = r.user.name;
      $(".avatar", root).textContent = initials(r.user.name);
      refreshUserChip();
      showNameForm(false);
      toast("Name updated.", "success");
    } catch (err) {
      nameErr.textContent = err.message;
      nameErr.hidden = false;
      $("#nameInput", root).focus();
    } finally {
      restore();
    }
  });
  // Email: changed with a code sent to the new address (emailChangePanel).
  const emailPanel = $("#emailChange", root);
  const editEmail = $("#editEmail", root);
  const changeForm = $("#emailChangeForm", root);
  const codeForm = $("#emailCodeForm", root);
  const fieldError = (id, message) => {
    const el = $(`#err-${id}`, root);
    const input = $(`#${id}`, root);
    el.hidden = !message;
    el.textContent = message || "";
    // The field's own description (the code note, the typo hint) stays linked
    // alongside the error.
    const base = (input.getAttribute("aria-describedby") || "").split(/\s+/).filter((x) => x && x !== el.id);
    const ids = message ? [el.id, ...base] : base;
    if (message) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
    if (ids.length) input.setAttribute("aria-describedby", ids.join(" "));
    else input.removeAttribute("aria-describedby");
  };
  const openEmailChange = (open) => {
    emailPanel.hidden = !open;
    editEmail?.setAttribute("aria-expanded", String(open));
    if (open) (codeForm && !codeForm.hidden ? $("#changeCode", root) : $("#newEmail", root) || $("[data-close-email-change]", emailPanel))?.focus();
    else editEmail?.focus();
  };
  editEmail?.addEventListener("click", () => openEmailChange(emailPanel.hidden));
  // Opened from the "Is your email address right?" banner (/app/account?change=email).
  const params = new URLSearchParams(location.search);
  if (params.get("change") === "email" && emailPanel) {
    params.delete("change");
    history.replaceState(history.state, "", `${location.pathname}${params.size ? `?${params}` : ""}`);
    openEmailChange(true);
    emailPanel.scrollIntoView({ block: "start" });
  }
  $("[data-open-email-change]", root)?.addEventListener("click", () => {
    openEmailChange(true);
    emailPanel.scrollIntoView({ block: "start" });
  });
  $$("[data-close-email-change]", root).forEach((b) => b.addEventListener("click", () => openEmailChange(false)));
  emailPanel?.addEventListener("keydown", (e) => e.key === "Escape" && openEmailChange(false));
  if (changeForm) {
    const newEmail = $("#newEmail", root);
    emailHint(newEmail, $("#newEmailHint", root));
    newEmail.addEventListener("input", () => fieldError("newEmail"));
    $("#currentPassword", root).addEventListener("input", () => fieldError("currentPassword"));
    changeForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = newEmail.value.trim();
      const password = $("#currentPassword", root).value;
      fieldError("newEmail");
      fieldError("currentPassword");
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fieldError("newEmail", "Enter a valid email address."), newEmail.focus();
      if (!password) return fieldError("currentPassword", "Enter your current password."), $("#currentPassword", root).focus();
      const restore = busy($("#sendEmailCode", root), "Sending…");
      try {
        const r = await api("/api/account/email", { method: "POST", body: { email, password } });
        state.user = r.user;
        $("#pendingEmail", root).textContent = r.email;
        $("#currentPassword", root).value = "";
        changeForm.hidden = true;
        codeForm.hidden = false;
        $("#changeCode", root).value = "";
        $("#changeCode", root).focus();
      } catch (err) {
        const f = err.data?.fields || {};
        if (f.email) fieldError("newEmail", f.email);
        if (f.password) fieldError("currentPassword", f.password);
        if (!f.email && !f.password) toast(err.message, "error", 7000);
        (f.email ? newEmail : $("#currentPassword", root)).focus();
      } finally {
        restore();
      }
    });
    $("#changeCode", root).addEventListener("input", () => fieldError("changeCode"));
    $("#emailChangeAgain", root).addEventListener("click", () => {
      codeForm.hidden = true;
      changeForm.hidden = false;
      fieldError("changeCode");
      newEmail.focus();
    });
    codeForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const code = $("#changeCode", root).value.replace(/\D/g, "");
      if (code.length !== 6) return fieldError("changeCode", "Enter the 6-digit code."), $("#changeCode", root).focus();
      const restore = busy($("#confirmEmailCode", root), "Changing…");
      try {
        const r = await api("/api/account/email/confirm", { method: "POST", body: { code } });
        state.user = r.user;
        refreshUserChip();
        toast(`Your email is now ${r.user.email}.${r.googleUnlinked ? " Sign in with it and your password from now on." : ""}`, "success", 8000);
        renderAccount({ root, navigate });
        $("#editEmail", root)?.focus();
        return;
      } catch (err) {
        restore();
        if (err.data?.code === "no_pending" || err.data?.code === "rate_limited") {
          toast(err.message, "error", 7000);
          codeForm.hidden = true;
          changeForm.hidden = false;
          newEmail.focus();
          return;
        }
        fieldError("changeCode", err.data?.fields?.code || err.message);
        $("#changeCode", root).focus();
      }
    });
  }
  const rem = $("#remindersOn", root);
  // Changed in another tab: show the account's settings as they are now.
  const facts = (x) => [x.hasPassword, x.google, x.plan?.credits || 0, x.email].join();
  const onUser = () => {
    if (!document.body.contains(rem)) return document.removeEventListener("ahg:user-changed", onUser);
    const u2 = state.user;
    if (!u2) return;
    // A password set, Google linked or shoots bought elsewhere change how
    // deleting is confirmed and its warning: drawn again, unless being edited.
    // (The address changed elsewhere: drawn again even mid-edit, as a code
    // waiting for the old change no longer means anything.)
    if (u2.email !== u.email || (facts(u2) !== facts(u) && $("#deleteForm", root)?.hidden && nameForm?.hidden && (!emailPanel || emailPanel.hidden))) return renderAccount({ root, navigate });
    if (!rem.disabled) rem.checked = u2.emailReminders !== false;
    if (nameForm?.hidden) {
      $("#nameText", root).textContent = u2.name;
      $(".avatar", root).textContent = initials(u2.name);
    }
    const left = $(".account-facts div:last-child dd", root);
    if (left) left.textContent = shootsLeft(u2.plan, u2.plan?.credits || 0);
    const radio = $(`input[name="photoFormat"][value="${currentFormat()}"]`, root);
    if (radio) radio.checked = true;
  };
  document.addEventListener("ahg:user-changed", onUser);
  rem.addEventListener("change", async () => {
    const on = rem.checked;
    rem.disabled = true;
    try {
      const r = await api("/api/account/preferences", { method: "POST", body: { reminders: on } });
      state.user = r.user;
      toast(on ? "Reminder emails are on." : "Reminder emails are off.", "success", 2500);
    } catch (err) {
      rem.checked = !on;
      toast(err.message, "error");
    }
    rem.disabled = false;
    // (Disabling it while saving dropped keyboard focus to the page: H8-01.)
    if (document.activeElement === document.body) rem.focus({ preventScroll: true });
  });
  $("#signoutAll", root).addEventListener("click", async (e) => {
    const restore = busy(e.currentTarget, "Signing out…");
    try {
      await api("/api/auth/signout-all", { method: "POST" });
      toast("Signed out of your other devices. You're still signed in here.", "success");
    } catch (err) {
      toast(err.message, "error");
    }
    restore();
  });
  const form = $("#deleteForm", root);
  const start = $("#startDelete", root);
  const pw = $("#delPassword", root);
  const agree = $("#delConfirm", root);
  const go = $("#confirmDelete", root);
  const err = $("#err-delPassword", root);
  const showError = (msg) => {
    err.textContent = msg;
    err.hidden = !msg;
    pw?.setAttribute("aria-invalid", msg ? "true" : "false");
  };
  // No password: Google confirms instead (an account with neither sets one first).
  const viaGoogle = u.hasPassword === false;
  const sync = () => (go.disabled = !(agree.checked && (viaGoogle ? u.google : pw.value)));

  start.addEventListener("click", () => {
    start.hidden = true;
    form.hidden = false;
    (pw || agree).focus();
  });
  $("#cancelDelete", root).addEventListener("click", () => {
    // Changed in another tab while the form was open (a password set): drawn
    // again now, so the next try asks for the right thing.
    if (state.user && facts(state.user) !== facts(u)) return renderAccount({ root, navigate });
    form.hidden = true;
    start.hidden = false;
    form.reset();
    showError("");
    sync();
    start.focus();
  });
  pw?.addEventListener("input", () => (showError(""), sync()));
  form.addEventListener("keydown", (e) => e.key === "Escape" && $("#cancelDelete", root).click());
  agree.addEventListener("change", sync);
  if (reauthReturn) {
    start.hidden = true;
    form.hidden = false;
    showError(REAUTH_ERRORS[reauthReturn] || "");
    reauthReturn = "";
    agree.focus();
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (go.disabled) return;
    if (viaGoogle && !googleConfirmed()) return location.assign("/api/auth/google?mode=reauth");
    const done = busy(go, "Deleting…");
    try {
      await api("/api/account/delete", { method: "POST", body: viaGoogle ? {} : { password: pw.value } });
      state.user = null;
      toast("Your account and all your photos have been deleted.", "success", 7000);
      navigate("/");
    } catch (ex) {
      done();
      if (ex.status === 401) {
        showError(ex.data?.fields?.password || ex.message);
        pw?.select();
        // The confirmation ran out or was for another session: ask Google again.
        if (ex.data?.code === "reauth_needed" && u.google) {
          reauthAt = 0;
          go.textContent = "Confirm with Google";
          const hint = $(".field p", form);
          if (hint) hint.textContent = "To confirm it's you, sign in with Google again. You'll come back here to finish.";
        }
      } else toast(ex.message, "error", 7000);
    }
  });
}
