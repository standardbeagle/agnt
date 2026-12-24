---
id: audit-accessibility
title: "Boxes with no names"
description: agnt's accessibility audit finds ten WCAG problems on a clinic's booking form, each tied to its element. A deeper check finds a focus ring too faint to follow. Claude fixes both and the same audits come back clean.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Boxes with no names

A form can look clear and still be unusable for someone who can't see it.
agnt's accessibility audit tests your live page against WCAG rules and ties
every problem to its element, and a deeper mode measures the focus ring that
keyboard users rely on.

<DemoVideo
  src="/video/audit-accessibility.webm"
  poster="/img/audit-accessibility-poster.webp"
  label="Demo: a clinic's booking form looks clear, but its three fields have no names for a screen reader. agnt's accessibility audit grades the page F with ten problems: missing labels, unnamed arrow buttons, a photo with no description and pale text. Claude fixes them, then a deeper check finds a focus ring too faint to follow, and Claude makes it dark. The same audits come back with no problems and the grade is A." />

*Narrated, 1:07. The app is a small booking form made for the film.*

**At a glance**

- **Situation:** Your AI built a booking form for a clinic. A patient using a screen reader cannot tell what the boxes are for.
- **agnt features:** [`auditAccessibility()`](/api/frontend/accessibility) (axe-core, WCAG A and AA rules), its `comprehensive` mode for focus ring contrast, and `getA11yInfo()` for an element's name.
- **Result:** Ten problems become none, the grade goes from F to A, and the focus ring passes its contrast check.

## What happens

**Context (0:00).** Three boxes, each with words above it that aren't
connected to it. agnt reads the name a screen reader would get: none.

**The audit.** Claude runs it on the live page. Grade F, ten problems: three
fields with no label, two arrow buttons with no name, a photo with no
description, and four pieces of text too pale to read.

**The fix.** Real labels, named buttons, a description for the photo, and
darker text and button colours.

**The keyboard.** Tab moves through the form, and the ring that shows where
you are is faint. The deeper check measures it at 2.08:1 where 3:1 is the
minimum. Claude makes the ring dark.

**Measured again.** The same two audits. No problems left. Automated checks
don't cover everything, so a test with real users still matters.

<MadeWithAgnt demo="audit-accessibility">

Both accessibility audits, every count, the focus contrast measurement and the Tab key presses came from agnt and the browser during the recording. The source edits are scripted so the film runs the same way every time.

</MadeWithAgnt>
