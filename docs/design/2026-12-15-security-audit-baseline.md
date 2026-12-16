# Security audit baseline (page + API)

Date: 2026-12-15

## What this is

agnt's security audit is a **baseline** that helps a developer move an app out
of development. It has two halves:

- **Page (passive)**: `internal/proxy/scripts/audit-security.js`, run in the
  browser: secrets in page source, markup and scripts open to
  XSS, `eval`, sensitive browser storage, mixed content, insecure forms,
  clickjacking protection in `<meta>`, redirect code, `postMessage` listeners
  without an origin check, third-party and inline scripts, missing SRI, `noopener`.
- **API (active)**: `internal/secaudit`, run in the daemon against the endpoints
  agnt saw the app call, plus the front page. `secaudit.Checks` is the list of
  what it tests. Reports start from that list, and a test fails if an entry does
  not find its planted hole or does not pass on the fixed twin.

Document headers, CSP, cookies and source maps are checked by the daemon, not in
the page: agnt's proxy removes framing headers so it can frame the app, so the
page would report agnt's own edit as the app's fault.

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
  private (RFC1918/ULA). Link-local (cloud metadata) and tailnet addresses, a
  public target, a DNS-rebinding mix (one public answer among many), a non-http scheme, or `0.0.0.0` is
  refused. There is **no agent-settable override**. The dialer re-asserts the
  guard and pins the resolved IPs so a late DNS answer cannot rebind the host
  between the check and the connection.

Other limits, all enforced and tested:

- **Caps** (`Budget.Clamp`): hard ceilings on request count (600), concurrency
  (6), rate (20/s), body size (64 KB) and duration (90 s). A caller may ask for
  less, never more. This is a baseline, not a load or DoS tool.
- **Consent** (`authorize`, called by `client.send` for every request): state-changing requests (POST/PUT/PATCH and
  destructive GETs) are withheld without `StateChanging` consent, with a plain
  warning that test data will be created or changed; DELETE is its own separate
  opt-in, never implied; logout/payment/email/SMS routes are skipped by default
  and listed.
- **Labelling**: every request carries `X-Agnt-Security-Probe`, and the prober
  dials the upstream directly (not through the proxy), so probe traffic stays
  out of the traffic log and flow history. An error the dev server prints while
  being probed can still become an incident through process output.
- **Redaction**: credentials are masked out of all finding evidence.
- **Server-death detection**: once the dev server stops answering after it had
  answered, the run stops and names the request that preceded it, reported as a
  finding.
- **Cancel / bounded run**: the run is bounded by the clamped duration. A run
  is keyed by proxy id in `secaudit.StartRun`; `CancelRun` (IPC `SEC-CANCEL`,
  the tool's `cancel` action and the panel frame) stops it within about a
  second, including a request blocked in the page. Only the run's own context
  ends a run: a single request that times out is one failed request.

Mutation guards assert the controls are load-bearing: `isPrivateProbeIP` must
never admit a public address, and a validated AI suggestion must target an
observed endpoint (never a free-form URL).

## Signed-in probing: why the API probe stays unauthenticated

The brief offered two ways to probe behind sign-in: send from the page with the
user's live session, or have the daemon attach the session in memory for the
probe. The engine does **neither**. It never captures, stores or replays the
app's session.

The reason is the safety brief itself: a captured session cookie is a live
credential that must never be logged or returned, and the prober's whole value
is that it dials the upstream directly and writes nothing sensitive down.
Holding a credential in the daemon for the length of a run, even in memory,
widens the blast radius for no proportionate gain, and the proxy already redacts
`Authorization`/`Cookie` out of the traffic log the engine reads — so the
credential is not even on hand without new plumbing built only to hold a secret.

So the API probe runs unauthenticated by default, and says so in every report.

**Revised 2026-12-16: a credential the operator supplies.** On an app where
every API call needs sign-in, the unauthenticated probe got 401 on everything
and reported most checks as passed. Two changes follow. A check whose every
answer was 401/403 now reads `not_tested` ("needs a session"). And the operator
may hand the probe a test account's credential (`session_header`, one header).
That is not the capture the paragraph above rules out: agnt still never reads,
stores or replays the app's own session. The supplied value is the operator's
deliberate choice of a dev account, travels in the SEC-PROBE payload, lives in
the run's memory, is scrubbed from every finding, and is not in the run ledger
or the report. `missing-auth` keeps its true comparison by sending its
signed-out leg without it. Where a
finding genuinely needs the session — authenticated access control, IDOR/BOLA
between two real users — it is reported not-tested with that reason, and belongs
to the page-side session (deferred with the active page probes) or to configured
dev-OIDC personas. Missing-auth is still a **true comparison**: the same request
with no credential and with an invalid one; a finding requires both to return
the same data, so an endpoint that rejects a bad token is never flagged.

## Confidence and false positives

Active findings are confirmed by re-sending where feasible (a flake does not
survive a second identical request) and labelled high/medium/low. The
missing-auth probe only flags clearly account/admin-scoped paths, because a bare
`/api/` prefix is often public by design.

## What it does not cover

- Active probes inside the page. Nothing drives the URL, inputs, `postMessage`,
  storage or `window.name` to see whether a value reaches a dangerous sink.
- Anything behind sign-in, unless the operator supplies `session_header`.
  agnt's traffic log redacts credentials, so without one `jwt` and
  `jwt-weak-key` report not tested.
- One user reading another's data, stored XSS, header injection, GraphQL, form
  and multipart bodies, weak or expired JWTs, and double-submit races.
- Prototype pollution, service workers and source-to-sink tracing in the page.
- Business logic. Recommended tests are a list; agnt does not run them.
- Endpoints agnt has not seen the app call.
- Timing-based and second-order attacks, and protocol fuzzing.

## Files

- `internal/secaudit/` — target guard (`target.go`), caps/consent
  (`budget.go`), prober engine (`client.go`), probe classes (`probes.go`,
  `probe.go`), redaction (`redact.go`), report types (`report.go`),
  recommendations (`recommend.go`), fixtures (`fixture_test.go`).
- `internal/tools/security_audit.go` — the `security_audit` MCP tool.
- `internal/daemon/hub_proxy_secaudit.go` — `PROXY SEC-PROBE` IPC handler.
- `internal/proxy/scripts/audit-security.js` — passive page audit.
