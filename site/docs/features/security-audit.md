---
sidebar_position: 10
---

import DemoVideo from '@site/src/components/DemoVideo';

# Security Audit

agnt's security audit is a **baseline** that helps you move an app out of
development. It has two halves: a **page** audit that runs in the browser over
your live page, and an **API** audit that probes the endpoints agnt saw your app
call.

<DemoVideo
  src="/video/audit-security.webm"
  poster="/img/audit-security-poster.webp"
  label="Demo: on a coffee roaster's order page, a customer types an HTML Refund button into a delivery note. agnt's security audit grades the page F and names the issues; Claude fixes them and adds validation to the form and the API; the same payload is then refused, and the audit gives an A." />

*Full story: [A customer typed that button](/demos/audit-security).*

:::note This is a baseline, not a proof of security
It finds common, obvious problems so you can move out of development. It cannot
prove an app is secure, and it is **not** a penetration test or a code review. A
clean result means these checks found nothing, not that there is nothing to
find. An "A" never means "secure".
:::

## The page half

Runs in the browser over your live page. It only reads. It checks for:

- secrets in page source; markup and scripts open to
  XSS, `eval`, sensitive browser storage, mixed content, insecure forms,
  clickjacking protection in `<meta>`, redirect code, `postMessage` listeners
  without an origin check, third-party and inline scripts, missing SRI, `noopener`
- a **service worker** that can cache and replay responses
- scripts that merge input into objects by a key path (**prototype pollution**)
- an untrusted DOM source (the URL, `window.name`, `postMessage`, storage)
  flowing into an HTML or script sink in one statement (**DOM-XSS**, static read)
- secrets or tokens in **bootstrap JSON** the page already ships to the browser

The last four are listed in the shared check registry, so they appear in the
one coverage table above and can never claim a check the code does not run. By
default the page half only reads; it does not inject anything to see what runs.
The function behind it is [`auditSecurity()`](/api/frontend/security-validation).

### The opt-in active in-page probe

Off by default, and only when you start an **active** run, agnt can drive the
page's **own** inputs, URL fragment, `window.name`, `postMessage` and storage
with a single **inert marker** — a random token, never executable script — and
watch whether that marker reaches an HTML or script sink (`innerHTML`,
`insertAdjacentHTML`, `document.write`, `eval`, `Function`,
`setTimeout(string)`). It proves a DOM-XSS path by observing the marker arrive,
not by running a payload, so nothing it injects can run or deface the page. It
makes no network call and writes nothing that outlives the run, and every hook,
input value and storage key it touches is restored afterwards — even if a page
handler throws.

A second opt-in active check, **`signin-fail-open`**, uses agnt's own chaos
engine — the honest way to test it, because the API probe dials the upstream
directly and so bypasses the proxy and chaos. On a signed-in page it finds the
session/auth request the page made (for example `GET /api/session` or
`/api/me`, or on a GraphQL app a query named like `Me`, `Viewer`,
`CurrentUser` or `Session` on the shared `POST /graphql`), faults **just that
request** (that path and method, and for GraphQL that one operation),
re-exercises the gated view and watches what happens: if the page keeps
showing authenticated, protected content it **fails open** (the finding); if
it shows an error or sends you to login it **fails closed** (a pass). An
unnamed GraphQL session query cannot be singled out on a shared URL, so the
check reports **not tested** and asks you to name the operation; if no
session-like request was seen at all it says that, not that a session is
missing.

Turn it on with the panel's **Active in-page checks** opt-in. It then runs as
part of the security run, not after it:

- After its API checks the run stays open in an **in-page phase** while the
  panel runs the in-page checks. The phase ends when they finish, when you press
  **Cancel**, when the tab closes, or after **60 seconds**, whichever comes first.
- The run itself adds the fault — a 503 on that one request — and removes it on
  every one of those exits, so a closed or crashed tab cannot leave it behind.
  Your chaos engine's on/off state and your own chaos rules are never touched.
- The fault applies only to requests labelled with the run's random token. agnt
  re-exercises the page by booting it in a hidden, offscreen frame whose
  same-origin fetch/XHR calls carry that label, so your own tab is never
  faulted, and whatever the app does under the fault — failed calls, errors,
  a swallowed error — stays on the report instead of reaching your incidents,
  the agent, or the overlay.
- The verdict needs proof the fault landed: if the frame never fetched that
  path (the session check is a page navigation, or runs only on a user action),
  the check reports **not tested** rather than guessing.
- The in-page results — this check, the DOM-XSS sink probe and the four
  passive browser checks, passed and not tested alike — go into the run's
  report, so `security_audit {action:"status"}` lists them too, and the
  panel's report lists every check's status with the reason for each one not
  tested.
- Reading the result is **best-effort**: a login form, a redirect to a
  login/auth URL, or an empty or error view counts as failing closed; anything
  else counts as still signed in. The finding is marked **medium confidence**
  and says how it decided; confirm it against your app before acting.

**Known limit:** subresource loads in that hidden frame — images, scripts,
styles, the document itself — cannot carry the label, so they are neither
faulted nor kept out of incidents. If one of them gets an error answer during
the re-exercise, it is reported as ordinary app traffic. And because the app's
own code runs in that frame, it can read the run's token while the phase is
open (at most 60 seconds) and could use it to keep its own errors or requests
out of incidents for that time. The run's report states both limits whenever
the in-page phase ran.

