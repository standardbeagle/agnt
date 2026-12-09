---
id: scenarios
title: What agnt catches
sidebar_label: What agnt catches
description: The defects that look done in a code review but break in a live browser, the agnt check that finds each one, how the fix is verified, and the demo that shows it.
---

# What agnt catches

Your AI coding assistant builds something and it looks done. The defects below
only show up in a live browser, or only under hard edge cases. Each row is a
scenario from one of the [demos](/demos): what you would see, the agnt check
that finds it, and how agnt verifies the fix on the real page afterwards.

## The loop

Every demo follows the same five steps:

1. **It looks done.** Your AI coding assistant builds a page or a feature.
2. **The defect hides.** It only appears in a live browser or under an edge case:
   an overloaded or flaky network, a phone width, a swallowed error, an
   invisible overlay, a layout shift too quick to see, an off-palette redesign.
3. **agnt finds it.** Through its proxy, agnt observes the live page and the
   build output and runs a named check: layout diagnostics, the design audit,
   chaos, the incident inbox, responsive mode, design mode, sketch mode, the
   performance audit.
4. **The AI fixes it from evidence.** It gets the selector or file and line,
   the cause and a suggested fix. Nobody pastes a log.
5. **agnt verifies it.** The same check runs again on the real page: zero
   findings, 201 instead of 500, a C becomes an A.

## The scenarios

