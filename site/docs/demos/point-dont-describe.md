---
id: point-dont-describe
title: "Point. Don't describe."
description: Explaining which box is broken takes four tries. Picking it on the page takes one click, and Claude gets its selector, its size and everything it sits inside.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Point. Don't describe.

"The box on the right. No, the top row." You can see what is wrong, and your AI
can't. With agnt you pick the element on the page instead.

<DemoVideo
  src="/video/point-dont-describe.webm"
  poster="/img/point-dont-describe-poster.webp"
  label="Demo: a stat tile runs under the event feed. Describing it in words goes nowhere; picking it with agnt sends its selector, size and parents with a four-word message. The columns are allowed to shrink and the tile fits." />

*Narrated, with captions. About 0:50.*

**At a glance**

- **Problem:** The last tile in a row slides under the panel beside it.
- **agnt features:** the element picker in agnt's panel ([more on what it sends](/demos/element-context)), [layout diagnostics](/api/frontend/layout-diagnostics) (`content-spill`).
- **Result:** Four words and one pick, one edit, and the tile fits.

<MadeWithAgnt demo="point-dont-describe">

The element pick, the message from agnt's proxy log (shortened to fit on screen), the overlap measurement and the layout check were all real during the recording. The typed description at the start is acted and never sent, and the source edit is scripted.

</MadeWithAgnt>
