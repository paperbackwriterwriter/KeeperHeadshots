# H-ux audit: signed-in app screens (auditor zz-h8)

Stack: ports 3618/4618/2618, FREE_SHOOT_OFFERED=0, OWNER_EMAILS=owner-qa@example.com (confirmed: owner-qa account reports plan.tier "owner"). The stack died once partway through; I restarted it and rebuilt every account and state. Accounts I created: fresh (verified, nothing bought), unverified, paid (Executive, with shoots in every status), out of shoots, returning with no shoots, team admin, team member, demo, owner. I made the generating, reviewing, error and reshoot-eligible states by editing the store copies of real developed shoots. I made a legacy locked preview by setting `preview:true` on a member shoot.

Method:
- Sweep (448 page loads): every route and state at 320, 390 and 1280 px, light and dark, plus 200% text at 390 and 1280. Each load ran axe-core 4.x (wcag2a/aa, 21aa, 22aa, best-practice) with bypassCSP, an overflow and off-screen check, and logs of console errors, failed requests and 4xx/5xx responses.
- States sweep: axe and overflow on interactive states (viewer, share form, looks editor, retake panel, name edit, delete form, team settings, nav sheet, search dialog, toasts, upload thumbs, auth errors, forgot-password sent, checkout return, owner offer count) at 320, 390 and 1280, light and dark.
- Keyboard-only scripts: focus after every action.
- Two-tab, offline, slow-network (route delays), double-submit and back/forward/reload scripts.

## 1. Inventory

