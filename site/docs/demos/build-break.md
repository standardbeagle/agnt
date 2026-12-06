---
id: build-break
title: "The build that broke quietly"
description: Your AI's edit breaks the Vite build, and the page in your browser still shows the old build, with nothing on screen to say so. agnt reads the build output, files the failure in Claude's incident inbox with file and line, shows it as a card on the page, and turns the same card verified when Vite rebuilds cleanly.
---

import DemoVideo from '@site/src/components/DemoVideo';

# The build that broke quietly

Your coding assistant saves an edit, and the page in your browser looks
exactly the same. Nothing on screen says the new code never built. agnt runs
the build, reads its output, and tells your AI the moment it fails.

<DemoVideo
  src="/video/build-break.webm"
  poster="/img/build-break-poster.webp"
  label="Demo: an AI edit adds a discount line to a checkout page with a missing bracket; the Vite watch build fails and the open page still shows the old build; agnt reads the build output, puts a Build failed card on the page and the failure, with src/cart.ts line 9, in Claude's incident inbox; a one-character fix rebuilds cleanly and the same card turns Verified fixed by the clean build, and a reload shows the discount." />

*Narrated, 0:55.*

**At a glance**

- **Problem:** An AI edit breaks the build, but the browser still shows the old build, so nothing looks wrong.
- **Edge case:** A build failure is invisible on the page: the open tab has no live reload, and your AI never looks at the build terminal.
- **agnt features:** Build-output scanning of the dev server agnt runs (Vite, webpack, Next.js and more), the [incident inbox](/api/get_incidents) (`build_fail`, with file and line), agnt's incident card, `agnt monitor`.
- **Result:** A one-character fix. Vite's own `built in Nms.` retires the incident, the same card reads *Verified fixed* with that line as evidence, and the reload shows the change.

## What happens

**The edit (0:00).** The video opens on a checkout page your AI coding
assistant is working on. It adds a member discount to `src/cart.ts`, with a
missing bracket. The page is built by real Vite in watch mode
(`vite build --watch`) and served from `dist/`, with no live reload.

**The trap.** The page doesn't change: no discount row. Labels say what you
see (still the old build) and what should be there (*Member discount
−$13.20*). The new code never built; the page itself won't say so, and Claude
never reads the build terminal. Within seconds, agnt's red *Build failed* card
is on the page. (Vite
empties `dist/` when a rebuild starts, so a reload at this point would show a
blank page, again with no reason given.)

**What agnt read.** agnt is introduced in plain words. It runs the Vite
build as a managed process and scans its output. `agnt monitor` shows Vite's
own failure line, `src/cart.ts:9:39: ERROR: Expected ")" but found ";"`, and
agnt's incident card appears on the page: *Build failed*, with the message and
`src/cart.ts:9`.

**The push.** Claude's session is pushed a one-line digest and pulls the
incident with `agnt incidents read` (the CLI form of `get_incidents`):
source `build_fail`, the message, and the file and line. The card lights
*Received*.

**The fix.** One character: the closing bracket.

**Verified by the clean build.** Vite rebuilds and prints `built in Nms.`.
agnt retires the incident on that line, and the same card turns *Verified
fixed* with the evidence *Clean build · built in Nms.*. A full inbox read has
no build failure left. A reload shows the discount, live.

## How it works

agnt scans the output of every process it runs. Vite's failure lines (the
dev server's `Internal server error` / `Pre-transform error`, the build's
`Transform failed`, `[plugin:vite:…]`, `error during build`, esbuild's
`✘ [ERROR]`) are filed as one `build_fail` incident per failure, with the
source position. It is retired on the build tool's own success line
(`built in 9ms.` in watch mode). The Vite dev server prints no success line,
so there agnt retires the failure when every source it named is served
without an error through agnt's proxy. The project's pages show build failures
as incident cards (instead of the generic process-error toast), and a
retirement turns the card *Verified*. Stopping the process clears it without
claiming a fix.

## How it's made

Recorded by the scripted demo engine
([`site/screenshots/engine/`](https://github.com/standardbeagle/agnt/blob/main/site/screenshots/README.md))
against a real daemon and proxy, and real Vite 6 in watch mode run by the
daemon. The digest, the inbox reads, the card states and the retirement are
real, and the take throws if the incident does not appear, does not name the
line, or does not retire. `make demo NAME=build-break` re-records it.
