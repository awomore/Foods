# Purchase journeys (recipe books, courses, food, memberships, deposits, gift cards, wallet) — council audit 2026-11-27

**Seated:** Accounting, Behavioural psychologist, QA, Product-flow, Bugs & errors, Mobile/backend engineer, Localization, Accessibility  ·  **Base:** `ad00a48` (feat/meal-plans tip)  ·  **Branch:** `fix/purchase-journeys`  ·  **Locales:** en, ar, de (strings added to all 23)

## Verdict
Before this pass, a customer could not reliably pay for and receive anything except a wallet top-up. Food orders on three of four delivery slots failed *after* payment. Recipe books could not be uploaded or downloaded. Free recipe books were sent to checkout. Courses had no lessons to watch. Any interrupted payment ended in "WhatsApp support". All of these are fixed on the branch, except creator payouts for digital sales. Those are an S0 outside this brief, listed at the end.

## Findings

| ID | Sev | Seat | Finding | Status |
|---|---|---|---|---|
| P-01 | S0 | Engineer | Food order fails after payment: slot label ("ASAP") cast to timestamptz | CONFIRMED · fixed |
| P-02 | S0 | Bugs | Recipe-book upload and download throw (expo-file-system 19 legacy calls) | CONFIRMED · fixed |
| P-03 | S0 | Flow | Courses have no lesson editor or player; paying students get titles only | CONFIRMED · fixed |
| P-04 | S0 | QA | Payment taken, then app closed or fulfilment failed: nothing delivered, no recovery | CONFIRMED · fixed |
| P-05 | S0 | Accounting | Free recipe books treated as paid (price arrives as "0.00") → checkout for 0 | CONFIRMED · fixed |
| P-06 | S1 | Engineer | Card food orders stay `pending_payment` up to ~30 min (webhook arrives before the order exists) | CONFIRMED · fixed |
| P-07 | S1 | Accounting | Checkout charged 5% of items+tip; server records 3.75% per line: ~1.25% + 5% of tips unrecorded | CONFIRMED · fixed |
| P-08 | S1 | Engineer | Paid lesson videos sent to anyone (course detail + listing) | CONFIRMED · fixed |
| P-09 | S1 | Flow | Customers can't join a creator's membership tier anywhere | CONFIRMED · fixed (built) |
| P-10 | S1 | Flow | After paying for a course the screen still says "Enrol" (no reload); "Continue learning" does nothing | CONFIRMED · fixed |
| P-11 | S1 | Accounting | Gift cards on the Bachs rail open the Flutterwave form for a Bachs reference | CONFIRMED · fixed |
| P-12 | S2 | Flow | Download link frozen at purchase time (empty if the file was added later) | CONFIRMED · fixed |
| P-13 | S2 | Flow | Paid recipe book can be bought before the creator uploaded a file | CONFIRMED · fixed ("Coming soon") |
| P-14 | S2 | Flow | Recipe-book share links 404; course share links 404 without a slug; ₦ hardcoded on share cards | CONFIRMED · fixed |
| P-15 | S2 | Localization | Checkout, deposit, gift-card and top-up messages were hardcoded English | CONFIRMED · fixed (23 locales) |
| P-16 | S2 | Flow | Lunch/Dinner slots offered after they have ended | CONFIRMED · fixed |
| P-17 | S2 | Accounting | Membership renewal threw away unused paid time; expired memberships listed as active | CONFIRMED · fixed |
| P-18 | S3 | Psychologist | Public download / enrolment counts on product, course and storefront | CONFIRMED · removed (guardrail) |

### P-01 — Food orders fail after payment
- **Where:** `mobile/app/checkout.tsx` sent `delivery_window_start: <slot label>`; `backend/routes/orders.js` inserts it as `::timestamptz`.
- **Failure:** Postgres reads only special words such as `tomorrow` as dates. "ASAP", "Lunch", "Dinner" and every translated label throw. POST /orders → 500 after the card or wallet was charged. This has been the case since May.
- **Fix:** the app sends real ISO windows (`slotWindow`). The server stores anything unparseable as no window (`toWindowTimestamp`), which protects older builds.

### P-02 — Recipe-book files
- **Where:** `product/create.tsx`, `product/edit/[id].tsx`, `product/[id].tsx`, `(customer)/library.tsx` imported `expo-file-system`. In v19 `readAsStringAsync` / `createDownloadResumable` throw at runtime, and `cacheDirectory` is undefined.
- **Fix:** import `expo-file-system/legacy`, as `profile/[userId].tsx` already does.

