---
sidebar_position: 14
---

import ModeVideo from '@site/src/components/ModeVideo';

# Floating Indicator

A draggable on-page widget injected by the proxy. It shows connection status, hosts a text input for the developer to message the AI agent, and is the launch point for screenshot capture, element selection, and the sketch / design / responsive modes.

The indicator is **visible by default** and remembers its position across reloads.

<ModeVideo src="/img/indicator.webm" poster="/img/indicator-poster.webp" label="The floating indicator with its message panel open — tabs for Overview/Errors/Network/Perf, a message box, and quick-action chips for Screenshot, Element, Sketch, Design, Inspect, Responsive, and Audit." />

## Layout

The panel opens as a **compact popover anchored to the indicator**: 440px wide, as tall as its content, on the side of the button with more room, and never over the button itself. Drag the header to detach it into a floating window; drop a window on a side edge to dock it as a drawer. The **Panel position** menu in the header switches between Popover, Dock left, Dock right and Float, and the choice persists.

The header is one row: **Message**, **Errors** and **Network** (with live badges), and **More** for Overview, Perf, Interact, History and Chaos. More shows the name of the overflow view that is open, and carries the chaos marker while failures are being injected.

Colours come from the shared theme tokens and follow their light/dark scheme at runtime (`devtool:theme-change`), so the bug, panel and chips re-theme in place.

The indicator button **keeps off page content**: from where you last dropped it, it slides along its edge (then along the bottom edge) to the nearest spot with no text, control or media under it, and returns home when home is clear. It re-checks after load, a drag, a resize, a scroll and a navigation. Automatic moves are never saved as its position.

## API

```javascript
window.__devtool.indicator.show()        // show the indicator
window.__devtool.indicator.hide()        // hide it
window.__devtool.indicator.toggle()      // toggle visibility
window.__devtool.indicator.togglePanel() // open/close the message panel
window.__devtool.indicator.destroy()     // remove it from the page entirely
```

## Messaging the Agent

The Message tab is composer-first: the message card holds the page it is about, the text, the attachment chips, and a bar with **Element**, **Screenshot**, **Sketch**, a **Tools** menu (Design, Design board, Inspect, Responsive, Audit, Refresh) and **Send** (Ctrl/Cmd+Enter). When the developer sends a message, the proxy logs a `panel_message` event that the agent receives — through the channel sink (channel mode), the PTY stdin injection (`agnt run`), or the proxy log (pull).

```json
proxylog {proxy_id: "dev", types: ["panel_message"]}
```

```javascript
{
  type: "panel_message",
  message: "the submit button does nothing on mobile",
  page: "http://localhost:3000/checkout",
  timestamp: 1699999999999
}
```

This is the human → agent back-channel that pairs with [`channel_reply`](/api/channel_reply) (agent → human).

### Attachment chips

