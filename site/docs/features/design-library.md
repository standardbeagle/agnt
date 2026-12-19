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

- **Observed values** include every colour by role (text, background, border), font family,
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

Use `agnt license status` to check your Pro licence for component extraction
and whole-site crawling. Install Chrome or Chromium on the daemon host.

## Build it

> **Before crawling** use a local test app with disposable data. Chrome
> starts signed out and may see only the sign-in page on protected routes.
> Page loads are guarded, but same-origin GET handlers and WebSockets can
> change server data. State changes run with the network sealed. The
> [local library](#limits) keeps readings and screenshots. A `no_shots: true`
> crawl removes stored images. State checks allow 64 renders per family
> and 600 per crawl. Kiln took about 140 seconds for 125 checks.

With your dev server running behind an agnt proxy, ask your AI assistant:

> Build the design library for this app.

It calls `design_library {action: "crawl"}`. The crawl starts at `/`, follows
the app's own links, and reads one page per route: `/orders/17` stands for
every order page. It skips links that look state-changing (sign out, delete,
add to cart, unsubscribe, and links marked `data-method`, `data-turbo-method`,
htmx write methods or `download`). The browser blocks page loads and
redirects that would reach those paths or leave your app’s origin. The
crawler excludes error pages and stops at 40 pages unless you ask for
more (up to 200). A 20-page inventory takes about a minute. Checking
component states takes longer.

## Look at it

The library is a page on your proxy:

```
http://localhost:<proxy port>/__agnt/design-library/
```

`design_library {action: "status"}` gives the exact address. It shows an
overview, colour swatches, type specimens, observed spacing, radii and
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

## Check component states

```text
design_library {action: "crawl", states: true, wait_seconds: 600, timeout_seconds: 900}
design_library {action: "status"}
design_library {action: "states", family: "button"}
```

State checks can exceed the default 300-second wait. Allow enough time or
poll status until the crawl stops. Open **Components → Matrix** to see
which core states were checked on real variants. Open **How we counted**
for possible states. These include synthetic combinations of modifiers,
interactions and media that may never occur together.

For mutually exclusive BEM modifiers, Matrix and `exclusive_suggestions`
can suggest lines like `exclusive "btn--sm" "btn--lg"`. Verify the classes
cannot coexist before adding a line to `design-library` in `.agnt.kdl`.
Review the file, run `agnt allow` and crawl again to exclude impossible
combinations.

After a fix, call `design_library {action: "recheck", finding: ["id1", "id2"]}`
with the IDs from your findings. The `recheck` block describes the checks
repeated and their before and after measurements. `recheck.not_rechecked`
explains omissions. `findings` lists open issues in the selected `scope`.
Use `detail: "fix"` on `states` for concise findings. Citations refer to
served CSS. For bundled styles or Tailwind, search for the selector or
declaration in your project. agnt does not resolve source maps.

## Export DESIGN.md

```
design_library {action: "export"}
```

This writes `DESIGN.md` at the project root in the
[DESIGN.md format](https://github.com/google-labs-code/design.md): the tokens
as YAML (only system values; components reference them, such as
`{colors.brand}`), then sections for colours, typography, layout, shapes,
components, and a Do's and Don'ts list of the off-system values.
Spacing and radii are observations. A suggested scale requires a detected
grid with at least three repeated steps. For state checks, the graph ID
and crawl time identify the snapshot behind the findings. The Components
section explains why any family was left out of the YAML.

In design mode, agnt tells your AI assistant to follow `DESIGN.md` when
it proposes alternatives. agnt never replaces a `DESIGN.md` it did not
write unless you pass `overwrite: true`.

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
