# Persona handoff: finish the other side of a multi-user flow

Status: MVP built (this doc). Council: astra, neon, fable, glm, round 1 (2026-12-09),
weighted median 6.97 on the brief; the consensus below answers its problems.

## Problem

Multi-user flows (request → approve → fulfil) are slow to develop: to see the
requester's screen change after an approval you sign out, sign in as the
approver, find the item, act, sign back in and find your place again.

## Shape (consensus: A only)

A **handoff** is one other person's action, written by the AI (or by hand) as a
JSON file in `.agnt/handoffs/<name>.json`. agnt runs it as that persona,
through the dev proxy, while the developer stays signed in as themselves.

```json
{
  "label": "Approve #{id} as Morgan",
  "persona": "morgan",
  "client": "desk-web",
  "page": "/requests/{id}",
  "requests": [
    {"method": "POST", "path": "/api/requests/{id}/approve", "body": {"note": "ok"}}
  ]
}
```

Cut: shadow headless browsers (B). Deferred: side-by-side persona panes (C),
pending-step probes, chained handoffs, CSRF capture from HTML.

## Identity (consensus: the app's own login, per-persona session)

agnt is the issuer, so it signs the persona in through the app's real login:
it requests the client's `login-path` through the proxy with a cookie jar that
holds the persona cookie, follows the app's redirect to the issuer's
`authorize`, and lets the app's callback set its session cookie. The jar is
kept in memory per (proxy, client, persona), dropped when the dev-oidc block
changes, and re-signed once on a 401 or a redirect to the login path. Cookie-
session apps work unchanged. `"auth": "bearer"` instead sends an access token
the issuer mints, for API-only apps that accept the dev issuer's tokens.

## Finding the right item (consensus: explicit, no `{latest}`)

- `page`: a pattern matched against the developer's current page; its
  `{name}` segments become variables. The chip shows "Approve #42 as Morgan"
  only when the page matches.
- `capture` on a request: JSON pointers into its JSON response
  (`{"id": "/0/id"}`), usable by later requests.
- A variable with no value refuses the run before anything is sent.

## Trigger

- The persona chip grows **Other people**: one row per handoff, labelled with
  the variables filled in, the persona marked "test persona", and the request
  list in the row. Pressing it runs it; the row shows the result
  ("✓ 200 · Morgan (test persona)" or "✗ 403 POST /api/… · first 300 chars").
- The AI runs the same handoff with `devauth {action: "handoff", name, page}`
  and lists them with `devauth {action: "handoffs"}`. Both go to the one
  endpoint, `POST /__agnt/oidc/handoff`.
- The developer's page is not reloaded (their draft and scroll stay); apps
  with live updates show the change themselves. `"after": "reload"` opts in.

## Limits (enforced at load and at run)

- Only where `dev-oidc` is declared; only for a **local** caller (the proxy's
  loopback listener, the same check as `mint`) and same-origin. Tailnet and
  tunnel callers are refused (MVP), and never see the list.
- Paths are relative to the proxied app: must start with `/`, never `//`, a
  scheme, a backslash, a `..` segment, or agnt's own `/__agnt` / `__devtool`
  routes. Redirects during sign-in may only stay on this proxy's loopback
  origin.
- Persona and client must be declared in `dev-oidc`. Unknown JSON fields,
  more than 10 requests, or a file over 64 KB make the handoff invalid; the
  chip and the tool show why.
- Each request expects `expect` (default: any 2xx or a 3xx that is not the
  login page). The run stops at the first failure and says which request,
  the status and what earlier requests already did.
- Every run is a proxy diagnostic (`persona_handoff`, info; failures
  `persona_handoff_failed`, warning, which reaches the AI) naming the run,
  persona, handoff, requests and outcome. Requests go through the proxy, so
  they are in the traffic log. No credentials are logged.
