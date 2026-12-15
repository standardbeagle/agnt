---
sidebar_position: 10
---

import DemoVideo from '@site/src/components/DemoVideo';

# Security Audit

agnt's security audit is a **baseline** that helps you move an app out of
development. It has two halves that read as one report: a **page** audit that
runs in the browser over your live page, and an **API** audit that actively
probes the endpoints agnt saw your app call. They cross-link, so a header
finding on the page points at the request that should carry it, and an API
finding points back at the page behaviour that reaches it.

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

Runs in the browser, same-origin, over your live page and its own script files
and storage. Passively it checks:

- response and `<meta>` security headers and CSP quality, cookies, CORS as
  observed
- DOM XSS sources→sinks, prototype-pollution patterns, open redirect,
  `postMessage` listeners without an origin check (judged per script)
- service workers, source maps, secrets in bundles and browser storage, verbose
  errors

Active in-page canary probing (driving a source and observing whether a canary
reaches a sink) is event-driven and belongs to agnt's real-browser test tier, so
the synchronous page audit does not run it — it would not be able to observe a
sink honestly. For active testing, the API half below drives real requests. The
page half is the API reference
[`auditSecurity()`](/api/frontend/security-validation).

## The API half

Runs against the endpoints agnt observed your app call, on the proxy's own
upstream. It actively probes for:

- missing authentication on account/admin-scoped endpoints
- injection (SQL, path traversal, server-side template), judged by comparing
  against a baseline response and confirmed twice
- verbose error disclosure, CORS origin reflection, method tampering / TRACE
- JWT `alg:none` acceptance, and whether a short burst is rate-limited

Every check is reported **found**, **passed**, or **not tested** (with the
reason), and the report always lists what it did not cover.

## Recommended mutation tests

Alongside the findings, the audit lists mutation tests to run, in two labelled
parts:

- **Procedural** — deterministic, derived from the endpoints, parameters and
  bodies agnt observed. Each carries the request, the mutation, the expected
  safe response, why it matters, the risk, whether it changes data, and whether
  the active run already ran it.
- **AI-suggested** — the business-logic cases a rule cannot derive (a negative
  quantity, reusing a one-time coupon, skipping a checkout step, approving your
  own request). agnt hands your coding assistant a redacted brief; its
  suggestions are validated against a closed schema and the endpoints agnt
  actually observed before any of them can run.

AI-suggested tests are proposals until run; running one goes through the same
safety limits as every other probe.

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
- Probe traffic is labelled and kept out of your incident inbox, error alerts
  and flow history. Secrets are redacted from findings.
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

Or from the panel's **Audit → Security**.

## See also

- Demo: [A customer typed that button](/demos/audit-security)
- API: [Security & Validation Auditing](/api/frontend/security-validation)
- [Other audits](/api/frontend/quality-auditing) (accessibility, SEO, performance, loading)
- [Safe by default](/demos/safe-by-default) — agnt's own exposure posture
