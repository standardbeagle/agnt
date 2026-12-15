---
id: audit-full-page
title: "Eight audits. One button."
description: agnt's Full Page Audit runs eight audits on a bike hire page from one button in the panel. The C goes to Claude with the area to fix first; the fixes follow the report's order, and the same audit measures an A.
---

import DemoVideo from '@site/src/components/DemoVideo';

# Eight audits. One button.

A page can look ready to launch and still fail on labels, search tags, an
exposed key or slow requests. agnt's Full Page Audit checks eight areas of
your live page at once, scores each one, and sorts them worst first, so your
AI knows where to start.

<DemoVideo
  src="/video/audit-full-page.webm"
  poster="/img/audit-full-page-poster.webp"
  label="Demo: a bike hire booking page looks ready. In agnt's panel, the Audit menu opens and Full Page Audit runs eight audits: the grade is C, 71 out of 100. Sent to Claude, the report lists accessibility at 28, security at 59, SEO at 61 and API calls at 64. Claude fixes them in that order, reloads, and the same audit gives an A, 99 out of 100." />

*Narrated, 1:04. The target app is a small booking page built for the video ([`upstream.mjs`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/audit-full-page/upstream.mjs)).*

**At a glance**

- **Situation:** Your AI built a booking page for a bike hire shop. It looks finished.
- **agnt features:** the panel's Audit menu and [Full Page Audit](/api/frontend/quality-auditing), which runs the security, accessibility, performance, API, loading, SEO, DOM and CSS audits.
- **Result:** The same audit goes from C (71/100) to A (99/100), and ten requests in a row become three at once.

## What happens

**One button (0:05).** The panel opens on the page. Tools, Audit, Full Page
Audit. The result attaches to the message box, and Send passes the grade and
the weakest area to your AI.

**The report.** Claude runs the same audit to read it in full: eight scores,
sorted worst first. Accessibility is at 28, security at 59, SEO at 61 and API
calls at 64.

**The fixes, in that order.** Labels, readable text and alt text. An API key
moves out of the page. The page gets a real title, description and main
heading. Ten requests that waited for each other become three that start
together.

**Measured again.** The page reloads and the same audit runs. No area is
worse, and the overall grade is A.

## How it's made

Recorded by the scripted demo engine against the real stack: a live daemon, the proxy injecting agnt's bundle into the app, and a real `PROXY EXEC` for each audit. The menu clicks are real clicks in agnt's panel, and the sent message is read back from the proxy log. The take throws if the report does not hold eight scores, if the panel and the AI's own run disagree, if the order is not the one the voice follows, or if any score drops after the fixes. The API key is fake. `make demo NAME=audit-full-page` re-records it.
