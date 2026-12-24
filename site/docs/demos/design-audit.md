---
id: design-audit
title: "Score: zero"
description: A purple-gradient launch page that jumps while it loads fails agnt's design audit. Three source passes take it to an A with no layout shift, and every number is measured live.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Score: zero

The Lumenfold launch page looks finished: gradient headline, purple-to-pink
buttons, icon tiles. It also jumps while it loads, because a banner is
injected after 600ms and the hero image arrives late with no size. agnt's
design audit fails it. Your coding assistant fixes the source in three passes
and runs the same audits after each one.

<DemoVideo
  src="/video/design-audit.webm"
  poster="/img/design-audit-poster.webp"
  label="Demo: the Lumenfold launch page loads and jumps; auditDesign fails it with its AI-design tells pinned to their elements; three source passes take it to an A, and the layout shift measured on reload drops to zero." />

*Narrated · 1:05.*

**At a glance**

- **Problem:** A launch page looks finished, but it reads as AI-generated and jumps while it loads.
- **Edge case:** A layout shift too quick to see, but enough to cause misclicks.
- **agnt features:** The [design audit](/api/frontend/quality-auditing#auditdesign), the [performance audit](/api/frontend/quality-auditing#auditperformance).
- **Result:** The design audit goes from F to A, and the measured layout shift drops to zero.

## What happens

**Load.** The launch page reloads on camera. The banner and the late hero image move
everything below them, and `auditPerformance` measures the layout shift (CLS).

**Audit.** Your AI calls `auditDesign()` through `proxy exec`. The grade, score
and finding types are read from the result and shown live. The findings are
pinned to their elements: gradient text, a purple gradient, low contrast, icon
tiles.

**Pass 1, the markup tells.** Drop the gradient-text class and the icon tiles,
and add a real `h2`. The audit runs again: fewer findings, still failing.

**Pass 2, one design system.** Swap in a token stylesheet with four neutrals,
one brass accent and a seven-step type scale. The audit runs again: an A.

**Pass 3, the jump.** agnt's performance audit names the layout shift, too
quick to see by eye but enough to cause misclicks. Give the images their size and put the banner in the
markup. Reload again: the layout shift measures zero.

<MadeWithAgnt demo="design-audit">

Every design audit grade, finding and layout shift measurement came from agnt during the recording on a small launch page made for the film. The three passes of source edits were prepared in advance so the film runs the same way every time.

</MadeWithAgnt>
