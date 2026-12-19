---
sidebar_position: 5
title: Design library
description: Inspect colours, typography, spacing and component states in your running app. Review likely drift and export reusable guidance to DESIGN.md.
---

# Design library

A button might use the right brand colour at rest and become hard to read
on hover. The design library shows the styles Chrome observed, where the app
uses them and how they change under interaction. It can also write a
`DESIGN.md` for your AI assistant.

## Build the library

Run the app behind an agnt proxy. Install Chrome or Chromium on the daemon
host. Use `agnt license status` to check your Pro licence for component
extraction and whole-site crawling.

Use a development app with disposable data. Chrome starts signed out in a
fresh profile. The crawler skips links that look state-changing and guards
page loads. Same-origin GET handlers and WebSockets can still change server
data. For login-only screens, use a local fixture with the relevant UI.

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

## Read the inventory

- **Observed values** include colours by role, text styles, spacing, radii
  and shadows. Where possible the library uses your CSS variable names.
- **Components** group similar structures into families. Each variant has
  a distinct base appearance. Check the example selectors, computed styles
  and available previews. A crawl saves previews of up to **16 new variants
  per page and 160 overall**. It samples hover and focus on up to 24
  controls per page.
- **Off-system values** flag likely drift. A reference usually needs at
  least three uses and three times the candidate's frequency. Colour
  comparisons require the same role and a CIEDE2000 distance of at most
  2.0. Near-duplicate spacing needs a reference used at least ten times
  as often. Values declared as custom properties are protected. Inspect
  confidence, example selectors and the proposed fix before editing.

```text
design_library {action: "summary", section: "outliers"}
design_library {action: "summary", section: "components", name: "button"}
```

## Check component states

Opt into isolated renders on a crawl. For a shorter first pass, add
`start: ["/settings"], max_pages: 1` to inspect a single route. The
`family` filter on `states` selects results after rendering.

```text
design_library {action: "crawl", states: true, wait_seconds: 600, timeout_seconds: 900}
design_library {action: "states", family: "button"}
```

The default wait and timeout are each 300 seconds. Set `wait_seconds: 0`
to return immediately. If the crawl is running, check `status` until it
finishes and review `crawl.error` and `gaps`. The network is sealed during
state changes. Each family gets up to 64 renders, with 600 across the crawl.

In **Components → Matrix**, look first at real variants and applicable core
checks. These cover rest, hover, keyboard focus, disabled states and forced
colours. An **isolated** result (`pure` in JSON) can reveal a failure.
**Evidence** shows measurements and matched CSS. **Compare** crosses two
conditions on one example. **Transitions** shows what changed between
measured pairs.

The page inventory can be complete while synthetic combinations remain
untested. The model multiplies real examples by modifier, interaction and
media choices after exclusions. Some combinations may never occur.
Removing a CSS condition can shrink the model while leaving the number of
checks unchanged. Read the omission categories and expand **How we counted**
to inspect unplanned pairs with forced colours.

### Findings catalogue

High findings flag possible accessibility failures. Review findings need
context. The `contract` field describes the evidence for each claim.

| Finding | Severity | What to investigate |
|---|---|---|
| `contrast` | High | Text passes at rest but falls below 4.5:1, or 3:1 for large text, in the checked state. |
| `no_visible_focus` | High | A Tab-reachable control shows no detected keyboard indicator. Check scripted or distant indicators. |
| `forced_colours` | High | A visible focus difference disappears in emulated forced colours. |
| `target_size` | Review | An interactive target is smaller than 24 CSS pixels on either axis. Check spacing and inline exceptions. |
| `disabled_looks_enabled` | Review | The disabled and enabled controls look alike in the measured styles and pixels. |
| `no_match` | Review | Tested examples lack the same ancestor, sibling or container. Check context counts and untested examples. |
| `rule_no_effect` | Review | Matching a rule produced no measured change across the tested pairs. |
| `declaration_no_effect` | Review | Removing a declaration produced no measured change. Check descendants and effects outside the preview. |
| `off_system` | Review | A state introduces a value close to a system token. |
| `not_in_model` | Review | An exhaustive model binding excludes a rule's conditions. Requires a model. |

Citations refer to served CSS. For bundled styles, trace the selector or
declaration back to the source yourself. agnt does not resolve source maps.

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
baselines. Read `states` for the family backlog. A previous resolution in
`not_rechecked` stays separate from open work. Only contrast, focus
visibility, target size and selector matches have positive resolution
tests. Review other kinds manually and repeat the crawl for a new inventory.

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

- The viewport is 1280×800. Query strings are dropped. Screens that need
  sign-in, a query parameter or an in-app action may be absent.
- After five seconds a changing page is read and marked as still changing.
  Each page is limited to 15,000 elements, 80 component variants and
  1,000 links. A reading over 512 KB is refused.
- Check the partial-library banner and `gaps`. Failed and unvisited routes
  can retain earlier readings. A full crawl from `/` prunes unreachable
  routes when the inventory allows it.
- The git-ignored `.agnt/design-library/` directory can contain page titles,
  paths, selectors, labels, declarations and screenshots. The store holds
  up to 400 PNGs of at most 512 KB each and 48 MB total. A crawl with
  `no_shots: true` removes stored screenshots and saves no new ones.
  Pixel checks still run. A recheck with this option saves no new images.
