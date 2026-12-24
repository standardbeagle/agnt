---
id: audit-performance
title: "Fast for everyone, not just you"
description: A bike shop page looks great and loads slowly. agnt's performance audit measures how long the main picture takes, names the three scripts and four photos that hold it up, and the same slow connection then shows the picture in under a second.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Fast for everyone, not just you

A page you built on your own machine loads instantly, because everything is
already next to you. Your visitors get it over a slower line, with other
companies' scripts in the way. agnt's performance audit measures the page as it
loaded in the browser and says what held it up.

<DemoVideo
  src="/video/audit-performance.webm"
  poster="/img/audit-performance-poster.webp"
  label="Demo: a bike shop page loads over a slow line: a blank screen, then one photo crawling in. agnt's performance audit reports an LCP over four seconds, three render-blocking scripts and four oversized photos. Claude defers the scripts and swaps in photos that fit; on the same line the picture appears in under a second and the grade goes from F to A." />

*Narrated, 1:06. The app is a small shop page made for the film.*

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

<MadeWithAgnt demo="audit-performance">

Both audits and every load time on screen came from agnt and the browser during the recording. The slow line is throttled to 2 MB/s by the demo's own server before and after the fix, the two third-party hosts are local listeners (`chat.localhost` and `reviews.localhost`), and the source edits are scripted.

</MadeWithAgnt>
