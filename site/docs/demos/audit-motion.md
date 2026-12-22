---
id: audit-motion
title: "When it's paused, let it rest"
description: A paused sleep-sounds player looks still, yet Chrome redoes its layout on every frame. agnt's animation audit names the two animations that never stop and the two effects that make each frame cost more; after the fix Chrome is nearly idle.
---

import DemoVideo from '@site/src/components/DemoVideo';

# When it's paused, let it rest

An animation can be too faint to see and still keep the browser working on
every frame, for as long as the tab is open. Profilers look for busy scripts,
and there is no script. agnt's animation audit asks the browser for every
animation that is still running.

<DemoVideo
  src="/video/audit-motion.webm"
  poster="/img/audit-motion-poster.webp"
  label="Demo: a sleep-sounds player is paused and looks still, while Chrome redoes the page layout on every frame. agnt's animation audit finds a glow and a progress bar that never stop animating, a grain texture over the whole window and a blur behind the panel. Claude fixes them; paused, the audit goes from F to A and Chrome does almost no layouts. Pressing play brings the motion back." />

*Narrated, 1:11. The target app is a made-up sleep-sounds player, built for the video ([`upstream.mjs`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/audit-motion/upstream.mjs)).*

**At a glance**

- **Situation:** Your AI built a player that looks still when it is paused, and keeps the browser busy anyway.
- **agnt features:** `window.__devtool.audit.auditAnimations()`, which your AI runs through `proxy exec`. It is not in the panel's Audit menu. The [GPU and compositor guide](/guides/gpu-compositor-debugging-ai) covers it in depth.
- **Result:** Paused, the page goes from a new layout on every frame to almost none, and the audit from F to A.

## What happens

**The paused player (0:00).** Nothing seems to move. Chrome's own layout counter
says it is redoing the page layout on every frame it paints.

**The animations.** Claude runs `auditAnimations()`. Two never stop: a glow that
fades by three percent, and a progress bar that drifts by a fifth of a percent
of its width. Animating `width` forces a new layout on every frame.

**The cost of each frame.** A grain texture fixed over the whole window and a
14 px blur behind the panel are redrawn along with them.

**The fix.** The glow runs only while sound is playing, the bar stays still, the
grain becomes part of the background, and the blur goes. People who ask their
system for reduced motion get none.

**Measured again.** Paused, nothing is running and the audit reaches A. Press
play and the motion is back, on `transform` and `opacity` only, so Chrome still
does almost no layouts. The audit does flag endless animations while they play;
here that is what they are for.

## How it's made

Recorded by the scripted demo engine against the real stack: a live daemon, the
proxy injecting agnt's bundle, and a real `PROXY EXEC` for each audit. The
layouts-per-second figure is Chrome's own `LayoutCount`, read over the DevTools
protocol during two seconds in which the take changes nothing. The take throws
if it is under 12 before the fix, or is over 4 when paused after
it. `make demo NAME=audit-motion` re-records it.
