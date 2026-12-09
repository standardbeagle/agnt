# agnt Pro license service: Paddle + our own signer

**Date:** 2026-12-09
**Status:** Design, round 3, with a first implementation in `agnt-license` (§17 lists what is built and what is not). Nothing is deployed and no account exists yet. §16 lists what the operator must provide before go-live.
**Host:** `https://agnt.standardbeagle.com`, a Cloudflare Worker with a D1 database, Cron Triggers and Postmark.
**Code:** a new private repository, `agnt-license` (§15). This repo gains only the client side: trusting several signing keys with caps, the new payload fields, and `agnt license redeem` / `agnt license refresh`.

## 1. Goal, promise, non-goals

Sell agnt Pro to individuals and teams through Paddle, the merchant of record. Paddle handles tax, invoices, purchase orders, net terms and wire transfer. The service turns **what Paddle says was paid** into **signed offline licenses** that the binary checks against embedded public keys (`internal/license`).

**The promise:** the binary never needs the network to use Pro. It contacts the service only when a person runs `agnt license redeem` or `agnt license refresh`.

**The price of the promise:** an issued license cannot be recalled. Removing a person, canceling, refunding or a stolen online key all stop *new* licenses. A license already issued, and any copy of its file, keeps working until it expires, plus 14 days of grace. A license file is a bearer credential with no binding to a machine.

§6 keeps unsettled money on short licenses and §8 caps how many licenses are issued. Together they keep the exposure small. Enterprise IT should read "removing someone takes effect at their license's expiry", and the admin page shows that date for each person.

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
- **Online key `online-Y`:** signs from January 1 of year Y to the end of Y. Its **not-after** is the end of Y + 400 days, which is about February 4 of Y+2.
- **Standby key `standby-Y`:** may sign from the day it is installed until the end of Y+1. Its not-after is the end of Y+1 + 400 days. It is installed only by the compromise runbook (§13.4).

The binary accepts a license from an online or standby key only when all of these hold:
- `issued_at` is set and is no more than a day ahead of the clock;
- `expiry` is after `issued_at`;
- `expiry` ≤ the key's not-after;
- `expiry − issued_at` ≤ 400 days.

`internal/license/online_keys.txt` lists each key as `name not-after base32`.

**Embedding.** Every release embeds the keys `online-Y` and `online-Y+1` and the standby `standby-Y`, for the current year Y. Each October, a release adds `online-Y+2` and `standby-Y+1`. So a binary released in any month carries keys whose windows run at least 12 months ahead. A binary never upgraded keeps accepting refreshed licenses for at least 12 months after its release, and then must be upgraded. Licenses it already holds still run to their expiry. Private halves stay offline on beagle-ab with an encrypted backup. A key goes into the Worker only when its window opens, or when the runbook needs the standby.

**What a stolen key can do, honestly:** the thief controls `issued_at`, so they can mint licenses that binaries accept until the key's not-after: up to about 25 months away for an online key, and up to about 37 months for a standby installed early in its first year, plus 14 days of grace. The binary enforces expiry and term, not the signing window. Dropping the key in a release protects only upgraded binaries. It also invalidates, on upgraded binaries, every legitimate license that key signed; those holders run `agnt license refresh` and get one signed by the standby. The cap is what makes the damage end at all. Putting the root key in the Worker would make it permanent.

**The Cloudflare account is the real trust root,** since anyone who can deploy code can read the key. That account:
- uses hardware-key 2FA, with no other members;
- deploys only with an API token scoped to this Worker, its D1 databases and its R2 bucket;
- runs a Worker with **no runtime npm dependencies**; the bundle is reviewed source;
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

