---
id: audit-security
title: "A customer typed that button"
description: agnt's security audit finds an exposed payment key, code run from a formula, a stored sign-in token and an unchecked listener on an order desk. Claude fixes them and the same audit goes from F to A.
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
  label="Demo: an order desk for a coffee roaster shows a Refund button inside a customer's note, because the page renders whatever text it is given. agnt's security audit grades the page F, 30 out of 100: a payment key in the page's code, a discount formula run as code, a sign-in token in browser storage and a card reader listener open to any website. Claude fixes them; the note is plain text, and the same audit gives an A, 95 out of 100, with one warning left about embedding." />

*Narrated, 1:06. The target app is a small order desk built for the video; the key and the token are fake ([`upstream.mjs`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/audit-security/upstream.mjs)).*

**At a glance**

- **Situation:** Your AI built an order desk. A customer's note can put a working button on it.
- **agnt features:** [`auditSecurity()`](/api/frontend/security-validation): exposed keys, unsafe scripts, stored tokens, message listeners, forms, links and framing.
- **Result:** The grade goes from F (30/100) to A (95/100), with one warning left about other sites embedding the page.

## What happens

**Context (0:00).** The latest note on the desk holds a Refund button. A
customer typed it, and the page drew it.

**The audit.** Claude runs it on the live page. Two critical problems: a
payment key in code that every visitor downloads, and a discount formula run
with `eval`. Two errors: a sign-in token in browser storage, and a listener
that takes messages from any website. Two warnings: text placed as HTML, and
no rule against other sites embedding the page.

**The fix.** The key moves to the server, the sum is done without running
code, and the listener checks who is sending. The sign-in token leaves browser
storage for a cookie that page scripts can't read. Notes are shown as plain
text.

**Measured again.** Grade A. The note now shows the customer's text as they
typed it. One warning is left, about embedding. That protection is a response
header, which belongs in the server's settings.

## How it's made

Recorded by the scripted demo engine against the real stack: a live daemon, the proxy injecting agnt's bundle into the app, and a real `PROXY EXEC` for each audit. The audit fetches the page's own script files in the background and says so in a `note` until it has read them, so the take repeats the call until the note is gone, before and after the fix. It throws if the session cookie isn't `HttpOnly`, if page scripts can see it, or if the server takes a payment without it. It also throws if a finding the voice names is missing, or if anything but the embedding warning is left at the end. `make demo NAME=audit-security` re-records it.
