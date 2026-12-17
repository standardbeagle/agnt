# Postmark mock: required coverage

Status: requirements, revised 2026-12-16. This is the contract the Postmark mock (`internal/mocks/messages.go`, `postmark_api.go`, `postmark_templates.go`) is built and judged against.

## Purpose

The mock makes an app exercise the edge cases its Postmark client has to handle in real use: bounces, inactive and suppressed recipients, complaints, unsubscribes, partial batch failures, provider outages, rate limits, lost responses, and webhooks that arrive late, twice or out of order. Each edge case can be made to happen on demand, so the app's handling gets tested.

It does not reproduce how Postmark answers a malformed request. A request that is malformed (bad JSON, missing headers, wrong field types, missing required fields) is refused loudly with a 4xx and a message saying what is wrong. Matching Postmark's exact status and ErrorCode for it is not required. The exception is a mistake a correct app can still make at run time, such as an over-limit batch or a template that fails to render; those are edge cases and belong in section 2.

So "matches Postmark" means this: **whenever Postmark would make a correct client take a different code path, the mock makes it take the same one,** with the same status, ErrorCode and response or webhook shape.

## 1. How each edge case is settled

The evidence for each edge case is one of the following, recorded in `docs/mocks/postmark-observed.md`:

- **Observed:** a response or webhook recorded from a Postmark **sandbox** server, kept as a sanitised fixture with synthetic server, domain and message ids under `internal/mocks/testdata/postmark/`.
- **Documented:** a sentence on postmarkapp.com/developer, with a link.

When they disagree, the observation wins. An edge case that sandbox cannot show and the docs do not state goes in **Known limits**, in `Info().Limits` and on the coverage page; it is never guessed.

Each edge case needs all four of these:

1. **A trigger:** a documented way to make it happen on demand. That can be a test address, a `mocks` event, a `mocks` fault or a playbook. Edge cases that need a trigger are marked ⚡.
2. **Fidelity:** the status, ErrorCode, response shape and webhook shape match the evidence.
3. **A test** that triggers it and asserts what the app would see, with a mutation check: the test fails when the behaviour is removed.
4. **Docs:** a line on the coverage page and in `site/docs/features/mocks.md` saying how to trigger it and what a correct client should do.

## 2. Edge cases the client must handle (in scope)

### Recipients and deliverability

| # | Edge case | What a correct client must do |
|---|---|---|
| R1 ⚡ | **Hard bounce.** The send succeeds, then a Bounce webhook arrives, the address goes inactive, and the next send to it gets 406. | Mark the address undeliverable, and stop retrying sends to it. |
| R2 ⚡ | **Soft and transient bounces.** These bounce types do not deactivate the address; the response and webhook are as observed. | Keep the address, and do not treat it as dead. |
| R3 ⚡ | **Some recipients inactive** within one send: as observed, either partial success with the "will not deliver to these inactive addresses" reply, or a refusal. | Deliver to the rest, and record the skipped addresses. |
| R4 ⚡ | **Spam complaint.** A SpamComplaint webhook arrives and the address is deactivated, as documented. | Stop sending, and honour the complaint. |
| R5 ⚡ | **Unsubscribe.** A SubscriptionChange webhook arrives and the address is suppressed on that stream only. | Respect the suppression per stream; mail on other streams still goes. |
| R6 ⚡ | **Reactivation.** `PUT /bounces/{id}/activate` sets `Inactive` and `CanActivate` as observed. A bounce that cannot be reactivated, or a second activation, gets the observed error. | Re-enable the address only when Postmark allows it. |
| R7 | **Suppression list reads and edits:** `GET /message-streams/{s}/suppressions/dump`, plus `POST .../suppressions` and `.../suppressions/delete`, as documented. | Sync the app's own list with Postmark's. |
| R8 ⚡ | **Unconfirmed From address:** the observed error, triggered by declaring the confirmed senders in `.agnt.kdl`. With no senders declared, any From is accepted, and that is listed as a Known limit. | Surface the misconfiguration, and do not retry. |

### Sending limits a correct app still meets

| # | Edge case | What a correct client must do |
|---|---|---|
| L1 | **Over 50 recipients:** the observed error. | Split the recipients across sends. |
| L2 | **Batch over 500 messages:** the observed error. A batch with some failing items answers 200, with each item's own `ErrorCode` and `Message`, in order. | Split the batch, and handle failures item by item. |
| L3 | **Size limits:** message and batch size, as documented or observed. Any lower cap the mock keeps is refused loudly and listed. | Detect oversize messages before sending, or handle the refusal. |
| L4 | **Template failures:** an unknown `TemplateId` or alias gives 1101, and a model that fails to render gives the observed error. Rendering follows Postmark's Mustachio: variables, dotted paths, triple braces, sections, inverted sections, each-loops, and layouts. `POST /templates/validate` returns the observed result shape. | Handle a missing template and a bad model, and validate templates before deploying them. |
| L5 ⚡ | **Message stream that doesn't exist or is archived:** the observed error. | Surface the configuration error. |

