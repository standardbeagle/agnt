# UI inventory (Pro: `whole_site`)

Date: 2026-12-14. Ships after v0.17.0.

## Goals

A developer starts an inventory, walks their app through the proxy, and stops. agnt writes a catalogue: every font as it rendered, every button, link, input, heading, surface and icon style, every colour, radius, shadow and spacing value, each linked to the pages and components that use it. A second inventory after a clean-up is compared with the first.

Not goals: redesigning the app, fetching pages nobody opened, or reading the source tree.

**It runs only when asked.** Nothing is measured until the developer presses Start in the panel (Tools, UI inventory) or asks their AI, which calls the `inventory` tool. Findings are never an incident and never typed to the AI: the developer sends them, or the AI asks.

## Flow

1. Start: `PROXY INVENTORY-START` (tool) or an `inventory_request` frame (panel). The proxy holds one recording and pushes `inventory_state` to its trusted browsers.
2. `inventory.js` (content frame) measures the page and sends `inventory_capture`.
3. Stop: the daemon takes the recording, analyses it (`internal/uiinventory`) and writes `.agnt/inventory/<name>/`. Both surfaces use this one path.
4. The catalogue opens at `/__agnt/inventory/<name>/` on the proxy, or from disk.

## When a page is captured

After load settles and `document.fonts` is ready (3 s at most); when the route changes; when the viewport width changes; and 800 ms after the DOM stops changing, or 3 s after it started if it never stops. At most 10 captures per page view. An identical capture is not sent twice. The History API is not patched: a route change is noticed by the DOM change it causes, by `popstate`/`hashchange`, or by a resize.

## Data model

`Inventory` holds:

- `pages`: URL template (`/products/:id`), captures, viewport widths, what could not be seen there.
- `variants`: kind + state + a fixed list of computed properties. Same kind, state and values = one variant. Each has a count, pages, components and samples (selector, component, source, a masked picture of its box tree).
- `fonts`: rendered family, size, weight, line height, and the declared family when the two differ.
- `tokens`: colours by role, radii, shadows, spacing.
- `near`: pairs of variants that almost match, with the exact difference.
- `findings`, `limits`, `cost`.

Counts are the most instances seen at once on a page template at one width bucket (100 px), summed over templates. Re-capturing a page does not inflate them.

| Kind | What it is |
|---|---|
| button | `<button>`, `role=button`, submit/reset/button inputs, and links drawn as buttons (a background or a border on all sides, and horizontal padding of 6 px or more) |
| link | any other `a[href]` |
| input | text-like inputs, textarea, select, checkbox, radio, range and so on; the type group is part of the variant |
| heading | `h1`-`h6`, `role=heading`; the level is part of the variant |
| surface | a box at least 80x40 with children that has a shadow, a full border, or a background with a radius |
| icon | `<svg>`, and `<img>` up to 48 px |

### Near-duplicates

Two variants of one kind and state, differing in 1 to 3 properties, each within: colour CIE76 distance 5 (alpha 0.05), length 2 px (font size 1 px), weight 100. Any other difference (family, transform, gradient) is not "near". A pair whose instances are the same element at different widths is marked responsive and not reported as a duplicate. At most 200 pairs are kept; the rest are counted.

## What cannot be measured, and what is said instead

- **Rendered font.** The browser has no API for it. agnt measures text width in a canvas with each family of the declared list against two generic baselines; the first family that changes the width is the rendered one. It sees Latin text only, it does not see per-character fallback, and an operating-system alias (Linux answering `Arial` with Liberation Sans) reads as the name that was asked for. Without a canvas the font is "unknown".
- **Hover, focus, active.** Measured only when the element happens to be in that state during a capture. Otherwise the page's readable stylesheets are searched for such rules matching a sample, and shown as "declared, not measured". Rules from other origins cannot be read and are counted.
- **Closed shadow roots and cross-origin iframes** are not visible. Frames are counted. Closed roots cannot be detected, so the catalogue says they would be missing.
- **Canvas and WebGL interfaces** have no elements to measure. Canvases are counted.
- **Pages and widths nobody visited.** Nothing is fetched or resized by agnt.
- **Component names.** Reused from what agnt already reads: React through `react-component.js`, which the style editor uses too, Vue 2's `__vue__`, plus custom-element tag names. Minified names (1 or 2 characters) are "unknown". Source files only where React's `_debugSource` gives one (React 18 and earlier, development build). Vue 3, Svelte and React 19 source locations use undocumented fields and are left out.