- **Self-serve by card:** Paddle Checkout on `/pricing`, with a seat count. A one-seat purchase **auto-assigns** the seat to the buyer and puts the claim link in the welcome mail.
- **Changing seats:** an owner-only "Change seats" form. It previews the change with Paddle's subscription preview, then updates with `proration_billing_mode: prorated_immediately` and `on_payment_failure: prevent_change`. For card subscriptions, the quantity therefore changes only when the proration charge succeeds.
  - Reductions apply at once with `proration_billing_mode: prorated_next_billing_period`, so Paddle credits the unused time on the next bill. (Paddle's `scheduled_change` covers cancel, pause and resume only, not quantity.)
  - Known gap: a seat increase whose proration charge is later refunded leaves the higher card quantity issuable; only a chargeback holds the team. Reconcile alerts the operator on any refund, who reduces the quantity in Paddle.
  - Whether Paddle's own customer portal can also change quantity is checked in the sandbox (§16). If it can, the same rules still hold, because issuance reads paid transactions.
- **Enterprise by invoice:** the operator creates a subscription with `collection_mode: "manual"` in Paddle, with a PO number and net terms, and `custom_data.admin_email` naming IT's seat admin (§9). Paddle invoices each period.
- **Billing self-service** (payment method, invoices, cancellation) happens in Paddle's customer portal, which only the billing owner opens (§9).

## 6. What may be issued: one function, worked dates

`issuable(team, seat, now)` decides every redeem, refresh and download.

**Inputs**, all derived from D1 rows the processor maintains (§7):

- **settled paid-through:** the latest `billing_period.ends_at` among the subscription's transactions that are `paid`/`completed` and not reversed (§7). Settlement guards a customer's *first* money only: once any payment on the subscription is `SETTLE_DAYS` (default 30) old, every later payment counts as settled at once, so monthly renewals run to period end + 7. Manual collection (wire, no chargebacks) is settled at once.
- **unsettled paid-through:** a first card payment less than `SETTLE_DAYS` old gives a cutoff of min(paid date + `SETTLE_DAYS`, period end + 7). Most refunds and chargebacks come early. A new annual buyer gets a 30-day license, and their first refresh after day 30 gets the full year. The welcome mail says so, and an air-gapped admin downloads after settlement.
- **manual credit:** for `collection_mode: manual`, an invoice for the current period that is `billed` but unpaid gives a provisional cutoff = min(period end, billed date + the team's `credit_days`).
  - `credit_days` defaults to 45 and is set per team by the operator, for example 75 for net-60.
  - 0 means nothing is issued until the invoice is paid.
  - A `canceled` invoice (`transaction.canceled`) gives no credit.
- **trial:** a `trialing` subscription's provisional cutoff is the end of the trial.

**Blocked** (nothing is issued) when any of these hold:
- the subscription is `paused` or `canceled`, including an *immediate* cancel or pause, by policy;
- the team has a `billing_hold`;
- the subscription is `past_due` and the seat has never been issued a license;
- the subscription has no settled or unsettled paid period, credit, or trial.

`past_due` with an earlier issuance re-issues at most the seat's previous expiry.

**Expiry:**
```
cutoff   = the latest of:  settled paid-through + 7 days
                           min(paid date + SETTLE_DAYS, period end + 7 days)   (unsettled first payment)
                           provisional cutoff                                    (manual credit or trial, no slack)
expiry   = max(previous expiry for this seat, min(cutoff, key not-after))
expiry   = min(expiry, key not-after, now + 400 days)    (the binary's caps always win)
```
Refresh never shortens a license a seat already holds. If the result is not in the future, the answer is `402`. The binary adds its own 14 days of grace.

**Worked examples:**

| Situation | License | With 14-day grace |
|---|---|---|
| Card, annual, paid 2027-03-10, redeemed the same day | expires 2027-04-09 (settling) | — |
| Same buyer refreshes on 2027-04-12 | expires 2028-03-17 (period end + 7) | — |
| Invoice, net-30, billed 2027-03-10, unpaid, `credit_days` 45 | expires 2027-04-24 | works to 2027-05-08 |
| Same invoice never paid | nothing more is issued | worst case 59 days from billing |
| Card, monthly, first paid 2027-03-10, renewal paid 2027-05-10, refreshed 2027-05-11 | expires 2027-06-17 (period end + 7) | — |
| Invoice paid by wire 2027-03-10 for a year | expires 2028-03-16 at once | — |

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
| `chargeback_reverse` | clears that transaction's hold. Each disputed transaction is tracked on its own, so clearing one does not clear another |
| `credit_reverse` | subtracts from the credits counted |
| `chargeback_warning` | alert only (`HOLD_ON_CHARGEBACK_WARNING`, default off) |
| status other than `approved` | counts for nothing |

Adjustment *types* (`full`, `partial`, `tax`, `proration`) do not change the rule; the action and the amounts do. A transaction with a zero grand total is never "reversed". A lost chargeback keeps its hold until the operator sets `hold_override` (or Paddle records a `chargeback_reverse`).

`billing_hold` is derived from adjustments, not set by hand, so `computeTeam` and the support script cannot fight. The operator's override is a separate `teams.hold_override` column with a reason.

## 8. Teams, seats and issuance

- **Seat count:**
  - Card subscriptions: the subscription's `PLANS` quantity, which only changes once paid (§5).
  - Manual subscriptions: the quantity on the latest paid or credited invoice for the period.
  - A scheduled reduction counts from the boundary at which Paddle applies it.
- **Within count:** active seats rank by (`assigned_at`, `id`). Only the first *count* are issuable. When there are too many, assigning stops, the admin page asks for removals, and seats over the count get `402`.
- **Issuance ledger:** `issuances(id, seat_id, team_id, recipient_email, device_id NULL, via, key_id, issued_at, expiry, license_sha256)` records every license before it is returned. Redeem, refresh and download each run their eligibility check and their ledger insert as one conditional statement set, so concurrent requests cannot both slip past the budget.
- **Budget against churn:** per billing period, distinct `recipient_email`s issued a license may number at most `max(seats + 2, seats × 2)`. The operator can raise it per team.
- **Removing a seat** ends its claim links and device tokens at once. The page shows "has a license valid until <expiry> (+14 days of grace)", read from the ledger.

## 9. People and roles

**Billing owner.**
- The billing owner is the email on the Paddle customer, kept in `customers` and updated by `customer.updated`. Only the billing owner can open Paddle's customer portal, because that session covers the whole Paddle customer, every subscription billed to it. The portal link goes to that address; it is never shown on the page.
- Changing the billing owner is done in Paddle, by the customer or by Paddle support. It is never done by this service, because Paddle is the billing authority.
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
- every POST requires `Origin` to be exactly the site, refusing a missing or `null` value; `Sec-Fetch-Site`, when the browser sends it, must be `same-origin`;
- **Sign out** deletes the session row at once;
- admin POSTs are limited to 60 per minute per session.

**Audit.** `admin_audit(team_id, actor_email, action, target, at)` holds plain emails, because admins read it on the page. It is retained like seats (§14). A daily R2 snapshot of the audit and issuance tables, kept 30 days on a rolling basis, is planned for restore checks (§13.7); it is not built yet (§17), and deletion requests (§14) must also be applied to snapshots younger than 30 days.

**Bulk.** Paste a list of emails to assign; export seats as CSV (cells cannot start a formula); download a seat's license file for an air-gapped machine (audited, ledgered, inside the budget). A whole-team zip is planned (§17).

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
   - The license file is copyable regardless, so rotation would add no real protection.
   - A token dies when its seat is removed, the device is revoked on the admin page, or the seat holder redeems a 4th device; the oldest device is then dropped.
4. **Air-gapped:** an admin downloads a seat's license file (ledgered) for `agnt activate`.
5. **Monthly plans:** someone on a monthly plan must run `agnt license refresh` after each renewal. The license ends at period end + 7 days, plus 14 days of grace. These all say so:
   - `agnt license status`;
   - the grace warning Pro tools print;
   - the welcome mail.

## 11. The binary's side (this repo)

- `internal/license`: trusted keys = root, then online and standby keys with the §3 caps. `ValidateKey` names the key that verified and the cap a license broke. Payload gains `team_id`, `seat_id` and `key_id`.
- `agnt license redeem <code> [--server]`:
  - the server is `--server`, or `AGNT_LICENSE_SERVER` (redeem only), or `https://agnt.standardbeagle.com`;
  - it must be HTTPS, or HTTP on loopback, and must be an origin only: no path or credentials;
  - the origin is saved with the device token.
- Residual: whoever controls the environment of `agnt license redeem` (for example a hostile `.envrc` setting `AGNT_LICENSE_SERVER`) receives the one-time code and can redeem it first. The code lives 10 minutes and the claim link gives 3, so the loss is one device slot; `--server` and the variable are printed by `redeem`'s help.
- `agnt license refresh` sends the token only to the saved origin, follows no redirects, verifies the license, and requires the same seat. Timeout 15 s; reply at most 64 KiB.
- `agnt license status`, Pro grace warnings and the expiry refusal name `agnt license refresh` for seat licenses.
- Nothing contacts the network on its own.

## 12. Public endpoint hardening

Every route is bounded. The routes that need no session are:
- `/pricing`, and the claim and admin-link landing pages;
- `/claim/resend` and `/admin/login`, which reveal nothing;
- `/v1/redeem`, where the code is the credential;
- `/v1/refresh`, where the token is the credential;
- the signed webhook.

- **Bodies:** JSON at most 16 KiB; webhook at most 1 MiB, read with a counted limit.
- **Rate limits:**
  - **Cloudflare rate-limit bindings**, per IP, in 60-second periods: login 5 (also on the sign-in link POST), resend 5, redeem 10, refresh 30, claim POST 10. They count per Cloudflare location, so they are approximate. A missing binding **fails closed** (`503`), except with `ALLOW_NO_RATE_LIMITS=1` for a local run.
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
- **Health:** `/healthz` answers 200 only when D1 answers and the signing key matches `ONLINE_PUBLIC_KEY`.
  - Checkout (Paddle.js) is served from a **separate origin**, never from `agnt.standardbeagle.com`: third-party script on the admin origin could fetch admin pages with the session cookie. This origin's `/pricing` only says what is on sale and links there; until sales open it says "not on sale yet" and takes no payment.
- **Secrets at rest:** tokens, codes, pre-cookies and sessions are stored as SHA-256. Log lines carry no emails, and paths are logged with any token-shaped segment replaced by `:token`. Tables that send mail or show it to admins hold plain emails.
- **No CORS.**

## 13. Operating it alone

1. **Outbox.** `outbox(id, kind, to_email, ref_id, attempts, next_at, locked_until, sent_at, last_error)` is written in the processor's batch.
   - The minute cron leases at most 20 rows at a time and sends them through Postmark with backoff.
   - Links carrying tokens are minted at send time.
   - An outbox row's `ref_id` is unique (`welcome:<subscription>`, `alert:hold:<transaction>`, `claim:assign:<seat>` …), so re-processing does not mail twice.
   - After 10 failed attempts (about 8 hours) a row is closed as "gave up" and the operator is told, so one hard-bounced address cannot hold the health check down.
2. **Reconcile, daily.**
   - Re-read every subscription D1 knows whose status is not canceled for more than 60 days, plus their transactions and adjustments, whether or not anything looks different.
   - Then discover subscriptions whose webhooks never came: daily, newest first until a page holds only known ids; weekly, every page.
3. **Alerts:**
   - A cron run pings an **external dead-man URL** (`DEADMAN_URL`, e.g. a healthchecks service) only when nothing is stuck: no unsent mail or alert, and no dirty row, older than an hour. A silent Worker, failing Paddle reads or a Postmark outage all stop the ping and are noticed from outside.
   - Alerts also go to `OPERATOR_EMAIL` through Postmark:
     - an outbox row stuck for more than an hour;
     - a dirty row older than an hour, and once per row after 8 failed attempts (`scripts/admin.mjs drop-dirty` clears a row Paddle will never answer);
     - an unknown price id;
     - a chargeback or partial refund;
     - the active key's window closing within 90 days without the next key in the Worker.
4. **Key compromise runbook, containment first:**
   1. Set `SIGNING_DISABLED=1`. Redeem and refresh answer `503`.
   2. Rotate the Cloudflare API tokens and review account members and 2FA.
   3. Roll `PADDLE_API_KEY`, both webhook secrets and `POSTMARK_TOKEN`.
   4. Redeploy from reviewed source.
   5. Put `standby-Y` into `ONLINE_SIGNING_KEY` and clear `SIGNING_DISABLED`.
   6. Ship a release that drops the stolen key and adds a new standby.
   7. Mail active seats to upgrade and refresh.
   8. Record the incident.

   Device tokens and sessions are not invalidated by default, because they live in D1, not in the key. If D1 access may have been compromised too, revoke all devices and sessions and mail new claim links.
5. **Yearly, in October:**
   1. Generate `online-Y+2` and `standby-Y+1`.
   2. Ship their public halves.
   3. Rehearse step 4 in staging.

   On January 1, the new `online-Y+1` key goes into the Worker. An alert fires if it hasn't.
6. **Webhook secret rotation:** add the new secret as `…_NEXT`. Once both have verified in production for 48 hours, promote it and remove the old one.
7. **D1:**
   - migrations through `wrangler d1 migrations`, and Time Travel (30 days).
   - **Restore checklist:**
     1. Set `SIGNING_DISABLED=1` and pause cron.
     2. Restore.
     3. Mark outbox rows older than the restore point as sent.
     4. Re-apply removals and revocations made after the restore point, from the R2 snapshot once it exists (§17); until then, from the admins' own records and Postmark's sent-mail log.
     5. Reconcile with Paddle.
     6. Resume.

     Devices redeemed after the restore point are gone; those people redeem again.
8. **Support script `scripts/admin.mjs`**, run locally with wrangler credentials. It can:
   - show a team, its seats, devices and ledger;
   - add a first admin;
   - set `credit_days` or a budget;
   - set or clear `hold_override`;
   - re-send mail.

   It cannot sign: one-off licenses are issued with the root key (`agnt license issue`) on beagle-ab.
9. **Environments:** `staging` (Paddle sandbox, its own D1 and R2, and a signing key no binary trusts) and `production`.

## 14. Enterprise paperwork

- **Sub-processors:**
  - Paddle (merchant of record; holds billing data);
  - Cloudflare (Worker, D1, R2; D1 location hint chosen at creation);
  - Postmark (email).
- **Data held:** billing-owner, admin and seat emails; seat assignments; Paddle ids; the issuance ledger. No machine identifiers, no usage, no IP addresses stored.
- **Retention** (the minute cron, in small batches): a removed seat's rows (seat, devices, links, ledger) are deleted, and audit lines naming the person reworded, 90 days after its last license's expiry. Expired links, codes and sessions go after 7 days, rate counters after 2, sent mail after 30, webhook event ids after 90.
- **Export and deletion:** on request, through the support script.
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
   - API key with the §3 scope, client-side token, notification destination and secret, product and prices (`PLANS`), and domain approval.
   - **Sandbox walk-throughs:**
     - a card purchase;
     - a seat increase, including a failed payment;
     - a renewal;
     - a full and a partial refund;
     - a chargeback;
     - a manual invoice: billed → paid, billed → past due → canceled, and a voided invoice;
     - whether the customer portal changes quantity.

     Record each event's timing and confirm §6 and §8 against them.
2. **Keys:** `scripts/keygen.mjs` on beagle-ab generates `online-2027`, `online-2028` and `standby-2027`.
   - Private halves: `online-2027` goes straight into `wrangler secret put`; the others go to an encrypted offline backup.
   - Public halves go into `online_keys.txt` in an agnt release before the first sale.
3. **Cloudflare:** hardware-key 2FA; a scoped deploy token; D1 and R2 for staging and production; the Worker; Cron Triggers; rate-limit bindings; the custom domain `agnt.standardbeagle.com`.
4. **Postmark:** sender domain (DKIM and Return-Path DNS records on the standardbeagle.com zone), a transactional stream, link tracking **off**.
5. **Dead-man URL** from a monitoring service.
6. **Secrets:** `PADDLE_API_KEY`, `PADDLE_WEBHOOK_SECRET` (and `PADDLE_WEBHOOK_SECRET_NEXT` while rotating), `POSTMARK_TOKEN`, `ONLINE_SIGNING_KEY`, `OPERATOR_EMAIL`, `DEADMAN_URL`. Vars: `ONLINE_KEY_ID`, `ONLINE_KEY_NOT_AFTER` and `ONLINE_PUBLIC_KEY`, which must equal the key's line in the shipped `online_keys.txt` (a later date makes binaries refuse every license; a public key that does not match the private one stops issuing with `503`); `SIGNING_DISABLED`, `SALES_OPEN`, `WEBHOOKS_ENABLED`.
7. **Plan:** Workers Paid (the minute cron reads up to 25 subscriptions, several Paddle requests each).

## 17. Implementation status (2026-12-09)

Built in `agnt-license` and covered by its tests (85 tests, 42/42 mutants killed):
- the lk signer and the contract vectors;
- webhook verification, dedupe and dirty marking;
- the leased, generation- and owner-guarded processor;
- `computeTeam` and `issuable` with the §6 rules;
- claim, redeem, refresh and download with the issuance ledger and budget;
- two-step admin sign-in, sessions, team authorization, Origin checks;
- seat assign/remove/revoke/resend, admins add/remove, CSV;
- the leased outbox with Postmark;
- reconcile (paged discovery, weekly full scan, canceled subscriptions age out by Paddle's `canceled_at`), boundary re-reads, stuck-work and dead-letter alerts for Paddle reads and mail, the dead-man ping, `/healthz`, retention pruning;
- issuance re-checks, in the ledger insert, that the team row is unchanged since it was read; seat capacity and the last-admin rule are checked inside their writes;
- the not-on-sale pricing page;
- `scripts/keygen.mjs`, `scripts/admin.mjs` and `scripts/crosscheck.sh`.

Built in agnt (`internal/license`, `cmd/agnt/license.go`): trusted keys with caps; payload fields; `agnt license redeem`/`refresh`; seat-aware status and gate messages.

**Not built yet:**
- the owner's "Change seats" form and the Paddle customer-portal session;
- the separate-origin checkout page;
- the daily R2 snapshot;
- the whole-team license zip;
- the key-window-closing alert;
- `customer.created`/`customer.updated` handling beyond refreshing the stored email;
- known residuals from the code review: an admin's role is checked at the start of a request, not inside each write (a removal lands on their next request); audit lines for same-millisecond repeats can double; seat count and expiry for manual invoices are chosen from the covering invoices separately.