| # | Item | How checked | Result |
|---|------|-------------|--------|
| 1 | Dashboard, new customer (fresh): "Choose a package to start your first shoot" | sweep 6 combos + 200% | OK |
| 2 | Dashboard, returning customer with no shoots and no credits ("next shoot") | sweep | OK |
| 3 | Dashboard, out of shoots (banner "You're out of shoots") with a done shoot | sweep | OK; upsell contrast H8-02 |
| 4 | Dashboard, team member (team banner, member shoot card) | sweep | OK |
| 5 | Dashboard, demo (demo banner, sample cards) | sweep | OK |
| 6 | Dashboard, paid user with cards in every status (draft, checked/ready, retake recommended, retake needed, generating, reviewing, done, error) | sweep | OK (badges and names announced; axe clean) |
| 7 | Dashboard, unverified account (free shoot off: no code box on dashboard) | sweep | OK |
| 8 | Dashboard "Show more shoots" (more than 24 shoots) | keyboard | H8-01 (button hides, focus to body) |
| 9 | Dashboard 15 s/60 s refresh and focus-triggered sync | two-tab | OK (deleted shoot disappears after focus) |
| 10 | Dashboard checkout return: success, cancelled, bogus session, success URL reopened | states + two-tab | OK |
| 11 | New shoot, can't start (no package): "Choose a package first" | sweep + two-tab | OK; switches to upload when a package is bought in another tab |
| 12 | New shoot upload: thumbs, remove, count, Check my photos | sweep, states, keyboard | Remove thumb: focus to body (H8-01) |
| 13 | Upload double-click "Check my photos" | script | OK (one shoot) |
| 14 | Upload: Back mid-upload | script | OK (half-made shoot deleted) |
| 15 | Upload: Reload mid-upload | script | Leaves a draft with 1 photo (H8-10, owner decision) |
| 16 | Upload with draft limit (20 undeveloped) | API | OK (clear 409 message) |
| 17 | Free reshoot upload (/app/new?reshoot=) | sweep | OK |
| 18 | Photo check, draft with no photos | sweep | OK |
| 19 | Photo check, draft with photos (Run photo check) | sweep | OK |
| 20 | Checking state (phrases, aria-live) | read code + develop script | OK |
| 21 | Check result: ready | sweep + keyboard | OK |
| 22 | Check result: retake recommended (70) with "Continue anyway" | sweep | OK |
| 23 | Check result: retake needed (62, blocked) | sweep + states | OK |
| 24 | Add photos and auto re-check; Re-check photos | keyboard | OK (focus to the h1) |
| 25 | Looks picker: select, add, remove, backdrop and outfit, back | keyboard + states axe | OK except "Fill remaining slots" (H8-01) |
| 26 | Looks picker: Fill remaining slots | keyboard | H8-01 |
| 27 | Team looks and reshoot looks (set looks) | read code; member shoot developed through the API | OK |
| 28 | Develop button, double-click | script | OK (1 generate request) |
| 29 | Develop progress page (generating, queued, reviewing) | sweep | OK; focus after pressing Develop lost (H8-01) |
| 30 | Develop to proofs auto-transition | keyboard | OK (focus to the h1) |
| 31 | Stopped/error shoot, "Retry N failed frames" | sweep + keyboard | Retry: focus to body (H8-01) |
| 32 | Selfie-tips dialog (2+ frames held for likeness) | sweep + keyboard | Escape closes it; focus to body (H8-06) |
| 33 | Reshoot banner | sweep | OK |
| 34 | Results: hero, scoreboard, bars, best-for | sweep | OK |
| 35 | Results: viewer open, Escape, arrows, pick in viewer | keyboard + states | Escape OK, focus returns; eyebrow contrast H8-03; arrow-key/Weaker (formerly Retakes) filter issues are known |
| 36 | Results: filters | keyboard | OK (known: viewer ignores the Weaker filter, called Retakes before 9 Dec) |
| 37 | Results: make my pick (grid/viewer), use retoucher's pick | keyboard | OK |
| 38 | Results: download format picker portrait/square/both | keyboard + slow route | Race H8-08; other-tab change is known |
| 39 | Results: Download best / All N / profile kit / viewer portrait+square links | read code + sweep | OK (guarded HEAD; known items not repeated) |
| 40 | Results: share panel open/cancel/submit/take down | keyboard + states axe | Submit: focus to body (H8-01); take-down is known |
| 41 | Results: upsell for paid, none, team-paid, demo/sample | sweep | Popular card's was-price unreadable (H8-02) |
| 42 | Results: Re-grade / Retry grading | keyboard | Focus to body (H8-01) |
| 43 | Results: Delete shoot | read code; confirm() then navigate | OK |
| 44 | Results: legacy locked preview (keep CTA $8.99, keep-all $14.99, viewer keep button) | store edit + browser | OK (flows to checkout and back) |
| 45 | Results on a shoot deleted in another tab (pick) | two-tab | OK ("We couldn't find that shoot") |
| 46 | Shoot not found (/app/shoot/bogus) | sweep | OK |
| 47 | Shoot page offline first load ("Couldn't load", Try again) | offline | H8-05 when the view module isn't cached yet |
| 48 | Buy page embedded checkout | sweep (js.stripe.com unreachable here) | Falls back to hosted as designed; OK |
| 49 | Buy page hosted fallback, Back from Stripe | script | OK (replace(); Back lands on /app) |
| 50 | Buy page: bad package, keep without shoot, demo, signed-out redirect to signup | sweep | OK |
| 51 | Buy success / cancel (dashboard, shoot, team) | states | OK |
| 52 | Account page: all panels, demo variant, owner links | sweep | OK |
| 53 | Account: edit name (Escape, save), two-tab rename | keyboard + two-tab | OK |
| 54 | Account: download format radios | sweep + read code | OK |
| 55 | Account: reminders toggle | keyboard | Focus to body (H8-01) |
| 56 | Account: sign out other devices | keyboard | Focus to body (H8-01) |
| 57 | Account: delete form (password, wrong password, cancel, Escape) | keyboard + states | Escape doesn't close it (H8-09) |
| 58 | Team admin: setup (fresh, unverified-locked), settings, add/remove look, save, cancel | sweep + keyboard | Focus to body on Change/remove/cancel/save (H8-04) |
| 59 | Team admin: invite, resend, copy, cancel, buy link (return=team) | keyboard + double-click | Invite/resend/cancel: focus to body (H8-04); double-click OK |
| 60 | Team admin 30 s refresh | keyboard (31 s wait) | Repaints every 30 s even with no change, throwing focus to body (H8-04) |
| 61 | Join page: no token, guest with token, wrong email, accept, used | sweep + setup | OK |
| 62 | Owner /app/funnel (owner), non-owner redirect | sweep | Tables not keyboard-scrollable (H8-07) |
| 63 | Owner funnel: period switch, count, send offer | keyboard | Count: focus to body (H8-01) |
| 64 | Owner /app/showcase review approve/stop/delete | keyboard | Approve: focus to body (H8-04) |
| 65 | Sign in / sign up (errors, demo button, Google button) | sweep + states | OK |
| 66 | Verify page: no token, link confirm, ask (another browser) | sweep + keyboard | After Confirm: focus to body (H8-06) |
| 67 | Forgot / reset (no token, sent) | sweep + states | OK |
| 68 | Toasts: light/dark contrast, keyboard dismiss | states + keyboard | OK |
| 69 | Search dialog (marketing chrome, signed in): open, type, arrows, Enter, Escape | keyboard + states axe | OK (focus returns to the button; dialog scrolls at 320) |
| 70 | Mobile menu (app chrome): open, Escape, tab past end | keyboard | Escape and tab-out OK; focus stays on the toggle on open (known) |
| 71 | 404 page (guest/signed in) | sweep | OK |
| 72 | 200% text on every screen | sweep + preset-font probe | No layout breaks at load; header doesn't collapse when text size changes on short pages (H8-11) |
| 73 | 320/390/1280 horizontal overflow, all screens and states | sweep + states | OK (no overflow at 100%) |
| 74 | Console errors / failed requests on every screen | sweep | OK (only the expected 404s and the blocked stripe.js) |
| 75 | Two tabs: buy | script | OK (tab A updates on focus) |
| 76 | Two tabs: delete | script | OK |
| 77 | Two tabs: rename | script | OK (chip and greeting update) |
| 78 | Two tabs: sign out | script | OK (tab A goes to sign-in with a toast) |
| 79 | Two tabs: change format | n/a | known |
| 80 | Double submit: name save, invites, develop, sign-up | script/read | OK |
| 81 | Offline: pick, reminders, sign-out toasts | script | OK messages |
| 82 | Offline: in-app navigation to a not-yet-loaded view | script | H8-05 |
| 83 | Slow network: first load with slow /api/me | route delay 4 s | Blank page, no indicator (H8-12) |
| 84 | Slow network: dashboard/shoot skeletons, buy spinner | route delay | OK |
| 85 | Back/forward on looks sub-view; reload on looks | script | Picks lost; Back leaves the shoot (H8-10, owner decision) |
| 86 | Foldables and phones held sideways: 402x874, 626x890, 890x626, 844x390 (layout audit with WIDTHS/HEIGHTS; 626 is in the default widths) | layout audit + browser | OK after 6-7 Nov fixes: shoot buttons 2x2, viewer photo beside details on short wide screens, home buttons on the first screen at 890x626 |
| 87 | Join page "First confirm your email address" (same Gmail inbox, unconfirmed) and "Ask for an invitation to this address" (legacy account): no Start button; 320/390/1280, both schemes, 200% | API + sweep | OK (10 Nov) |
| 88 | Team page after a refund and re-invite: withdrawn row hidden, People count and refund note match the shown rows | mock refund + sync, re-invite | OK (10 Nov) |
| 89 | Team settings name/look warning (role=status): shows on a change when someone joined, clears when reverted, ignores whitespace; the saved toast names what's kept | browser | OK (10 Nov) |
| 90 | Preview offer buttons with crossed-out prices (results and viewer): readable both schemes at 320; screen readers hear "Was … now …" | sweep + axe | OK (10 Nov) |
| 91 | Shoot action buttons at 320/390/402/626 and at 200% text | browser | 200% text forced 2x2 (pill overflowed, "Re-/grade"); fixed 10 Nov |
| 92 | Photo viewer on short wide screens (890x626, 844x390), dark and 200% | sweep + axe | OK (10 Nov) |
| 93 | Every signed-in screen at 402x874, 626x890, 890x626, 844x390 with axe | sweep | The step bar overflowed at 561-660px (axe serious); fixed 10 Nov |
| 94 | Interactive states at 150%/200% text (looks picker Develop bar, viewer, settings forms), not only on load | browser | Develop bar pushed Develop off a phone screen (medium); fixed 10 Nov |
| 95 | Confirm-code form (account page and dashboard): wrong/short code, rate limit, success (panel removed, toast, focus) | browser | Focus fell to the page on success; fixed 10 Nov (moves to the heading) |
| 96 | Checkout-return messages at 320: on the dashboard "Payment received" / owner "Order complete" are a banner on the page that takes focus (9 Dec); cancelled, bogus and the shoot and team pages' returns are toasts, clear of the Develop bar, keyboard-dismissable | browser | OK (10 Nov; banner 9 Dec, paid-screens-tests) |