| Scenario / edge case | What you see | agnt check that finds it | How the fix is verified | Demo |
|---|---|---|---|---|
| A `position: fixed` drawer inside a transformed parent | Incidents opens mid-page, under the charts | [Layout diagnostics](/api/frontend/layout-diagnostics): `containing-block-trap` names the `transform` on `<main>` | Same call returns zero findings; the drawer opens at the window edge | [Pulse Ops](/demos/hero-pulse-ops), [Bug report to e2e](/demos/debug-to-e2e) |
| A see-through overlay on top of controls | Map pins, or **Join lobby**, ignore every click; blind fixes say "Fixed" three times | Layout diagnostics: `click-interception` names the covering element | Same check finds nothing in the way, and the click lands | [Three blind guesses](/demos/vhs-spiral), [Pulse Ops](/demos/hero-pulse-ops) |
| Grid tiles too wide for their column | Stat tiles run under the event feed | Layout diagnostics: `content-spill` names the box and what it covers | Zero findings after `minmax(0, 1fr)` tracks and fluid charts | [Pulse Ops](/demos/hero-pulse-ops) |
| Overloaded network mid-emergency | Every telemetry call fails; the charts freeze but the badge still says **LIVE** | [Chaos](/features/chaos-engineering) `http_error` rule plus swallowed-error detection, filed to the [incident inbox](/api/get_incidents) | Same chaos: the page says **RECONNECTING**, agnt's card turns verified, no new swallowed error | [It said LIVE.](/demos/chaos-testing), [Pulse Ops](/demos/hero-pulse-ops) |
| Flaky backend fails once | The cash-flow card says you saved **$0.00**, with no error | Incident inbox (`http_5xx` from the proxy), reproduced with a chaos rule | Real flaky server: one 500, the retry lands, the card shows 200 (was 500) and reads **Verified** | [You saved $0](/demos/hero-tidepool) |
| A customer leaves an optional field blank | "Something went wrong. Please try again." | Incident inbox: the real 500 with `POST /api/customers`, the TypeError and file:line | Same draft, same click: the same card rolls **500 → 201**, *Verified fixed* | [The bug that reports itself](/demos/incident-inbox) |
| An AI edit breaks the build | Nothing: the open page still shows the old build, and nothing says the build failed | Build-output scanning of the dev server agnt runs: Vite's failure filed as `build_fail` in the [incident inbox](/api/get_incidents), with file:line, and as a card on the page | Vite's own clean-rebuild line retires the incident; the same card turns **Verified** and the reload shows the change | [The build that broke quietly](/demos/build-break) |
| Phone width | At 375px the page is still 1140px wide; at 390px the dashboard spills sideways | [Responsive mode](/api/frontend/responsive-mode): measured spill and numbered root causes, each with its pixels and fix | **Recheck** at the same width fits: sideways scroll 765 → 0px at 375px | [Drag until it breaks](/demos/drag-resize), [Pulse Ops](/demos/hero-pulse-ops) |
| "It's responsive" | Fits on the desktop it was built on | Responsive mode, *Check all widths*: 5 of 6 preset widths scroll sideways | Ten widths, including one pixel either side of each new breakpoint, all fit | [Every width, measured live](/demos/resize-components) |
| Works, but looks like a template | An admin template, or a 2014 bank portal | [Design audit](/api/frontend/quality-auditing#auditdesign): contrast, type and spacing, graded A–F | Re-audit on the same live data: **C → A** (Pulse Ops); the grade climbs at least 15 points (Tidepool) | [Pulse Ops](/demos/hero-pulse-ops), [You saved $0](/demos/hero-tidepool) |
| AI-design tells | Gradient headline, purple-to-pink buttons, grey on grey, icon tiles | Design audit, each finding pinned to its element | Same audit after each source pass: **F → A** | [Score: zero](/demos/design-audit) |
| A layout shift too quick to see | The banner lands late and the page jumps, enough to cause misclicks | Performance audit measures the layout shift (CLS) | Reload: the layout shift measures zero | [Score: zero](/demos/design-audit) |
| An off-palette redesign | The AI's first option is a purple gradient in Poppins | [Design mode](/api/frontend/design-mode) refuses colours and fonts the page never uses, and sends back the page's tokens | The purple never reaches the page; the shipped markup reports **Matches preview** | [It refused the purple](/demos/design-defaults) |
| A redesign taller than its slot | Options that would push the rest of the page down | Design mode's fit guard measures each option in the real slot | Flagged options are not shipped; the shipped section fits and **Matches preview** | [Say it. See it. Ship it.](/demos/design-steer), [It refused the purple](/demos/design-defaults) |
| A UI that is hard to describe in words | An empty Goals panel, a pricing TODO | [Sketch mode](/api/frontend/sketch-mode): the drawing arrives as elements, with the page element under it | agnt ghosts the sketch over the reload and measures each piece: Δ3px (rings), Δ0px (cards) | [Draw it](/demos/live-sketch), [Sketch it, get it built](/demos/sketch-build), [You saved $0](/demos/hero-tidepool) |
| A wrong number two pages deep | An invoice's line items add up to $1,650; the total says $2,100 | Navigation through the proxy, then the [traffic log](/api/proxylog) shows the API already sent the wrong total | Same measurement after the one-line fix: **diff 450 → 0** | [The defect is two pages in](/demos/navigate-defect) |
| A fix that could regress | The drawer and pins work today | Layout diagnostics, then two plain Playwright tests | Both tests fail on the old code for the bug's own reasons, and pass on the fix | [Bug report to e2e](/demos/debug-to-e2e) |
| Checking the admin view | You need a second real account | [Dev OIDC personas](/features/dev-auth) from `.agnt.kdl` | Switch from the indicator, or run another person's step as a handoff while you stay signed in | [Play every part](/demos/dev-oidc-personas) |
| Sharing a dev build | A quick tunnel is public to anyone with the URL | Named Cloudflare tunnel behind Access, with agnt's origin check | Stranger gets the login; a forged token sent around Cloudflare gets 403; an allowed caller gets through | [Share the dev build](/demos/cloudflare-access) |

## Why you can trust the numbers

Every demo is a real recording through the real agnt daemon and proxy, against
a running app. The numbers on screen are live measurements read from the page
during the take, not typed into an editor. Each demo script checks its own
claims, and the take fails if a proof does not hold: if the findings do not
reach zero, if the card does not turn verified, if the grade does not move the
way the narration says. A failed take produces no video.

## Try it

[Getting started](/getting-started) takes a few minutes: install agnt, run it
in your project, and open your app through the proxy.
