# agnt Pro license service: Paddle + our own signer

**Date:** 2026-12-09
**Changed since (2026-12-22):** the service's signing key is certified by the root inside each license instead of embedded in agnt (the key list `online_keys.txt` of §3 and the go-live steps is gone), a license states its own grace (`grace_days`), and a withdrawn key does not end the licenses it sold. `docs/licensing.md` describes what agnt does now.
**Status:** Design, round 4, with an implementation in `agnt-license` (§17 lists what is built and what is not). Nothing is deployed and no account exists yet. §16 lists what the operator must provide before go-live.
**Host:** `https://agnt.standardbeagle.com`, a Cloudflare Worker with a D1 database, Cron Triggers and Postmark.
**Code:** a new private repository, `agnt-license` (§15). This repo gains only the client side: trusting several signing keys with caps, the new payload fields, and `agnt license redeem` / `agnt license refresh`.

## 1. Goal, promise, non-goals

Sell agnt Pro to individuals and teams through Paddle, the merchant of record. Paddle handles tax, invoices, purchase orders, net terms and wire transfer. The service turns **what Paddle says was paid** into **signed offline licenses** that the binary checks against embedded public keys (`internal/license`).

**The promise:** the binary never needs the network to use Pro. It contacts the service only when a person runs `agnt license redeem` or `agnt license refresh`.

**The price of the promise:** an issued license cannot be recalled. Removing a person, canceling, refunding or a stolen online key all stop *new* licenses. A license already issued, and any copy of its file, keeps working until it expires, plus 14 days of grace. A license file is a bearer credential with no binding to a machine.

