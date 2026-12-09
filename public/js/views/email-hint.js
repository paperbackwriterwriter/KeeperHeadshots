import { html } from "../core.js";
import { emailSuggestion } from "../shared/email-typo.js";

// "Did you mean …@gmail.com?" under an email field (sign-up, sign-in, forgot
// password, changing the account's email). Shown when the field is left; a
// tap fills it in; typing hides an out-of-date one until the field is left
// again. `except` is an address used as given (a team invitation's).
// The hint element is a role="status" span, hidden until there's something
// to suggest; while it shows, it describes the field (unless an error does).
export function emailHint(input, hint, { except = "" } = {}) {
  let shown = "";
  const suggestionFor = (value) => (except && String(value || "").trim().toLowerCase() === except.toLowerCase() ? "" : emailSuggestion(value));
  const describe = (on) => {
    if (on && !input.getAttribute("aria-invalid")) input.setAttribute("aria-describedby", hint.id);
    else if (!on && input.getAttribute("aria-describedby") === hint.id) input.removeAttribute("aria-describedby");
  };
  // redraw: drawn again even if unchanged, so it's announced again (a held
  // send). Otherwise left as it is when unchanged: the field loses focus as
  // the suggestion is tapped, and redrawing it then would swallow the tap.
  const show = ({ redraw = false } = {}) => {
    const fix = suggestionFor(input.value);
    if (fix !== shown || redraw) hint.innerHTML = fix ? html`Did you mean <button type="button" class="link-btn" id="useSuggestion" data-use-suggestion>${fix}</button>?`.v : "";
    shown = fix;
    hint.hidden = !fix;
    describe(!!fix);
    return fix;
  };
  input.addEventListener("blur", () => show());
  input.addEventListener("input", () => {
    if (!shown) return;
    shown = "";
    hint.replaceChildren();
    hint.hidden = true;
    describe(false);
  });
  hint.addEventListener("click", (e) => {
    const fix = e.target.closest("[data-use-suggestion]")?.textContent;
    if (!fix) return;
    input.value = fix;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    show();
    input.focus();
  });
  return { suggestionFor, show };
}
