---
id: point-dont-describe
title: "Point. Don't describe."
description: Explaining which box is broken takes four tries. Picking it on the page takes one click, and Claude gets its selector, its size and everything it sits inside. Then one tile is redesigned on the page, and all four change.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Point. Don't describe.

"The box on the right. No, the top row." You can see what is wrong, and your AI
can't. With agnt you pick the element on the page instead. And when you have a
new look in mind, you can make it there too.

<DemoVideo
  src="/video/point-dont-describe.webm"
  poster="/img/point-dont-describe-poster.webp"
  label="Demo: a stat tile runs under the event feed. Describing it in words goes nowhere; picking it with agnt sends its selector, size and parents with a four-word message. The columns are allowed to shrink, two to a row, and the tile fits. Then one tile is redesigned with a much larger number, sent, and all four tiles change." />

*Narrated, with captions. About 1:23.*

**At a glance**

- **Problem:** The last tile in a row slides under the panel beside it.
- **agnt features:** the element picker in agnt's panel ([more on what it sends](/demos/element-context)), [layout diagnostics](/api/frontend/layout-diagnostics) (`content-spill`), [Redesign](./redesign-component.md).
- **Result:** Four words and one pick, one edit, and the tile fits. Then one tile redesigned by hand, and all four match it.

<MadeWithAgnt demo="point-dont-describe">

The element pick, the message from agnt's proxy log (shortened to fit on screen), the overlap measurement and the layout check were all real during the recording. The typed description at the start is acted and never sent, and both source edits are prepared stand-ins for Claude's. The Redesign edit takes its size from the message agnt sent, and the finished page was measured to match. When this was recorded, Redesign refused a component whose text changed while it was open, so the Frequency reading was held still from just before it was picked until just before the edited page reloaded; the other three tiles kept updating. Redesign now accepts live text, and nothing needs holding still.

</MadeWithAgnt>
