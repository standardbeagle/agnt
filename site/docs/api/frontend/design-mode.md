---
sidebar_position: 16
---

import ModeVideo from '@site/src/components/ModeVideo';
import DemoVideo from '@site/src/components/DemoVideo';

# Design Mode

AI-assisted UI iteration on an existing element. The developer picks an element on the live page; the agent generates several design alternatives; the developer navigates them and refines via chat. Where [Sketch Mode](/api/frontend/sketch-mode) draws from scratch, design mode reworks what's already there.

<ModeVideo src="/img/design-mode.webm" poster="/img/design-mode-poster.webp" label="Design mode active — a prompt at the bottom reads Click an element to start design iteration, ESC to cancel." />

<DemoVideo src="/video/component-designs.webm" poster="/img/component-designs-poster.webp" label="One click each on a stat card, a price card and a list gives a set of designs in place; the AI adds two more to the list, and the shipped one is verified as Matches preview." />

*Several designs from one click: [Click anything. Pick a favorite.](/demos/component-designs).*

<DemoVideo src="/video/design-defaults.webm" poster="/img/design-defaults-poster.webp" label="Design mode refuses a purple-gradient option off the page scheme, flags an option that overflows its slot, and verifies the shipped one as Matches preview." />

*Refusal, fit guard and verified ship: [It refused the purple](/demos/design-defaults).*

<DemoVideo src="/video/design-steer.webm" poster="/img/design-steer-poster.webp" label="Two typed prompts steer a features section to an editorial layout; the shipped section is verified against its preview." />

*Prompt-steered iteration: [Say it. See it. Ship it.](/demos/design-steer).*

## API

```javascript
window.__devtool.design.start()             // enter design mode
window.__devtool.design.stop()              // exit
window.__devtool.design.selectElement()     // pick the element to iterate on
window.__devtool.design.next()              // next alternative
window.__devtool.design.previous()          // previous alternative
window.__devtool.design.addAlternative(d)   // add an agent-generated alternative
window.__devtool.design.applyAlternative(i) // select alternative i for preview (navigation only)
window.__devtool.design.chat(message)       // refine via natural-language chat
window.__devtool.design.getState()          // read current element + alternatives + index
window.__devtool.design.ship()              // ask the agent to make the current option the source
window.__devtool.design.setMode(m)          // preview mode: 'inplace' | 'side' | 'overlay'
window.__devtool.design.addAlternatives(a)  // batch add [{html, note, style}]
```

## Workflow

1. **Select** — `design.start()` then `design.selectElement()`; the developer hovers and clicks the element to redesign.
2. **Context to agent** — selecting emits a `design_state` event with the element's markup, computed styles, and surrounding context.
3. **Generate** — the agent produces 3–5 alternatives and feeds them back with `design.addAlternative()`. A request for more is a `design_request` event.
4. **Navigate** — `design.next()` / `design.previous()` step through the alternatives, swapped into the real slot (and put back if the framework re-renders it). Shipping the winner is a request: the agent edits the source, and design mode compares the re-rendered element with the preview (see *Ship this, then verified*).
5. **Refine** — `design.chat("make the CTA larger and use the brand green")` emits a `design_chat` event; the agent revises.

## The design panel

Selecting an element opens a panel built from the shared UI kit
(`ui-kit.js`). Its colours are live `var(--agnt-*)` tokens, so it follows the
host page's light or dark scheme; its type is agnt's own ramp, never the
page's font. The header is the kit mode shell: drag grip, `Design`, the
**In place / Compare / Side / Overlay** segmented control, **Ship this** as
the primary action (`Mod+Enter`), and `×`.

- **The element is marked on the page.** A ring sits 4px outside the slot
  with a tag reading `Revenue · Value first · 2 of 4` (or `Original` while
  you hold `O`). Instant options draw it dashed, a flagged option draws it
  amber, and it dims after a moment so it doesn't compete with the content.
  The ring lives in agnt's shadow root, never in the page DOM.
- **Options animate.** Stepping slides the new option 6px in the direction
  of travel and fades it in (180ms), and the slot eases between the old and
  new heights. Reduced motion gets a short opacity fade. Holding `O` to peek
  is instant. Motion uses the Web Animations API, so the page's inline
  styles are never touched.
- **Instant options are different decisions.** A stat card (label, number,
  change line) gets up to three: *Value first* (how much), *Change first*
  (which way, the change as a pill) and *Compact row* (for scanning). Each
  keeps the card's own label, value and change, period included, verbatim.
  An option with the same order as the original is dropped. Other elements
  get *Compact*, *Spacious*, *Emphasis* and *Elevated* restyles.
- **Fit guard.** Each option is measured in the real slot right after it is
  swapped in. Overflow, a line that wraps onto 3+ lines, a column squeezed
  under 48px, or a height change over 25% flags it: a *Tight fit* chip, an
  amber dot and ring, and a card listing the measured issues with **Ask
  agent to fix the fit** (a `design_chat` with `intent: "fit"` and
  `constraints.fitIssues`). A flagged option is never silently accepted.
- **Meaning guard.** An option that drops the label, the change or its
  comparison period, or rewrites the period (`vs last week → this week`), is
  flagged *Meaning changed* with each difference named, and **Ask your AI to
  keep the meaning** sends them as `constraints.contentChanges`. The period
  check stands down when your latest message talks about the period. Ship on
  a flagged option needs a second, explicit **Ship anyway**.
