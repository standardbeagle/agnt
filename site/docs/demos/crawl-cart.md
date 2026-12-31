---
id: crawl-cart
title: "The order nobody clicked"
description: A shop cart works the way everybody tests it. agnt goes through a written list of what a customer can do, in a real browser, and finds the order that charges the wrong total.
draft: true
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# The order nobody clicked

A cart usually works the way everybody tests it. People do things in another
order. `agnt crawl run` takes a short file that says what a person can do in
your app and what the page should show afterwards, works through it in a real
browser, and prints the steps that break the app.

{/* The film goes here once site/static/video/crawl-cart.webm is published.
The media check reads quoted paths, so put the quotes round src back then.
<DemoVideo
  src=/video/crawl-cart.webm
  poster="/img/crawl-cart-poster.webp"
  label="Demo: a made-up tea shop's cart takes a discount code and shows 19 dollars. A file lists what a customer can do in the cart. The AI runs agnt crawl run, which makes 35 tries in a real browser. Four fail, all in the same place: add the tea, use the code, remove the tea, undo. The total is 14 dollars, not 19, because the code is in the cart twice. The AI changes one line, and the same 35 tries pass." />
*/}

*Narrated. The shop and its fault were made for the film. The wait during both runs is cut out: each takes a minute or two.*

**At a glance**

- **Situation:** A cart that is right on the path everybody tests.
- **agnt feature:** `agnt crawl run`, which needs agnt Pro.
- **Result:** The four steps that charge the wrong total, a fix of one line, and the same run again without a failure.

## What happens

**The file.** `models/cart.kdl` lists five actions: add the tea, use the code,
remove the tea, undo and check out. Each says when it is possible and what the
total should be afterwards.

**The run.** `agnt crawl run --model cart --seed 42` empties the cart, tries one
scenario in its own browser, and starts again with the next. The 35
scenarios are made to cover each step of the file, each pair of steps that can follow one
another, and each step that should not be possible.

**The failure.** Four scenarios fail with the same steps: add the tea, use the
code, remove the tea, undo. The page says $14.00, and the file says $19.00.
Undo adds the code to a cart that still has it.

**The fix.** The AI changes one line and runs the same command. All 35 pass.

## Limits

- It covers each step and each pair of steps, not every possible order.
- It checks what the file says. A mistake the file does not describe is not found.
- It presses every button for real. Run it only on a local copy that you can
  break, and say so in `.agnt.kdl` with `crawl { breakable true }`.
- It needs [statewalk](https://github.com/standardbeagle/statewalk) and Chrome
  or Chromium on your machine.

<MadeWithAgnt demo="crawl-cart">

The shop, the file, both runs, the failing steps and the edit are real, run in an isolated test environment. The overview of the 35 tries is drawn for the film from the run's own result files. The AI is a scripted stand-in: it runs the real command and makes one prepared edit.

</MadeWithAgnt>
