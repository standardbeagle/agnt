---
title: "Browser access for AI coding: agnt vs Playwright MCP, Chrome DevTools MCP, computer use"
sidebar_label: "vs browser access tools"
description: "How AI coding assistants reach a browser: Playwright, Playwright MCP, Chrome DevTools MCP, Claude in Chrome and computer use compared with agnt on one broken page."
keywords: [Playwright MCP alternative, Chrome DevTools MCP vs Playwright MCP, Claude in Chrome, computer use browser, AI browser debugging, browser MCP comparison]
slug: /compare/browser-access
---

import DemoVideo from '@site/src/components/DemoVideo';

# agnt vs Playwright MCP, Chrome DevTools MCP, Chrome extensions and computer use

**Short answer:** the others give your AI a browser to drive or inspect. agnt
wraps your AI coding tool and gives it an augmented view of the app you are
building: what is wrong, what causes it, and whether the fix worked.

- **Writing tests or running flows in CI?** Use Playwright.
- **Performance traces, heap snapshots, Lighthouse?** Use Chrome DevTools MCP.
- **Tasks on sites you are signed in to?** Use a browser extension such as
  Claude in Chrome.
- **Native apps, simulators, tools with only a screen?** Use computer use.
- **Building and debugging your own web app with an AI?** Use agnt, next to any
  of these.

<DemoVideo
  src="/video/vs-browser-access.webm"
  poster="/img/vs-browser-access-poster.webp"
  label="Demo: the same broken dashboard seen by a Playwright script, a page snapshot, dev tools and a screenshot, then by agnt, which names the CSS transform that traps the panel; the source is fixed and the check returns zero problems. Then one tile is redesigned on the page, and all four match it." />

## One broken page, five ways to look at it {#same-page}

We opened the same broken dashboard with each tool on 22 December 2026 and
clicked **Incidents**. The panel should slide in at the right edge. It opens in
the middle of the page, because a CSS `transform` on `<main>` traps it.

| Tool | What came back after the click |
|---|---|
| Playwright script | `toBeVisible()` passes. The panel is visible, in the wrong place |
| Playwright MCP (`@playwright/mcp` 0.0.88) | The click succeeds and the snapshot shows the panel's text and roles. No position by default, no cause. Console: 0 messages |
| Chrome DevTools MCP (1.17.0) | "Successfully clicked". The snapshot leaves the panel out, because the app marks it `aria-hidden`. No console messages, every request succeeded. Its Lighthouse audit scores accessibility 93 and finds low-contrast text; nothing about the panel |
| A screenshot (computer use, extensions, and both MCP servers can take one) | The panel in the wrong place, with no cause |
| agnt, `__devtool.diagnoseLayoutIssues()` | `containing-block-trap`: `#drawer` is trapped by the `transform` on `main`. The same call lists the map overlay that swallows clicks and the tiles that spill out of their column |

The first four hold the answer for an AI that knows what to ask: Playwright MCP
can add element positions (`--snapshot-boxes`), and it and Chrome DevTools MCP
can run a script that reads any style. Playwright also names the covering
element when its own click is blocked, as it would be on this page's map pins.
The difference is that agnt already knows the question.

We did not run Claude in Chrome or computer use on this page; the screenshot row
is what a picture of it shows.

## Browser access tools at a glance {#at-a-glance}

| | Playwright MCP | Chrome DevTools MCP | Claude in Chrome | Computer use (Claude Code) | agnt |
|---|---|---|---|---|---|
| Which browser | One it launches, or your tabs through its extension | One it launches, or your running Chrome with your permission | Your Chrome, with your sign-ins | Whatever is on your screen | Any browser, on your app through agnt's proxy |
| How it sees the page | Accessibility snapshot; screenshots | Snapshot, screenshots, console, network, traces | The page, screenshots, console | Screenshots | Layout, design, accessibility and responsive checks; errors; network; screenshots; scripts |
| Names the cause of a layout problem | Not found in docs | Not found in docs | Not found in docs | Not found in docs | Yes: element, cause and a fix |
| Dev server and build errors | Not found in docs | Not found in docs | Not found in docs | Not found in docs | Yes, with file and line |
| Errors reach your AI without a tool call | Not found in docs | Not found in docs | Not found in docs | Not found in docs | Yes, in tools agnt wraps |
| Fail a request on purpose | Yes (`browser_route`, opt-in) | Yes (`mock_network`, off by default) | Not found in docs | Not found in docs | Yes, [chaos rules](/features/chaos-engineering) |
| You point at or sketch on the page for your AI | Annotations (`browser_annotate`, opt-in) | DevTools comments | You can watch it work in the tab | Not found in docs | Yes, [element picks and sketches](/demos/point-dont-describe) |
| Performance traces, heap snapshots | Playwright traces (opt-in); no heap snapshots found | Yes | Not found in docs | No | No heap snapshots; page-load audits |
| Works with | MCP clients | MCP clients | Claude plans, Chromium browsers | macOS in the CLI, Claude plans | MCP clients; any terminal tool through `agnt run` or `agnt incidents watch` |

*Checked against each vendor's documentation in December 2026:
[Playwright MCP](https://github.com/microsoft/playwright-mcp),
[Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp),
[Claude in Chrome](https://code.claude.com/docs/en/chrome),
[computer use](https://code.claude.com/docs/en/computer-use). "Not found in
docs" means we looked and did not find it, not that it cannot be done.*

## When another tool is the better choice {#what-the-others-do-better}

- **Playwright for your test suite.** It is repeatable, runs in CI and drives
  several browser engines. agnt is not a test suite, though it can
  [turn a debugging session into Playwright tests](/demos/debug-to-e2e).
- **Chrome DevTools MCP for performance.** Traces, heap snapshots and
  Lighthouse are DevTools' own, and it can attach to the Chrome you already
  have open.
- **Claude in Chrome for other people's sites.** It works in your signed-in
  browser. agnt only sees pages opened through its proxy.
- **Computer use for everything that is not a web page.** Anthropic's own docs
  call it the broadest and slowest option, which Claude tries after more
  precise tools.

## What agnt adds {#what-agnt-adds}

- **Answers with causes.** One call returns every layout problem with the
  element, the cause and a fix. The [design audit](/api/frontend/quality-auditing#auditdesign)
  grades the look, and [responsive mode](/api/frontend/responsive-mode) names
  what pushes a page past a phone's width.
- **Errors that arrive by themselves.** In a tool agnt wraps, a page crash or a
  broken build is typed into the session, with file and line
  ([demo](/demos/stop-being-the-messenger)).
- **Failures on request.** Chaos rules break your API while the page is open,
  and agnt reports the errors your code swallows.
- **Your side of the conversation.** [Point at an element](/demos/point-dont-describe)
  or sketch on the page, and your AI gets the element, not a description.
- **The same check again.** After a fix, agnt repeats the check that failed.

## Limits {#limits}

agnt sees only pages opened through its proxy, and it types errors only into a
tool it wraps. Layout and design checks run when asked, not on every change.

## Using them together {#using-them-together}

They do not conflict. A Playwright or DevTools browser can open the app through
agnt's proxy address, so your AI can drive with one and ask agnt what is wrong.

## Try agnt {#try-it}

```bash
npx @standardbeagle/agnt
```

Then [connect your AI assistant](/getting-started) and ask it to check the
layout of the page you have open.

Other comparisons: [WireMock and Mockoon](/compare/wiremock-mockoon), [Stripe CLI and sandboxes](/compare/stripe-cli-sandboxes), [email testing tools](/compare/email-testing), [webhook tools](/compare/webhook-tools); or back to the [overview](/compare).
