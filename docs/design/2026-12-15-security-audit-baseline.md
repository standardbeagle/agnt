# Security audit baseline (page + API)

Date: 2026-12-15

## What this is

agnt's security audit is a **baseline** that helps a developer move an app out
of development. It has two halves that cross-link into one report:

- **Page (passive)** — `internal/proxy/scripts/audit-security.js`, run in the
  browser over the live page. Response/meta security headers and CSP quality,
  cookies, CORS as observed, DOM XSS sources→sinks, prototype pollution
  patterns, open redirect, postMessage (per script), service workers, source
  maps, secrets in bundles and storage, verbose errors. The `active:true` flag
  is acknowledged with a note (see Deferred, below): active in-page canary
  probing is event-driven and belongs to the real-browser tier, so the
  synchronous audit does not run it — observing a sink honestly needs a real
  browser.
- **API (active)** — `internal/secaudit`, run in the daemon against the
  endpoints agnt observed the app call: missing auth, injection canaries
  (SQL/path-traversal/template, judged differentially), verbose errors, CORS
  origin reflection, method tampering/TRACE, JWT alg:none, and a bounded
  rate-limit burst.

It also produces **recommended mutation tests** in two parts: procedural
(deterministic, derived from observed endpoints/params/bodies) and AI-suggested
(business-logic cases a rule cannot derive, proposed by the developer's own
coding assistant through a redacted brief, validated against a closed schema).

## What it is NOT

Billed truthfully everywhere (tool, report footer, panel, docs): this is a
baseline, **not** a proof of security, **not** a penetration test, and **not** a
code review. A clean result means these checks found nothing, not that there is
nothing to find. An "A"/high score never reads as "secure".

## Threat model and trust

The audit runs only when a developer asks for it, against their own dev app,
through a proxy they started. The active API probe is a separate, explicit
choice from the passive audit. The caller is the local agent over the daemon's
uid-scoped control socket; the proxy WS trust rules (`controlCallerTrusted`)
are unchanged, and nothing here is reachable by a tunnel visitor.

## Safety boundary (enforced in code, tested, mutation-checked)

The load-bearing control is `secaudit.ResolveTarget`:

- The probe only ever touches the **proxy's own configured upstream**. Endpoint
  strings supply method/path/body only; their origin is ignored, so an endpoint
  can never redirect the prober.
- The upstream is admitted only when **every resolved address** is loopback,
  private (RFC1918/ULA), link-local or tailnet. A public target, a DNS-rebinding
  mix (one public answer among many), a non-http scheme, or `0.0.0.0` is
  refused. There is **no agent-settable override**. The dialer re-asserts the
  guard and pins the resolved IPs so a late DNS answer cannot rebind the host
  between the check and the connection.

Other limits, all enforced and tested:

- **Caps** (`Budget.Clamp`): hard ceilings on request count (600), concurrency
  (6), rate (20/s), body size (64 KB) and duration (90 s). A caller may ask for
  less, never more. This is a baseline, not a load or DoS tool.
- **Consent** (`classifyRoute`): state-changing requests (POST/PUT/PATCH and
  destructive GETs) are withheld without `StateChanging` consent, with a plain
  warning that test data will be created or changed; DELETE is its own separate
  opt-in, never implied; logout/payment/email/SMS routes are skipped by default
  and listed.
- **Labelling**: every request carries `X-Agnt-Security-Probe`, and the prober
  dials the upstream directly (not through the proxy), so probe traffic never
  pollutes the traffic log, incidents, error alerts or flow history.
- **Redaction**: credentials are masked out of all finding evidence.
- **Server-death detection**: once the dev server stops answering after it had
  answered, the run stops and names the request that preceded it, reported as a
  finding.
- **Cancel / bounded run**: the whole run is bounded by the clamped duration and
  the caller's context.

Mutation guards assert the controls are load-bearing: `isPrivateProbeIP` must
never admit a public address, and a validated AI suggestion must target an
observed endpoint (never a free-form URL).

## Confidence and false positives

Active findings are confirmed by re-sending where feasible (a flake does not
survive a second identical request) and labelled high/medium/low. The
missing-auth probe only flags clearly account/admin-scoped paths, because a bare
`/api/` prefix is often public by design — the page-side audit, which has the
real session, covers access control the server-side heuristic cannot judge.

## What it does NOT cover (stated in every report)

- Session-cookie-authenticated endpoints are probed server-side **without** the
  browser's session (the proxy redacts cookies), so findings there are from an
  unauthenticated viewpoint; the page-side audit covers the authenticated
  session.
- Authorization between two real users (IDOR/BOLA) without configured dev-OIDC
  personas is not tested (reported as not-tested with the reason).
- Business-logic flaws are only *recommended* (procedural + AI-suggested), not
  auto-run beyond the safety-limited prober.
- Only endpoints agnt actually observed are probed; routes never exercised in
  the browser are invisible.
- Timing/blind injection, second-order and stored attacks, and deep protocol
  fuzzing are out of scope.

### Deferred

- **Active in-page canary probing.** Driving a source (URL/hash/query, inputs,
  postMessage, storage, window.name, prototype pollution) and observing whether
  the canary reaches a sink is event-driven and asynchronous; a synchronous
  jsdom-tier audit cannot observe a DOM-XSS sink honestly. This belongs to the
  real-browser (`chromee2e`) tier and is not implemented in this pass. The
  `active:true` flag on the page audit returns a note saying so and points at
  the active API probe. The API-side active probing (the harder, higher-value
  active surface) IS implemented.
- **API-side authenticated IDOR/BOLA.** Needs two configured dev-OIDC personas;
  reported as not-tested with the reason until personas are available.

## Files

- `internal/secaudit/` — target guard (`target.go`), caps/consent
  (`budget.go`), prober engine (`client.go`), probe classes (`probes.go`,
  `probe.go`), redaction (`redact.go`), report types (`report.go`),
  recommendations (`recommend.go`), fixtures (`fixture_test.go`).
- `internal/tools/security_audit.go` — the `security_audit` MCP tool.
- `internal/daemon/hub_proxy_secaudit.go` — `PROXY SEC-PROBE` IPC handler.
- `internal/proxy/scripts/audit-security.js` — passive + active page audit.
