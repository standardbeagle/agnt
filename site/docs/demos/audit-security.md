---
id: audit-security
title: "A customer typed that button"
description: A customer types a button into a delivery note and the order desk draws it. agnt's security audit names the stored XSS, an exposed payment key, code run with eval, a stored sign-in token and an unchecked listener. Claude fixes them, adds form and API validation, and each layer stops the same payload; the audit goes from F to A.
---

import DemoVideo from '@site/src/components/DemoVideo';

# A customer typed that button

Some security problems are visible once you know where to look; most are
not. agnt's security audit reads your live page, the page's own script files
and its browser storage, and lists what it finds by severity. It is a check of
the page, and it doesn't replace a full security test.

<DemoVideo
  src="/video/audit-security.webm"
  poster="/img/audit-security-poster.webp"
  label="Demo: on a coffee roaster's order page, a customer types an HTML Refund button into a delivery note and sends it. The order desk draws it as a working button. agnt's security audit grades the desk F and names the issues: an exposed payment key, a discount formula run with eval, a sign-in token in browser storage, a message listener with no origin check, and the note written into the page as HTML, which is stored cross-site scripting. Claude fixes them and adds validation to the form and the API. The same payload is then refused by the form before sending, rejected by the API with a 400, and the note stored earlier is shown as plain text. The same audit gives an A, with one warning left about framing." />

*Narrated, 1:30. The target app is a small order desk built for the video; the key and the token are fake ([`upstream.mjs`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/audit-security/upstream.mjs)).*

**At a glance**

- **Situation:** Your AI built an order desk. A customer's delivery note can put a working button on it.
- **agnt features:** [`auditSecurity()`](/api/frontend/security-validation): exposed keys, unsafe scripts, HTML sinks, stored tokens, message listeners, forms, links and framing.
- **Result:** The grade goes from F to A. The same payload is stopped at the form, at the API and on output, with one warning left about other sites framing the page.

## What happens

**The customer's side (0:00).** On the cafe's order page, a customer types
`<button>Refund £270</button>` into the delivery note and sends it. The server
stores it as sent. On the desk, the note comes back as a working button.

**The audit.** Claude runs agnt's security audit on the live desk. Each
finding is named on screen as it is read out: an exposed secret (a payment key
in code every visitor downloads), code injection (a discount formula run with
`eval`), a sign-in token in `localStorage`, a `postMessage` listener with no
origin check, and the note written into the page with `innerHTML`: stored
cross-site scripting. The audit also notes that nothing stops other sites from
framing the page.

**The fix.** The key moves to the server, the sum is done without `eval`, the
listener checks the sender, the sign-in token moves to a cookie page scripts
can't read, and notes are shown with `textContent`.

**Validation, added by Claude.** agnt's audit finds the unsafe output; it
doesn't check whether input is validated. So Claude adds two more layers: the
form refuses `<` and `>` before sending, and the API rejects them with a 400.

**Three layers, one payload.** The customer types the same button again: the
form refuses it and sends nothing. A request that skips the form, sent with
`proxy exec`, gets a 400 and the reason. Back on the desk, the note stored
before the fix is shown as plain text, and the same audit gives an A. One
warning is left, about framing. That protection is a response header, which
belongs in the server's settings.

## Learn more

- [Security Audit feature](/features/security-audit) — the page + API baseline,
  what it covers, and its safety limits
- [`auditSecurity()` API](/api/frontend/security-validation) — the page half's
  structured report
- [`security_audit` tool](https://github.com/standardbeagle/agnt/blob/main/docs/mcp-tools.md#security_audit-tool) — run both halves
  from your AI

The audit is a baseline to help move an app out of development — it doesn't
replace a full security test.

## How it's made

Recorded by the scripted demo engine against the real stack: a live daemon, the proxy injecting agnt's bundle into the app, and a real `PROXY EXEC` for each audit. The customer's note is a real `POST /api/notes`, stored by the demo's server; the server's note check lives in the app's working copy, so Claude's edit to it applies to the next request. The audit fetches the page's own script files in the background and says so in a `note` until it has read them, so the take repeats the call until the note is gone, before and after the fix. It throws if a finding the voice names is missing, if anything but the framing warning is left at the end, if the form sends the payload, if the API stores it, or if the stored note still draws a button. It also throws if the session cookie isn't `HttpOnly`, if page scripts can see it, or if the server takes a payment without it. `make demo NAME=audit-security` re-records it.
