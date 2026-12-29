---
title: "How to Debug Browser Errors with an AI Coding Assistant"
description: "Stop copy-pasting error messages. agnt's proxy sees the real 500 behind 'Something went wrong', files it as an incident with the source line, and verifies the fix on the same request."
keywords: [debug browser errors, AI frontend debugging, javascript errors, browser debugging, AI coding agent, error tracking, incident inbox]
sidebar_label: "Debug Browser Errors with AI"
---

import DemoVideo from '@site/src/components/DemoVideo';

# How to Debug Browser Errors with an AI Coding Assistant

Your AI coding assistant builds a sign-up form. It works when you try it. Then a real customer leaves the optional **Website** field blank, clicks **Create customer**, and gets "Something went wrong. Please try again." That banner is all the page knows. The real failure, a 500 from `POST /api/customers` with a `TypeError` on line 4 of the handler, is in the dev server's output and the Network tab, where nobody is looking.

The usual workflow is to open DevTools, copy the error, copy the stack trace, find the failed request, paste it all into chat and explain what you clicked. When one failed request cascades into three component errors, the AI usually gets the first red line you pasted and fixes the symptom. And some failures never reach the console at all: an empty `catch` that turns a 500 into "$0.00" or a stale "LIVE" badge leaves nothing to copy.

<DemoVideo src="/video/incident-inbox.webm" poster="/img/incident-inbox-poster.webp" label="A failed form submit becomes an incident your AI is pushed and pulls; after a one-line fix the same incident card rolls 500 → 201, Verified fixed." />

*Full story: [The bug that reports itself](/demos/incident-inbox).*

## The loop with agnt

agnt sits in front of your dev server as a reverse proxy, so it sees every response, every browser error and your dev server's output.

1. **Check.** The failure becomes an incident in agnt's inbox the moment it happens. Nobody has to notice it first.
2. **Evidence.** Your AI is pushed a one-line digest (`1 new error · POST /api/customers → 500`) and pulls the details with `get_incidents`: the request, the status, the first application stack frame, the page URL and a suggested next tool.
3. **Fix.** It fixes the cause from that evidence. In the demo, line 4 called `body.website.replace(…)` on an optional field.
4. **Verify.** It reloads the page through the proxy and the same click returns 201. agnt's incident card rolls `500 → 201` and reads **Verified fixed**. agnt says "Verified fixed" only when the success came after a reload or code change; a plain retry that happens to succeed reads "Succeeded on retry · no change observed".

```
AI: get_incidents {}

=== Incidents (2) === [inbox: crit=0 err=2 warn=0 info=0 new=2]

[error:http_5xx] 500 (1x, 12s ago)
  id: 6e5af4c4a577c21a
  POST /api/customers → 500
  → http://localhost:3000/signup
  next: proc {action:"output", process_id:"dev"}

[error:browser_js] TypeError (3x, 5s ago)
  id: 4254c1319b8b161d
  Cannot read properties of undefined (reading 'map')
  at: src/components/CustomerList.tsx:42:15
  → http://localhost:3000/signup
```

The AI sees the failed request and the component error it caused in one pull, so it fixes the handler rather than the component.

## Setup

```bash
# Register agnt with Claude Code
claude mcp add agnt -s user -- agnt mcp
```

Then, from your AI coding session:

```json
// Start your dev server
run {script_name: "dev"}

// Start the proxy in front of it
proxy {action: "start", id: "app", target_url: "http://localhost:3000"}
```

The proxy response includes a `listen_addr` (something like `http://localhost:34521`). Open that URL in your browser instead of `localhost:3000`. No browser extension and no code changes.

```json
// Pull incidents at any time
get_incidents {}
```

## What becomes an incident

| Source | What it is |
|---|---|
| `browser_js` | Uncaught exceptions and unhandled rejections in the page, with the first application frame |
| `http_5xx` / `http_4xx` | Error responses through the proxy (5xx as errors, 4xx as warnings) |
| `transport_err` | The proxy could not reach your backend |
| `process_crash` / `process_alert` / `build_fail` | A managed process crashed, logged an error pattern, or failed a build |
| `browser_crash` / `automation_crash` | A Chrome agnt started crashed or quit without being asked to |
| `chaos_swallowed_error` | Under a chaos rule, an injected failure that the page never reported |
| `external` | Alert patterns matched in your AI tool's terminal output under `agnt run` |

Messages your app logs itself with `window.__devtool.log("Payment failed", "error", {orderId: "abc123"})` are recorded in the proxy log (`proxylog {types: ["custom"]}`), not the incident inbox.

Some traffic never becomes an incident: a request the browser cancelled (recorded as 499), agnt's own routes, and the proxy's readiness 503 while a dependency is still starting. A browser error or 5xx from a connection the proxy does not trust (a visitor through a public tunnel) lands under a separate `_untrusted` source with labelled text.

## Querying

```json
// Default: the 5 most severe, most recent incidents
get_incidents {}

// Errors only
get_incidents {severity: ["critical", "error"]}

// Last 5 minutes
get_incidents {since: "5m"}

// One proxy, when several services run
get_incidents {proxy_id: "app"}

// Everything, as JSON
get_incidents {profile: "full", raw: true, limit: 50}
```

Repeated occurrences merge into one entry with a count, so a `useEffect` that throws on every render reads `TypeError (47x, 2s ago)` rather than 47 stack traces. Stack traces are reduced to the first application frame, so the AI sees `src/components/CustomerList.tsx:42:15`, not `react-dom.development.js`. The full parameter list is in the [get_incidents reference](/api/get_incidents).

## When the page hides the error

An empty `catch` produces no console error and no incident from the page itself. The backend 500 is still an `http_5xx` incident, which is how [You saved $0](/demos/hero-tidepool) starts: a finance dashboard shows **$0.00** after one failed API call, and agnt's inbox has the real 500.

To reproduce a flaky failure on demand, add a chaos rule. agnt then files `chaos_swallowed_error` when an injected failure draws no error from the page within 2 seconds, and marks it verified once the fixed page reports the failure. See [Chaos Engineering for Frontend](/guides/chaos-engineering-frontend).

## See Also

- [get_incidents API Reference](/api/get_incidents) -- parameters, profiles, sources and output format
- [Frontend Error Tracking](/guides/frontend-error-tracking-realtime) -- push delivery and watching errors as they happen
- [proxylog API Reference](/api/proxylog) -- per-request traffic when you need more than the incident
- Demos: [The bug that reports itself](/demos/incident-inbox), [You saved $0](/demos/hero-tidepool)