### Added at the nightly re-check of 18 Nov 2026

All 96 items were re-checked on 18 Nov (sweep of 42 signed-in states x 5 sizes x light/dark with axe: 416/420 clean, the 4 failures H18-1). Changed since 11 Nov: items 56, 57 (H8-09) and 62 (H8-07) fixed; 60, 63, 82 (H8-05) changed; H8-01, H8-04, H8-06, H8-11, H8-12 still open. New items:

| Id | Item | How | Result (18 Nov) |
|---|---|---|---|
| 97 | "Get all" keep button with a pick credit at 320 px and 200% text | sweep | overflowed (H18-1); fixed 18 Nov |
| 98 | Grading-didn't-finish banner: first and later gradings, wording, announcement, Retry at the regrade limit | browser | Retry hit the regrade limit (H18-2) and the lead line promised scores (H18-6); fixed 18 Nov; banner has no role (open) |
| 99 | /app/review: errors, send, delete, focus, axe, all sizes | keyboard + axe | focus lands on the page; server error not announced (H18-4, open) |
| 100 | /app/reviews: actions, focus, button names | keyboard + axe | focus lost on repaint; buttons unnamed per review (H18-4, H18-5, open) |
| 101 | A storage time-out (503) on each screen's first load and on /api/me | 503 stand-in | /api/me failure lands on /signin (H18-3, open); join page heading (H18-7, open) |
| 102 | Interrupted photo check and extra looks: what the customer sees, credits back | store edits | OK |
| 103 | Purchase toast for an account that owes shoots | browser | OK |
| 104 | Keep-plus checkout price with a pick credit | stand-in Stripe form | OK |
| 105 | Team page 30 s refresh focus right after an action | keyboard | buttons without an id lose focus on the next tick (open, with H8-04) |