Each attachment is a chip that says what it is: a thumbnail (the sketch or screenshot image, or the element's tag) beside its kind and a specific label — `div.card "Revenue"`, `Sketch · 3 shapes  “make this the hero”`, `Screenshot 640×360`. Hovering a chip outlines the element on the page; clicking an element chip scrolls it into view. The sent message keeps the same labels.

A sketch chip (`.__devtool-chip.__devtool-chip-sketch`) shows these parts:

- **Thumbnail** (`.__devtool-chip-thumb`): sketch.js's 224×144 thumbnail, shown at 84×54.
- **Caption** (`.__devtool-chip-label`): sketch.js's caption, for example `Paid, Pending, Invoiced · 3 boxes`. It is clamped to two lines, and the full caption is in the tooltip. An attachment without a caption falls back to its first written note.
- **Capture hint** (`.__devtool-chip-capture[data-state]`): `Adding the page…` while the page capture is pending. If the capture fails, it reads `Shapes only · no page image` and the tooltip gives the reason. It is hidden once the image includes the page. The hint follows the attachment's `captureState` and changes only when that value does.
- **Edit** (`.__devtool-chip-edit`): appears when the attachment is `editable` and has a `sketchId`. It closes the panel and calls `__devtool_sketch.edit(sketchId)`. Saving replaces the chip. If the drawing cannot be reopened, the panel opens again.

### One turn per request: receipt, steps, result

Each sent message becomes a turn in the thread. The bubble keeps the sentence, its attachments and the page it was sent from (agnt's own `__devtool_*` query markers removed). Under it:

**The receipt** is the kit's one activity stepper (`kit.stepper`, see [UI kit](./ui-kit.md)): **Sent · Received · Working · Verified**, plus one sentence for the current state. Every stage advances on an observed frame, never on a timer:

| Stage | Sentence | Observed from |
|---|---|---|
| Sending | Sending… | waiting for the proxy's `panel_ack` |
| Sent (Saved) | Saved for your AI | `panel_ack` `logged`: no terminal session is attached; the message is in the proxy log |
| Received | Your AI has it · in your AI session | `panel_ack` `delivered`: the `agnt run` session took it |
| Received | Your AI has it · read from the proxy log | `panel_read`: a `proxylog` read returned this message |
| Working | AI working · measuring .layout | an agent `proxy exec` or tool call reached this page after the message |
| Replied | AI replied | a `channel_reply` / toast arrived after it |
| Verified | Verified · diff 450 → 0 | the agent re-ran the same check on the page and it reports no problem any more (below) |
| Not sent | Not sent · reason | refused or rejected (error colour) |

No ack within 10s reads "Sending… · no confirmation from the proxy yet": the proxy may still have it, so it is never shown as not sent. A message that sits saved and unread for 8s gets one hint row, "No agent has read this yet", with the command to start one (`agnt run claude`) and a Copy button. The hint is advice only; the receipt does not move.

**The agent's steps** list each thing the agent did on the page, in words: `Opened /invoices/INV-1042`, `Measured .activity-wrap`, `Diagnosed the layout · 5 found`, `Reloaded the page`, `Editing app.css`. Raw code is never shown: navigation is named from the exec itself (the daemon's navigate helper defers `location.assign` in a `setTimeout`), everything else goes through the kit's verb table, and an exec that only schedules a timer is not listed. A step reads in the present tense until the page's answer reaches the agent (`exec_done`), then in the past tense, with its duration when it took 100ms or more. The newest four show; older ones fold behind `+N earlier steps`. Hovering or focusing a step that names an element rings it on the page (`kit.spotlight`, agent hue); clicking scrolls to it only if it is out of view.

**The result** comes back into the conversation when the agent runs the same code again (byte-identical) and both answers are small JSON objects. The card shows up to three changed values, problem counts first (`diff 450 → 0`, `total 2,100 → 1,650`). It says **Verified on the page** only when a problem key (`count`, `issues`, `errors`, `failures`, `diff`, `delta`, `violations`, `overflow`, …) went from non-zero to zero, or a pass key (`ok`, `pass`, `match`, `fixed`, `valid`) turned true, and the new answer has no problem left: every problem count is zero, no pass key is false, and none of the first answer's counts or pass keys is missing. Longer names count when one of their words is a problem word (`overflowCount`, `totalIssues`, `brokenImages`). It says "Re-checked · still failing" only when the new answer holds a problem count above zero or a pass key that is false. If the counts that changed only went down, the card adds "Better than before", and it names the problems left (`Left to fix: errors 2`). It says "Re-checked · no change" when both answers are the same. When the answer changed under other names it says "Re-checked · could not compare". A later run of the same check replaces the result until it is verified. A truncated, thrown or non-JSON answer is never compared. On Verified the panel publishes `check.verified` on the activity bus (ref = the message's client id) and rings the checked element green on the page. **Show on page** rings it again; if it is gone it says "Not on this page now".

Agent replies are left-aligned bubbles with an agent-hue edge. **Clear panel history** is a hover-only icon at the top of the thread; it clears only this browser's view (delivered messages stay with the agent) and offers Undo.

### The indicator and its activity capsule

