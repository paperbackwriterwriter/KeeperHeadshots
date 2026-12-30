# B-shoots audit (auditor b2, ports 3612/4612/2612, commit d1c7ac7)

Method: own API scripts (zz-b2-t1..t10, since deleted), existing suites run against my stack (check-gate 28/28, reshoot 29/29, api-e2e ok, retake-flow browser 15/15, render-race ok, slots-test ok, team-tests 29 PASS until its FREE=1-only section), Playwright walkthrough (zz-b2-ui), store manipulation for stuck states, mock switches MOCK_QA_FAIL=all, MOCK_FAIL_EVERY=1, MOCK_QA_TIGHT=1, MOCK_DELAY_MS, mock killed mid-check, app kill -9 mid-develop. Not run: durable-shoot-tests.js (fixed ports 4015/3217/3218).

## 1. Inventory

| Item | How checked | Result |
|---|---|---|
| GET /api/shoots anon 401 | script | OK |
| GET /api/shoots limit validation (0,49,abc,1.5,-1) | script | OK (400) |
| GET /api/shoots cursor paging, bad cursor, other user's cursor, array cursor | script | OK |
| GET /api/shoots excludes deleted shoots | script | OK |
| GET /api/shoots joinedTeam backfill | code read | OK |
| GET /api/shoots/:id bad id / other user 404 | script | OK |
| GET /:id live shoot advances (no jobId upgrade, review w/o worker) | script (store edit) | OK |
| jobId never exposed in responses | script | OK |
| dropSelfies hidden via shown() | code read | OK |
| POST /api/shoots tier none -> 402 choose package | script | OK |
| POST /api/shoots unverified + paid allowed | script | OK |
| POST /api/shoots demo 403 | code read (demo signin route n/a locally) | OK |
| POST /api/shoots name sanitise/trim 60 | script | OK |
| POST/PATCH name given as object | script | B2-5 |
| MAX_DRAFTS 20 -> 409 | script | OK |
| Default name "Shoot No. NN" | script | OK (counts all shoots incl. deleted gaps; cosmetic) |
| POST selfies: missing / gif MIME / gif, svg, tiff bytes | script | OK (400) |
| POST selfies garbage bytes | script | OK (400 readable) |
| POST selfies truncated JPEG | script | B2-1 |
| POST selfies <256px | script | OK |
| POST selfies 59 MP PNG bomb (187 KB) accepted fast; 64 MP refused | script | OK |
| POST selfies forged 30000x30000 JPEG header | script | OK (400) |
| POST selfies HEIC/AVIF | script | AVIF labelled jpeg accepted and converted (harmless); HEIC (HEVC) not decodable by sharp -> 400; browser converts on Safari, clear message elsewhere (code read) |
| POST selfies WebP, EXIF rotation | script | OK |
| POST selfies 8 parallel -> capped at 6, no orphan media | script | OK |
| POST selfies after develop 400; upload rate limit 150/h | script / code read | OK |
| POST selfies resets check to draft | script | OK |
| DELETE selfie: unknown 404, ../ 404, other user 404, last photo 400, after develop 400, check re-indexed | script | OK |
| /check no selfies 400, parallel double check one 409 | script | OK |
| /check sample 400 "read-only" / developed 409 | script | OK (sample answer 400 since the read-only sample change; re-checked 11 Dec) |
| /check tier none (started) 402 | script | OK |
| /check paid: checkDay counted once; daily cap 40 -> 429 and status restored | script | OK |
| /check retake refund (paid & free mailbox), refunded flag, override recount | script + check-gate-tests | OK |
| /check free allowance, per mailbox, extra-before-shoot daily, free shoot used | check-gate-tests (FREE=1) | OK |
| /check AI failure -> error banner, status restored, counts refunded | script (mock killed) | OK |
| /check on shoot stuck in "checking" | script | Fixed 30 Dec (B2-7): a stuck check is taken over; the clean-up also resets one |
| /check deleted mid-run | script | OK server-side (response {shoot:null}; only reachable from another tab) |
| /check reshoot free checks (3) / team seat not spending free checks | reshoot-tests, team-tests | OK |
| /generate no check, blocks <65 even with override, 65-75 needs override | script | OK |
| /generate looks: none, non-array, invalid ids, nulls, 5 looks, dupes deduped | script | OK |
| /generate charges 1 credit, paidWith/paidBy, u.developing cleared, developed flag | script | OK |
| /generate x3 parallel -> one charge | script | OK |
| /generate no credits 402, claim removed, works after buying | script | OK |
| /generate again 409 | script | OK |
| /generate team looks forced, team unpaid 402 | team-tests + code read | OK |
| /generate reshoot: original looks forced, no charge, reshoot_used marking | reshoot-tests + script | OK |
| /generate free shoot (legacy): looks<=2, free_used | check-gate/reshoot-tests (FREE=1) + code read | OK |
| Stale develop claim takeover | code read | known (ms race listed) |
| /more-looks: none 400, existing look 400, > have 400, >4 looks 400, parallel one wins, credit consumed, regrade after | script | OK |
| /more-looks no selfies 409 | code read | OK |
| /resume: live 409, nothing 400, 3 retries then 429 resume_limit | script | OK |
| /resume within 15 s of last on an error shoot | script | B2-4 |
| /resume refunded package 402 / no selfies 409 | reshoot-tests + code read | OK |
| /reshoot: nothing held 400, held for likeness (QA_FAIL=all) 201, same returned again, reshoot of reshoot 400, used 409, refunded 402, original deleted -> ordinary shoot | script + reshoot-tests | OK |
| /review: generating refused, 202, double click counted once, keeps own pick, 3rd -> 429 | script | OK |
| PATCH: empty name 400, rename, bad pick 400, pick sets cover, clear pick restores AI best, other user 404 | script | OK |
| DELETE at draft, checking, checked, generating, reviewing, done, error | script | OK (no media/shots/jobs/meta left, slots released) |
| DELETE releases extraLooks, kept, reshoot link, team seat | script + reshoot/team tests | OK |
| POST /api/internal/shoot-worker: empty, bad sig, expired, non-ASCII sig 404; signed 202 | curl | OK |
| GET /api/cron/shoots: no/wrong secret 404, ok 200 report | curl | OK |
| pipeline QA retakes (3 attempts) & all held back -> QA_ALL_FAILED | script MOCK_QA_FAIL=all | OK |
| pipeline render outage (FAIL_EVERY=1) | script | B2-3 (also known: outage uses retries) |
| square widening (QA_TIGHT) 1:1 <=1024, removed with shoot | script | OK |
| render slots site-wide queueing ("next in line") | slots-test, render-race | OK |
| stale check / stale render lease / stale review recovery | script (store edits) | OK |
| durable job after app crash, no browser | script (kill -9) | OK; fixed 30 Dec (B2-6): interrupted frames are queued again once |
| selfies purge on finish (dropSelfies) | code read | OK |
| shoot-list catalog (deleted entries filtered) | script | OK |
| Client: new shoot upload, thumbs, auto check, looks fill, tally, develop progress, proofs, viewer, downloads, pick, dashboard card, delete | Playwright (390px) | OK, no page errors |
| Client: wide photo (panorama) upload | Playwright | B2-2 |
| Client: retake flow, continue anyway, replace marked photos | retake-flow-tests | OK |
| Client: reshoot banner / tips dialog | code read + reshoot data | OK |
| Client: viewer/filters/download-format/focus issues | - | known (listed in brief) |
| dashboard.js plan banners / shoots list | Playwright + code read | OK |
| Team reshoot (B-N1): made, same one returned when asked again, develops in the team's looks, nothing charged to member or admin | reshoot-tests | OK (4 Nov) |
| Team member's free retry on a failed team shoot (B-N2) | script | OK |
| Team reshoot photo checks (B-N3): 3 free, then 402 with a reshoot message | reshoot-tests | fixed 4 Nov (said "start your first shoot") |
| Team reshoot after the admin's package was fully refunded (B-N4): 402 | reshoot-tests | OK |
| Admin's team page shows and downloads the reshoot's pick; a stranger gets 404 (B-N5) | reshoot-tests | OK |
| Member deletes the failed original after the team reshoot is done (B-N6): admin keeps the headshot | reshoot-tests | fixed 4 Nov (owner's decision: the reshoot takes over the seat) |
| Member deletes the original before the team reshoot develops (B-N7): the reshoot becomes the team seat and develops free | reshoot-tests | fixed 4 Nov (owner's decision) |
| Studio for a failed team shoot: reshoot banner, tips dialog, free retry; team reshoot draft and dashboard at 390px (B-N8) | Playwright | OK |
| Fixed audit bugs kept as checks (B-N9): truncated JPEG 400; too-narrow photo named; outage gives a whole-shoot message; quick retry 429 retry_soon; non-text name | hardening, Playwright | OK |
| /check during an AI outage: 502, status restored, checkDay given back (B-N10) | script (mock stopped) | OK |
| Delete during a running check: {shoot:null}, nothing written back (B-N11) | script | OK |
| Stale render lease becomes a "Rendering timed out" frame and the shoot settles (B-N12) | durable suite | OK |
| Square widening can attach after "done" and the ready email (B-N13) | script | OK (owner question) |
| App killed mid-develop with no browser open: finishes in about 6 min with timed-out frames (B-N14) | script | Fixed 30 Dec (B2-6): every frame finishes; a frame that dies twice still fails |
| durable-shoot-tests (needs FREE_SHOOT_OFFERED=1) and dashboard-history-tests (bind port 0) via port-shifted copies (B-N15/16) | suites | OK |
| render-race and slots-test on two servers sharing one store (B-N17) | suites | OK |
| AVIF bytes sent as JPEG accepted and stored as JPEG (B-N18) | script | OK |
| Adding extra looks resets the shoot's free retries (B-N19) | code read | decision: kept (4 Nov) |
| A headshot shared from a free reshoot comes down on a full refund of the original's package (own and team) | reshoot-tests | fixed 4 Nov (it stayed) |

Items checked on 4 Nov (rotation): 93 (74 + 19 new).

## 2. Findings

**B2-1** low, bug. Truncated/corrupt JPEG whose header parses returns 500 "Something went wrong" and logs a stack (prod error alert email). Repro: POST /api/shoots/:id/selfies with the first third of a valid JPEG as data:image/jpeg. Server log: "VipsJpeg: premature end of JPEG image at ingestSelfie (lib/pipeline.js:51)". Fix: wrap the decode at lib/pipeline.js:51 in try/catch and throw AIError("That file isn't a readable image.", {status:400}). Reproduced: yes.

**B2-2** low, bug. Browser checks the 256px minimum before downscaling to 1600px long side (public/js/views/studio.js toJpegDataURL ~1366-1378). A wide photo (e.g. 3000x400) is accepted as a thumb, sent as 1600x213, server refuses "too small", and the whole upload is aborted and the new shoot deleted; the toast doesn't say which photo. Repro: Playwright, upload a normal selfie + 3000x400 JPEG, click Check my photos -> stays on /app/new, toast "That photo is too small", 0 shoots. Fix: check min side after scaling (or scale so the short side stays >=256), and name the file. Reproduced: yes.

**B2-3** low, bug (copy). When every frame fails for a non-QA reason (render outage), the shoot-level error is the frame message "This frame couldn't be developed. Retry it in a moment.", shown as the develop page subtitle. Repro: MOCK_FAIL_EVERY=1, develop -> shoot.error as above. lib/pipeline.js:434-435 only rewrites QA_FAILED. Fix: map any frame error to a whole-shoot message ("None of the headshots could be developed. Retry them; retries are free."). Reproduced: yes.

**B2-4** low, bug. /resume on a shoot that is already back in "error" within 15 s of the previous resume returns 409 "This shoot is still in progress." (server.js:1215 resumeStartedAt guard). Happens when frames fail fast (outage, QA fails quickly). Repro: QA_FAIL=all, resume, wait for error (<15 s with fast mock), resume again -> 409. Fix: apply the 15 s guard only while LIVE, or say "A retry just started; try again in a few seconds." Reproduced: yes.

**B2-5** low, bug. POST /api/shoots {name:{a:1}} creates a shoot named "[object Object]"; PATCH same (server.js:780, 1335). Fix: accept name only when typeof === "string". Reproduced: yes.

**B2-6** low, owner decision. After an instance dies mid-render, its in-flight frames sit "rendering" until the 6-min lease expires, then become "Rendering timed out — retry this frame." errors; the shoot completed ~6 min later with 2 failed frames that need a manual (free) retry. Repro: kill -9 app 3 s after develop, restart, no browser -> done in 375 s, 2 timed-out frames. lib/pipeline.js:353-370 (LEASE_MS). Option: put timed-out frames back to pending once (automatic retry) instead of error. Reproduced: yes.

**B2-7** low, bug. POST /check on a shoot stuck in "checking" past the lease is refused 409 "A photo check is already running" by the route's early status check (server.js:879), so beginCheck's staleRun takeover (lib/pipeline.js:75) is dead code; recovery only happens through a GET poll (advance). Repro: set status checking with checkStartedAt 10 min old, POST /check -> 409. Fix: drop the early 409 or let it through when stale. Reproduced: yes (low impact: the studio page polls GET and recovers).

Counts: ~95 inventory items checked; findings: 0 high, 0 medium, 7 low (6 bug, 1 owner decision).

## Added at the nightly re-check, 12 Nov
| Item | Check |
|---|---|
| B-N20 | Storage calls on the shoot path (blob get/head/put/list/del and the body read) have a time limit. Done 16 Nov (owner): 20 s per Blob call plus 1 s/MB for bodies (max 120 s), reads retried once, writes not; the SDK's own retries are cut off by a plain abort (storage-queue-tests). |
| B-N21 | A cron or worker run ends below maxDuration (about 280 s) whatever happens; the 290 s job lease does not outlive the function. |
| B-N22 | A dead review worker is re-claimed within about 5 minutes (today: after the 6-minute sweep, with "Grading timed out" though frames are fine; B3-3). |
| B-N23 | /more-looks killed between taking the paid look and adding the looks returns the credit or completes (B3-2; done 16 Nov: u.addingLooks record, settled by the user's next request after 6 min; interrupted-take-tests). |
| B-N24 | /check killed mid-run returns the free check (B3-4; done 16 Nov: u.checking record and mailbox holds; interrupted-take-tests). |
| B-N25 | Free retry within 15 s of the last: 429 retry_soon asserted in a suite (done 11 Dec: reshoot-tests section 12). |
| B-N26 | Reshoot and other derived shoot names are whole-character and cleaned (no lone surrogate). Fixed 12 Nov. |
| B-N27 | Photo viewer at 844x390, 780x360, 640x400: the download button and Prev/Next are reachable without scrolling the panel (B3-5: settled by the 9 Dec pinned bar, checked 11 Dec on a real shoot; paid-screens-tests). |
| B-N28 | axe label-content-name-mismatch on the looks page (fixed 12 Nov). |
| B-N29 | Photo-check and button row at 641-720 px: no three-and-one wrap (B3-6). Since 9 Dec the check page has a quiet tools row and the pinned next step, so no such row; the results download row wraps 1+2 at 641-720, which is fine (11 Dec). |
| B-N30 | Team shoot's team name and shoot names with invisible characters are cleaned in the list and the shoot page. |

## Added at the nightly re-check, 21 Nov
All rows above (inventory and B-N1 to B-N30) were re-checked on 21 Nov: pass or known (B2-6, B2-7, B3-1 rest, B3-3, B3-5, B-N13, B-N19 decision). B-N25's behaviour passes but no suite asserts it yet (B21-2).
| Item | Check |
|---|---|
| B-N31 | Partial grading: "Avg. likeness" uses only graded frames (B21-1, fixed 21 Nov); sort order and filters likewise (sorting an ungraded frame last is fine). |
| B-N32 | A suite asserts /resume within 15 s -> 429 retry_soon, not counted; a double click counts once (B21-2, done 11 Dec: reshoot-tests section 12). |
| B-N33 | /check during an AI outage: checkDay back to 0 and no u.checking record left (extends B-N10). |
| B-N34 | Keep-plus on a legacy preview: extra looks develop, all frames regraded, resumes reset; square and every size 200; a selfie's size 404; a stranger 404. |
| B-N35 | Retry grading after the stale-review sweep ("Grading timed out") doesn't use a regrade. |
| B-N36 | Viewer on a legacy preview: "Download this photo" (keep) only, to /app/buy/keep with the shoot and shot; media at most 1024 px with no-cache. |
| B-N37 | A /resume and a regrade started at the same moment don't leave frames pending on a done shoot with no Retry (unverified, millisecond race). |
| B-N38 | A develop whose plan write times out but lands doesn't refund the charge (unverified; same class as C's /more-looks item). |

**B3-1** (done 16 Nov at the owner's request: storage time limits in lib/storage.js; photo check and grading have a 150 s budget in lib/ai.js. Still open: a whole-run deadline, B-N21, and lib/backup-target.js's own Blob calls. Cause of 10 Nov still not proven; the Blob SDK retries a TimeoutError up to 10 times with growing pauses, which fits.) No time limit on storage calls (lib/storage.js) or on photo-check and review AI calls (lib/ai.js, SDK default 120 s with one retry); a hung call becomes a 300 s kill, which fits 10 Nov. Recovery after a kill is by the 6-minute sweeps. Option: `abortSignal` on every blob call plus a run deadline of about 280 s.
**B3-2** low-medium (done 16 Nov, with B3-4). /more-looks takes the paid look before adding looks, with no recovery record (millisecond window). **B3-3** low. A dead review worker's claim isn't retaken for 6 minutes. **B3-4** low. /check counts the free check before the AI call and returns it only in the catch. **B3-5** low UX. Viewer panel scrolls at phone-sideways heights; download button half cut off. **B3-6** cosmetic. Button row wraps 3+1 at 641-700 px.

**17 Nov (owner report):** a finished shoot showed a write-up but "0 keepers, 0.0 likeness" and "Not graded yet" on every frame: the grading returned no grade matching the shoot's frame numbers (cause not shown in the logs). lib/pipeline.js now treats a grading with no matching grades as unfinished (reviewError, "Retry grading"; earlier grades kept) and logs the frames returned. Test: showcase-tests (mock /mock-review-empty).

**18 Nov review of the 17 Nov grading change (fixed):** a grading with grades for only some frames counted as finished (ungraded frames dragged the page's average down, missing from filters): it now keeps the grades that came back, logs the missing frames and shows "N of your headshots weren't graded" with Retry; retrying a grading that didn't finish no longer uses up one of the 2 regrades. Tests: showcase-tests (mock /mock-review-partial). Open (low): after a failed regrade the dashboard cover switches to frame 01 while the old grades stay; the schema allows an empty grades list (minItems 1 would prevent it); likely causes of empty grades: the model writing the summary but declining per-frame likeness judgments, or renumbering frames when some failed (gaps such as 1,3,6), which could also attach grades to the wrong frames.

**Found 21 Nov:**
- **B21-1** (low-medium, fixed 21 Nov): on a partly graded shoot the scoreboard's "Avg. likeness" counted each ungraded frame as 0 (3 graded frames averaging 8.7 showed 6.5). Now only graded frames count. Test: hardening-tests.
- **B21-2** (low, test gap, done 11 Dec in reshoot-tests section 12): the 15-second retry guard (429 retry_soon) behaves correctly but no suite asserts it. Add a step to reshoot-tests or check-gate-tests (store edit to status "error", resume twice).

## Added at the nightly re-check, 11 Dec
Every row above was re-checked on 11 Dec against the 9 Dec paid-screen changes: pass or known (B2-6, B2-7, B3-3, B3-5, B-N13, B-N19 decision, B-N21, B-N25/B-N32 test gap, B-N37, B-N38 unverified; HEIC upload not checkable here). B-N27 changed: the cut-off download is now in the viewer's pinned phone bar (Prev/Next on screen).

**Found 11 Dec:**
- **B1211-1** (medium-low, fixed 11 Dec): a click or tap on a control partly under the pinned bottom bar (Re-check photos, a photo's remove button) was lost: the keyboard-focus scroll also ran for pointer focus, moving the page between press and release. Now keyboard focus only. Test: paid-screens-tests.
- **B1211-2** (low, fixed 11 Dec): the "All N ZIP" button's spoken name didn't start with its visible words (axe label-content-name-mismatch). Test: paid-screens-tests.
- **B1211-3** (low, fixed 11 Dec): a mostly vertical drag on the viewer photo changed the headshot. Test: paid-screens-tests.
- **B1211-4** (cosmetic, fixed 11 Dec): the ZIP's file name dropped accented and non-Latin letters ("Zürich" became "z-rich").
- **B1211-5** (low, fixed 11 Dec, from the change review): a usable set at the 6-photo limit no longer showed the check's tips or "Remove a photo to make room". Test: paid-screens-tests.
- **B1211-6** (cosmetic, fixed 11 Dec at the owner's request): on desktop with 4, 7, 10… shoots the dashed New-shoot card left one empty slot in the last row; it now spans both. Test: paid-screens-tests.

| Item | Check |
|---|---|
| B-N39 | "All N" ZIP in each format (portrait, square, both): opens with unzip and Python zipfile; entry count, folders (portraits/, squares/) and bytes match the direct downloads; file name from the shoot name, accented and non-Latin names kept (B1211-4). |
| B-N40 | ZIP fallbacks: session ended -> sign-in, nothing saved; one photo fails -> separate downloads; iPhone/iPad -> share sheet. |
| B-N41 | Card downloads and the viewer's pinned bar follow the format after each switch (portrait-only for "both"); none on a locked preview frame; the preview viewer bar shows "Download · $4.50" to /app/buy/keep. |
| B-N42 | A mouse click and a touch tap on a control partly under the pinned bar reach it and don't scroll; keyboard Tab still scrolls it clear (B1211-1). |
| B-N43 | axe on the results page at phone and desktop widths after the entry animation, including #dlAll label-in-name (B1211-2). |
| B-N44 | Viewer swipe: a horizontal swipe changes the headshot; a mostly vertical drag or a pinch doesn't (B1211-3). |
| B-N45 | Dashboard at 1280 with 1-7 shoots and after "Show more": where the dashed New-shoot card sits; hidden at 900 px and below (B1211-6). |
| B-N46 | Upload: choosing 7 photos gives the "first 6" toast and the full state (input disabled, "6 of 6 photos added"); a drop on a full area gives a toast; removing one restores it. |
| B-N47 | Phone step line "Step N of 5 · …" on each step; hidden at 901 px and up; the step list stays readable to screen readers. |
| B-N48 | "Payment received" banner: shown once, takes focus, gone after leaving and coming back; shown on an empty dashboard too; "still processing" stays a toast. |
| B-N49 | Check page: no "Add more photos" for a ready set; shown, with tips and "Remove a photo to make room", for a usable set at 6 photos (B1211-5); Delete only in the quiet row. |
| B-N50 | Developing screen: "Usually ready within 15 minutes"; the email sentence only for a confirmed, non-demo, non-sample account. |

### Added at the nightly re-check of 30 Dec 2026

| # | Item | How | Result |
|---|---|---|---|
| B-N51 | Viewer history: opening adds one entry; Back closes it; X, Escape and a tap outside drop the entry; scroll kept, focus back on the opener; the next Back leaves in one step | Playwright + paid-screens-tests | OK |
| B-N52 | Viewer after an in-page anchor in the address (#upgrade): closing keeps scroll and focus | paid-screens-tests | Fixed 30 Dec (B1230-1) |
| B-N53 | Reload with the viewer open: one Back leaves the shoot | paid-screens-tests | Fixed 30 Dec (B1230-2) |
| B-N54 | Keep from the viewer on a legacy preview: checkout replaces the viewer's entry; Back returns to the shoot, the next to the dashboard | Playwright | OK |
| B-N55 | Make this my pick from the viewer: it closes, no entry left, focus on a card | Playwright | OK |
| B-N56 | Studio colors: labelled group of 8 with Warm Gray, no Charcoal; team admin shows Charcoal only for a look already using it; a Charcoal look sent by the API still develops | Playwright + API | OK |
| B-N57 | Focus after Develop (both pickers), Retry, Re-grade (progress heading), tips dialog (page heading), photo removal (next Remove or the picker), Fill remaining slots | paid-screens-tests + Playwright | OK |
| B-N58 | Dashboard Show more (26 shoots): focus to card 25, on screen; button hides at the end; New-shoot card rule after paging | Playwright (seeded store) | OK |
| B-N59 | ZIP while offline: offline message, no separate downloads (any TypeError is treated as offline) | paid-screens-tests | OK |
| B-N60 | Include me at 390 px: chosen looks, waiting banner, team pick note | team-pages-tests | OK |
| B-N61 | Team member's reshoot in the browser: tips dialog, upload, reshoot looks, develop free; a failed upload deletes the reshoot | Playwright | Not done this run |
| B-N62 | ZIP name for non-Latin shoot names in a UTF-8-locale browser (LANG=C.UTF-8) | Playwright | OK (headless C locale says download) |

- **B1230-1** (low, fixed 30 Dec): closing the photo viewer after "More looks or another shoot" (address ending #upgrade) jumped the page to that section and moved focus there; the entry under the viewer is marked and app.js doesn't jump to its anchor. Test: paid-screens-tests.
- **B1230-2** (low, fixed 30 Dec): reloading with the viewer open left its history entry, so the first Back did nothing visible; the leftover entry is dropped when the results load. Test: paid-screens-tests.
Notes: the server still accepts the retired Charcoal backdrop (decision, 22 Dec); B2-7 since fixed (below).
- **B2-6 fixed 30 Dec (owner):** a frame left "rendering" past its lease is queued again once (marked `requeued`), so a shoot interrupted by a crash finishes on its own; a second death still gives "Rendering timed out". A manual retry clears the mark. Tests: durable-shoot-tests (crash), cleanup-tests (second death).
- **B2-7 fixed 30 Dec (owner):** POST /check on a check stuck past its lease takes it over (checkRunStale) instead of 409; a recent one is still refused. The nightly clean-up resets a check stuck for 15+ minutes. Tests: interrupted-take-tests, cleanup-tests.