### Added at the nightly re-check of 7 Dec 2026

Re-checked 7 Dec against 6449b17: 445 loads (47 states at 320/390/1280, light and dark, 200% text at 390/1280; 9 owner and join states), axe 0 violations, 0 overflow. Still open: H8-01 (reminders checkbox, fill slots, after Develop, removing an upload, Send for review, Show more), H8-04 (team Change/Send/Cancel, showcase, item 105), H8-06, H8-11, H8-12. Confirmed fixed: H8-02, H8-03, H8-07, H8-09; offline in-app navigation now shows a plain message with Reload. Not re-run: 22-23, 44, 90, 97 (need QAFAIL or a legacy preview) and some two-tab/slow-network items.

| # | Item | How checked | Result |
|---|---|---|---|
| 106 | "We couldn't confirm your payment yet" on return to the dashboard, a shoot and the team page (confirm forced to 503): wording, role=alert, axe, 320 px, Try again | browser, 320/390, light and dark | OK; focus fixed 7 Dec (H1207-1) |
| 107 | Try again after Stripe's webhook applied the payment over 2 min earlier | browser | "This payment was already applied to your account." OK |
| 108 | Blog signed in: 25 articles, signed-in nav, article page, Back | sweep + script | OK (links load fresh by design) |
| 109 | Join with an invitation for another address | browser | OK, names both, "Sign out and continue" |
| 110 | Error shoot with 2 held-back frames: tips dialog on load | keyboard | OK (Escape: known H8-06) |
| 111 | Looks: remove a look by keyboard | keyboard | focus to the h1, acceptable |
| 112 | Shoot and team page return with a foreign or invalid session after a 503 | browser | clear error toast, OK |

### Added at the nightly re-check of 25 Dec 2026

