---
id: audit-full-page
title: "Eight audits. One button."
description: agnt's Full Page Audit runs eight audits on a bike hire page from one button in the panel. The C goes to Claude with the area to fix first; the fixes follow the report's order, and the same audit measures an A.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Eight audits. One button.

A page can look ready to launch and still fail on labels, search tags, an
exposed key or slow requests. agnt's Full Page Audit checks eight areas of
your live page at once, scores each one, and sorts them worst first, so your
AI knows where to start.

<DemoVideo
  src="/video/audit-full-page.webm"
  poster="/img/audit-full-page-poster.webp"
  label="Demo: a bike hire booking page looks ready. In agnt's panel, the Audit menu opens and Full Page Audit runs eight audits: the grade is C, 71 out of 100. Sent to Claude, the report lists accessibility at 28, security at 59, SEO at 61 and API calls at 64. Claude fixes them in that order, reloads, and the same audit gives an A, 99 out of 100." />

*Narrated, 1:08. The app is a small booking page made for the film.*

**At a glance**

- **Situation:** Your AI built a booking page for a bike hire shop. It looks finished.
- **agnt features:** the panel's Audit menu and [Full Page Audit](/api/frontend/quality-auditing), which runs the security, accessibility, performance, API, loading, SEO, DOM and CSS audits.
- **Result:** The same audit goes from C (71/100) to A (99/100), and ten requests in a row become three at once.

## What happens

**One button (0:04).** The panel opens on the page. Tools, Audit, Full Page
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

<MadeWithAgnt demo="audit-full-page">

The panel clicks, the message sent to Claude, both Full Page Audits and all eight scores came from agnt during the recording. The exposed API key is fake, and the source edits are scripted so the film runs the same way every time.

</MadeWithAgnt>