- **Compare** keeps the option in the real slot and lays the original over
  it, clipped at a divider (`role="slider"`). Drag it, or use `[` / `]` to
  move it 10%; it snaps to 0, 50 and 100. Holding `O` flips to the original.
- **Side and Overlay** render inside a copy of the element's wrapper chain
  at the slot's real width with the page's stylesheets. Side stacks
  *Original* and the option, labelled `real width` or `shown at N%` when it
  has to scale.
- **Scheme guard**: an agent option using a colour or font the page doesn't
  is refused; an inline card lists each off-scheme value next to the nearest
  page colour and its token name (click to copy). It folds once on-scheme
  options arrive.
- **Docking.** The panel docks against occupied space: it never covers the
  element, its row or sibling cards, and prefers spots that cover no nearby
  section. When every spot would cover content it collapses to its header.
  Drag the grip to pin it (kept per page); double-click the grip to unpin.

### Status and delivery

The status line is a whole sentence that wraps, never truncated. It reports
what actually happened, from the proxy's `panel_ack` for each message:
`request sent to your AI`, then `your AI has it` (delivered),
`saved in agnt’s proxy log; no AI session is attached` (logged) or
`Not sent · …` (failed or refused). It shows `AI working` only when the
agent visibly acts (a proxy exec or tool event), with elapsed time, and a
**Resend** after 60s. New agent options are tied to the prompt that asked
for them (`for “tighter”`); they auto-select unless you are stepping through
options, in which case a **View** action waits.

### Ship this, then verified

**Ship this** sends a `design_chat` with `intent: "ship"` whose
`current_html` is the exact element as previewed. It is a request, not a
result. A receipt (the kit stepper, `check` flow) advances only on observed
events: *sending* → *sent* (proxy ack) → *working* (the agent edits a file)
→ *verified*.

Verification compares the live element with the preview's measured
signature (text, type, structure, size):

- If the dev server re-renders the element in place, the panel compares as
  soon as it changes.
- If the page reloads, the request survives in `sessionStorage` (up to 3
  loads / 30 minutes). A result card next to the element reports **Matches
  preview** (the element flashes green, `check.verified` is published) or
  **Reloaded · differs from the preview** with each difference and **Ask
  agent to match** (`intent: "match"`). If the element can't be found it
  says so, with **Reselect**.

### Keyboard

When focus is not in a text field: `←` / `→` step, `1`–`9` jump, hold `O`
for the original, `[` / `]` move the compare divider, `M` cycles preview
modes, `/` focuses the composer, `Mod+Enter` ships, `Esc` closes.

Stable hooks for scripts: `input[placeholder="Describe changes…"]`,
`button[aria-label="Previous alternative"]`, `button[aria-label="Next alternative"]`,
`button[aria-label="Ship this option"]`, `button[aria-label="Close design panel"]`,
the mode buttons `In place`, `Compare with original`, `Side-by-side` and
`Overlay`, and `[data-devtool-design-swap]`, which is the in-place clone.

## Events

| Event | Emitted when | Payload |
|-------|--------------|---------|
| `design_state` | An element is selected for iteration | element markup, computed styles, context, **slot geometry, same-signature exemplars, whole-page thumbnail** |
| `design_request` | A request for new alternatives | current element + constraints (`preserve` / `vary` / `steer`), slot, exemplars |
| `design_chat` | A chat refinement message, a fix request or Ship | message + `intent` (`fit`, `ship`, `match`, or none for a refinement) + current element + slot + constraints (incl. `fitIssues`, `contentChanges`) |

The generation contract rides in `constraints`: `preserve` lists the scheme
axes that stay fixed (palette, typography, spacing, radius), `vary` lists the
axes alternatives should explore (`layout`, `hierarchy`, `density`,
`affordance`), and `steer` is the user's latest message — highest precedence.
`slot` is the parent container's box and layout mode, so alternatives fit the
space they must render into. `exemplars` are truncated `outerHTML` snippets
of same-signature components elsewhere on the page, anchoring variation in
the site's own component grammar. The whole-page thumbnail
(`page_thumb_path`, a saved JPEG) gives page-level continuity context beyond
the element-region screenshot.

Read them from the proxy log:

```json
proxylog {proxy_id: "dev", types: ["design_state", "design_request", "design_chat"]}
```

## Inspecting State

```javascript
const s = window.__devtool.design.getState()
// { isActive, hasSelection, selector, currentIndex, alternativesCount,
//   instantCount, agentCount,
//   currentName, target, previewMode, status, refused, accent,
//   fitIssues, contentChanges, shipStage, pinned }
```

`alternativesCount` is every option in the list, the original and agnt's built-in instant variants included. `instantCount` counts the built-ins and `agentCount` the options an agent generated. A `design_request` carries the same split (`instant_count`, `agent_count`), and the agent's message reads "0 from an agent, 4 instant (agnt built-in), plus the original" rather than claiming five existing alternatives. The panel's option counter names the split in its tooltip and accessible label.

## See Also

- [Sketch Mode](/api/frontend/sketch-mode) — wireframe a new layout from scratch
- [Floating Indicator](/api/frontend/indicator) — where design mode is launched
- [Element Inspection](/api/frontend/element-inspection) — the primitives design mode builds on