What bounds that exposure, in numbers (§6, §8):
- Money that has not settled (a new customer's first payment, a seat increase, a switch from monthly to annual) buys 30-day licenses until it is 30 days old. A refund or chargeback inside that window leaves at most 30 days plus grace. A seat increase covers only the seats it paid for (§6), so refunding one increase cannot leave another payment covering its seats.
- After 30 days, money is treated as settled, and licenses run the full term. Card chargebacks can arrive later, up to about 120 days after payment. A late chargeback, or a refund of a settled payment, holds or stops *new* issuance at once, but the full-term licenses already issued run on: up to one term plus grace. This is the residual the no-phone-home promise costs, and the operator is alerted on every refund and chargeback.
- Per billing period, at most `seats + max(2, ⌈seats/4⌉)` different people are issued licenses (13 for a 10-seat team). Anyone past the first *covered* seats' worth of people this period (seats some money covers, §8) is a *replacement* and gets 30-day licenses for the rest of that period, however long they hold the seat.
- So a 10-seat annual team that churns seats on purpose ends a period with at most 10 full-term licenses and 3 short ones (≤ 30 days + 14 grace each), not 20 full-term ones.
- A seat reduction gets no credit for the rest of the period (§5), so removing people and reducing seats cannot buy back money for licenses that keep running.
- A partial refund does not reduce what is issued; the operator is alerted and decides (usually by reducing the quantity in Paddle).

Enterprise IT should read "removing someone takes effect at their license's expiry", and the admin page shows that date for each person.

**Clock:** expiry is checked against the machine's clock. Setting the clock back defeats it; the binary does not defend against that, by the no-phone-home promise.

**Non-goals for v1:**
- floating or concurrent seats;
- online checks at run time;
- automatic refresh;
- SSO;
- a second factor for admins. Magic-link sign-in means a compromised admin mailbox is a compromised admin; passkey step-up is the planned follow-up;
- usage metering.

Multi-year prepaid deals are issued by hand with the root key (`agnt license issue`) outside the service.

## 2. The shape

```
Paddle Checkout ─┐                                 ┌─ Postmark (outbox, leased; links only)
Paddle invoice ──┴► Paddle ─webhook─► Worker: verify, record event, mark dirty, 200
                       ▲                │
                       │      processor (one lease per subscription; cron each minute
                       └─ API reads ────┤  + an immediate kick): re-read subscription,
                                        │  transactions, adjustments; recompute team
                                        ▼
            D1: customers, subscriptions, transactions, adjustments, teams, seats,
                devices, issuances, links, sessions, outbox, audit (mirrored daily to R2)
person ─ claim link ─► POST → one-time code ─► `agnt license redeem` ─► license + device token
later  `agnt license refresh` (device token) ─► license to the current paid-through
```

## 3. Signing keys

- **Root key:** the existing key, offline on beagle-ab. Uncapped. Used only for hand issuance.
- **Online key `online-Y`:** signs from the day it is installed (the first week of December of Y−1, §13.5) to the end of Y. Its **not-after** is the end of Y + 400 days, which is about February 4 of Y+2. The window has no enforced start: installing early only lengthens the time a key sits in the Worker by a month.
- **Standby key `standby-Y`:** may sign from the day it is installed until the end of Y+1. Its not-after is the end of Y+1 + 400 days. It is installed only by the compromise runbook (§13.4).

The binary accepts a license from an online or standby key only when all of these hold:
- `issued_at` is set and is no more than a day ahead of the clock;
- `expiry` is after `issued_at`;
- `expiry` ≤ the key's not-after;
- `expiry − issued_at` ≤ 400 days.

`internal/license/online_keys.txt` lists each key as `name not-after base32`.

**Signing window.** A key's window is its not-after minus the 400-day term: `online-Y` signs through December 31 of Y, `standby-Y` through December 31 of Y+1. The binary cannot check a window (the thief controls `issued_at`), so the **Worker** does: its signer refuses outside the window (`503`) and `/healthz` fails. From 90 days before the window closes, the operator is alerted weekly, and daily in the last 14 days.

**Embedding.** Every release made in year Y embeds `online-Y`, `online-Y+1`, `standby-Y−1` and `standby-Y`. Each October, a release adds `online-Y+2` and `standby-Y+1`. So:
- a binary released in any month carries online keys whose windows run at least 12 months ahead;
- every binary released since January 1 of Y−1 carries `standby-Y−1`, whose window runs to the end of Y.

A binary never upgraded keeps accepting refreshed licenses for at least 12 months after its release, and then must be upgraded. Licenses it already holds still run to their expiry. Private halves stay offline on beagle-ab with an encrypted backup. A key goes into the Worker only when its window opens, or when the runbook needs a standby.

**Which standby an incident uses.** In year Y, the runbook installs `standby-Y−1` (window ends December 31 of Y), which every binary of the last 12 months or more carries. From January 1 of Y+1 it is replaced by `standby-Y`. Its exposure is therefore the same as an online key's. After a standby has been used, a second compromise before binaries upgrade falls to the next standby, which binaries released before the following October may not carry: those must upgrade.

**What a stolen key can do, honestly:** the thief controls `issued_at`, so they can mint licenses that binaries accept until the key's not-after, plus 14 days of grace:
- stolen from the Worker (an online key, or a standby installed by the runbook): at most about 25 months away;
- stolen from the offline store: up to about 40 months after generation, for an online key generated in October two years ahead of its year and for a standby alike.

Dropping the key in a release protects only upgraded binaries. It also invalidates, on upgraded binaries, every legitimate license that key signed; those holders run `agnt license refresh` and get one signed by the standby. The cap is what makes the damage end at all. Putting the root key in the Worker would make it permanent.

**The Cloudflare account is the real trust root,** since anyone who can deploy code can read the key. That account:
- uses hardware-key 2FA, with no other members;
- deploys only with an API token scoped to this Worker and its D1 databases; the token carries no R2 permission (§13.7);
- runs a Worker with **no runtime npm dependencies**; the bundle is reviewed source. Paddle.js, a third-party script, runs only on the separate checkout origin (§12), never on the origin that holds admin sessions;
- uses a Paddle API key limited to:
  - reading subscriptions, transactions, adjustments and customers;
  - writing customer-portal sessions and subscription updates.

**Alternatives rejected:**
- The root key in the Worker: unbounded and permanent.
- Signing on beagle-ab over a tunnel: sales depend on a home machine, and the root key becomes reachable.
- A second license format: two parsers in the binary.
- Uncapped online keys: the same failure as the root key in the Worker.

## 4. License format (unchanged, now written down)

An lk license is Go `gob` of `{Data []byte; R, S *big.Int}` in padded standard base32. `Data` is the JSON payload; the signature is ECDSA P-384 over SHA-256(`Data`).

The Worker writes the documented gob wire format:
- a constant type prefix;
- one value message, holding `R` and `S` in `big.Int` GobEncode form (`0x02` followed by the magnitude without leading zeros);
- a terminating zero.

WebCrypto's fixed 96-byte `r‖s` is split, stripped of leading zeros for writing, and padded back to 48 bytes for reading.

The contract is `internal/license/testdata/vectors.json`, signed with a test key:
- Go-minted blobs, which the service must re-encode byte for byte, one of them with an `r` or `s` shorter than 48 bytes;
- service-minted blobs, which Go must verify.

**Payload additions:** `team_id`, `seat_id` and `key_id`. All are omitted when empty, and `key_id` is informational. Older binaries ignore them. The first release that embeds the online keys must ship before the first sale.

## 5. Billing model in Paddle

One product, agnt Pro, with monthly and annual **seat-quantity** prices. `PLANS` maps each price id to a plan name and its capabilities. Unknown price ids are ignored, and the operator is alerted.

- **Self-serve by card:** Paddle Checkout on the checkout origin (§12), with a seat count. A one-seat purchase **auto-assigns** the seat to the buyer and puts the claim link in the welcome mail.
- **Changing seats:** an owner-only form on the team page, in two steps:
  1. **Preview** (`PATCH /subscriptions/{id}/preview`) shows what Paddle will charge. The change is built from Paddle's live subscription, not the service's copy, and the confirmation names the quantity the preview started from; if Paddle's quantity has moved since, the confirmation is refused and the owner previews again.
  2. **Confirm** (`PATCH /subscriptions/{id}`) sends the complete item list with the new quantity and `on_payment_failure: prevent_change`.
  - Increases use `proration_billing_mode: prorated_immediately`: Paddle charges at once and changes the quantity only if the charge succeeds. A refused payment changes nothing, and the page says so.
  - Reductions use `do_not_bill`: the seats go at once, the next bill is for fewer seats, and nothing is credited for the rest of the period, because licenses already issued keep running to their expiry. The form says so before the owner confirms. A reduction below the number of people holding seats is refused ("remove people first"). (Paddle's `scheduled_change` covers cancel, pause and resume only, not quantity.)
  - Added seats are issued only on the payment that bought them (§6): 30-day licenses until it settles, and nothing at all if it is refunded or charged back. The quantity on the subscription does not decide that.
  - Invoiced (`manual`) subscriptions change seats through the operator, who edits the Paddle subscription; the form says so.
  - Whether Paddle's own customer portal can also change quantity is checked in the sandbox (§16). If it can, the same rules hold, because added seats ride on their payment, not on the quantity.
- **Enterprise by invoice:** the operator creates a subscription with `collection_mode: "manual"` in Paddle, with a PO number and net terms, and `custom_data.admin_email` naming IT's seat admin (§9). Paddle invoices each period.
- **Billing self-service** (payment method, invoices, cancellation) happens in Paddle's customer portal. Only the billing owner opens it, from the team page: the service creates a portal session (`POST /customers/{id}/portal-sessions`) and redirects to it, following only an `https` URL on `paddle.com`.

## 6. What may be issued: one function, worked dates

`issuable(team, seat, now)` decides every redeem, refresh and download.

**Seats come in two tiers.** Active seats rank by (`assigned_at`, insertion order). The first `settled_seats` are covered by money that has settled. Seats above that are covered only by the payment that added them. A new customer has no settled seats yet, so all of their seats are in the second tier.

**Inputs**, all derived from D1 rows the processor maintains (§7). A transaction counts only if it is `paid`/`completed`, not reversed (§7), and for a known price:

- **The base:** the newest payment that proves the seats it paid for.
  - By card: a non-zero payment at least `SETTLE_DAYS` (default 30) old. A one-off charge or a payment-method check is never a base, and neither is a zero-total payment (it proves nothing about the card).
  - By invoice (`collection_mode: manual`): the newest paid invoice not paid by card. Money that did not come by card (a bank transfer) carries no chargeback risk, so it is settled at once. Only a bank transfer (`payments[].method_details.type` `wire_transfer` or `bank_transfer`) counts as final. An invoice paid through its payment link by card, PayPal, Apple Pay, Google Pay or any other method settles like a card payment. The method names are confirmed in the sandbox (§16).
- **Settled seats** (card): the newest settled payment for every seat (a checkout, renewal or plan switch) sets the count. A settled seat increase after it extends the count only if it continues it; one that does not (it followed a refunded increase) keeps its own settled span. A later payment for every seat with a smaller quantity (a renewal after a reduction) caps the count. By invoice: the newest settled invoice's quantity.
- **Settled paid-through:** the latest period end among payments that are settled: by invoice; zero-total; at least `SETTLE_DAYS` old; or *trusted*. A later payment is trusted only if it is no longer than a period already settled, so a settled monthly renewal is trusted, but a first annual payment after months of monthly payments is not.
- **Paid date:** the transaction's first captured payment (`payments[].captured_at`), else its `billed_at`.
- **Extra coverage, per payment** (for seats above `settled_seats`): each payment newer than the base that has not settled covers a span of seat ranks, until min(paid date + `SETTLE_DAYS`, period end + 7 days), or period end + 7 days for a zero-total one.
  - A seat increase (`origin: subscription_update` inside a period other payments already cover) covers the ranks from the highest quantity paid earlier *in that period*, refunded or not, up to its own quantity: only the seats it bought. Payments of earlier periods do not count, so a team that went from 10 to 5 at renewal and then to 8 is covered for seats 6–8 by the payment for them.
  - A renewal, a checkout, or a plan switch (an update that starts a new period) charges for every seat, so it covers ranks from 0.
  - A seat's extra cutoff is the latest among the spans holding its rank. A refunded or charged-back payment contributes no span, so its seats stop being issuable, and a later small increase cannot cover them.
- **Manual credit:** an invoice that is `billed` or `past_due` but unpaid earns credit for the period it bills until min(period end, billed date + the team's `credit_days`). It covers ranks from 0 to its quantity. For an invoiced subscription the credit deadline decides, not the subscription's `past_due` status, so an invoice past its due date but inside its credit still issues, to new seats as well.
  - One predicate decides both the invoice's seats and its cutoff, so an invoice past its credit deadline supplies neither.
  - The credited seats above the newest paid invoice's quantity are the second tier, cut off at the credit deadline.
  - `credit_days` defaults to 45 and is set per team by the operator, for example 75 for net-60. 0 means nothing is issued until the invoice is paid. A `canceled` invoice gives no credit.
- **Trial:** a `trialing` subscription's provisional cutoff is the end of the trial, for every seat.

**Blocked** (nothing is issued) when any of these hold:
- the subscription is `paused` or `canceled`, including an *immediate* cancel or pause, by policy;
- the team has a `billing_hold`;
- a card subscription is `past_due` and the seat has never been issued a license;
- the seat's tier has no coverage (`402`, with "this seat was added and its payment has not cleared" for a second-tier seat on a team that does have settled seats).

A card subscription `past_due` with an earlier issuance re-issues at most the seat's previous expiry.

**Expiry:**
```
cutoff (first tier)  = the latest of: settled paid-through + 7 days, extra paid-through, trial end
cutoff (second tier) = the latest of: extra paid-through, manual credit, trial end
expiry = min(cutoff, a replacement's probation cap (§8), key not-after)
expiry = max(expiry, previous expiry for this seat)          (refresh never shortens)
expiry = min(expiry, key not-after, now + 400 days)          (the binary's caps always win)
```
If the result is not in the future, the answer is `402`. The binary adds its own 14 days of grace.

The answer changes with time as well as with events (a payment reaching 30 days, credit or a trial ending), so the processor schedules a re-read of the subscription at the team's next such boundary.

**Worked examples:**

| Situation | License |
|---|---|
| Card, annual, paid 2027-03-10, redeemed the same day | expires 2027-04-09 (settling) |
| Same buyer refreshes on 2027-04-12 | expires 2028-03-17 (period end + 7) |
| One settled annual seat (bought 2027-01-10); 9 seats added, paid 2027-03-09 | the first seat: 2028-01-17; the 9 added: 2027-04-08 |
| The same increase refunded | the first seat as before; the 9 added: `402` |
| The same increase, after 2027-04-08 | all 10: 2028-01-17 |
| Card, monthly, renewal paid 2027-05-10 after a settled month, refreshed 2027-05-11 | expires 2027-06-17 (period end + 7) |
| Monthly since 2027-03-10, switched to annual paid 2027-05-10 | expires 2027-06-09 (paid + 30); the year after it settles |
| A free first month (100% discount), then a paid month 2027-04-10 | free month: its end + 7; paid month: 2027-05-10 until it settles |
| Invoice, net-30, billed 2027-03-10, unpaid, `credit_days` 45 | expires 2027-04-24, works to 2027-05-08 with grace |
| Same invoice never paid | nothing more is issued; worst case 59 days from billing |
| Invoice paid by wire 2027-03-10 for a year | expires 2028-03-17 at once (period end + 7) |
| 1 settled seat; +100 paid 2027-03-09 and refunded; +1 paid 2027-03-11 | the first seat as before; the 102nd seat: 2027-04-10, then 2028-01-17 once its payment settles; seats 2–101: `402`, also after settlement |
| 10 seats settled, renewed at 5 on 2027-01-10, raised to 8 on 2027-01-18 | seats 1–5: 2028-01-17; seats 6–8: 2027-02-17, then the full term |
| Invoice paid by card 2027-03-10 | expires 2027-04-09 (paid + 30), like any card payment |

A refunded seat increase leaves Paddle's quantity where it was: the refund alert tells the operator, who reduces the quantity in Paddle so the next renewal does not bill seats that cannot be issued.

## 7. Webhooks and the processor

**Endpoint** `POST /webhooks/paddle` subscribes to:
- `subscription.*`;
- `transaction.billed`, `transaction.paid`, `transaction.completed`, `transaction.updated`, `transaction.canceled`, `transaction.past_due`, `transaction.payment_failed`;
- `adjustment.created`, `adjustment.updated`;
- `customer.updated`.

**Verification:**
- the raw body, at most 1 MiB;
- `Paddle-Signature: ts=…;h1=…[;h1=…]`;
- HMAC-SHA256 of `ts:rawBody` under `PADDLE_WEBHOOK_SECRET` (and `…_NEXT` while rotating), compared in constant time against each `h1`;
- `|now − ts|` ≤ 300 s.

A failure gets `400` and nothing is stored. The webhook then does **only** this, in one batch:
1. `INSERT OR IGNORE INTO webhook_events(event_id, …)`;
2. upsert `dirty(object_type, object_id, generation = generation + 1)`, unless the event row already existed;
3. answer `200`.

Duplicates mark nothing. No Paddle API call happens on the request path, so a replayed request cannot amplify into API traffic.

Transaction and adjustment events that carry a `subscription_id` mark **the subscription's** dirty row, so one row, one lease and one generation cover everything that feeds a team. Only an event with no subscription keeps its own row, and processing that row only marks its subscription dirty.

**The processor** runs every minute from cron, and is also kicked through `ctx.waitUntil` straight after a webhook for latency. For each dirty row:
1. Take a **lease**: `UPDATE dirty SET lease_until = now + 60 s, lease_owner = <this run> WHERE … AND (lease_until IS NULL OR lease_until < now)`. Every write in step 3 is guarded by both the generation and `lease_owner`, so a run whose lease lapsed and was retaken can no longer commit.
2. Read from Paddle: the subscription, its transactions (`GET /transactions?subscription_id=…`, paged) and their adjustments. A customer row reads the customer.
3. Commit everything in one batch, **guarded by the generation**: the batch's statements apply only `WHERE generation = <the generation read>`. If a newer event arrived meanwhile, the commit does nothing and the row is processed again. A stale read can therefore never overwrite a newer one.
4. Recompute `teams` with the pure function `computeTeam(subscription, transactions, adjustments)`; tests drive it directly. The customer is re-read too, so the billing owner follows Paddle's email even if `customer.updated` was missed. Every team write bumps `teams.version`, and each issuance's ledger insert requires the version it read (§8).
5. Queue outbox mail.
6. Schedule the next re-read at the team's next **boundary** (settlement completing, manual credit or a trial ending, a period's slack ending), so a team's answer changes on time without waiting for an event or the daily reconcile. A new event cuts that wait short.

**Refunds and chargebacks** count approved adjustments by transaction:

| Adjustment | Effect |
|---|---|
| refunds + credits + chargebacks summing to ≥ the transaction's grand total | the transaction is reversed: it counts toward nothing |
| a smaller sum | no change; logged |
| `chargeback` | `billing_hold = chargeback` (blocked); the operator is alerted |
| `chargeback_reverse` | clears that transaction's hold: its amount is subtracted from the transaction's chargebacks, so a won dispute leaves it counted again. Each disputed transaction is tracked on its own, so clearing one does not clear another |
| `credit_reverse` | subtracts from the credits counted |
| `chargeback_warning` | alert only (`HOLD_ON_CHARGEBACK_WARNING`, default off) |
| status other than `approved` | counts for nothing |

Adjustment *types* (`full`, `partial`, `tax`, `proration`) do not change the rule; the action and the amounts do. Amounts are compared by magnitude, whatever sign a report uses. A transaction with a zero grand total is never "reversed". A lost chargeback keeps its hold until the operator sets `hold_override` (or Paddle records a `chargeback_reverse`).

`billing_hold` is derived from adjustments, not set by hand, so `computeTeam` and the support script cannot fight. The operator's override is a separate `teams.hold_override` column with a reason.

## 8. Teams, seats and issuance

- **Seat count:**
  - Card subscriptions: the subscription's `PLANS` quantity. A reduction counts at once. Seats above `settled_seats` are issued only on the payment that added them (§6).
  - Manual subscriptions: the quantity on the newest paid or credited invoice for the period (plus its 7 days of slack).
- **Within count:** active seats rank by (`assigned_at`, insertion order). Only the first *count* are issuable; the rank also picks the seat's tier (§6). When there are too many, assigning stops, the admin page asks for removals, and seats over the count get `402`.
- **Issuance ledger:** `issuances(id, seat_id, team_id, recipient_email, device_id NULL, via, key_id, issued_at, expiry, license_sha256)` records every license before it is returned. Redeem, refresh and download each run their eligibility check and their ledger insert as one conditional statement set, so concurrent requests cannot both slip past the budget.
- **Budget against churn:** per billing period, distinct `recipient_email`s issued a license may number at most `covered + max(2, ⌈covered/4⌉)`: 3 for one seat, 13 for ten, 125 for a hundred. The operator can raise it per team for a real reorganisation.
- **Covered seats:** the seats, from rank 0, that some money covers (the settled seats, extended by payment spans that continue them). Seats above are `402`, so neither the budget nor the threshold below counts them. A refunded increase therefore adds nothing to either.
- **Replacements:** a person who is not among the first *covered* people issued a license this period gets licenses capped at 30 days from issue, for the rest of the period. Refresh is manual (§1 non-goals): the replacement runs `agnt license refresh` each month, and the gate's expiry warning and the status line say when. At the next period they are among its first people and get the full term. This is the price of the churn bound, and it falls only on people who replace someone mid-period. A churned replacement therefore leaves behind at most 30 days plus grace. (Air-gapped replacements need a file every month until the period turns.)
- **Removing a seat** ends its claim links and device tokens at once. The page shows "has a license valid until <expiry> (+14 days of grace)", read from the ledger.

## 9. People and roles

**Billing owner.**
- The billing owner is the email on the Paddle customer, kept in `customers`, re-read with every subscription read, and updated by `customer.updated`. Both paths write the row; Paddle's own `updated_at` orders them, so an older read that commits last changes nothing.
- Only the billing owner changes seats (§5) and opens Paddle's customer portal, because that session covers the whole Paddle customer, every subscription billed to it. Both are POSTs from the team page; the portal is a redirect to the session Paddle creates.
- Changing the billing owner is done in Paddle, by the customer or by Paddle support. It is never done by this service, because Paddle is the billing authority. Seat-admin rights the former owner holds as a separate admin row stay until an admin removes them; the team page lists every admin.
- The billing owner can also act as a seat admin.

**Seat admins.**
- Stored in `team_admins(team_id, email, added_by, added_at, removed_at)`, up to 5 per team.
- The first admin comes from:
  - `custom_data.admin_email` on the subscription, for enterprise invoices where the billing owner is an accounts-payable inbox; or
  - the billing owner, for self-serve.
- Admins add and remove admins. The operator's support script can add one on a verified request.

**Sign-in (two steps, the same browser).**
1. `POST /admin/login {email}` sets `__Host-agnt_pre`, a random 128-bit value; D1 keeps only its hash. If the email is an active admin or a billing owner, a 15-minute link is queued; its token is minted at send time and bound to the pre-cookie hash.
2. **GET** on the link shows a button, so mail scanners spend nothing.
3. **POST** requires the token, a matching pre-cookie, `Origin` equal to the site, and `Sec-Fetch-Site: same-origin`. It then spends the token and sets `__Host-agnt_admin` (`HttpOnly; Secure; SameSite=Strict`, 12 hours).
4. A link opened in another browser says so and offers "send a link to this browser".

**On every admin route, GET or POST** (pages, CSV export, downloads):
- the session's email must be an active admin of the `team_id` asked for, or the billing owner where the action is billing;
- every write repeats that check **inside the write itself** (assign, remove, revoke, resend, admins, downloads), so an admin removed mid-request changes nothing; the Paddle calls for seats and the portal are the exception, checked just before the call;
- every POST requires `Origin` to be exactly the site, refusing a missing or `null` value; `Sec-Fetch-Site`, when the browser sends it, must be `same-origin`. The checkout host is a sibling subdomain, so it is same-*site* and `SameSite=Strict` does not stop its scripts sending the cookie; the exact-`Origin` check does, on every write, and GET pages answer with no CORS headers, so a sibling cannot read them. Every route that issues a license is a POST;
- **Sign out** deletes the session row at once;
- admin POSTs are limited to 60 per minute per session.

**Audit.** `admin_audit(team_id, actor_email, action, target, at)` holds plain emails, because admins read it on the page. A line is written only when its change happened. It is retained like seats (§14).

**Journal and snapshots** (§13.7). Every change that grants or takes away access (seat assigned or removed, devices revoked, admin added or removed, every issuance, support overrides, deletion requests) is written to a D1 `journal` table in the same batch as the change. Each minute the cron ships new journal rows to R2, every email replaced by a keyed tag (HMAC under `EMAIL_PEPPER`), and deletes them from D1. Once a day the access tables are written to R2 in full. R2 keeps both 30 days.

**Bulk.**
- Paste a list of emails to assign. People who already hold a seat, and those past the free seats, are skipped before anything is spent.
- Export seats as CSV (cells cannot start a formula).
- Download one seat's license file for an air-gapped machine (audited, ledgered, inside the budget).
- **Download every license** as a zip, in parts of 50 seats so one request stays inside a Worker's limits: one file per active seat within the count, each ledgered, audited and inside the budget exactly like a single download, plus a README naming anyone left out and why and whether another part follows. At most 3 downloads of each part a day. The billing owner and the other admins are mailed who downloaded how many.

## 10. Seat holders: claim, redeem, refresh

1. **Claim link.**
   - Assigning a seat mails a claim link, valid 7 days. Its GET shows a button; its POST issues a **redeem code**: 128 bits, base32, valid 10 minutes, single use (`UPDATE … SET used_at = now WHERE hash = ? AND used_at IS NULL`).
   - One claim link issues codes for up to 3 devices.
   - `POST /claim/resend {email}` always answers the same. It mails a fresh link only to an email with an active seat, at most 3 per day, and voids the previous link. A seat holder needs no admin to get a link for a new device or after one expires.
   - Links and codes are bearer credentials until they expire or are used, and the mail says not to forward them.
2. **Redeem:** `POST /v1/redeem {code}` returns `{license, device_token}`.
   - `devices(id, seat_id, token_hash, label, created_at, last_used_at, revoked_at)` holds up to 3 per seat.
   - The device token is fixed for the device's life and stored hashed.
   - The binary verifies the license, requires a seat id, and saves both (mode `0600`), together with the **server origin**.
3. **Refresh:** `POST /v1/refresh` with `Authorization: Bearer <device token>` returns `{license}`.
   - Tokens do not rotate, so a lost response is simply retried.
   - The cost, stated plainly: a copied license dies at its expiry, but a copied device token renews for as long as the seat and that device record exist. It stops when the seat is removed, the device is revoked, or a 4th device evicts it. The admin page shows each seat's device count and latest refresh; a count or a date the holder does not recognise is the signal, and "Revoke devices" ends every token for that seat (the holder redeems again). Clone detection is not attempted.
   - A token dies when its seat is removed, the device is revoked on the admin page, or the seat holder redeems a 4th device; the oldest device is then dropped.
4. **Air-gapped:** an admin downloads a seat's license file, or the team zip (both ledgered), and runs `agnt activate <file>` on each machine. Air-gapped teams should buy annual, by invoice: a monthly plan needs a file transfer every month, and a card plan's first license runs 30 days.
5. **Monthly plans:** someone on a monthly plan must run `agnt license refresh` after each renewal. The license ends at period end + 7 days, plus 14 days of grace. These all say so:
   - `agnt license status`;
   - the grace warning Pro tools print;
   - the welcome mail.

## 11. The binary's side (this repo)

- `agnt activate <key | file | ->` takes the blob itself, a file holding it (a downloaded license or one from the team zip), or standard input; files over 64 KiB are refused.
- `internal/license`: trusted keys = root, then online and standby keys with the §3 caps. `ValidateKey` names the key that verified and the cap a license broke. Payload gains `team_id`, `seat_id` and `key_id`.
- `agnt license redeem <code> [--server]`:
  - the server is `--server`, or `AGNT_LICENSE_SERVER` (redeem only), or `https://agnt.standardbeagle.com`;
  - it must be HTTPS, or HTTP on loopback, and must be an origin only: no path or credentials;
  - the origin is saved with the device token.
- Residual: whoever controls the environment of `agnt license redeem` (for example a hostile `.envrc` setting `AGNT_LICENSE_SERVER`) receives the one-time code and can redeem it first. The code lives 10 minutes and the claim link gives 3. A stolen code yields a license and a device token, which keeps refreshing until the admin revokes that device or removes the seat; `--server` and the variable are printed by `redeem`'s help.
- `agnt license refresh` sends the token only to the saved origin, follows no redirects, verifies the license, and requires the same seat. Timeout 15 s; reply at most 64 KiB.
- `agnt license status`, Pro grace warnings and the expiry refusal name `agnt license refresh` for seat licenses.
- Nothing contacts the network on its own.

## 12. Public endpoint hardening

Every route is bounded. The routes that need no session are:
- `/pricing`, and the claim and admin-link landing pages;
- on the checkout origin, `/` and `/thanks` only;
- `/claim/resend` and `/admin/login`, which reveal nothing;
- `/v1/redeem`, where the code is the credential;
- `/v1/refresh`, where the token is the credential;
- the signed webhook.

- **Bodies:** JSON at most 16 KiB; webhook at most 1 MiB, read with a counted limit.
- **Rate limits:**
  - **Cloudflare rate-limit bindings**, per IP, in 60-second periods: login 5 (also on the sign-in link POST), resend 5, redeem 10, refresh 30, claim POST 10. They count per Cloudflare location, so they are approximate. A company behind one egress address onboarding many people at once can meet them; the error says to wait a minute, and the operator can raise them per deployment. A missing binding **fails closed** (`503`), except with `ALLOW_NO_RATE_LIMITS=1` for a local run.
  - **D1 counters** for the long windows, checked in the same statement as the work:
    - login links: at most 10 per email per hour;
    - resend: 3 per email per day;
    - claim codes: 5 per seat per hour;
    - refresh: 60 per device per hour;
    - seat assignments: 2 × seats + 10 per team per day, and 5 admin re-sends per seat per day, so an admin cannot use our mail domain to mail-bomb.
  - Residual: someone who knows an admin's email can use up that address's 10 links an hour. They can't sign in, but they can delay the admin. Support can help.
- **Errors** are short fixed sentences; nothing from Paddle or Postmark is relayed. `cache-control: no-store` on dynamic responses.
- **HTML:**
  - CSP `default-src 'none'` with nonce'd styles and no scripts;
  - `frame-ancestors 'none'`, `Referrer-Policy: same-origin` (not `no-referrer`, under which browsers send `Origin: null` on form POSTs and the CSRF check would refuse every form), HSTS;
- **Health:** `/healthz` answers 200 only when D1 answers, the signing key matches `ONLINE_PUBLIC_KEY`, and the key is inside its signing window. It also reports the days left in the window and whether R2 snapshots are on.
- **Checkout on a separate origin.** Paddle.js is third-party script; on the admin origin it could fetch admin pages with the session cookie. So the Worker serves checkout only on `CHECKOUT_HOST` (for example `buy.agnt.standardbeagle.com`):
  - on that host it answers `/` (the seat count, one button per `PLANS` entry marked `checkout`, `Paddle.Checkout.open`) and `/thanks`, and 404 for everything else, so no admin or API route exists there;
  - that page's CSP allows scripts only by nonce and from `cdn.paddle.com`, and frames only Paddle's checkout hosts; the exact Paddle hosts are confirmed in the sandbox (§16);
  - the admin origin's `/pricing` never carries a script; when sales are open it links to the checkout host; until then it says "not on sale yet" and takes no payment;
  - a `CHECKOUT_HOST` equal to the admin origin's host is refused as misconfiguration.
- **Configuration** is validated on every request and cron run (`PLANS` shape, numeric vars, the checkout host). A bad value fails closed with `503` and a named log line.
- **Secrets at rest:** tokens, codes, pre-cookies and sessions are stored as SHA-256. Log lines carry no emails, and paths are logged with any token-shaped segment replaced by `:token`. Tables that send mail or show it to admins hold plain emails.
- **No CORS.**

## 13. Operating it alone

1. **Outbox.** `outbox(id, kind, to_email, ref_id, attempts, next_at, locked_until, sent_at, last_error)` is written in the processor's batch.
   - The minute cron leases at most 20 rows at a time and sends them through Postmark with backoff.
   - Links carrying tokens are minted at send time.
   - An outbox row's `ref_id` is unique (`welcome:<subscription>`, `alert:hold:<transaction>`, `claim:assign:<seat>` …), so re-processing does not mail twice.
   - After 10 failed attempts (about 8 hours) a row is closed as "gave up" and the operator is told, so one hard-bounced address cannot hold the health check down.
   - The cron sends mail before it reads Paddle, so a sign-in link does not wait behind a slow Paddle.
2. **Reconcile, daily.**
   - Re-read every subscription D1 knows whose status is not canceled for more than 60 days, plus their transactions and adjustments, whether or not anything looks different.
   - Then discover subscriptions whose webhooks never came: daily, newest first until a page holds only known ids; weekly, every page. A scan that runs out of pages is not recorded as complete; it runs again the next day and the operator is alerted.
3. **Alerts:**
   - A cron run pings an **external dead-man URL** (`DEADMAN_URL`, e.g. a healthchecks service) only when nothing is stuck: no unsent mail or alert, and no dirty row, older than an hour. A silent Worker, failing Paddle reads or a Postmark outage all stop the ping and are noticed from outside.
   - Alerts also go to `OPERATOR_EMAIL` through Postmark:
     - an outbox row stuck for more than an hour;
     - a dirty row older than an hour, and once per row after 8 failed attempts (`scripts/admin.mjs drop-dirty` clears a row Paddle will never answer);
     - an unknown price id;
     - a chargeback, a refund or a partial refund;
     - the active key's signing window closing: weekly from 90 days out, daily in the last 14;
     - subscription discovery stopping short;
     - R2 snapshots off (weekly);
     - to the billing owner and admins rather than the operator: a team zip download.
4. **Key compromise runbook, containment first:**
   1. Set `SIGNING_DISABLED=1`. Every issuing path answers `503`: redeem, refresh, a seat download and the team zip.
   2. Rotate the Cloudflare API tokens and review account members and 2FA.
   3. Roll `PADDLE_API_KEY`, both webhook secrets and `POSTMARK_TOKEN`.
   4. Redeploy from reviewed source.
   5. Put `standby-Y−1` (in year Y; §3) into `ONLINE_SIGNING_KEY`, with its id, not-after and public key, and clear `SIGNING_DISABLED`. `/healthz` confirms the key matches and is inside its window.
   6. Ship a release that drops the stolen key and adds a replacement standby.
   7. Mail active seats to upgrade and refresh.
   8. Record the incident.

   Device tokens and sessions are not invalidated by default, because they live in D1, not in the key. If D1 access may have been compromised too (the Worker's secrets were exposed), also:
   - revoke all devices and sessions and mail new claim links;
   - check `team_admins`, `devices` and the override columns against the R2 snapshot and journal for rows no one asked for;
   - check Paddle for seat changes and charges the audit log does not explain;
   - rotate `EMAIL_PEPPER`, keeping the old one offline for 31 days, since R2 objects written before the rotation still need it for a restore.
5. **Yearly, in October:**
   1. Generate `online-Y+2` and `standby-Y+1`.
   2. Ship their public halves.
   3. Rehearse step 4 in staging.

   In the first week of December, the `online-Y+1` key goes into the Worker. Every binary released since October of Y−1 carries it, so the switch need not wait for January 1, and a month of margin covers an operator who is ill or away. If it hasn't happened, the old key stops signing at its window's end and `/healthz` fails; the alerts start 90 days before. There is no second operator: the encrypted key backup and this runbook are the continuity plan, and enterprise customers are told so (§14).
6. **Webhook secret rotation:** add the new secret as `…_NEXT`. Once both have verified in production for 48 hours, promote it and remove the old one.
7. **D1 and its restore:**
   - Migrations through `wrangler d1 migrations`, and Time Travel (30 days).
   - R2 (`SNAPSHOTS` binding, bucket `agnt-license-snapshots`) holds the journal (each minute; emails as tags) and a daily snapshot of the access tables (plain emails). Both are deleted by the cron a day after their 30 days (so a 30-day bucket lock never refuses the delete), with a bucket lifecycle rule at the same age as a backstop. The deploy token carries no R2 permission (deploying needs none), and a 30-day bucket lock refuses any earlier deletion, the Worker's own included.
   - **Restore checklist:**
     1. Set `MAINTENANCE=1` (every route but `/healthz` answers `503`, so no admin write lands on the database being rolled back) (the cron also stands still: no mail, pruning or journal shipping), `SIGNING_DISABLED=1` and `WEBHOOKS_ENABLED=0`.
     2. Restore D1 with Time Travel to point P.
     3. Mark outbox rows older than P as sent.
     4. Download the journal objects from P's day on, and the newest snapshot; run `scripts/restore.mjs`. It starts after the restored database's own journal high-water mark (the larger of the last shipped id and the highest unshipped id), so it follows commit order, not request clocks. It turns tags back into addresses (from the restored D1 and the snapshot) and prints SQL that re-applies, in order, every seat removal, device revocation, admin change, override, deletion request and ledger line made after P. Anything it cannot name (a seat assigned after P to someone in neither source) is listed for the team's admin to redo. Device evictions are journaled, so an evicted token stays revoked. It also voids every unspent redeem code, sign-in link and claim link and ends every admin session, because spending or superseding them after P is not journaled; seat holders ask for a new link. Finally it writes a mark at the highest replayed journal id, so new journal rows never reuse an id already in R2. Review the SQL, then run it, and clear `MAINTENANCE`.
     5. Restore the cron, set `WEBHOOKS_ENABLED=1` (Paddle redelivers failed webhooks), and let reconcile re-read Paddle.
     6. Clear `SIGNING_DISABLED`.

     The window for loss is whatever journal R2 had not taken at the time of the incident: a minute while R2 is up. Rows R2 did not take stay in D1 for up to 30 days and are inside Time Travel's restore. Devices redeemed after P are gone; those people redeem again. A device evicted after P comes back; the seat still holds at most 3.
8. **Support script `scripts/admin.mjs`**, run locally with wrangler credentials. It can:
   - show a team, its seats, devices and ledger;
   - add a first admin;
   - set `credit_days` or a budget;
   - set or clear `hold_override`;
   - re-send mail;
   - drop a dirty row Paddle will never answer;
   - export a person's data, or forget them.

   Every change it makes is audited and journaled.

   It cannot sign: one-off licenses are issued with the root key (`agnt license issue`) on beagle-ab.
9. **Environments:** `staging` (Paddle sandbox, its own D1 and R2, and a signing key no binary trusts) and `production`.

## 14. Enterprise paperwork

- **Sub-processors:**
  - Paddle (merchant of record; holds billing data);
  - Cloudflare (Worker, D1, R2; D1 location hint chosen at creation);
  - Postmark (email).
- **Data held:** billing-owner, admin and seat emails; seat assignments; Paddle ids; the issuance ledger. No machine identifiers, no usage, no IP addresses stored.
- **Retention** (the minute cron, in small batches): a removed seat's rows (seat, devices, links, ledger) are deleted, and audit lines naming the person reworded, 90 days after its last license's expiry or its removal, whichever is later. Ledger lines of the team's current period stay, with the address replaced, so they keep counting toward the budget (§8). Expired links, codes and sessions go after 7 days, rate counters after 2, sent mail and unshipped journal rows after 30, webhook event ids after 90. A sent welcome or alert keeps its row without address or content, because its reference is what stops a re-read from sending it again. R2 journal and snapshot objects go after 31 days.
- **Export and deletion:** on request, through the support script, at once in D1: seats, devices, links, codes, ledger (current-period lines stay, with the address replaced, for the budget), sessions, sign-in links, unshipped journal rows, and the person's name in audit and admin rows. The one exception is a billing owner's address on the Paddle customer record, which Paddle holds as merchant of record; it goes when the customer is changed or deleted in Paddle. The R2 journal holds only keyed tags. Daily snapshots hold plain emails, so a deletion reaches them when they age out, at most 31 days later; until then, a restore re-applies the deletion from the journal (§13.7). The DPA states this.
- A one-page security summary and a DPA template ship with the pricing page.

## 15. Where the code lives

**A new private repository, `agnt-license`,** local only until the operator approves creating it on GitHub.

Reasons:
- `AGENTS.md` scopes this repo to the binary and MCP server.
- The service has its own deploy, secrets, toolchain and cadence.
- Pricing configuration is business data.

The contract is pinned by `vectors.json`, owned here and copied there, plus a cross-check script that verifies a service-minted blob with `go run` against an agnt checkout.

## 16. Before go-live (operator)

1. **Paddle**, sandbox then live:
   - API key with the narrowest scope that works: read subscriptions, transactions, adjustments and customers; update subscriptions; create portal sessions. Stated blast radius: whoever holds the Worker's secrets can change any customer's seat quantity, and Paddle charges the card on file; customers get Paddle's receipt for every charge, each change is audited, and the operator rotates the key from the Paddle dashboard. The key, with the §3 scope, client-side token (`PADDLE_CLIENT_TOKEN`), notification destination and secret, product and prices (`PLANS`, with `checkout: true` and a `label` on the prices offered at checkout), and domain approval for the checkout host.
   - **Sandbox walk-throughs:**
     - a card purchase;
     - a seat increase, including a failed payment;
     - a renewal;
     - a full and a partial refund;
     - a chargeback;
     - a manual invoice: billed → paid, billed → past due → canceled, and a voided invoice;
     - whether the customer portal changes quantity;
     - that a seat increase's proration transaction (`origin: subscription_update`) lists the subscription's **new total** quantity in `items[].quantity`. The docs do not say. If it lists only the change, settled seats are under-counted: added seats get `402` after 30 days until the next renewal settles. That fails closed, but must be fixed before sales;
     - the CSP hosts Paddle.js needs on the checkout page.

     Record each event's timing and confirm §6 and §8 against them.
2. **Keys:** `scripts/keygen.mjs` on beagle-ab generates `online-2027`, `online-2028`, `standby-2026` and `standby-2027`, so the first release carries the standby the 2027 runbook installs (`standby-2026`, window to December 31, 2027). Sales open no earlier than January 1, 2027, the start of `online-2027`'s window.
   - Private halves: `online-2027` goes straight into `wrangler secret put`; the others go to an encrypted offline backup.
   - Public halves go into `online_keys.txt` in an agnt release before the first sale.
3. **Cloudflare:** hardware-key 2FA; a scoped deploy token; D1 and R2 for staging and production (bucket `agnt-license-snapshots` with a 30-day lifecycle rule and a 30-day bucket lock, bound as `SNAPSHOTS`); the Worker; Cron Triggers; rate-limit bindings; the custom domains `agnt.standardbeagle.com` and the checkout host.
4. **Postmark:** sender domain (DKIM and Return-Path DNS records on the standardbeagle.com zone), a transactional stream, link tracking **off**.
5. **Dead-man URL** from a monitoring service.
6. **Secrets:** `PADDLE_API_KEY`, `PADDLE_WEBHOOK_SECRET` (and `PADDLE_WEBHOOK_SECRET_NEXT` while rotating), `POSTMARK_TOKEN`, `ONLINE_SIGNING_KEY`, `EMAIL_PEPPER` (keyed tags in the R2 journal; keep a copy offline for restores), `OPERATOR_EMAIL`, `DEADMAN_URL`.
   Vars:
   - `ONLINE_KEY_ID`, `ONLINE_KEY_NOT_AFTER` and `ONLINE_PUBLIC_KEY`, which must equal the key's line in the shipped `online_keys.txt` (a later date makes binaries refuse every license; a public key that does not match the private one stops issuing with `503`); `ONLINE_KEY_SIGN_UNTIL` only to state the window outright;
   - `PADDLE_API_URL`, `PADDLE_CLIENT_TOKEN`, `CHECKOUT_HOST`, `ORIGIN`, `MAIL_FROM`, `PLANS` (`{"pri_…": {"name", "capabilities": [...], "checkout"?, "label"?}}`), `SETTLE_DAYS` (default 30), `MANUAL_PROVISIONAL_DAYS` (the default `credit_days` for new invoiced teams, 45), `HOLD_ON_CHARGEBACK_WARNING` (hold on a chargeback warning, not only on a chargeback);
   - switches: `SIGNING_DISABLED`, `SALES_OPEN`, `WEBHOOKS_ENABLED`, `MAINTENANCE`;
   - never in production: `ALLOW_NO_RATE_LIMITS` (tests only; without it a missing rate-limit binding fails closed).
7. **Plan:** Workers Paid (the minute cron reads up to 25 subscriptions, several Paddle requests each).

## 17. Implementation status (2026-12-09)

Built in `agnt-license` and covered by its tests (130 tests; 84 mutants of the guards, each killed by the suite):
- the lk signer and the contract vectors;
- webhook verification, dedupe and dirty marking;
- the leased, generation- and owner-guarded processor, with boundary re-reads;
- `computeTeam` and `issuable` with the §6 rules: seat tiers, per-payment coverage spans, trust only for same-shape renewals, zero-total payments, one manual-invoice predicate that outranks `past_due`;
- claim, redeem, refresh, a seat download and the team zip, with the issuance ledger, the budget and replacement probation;
- two-step admin sign-in, sessions, team authorization re-checked inside every write, Origin checks;
- seat assign/remove/revoke/resend, admins add/remove, CSV;
- the owner's seat change (preview and apply through Paddle) and the customer-portal redirect;
- the checkout origin;
- the journal to R2 with keyed tags (every address in an entry), the daily snapshot (one per slot, unique keys), 30-day expiry in R2 and D1, `scripts/restore.mjs` replaying by commit order, and the `MAINTENANCE` switch;
- the leased outbox with Postmark and dead-lettering;
- reconcile (paged discovery, weekly full scan, completeness alert), stuck-work alerts, the signing-window alert and enforcement, the dead-man ping, `/healthz`, retention pruning, configuration validation;
- `scripts/keygen.mjs`, `scripts/admin.mjs`, `scripts/restore.mjs` and `scripts/crosscheck.sh`.

Built in agnt (`internal/license`, `cmd/agnt/license.go`): trusted keys with caps; payload fields; `agnt license redeem`/`refresh`; `agnt activate` from a file or stdin; seat-aware status and gate messages.

**Not verified until the sandbox walk-through (§16):** proration transactions' quantity, the checkout CSP hosts, the customer portal's quantity controls.

**Known residuals:**
- An issued license cannot be recalled (§1): a chargeback after settlement, or a refund of settled money, stops new licenses but not ones already issued.
- A partial refund changes nothing automatically; the operator decides.
- Two first issuances racing can both take the last full-term place (the probation count is read before the ledger write); the budget itself is checked inside the write.
- Every refresh writes a ledger line; a device refreshing far more than needed is bounded by the per-device rate limit, not deduplicated.
- The seat-change and portal Paddle calls check the owner just before calling Paddle, not inside a D1 write. The money-moving action rests on the billing owner's mailbox, like every admin action (no second factor, §1).
- A restore names a person assigned after the restore point only if they appear in the restored D1 or the newest snapshot; otherwise the admin redoes it.
- One operator; continuity is the encrypted key backup and the runbook (§13).
