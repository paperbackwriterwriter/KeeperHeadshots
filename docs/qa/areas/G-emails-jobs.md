# Area G: emails and scheduled jobs (auditor zz-g7, ports 3617/4617/2617)

Repo /home/user/keeperheadshots @ d1c7ac7. Stack started with a copy of start-stack.sh that also sets CRON_SECRET, ALERTS=on and ALERT_GATHER_MS=3000 (scratchpad/audit/g7-stack.sh), FREE_SHOOT_OFFERED=0. Data dir <temp dir>
Throwaway scripts (all deleted afterwards): zz-g7-mail.mjs (renders every email variant with hostile input), zz-g7-seed.mjs (crafted records for cleanup and reminders), zz-g7-restore*.mjs (backup, deletion, restore), zz-g7-offer.mjs, zz-g7-funnel.mjs, zz-g7-alert.mjs, zz-g7-take.mjs, zz-g7-links.mjs / zz-g7-buylink.mjs (Playwright).
Outputs: scratchpad/audit/g7out/*.out, g7out/buylink-390.png.

Existing suites run against my stack: cleanup 14/14, backup 19/19, backup-retry 13/13, photo-backup 28/28, alert 4/4, blog 61/61, verification 9/9, reset 24/24, verification-delivery 22/22, takeover 11/11, reminder 51/52, team 58/60, growth and showcase crashed. Every failure comes from the suite expecting FREE_SHOOT_OFFERED=1 (ci.sh exports it), not from a bug. (Slip on my part: I started scripts/dev/durable-shoot-tests.js once before I saw that it opens fixed ports 4015, 3215 to 3217 and 2535. It exited within about a minute and left no process behind.)

## 1. Inventory

### Emails (lib/mail.js and callers)

| # | Item | How checked | Result |
|---|---|---|---|
| E1 | Verification, with a code (signup server.js:218, resend :552): trigger, recipient, subject carries the code, log masks the code | script render + live mail via the verification suites | OK |
| E2 | Verification without a code: text and HTML wording | script render | OK |
| E3 | Verification: "code and link work for 3 days" against lib/auth.js VERIFY_TTL (3 days) and the code window (sent day + 3) | code read | OK |
| E4 | Verification From/To: "Keeper Headshots" <hello@>, display name quoted, quotes and angle brackets stripped | live mock-mail | OK |
| E5 | Password reset: sent in the background after a constant response, demo excluded, 3 an hour and 1 a minute | code read + reset suite 24/24 | OK |
| E6 | Reset wording "1 hour and only once" against RESET_TTL and the signature covering the password hash | code read | OK |
| E7 | Team invite: trigger (/api/team/invites, resend), recipient = invitee, Reply-To = admin, link /join/<token> opens the join page | live mock-mail + Playwright | OK |
| E8 | Invite: admin or team name that reads like an address falls back to "Your team admin" / "team" | script render | OK |
| E9 | Invite: "works for 90 days" against INVITE_TTL_DAYS, and a resend restarts the 90 days | code read + cleanup run | OK |
| E10 | Invite: 1 look / several looks wording; an empty look list can't happen (saveTeam requires one) | script render + code read | OK |
| E11 | Invite: 3 emails a day per inbox | team suite | OK |
| E12 | Reminder "develop", needsPackage variant | live cron + render | OK |
| E13 | Reminder "develop", plain | live cron | OK |
| E14 | Reminder "develop", team variant | live cron (r14) | OK |
| E15 | Reminder "checkout": package, sale price ($14.50 from pkg.price), link /app/buy/<pkg> | live cron + Playwright | G7-06 (signed-out link lands on "Create your account") |
| E16 | Reminder "buy" (legacy free shoot, not a preview) | live cron (r15) | OK |
| E17 | Reminder "buy", preview variant | live cron (r16) + render | **G7-01** ("Packages from $29") |
| E18 | Reminders: unsubscribe link + postal address in HTML and text; List-Unsubscribe and List-Unsubscribe-Post headers | live mock-mail | OK |
| E19 | Offer email, 4 variants (usedFree, preview, checked, new) | render + live send | OK (wording depends on the owner typing "30% off", as the placeholder shows) |
| E20 | Offer: unsubscribe link and headers, postal address, signature, replies to hello@ | live send | OK |
| E21 | Offer recipients: confirmed, reminders on, never bought, not on a team, one per canonical inbox, never twice | live send (o1 to o9) | **G7-02** (one half-deleted account aborts the whole send) |
| E22 | Ready email: once per shoot, not for samples, demo, a deleting account, or an unconfirmed address that hasn't paid | code read + suites (verification-delivery, durable) | OK |
| E23 | Ready email: shoot name only to an inbox the account has proved is its own (ownsMailbox) | code read | OK |
| E24 | Ready email variants (graded/ungraded, preview, 1 or many) | render | G7-09 (cosmetic: "Download them" for 1 headshot) |
| E25 | Ready email preview prices against PREVIEW_OFFERS (sale: $4.50 / $7.50, full $8.99 / $14.99) | render + catalog | OK (23 Dec) |
| E26 | Owner alert email (lib/alert.js): batching, Node warnings skipped, subject and text | live (3 alerts during suite runs) + alert suite | OK |
| E27 | Alert limits 4 an hour / 10 a day "across all servers" | script with 8 module instances | **G7-04** |
| E28 | Showcase notification to the owner: only on first offer, plain text, cleaned name, review link /app/showcase | live mock-mail + code read | OK |
| E29 | Contact form email: stored first, plain text, Reply-To = sender, subject/name cleaned (no CR/LF) | live POST with a hostile name | G7-08 (address check lets through characters a Reply-To can't carry) |
| E30 | Contact copy to the sender | code read | none exists (not promised anywhere) |
| E31 | Purchase receipt from the app | code read | **G7-07** (privacy says Resend sends receipts; the app sends none) |
| E32 | HTML escaping of every user-supplied field (name, team, shoot name, discount, until, link) in every variant | render with `<img onerror>`, `&`, quotes | OK (all escaped; links escaped in href) |
| E33 | Plain-text and HTML versions say the same thing | render, side by side | OK |
| E34 | Consistency with the site: guarantee "first package", 4 looks / 8 headshots, one-time payment, sale price | render vs catalog.js | G7-01 |
| E35 | Unsubscribe: page asks for a click first; one-click POST; bad/forged token → 400; deleted account → 404; nothing created for an unknown uid | curl + Playwright | OK |
| E36 | Account-page switch and unsubscribe page wording cover offers too | code read | OK |
| E37 | Every link in sent emails resolves (pricing, shoot, buy, verify, reset, join, unsubscribe, showcase) | Playwright over mock-mail links | OK, except G7-06 |
| E38 | Never to unconfirmed / unsubscribed / deleted where that matters: reminders, offers, ready | live cron + offer run | OK, except G7-02 |
| E39 | sendMail logging masks recipient and code; Resend timeout 15 s; SMTP timeouts | code read | OK |

### Scheduled jobs

| # | Item | How checked | Result |
|---|---|---|---|
| J1 | cronOnly: no or short secret → 404; wrong bearer → 404 | curl | OK |
| J2 | Cleanup: orphan media/shots deleted | crafted sht_g7orphan + cron | OK |
| J3 | Cleanup: draft 91 days deleted with its photos and a cancelled marker; 89 days kept; developed 200 days kept; sample 300 days kept | crafted c1 to c5 + cron | OK |
| J4 | Cleanup: an abandoned draft with a develop charge memo gives the credit back | c2: credits 0→1, memo cleared | OK |
| J5 | Cleanup: abandoned team draft returns the seat (invite "returned", admin +1, member teamSeatReturned) | crafted team + cron | OK |
| J6 | Cleanup: contact messages older than 365 days deleted, 300 days kept | crafted + cron | OK |
| J7 | Cleanup: rate-limit counters (hour, quarter-hour, day names) older than 2 days deleted, current kept; all windows in use are ≥15 min so names always match | crafted + cron + grep of every overLimit/withCounter | OK |
| J8 | Cleanup: invitation older than 90 days expires, token deleted, admin +1; recent kept | crafted + cron | OK |
| J9 | Cleanup: stuck shoot ("checking" > 15 min) advanced to draft with a timeout message | crafted + cron | OK |
| J10 | Cleanup: takeover resume (purges the earlier holder's draft, keeps the new holder's, drops selfies on a developed shoot, clears marker and flag) | crafted + cron | OK |
| J11 | Cleanup: photo-backup maintenance and backup expiry also run here; stale backup alert | code read + backup suites | OK |
| J12 | Cleanup: time budget (180 + 30 + 60 s against maxDuration 300) | code read | G7-10 (team, contact and rate-limit steps have no deadline) |
| J13 | Cleanup: resume cursor, a damaged record doesn't stop the run | cleanup suite | OK |
| J14 | Reminders: windows develop 1–14 d, checkout 1–7 d, buy 2–21 d | reminder suite + crafted r11 (20 d → none) | OK |
| J15 | Reminders: at most two (develop + checkout or buy); second on the next run; nothing twice | two cron runs (r12 got develop, then checkout; third run none) | OK |
| J16 | Reminders: excluded = unconfirmed, invite-confirmed, remindersOff, demo, owner, retake verdict, deleting account | crafted r2 to r6, r17, r18, r19 | OK |
| J17 | Reminders: claim before send, hand back on failure, daily limit + cursor | code read + reminder suite | OK |
| J18 | Backup: completeness of PREFIXES against every storage prefix the code writes | grep of every key prefix + snapshot inspection | **G7-05** (stats/refunds/ and takeovers/ missing) |
| J19 | Backup: snapshot complete, photo copies (61) with manifest, incomplete runs go to backups/incomplete | live cron/backup + suites | OK |
| J20 | Backup: 30-day expiry (capped), 7-day photo copies, erasure markers mirrored | suites | OK |
| J21 | Restore never resurrects deleted data: deleted account, deleted shoot, removed photo | live backup → account delete via API, shoot.remove, deleteMedia → restore --apply --photos | **G7-03** (account's funnel markers and develop claim come back); photos/records otherwise OK |
| J22 | Restore skips expired contact messages; missing-only by default; --overwrite is explicit | backup suite + code read | OK |
| J23 | Restore of a revoked invite token is harmless (team record governs) | code read | OK |
| J24 | Blog sync route (no longer scheduled since 2 Dec; still behind the cron secret): no feed → skipped; sanitizing, unpublish, empty-feed safety, private addresses refused | curl + blog suite (70/70 on 4 Dec) | OK |
| J25 | Shoots cron (/api/cron/shoots): quiet when idle | curl | OK (deeper coverage is in durable-shoot-tests, which I didn't run: fixed ports) |
| J26 | Outreach reviewShoots (owner only, masked emails) | code read | OK |
| J27 | Outreach send: Stripe code checked first, dry run, cap 60 a run, 300 ms pacing, 429 stops | live owner run + code read | OK except G7-02 |
| J28 | Stats funnel: owner/demo not counted, counted once per person, refunds and won disputes | code read | OK |
| J29 | Stats funnelReport date window | script with a faked clock | **G7-11** (DST duplicates/skips a day) |
| J30 | Alerts: on in production or ALERTS=on, off with ALERTS=off, mail-failure path doesn't recurse | code read + alert suite | OK |

Known items met: none of the brief's known items came up in this area.

### Added at the nightly re-check of 9 Nov 2026

All items above were re-checked on 9 Nov: G7-01, G7-06, G7-07, G7-08 and G7-09 confirmed fixed; G7-02 partly (send fixed, dry-run count fixed 9 Nov); G7-03/04/05/10/11 still open (known). New items:

| Id | Item | How | Result (9 Nov) |
|---|---|---|---|
| E40 | Reset email's "set a password" variants (Google, no password) | render + forgot-password on a Google-only account | OK |
| E41 | Checkout reminder link goes through /signin?next= and lands on /app/buy/<pkg> after sign-in | Playwright from mock-mail | OK |
| E42 | Every price in emails comes from the catalog | `grep '\$[0-9]' lib/mail.js` empty; render | OK |
| E43 | Invite email, join page and privacy agree on what the admin sees | render vs join.js and legal.js | Fixed 9 Nov ("or our pick of your best until you do"; no "only") |
| E44 | Team and shoot names are cleaned before reaching subjects; names with nothing visible count as empty | live team name with controls/bidi; suite | Fixed 9 Nov (invisible-only names, tag characters outside flags, old team names on join) |
| E45 | Contact, sign-up and invite addresses refuse list/display-name syntax | live contact "a,b@x.com" → 400 | OK |
| E46 | No customer email on refund, dispute or invitation lapse; the owner learns through alerts | code read | OK |
| J31 | Reminders skip accounts being deleted without raising an alert | seed cancelled/users marker, run the cron | Was an error alert every night; fixed 9 Nov |
| J32 | No develop reminder for a team shoot a refund left unpaid | seed team.unpaid, run the cron | Was sent ("already paid for"); fixed 9 Nov |
| J33 | Team reshoot: an abandoned moved-seat reshoot never returns a spent seat | crafted metas + cron | OK |
| J34 | Takeover markers only for accounts that never paid; resume clears markers for paid or deleted accounts | takeover suite + cron report | OK |
| J35 | Offer dry-run count equals what a send reaches | dry run vs send with an account being deleted | Fixed 9 Nov |

### Added at the nightly re-check of 17 Nov 2026

All 81 items above (E1-E46, J1-J35) were re-checked on 17 Nov: pass, except E22 (G17-3, fixed 17 Nov) and E36 (G17-4, fixed 17 Nov); E31 receipts now come from Stripe (turned on 16 Nov); G7-03/04/05/10/11 still open (G7-10 now measured: with every shoot read stalling, cleanup + takeovers + reminders take about 324 s). New items:

| Id | Item | How | Result (17 Nov) |
|---|---|---|---|
| G-N1 | A storage time-out during the reminder claim or its hand-back doesn't lose the reminder for good | stalling storage harness | G17-1, open |
| G-N2 | A slow mail provider (answer after the 15 s abort) doesn't cause a second send | stand-in Resend replying after 16 s | G17-2, open |
| G-N3 | The cron route still runs reminders and takeovers when one cleanup step times out; each job under a stalled store stays under 300 s | harness + route read | G17-6, open |
| G-N4 | "start" reminder: 2-30 days after buying, no own shoot, not team admins, sent to unconfirmed payers, links /app/new | live cron | OK |
| G-N5 | Review request: paid customers only, from 3 days after the shoot finished, once; not for 100%-off orders, refunds or team admins | live cron + suites | OK |
| G-N6 | Skip-reason log line "[reminders] review not due" | live logs | OK (team admins log "no shoot of their own" nightly, by design) |
| G-N7 | Owner's review notice email (plain text, cleaned name, once a day) | code read | OK |
| G-N8 | Privacy policy, Account page and code agree on the reminder kinds | read all three | Account page said "at most two"; fixed 17 Nov (G17-4) |
| G-N9 | A restore leaves out reviews deleted by the customer or by a refund | restore-backup --apply on a stack | G17-5, open |
| G-N10 | The ready email needs real payment from an unconfirmed address (as E6-01) | pay-first-tests 3c | 100%-off order got it; fixed 17 Nov (G17-3) |
| G-N11 | The keep-pick credit stays out of emails (offers go only to non-buyers) | render | OK |
| G-N12 | Emails at 390 and 1280, light and dark: no overflow (HTML declares color-scheme light) | Playwright | OK |

### Added at the nightly re-check of 4 Dec 2026

All 93 earlier items re-checked on 4 Dec against d8a17d8 (OK unless noted below; G7-03, G7-04, G7-05, G7-11 and part of G7-10 still open).

| # | Item | How checked | Result |
|---|---|---|---|
| G-N13 | vercel.json crons: cleanup 09:13 UTC, backup 03:43 UTC, shoots every minute; each path exists and needs the cron secret; no blog job | read + curl each; hardening-tests | OK |
| G-N14 | A team give-back due is finished by the nightly clean-up (finishGiveBacks): link deleted, admin's shoot back, reported once | crafted invite + cron | OK |
| G-N15 | Refund while a give-back is due (reconcileRefund finishes give-backs first); no customer email | billing-team-refund suite 30/30 + code | OK |
| G-N16 | Invite charge list (inviteCharges) doesn't change invite recipients or wording | code + live invite | OK |
| G-N17 | Owner offer "until"/"discount" with CR/LF and HTML: escaped in the HTML body | live | OK |
| G-N18 | Invite email with a long unbroken admin name at 390 px | Playwright | Fixed 4 Dec (G4-1) |
| G-N19 | Stored Soro articles (blog/…) in the nightly backup | PREFIXES + snapshot | Resolved 4 Dec: the articles are now part of the site (G4-2) |
| G-N20 | README's reminder description matches lib/reminders.js | read | Fixed 4 Dec (G4-3) |
| G-N21 | With SORO_FEED_URL unset, the blog reads no storage: only the site's articles; a storage outage leaves the blog normal and cached | blog-tests | OK (owner, 9 Dec: the 7 Dec question answered) |

**Found 4 Dec:**
- **G4-1** (low, fixed 4 Dec): the last block of every email (the invite's note names the admin) had no word wrapping, so an admin name of 30+ unbroken wide letters widened the invitation past a phone screen (390 px: 431 px at 30, 972 px at 80). Now it wraps like the blocks above it. Test: hardening-tests (invite with a long unbroken name).
- **G4-2** (low, resolved 4 Dec at the owner's choice: the 22 articles and their covers were copied into the site, lib/soro-posts.js and public/blog-covers/, verified identical to the live pages): lib/backup.js PREFIXES has no blog/, so the 22 stored Soro articles (blog/index.json, blog/posts/*, blog/img/*) are in no backup; with Soro discontinued they can't be fetched again.
- **G4-3** (low, docs, fixed 4 Dec): README said "at most two reminders per account, ever" and "never to unconfirmed"; the code sends up to four kinds (develop, checkout or buy, start, review), and develop, start and review also to paying unconfirmed customers. Also fixed: coverage.md still listed the blog sync among scheduled jobs; server.js cron comments.

### Added at the nightly re-check of 23 Dec 2026

| # | Item | How | Result |
|---|---|---|---|
| G-N22 | Team reminder email (POST /api/team/invites/:id/remind): current address, Reply-To the admin, stop link + List-Unsubscribe(-Post) + postal address in HTML and text, names escaped, 4 parallel requests send one email, counts toward the 3-a-day invite-mail limit, remindersOff 409, not for the admin's own row / open invite / deleted member | live script + mock mail | OK |
| G-N23 | Team reminder stage wording (joined / uploading / checked); a checked set under MIN_CHECK_SCORE doesn't say "press Develop"; "about 15 minutes" matches the studio | render + code | OK |
| G-N24 | Email-change code email: only to the new address, code masked in the log, "24 hours" = EMAIL_CHANGE_TTL_MS, link /app/account, no code if another account holds the address | live + email-change-tests | OK |
| G-N25 | "Your email was changed" notice: only to the old address and only if it was confirmed; new address escaped and wraps at 320 px | live + render | OK |
| G-N26 | Every email at 320 and 375 px, light and dark emulation, with 80-character unbroken user values: nothing overflows | render + Playwright | OK |
| G-N27 | A team member's daily develop reminder doesn't promise to be the only one, since the admin can also remind them | pay-first-tests | Fixed 23 Dec (G1223-1) |
| G-N28 | The backup snapshot covers prefixes added since 4 Dec (teams/gone/, users/deleted/, cancelled/reviews/) | key templates + snapshot | OK (G7-05 still open) |
| G-N29 | The privacy policy's email-provider list names every customer email | legal.js | Note: the "your email was changed" notice falls under account emails, not named |

## 2. Findings

**G7-01 (medium, bug): the preview "buy" reminder quotes the old package price.**
Repro: zz-g7-mail.mjs `reminderEmail({kind:"buy", preview:true})`. A live cron run sent it to r16preview. Text: "Want more shoots? Packages from $29 include it too". HTML: "Packages with more shoots start at $29 and include it too." The site sells Starter at $14.50 (catalog.js PACKAGES, FROM_PRICE). At the sale price, a 3-shoot package ($14.50) costs less than "keep all + 2 looks" ($14.99), so the email steers people to the worse deal and contradicts the pricing page.
File: lib/mail.js:245 and :252. Fix: use `FROM_PRICE` from catalog.js (as the checkout variant already uses pkg.price), or drop the price. Reproduced: yes.

**G7-02 (medium, bug): one half-deleted account aborts the owner's offer send.**
Repro: zz-g7-offer.mjs. Create a recipient, write `cancelled/users/<uid>.json` (the state an account deletion leaves if it fails partway), then POST /api/owner/offer {send:true}. Result: 9 emails go out, then HTTP 410 "This shoot or account has been deleted." The report counts are lost and nobody after that account is emailed. Every later send stops at the same account. The dry run also counted it as eligible.
Cause: lib/outreach.js:151 `users.update` throws 410 from userWrite and isn't caught (the send's try/catch starts at :177). allUsers/offerFor never check accountDeleting.
Fix: skip accountDeleting accounts in offerRecipients, and wrap the claim in try/catch (continue on a 410). Reproduced: yes.

**G7-03 (low, bug): a restore brings back a deleted account's per-person records.**
Repro: zz-g7-restore.mjs and zz-g7-restore2.mjs. Sign up, add a shoot with a develop claim and funnel steps, back up via /api/cron/backup, delete the account via /api/account/delete (which deletes `stats/seen/*/<uid>.json`, server.js:1672), then run `restore-backup.js --apply --photos`. Restored: `stats/seen/{signup,checked,developed,buyer}/<uid>.json` and `claims/develop/<sid>.json` (which holds the userId). Everything else (user, email index, shoots, idx, photos) is correctly skipped as erased.
File: lib/photo-backup.js:301 (recordErased's regex leaves out stats/seen and claims/develop). Fix: treat `stats/seen/<step>/<uid>` and `claims/develop/<sid>` as erasable by uid/sid. Reproduced: yes.

**G7-04 (low, bug): the alert caps aren't shared across servers as the comment says.**
Repro: zz-g7-alert.mjs. Load 8 independent copies of lib/alert.js (like 8 instances) on one store; each notes an error and flushes at once. Result: 8 alert emails, against a cap of 4 an hour. flush() reads the counter, sends, and only then counts (lib/alert.js:89–108), so instances flushing together all pass the check. An outage that hits every instance is exactly when this happens, and it can use up the daily allowance that sign-up emails need.
Fix: reserve atomically first (`withCounter`, n<cap → n+1), and hand the slot back if the send fails. Reproduced: yes (in-process instances).

**G7-05 (low, bug): the nightly backup leaves out two prefixes.**
`stats/refunds/` (6 on disk, 0 in the snapshot) and `takeovers/`. After a restore, the next refund webhook for an already-refunded order counts its whole refunded amount again in the funnel (recordRefund's delta starts from 0). An unfinished takeover purge (its plan of the earlier holder's photos) is never resumed, because resumeTakeovers lists only `takeovers/`.
File: lib/backup.js:24. Fix: add "stats/refunds/" and "takeovers/" to PREFIXES. Reproduced: yes for the snapshot contents; the consequences are from code reading.

**G7-06 (low, bug): the checkout reminder's "Finish checkout" link opens the sign-up page.**
Repro: Playwright on /app/buy/professional while signed out (g7out/buylink-390.png). It redirects to /signup?next=… with "STEP 1 OF 3 / Create your account". The email goes only to people who already have an account. A "Sign in" link is lower down.
File: public/js/app.js:201 (/app/buy/ sends guests to signup). Fix: link the reminder to `/signin?next=/app/buy/<id>`, or send /app/buy/ to signin when the visitor came from an email. Reproduced: yes.

**G7-07 (low, owner decision): the privacy policy says Resend sends receipts, but the app sends none.**
public/js/views/legal.js:73 lists "receipts". lib/notify.js:21 also says "their receipt goes there too". No receipt or purchase-confirmation email exists in lib/ or server.js; any receipt would come from Stripe's own dashboard setting. Fix: add a receipt email, or change the wording to "Stripe sends receipts". Code read only.

**G7-08 (low, bug): the contact form accepts addresses that can't go in a Reply-To.**
Repro: POST /api/contact with email "eve,other@x.com" (one @, so it passes). The mail went out with `Reply-To: "…" <eve,other@x.com>`. `<`, `>`, `,` and `;` all pass the check at lib/contact.js:35, and the same pattern is used by server.js:149 and lib/teams.js isEmail. Real Resend is likely to reject such a reply_to with a 422, which would then return 502 "We couldn't send your message" for a message that was already stored.
Fix: refuse `[<>,;"()\[\]\\]` in addresses. Reproduced: yes for the header (the mock accepts it).

**G7-09 (low, cosmetic): the ready email for a single headshot says "Download them as portraits, squares for LinkedIn, or both."**
File: lib/mail.js:328. Fix: "it" when count === 1. Reproduced: yes (render).

**G7-10 (low, bug): parts of the daily clean-up have no time limit.**
Team-invite expiry (lib/cleanup.js:130), contact and rate-limit listing (:115, :121), and step 6's per-shoot getMeta loop before its deadline check don't watch the 180 s budget. After that, takeovers (30 s) and reminders (60 s) run against maxDuration 300 s. On a large store the function can be killed before the reminders run or the state saves. Code read only.

**G7-11 (low, bug): the owner's funnel window repeats or skips a day near daylight-saving changes.**
Repro: zz-g7-funnel.mjs. With now = 2026-11-02T05:30Z (11:30 pm Chicago on the 25-hour day), the rows hold 2026-11-01 twice. The same happens at 11:30 pm local on later days (e.g. Nov 9) for the rest of the 30/90-day window, so totals double-count that day and the window is one day short. At 12:30 am on 15 Mar 2027 a date is skipped. Cause: lib/stats.js:80, `day(Date.now() - i*DAY_MS)`. Fix: step through calendar dates (date arithmetic on the YYYY-MM-DD string). Reproduced: yes.

Counts: 69 items checked (39 email, 30 job). Findings: 0 high, 2 medium (G7-01, G7-02), 9 low (one of them an owner decision, G7-07).

**Found 17 Nov:**
- **G17-1** (low, fixed 20 Nov at the owner's request: the claim carries a run stamp, re-read after a failed write; a failed hand-back is logged as an error): a storage time-out while claiming a reminder, or while handing a failed one back, leaves it recorded as sent; that customer never gets it (lib/reminders.js claim and hand-back). Fix: on a failed claim re-read and hand back; log a failed hand-back as an error.
- **G17-2** (low, fixed 20 Nov at the owner's request: lib/mail.js marks definite refusals; reminders and offers are handed back only on those, an unconfirmed send stays recorded): a mail provider that accepts but answers after the 15 s abort gets the reminder handed back and sent again the next night (lib/mail.js, lib/reminders.js; lib/outreach.js has the same pattern). Fix: hand back only on a definite refusal, or send an idempotency key.
- **G17-3** (low, fixed 17 Nov): an unconfirmed address whose only order was 100% off got "Your headshots are ready" (lib/notify.js counted any purchase); now real payment, as E6-01. Test: pay-first-tests 3c.
- **G17-4** (low, fixed 17 Nov): the Account page said "At most two reminders, ever" and listed four; now "At most one of each reminder", as the privacy policy (16 Nov).
- **G17-5** (low, fixed 20 Nov at the owner's request: removing a review writes cancelled/reviews/<uid>.json {at}; recordErased skips an older backed-up review; backup-tests): a restore from backup brings back a review the customer deleted, or one removed by a refund (only deleted accounts are guarded). Fix: an erasure marker on review removal, checked by recordErased.
- **G17-6** (low, fixed 20 Nov at the owner's request: each cleanup step is guarded and named in failedSteps; the cron route gives cleanup, takeovers and reminders each a hard stop (175/35/70 s + 10 s) and always runs all three; cleanup budget 150 s; reminder- and cleanup-tests): one timed-out storage call in the cleanup's listing steps stops that day's takeover resume and reminders (server.js cleanup route has no catch around runCleanup; lib/cleanup.js steps unguarded). Fix: catch runCleanup like the next two steps; guard each step.
Unverified (17 Nov): a timed-out team read counts a seat as paid in the develop nudge; the review clock follows the shoot's updatedAt; reviewSkipReason doubles nightly shoot reads; a non-410 claim error stops the whole offer send (as G7-02); a backup night could pass 300 s on a very slow store.
- **G1223-1** (low, fixed 23 Dec): a team member's develop reminder said "This is the only reminder we'll send about this shoot", but the team admin can send reminders too (since 17 Dec). The team version now says it's the only automatic one and the admin may also remind them. Test: pay-first-tests.
