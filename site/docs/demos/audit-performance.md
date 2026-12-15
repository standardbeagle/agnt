---
id: audit-performance
title: "Fast for everyone, not just you"
description: A bike shop page looks great and loads slowly. agnt's performance audit measures how long the main picture takes, names the three scripts and four photos that hold it up, and the same slow connection then shows the picture in under a second.
---

import DemoVideo from '@site/src/components/DemoVideo';

# Fast for everyone, not just you

A page you built on your own machine loads instantly, because everything is
already next to you. Your visitors get it over a slower line, with other
companies' scripts in the way. agnt's performance audit measures the page as it
loaded in the browser and says what held it up.

<DemoVideo
  src="/video/audit-performance.webm"
  poster="/img/audit-performance-poster.webp"
  label="Demo: a bike shop page loads over a slow line: a blank screen, then one photo crawling in. agnt's performance audit reports an LCP over four seconds, three render-blocking scripts and four oversized photos. Claude defers the scripts and swaps in photos that fit; on the same line the picture appears in under a second and the grade goes from F to A." />

*Narrated, 1:05. The target app is a small shop page, built for the video ([`upstream.mjs`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/audit-performance/upstream.mjs)).*

**At a glance**

- **Situation:** Your AI built a shop page. It looks finished, and customers say it is slow.
- **agnt features:** [`auditPerformance`](/api/frontend/quality-auditing#auditperformance), also in the panel's Audit menu as **Performance**: Core Web Vitals, render-blocking scripts, oversized images and third-party time.
- **Result:** On the same slow connection, the main picture goes from more than four seconds to under one, and the grade from F to A.

## What happens

**The load (0:00).** The finished page, then the same page loading: blank
while three scripts arrive, then one photo filling in from the top.

**The audit.** Claude runs `auditPerformance()`. The main picture's time is LCP,
one of Google's Core Web Vitals; over four seconds is rated poor.

**Why.** Three scripts in the head must load before the page can draw, two of
them from other hosts. The four photos are camera-sized: the big one is almost
six megabytes and about four times wider than the space it fills.

**The fix.** Claude adds `defer` to the scripts and swaps in WebP photos at the
right size, with lazy loading on the small ones.

**Measured again.** Same line, same audit: no blocking scripts, no oversized
images, grade A. The chat script is as slow as before. It no longer holds up
the page.

## How it's made

Recorded by the scripted demo engine against the real stack: a live daemon, the
proxy injecting agnt's bundle, and a real `PROXY EXEC` for each audit. The slow
connection is the demo's own server: every file shares one 2 MB/s line, before
and after the fix. The two "other companies" are a second local listener on
`chat.localhost` and `reviews.localhost`. All numbers on screen are what the
browser reported on that load, and the take throws if the first load is not over
four seconds, the last not under one, or the grades are not F and A. `make demo NAME=audit-performance` re-records it.
