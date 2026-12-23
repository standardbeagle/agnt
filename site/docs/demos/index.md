---
id: index
title: Demos
description: Narrated demo videos of agnt finding and verifying real defects in a live browser, recorded through agnt's proxy.
---

# Demos

Each demo follows the same loop. Your AI coding assistant builds something
that looks done. A real defect shows up only in a live browser or under a hard
edge case. agnt finds it with a named check, the AI fixes it from structured
evidence, and agnt runs the same check again to verify the fix on the real
page. For the defects side by side, see [What agnt catches](/scenarios).

Every film runs in a real browser against a running app, through agnt's proxy.
The errors, audits and numbers on screen come from agnt during the recording,
and each page notes what was prepared in advance so the film runs the same way
every time.

## Start here

| Demo | What it covers | Length |
|------|----------------|--------|
| [Meet agnt](./intro.md) | The tour: layout problems named and fixed, a crash that reports itself, a hidden outage, phone width, an element you point at, and the design audit from C to A | 1:46 |
| [More than dev tools](./vs-browser-access.md) | One broken page given to a Playwright script, a page snapshot, dev tools and a screenshot, then to agnt, which names the cause | 1:36 |
| [Stop being the messenger](./stop-being-the-messenger.md) | A click crashes the page and the error reaches Claude by itself, with file and line, before you could copy it | 0:51 |
| [Point. Don't describe.](./point-dont-describe.md) | Pick the broken tile on the page instead of explaining which one it is; Claude gets that exact element | 0:51 |
| [Done, says Claude. 14 layout problems, says agnt.](./readme-hero.md) | The README film: layout diagnostics on the live page find 14 problems with their causes, Claude fixes the source, agnt checks again and finds 0, and the same clicks work | 0:44 |
| [Just run agnt](./zero-config.md) | In a standard npm project with no `.agnt.kdl`, one word starts your AI coding tool, `npm run dev` and a proxy; build, server and browser errors reach your AI as short messages that name the cause, and a Full Page Audit is sent from the panel | 1:21 |
| [Set up a project with agnt init](./agnt-init.md) | Your AI writes a detailed `.agnt.kdl` for an API, a worker and a web page: start order, a hook, auto-restart and a proxy. Nothing runs until you run `agnt allow`, a later change waits for a new approval, and an edit in agnt's own editor applies live and restarts only what changed | 1:28 |
| [From admin template to command centre](./hero-pulse-ops.md) | One continuous run on an ops console: layout diagnostics (including `content-spill`), chaos simulating an overloaded network, responsive mode, and the design audit from C to A, each fixed in the source and verified live | 2:10 |
| [You saved $0](./hero-tidepool.md) | A finance dashboard hides a real 500 behind $0.00: incident inbox, chaos simulating a flaky network, a fix verified against the real backend, a design audit and a sketch-to-section | 1:53 |

## Debugging and errors

| Demo | What it covers | Length |
|------|----------------|--------|
| [Three blind guesses vs one measured fix](./vhs-spiral.md) | "Join lobby" ignores clicks: three blind guesses each say "Fixed", then layout diagnostics find the invisible layer on top | 0:57 |
| [Nothing happened](./nothing-happened.md) | A click does nothing and the report is two words: agnt's record of the click finds the invisible layer, the drawer transform behind it, and the crash it was hiding | 1:25 |
| [Your AI can ask the page](./live-page-queries.md) | A person uses a checkout page and agnt's panel while your AI asks the live page what's open, what they did, what the network and console said, and how it's laid out: ten real queries find a message hidden by overflow: hidden, then fixed and checked clean | 1:25 |
| [What's really on top](./page-structure.md) | A filter menu loses its last option under the next card: agnt's Page structure view tags every stacking context and containing block with its cause, and three problems go to none | 1:25 |
| [Three levels up](./element-context.md) | A help tooltip opens far from its icon: the picked element goes to your AI with its parent chain, which names the panel three levels up as the trap. Then a row goes with its children, the overflowing one flagged | 1:34 |
| [The bug that reports itself](./incident-inbox.md) | A vague "Something went wrong" reaches the incident inbox with file and line; one-line fix, and the same card rolls 500 → 201, Verified fixed | 0:55 |
| [Any tool. Every browser error.](./any-tool-incidents.md) | A terminal coding tool with no MCP connection gets each browser error as its next input through `agnt incidents watch`: a shopper's paste crashes the search, the error arrives with file and line in under a second, the shell command inside it arrives as plain text and never runs, and the tool's fix holds on the same search | 1:01 |
| [The build that broke quietly](./build-break.md) | A Vite build fails after an AI edit and the open page still shows the old build; agnt reads the build output, files it in the incident inbox with file and line, and the same card turns verified on the clean rebuild | 0:58 |
| [It said LIVE.](./chaos-testing.md) | Chaos fails every telemetry call while the console says LIVE; agnt catches the swallowed error, the fix says RECONNECTING, then recovers | 1:00 |
| [The defect is two pages in](./navigate-defect.md) | A disputed invoice: your AI drives the app to it, follows the extra $450 through the traffic log to the source, fixes one line and re-checks | 0:57 |
| [Every page. Every API call.](./flow-history.md) | The flow recorder (Pro) records a click-through of an order desk and names an N+1, a duplicate profile fetch, a computable cart count and two render storms; Claude fixes them and the compare proves 18 API calls down to 4 | 1:26 |
| [One wait, not four](./slow-loading.md) | A shift board loads four panels one loader at a time: agnt's API audit names a 4-request waterfall and its loading audit a 4-loader cascade; Claude starts the requests together behind one loader, and the same reload measures loaders on screen 3.0 s → 0.9 s | 0:57 |
| [From bug report to e2e coverage](./debug-to-e2e.md) | One sentence in the panel → layout diagnostics → fix verified on the page → two Playwright tests that fail on the old code and pass on the fix | 1:07 |

## Audits

agnt's audits, each run on a page that looks finished. Claude fixes what
it finds and the same audit measures the page again.

| Demo | What it covers | Length |
|------|----------------|--------|
| [Eight audits. One button.](./audit-full-page.md) | The Full Page Audit on a bike hire page, sent from the panel: the report names the area to fix first, and the same audit goes from C 71 to A 99 | 1:09 |
| [Boxes with no names](./audit-accessibility.md) | A clinic's booking form: ten accessibility problems, each tied to its element, and a focus ring too faint to follow; F 16 to A 100 | 1:07 |
| [A customer typed that button](./audit-security.md) | A customer types a button into an order note and the desk draws it; the audit names stored XSS and four more issues, F to A, and the same payload is stopped at the form, the API and on output | 1:30 |
| [Great page. Called "Home".](./audit-seo.md) | A page with no description, link preview or main heading; Claude writes them from the page's own words, F 56 to A 100 | 1:09 |
| [Fast for everyone, not just you](./audit-performance.md) | A bike shop on a slow connection: three scripts and four photos hold up the page, and the main picture goes from 4.8 s to 0.2 s | 1:06 |
| [Looks the same. Easier to change.](./audit-code-health.md) | The DOM and CSS audits on a vet clinic's front desk: duplicate IDs, 320 rows at once and 1,304 inline styles, cleaned up without changing how the forms look | 1:17 |
| [Find it before your customers do](./audit-text-and-widths.md) | The responsive and text checks on a ferry booking page: a timetable that won't fit a phone and German words that get cut off, then clean in both languages at three widths | 1:14 |
| [When it's paused, let it rest](./audit-motion.md) | The animation audit on a paused player: two animations that never stop and two costly effects, F 39 to A 100 | 1:11 |

## Responsive

| Demo | What it covers | Length |
|------|----------------|--------|
| [Drag until it breaks](./drag-resize.md) | One pull from 1440px to 375px: the page is really 1140px wide, six numbered causes, a live fix preview, then Recheck takes the spill to zero | 1:15 |
| [Every width, measured live](./resize-components.md) | Check all widths on a game lobby: 5 of 6 break; three components named and their fixes previewed; after the edit, ten widths all fit | 1:08 |

## Design

| Demo | What it covers | Length |
|------|----------------|--------|
| [Draw the plan. Get the page.](./wireframe-board.md) | A landing page that does not exist yet, laid out on the full-screen design board from a template, checked as a phone, a tablet and a desktop, then sent to Claude, which builds the same layout at all three widths | 1:16 |
| [Design it where it lives.](./board-on-page.md) | An empty Dashboard.tsx in a running React app becomes a live, empty page; agnt's design tools open on that page at its real width, and Claude fills in the same file with the app's own components, each block where the board had it | 1:21 |
| [Design it with your AI, in the browser.](./hifi-design.md) | A ferry timetable on the design board: one crossing becomes a component, a card links to the seats page, the wireframe switches to a finished look, and Claude restyles the open board when you ask | 1:06 |
| [Every look a component can take](./component-states.md) | Kiln's component library, crawled with state rendering: the Button matrix of every variant and state, three findings from its CSS, and two fixes rechecked | 1:45 |
| [Score: zero](./design-audit.md) | A purple launch page that jumps while it loads: the design audit goes F to A in two source passes, and a third takes the measured layout shift to zero | 1:04 |
| [Say it. See it. Ship it.](./design-steer.md) | Two typed prompts steer a plain section to an editorial layout; the fit guard flags options that outgrow the slot; the shipped source matches the preview | 1:22 |
| [It refused the purple](./design-defaults.md) | Design mode refuses an off-palette option, flags the option that overflows its slot, and checks the shipped source against the preview | 1:16 |
| [Drag it on the page. Get it in the source.](./direct-edit.md) | Inspect a tea shop page: the headline's weight changes live in the style editor, the photo is dragged to 416 × 272 with a live size readout, and Claude writes both into the stylesheet, measured on reload | 1:28 |

## Sketch

| Demo | What it covers | Length |
|------|----------------|--------|
| [Draw it, don't describe it](./live-sketch.md) | Three circles scribbled on an empty Goals panel arrive as elements and come back as goal rings, measured against the sketch | 0:58 |
| [Sketch it on your app. Get it built.](./sketch-build.md) | Three labelled boxes over a pricing TODO become pricing cards in the source, each measured Δ0px from its box | 1:00 |
| [Don't write the ticket. Mark it up.](./sketch-markup.md) | Two numbered pins, a circle and an arrow drawn on a theatre's live page become four corrections in the source, each one measured | 1:14 |
| [Not where you drew it? Send it back.](./sketch-revise.md) | A build from a sketch lands in the wrong place: agnt measures the miss, Edit sketch brings the drawing back, and the next build passes the same check | 1:07 |
| [New page, new room, new button](./boards.md) | New page in this layout wireframes a checkout in the app's own header and footer; Make room opens a gap for reviews; a button is sketched into an open mega menu; Claude builds all three | 1:42 |
| [From the ticket to the release](./feature-flow.md) | A ticket answered by sketching on the running app; Claude builds it, a share link to the dev server goes on the ticket, the requester's feedback in the demo reaches Claude, and the ticket moves to Released | 2:27 |

## Sign-in and sharing

| Demo | What it covers | Length |
|------|----------------|--------|
| [Your AI shows its work](./walkthrough-tour.md) | Your AI gives a five-step live tour of a new order page (timer, labelled click gesture, wait for checkout, replay), then shares it as a link and reads the viewer's feedback back | 1:06 |
| [It broke on your phone.](./phone-tunnel.md) | agnt's tunnel puts the dev server on a public link and a phone-sized browser opens it; the phone's error reaches Claude labelled untrusted, Claude reproduces it at phone width on its own page, fixes it, the phone books through the same link, and the link is closed | 1:17 |
| [Play every part. Stay in your flow.](./dev-oidc-personas.md) | A three-person approval flow on agnt's dev sign-in: you stay on the employee's page while persona handoffs approve as the manager and ship as IT | 1:19 |
| [Share the build with the people you choose](./cloudflare-access.md) | A staging build shared with Dana, a client outside your team, behind Cloudflare Access: she gets in, a stranger with the same link is stopped at the sign-in, a forged pass sent around Cloudflare is refused by agnt, and nobody outside the list reaches your AI | 1:16 |

## Testing

| Demo | What it covers | Length |
|------|----------------|--------|
| [Check the fix, then check everything](./release-gate.md) | A class schedule fails agnt's release gate on two phone-only problems; Claude fixes both and `verify_change` resolves every recorded finding, then `release_qa`'s one broad pass catches a new overflow the fix introduced, and one more edit gets a clean PASS | 1:11 |
| [Record once. Replay offline.](./replay-testing.md) | Claude records a plant shop's checkout once; replay testing (Pro) passes with the backend and a rates service stopped, compare measures live against replay, and a front-end regression fails replay on its page error until it is fixed | 1:19 |

## Remote work

| Demo | What it covers | Length |
|------|----------------|--------|
| [Close the laptop. The work keeps going.](./remote-sessions.md) | Claude works in a session the dev box's agnt owns: the SSH link drops and `agnt ssh` reconnects to the same session, the terminal closes and a new one reattaches with the scrollback, and the work never stopped | 1:01 |

## Security

| Demo | What it covers | Length |
|------|----------------|--------|
| [Safe by default](./safe-by-default.md) | A cloned teammate's repo whose `.agnt.kdl` declares a dev server, a hook and hook-rules overrides runs none of them until you review it and run `agnt allow`; a pull that changes the file stops them again; your AI is told why, and everything agnt opens starts on 127.0.0.1 | 1:10 |
| [A customer typed that button](./audit-security.md) | The page audit finds stored XSS in an order note; the feature page is [Security audit](../features/security-audit.md) | 1:30 |

## Demo videos

| Demo | What it covers | Length |
|------|----------------|--------|
| [A spec in. A narrated video out.](./video-builder.md) | Claude writes a demo spec for a new release-notes filter; agnt's demo engine records it through a real proxy and voices it; the strict pacing lint stops a closing card that runs too long; one edit, reassembled from the same takes, and the narrated video plays | 1:03 |

Shorter, silent feature clips live inline throughout the docs. See the
[frontend API pages](../api/frontend/indicator.md) for the per-tool loops.

## Films made with agnt

All the films on this site are made with the demo engine in agnt's open source
repository. Your AI coding assistant writes a short script for a feature, and
the engine plays it in a real browser through agnt's proxy, adds the voice,
captions and cards, and stops if the pacing is off. Because each film is a
script rather than a screen capture, one command (`make demo NAME=<name>`)
records it again whenever the app or agnt changes.

Watch [A spec in. A narrated video out.](./video-builder.md) to see the demo
engine build a film, or read the
[demo engine README](https://github.com/standardbeagle/agnt/blob/main/site/screenshots/README.md)
in the repository to try it on your own app.