### P-03 — Courses had nothing to sell
- **Where:** `course/create.tsx` saved title/price only, and no screen ever wrote `lessons`. `course/[id].tsx` never played `video_url`, `updateProgress` was never called, and "Continue learning" had no `onPress`.
- **Fix:** the course editor (`?id=` to edit) now handles lessons: title, notes, video upload (`/upload/video`), minutes, free-preview toggle, reorder and remove. Publishing needs at least one lesson. `LessonPlayer` plays lessons, a lesson counts as done when the video ends, and progress is synced. "Continue learning" opens the next lesson. The creator sees "Edit course".

### P-04 — Paid but not delivered
- **Fix:** new `src/utils/pendingPurchases.ts`. Every payment is written to device storage *before* the gateway opens, and removed once the purchase is recorded. `PendingPurchaseRecovery` (app root) finishes leftovers on launch and on return to the foreground. Screens show "Payment received — we're finishing your purchase" with **Try again** instead of the pay button, so customers can't pay twice. All fulfilment endpoints were already idempotent per reference. POST /orders now is too: it returns the orders already placed for a reference.
- **Covers:** food (card and wallet), recipe books, courses, catering and chef deposits, gift cards, wallet top-ups, memberships. Meal plans already had their own retry.
- **Tests:** `mobile/scripts/pending-purchases-test.js` (12 checks: recovery, in-flight skip, unpaid keep/abandon after 2 h, attempts, wallet refs skip gateway verify, routing per kind, concurrent writes).

### P-06 / P-07 — Food totals and confirmation
- POST /orders now calls `confirmOrderCharge` immediately for card orders (safe to race the webhook), and the response carries the confirmed status.
- Checkout's fee is the server's: 3.75% per line, `toFixed(2)`, no fee on tips, total rounded **up** to the currency's charge unit. `mobile/scripts/checkout-total-test.js` checks 20,000 random carts in 7 currencies. None are undercharged, and the largest overcharge is under one whole unit. A deliberately wrong rate makes all 20,000 fail.

### P-09 — Memberships
- Built `MembershipSection` on the storefront: tiers, benefits and price per period. Customers can join (free tiers directly, paid tiers via checkout `mode=subscription`), see "Member until …", and add another period. Server changes: tiers return the creator's currency, renewal extends from the current expiry, `/my` hides expired memberships, and the creator gets a "New member" push.

## Clean
- Payment verification and claims (`payments/claims.js`): every fulfilment endpoint checks payer, currency and amount, and spends a reference once. Retrying is safe.
- Catering and chef deposit endpoints compute the platform fee on the server, and are idempotent.
- Meal-plan purchase already had a verify/fulfil split with retry (`MealPlanBuilder.completePurchase`).

## Not fixed — decisions for you
1. **S0, outside the brief: creators are never paid for recipe books, courses or memberships.** No earnings, escrow or payout code reads `digital_product_purchases`, `course_enrollments` or `creator_subscriptions`. Customers' money arrives and stays with the platform. This needs ledger capture plus payout. Fix it before selling any of these.
   **Fixed 2026-11-28.** Each paid sale now writes a `creator_sales` row (migration 074) in the same transaction that grants access. The platform keeps 3.75% of the listed price, the same rate as food, and the rest is held for 24 hours and then joins the creator's next payout. Payouts queue these rows, and transfer settlement marks them paid or returns them to the balance. The creator's earnings screen shows digital sales and money on hold. `pending_payout` is now the full withdrawable balance: before this it counted food orders only, so tips and meal-plan meals could not be withdrawn from the screen either. The migration backfills every past sale whose payment was verified (`payment_claims.amount_minor > 0`). Sales from before migration 069, and membership renewals overwritten on the subscription row, are not backfilled and need a manual review. Tests: `backend/scripts/creator-sales-test.js` (18 checks over HTTP on dev) and `payout-settlement-test.js` (now 16 checks).
2. **Delivery fee "Pay from wallet" is never charged.** The app never sends `recipient_state`, so the server's Fez quote never runs and `delivery_fee` is 0. The customer chose "deducted from wallet", nothing was deducted, and the rider expects payment. Either hide the option or price delivery at checkout.
3. **5% fee on recipe books, courses and deposits** is client-side for products. The server doesn't require it, and it is added on top of the shown price. Under "appeal before revenue" you may want 0%.
4. **Partial carts:** if a later cart line runs out of slots mid-POST, the earlier lines stay as orders on the charge. This is pre-existing and should be rare.
5. **"Price (NGN)"** label on the creator's membership-tier form, for non-NGN creators.

## Not verified
- Nothing was run on a device, and no SQL ran against a database. Node on this machine can't resolve the Neon host (EAI_AGAIN), although `nslookup` can. The server SQL changes are proven from code only. Before release: one real food order on each slot, one free and one paid recipe book downloaded, one course with a video lesson, one membership, and one payment interrupted by killing the app.
