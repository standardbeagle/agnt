---
id: ui-inventory
title: "Every font. Every button."
description: "agnt's UI inventory walks a room booking app that looks consistent, finds seven button styles and three rendered fonts, traces them to the components that draw them, and proves the clean-up with a second inventory: two button styles and one font."
draft: true
---

import DemoVideo from '@site/src/components/DemoVideo';

# Every font. Every button.

An app built one page at a time can look consistent and still draw the same
button seven ways. No page shows it, because no page holds all seven. agnt's
UI inventory (Pro) measures every page you open, groups what it finds, and
links each style to the pages and components that draw it.

<DemoVideo
  src="/video/ui-inventory.webm"
  poster="/img/ui-inventory-poster.webp"
  label="Demo: a four-page React room booking app is walked under agnt's UI inventory. The catalogue shows seven button styles, two of them almost the same, and three rendered fonts, one a fallback on the billing page. Show on the page outlines the Pay button in the app. Claude gives seven components one shared button and loads the font on billing, and a second inventory compares seven button styles down to two and three fonts down to one." />

*Narrated. The target app is Roomkey, a small React booking app written for the video ([`app-src/`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/ui-inventory/app-src)).*

**At a glance**

- **Situation:** The app looks consistent, but every component draws its own button, and one page never loads the brand font.
- **agnt features:** the UI inventory (Pro) in agnt's panel, its catalogue, and the `inventory` tool's `show` and `compare`.
- **Result:** 7 button styles down to 2, 3 rendered fonts down to 1.

## What happens

1. **Start.** Nothing is measured until Start is pressed in agnt's panel.
2. **Walk.** Rooms, one room, Team, Billing. Each page is measured as it opens.
3. **Catalogue.** Stop builds it: seven button styles, two of them nearly the same, and a font that fell back on Billing.
4. **Trace.** A style links to its component, and "Show on the page" outlines that exact button in the app.
5. **Fix and prove.** Claude reads the same inventory, gives the seven components one shared button and loads the font on Billing. The same walk is measured again and the two are compared.

## Honest about the take

- The inventories, the catalogue and the comparison are agnt's own, licence check included. The take throws unless it measures exactly 7 button styles and 3 fonts before, and 2 and 1 after, and unless the outline lands on the Pay button.
- Claude's side is scripted: its edits ([`fixes.mjs`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/ui-inventory/fixes.mjs)) land in the demo's working copy, and the take fails if one does not apply.
- The catalogue's own policy blocks anything added to it, so the film's browser is told to ignore that policy in order to draw its cursor and labels. The product does not.
