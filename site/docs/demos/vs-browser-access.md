---
id: vs-browser-access
title: "More than dev tools"
description: The same broken page seen by a Playwright script, a page snapshot, dev tools and a screenshot, then by agnt, which names the cause. A fair comparison of the ways an AI can reach a browser.
---

import DemoVideo from '@site/src/components/DemoVideo';

# More than dev tools

There are plenty of ways to give an AI a browser. This film gives one broken
page to each of them, and shows what the AI gets back.

<DemoVideo
  src="/video/vs-browser-access.webm"
  poster="/img/vs-browser-access-poster.webp"
  label="Demo: the Incidents panel opens mid-page. A Playwright script passes, the page snapshot has no position, dev tools show no errors, and a screenshot shows no cause. agnt names the CSS transform that traps the panel, and after the edit returns zero problems." />

*Narrated, with captions. About 1:36.*

**At a glance**

- **Problem:** A panel opens in the wrong place, and nothing fails.
- **The usual tools:** the script passes, the snapshot has no position, the console is empty, the screenshot has no cause.
- **agnt features:** [layout diagnostics](/api/frontend/layout-diagnostics) (`containing-block-trap`).
- **Result:** One call names the cause, and after the edit the same call returns zero problems.

## Why it is truthful

- What the other approaches return is measured on the page without agnt, in a
  plain Playwright browser, before the take: the visibility check, Playwright's
  AI-mode snapshot, the console and every response status. The take throws if
  any of it stops being true.
- We also ran the real Playwright MCP and Chrome DevTools MCP servers on this
  page. Their answers, with versions, are in the
  [full comparison](/compare/browser-access#same-page). We did not run computer
  use or a Chrome extension; the film claims only what a screenshot shows.
- The film says it too: an AI that knows what to ask can get the answer from any
  of them. Playwright MCP can add positions to its snapshot, and both servers
  can run scripts.

## How it's made

`make demo NAME=vs-browser-access`, from
`site/screenshots/demos/vs-browser-access`.
