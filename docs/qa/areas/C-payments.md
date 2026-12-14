# C-payments audit (prefix zz-c3, ports 3613/4613/2613), repo d1c7ac7

Method: a stack e2e script (mock Stripe/Meta, 65 checks), an in-process webhook script with a stub Stripe (new prices, every refund/dispute path, 113 refund scenarios), the existing suites (billing-dispute 13/13, billing-deleted 3/3, billing-team-refund 11/11, preview-tests 76/76 against my stack with the free shoot on), and two Playwright runs of the buy page (hosted fallback, plus embedded with Stripe.js stubbed). All zz-c3 scripts are deleted.

## 1. Inventory

| # | Item | How checked | Result |
|---|------|-------------|--------|
| 1 | POST /checkout starter: amount 1450, 3 shoots, value 14.5, success/cancel URL /app | e2e | OK |
| 2 | checkout professional 1950/6 | e2e | OK |
| 3 | checkout executive 2450/12 | e2e | OK |
| 4 | checkout embedded:true gives clientSecret, ui_mode embedded_page, return_url | e2e | OK |
| 5 | embedded:true with no publishable key falls back to hosted | code read (server.js:1731) | OK |
| 6 | returnTo=team goes to /app/team; another value goes to /app | e2e | OK |
| 7 | unknown, empty, `__proto__` or `toString` package gives 400 | e2e | OK |
| 8 | keep/keep-plus with no shoot or another person's shoot gives 400 | e2e + preview-tests | OK |
| 9 | keep-plus checkout at 14.99 returns to the shoot; keep at 8.99 needs a shot | preview-tests | OK |
| 10 | offer for a shoot that is already unlocked (not_preview), not done, or already kept | preview-tests + code read | OK |
| 11 | offer session expires_at 1h | code read billing.js:119 | OK |
| 12 | 10-starts-an-hour checkout limit | e2e | **C3-4** |
| 13 | lastCheckout recorded for packages only | code read | OK |
| 14 | InitiateCheckout Meta value = sale price | e2e (mock-meta) | OK |
| 15 | demo account gets 403 at checkout/confirm; buy page shows "create account" | code read (requireBilling) + buy.js | OK |
| 16 | billing off gives 503 billing_not_configured; wrong-mode key turns billing off | code read billing.js:34-46 | OK |
| 17 | POST /embed-error: logs a 300-character string on one line; object message | e2e | OK |
| 18 | /confirm: invalid id, numeric id → 400 | e2e | OK |
| 19 | /confirm: another account's session → 403 | e2e | OK |
| 20 | /confirm: unpaid session → paid:false, nothing granted | e2e | OK |
| 21 | /confirm: unknown session → 404 clean | e2e | OK |
| 22 | /confirm twice → added 0, appliedAt, no double credit | e2e | OK |
| 23 | /confirm 30/min limit | code read | OK |
| 24 | /sync after confirm: no double grant; picks up a missed grant | e2e + preview-tests | OK |
| 25 | /sync picks up refunds (mock-refund) incl. partial / two packages | preview-tests 4b/4c/4e | OK |
| 26 | sync lease/automatic throttle/history paging/account deleting | code read billing.js:388-438 | OK |
| 27 | webhook bad signature → throws → 400 | unit | OK |
| 28 | webhook 404 without STRIPE_WEBHOOK_SECRET | code read server.js:57 | OK |
| 29 | checkout.session.completed paid → grant | unit | OK |
| 30 | completed unpaid → nothing; async_payment_succeeded → grant; async_payment_failed ignored | unit | OK |
| 31 | completed retried/duplicated → once | unit + billing-deleted | OK |
| 32 | charge.refunded partial/full, repeated | unit | OK |
| 33 | out of order: charge.refunded before the payment is recorded | unit | **C3-3** |
| 34 | dispute created (inquiry warning_*) takes nothing | unit + dispute suite | OK |
| 35 | dispute created (chargeback) + funds_withdrawn: taken once, booked once | unit | OK |
| 36 | dispute closed lost: nothing more | unit | OK |
| 37 | dispute closed won + funds_reinstated: given back once, funnel −amount once | unit | OK |
| 38 | late funds_withdrawn after a win takes nothing | unit | OK |
| 39 | dispute after partial refund; won after partial | dispute suite | OK |
| 40 | disputes not shown as refund notice | unit | OK |
| 41 | payment for a deleted account: recorded, orphaned, flagged, webhook retried OK | billing-deleted | OK |
| 42 | payment for a deleted shoot (offer): recorded, flagged | billing-deleted | OK |
| 43 | redundant offer flags (already unlocked / already kept) | code read + preview-tests | OK (plus a known item) |
| 44 | refund for a deleted account → unpaySeatsOfGoneOwner | team-refund suite | OK |
| 45 | lib/plan.js tiers: demo, owner (needs a confirmed mailbox), paid, trial, none (started / teamMember) | code read + e2e (unconfirmed owner email = paid, counted in the funnel) + unit (owner not counted) | OK |
| 46 | creditLots / creditSource: package lots, oldest spent first | unit + dispute/team suites | **C3-2** |
| 47 | creditsOwed settled by a new purchase | unit | OK (the toast miscounts: **C3-5**) |
| 48 | creditsOwed from refunds reaching seats; settleDebt withdraws invites; invites blocked while owing | team-refund suite | OK |
| 49 | undoDevelopCharge / releaseDeveloping (failed develop, shoot delete, cleanup, account delete) incl. "short" refund case | code read server.js:1121-1131,1369-1371,1600-1606; cleanup.js:110; teams.js:31-48 | OK |
| 50 | Pro-rata to the cent, Starter $14.50 (483/966/1450 thresholds) | unit (every k, four rounding methods) | OK with standard rounding; **C3-1** |
| 51 | Pro-rata Professional $19.50 (325 steps) | unit | OK (all methods) |
| 52 | Pro-rata Executive $24.50 (204/408/612/816/1020/1225/1429/1633/1837/2041/2245/2450) | unit | OK with standard rounding; **C3-1** |
| 53 | one-share boundary (floor −1c removes 0, floor removes 1) | unit | OK |
| 54 | full refund revokes purchase; partial keeps it | unit | OK |
| 55 | refunded keep re-locks the headshot; keep-plus extra looks removed; showcase down | preview-tests 4b + dispute suite | OK |
| 56 | looksAsShoot refund/dispute/win | dispute suite | OK (but see C3-2) |
| 57 | Promo HALF starter/executive: amount 725/1225, discount recorded, revenue & Meta value net | e2e | OK |
| 58 | Promo FREE (no_payment_required): granted, no revenue, no Purchase event, "Order complete" toast | e2e | OK |
| 59 | promotionCode() lookup | code read (used by lib/outreach.js) | OK |
| 60 | stats: purchase revenue cents, buyer once, owner/demo excluded | e2e + unit | OK |
| 61 | stats: refunds counted once per amount, refunded order once | unit | OK |
| 62 | stats: reverseRefund on a won dispute, keeps the ordinary refund | unit + dispute suite | OK |
| 63 | funnel page money display | script (same formatter) | **C3-6** |
| 64 | Meta Purchase value = amount_total/100, USD, event id purchase_<cs>, browser dedupe id | e2e | OK |
| 65 | buy.js: headline per package ($14.50/$19.50/$24.50), unknown package, offer without shoot | browser | OK |
| 66 | buy.js embedded summary: "Was $29/$39/$49, now …", features, guarantee note, other-package links | browser (Stripe.js stubbed) | OK |
| 67 | buy.js Stripe.js fails → embed-error → hosted redirect | browser | OK |
| 68 | return: "Payment received. 12 shoots added" (a banner on the dashboard since 9 Dec; a toast on the shoot and team pages), cancelled toast, reopen within 2 min | browser | OK |
| 69 | views/price.js wasPrice (only when listPrice > price; offers none) | browser + code read | OK |
| 70 | dashboard plan banner "6 shoots available"; "Packages start at $14.50 for 3 shoots" | browser + code read | OK |
| 71 | account "Shoots left", unused-shoot delete warning | browser + code read | OK |
| 72 | refund notice (creditsTaken + looksShootTaken, disputes excluded, seen marker) | unit + code read auth.js:292-299 | OK |
| 73 | /refunds page: example Pro $19.50, $3.25/shoot, refund $16.25 → leaves 0 shoots; full $19.50 revokes | unit (k=1 → 1625 → 0 left) | OK |
| 74 | /refunds "any shoots left from the refunded package are removed" | unit | OK (with standard rounding, C3-1) |
| 75 | /refunds "shared headshot comes down when fully refunded" (incl. team admin) | preview-tests 4b + code read | OK |
| 76 | /refunds offers $8.99/$14.99 not covered (manual policy) | page read | OK |
| 77 | /terms: $8.99 / $14.99; keep-all or any package unlocks the preview | page read vs preview.js unlocksPreviews | OK |
| 78 | /terms "unused shoots don't expire" (no expiry code) | grep | OK |
| 79 | prerendered /refunds and /terms prices match the views | script | OK |
| 80 | billing.js comment uses the old $29 example | read | **C3-7** |
| 81 | Known: keep-plus for a deleted shoot counts in unlocksPreviews; transient looksAsShoot read; stale develop races | — | known |
| 82 | Preview offers at $4.50 / $7.50: amount 450/750, value 4.5/7.5, metadata shoots "0", returns to the shoot | script | OK (5 Nov) |
| 83 | Offer buy page: crossed-out price, screen readers hear "Was $8.99, now $4.50" / "Was $14.99, now $7.50"; links to other offers and packages at sale prices | Playwright | OK |
| 84 | Offer refunds to the cent (450, 750, HALF 225/375): 1c short keeps it; full refund revokes (kept shot, extra looks, previews locked again); funnel refund equals amount | webhook script + sync | OK |
| 85 | Offer revenue and Meta: revenue +450/+750; Purchase 7.5; InitiateCheckout 4.5/7.5 | script | OK |
| 86 | Dispute and team-refund suites re-run at sale amounts (1450/750/483/484/967) | suites | OK |
| 87 | Checkout limit: exactly 30 starts an hour, then 429 | hardening | OK |
| 88 | Checkout limit: refused or failed requests don't count | hardening | fixed 5 Nov (they did, C3-4) |
| 89 | Funnel totals for a net-negative refund period (a won dispute) | hardening (static) | fixed 5 Nov (showed "−$-24.50", C3-6) |
| 90 | Signed-out checkout 401; demo sync does nothing | script | OK |
| 91 | Owner purchases are sent to Meta (Purchase/InitiateCheckout) though left out of the funnel | script | decided 6 Nov: not sent (owner sign-ups neither) |
| 92 | packageId sent as a non-string (["starter"]) is turned into text and accepted | script | harmless, noted |
| 93 | Hosted checkout end to end in a browser: buy page, Stripe, /app toast "6 shoots added", credits 6 | Playwright | OK |
| 94 | A webhook request without a valid Stripe signature (a bot) is logged as a warning, not an error, so it doesn't use up the day's alert emails | billing-dispute-tests | fixed 5 Nov (a live probe at 02:29 sent an alert) |

