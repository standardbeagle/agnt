---
sidebar_position: 5
title: Design library
description: Crawl your running app and get the design system it actually uses — colours, type, spacing, components with screenshots — plus every off-system value and where it is, and a DESIGN.md your AI assistant can follow.
---

# Design library

An app built over months, by several people and several AI sessions, drifts:
a button blue that is almost the brand blue, 15px of padding next to 16px, a
card radius one pixel off. Nobody can see that by looking at one page, and a
Figma file only says what the app was meant to be.

The design library reads what the app **actually renders**. agnt crawls your
running app through its proxy in headless Chrome, reads every page the way the
browser computed it, and builds one library across all of them:

- **Tokens:** every colour by role (text, background, border), font family,
  text style (family, size, line height and weight together), spacing value,
  radius and shadow, with how often and on which pages it is used. Names come
  from your own CSS custom properties where one holds the value (`--brand`
  names `#2563eb` "brand").
- **Components:** repeated pieces of UI grouped into families by structure
  (buttons, inputs, cards, badges, tables, navigation), each with its variants
  (primary, ghost), a screenshot of each variant as it rendered, its padding,
  radius and font, and its text contrast against WCAG AA.
- **Off-system values:** the drift. A value that is a near-twin of one the site
  uses far more often, such as `#2463eb` beside your `--brand` `#2563eb`, each
  with the page and selector that use it, a fix that names your own custom
  property, and a confidence: `high` when no one could see the difference,
  `review` when a person should confirm it. Values your CSS declares as custom
  properties are never called drift.

It is part of agnt Pro.

## Build it

With your dev server running behind an agnt proxy, ask your AI assistant:

> Build the design library for this app.

It calls `design_library {action: "crawl"}`. The crawl starts at `/`, follows
the app's own links, and reads one page per route: `/orders/17` stands for
every order page. It skips links that look state-changing (sign out, delete,
add to cart, unsubscribe, and links marked `data-method`, `data-turbo-method`,
htmx write methods or `download`), and its browser refuses any page load,
redirect included, that would leave your app or hit such a path,
never leaves your app's origin, never adds an error page to the library, and stops at 40 pages unless you ask for more
(up to 200). A 20-page app takes about a minute.

## Look at it

The library is a page on your proxy:

```
http://localhost:<proxy port>/__agnt/design-library/
```

`design_library {action: "status"}` gives the exact address. It shows an
overview, colour swatches, type specimens, the spacing scale, radii and
shadows, every component with screenshots of its variants, the off-system
values with where they are, and the pages it read.

## Use it

Your AI assistant reads the same library as JSON:

```
design_library {action: "summary", section: "outliers"}
design_library {action: "summary", section: "components", name: "btn-primary"}
```

Ask it to fix the drift ("make the off-system values use the system ones") or
to build something new from what exists ("add a settings page using our
components and tokens").

## Export DESIGN.md

```
design_library {action: "export"}
```

writes `DESIGN.md` at the project root in the
[DESIGN.md format](https://github.com/google-labs-code/design.md): the tokens
as YAML (only system values; components reference them, such as
`{colors.brand}`), then sections for colours, typography, layout, shapes,
components, and a Do's and Don'ts list of the off-system values. agnt's design
mode tells your AI assistant to follow it when it proposes alternatives. agnt never
replaces a DESIGN.md it did not write unless you pass `overwrite: true`.

## Limits

- One viewport, 1280×800. Mobile layouts are not read yet.
- Query strings are dropped, so a state reached only through a query
  (`?tab=billing`) is not visited.
- The crawl starts signed out: pages behind sign-in are not read.
- A page whose content never stops changing is read after 5 seconds and marked
  as still changing.
- Each page reads at most 15,000 elements, keeps its 80 most used component
  variants and follows 1,000 links.

Whenever a limit cuts something out, the library says so: the page shows a
"Partial library" banner listing what is missing ("the crawl stopped at its
page limit", "37 routes found but not visited", "/pricing: read 15,000 of
23,410 elements"), the AI assistant gets the same list with every answer,
and the exported DESIGN.md is marked partial. A library is called complete
only when the crawl read every route it found, in full.

The library is stored in `.agnt/design-library/` (git-ignored). It keeps
selectors, paths (without query strings) and page titles from your app, and
screenshots of components, which show whatever the page rendered. Crawl with
`no_shots: true` to keep no images. A crawl that finishes drops pages your app
no longer links to.
