---
id: vs-browser-access
title: "More than dev tools"
description: The same broken page seen by a Playwright script, a page snapshot, dev tools and a screenshot, then by agnt, which names the cause. A fair comparison of the ways an AI can reach a browser.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# More than dev tools

There are plenty of ways to give an AI a browser. This film gives one broken
page to each of them, and shows what the AI gets back.

<DemoVideo
  src="/video/vs-browser-access.webm"
  poster="/img/vs-browser-access-poster.webp"
  label="Demo: the Incidents panel opens mid-page. A Playwright script passes, the page snapshot has no position, dev tools show no errors, and a screenshot shows no cause. agnt names the CSS transform that traps the panel, and after the edit returns zero problems. Then one tile is redesigned on the page, sent, and all four tiles match it." />

*Narrated, with captions. About 2:00.*

**At a glance**

- **Problem:** A panel opens in the wrong place, and nothing fails.
- **The usual tools:** the script passes, the snapshot has no position, the console is empty, the screenshot has no cause.
- **agnt features:** [layout diagnostics](/api/frontend/layout-diagnostics) (`containing-block-trap`), [Redesign](./redesign-component.md).
- **Result:** One call names the cause, and after the edit the same call returns zero problems. One tile redesigned on the page changes all four.

## What the other tools can do

An AI that knows what to ask can find this cause with any of the other tools.
Playwright MCP can include positions in its snapshot, and both Playwright MCP
and Chrome DevTools MCP can run scripts in the page. We ran both servers
against this same page; their answers and versions are in the
[full comparison](/compare/browser-access#same-page).

<MadeWithAgnt demo="vs-browser-access">

The other tools' results (the visibility check, Playwright's AI-mode snapshot, the console and response statuses) were measured on this page in plain Playwright without agnt just before recording, and agnt's layout diagnostics ran live during the recording. Computer use and Chrome extensions were not run, so the film claims only what a screenshot shows, and the fix edit is scripted. The film says what Redesign does in agnt, not what the other tools can or can't edit. Its source edit is a prepared stand-in for Claude's, with the size read from the message agnt sent. When this was recorded, Redesign refused a component whose text changed while it was open, so the Frequency reading was held still from just before it was picked until just before the edited page reloaded; the other three tiles kept updating. Redesign now accepts live text, and nothing needs holding still.

</MadeWithAgnt>