Items checked on 5 Nov (rotation): 94 (81 + 13 new).

## 2. Findings

**C3-1 (low, owner decision): refunds worked out with the per-shoot price rounded UP leave one shoot on the account.** Reproduced: yes (unit). Executive with k kept shoots, refund 2450 − k×205 (k = 2..11), e.g. k=5 → $14.25 < threshold 1429: the account keeps 1 shoot and the notice says 6 removed, not 7. Starter k=2 refunded at 1450 − 2×484 = $4.82 < 483: nothing is removed. Standard rounding (price − round(k×price/n), or k×$4.83 / k×$2.04) is always fine. The shortfall is the customer's gain of one shoot. Lowest refund that clears all remaining shoots: Starter 14.50 / 9.66 / 4.83; Pro 19.50 / 16.25 / 13 / 9.75 / 6.50 / 3.25; Executive 24.50 / 22.45 / 20.41 / 18.37 / 16.33 / 14.29 / 12.25 / 10.20 / 8.16 / 6.12 / 4.08 / 2.04 (for k = 0, 1, 2, …). Fix: none needed in the code. Either keep this table for whoever issues refunds, or round the threshold at billing.js:261 (`Math.round` instead of `Math.floor`, or allow a tolerance of k cents).

**C3-2 (low, bug): creditLots counts a credit that is not a package's (keep-plus looks that became a shoot, lib/store.js:369) as a package's.** Reproduced: yes (unit). Starter bought, all 3 used, then keep-plus ($14.99) for a preview whose selfies are gone gives 1 credit with looksAsShoot. (a) A Starter chargeback takes that credit (creditsTaken 1, credits 0), although that package's shoots were all spent. (b) Alternatively, a full keep-plus refund leaves the credit (`unassigned` = 0 at billing.js:331, looksShootTaken false), so the customer keeps a shoot they were refunded for. File: lib/plan.js:47-62, billing.js:303,331. Fix: in creditLots, add each unrefunded `looksAsShoot` purchase as its own lot of size 1 (at = its purchase time), so the credit is attributed to the purchase that made it. Legacy-preview accounts only.