The indicator is a 40px glass button (the kit's floating material with the dual-ring host contrast shield), an indigo mark and one connection dot. It does not glow when nothing is happening; an agent-hue halo breathes only while the agent session is busy.

While the panel is closed, the newest request's receipt grows out of the button as one glass capsule: `Your AI has it · read from the proxy log`, `AI working · inspecting main`, then `Verified · overflow 3 → 0` with a success ring. The button is the capsule's cap, so the corner holds one object. Clicking the capsule opens the panel on the conversation. `window.__devtool_indicator.footprint()` returns the viewport rect of the button plus capsule, for any surface that needs to keep clear of that corner (pass it to `kit.layout.placeNear` as `avoid`).

### Incidents: badge and Errors-tab section

The panel reads the incident cards through `window.__devtool_agentloop`'s public API only: `incidents()`, `onChange(fn)`, and the `devtool:incidents` and `devtool:incident-open` events.

An incident counts as **open** when the page has not verified it fixed, has not seen the page report it to the user, and it is not an expected failure (one that chaos injected and the page reported). These are the badge colours:

| Badge (`#__devtool-incident-badge`) | Shows |
|---|---|
| hidden | no open incidents |
| `data-tone="danger"` | at least one open incident the agent has not read |
| `data-tone="chaos"` | every unread open incident is an injected failure the page swallowed |
| `data-tone="agent"` | the agent has read every open incident |

The badge sits at the top right of the button. Its count (`data-count`, shown as `9+` above nine) is a filter of `incidents()`, so it never exceeds what that call returns.

The Errors tab opens with an **Incidents** section (`#__devtool-incidents`), listed newest first. Each item (`.__devtool-incident[data-fp][data-state][data-tone]`) shows:
- the state (`.__devtool-incident-state`): Open, Your AI has it, Swallowed, Verified fixed, Reported to the user, or Expected · injected
- the headline (`.__devtool-incident-title`)
- the detail
- the card's own kit stepper stage (`flow: 'incident'`, compact)
- the last-seen time (`time.__devtool-incident-time`)

The section re-renders on every change. Clicking an item, or pressing Enter on it, selects it (`data-selected`) and rings the item's element with the kit spotlight. The element is the incident's `selector` when it has one; otherwise it is a form or link on the page whose `action` or `href` ends in the incident's path. If neither exists, `.__devtool-incident-ring` says that nothing on the page targets the path. The card's **Open in Errors** button opens the panel on the Errors tab with that item selected and focused.

### Composer

The composer well shows the page the message is about (`This page /invoices/INV-1042`), the draft (15px/22px, growing from one line to 160px), the attachment chips and the bar. **Send** reads as unavailable (`aria-disabled`) while there is nothing to send; Ctrl/Cmd+Enter sends. On send the sentence lifts from the composer into its bubble and the Send arrow nudges; under `prefers-reduced-motion` the bubble only fades in.

When an element is attached and the anchored popover would cover it, the popover moves to the nearest side that keeps the element (and the button) visible, using `kit.layout.place`. It is placed on open, on a layout change and when an attachment is added, never while typing. When no side clears it the popover stays put and carries `data-covers-target`; it never docks or resizes the page on its own.

### Server frames

| Frame | Sent when | Fields |
|---|---|---|
| `panel_ack` | the proxy routed a panel message | `client_id`, `status` (`delivered` / `logged` / `failed`), `error` |
| `panel_read` | a `PROXYLOG QUERY` returned panel messages | `client_ids` (up to 50) |
| `exec_done` | the agent received the page's answer to one of its execs | `id`, `ok`, `ms`, `size`, `result` (first 2KB), `truncated`, `error` (first line) |

All three go to trusted connections only. `panel_message` log entries carry the panel's `client_id`.

## Quick Actions

From the indicator the developer can:

- **Capture a screenshot** of the page (or a selected element)
- **Select an element** to attach to a message (feeds `getLastClickContext`)
- **Open sketch mode** — see [Sketch Mode](/api/frontend/sketch-mode)
- **Open design mode** — see [Design Mode](/api/frontend/design-mode)
- **Open responsive mode** — see [Responsive Mode](/api/frontend/responsive-mode)

## Connection Status

The indicator reflects the proxy WebSocket connection state, so the developer can see at a glance whether diagnostics are live. Programmatically:

```javascript
window.__devtool.isConnected()  // true when the metrics socket is up
```

## See Also

- [Sketch Mode](/api/frontend/sketch-mode) — wireframing overlay
- [Design Mode](/api/frontend/design-mode) — AI UI iteration
- [channel_reply](/api/channel_reply) — agent's reply path to the overlay