| # | Item | How | Result |
|---|---|---|---|
| H-N113 | "Is your email address right?" banner (dashboard, upload page): wording, labelled region, 320/390/1280 light/dark/200% with axe; "It's right" keeps focus on the page; "Change my email" opens the form; stays dismissed per account; goes in another tab once fixed | Playwright + email-change-tests | Fixed 25 Dec (H1225-5) |
| H-N114 | Account page email change: Change/Escape focus, errors keep focus on the field, double-click sends one code, wrong code, "Use a different address", reload mid-way, success focus, Google-only "Close", demo has no Change | Playwright + email-change-tests | OK |
| H-N115 | Email changed in another tab: tab B's Account page, header tooltip and typo banner update | two tabs + email-change-tests | Fixed 25 Dec (H1225-3, H1225-4) |
| H-N116 | Team admin People list: order, "n of m ready", badges, headshot alt text, Remind once a day, Invite again, Include me, look pictures and grouped selects, focus after every button | Playwright + team-pages-tests | Known H8-04 and item 105 open |
| H-N117 | "Your ... headshot is waiting" dashboard banner (member and admin): wording per stage, link focuses the shoot's h1, member's New shoot secondary | Playwright | OK |
| H-N118 | Dashboard "New shoot" card at 1280 (normal / wide / none) and after Show more | Playwright | OK (Show more focus is H8-01) |
| H-N119 | Pinned bars (photo check, upload, Develop): nothing focused or tapped under a bar, bars don't cover their buttons at 200% text | Playwright + paid-screens-tests | OK |
| H-N120 | Results download row: best pick, LinkedIn photo, All N ZIP (name, label, toast), offline says so, a photo failing, card downloads follow the shape and keep 44 px at 200% text | paid-screens-tests | Fixed 25 Dec (H1225-2, H1225-6) |
| H-N121 | Phone viewer bar: Prev / download or keep / Next at 390 and 844x390, swipe; Back with the viewer open | Playwright | Fixed 25 Dec (H1225-8) |
| H-N122 | Developing wait text: 36+ character address at 320 px and at 200% text; no email promise for unconfirmed, sample or demo accounts | paid-screens-tests | Fixed 25 Dec (H1225-1) |
| H-N123 | Studio colors in the looks picker: group name, keyboard choice sets aria-pressed and the "Editing look" line; retired Charcoal only in a team select already using it | Playwright | OK |
| H-N124 | Join page: look cards, auto-accept after sign-up or sign-in from the link, "already joined" signed out, ended-link headings, focus | Playwright + team-pages-tests | OK |
| H-N125 | Slow first load of each signed-in page through an in-app link (API delayed 3 s): something on screen and announced as busy | Playwright route delay | Fixed 25 Dec (H1225-7) |
| H-N126 | Lock and confirm wording for a mistyped, unconfirmed address on the team page and in plan banners points to changing the email | Playwright | Fixed 25 Dec (H1225-9) |

## 2. Findings

**H8-01 (medium, bug): `busy()` and repaints drop keyboard focus to `<body>` after in-place actions.**
- Cause: `busy()` (public/js/core.js:249) disables the focused button. Chrome then blurs it, and `restore()` never refocuses it. Several studio repaints also skip `restoreFocus`.
- Reproduced (Playwright, keyboard only; `document.activeElement` is BODY after each):
  - Account: "Sign out of other devices", reminders checkbox (account.js:249 disables it).
  - Funnel: "Count recipients".
  - Team: "Resend".
  - Dashboard: "Show more shoots" on the last page (the button hides).
  - Studio: Develop (studio.js:784 and 612, `paintDevelop` at 895 has no focus handling), "Retry N failed frames" (1308), Re-grade (1294), "Fill remaining slots" (709 hides the focused button; `restoreFocus` at 172 returns after focusing a hidden element instead of falling back).
  - Upload: removing a thumb (`draw()`, 1473).
  - Share: "Send for review" (share.js:106).
- Impact: keyboard and screen-reader users must tab from the top of the page after each of these actions.
- Fix:
  - In `busy()`, remember whether `btn` had focus and refocus it in `restore()`. Or use `aria-disabled` with a click guard instead of `disabled`.
  - Call `restoreFocus(null)` at the end of `paintDevelop`.
  - In `restoreFocus`, fall back to the h1 when `el` isn't focusable (`el.offsetParent === null` or `el.hidden`).
  - After "Show more" hides, focus the first newly added card.