## Privacy

Field values are never read. Button labels keep 24 characters with digits, addresses and long tokens masked; every other text is replaced by its shape. Selectors are built from ids, test ids and positions, never from label text. URLs are kept as templates plus one example path without its query; an example with an opaque token segment is dropped. Captures do not enter the traffic log.

`.agnt/inventory/.gitignore` contains `*`. An inventory describes one machine's fonts and one moment, so it is not committed by default; remove the file to share it.

## Security

- Captures, requests and state frames are accepted from and sent to trusted control connections only (`controlCallerTrusted`). Catalogue pages are served to trusted HTTP callers only (`httpCallerTrusted`).
- Everything in a capture is page-authored, so hostile. Go validates kinds, property names (closed list), property values (a character allowlist, no `url(`, no `;{}<>\`) and lengths, then escapes every string with `html/template`. The catalogue never contains app markup: pictures are rebuilt from `span`s and validated declarations.
- The catalogue has no scripts. `Content-Security-Policy: default-src 'none'; style-src 'sha256-…'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` as a header and (less `frame-ancestors`) as a meta tag for the copy on disk. No inline style attributes.
- Names match `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`; catalogue files are looked up in a rendered set, never joined from the URL.
- "Show on the page" links in the served catalogue go to a proxy route that redirects to the stored same-origin path and asks the page to outline the element. The path is validated as a single-slash absolute path.

## Caps

Every cap is counted and shown as a limit in the catalogue, the tool and the panel.

| Cap | Value |
|---|---|
| elements per capture | 5000 |
| variants per capture | 400 |
| samples per variant per capture | 5 |
| picture | depth 4, 12 boxes |
| captures per page view | 10 |
| captures per inventory | 500 |
| one capture | 256 KB |
| all captures | 8 MB |
| samples kept per variant | 40 |
| components per inventory | 500, the most used; the rest are "others" |
| page and component files of one catalogue | 32 MB together |
| near-duplicate pairs | 200 |

## Cost

Work is cut into 12 ms slices with a yield between them. Each capture reports total milliseconds, slices and the longest slice; the catalogue shows them per page.

## Done when

1. On a synthetic app of four pages with known answers, a real Chrome gives exactly: the planted number of rendered fonts, button, input and heading variants, one near-duplicate pair with its exact difference, one font fallback on the one page that has it, and every variant's pages and components.
2. A second capture of a changed app compares with the right before and after counts.
3. No capture causes a long task over 50 ms on a 2000-element page.
4. An untrusted connection can neither start, stop, capture, nor read the state; an untrusted HTTP caller gets no catalogue. Each test fails when its control is removed.
5. The catalogue holds no script, no page markup and no field value planted in the app.
6. Without a Pro licence, starting from the panel or the tool refuses, naming `whole_site`.

## Surfaces

- **Panel:** Tools, UI inventory: name, Start, live count, Stop, result summary, Open catalogue, Send findings to my AI (fills the composer; the developer presses Send), past inventories.
- **MCP `inventory`:** `start`, `status` (Pro); `stop`, `show`, `compare`, `list` (free: ending a recording and reading what was saved never need a licence). ID-scoped like `flow`; reads the project's own store.
- **Capability:** `whole_site`, as `flow`: it audits the whole application. `component_extract` gates extraction from a codebase, which this does not do.
