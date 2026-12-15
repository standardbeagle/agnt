---
id: audit-seo
title: 'Great page. Called "Home".'
description: agnt's SEO / Meta audit finds a page titled Home with no description, no link preview tags, no main heading and links that say nothing. Claude writes the tags from the page's own words and the grade goes from F to A.
---

import DemoVideo from '@site/src/components/DemoVideo';

# Great page. Called "Home".

Search engines and chat apps read your page's tags before anyone sees the
page. agnt's SEO / Meta audit checks the title, description, link preview
tags, headings, picture descriptions and links on your live page, and gives
your AI the page's own text to write from.

<DemoVideo
  src="/video/audit-seo.webm"
  poster="/img/audit-seo-poster.webp"
  label="Demo: an observatory's open night page looks great, but a preview drawn from its tags shows the title Home, no description and no picture. agnt's SEO audit grades it F, 56 out of 100. Claude writes a title and description from the page's own words, adds link preview tags, a main heading, picture descriptions and links that say where they go. The same audit gives an A, and the preview shows a clear title, a summary and a picture." />

*Narrated, 1:05. The target app is a small event page built for the video, and the preview is an illustration its server draws from the page's tags ([`upstream.mjs`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/audit-seo/upstream.mjs)).*

**At a glance**

- **Situation:** Your AI built an event page. It looks great, and its title is Home.
- **agnt features:** [`auditPageQuality()`](/api/frontend/quality-auditing), the SEO / Meta item in the Audit menu.
- **Result:** The grade goes from F (56/100) to A (100/100), and the preview shows a title, a summary and a picture.

## What happens

**Context (0:00).** The page, then what its tags amount to: a search result
called Home with no description, and a shared link with no picture.

**The audit.** Claude runs it on the live page. Grade F: no description, no
link preview tags, no main heading, three pictures with no description, three
links that only say "Read more", and a ticket button that isn't a real link.

**The fix.** The report carries the page's own words, so the new title and
description say what's on, when, and what it costs. Then a main heading,
picture descriptions, and links that say where they go.

**Measured again.** The same audit gives an A, and the same preview shows a
title, a summary and a picture. Good tags can't promise a ranking; they let
people see what they are about to open.

## How it's made

Recorded by the scripted demo engine against the real stack: a live daemon, the proxy injecting agnt's bundle into the app, and a real `PROXY EXEC` for each audit. The preview page reads the tags from the same working copy on every request. The take throws if the audit's counts don't match the voice, if the report doesn't carry the page's text, or if the preview doesn't change. `make demo NAME=audit-seo` re-records it.
