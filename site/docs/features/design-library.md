---
sidebar_position: 5
title: Design library
description: See the fonts, colors, spacing and components your running app really draws, on every page and behind a sign-in. Find drift, compare before and after, export DESIGN.md.
---

import LiveDemo from '@site/src/components/LiveDemo';

# Design library

A button might use the right brand color at rest and become hard to read
on hover. The design library shows the styles Chrome observed, where the app
uses them and how they change under interaction. It can also write a
`DESIGN.md` for your AI assistant.

<LiveDemo demo="design-library" title="See it on a sample site">

agnt reads a small music school site in your browser and finds the 14 spacing slips in it.

</LiveDemo>

## Build the library

Run the app behind an agnt proxy. Install Chrome or Chromium on the daemon
host. Use `agnt license status` to check your Pro licence for component
extraction and whole-site crawling.

Use a development app with disposable data. Chrome starts signed out in a
fresh profile. The crawler skips links that look state-changing and guards
page loads. Same-origin GET handlers and WebSockets can still change server
data. For screens behind a login, [record a walk](#record-the-pages-you-walk).

Ask your assistant to build the design library, or use these calls.

```text
design_library {action: "crawl"}
design_library {action: "status"}
```

The crawl starts at `/` and follows links up to four hops by default.
It reads one page per route, so one order can represent `/orders/:id`.
The default limit is 40 pages and the maximum is 200. Open the URL in
`view` on a trusted browser, usually
`http://localhost:<proxy port>/__agnt/design-library/`.

## Record the pages you walk

A crawl is signed out and follows links. To include your account pages, a
checkout or a phone-width layout, walk the app yourself:

1. Open the agnt panel and choose **Tools → Design library**.
2. Name the recording, such as `before-cleanup`, and start it.
3. Open the pages you want, in your own browser and signed in as usual.
4. Stop. The library opens under that name.

Or ask your assistant to do it with `design_library {action: "record", name: "before-cleanup"}`.

agnt reads nothing until you start, and never reads page text or what you type.
Addresses with an id in them are kept as `/orders/:id`.
A recorded library has no screenshots and no state checks. Starting one is part
of Pro. Stopping, reading and comparing always work.

## Compare before and after

A recorded library never changes, so it is a fixed point to measure against.
After a clean-up, record the same pages again:

```text
design_library {action: "compare", before: "before-cleanup", after: "after-cleanup"}
```

You see which styles went, which are new, and which findings are fixed. Use
`current` for the library your last crawl made. If the two cover different pages
or window widths, the comparison says so.

## Read the library

- **Fonts as drawn** name the font the browser really used. When your CSS asks
  for one that did not load, you see what replaced it and on which pages.

- **Observed values** include colors by role, text styles, spacing, radii
  and shadows. Where possible the library uses your CSS variable names.
- **Components** group similar structures into families. Each variant has
  a distinct base appearance. Check the example selectors, computed styles
  and available previews. A crawl saves previews of up to **16 new variants
  per page and 160 overall**. It samples hover and focus on up to 24
  controls per page.
- **Off-system values** flag likely drift. A reference usually needs at
  least three uses and three times the candidate's frequency. Color
  comparisons require the same role and a CIEDE2000 distance of at most
  2.0. Near-duplicate spacing needs a reference used at least ten times
  as often. Values declared as custom properties are protected. Inspect
  confidence, example selectors and the proposed fix before editing.

```text
design_library {action: "summary", section: "outliers"}
design_library {action: "summary", section: "components", name: "button"}
```

## Compare spacing across the site

A card with 20px of padding looks fine until you see it beside the other
cards, which all have 24px. **Differences** puts them beside each other. For
every kind of element, it shows the usual padding, margin or gap and every
place that does something else.

- **Drawn from the real HTML and CSS.** Each element is a saved copy, not a
  picture. Switch it between **As it is** and **Merged**. The spacing in
  question is tinted.
- **The rule behind it.** The line that makes the difference is marked, with
  what to change, such as "Remove padding: 20px from .price-card".
- **Open on the live page.** The running app opens with those elements outlined.
  Preview the merge there, then edit your CSS. The page tells you when your own
  code matches.

A difference can be deliberate. Elements with a size class of their own, such
as `btn--large`, are left out. When no value is common enough to be the usual
one, the versions are listed for you to pick from. The library compares pages in
a window 1280px wide, so spacing that differs only on phones is not covered.

```text
design_library {action: "summary", section: "differences"}
```

## Check component states

Opt into isolated renders on a crawl. For a shorter first pass, add
`start: ["/settings"], max_pages: 1` to inspect a single route. The
`family` filter on `states` selects results after rendering.

```text
design_library {action: "crawl", states: true}
design_library {action: "states", family: "button"}
```

The tool waits 300 seconds by default. Set `wait_seconds: 0` to return
immediately. If the crawl is still running, check `status` until it
finishes, then review `crawl.error` and `gaps`.

### How state checks run

State checks are opt-in. Pages load through the guarded, signed-out browser
and can reach your app. The captured examples then render in a disposable
browser with no network access.

| Before you start | |
|---|---|
| Time | One to three seconds a check, plus page loads. A 3-page sample app with 125 checks took 2 min 34 s on a lightly loaded 32-core machine and almost 6 minutes on a busy 12-core one. |
| Budget | 64 checks a component and 600 a crawl. Every variant's core states run first. |
| Previews | `no_shots: true` saves no new previews, and a crawl also deletes the stored ones. |
| Login | State checks load pages signed out. Add a development-only route with fake data for screens behind a login. |

See [budgets, timeouts and `no_shots`](https://github.com/standardbeagle/agnt/blob/main/docs/mcp-tools.md#budgets-timeouts-and-no_shots)
for the details.

In **Components → Matrix**, every cell says its result: the text contrast,
the finding, `Exempt` for an inactive control, or why there is no measurement.
The core checks cover rest, hover, keyboard focus, disabled states and forced
colors. An **isolated** result (`pure` in JSON) can still reveal a failure.
**Evidence** pairs base and state for each finding, with the CSS behind it. **Compare** crosses two
conditions on one example. **Transitions** shows what changed between
measured pairs, including normal against forced colors.

The page inventory can be complete while synthetic combinations remain
untested. The model multiplies real examples by modifier, interaction and
media choices after exclusions. Some combinations may never occur.
Removing a CSS condition can shrink the model while leaving the number of
checks unchanged. Expand the line that counts synthetic combinations not
tested to see which ones were left out and why.

### Findings catalogue

High findings flag possible accessibility failures. Review findings need
context. The `contract` field describes the evidence for each claim.

| Finding | Severity | What to investigate |
|---|---|---|
| `contrast` | High | Text passes at rest but falls below 4.50:1, or 3.00:1 for large text, in the checked state. |
| `no_visible_focus` | High | A Tab-reachable control shows no detected keyboard indicator. Check scripted or distant indicators. |
| `forced_colours` | High | A visible focus difference disappears in emulated forced colors. |
| `target_size` | Review | An interactive target is smaller than 24 CSS pixels on either axis. Check spacing and inline exceptions. |
| `disabled_looks_enabled` | Review | The disabled and enabled controls look alike in the measured styles and pixels. |
| `no_match` | Review | The rule was not tested in its context. Tested examples lack the same ancestor, sibling or container, so none of them matched the rule. It may be dead CSS or a missing example. First decide whether the selector should apply. |
| `rule_no_effect` | Review | Matching a rule produced no measured change across the tested pairs. |
| `declaration_no_effect` | Review | Removing a declaration produced no measured change. Check descendants and effects outside the preview. |
| `off_system` | Review | A state introduces a value close to a system token. |
| `not_in_model` | Review | An exhaustive model binding excludes a rule's conditions. Requires a model. |

Each finding cites the CSS your app serves. When the build adds a source map,
it also names the file and line to edit, relative to the project root. agnt
shows a line only when the served CSS, the map and the file on disk agree.
Otherwise it says why: no map, a stale or wrong map, or a missing or ambiguous
file. See [source locations](https://github.com/standardbeagle/agnt/blob/main/docs/mcp-tools.md#source-locations).

### Project defaults

In `.agnt.kdl`, enable rendering by default and declare only classes that
can never coexist. For example, a button might support just one size.

```kdl
design-library {
    render-states true
    exclusive "btn--sm" "btn--lg"
}
```

Review the file, run `agnt allow` and crawl again. An explicit `states`
boolean on a crawl overrides `render-states`. Each `exclusive` group needs
at least two distinct names. Groups cannot overlap. Matrix and
`exclusive_suggestions` offer candidates based on naming alone.

### Verify a fix

```text
design_library {action: "recheck", family: "button"}
design_library {action: "states", family: "button"}
```

To narrow verification, replace `family` with `finding` and a finding ID or
list of IDs. The completed `recheck` reports the requested checks and their
baselines. `verification.summary` says in one sentence what was resolved
and what is still open in the family. `open_findings_remaining` counts the
backlog across the selected families. A recheck can
resolve contrast, focus (normal and forced colors), target size, disabled
appearance and selector matches. Crawl again to review the other kinds.

## Export DESIGN.md

`design_library {action: "export"}` writes a project-root
[DESIGN.md](https://github.com/google-labs-code/design.md). YAML records
reusable tokens and component variants. The guidance explains single-use
variants, suspected drift and other omissions. A suggested scale needs
three repeated steps on a detected grid, with at least 85% of uses above
2px aligned to 4px. When a state graph is available, check the coverage
table and finding guidance. The appendix holds evidence IDs.

agnt protects a hand-written `DESIGN.md` unless you pass `overwrite: true`.

## Limits and retention

- A crawl's viewport is 1280×800. Query strings are dropped. Screens that need
  sign-in, a query parameter or an in-app action may be absent.
- After five seconds a changing page is read and marked as still changing.
  A recording holds up to 500 readings and 8 MB.
  Each page is limited to 15,000 elements, 80 component variants and
  1,000 links. A reading over 512 KB is refused.
- Check the partial-library banner and `gaps`. Failed and unvisited routes
  can retain earlier readings. A full crawl from `/` prunes unreachable
  routes when the inventory allows it.
- The git-ignored `.agnt/design-library/` directory can contain page titles,
  paths, selectors, labels, declarations and screenshots. A crawl
  with `no_shots: true` removes stored screenshots and saves no new ones.
  Recorded libraries, in `saved/`, hold no titles, page text or screenshots.