**H8-02 (medium, bug): the crossed-out list price on the popular package card in the results upsell is unreadable.**
- Contrast is 1.3:1 in light mode (#565766 on #7a2e2e) and 2.84:1 in dark mode.
- Reproduced with axe on every results page that shows packages: out-of-shoots, team member, locked preview.
- Impact: the "was $39" half of the advertised 50%-off is invisible on the highlighted card.
- File: public/css (`.price-was` at line 554 uses `--text-muted`). `.upsell-pkg.pop` (line 1127) has no override; `.plan-pop` and `.tm-price-pop` do (lines 561 and 564).
- Fix: `.upsell-pkg.pop .price-was { color: inherit; }` (or `--text-inverse-muted`).

**H8-03 (low, bug): the viewer's "Frame NN · n of N" eyebrow is 2.36:1 in light mode** (#525c6c on the #14213d dark viewer).
- Reproduced with axe at 320, 390 and 1280.
- Fix: `.lightbox .eyebrow { color: var(--text-inverse-muted); }`.

**H8-04 (medium, bug): the team admin and owner review pages rebuild the whole page after every action, and the team page also does it every 30 s.**
- Team page: Change, remove look, cancel settings, save, send invites and cancel invite all repaint with `root.innerHTML` (teamadmin.js:122, 195, 237). Focus goes to body each time.
- The 30 s timer (teamadmin.js:253–257) repaints even when nothing changed. It's skipped only while #emails is focused, so a keyboard or screen-reader user resting on "Copy link" is thrown to the top every 30 s. Reproduced with a 31 s wait.
- Owner showcase: Approve, Stop showing and Delete re-render the list via `load()` (showcaseadmin.js:58). Focus goes to body.
- Fix:
  - Repaint on the timer only when the team data's signature changed.
  - After a repaint, restore focus by data-attribute (as studio's `focusedId`/`restoreFocus` does) or move it to the section heading.

**H8-05 (low-medium, bug): one offline moment breaks a page until full reload.**
- Repro: open /privacy (so /app/account's module isn't loaded), go offline, navigate in-app to /app/account, go back online, navigate there again.
- The page shows "This page failed to load. Failed to fetch dynamically imported module: http://localhost:3618/v/…/views/account.js" both times. Chrome caches the failed dynamic import, so it keeps failing until a reload. Same for the shoot page.
- File: app.js:4 (`lazy`), app.js:237.
- Fix:
  - Clear the cached promise and retry `import()` with a cache-busting query on failure.
  - Show a plain message ("You appear to be offline…") instead of the raw module URL.
- Reproduced: yes.

**H8-06 (low, bug): focus is lost when a full-page message replaces the content.**
- Verify page: after "Confirm my email" the result screen replaces the card and focus goes to body (verify.js:102 `done()` doesn't focus the h1; `ask()` does).
- The selfie-tips dialog opens on page load. On Escape or "Not now" it is removed (studio.js:852) and focus falls to body.
- Fix: focus the new h1 in `done()` and `secured()`; on the dialog's close, focus `main h1`.
- Reproduced: yes.

**H8-07 (medium, bug): the owner funnel's two scrollable tables can't be reached by keyboard.**
- axe `scrollable-region-focusable`, serious, at all 6 width/scheme combinations.
- At 320/390 the columns past the screen edge can't be scrolled into view without a pointer.
- File: funnel.js:87, 128.
- Fix: `tabindex="0" role="region" aria-label="…"` on `.funnel-table-wrap`.

**H8-08 (low, bug): download-format race on a slow network.**
- Repro: on results, click Square, then Both within ~100 ms, with the first preferences request delayed 2.5 s.
- End state: the Both button shows pressed, "Download best pick · 1:1" (square), and the server saved square.
- File: format.js:22 (`state.user = data.user` from a stale response).
- Fix: sequence the saves (ignore responses older than the latest request, or queue them).
- Reproduced: yes.

**H8-09 (low, bug): Escape doesn't close the account delete form**, though it closes the name editor (account.js:203).
- Reproduced: yes.
- Fix: add a keydown Escape handler on `#deleteForm` that runs the Cancel logic.

**H8-10 (low, owner decision): mid-flow navigation loses work.**
- Reload during upload leaves a draft shoot with only the photos that uploaded so far. Reproduced: draft with 1 photo.
- The looks picker is not a history entry: Back from it leaves the shoot (to the previous page), and reload returns to the photo check. Chosen looks are lost either way.
- Possible fix: push a history entry (or `?step=looks`) for the looks view and keep picks in sessionStorage. Add a `beforeunload` prompt while uploading.

**H8-11 (low, bug): changing text size while on a short page doesn't collapse the header.**
- On short pages (join with no token, 404, buy errors, owner showcase, shoot not found), changing text size to 200% leaves the header uncollapsed. The nav actions run 35–343 px off-screen at 1280 px, and nothing collapses until the next navigation.
- Cause: the ResizeObserver watches `<html>`, whose size doesn't change while `.app-main` holds `min-height: calc(100dvh - 72px)`.
- Text already at 200% when the page loads is handled correctly (verified).
- File: app.js:295.
- Fix: also observe `.nav-inner` (or `#nav`) itself.

**H8-12 (low, bug): a slow first load shows a blank page.**
- With /api/* delayed 4 s, `#app` is empty for the whole wait (no skeleton, no `aria-busy`) on /app and other signed-in pages. `render()` waits for `loadSession()` (app.js, end of file).
- Fix: show the app shell or a spinner before `/api/me` resolves.
- Reproduced: yes.

Known items met (not re-reported): mobile menu focus on open; Weaker (formerly Retakes) filter in the viewer; format change in another tab; take-down focus; admin download saves two files.

Note: the working tree has uncommitted changes in lib/*.js, public/js/app.js and public/js/views/account.js that I did not make. My line numbers are from the working tree as it was during the audit.

**Found 18 Nov:**
- **H18-1** (medium, fixed 18 Nov): the "Get all" keep button's credit note ("your $4.50 pick counted") could not wrap: a 320 px phone scrolled sideways (337 px; 504 px at 200% text): the button laid its pieces side by side. Its label is now one wrapping line (320 px at 100% and 200%).
- **H18-2** (medium, fixed 18 Nov): "Retry grading" counted toward the 2 regrades, so repeated unfinished gradings left a dead button ("You can re-grade a shoot up to 2 times"). Retrying a grading that didn't finish no longer counts. Test: showcase-tests.
- **H18-3** (medium-low, fixed 20 Nov at the owner's request: a non-401 /api/me failure shows "We couldn't reach your account just now" with Try again; session-error-tests in layout-ci): any /api/me failure (a 503 storage time-out, offline) leaves the app signed out and auth routes send a signed-in person to /signin with no message (app.js loadSession catch). Fix: on a non-401 error show "Couldn't reach your account" with Try again.
- **H18-4** (low, fixed 20 Nov at the owner's request; review-a11y-tests in layout-ci): /app/review focuses an h1 without tabindex (focus on BODY) after send and delete; a server error on the text isn't announced (no role=alert, no aria-invalid); /app/reviews loses focus when the list repaints.
- **H18-5** (low, fixed 20 Nov at the owner's request: buttons named with the reviewer): owner review buttons read only "Approve"/"Decline"/"Delete" (no reviewer name).
- **H18-6** (low, fixed 18 Nov): with grading unfinished and no earlier grades, the lead line said scores "will appear here once the AI review completes" next to the "grading didn't finish" banner. Open: the banner has no role, so a retry that fails again isn't announced.
- **H18-7** (low, fixed 20 Nov at the owner's request: neutral heading and Try again on join, team, review and owner review pages for 5xx/network errors; the grading banner has role=status): a time-out on the join page shows "This invitation doesn't work"; the team page and /app/review show the time-out message with no Try again.
- **H1207-1** (low, fixed 7 Dec): on the "We couldn't confirm your payment yet" screen (return from checkout to the dashboard, a shoot or the team page, when the confirm fails with a server or network error), focus stayed on the page body, both when it first appeared and after a Try again that failed again; the h1 had tabindex="-1" but was never focused, so keyboard users had to tab through the nav to reach Try again. Now the heading takes focus each time the screen is shown (dashboard.js confirmOnReturn). Test: homepage-tests (layout-ci).
- **H1225-1** (medium-low, fixed 25 Dec): the developing page scrolled sideways at 320 px (or 390 px at 200% text) when the "we'll email <address>" wait text had a long address. The heading column can now shrink and the text wraps the address. Test: paid-screens-tests.
- **H1225-2** (low, fixed 25 Dec): at 200% text the card download button was squeezed to about 21 x 44 px. It keeps its size. Test: paid-screens-tests.
- **H1225-3** (low, fixed 25 Dec): an email change in another tab wasn't picked up (the account signature left out the address).
- **H1225-4** (low, fixed 25 Dec): the header's tooltip kept the old address after an email change. Test: email-change-tests.
- **H1225-5** (low, fixed 25 Dec): "It's right" on the email banner dropped focus to the page body. Focus goes to the heading. Test: email-change-tests.
- **H1225-6** (low, fixed 25 Dec): "All N ZIP" offline fired separate downloads and said the headshots were downloaded. It now says the person seems to be offline. Test: paid-screens-tests.
- **H1225-7** (low, fixed 25 Dec at the owner's request): the team page showed only the header while it loaded; it now shows a placeholder announced as loading. Test: team-pages-tests.
- **H1225-8** (low, fixed 25 Dec at the owner's request): Back with the photo viewer open left the shoot page; the viewer now has its own history entry, so Back closes it, and closing it another way removes the entry. Test: paid-screens-tests.
- **H1225-9** (low, fixed 25 Dec at the owner's request): the team page told a mistyped, unconfirmed address to enter a code that can't arrive; it now shows the "Is your email address right?" banner with Change my email. Test: email-change-tests.
- **H1225-10** (low, fixed 25 Dec at the owner's request): the owner funnel page's code named the Vercel account in its analytics link; the link now comes only from the owner's funnel answer. Test: growth-tests.
Re-confirmed open 25 Dec: H8-01, H8-04 (also "Invite again"), H8-06, H8-11, H8-12, item 105.
- **H8-01, H8-04, H8-06, item 105** (fixed 26 Dec at the owner's request): keyboard focus is kept or moved to a sensible place after Show more (first new card), removing a photo before upload (the next Remove, or the picker), Fill remaining slots and other repaints of the looks picker (a hidden or disabled control no longer counts as found), Develop (the progress heading), closing the selfie-tips dialog, Send for review (the section heading), the reminders box (stays on it), the verify page's results (their heading), the owner's showcase Approve / Don't feature / Delete (the same or next entry), and every team-page repaint started by the admin: remove or add a look, Change, Cancel, Save, Send invites, Cancel invite, Invite again (the heading if the control is gone). The 30 s team refresh finds controls without an id by their data attribute. Tests: paid-screens-tests, team-pages-tests, email-change-tests. Still open: focus on opening the mobile menu, taking down a shared headshot.
- **H8-11** (fixed 26 Dec at the owner's request): on a page shorter than the window, enlarged text didn't collapse the header (the page's size didn't change); the logo's size is watched too. Test: text-resize-tests.
- **H8-12** (fixed 26 Dec at the owner's request): the signed-in app was blank while a slow session check loaded; it shows a placeholder announced as loading. Test: session-error-tests.
- **QA 28 Dec, review of 25-26 Dec**: fixed closing the photo viewer scrolling the results page back up when opened right after a scroll (the page's scroll is saved on its own history entry first; paid-screens-tests); buying one photo from the viewer leaving a Back step that did nothing; the team page taking focus on a direct load (team-pages-tests); the team page's 30 s refresh moving focus to another link (links are found by their address, and only one match counts); the owner's showcase actions focusing the first entry instead of the next one; Re-grade and Retry failed frames dropping focus (items 31, 42); the app's loading placeholder counting as prerendered content (entrance animation skipped). Open: on the locked team page with a mistyped address, the lock line still mentions the code from our email under the banner that says it can't arrive (owner wording question).

