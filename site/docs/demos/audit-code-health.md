---
id: audit-code-health
title: "Looks the same. Easier to change."
description: Clicking a label in a vet clinic's front desk puts the cursor in the wrong form. agnt's DOM and CSS audits find the shared ID, 320 patients in the page at once and over a thousand inline styles; after the fix both go from F to A and the forms look the same.
---

import DemoVideo from '@site/src/components/DemoVideo';

# Looks the same. Easier to change.

Some problems don't show in a screenshot: two fields with the same ID, every
record in the page at once, the same style pasted hundreds of times. They show
up later, as odd clicks and edits that have to be made everywhere. agnt's DOM
and CSS audits read them from the live page.

<DemoVideo
  src="/video/audit-code-health.webm"
  poster="/img/audit-code-health-poster.webp"
  label="Demo: on a vet clinic's front desk, clicking the Phone label under Owner details puts the cursor in the New appointment form. agnt's DOM audit finds the duplicate ID, 320 patients in one list and fields nested too deep; its CSS audit finds over a thousand inline styles and 22 important overrides. Claude fixes the source, both audits go from F to A, and the label works." />

*Narrated, 1:17. The target app is a made-up front desk, built for the video ([`upstream.mjs`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/audit-code-health/upstream.mjs)).*

**At a glance**

- **Situation:** Your AI built a front desk that looks finished. One label sends the cursor to the wrong form.
- **agnt features:** `auditDOMComplexity` (**DOM Complexity** in the panel's Audit menu) and [`auditCSS`](/api/frontend/css-evaluation) (**CSS Quality**), including its modern-CSS suggestions.
- **Result:** Both audits go from F to A, and the two forms look the same as before.

## What happens

**The click (0:00).** A real click on **Phone** under Owner details. The cursor
lands in New appointment.

**The structure.** Claude runs `auditDOMComplexity()`. Both forms use
`id="phone"`, so the label finds the first. All 320 patients are in the page at
once, and the form fields sit 18 levels deep.

**The styling.** `auditCSS()` counts over a thousand inline styles, hardcoded
colors, 22 `!important` rules and two z-index values in the thousands.

**The fix.** Every field gets its own ID, the list shows one page at a time, and
the styles move into one stylesheet with named colors.

**Measured again.** Both audits reach A, and the same click lands in the right
field.

**Advice, not a penalty.** agnt also notes that `sibling-index()` could replace
seven `:nth-child()` rules. Suggestions like this never change the score. Each
one lists which browsers support it.

## How it's made

Recorded by the scripted demo engine against the real stack: a live daemon, the
proxy injecting agnt's bundle, and a real `PROXY EXEC` for each audit. The
patients are made up. The take throws if the first click does not land in the
wrong form or the last one in the right one, if the counts don't match the
narration, or if more than 0.2% of either form's pixels changed between the
first frame and the last. `make demo NAME=audit-code-health` re-records it.
