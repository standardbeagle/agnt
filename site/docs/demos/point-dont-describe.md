---
id: point-dont-describe
title: "Point. Don't describe."
description: Explaining which box is broken takes four tries. Picking it on the page takes one click, and Claude gets its selector, its size and everything it sits inside.
---

import DemoVideo from '@site/src/components/DemoVideo';

# Point. Don't describe.

"The box on the right. No, the top row." You can see what is wrong, and your AI
can't. With agnt you pick the element on the page instead.

<DemoVideo
  src="/video/point-dont-describe.webm"
  poster="/img/point-dont-describe-poster.webp"
  label="Demo: a stat tile runs under the event feed. Describing it in words goes nowhere; picking it with agnt sends its selector, size and parents with a four-word message. The columns are allowed to shrink and the tile fits." />

*Narrated, with captions. About 0:51.*

**At a glance**

- **Problem:** The last tile in a row slides under the panel beside it.
- **agnt features:** the element picker in agnt's panel ([more on what it sends](/demos/element-context)), [layout diagnostics](/api/frontend/layout-diagnostics) (`content-spill`).
- **Result:** Four words and one pick, one edit, and the tile fits.

## Why it is truthful

- The message on screen is the one agnt's proxy log holds, shortened to fit. The
  take throws unless the pick is that tile and the message has its selector,
  size and parents.
- The overlap is measured on the page before and after, and the layout check
  must return zero problems after the edit.
- The typed description is acted: it is never sent. The edit is scripted.

## How it's made

`make demo NAME=point-dont-describe`, from
`site/screenshots/demos/point-dont-describe`.
