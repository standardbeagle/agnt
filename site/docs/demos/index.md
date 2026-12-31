---
id: index
title: Demos
description: Narrated demo videos of agnt finding and verifying real defects in a live browser, recorded through agnt's proxy.
---

# Demos

Your AI says the page is done. Then you click something. Most of these films
start there: agnt finds what's wrong in the live browser, your AI fixes it, and
agnt checks the same page again. Others cover designing, sharing, testing and
working on a remote machine. For the defects side by side, see
[What agnt catches](/scenarios).

Every film runs in a real browser against a running app, through agnt's proxy.
The errors, audits and numbers on screen come from real runs against the sample
apps, and each page says what was scripted or prepared in advance.

## Start here

New to agnt? Take the tour, or watch *Just run agnt* to see how you'd start it.

| Demo | What it covers | Length |
|------|----------------|--------|
| [Meet agnt](./intro.md) | A crash that reports itself, a hidden outage, a broken phone layout, a C that becomes an A, and Redesign: change one tile, get all four | 2:26 |
| [More than dev tools](./vs-browser-access.md) | The Playwright test passes, yet the panel opens in the wrong place. Four usual checks don't explain it; agnt names the cause | 2:00 |
| [Stop being the messenger](./stop-being-the-messenger.md) | A click crashes the page. Claude has the file and line in under a second, and you copied nothing | 1:06 |
| [Point. Don't describe.](./point-dont-describe.md) | Explaining which tile is broken takes four tries; picking it takes one click. Then Redesign one tile, and all four change | 1:23 |
| [Done, says Claude. 14 layout problems, says agnt.](./readme-hero.md) | Nine map pins ignore every click. One check finds the invisible layer on top, plus 13 more problems; after the fix, none are left | 1:17 |
| [Just run agnt](./zero-config.md) | In an npm project with a dev script, type `agnt`. Your AI tool and dev server start, and errors reach your AI with their cause | 1:48 |
| [Set up a project with agnt init](./agnt-init.md) | An API, a worker and a web page must start in order. Your AI writes the setup; nothing runs until you approve it | 1:49 |
| [From admin template to command centre](./hero-pulse-ops.md) | A power-grid dashboard hides an outage from its operators. One unbroken run fixes that, the layout, the phone view and the design | 2:53 |
| [You saved $0](./hero-tidepool.md) | One failed request turns $27,532 of savings into $0.00. A retry looks like a fix; see why agnt isn't convinced yet | 2:27 |

## Debugging and errors

Something is broken, and the page doesn't say why.

| Demo | What it covers | Length |
|------|----------------|--------|
| [Three blind guesses vs one measured fix](./vhs-spiral.md) | "Join lobby" ignores every click. Without a browser, the AI says "Fixed" three times. With agnt, it finds what covers the button | 1:36 |
| [Nothing happened](./nothing-happened.md) | The whole bug report is two words. Claude follows the recorded click to a covered button, and a second bug behind it | 1:56 |
| [Straight to screen three](./screen-three.md) | A promo code box is dead, three screens into a booking. By hand, every try starts over. agnt replays your clicks, and Claude checks all 25 controls | 2:15 |
| [Your AI can ask the page](./live-page-queries.md) | A promo code fails and the shopper sees nothing. Claude questions the open page and finds the error message, cut off by its box | 1:40 |
| [What's really on top](./page-structure.md) | A menu's last option hides under the next card, even at `z-index: 100`. See the layers, and why a bigger number won't help | 1:53 |
| [Three levels up](./element-context.md) | A tooltip opens far from its icon, though its coordinates are right. Pick it, and agnt points to the panel that traps it | 2:02 |
| [The bug that reports itself](./incident-inbox.md) | Leave an optional field blank and sign-up fails. Claude gets the real server error, fixes one line, and the same form goes through | 1:18 |
| [Any tool. Every browser error.](./any-tool-incidents.md) | Your terminal AI tool can't see the browser. It still gets a search crash in under a second, and the shell command in it never runs | 1:24 |
| [The build that broke quietly](./build-break.md) | Your AI's edit breaks the build, but the open page still looks fine. agnt sends your AI the build error, then confirms the fix | 1:26 |
| [It said LIVE.](./chaos-testing.md) | A power-grid screen says LIVE over frozen data. agnt fails the network on purpose, and the fixed page admits it's reconnecting | 1:46 |
| [The defect is two pages in](./navigate-defect.md) | An invoice is $450 too high. Your AI follows the total from the page to the code and finds a charge counted twice | 1:33 |
| [Every page. Every API call.](./flow-history.md) | One trip through an order desk makes 18 API calls. agnt's flow recorder (Pro) shows the waste, and the same trip drops to 4 | 1:53 |
| [One wait, not four](./slow-loading.md) | Four loaders appear one after another. Load everything together and the wait drops from 3.0 s to 0.9 s | 1:12 |
| [From bug report to e2e coverage](./debug-to-e2e.md) | One sentence of bug report becomes a fix and two Playwright tests, which fail on the old code and pass on the new | 1:46 |

## Audits

Each audit runs on a page that looks finished. Claude works through the
findings, and the same audit checks the page again.

| Demo | What it covers | Length |
|------|----------------|--------|
| [Eight audits. One button.](./audit-full-page.md) | Is this bike hire page ready to launch? Eight checks say what to fix first, and the score goes from 71 to 99 | 1:41 |
| [Boxes with no names](./audit-accessibility.md) | A screen reader can't name the fields on a clinic's booking form, and keyboard focus barely shows. Ten problems go to none | 1:44 |
| [A customer typed that button](./audit-security.md) | A customer types a Refund button into a delivery note, and your order desk draws a real one. Claude shuts it out | 2:13 |
| [Great page. Called "Home".](./audit-seo.md) | Share this event page and the link has no summary or picture. Claude fills in the missing tags, and the preview appears | 1:34 |
| [Fast for everyone, not just you](./audit-performance.md) | Three scripts and oversized photos hold up the main picture. On the same slow connection, it goes from over four seconds to under one | 1:34 |
| [Looks the same. Easier to change.](./audit-code-health.md) | Click a phone label and the cursor lands in the wrong form. Claude fixes the shared ID, plus over a thousand pasted-in styles | 1:53 |
| [Find it before your customers do](./audit-text-and-widths.md) | A booking page is fine in English on a laptop. On a phone the timetable spills over; in German the words are cut off | 1:39 |
| [When it's paused, let it rest](./audit-motion.md) | The player is paused, yet Chrome redoes its layout on every frame. Stop two endless animations and it's nearly idle | 1:31 |

## Responsive

Fine on your screen, broken on someone else's. Drag the page narrower, or check the common widths in one go.

| Demo | What it covers | Length |
|------|----------------|--------|
| [Drag until it breaks](./drag-resize.md) | Pull a game lobby down to phone width and 765px hangs off the side. Preview each fix, and Claude's edit takes the spill to zero | 1:45 |
| [Every width, measured live](./resize-components.md) | "It's responsive," says your AI. 5 of 6 preset widths break. After the fix, agnt checks both sides of every new breakpoint | 1:50 |

## Design

Plan a page, change the look, or adjust what's already there, in the browser.

| Demo | What it covers | Length |
|------|----------------|--------|
| [Draw the plan. Get the page.](./wireframe-board.md) | The page doesn't exist yet. Lay it out for phone, tablet and desktop, and Claude builds the same layout at all three | 1:46 |
| [Design it where it lives.](./board-on-page.md) | Plan a new page inside your running app, at its real width. Claude builds it with components you already have | 1:52 |
| [Design it with your AI, in the browser.](./hifi-design.md) | Grey boxes become a ferry timetable you'd book from: your photo, a working link, then your brand's look from Claude | 1:52 |
| [Design one card. Change them all.](./redesign-component.md) | You can picture the card, but words won't get it to your AI. Redesign one copy by hand; all six cards change in the source | 2:37 |
| [The real card, in Figma](./send-to-figma.md) | The design file still shows last spring's card. Send the one your app renders to Figma as editable layers, then change its padding there | 2:17 |
| [Every look a component can take](./component-states.md) | Hover text that all but vanishes, buttons with no keyboard focus. agnt draws all 137 component states, and Claude fixes both | 2:17 |
| [Four pixels off](./design-library.md) | A tidy seven-page site hides 14 spacing slips. agnt's design library (Pro) puts each beside the usual spacing, and Claude fixes them all | 1:31 |
| [Every font. Every button.](./design-library-walk.md) | A four-page booking app looks consistent, yet draws its buttons seven ways. agnt's design library (Pro) names each one, and Claude gets them down to two | 1:34 |
| [Score: zero](./design-audit.md) | A purple launch page looks AI-made and jumps as it loads. Three rounds of fixes take it from F to A | 1:40 |
| [Click anything. Pick a favorite.](./component-designs.md) | You know it could look better, but not how. Click a number, a price or a list, get a set of designs for each, and ship your pick | 1:58 |
| [Say it. See it. Ship it.](./design-steer.md) | A features section works but is forgettable. Describe a better one, choose from versions on the live page, and ship the one that fits | 1:41 |
| [It refused the purple](./design-defaults.md) | Your AI offers a purple gradient. agnt rejects colours and fonts your site never uses before they reach the page | 1:44 |
| [Drag it on the page. Get it in the source.](./direct-edit.md) | A headline too heavy, a photo too small. Fix both by hand on the live page, and Claude writes them into your stylesheet | 1:54 |

## Sketch

Draw on your running app instead of describing it.

| Demo | What it covers | Length |
|------|----------------|--------|
| [Draw it, don't describe it](./live-sketch.md) | Three circles scribbled on an empty panel come back as working savings goals, within 3px of where you drew them | 1:38 |
| [Sketch it on your app. Get it built.](./sketch-build.md) | Pricing is still a TODO. Draw three boxes over it and get three pricing cards, each the size you drew | 1:43 |
| [Don't write the ticket. Mark it up.](./sketch-markup.md) | A typo, a wrong price, a weak button, a misplaced notice. Mark all four on the page and Claude fixes them | 1:54 |
| [Not where you drew it? Send it back.](./sketch-revise.md) | You drew two panels side by side; Claude stacked them. Add a note to the same sketch, and the next build matches | 1:49 |
| [New page, new room, new button](./boards.md) | Three jobs, drawn in place: a checkout in your app's own layout, a gap opened for reviews, and a button in an open menu | 2:37 |
| [From the ticket to the release](./feature-flow.md) | Sketch a request, share the working build on its ticket, and your teammate's comments go straight to Claude, right up to release | 3:23 |

## Sign-in and sharing

Show a build to someone else, or test it as someone else.

| Demo | What it covers | Length |
|------|----------------|--------|
| [Your AI shows its work](./walkthrough-tour.md) | Claude walks you through the coffee order it built, waiting for your clicks. Share the tour, and viewers' comments come back to Claude | 1:50 |
| [It broke on your phone.](./phone-tunnel.md) | Booking works on a laptop and fails on a phone. Open a temporary public link; Claude gets the error, fixes it and closes the link | 1:50 |
| [Play every part. Stay in your flow.](./dev-oidc-personas.md) | Testing an approval means signing in as three people. Let agnt play the other two while your half-typed note stays put | 1:45 |
| [Share the build with the people you choose](./cloudflare-access.md) | Show a client your staging build and nobody else. A stranger with the same link is stopped, and so is a forged pass | 1:46 |

## Testing

Catch what a fix broke, test a checkout with its servers off, or read the email
your app sends.

| Demo | What it covers | Length |
|------|----------------|--------|
| [Check the fix, then check everything](./release-gate.md) | Claude fixes two phone bugs and both rechecks pass. One look at the whole page finds the new bug the fix caused | 1:29 |
| [See what else moved](./visual-regression.md) | Claude makes the times on a home page bigger, and it looks right. Comparing with a baseline shows the ticket page changed too, and lost its seat number | 1:34 |
| [Record once. Replay offline.](./replay-testing.md) | Checkout tests break when a server does. Replay testing (Pro) runs one with every server off, and still catches a real crash | 1:46 |
| [Read your app's email](./outbox-email.md) | An order email greets a template placeholder and misspells Total. Mark the mistakes on the email, and Claude fixes the template | 1:21 |
| [The order nobody clicked](./crawl-cart.md) | A shop cart passes the usual clicks. `agnt crawl run` (Pro) tries 35 scenarios and prints the four steps that charge $14 instead of $19; Claude fixes one line | 1:58 |
| [Paid once. Packed twice.](./mocks.md) | Stripe can send a webhook twice. agnt does it on your machine, a bakery packs two boxes for one payment, and Claude fixes it | 1:45 |

## Remote work

| Demo | What it covers | Length |
|------|----------------|--------|
| [Close the laptop. The work keeps going.](./remote-sessions.md) | The Wi-Fi drops mid-job on a remote machine. Claude keeps working, and you reconnect to everything it did meanwhile | 1:24 |

## Security

| Demo | What it covers | Length |
|------|----------------|--------|
| [Safe by default](./safe-by-default.md) | A teammate's project wants to run scripts on your machine. Nothing starts until you approve it, and changes need approval again | 1:33 |
| [A customer typed that button](./audit-security.md) | A delivery note puts a working Refund button on the order desk. Same film as in Audits; see also [Security audit](../features/security-audit.md) | 2:13 |

## Demo videos

| Demo | What it covers | Length |
|------|----------------|--------|
| [A spec in. A narrated video out.](./video-builder.md) | Claude writes the script; agnt films the real app and adds the voice. When the ending drags, it's cut without filming again | 1:20 |

Shorter, silent feature clips live inline throughout the docs. See the
[frontend API pages](../api/frontend/indicator.md) for the per-tool loops.

## Films made with agnt

All the films on this site are made with the demo engine in agnt's open source
repository. Your AI coding assistant writes a short script for a feature, and
the engine plays it in a real browser through agnt's proxy, adds the voice,
captions and cards, and stops if the pacing is off. Because a script drives
each recording, one command (`make demo NAME=<name>`)
records it again whenever the app or agnt changes.

Watch [A spec in. A narrated video out.](./video-builder.md) to see the demo
engine build a film, or read the
[demo engine README](https://github.com/standardbeagle/agnt/blob/main/site/screenshots/README.md)
in the repository to try it on your own app.