### Provider failures

| # | Edge case | What a correct client must do |
|---|---|---|
| P1 ⚡ | **Outage:** 500 or 503 with Postmark's ErrorCode (100 or 101). | Retry with backoff, and alert if it persists. |
| P2 ⚡ | **Rate limited:** 429. Postmark doesn't document the body, so the mock's body is a Known limit; the status is what matters. | Back off and retry. |
| P3 ⚡ | **Lost response:** Postmark sends the message, but the connection drops before the reply arrives. Postmark has no idempotency key, so a blind retry sends the mail twice. | Before retrying, check `GET /messages/outbound` (by recipient, tag or metadata) to avoid sending twice. The mock's search must find the message. |
| P4 ⚡ | **Slow response or timeout:** a latency fault, applied after the work is done, as a slow Postmark would behave. | Set a timeout, and handle a send that went through but timed out (see P3). |
| P5 ⚡ | **Token revoked while running:** 401 with ErrorCode 10. | Alert, and don't retry in a loop. |

### Webhooks

| # | Edge case | What a correct client must do |
|---|---|---|
| W1 | **Payloads.** Bounce, Delivery, Open, Click, SpamComplaint and SubscriptionChange match Postmark's documented example JSON field by field (`RecordType`, `MessageStream`, timestamps and their format), and match the API's state for the same address. | Parse every webhook type the app subscribes to. |
| W2 ⚡ | **Sent again:** the same webhook delivered twice. | Handle duplicates idempotently. |
| W3 ⚡ | **Out of order:** for example, a Delivery arriving after a Bounce for the same message. | Don't let a late event overwrite a newer state. |
| W4 ⚡ | **Delayed:** a webhook arriving minutes after the API call. | Don't assume a webhook arrives straight after the send. |
| W5 ⚡ | **App answered non-2xx:** the mock retries on Postmark's documented retry schedule, compressed in time and saying so. | Return 2xx only after the event has been stored. |
| W6 ⚡ | **Opens and clicks:** a `mocks` event records them, refused when the message's tracking was off. `GET /messages/outbound/opens`, `/clicks` and the per-message endpoints return them in the documented shapes. | Handle tracking data when the app uses it. |

### Reading back what was sent

| # | Edge case | What a correct client must do |
|---|---|---|
| Q1 | **Message search** (needed by P3): every documented filter, with matching rules (exact or substring, and what an empty value does) as observed, dates in Postmark's time zone, and count/offset limits as observed. **The search never silently drops a message the mock accepted.** If a memory cap forces eviction, the reply says so (correctness over performance). | Find a message to check whether it was already sent, and to reconcile. |
| Q2 | **Message details and dump:** `MessageEvents` as observed, an unknown id gives the observed error, and the dump returns the raw MIME. | Inspect a message's delivery history. |
| Q3 | **Bounce reads:** list, get, dump and delivery stats, with filters and `RecordType` as observed. | Reconcile bounces with the app's own records. |
| Q4 | **`GET /server`:** the documented shape with synthetic values. | Let clients that check the token at startup run. |

## 3. Malformed requests (loud refusal only)

Each of the following gets a 4xx and a message naming the problem; the exact Postmark code is **not** required:

- bad JSON;
- a missing or non-JSON `Accept` or `Content-Type` header;
- a missing token;
- a missing required field (From, To, or Subject/template);
- wrong field types;
- a bad attachment encoding;
- Metadata that breaks the documented shape;
- a malformed address.

What is required is that the mock never accepts any of them silently, and each is covered by one table-driven test.

## 4. Out of scope (501 naming the operation)

- Inbound mail and inbound rule triggers.
- `/stats/outbound*` apart from `/deliverystats`.
- `PUT /server`.
- The Account API.
- The Webhooks configuration API: webhook targets come from `.agnt.kdl`.

## 5. Free and Pro

The free/Pro split is unchanged (see the memory note `mocks-free-pro-split`):

- **Free:** sending, templates, the read APIs, and the real-world refusals in section 2 that need no trigger.
- **Pro:** triggering edge cases with ⚡, through faults, playbooks, and simulated bounce, complaint, unsubscribe, open and click events.

## Done when

- Every row R1–Q4 meets the four conditions in section 1, or has moved to Known limits with the reason sandbox and the docs couldn't settle it. At most 5 rows can end up as Known limits.
- Section 3 is one passing table-driven test.
- `docs/mocks/postmark-observed.md` exists and holds no private data.
- The summit panel, using the rubric judged against this file, scores a weighted median of at least 9 with every attribute at least 8. Fidelity is judged on section 2 alone, and on whether each edge case can be triggered on demand.