**C3-3 (low, bug): a refund (charge.refunded) processed before the payment record exists is dropped.** Reproduced: yes (unit). charge.refunded, then checkout.session.completed gives 3 credits after a full refund. It is repaired only by the next /sync, which runs from the dashboard; /confirm does not reconcile, and /app/new can be reached directly. This happens only if the completed webhook and the confirm both failed before the refund. File: billing.js:245-246. Fix: in fulfil, after granting, run `reconcileRefund(session)` when `session.payment_intent?.latest_charge?.amount_refunded > 0`, or have the webhook's completed branch retrieve the session with `expand: payment_intent.latest_charge` and reconcile.

**C3-4 (low, bug): the checkout limit (10 an hour) counts every request, including rejected ones and every buy-page view.** Reproduced: yes (e2e). After 4 bad-package 400s, 2 keep 400s and 4 real starts, keep-plus got 429. Each /app/buy/* view makes a session, the "Want a different package?" links make another each, and an embedded failure makes 2. A buyer who compares packages a few times is locked out for an hour ("You've started several checkouts…"). File: server.js:1720-1729. Fix: check the package and offer before counting, and record the start only after `createCheckout` succeeds. Possibly also raise the limit to about 20.

**C3-5 (low, bug): the success toast overstates shoots when the purchase settles a refund debt (creditsOwed).** Reproduced: partly. The unit test shows owed 2 + Starter → +1 credit. That confirm returns `added: 3` and the toast says "3 shoots added" is from reading the code (billing.js:211 returns `shoots`, not `shoots - settle`). Fix: return `shoots - settle` from fulfil, or mention "2 settled your team's unpaid seats".

**C3-6 (low, bug): the owner funnel shows "−$-14.50" on a day when a chargeback was won.** Reproduced: yes (the page's formatter). reverseRefund books `refunds: -amount` on the day it is won. funnel.js:92 prints `−${money(d.refunds)}` → "−$-14.50", and the totals show the same if the reversal is the only refund in the period. Fix: `d.refunds > 0 ? −money : d.refunds < 0 ? "+"+money(-d.refunds) + " (dispute won)" : ""`.

**C3-7 (low, bug, doc only): billing.js:257-258 comment still uses the old $29 example** ($9.66 / $19.33 / $9.19). At $14.50 the steps are $4.83 / $9.66 / $14.50. Fix: update the comment. Reproduced: n/a.

Counts: 81 items checked; 0 high, 0 medium, 7 low (1 owner decision, 6 bugs); 1 known item met.

## Added at the nightly re-check, 13 Nov
| Item | Check |
|---|---|
| 95 | Webhook over HTTP: unsigned, wrong secret, tampered body and hour-old replay give 400; a paid event repeated and racing /confirm grants once with one Purchase. |
| 96 | Pay-first end to end: new account has no plan; creating a shoot gives 402; buy; develop uses 1 and records paidBy; partial then full refund; buying again works. |
| 97 | Global Privacy Control: no InitiateCheckout, session marked gpc, no server Purchase. |
| 98 | Returns to /app/team and to the shoot page (keep, keep-plus) show the right toast; the buy page for a kept shot goes back to the shoot. |
| 99 | A refund of a package that settled an earlier debt takes the seat's payment back (C4-1, fixed 16 Nov). |
| 100 | Purchase toast count when the webhook grants first and the buyer owed shoots (C4-2, fixed 16 Nov). |
| 101 | Refund of an older, fully spent package leaves a newer package's shoots alone. |
| 102 | Adaptive pricing: sessions stay in USD; a non-USD event would be booked as USD cents (informational; check the webhook endpoint's API version in Stripe). |
| 103 | The app sends no purchase receipt or refund email; Stripe's receipt setting is the only one. |

## Added at the nightly re-check, 23 Nov
All 103 items above were re-checked on 23 Nov: 98 pass, 5 known (C3-1, C3-2, C3-3, item 81).
| Item | Check |
|---|---|
| 104 | Android Facebook app: the Chrome offer shows before any checkout; the intent link keeps the query and adds from=fb, its fallback is the same page; "Continue here" starts checkout and is remembered in the tab; Facebook on iPhone and plain Android Chrome get no offer; axe clean at 390. |
| 105 | Signed out, /app/buy/<pkg>?from=fb goes to sign-in and back to the buy page. |
| 106 | Embedded summary per package: was $29/$39/$49, now $14.50/$19.50/$24.50; other-package links at sale prices; guarantee note; axe clean at 1280. |
| 107 | keepPlusPrice: one pick $3; a half-price pick $5.25; two picks or $7+ the $0.50 floor; a refunded pick the full $7.50. |
| 108 | A 100%-off code on Executive (like KEEPERTEAM): 12 shoots, no Purchase, not charged, can't review. |
| 109 | A storage time-out that lands during the purchase webhook, confirm or sync: booked once, one Purchase, `added` stored (C23-1, fixed 23 Nov; billing-team-refund-tests). |
| 110 | A storage time-out that lands during a refund: the clean-up (shared headshot, review, invitations, refunds record) still happens on the retry (C23-2, fixed 23 Nov; billing-team-refund-tests). |
| 111 | Confirm fails after payment (server error or offline): "We couldn't confirm your payment yet" with Try again, on the dashboard, shoot page and team page returns (C23-3, fixed 23 Nov; wording and other pages 27 Nov, owner; homepage-tests). |
| 112 | Stripe key mode per environment, including a live key on a local copy (C23-4, fixed 23 Nov). |
| 113 | Hosted checkout carries the branding with the icon; embedded without the icon. |
| 114 | 40 checkouts started at once: exactly 30 succeed. |

**C4-1** low, bug (fixed 16 Nov at the owner's request: a purchase records `paidOff`, the shoots that settled debt; its refund puts that debt back for the earlier refunded packages' seats still on credit (`settledBack`, part of `owedAdded`, so a won dispute returns it); `creditLots` sizes it without those shoots; billing-team-refund-tests). Admin buys A, a member joins (not developed), A refunded (seat unpaid, owes 1), admin buys B (debt settled, seat paid), B refunded in full: seat still paid. lib/billing.js reconcileRefund only re-adds debt for seats whose paidBy is the refunded session. Fix: record how many shoots a purchase settled and let its refund re-add up to that many.
**C4-2** low, bug (fixed 16 Nov at the owner's request: the payment record stores `added`, which `confirm` returns when the webhook granted first; older records return null and show the package's count). dashboard.js passes no count to the purchase note when the webhook granted first, so an admin who owed 2 and buys Starter reads "3 shoots added" but gets 1. Fix: store the added count on the payment record and return it from confirm.
Unverified: a failed or cancelled refund never gives shoots back; a crash between the account update and the funnel booking leaves the sale unbooked; a refunded keep re-locks with no notice; keep then keep-plus gets no credit (owner question); a second dispute after a won one takes nothing.

**Owner decisions 16 Nov:** a paid "Keep your pick" on a shoot counts toward "Keep them all + 2 more looks" on that shoot (net of codes and refunds, never under $0.50; lib/preview.js keepCredits, catalog keepPlusPrice; terms section 2 dated 16 Nov; preview-tests 4f). Stripe receipt emails turned on by the owner (Successful payments, Refunds); before that no receipt was ever sent (receipt_number null on every charge).

Promotion code KEEPERTEAM (16 Nov, owner request): 100% off any package, no use limit, no expiry, for the owner's company; Stripe coupon "Keeper team (free)". Nightly: report its redemption count (GetPromotionCodes code=KEEPERTEAM, times_redeemed).

**17 Nov review of the 16 Nov changes (fixed):** (1) a team seat returned between the debt-settling package and its refund left the admin a free shoot (the returned credit was claimed by no package): reconcileRefund now also takes what the package settled back from unclaimed credits (`settledTaken`, part of `creditsTaken`, so a won dispute returns it); (2) refunding a "Keep your pick" that counted toward a "Keep them all" is logged as an error for the owner (the keep-all stays). Tests: billing-team-refund-tests. Open (low): settleCheck decides "finished" from the shoot as it is later (a re-run or new selfie can make a finished check look unfinished: one usage count given back); /more-looks gives the looks back if adding them timed out but landed; older seats without paidBy can be counted twice in debtSeats; lib/backup-target.js has no time limits; each storage time-out is logged as an error (alert email).

**Found 23 Nov:**
- **C23-1** (low, fixed 23 Nov, owner's go-ahead): a purchase write that times out but lands is granted on Stripe's retry but never booked in the funnel, sends no Meta Purchase and stores no `added`; a later refund is still subtracted (lib/billing.js fulfil `granted`). Fix: treat "purchase already there, payment record not granted" as resumed and book it then.
- **C23-2** (low, fixed 23 Nov, owner's go-ahead; it broke the /refunds promise when it happened): a refund write that times out but lands returns early on the retry, so the shared headshot, the review and open invitations stay and no refunds record is written. Fix: write the refunds record last as a "clean-up done" marker and run the clean-up when it's missing.
- **C23-3** (low, fixed 23 Nov, owner's go-ahead; now "We couldn't confirm your payment yet" with Try again on the dashboard, shoot and team page returns; 27 Nov: not "went through", since Stripe may be down or the payment processing): a confirm that fails after payment shows only "That's taking longer than usual. Please try again." with nothing to retry (the URL is already /app). Fix: keep the session in the URL until confirm succeeds, or say the payment went through with a Try again.
- **C23-4** (low, fixed 23 Nov): a live Stripe key was accepted on a local copy (no VERCEL_ENV), contrary to "test-mode keys only on previews and local copies". Test: env-tests.
Unverified (23 Nov): on Android without Chrome the intent fallback may show the Chrome offer again; a failed showcase/review/invitation clean-up after a refund is logged once and never retried; a funnel booking that lands but times out leaves revenueCounted false; KEEPERTEAM also applies to the keep offers unless restricted in Stripe (owner's decision); receipts go to the email given at the first checkout, which may be unconfirmed.

## Added at the nightly re-check, 14 Dec
All 114 rows re-checked on 14 Dec: pass, or known (C3-2, C3-3, rows 43 and 81); row 12 changed (30 an hour, refused requests not counted), rows 11 and 49 moved lines, row 80 fixed earlier.

**Found 14 Dec (all fixed 14 Dec, tests in team-pages-tests):**
- **C1214-1** (low): an admin who deleted their account with their own "Include me" shoot undeveloped: the give-back was refused once the removal had begun, so that shoot counted as spent and a later refund could mark a colleague's paid seat unpaid. The own seat now goes back before the removal begins.
- **C1214-2** (low): the funnel's net revenue for a period holding only a refund of an older sale read "$-14.50"; now "−$14.50".
- **C1214-3** (low, wording): the admin's own unpaid "Include me" seat was described as a member's (develop refusal "Ask your team admin", the team page's refund note naming the admin). Now said as "your own". Still open: the dashboard's team banner for such a seat (it can't tell the seat is unpaid).
Unverified: the refund alert's "team seat(s) taken but no longer paid for" also counts the admin's own seat.

| Item | Check |
|---|---|
| 115 | Include me charges one credit (none for the site owner); again returns the same shoot; refused while owing (409) or with no credits (402), leaving no row. |
| 116 | Include me and refunds: a full refund puts the own undeveloped seat into debt; a new package settles it; refunding that package puts it back; deleting the own shoot settles it with no free credit; a partial refund takes unused credits first. |
| 117 | Include me and a chargeback: lost puts the own seat into debt, won restores it, a late funds_withdrawn takes nothing. |
| 118 | Include me and admin account deletion: the own undeveloped seat counts as unspent; no colleague's seat is left unpaid because of it (C1214-1). |
| 119 | An own unpaid seat's wording: develop refusal, team page refund note (C1214-3). |
| 120 | Sign-up package box per package and with ?from=fb: name, shoots and headshots, crossed-out full price, "one-time", fits 320 px; none for offers, unknown ids or /app/buy/starterx. |
| 121 | "Payment received." banner: focused, no toast, gone on reload; debt-settling wording; "Order complete." for 100%-off; cancel toast; reopened after 2 min says "already applied". |
| 122 | Funnel net revenue and average order for a period with refunds of older sales (C1214-2). |
| 123 | An email change updates the Stripe customer's email (email-change-tests). |