## Running it from the panel

**Tools → Security: attack the dev API** opens a panel that runs in three steps,
so nothing surprising is sent:

1. **Before you run** — a preview, built from a dry run that sends nothing: the
   target, the routes that will be **skipped** (logout, payment, email), and the
   data-changing opt-ins (state-changing requests, and DELETE) shown **unticked**.
   The honest-billing note is here.
2. **Running** — a progress bar with the current phase, endpoints done, requests
   sent and a live findings count, and a **Cancel** button that stops the run
   within about a second.
3. **Report** — one combined page-and-API report, issues first with their fix,
   then the recommended mutation tests (a list; agnt does not run them). The
   honest-billing note is here too. A cancelled run says so and reports only what
   finished.

Only one run happens per proxy at a time; a second start is refused rather than
left spinning. The panel refuses to run from an untrusted (public tunnel)
connection, like every other privileged control.

## The API half

Sends requests to the endpoints agnt saw your app call, and to your front page,
without a signed-in session. It looks for:

- framing, MIME-sniffing and referrer headers on documents
- a missing Content-Security-Policy, or one that still lets injected script run
- session cookies without HttpOnly or SameSite
- source maps that hand out original source
- API responses without nosniff, or naming the server stack
- any origin allowed to read responses
- TRACE echoing requests back
- account data served without signing in
- a redirect target taken from input
- input reflected unescaped into HTML
- input reaching a NoSQL query as an operator
- input reaching a shell
- privileged fields accepted from the body
- wrong JSON types crashing the handler
- no limit on request-body size
- state change from a cross-site Origin without a token
- input reaching a SQL statement
- input reaching a file path
- input evaluated by a server-side template
- stack traces in error responses
- unsigned tokens accepted
- no limit on repeated requests
- a request that takes the server down

Every check is reported **found**, **passed**, or **not tested** (with the
reason), and the report always lists what it did not cover.

## What it does not cover

- Deep taint analysis. The page DOM-XSS, prototype-pollution and
  bootstrap-secret checks are **static heuristics** over the readable scripts:
  they flag the shape and name the risk, they do not prove an exploit, and they
  can miss a flow that spans files or is built at runtime. The active in-page
  probe confirms a real flow, but only for the inputs it drives, and only when
  you turn it on — it is off by default.
- Anything behind sign-in. The probe sends no session, because agnt's traffic
  log redacts credentials. For the same reason `jwt` reports not tested.
- One user reading another's data, stored XSS, header injection, GraphQL, form
  and multipart bodies, weak or expired JWTs, and double-submit races.
- Business logic. Recommended tests are a list; agnt does not run them.
- Endpoints agnt has not seen the app call.

## Recommended mutation tests

Alongside the findings, the audit lists mutation tests to run, in two labelled
parts:

- **Procedural** — deterministic, derived from the endpoints, parameters and
  bodies agnt observed. Each carries the request, the mutation, the expected
  safe response, why it matters, the risk and whether it changes data.
- **AI-suggested** — the business-logic cases a rule cannot derive (a negative
  quantity, reusing a one-time coupon, skipping a checkout step, approving your
  own request). agnt hands your coding assistant a redacted brief; its
  suggestions are validated against a closed schema and the endpoints agnt
  actually observed.

agnt does not run either kind for you. They are a list to work through.

## Safety

The active audit is designed to be safe to run against your own dev app:

- It only ever touches the **proxy's own configured upstream**, and only when
  that resolves to a loopback or private address. A public target is refused,
  with no override.
- The active API probe is a separate choice from the passive audit.
  State-changing requests (POST/PUT/PATCH and destructive GETs) need an explicit
  opt-in that warns test data will be created or changed; DELETE needs its own
  opt-in; logout, payment and email/SMS routes are skipped and listed.
- Hard caps bound request count, rate, concurrency, body size and duration —
  this is testing, not a load tool.
- Probe traffic is labelled and stays out of the traffic log and flow history. An
  error your dev server prints while being probed can still show up as an
  incident. Secrets are redacted from findings.
- If the dev server stops responding mid-run, the audit stops and names the
  request that preceded it.

## Running it

From your AI with the [`security_audit`](https://github.com/standardbeagle/agnt/blob/main/docs/mcp-tools.md#security_audit-tool)
MCP tool:

```
security_audit {proxy_id: "dev"}                      # page audit (passive)
security_audit {proxy_id: "dev", action: "recommend"} # + mutation-test list
security_audit {proxy_id: "dev", action: "api", active: true}
security_audit {proxy_id: "dev", action: "api", active: true, allow_state_change: true}
```

Both halves are in the panel's **Audit** menu. The panel's API run sends no
request that changes data; those opt-ins are on the MCP tool only.

## See also

- Demo: [A customer typed that button](/demos/audit-security)
- API: [Security & Validation Auditing](/api/frontend/security-validation)
- Guide: [Find API waste](/guides/api-flow-waste-ai)
- [Other audits](/api/frontend/quality-auditing) (accessibility, SEO, performance, loading)
- [Safe by default](/demos/safe-by-default) — agnt's own exposure posture
