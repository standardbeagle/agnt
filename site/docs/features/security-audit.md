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

It does not inject anything into the page to see what runs. The function behind
it is [`auditSecurity()`](/api/frontend/security-validation).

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

- Active probes inside the page. Nothing drives the URL, inputs, `postMessage`,
  storage or `window.name` to see whether a value reaches a dangerous sink.
- Anything behind sign-in. The probe sends no session, because agnt's traffic
  log redacts credentials. For the same reason `jwt` reports not tested.
- One user reading another's data, stored XSS, header injection, GraphQL, form
  and multipart bodies, weak or expired JWTs, and double-submit races.
- Prototype pollution, service workers and source-to-sink tracing in the page.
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

From your AI with the [`security_audit`](/docs/mcp-tools#security_audit-tool)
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
