---
id: board-on-page
title: "Design it where it lives."
description: An empty Dashboard.tsx becomes a live, empty route in a running React app. agnt's design tools open on that page, at its real width, and the AI builds the plan into the same file with the app's own components.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Design it where it lives.

A new page in an app you already have does not need a separate editor. Add
the file, with nothing in it, and your app gives it a route, a menu entry and
its own layout. Open that page and choose **Tools → Design on this page**:
the [design board](/api/frontend/boards) opens in the empty content area,
with your app's header and menu still around it, at the width the page really
has. When you press **Send to AI**, your coding assistant fills in the file
you added, with the components your app already has.

Starting a page that has no app around it, such as a landing page? Use the
full-screen board: [Draw the plan. Get the page.](/demos/wireframe-board)

<DemoVideo
  src="/video/board-on-page.webm"
  poster="/img/board-on-page-poster.webp"
  label="Demo: a bike shop's staff site, a React app, gets a new file, src/pages/Dashboard.tsx, that renders nothing. The app shows a Dashboard item in its menu and an empty page inside its own layout. From agnt's Tools menu, Design on this page opens the board in that empty area at 1170 pixels wide. Three named tiles, a chart and a map, and a table are added, and the map is dragged in front of the chart. Send to AI writes the request, and Claude fills in Dashboard.tsx with the app's own Stat, StandMap, HourChart and BookingTable components. The built page has the same blocks in the same places." />

*Narrated, 1:52. Tern Cycles is a small bike hire app made for the film.*

**At a glance**

- **Problem:** A new page belongs inside an app that already has a header, a menu, a width and its own components, and a separate editor knows none of them.
- **Edge case:** The page exists, but is empty: there is nothing on it to point at.
- **agnt features:** [Design on this page](/api/frontend/boards#design-on-this-page), stencils, grid setups, drag to reorder, and Send to AI with the route the plan belongs on.
- **Result:** Each built tile, the map, the chart and the table have the order, left edge and width their block had on the board.

## What happens

**The plan and the page.** The film opens on the dashboard's plan and the page
built from it, in the same spot. Then it goes back to an app that only has a
list of bookings.

**Add the page.** `src/pages/Dashboard.tsx` returns `null`. The app turns
every file in `src/pages` into a route, so **Dashboard** appears in the menu,
and the page is empty inside the app's layout.

**Design on this page.** agnt's panel → **Tools → Design on this page** →
**This page**. The canvas takes the content area, 1170px wide here, and the
dock at the foot of the window says so. The app's header and menu stay.

**Arrange.** You don't draw anything: you click a block and type its name. First
comes a Grid with three Cards named *Out now*, *Due back* and *Free*. A second Grid set to **2 equal** with a Chart and a Map; the Map is dragged in
front. Then a Table.

**Send.** **Send to AI** saves the board in `.agnt/designs/` and puts the
request in agnt's panel. It says where the plan goes: the page at
`/dashboard`, inside the app's content area. You press Send.

**Build.** Claude reads the board, looks at `src/components`, and replaces
`return null` in the same file with the app's `Stat`, `StandMap`, `HourChart`
and `BookingTable`, in the board's rows. The page reloads, and the blocks are
where the board had them, now with the shop's real numbers: 14 bikes out.

<MadeWithAgnt demo="board-on-page">

The React app, webpack rebuild, design board, drag, saved files and panel message are all real. Claude's side is scripted, writing a prepared edit to `Dashboard.tsx` based on the saved board.

</MadeWithAgnt>
