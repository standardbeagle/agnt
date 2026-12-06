---
sidebar_position: 16
---

# UI kit, activity bus and spotlight

All of agnt's injected surfaces (the panel, sketch, design, responsive, the
incident cards and toasts) are built from one kit, so they look and behave like
one product. The kit lives in `ui-kit.js` and loads right after
`ui-tokens.js` and `shadow-root.js`, before any surface. It ships in the chrome
shell and in every content frame.

| Global | What it is |
|---|---|
| `window.__devtoolTokens` | Design tokens: colour roles, type ramp, spacing, motion, material, z ladder. See [Theming and Toasts](./theming-and-toasts.md). |
| `window.__devtoolKit` | Primitives, layout contract, spotlight. |
| `window.__devtool_activity` | The agent activity bus. |

Everything is vanilla DOM. Primitives are styled by one stylesheet
(`kit.css()`), which the kit adopts into agnt's shadow root when it loads. A
module that mounts somewhere else calls `kit.adopt(root)` once for that root.
All colours are `var(--agnt-*)` references, so the kit follows the host page's
light or dark scheme live. All transitions use the motion tokens, so
`prefers-reduced-motion` turns motion off.

## Rules every surface follows

- **Type.** Use the token ramp (`tokens.typeCss(role)`), never a raw size.
  12px is the floor and is only for `micro` and `caption`. Controls are 13px,
  body text is 14px. Every number uses tabular figures.
- **Material.** Anything that floats over the host uses
  `tokens.material('floating')`: glass, plus the dual-ring host contrast
  shield, plus elevation 3. Menus and inputs inside it use `raised`. Code and
  nested content use `inset`. Nothing else gets a shadow.
- **Colour roles.** `primary`/`accent` (indigo) is agnt chrome and the user's
  own action. `agent` (cyan) is what the agent is doing. `info` is neutral
  information, `warning` is a cause, `danger`/`error` is breakage, `success`
  is verified, and `chaos` (fuchsia) is injected failure only. Use `<tone>` for
  marks, `<tone>Fg` for text, and `<tone>Bg`/`<tone>Border` for tints. Only one
  filled primary button per decision.
- **Motion.** `fast` (120ms) for hover and press, `base` (180ms) for popovers,
  chips and toasts, `slow` (240ms) for panels and entering a mode,
  `deliberate` (360ms) for the verified check. Drags, drawing and live
  measurements never animate. Measured numbers are never tweened.
- **Layers.** Use only `tokens.z`: `highlight < overlay < annotation < panel <
  toast < critical`.
- **Truth.** Agent state comes only from the activity bus or from your own
  observation. Never advance a receipt on a timer.

## Primitives

```js
const kit = window.__devtoolKit;
```

### `kit.button(opts) → HTMLButtonElement`

```js
kit.button({ label: 'Send to AI', variant: 'primary', kbd: 'Mod+Enter', onClick })
kit.button({ icon: 'x', iconOnly: true, label: 'Close', variant: 'ghost', size: 'sm' })
```

| Option | Values |
|---|---|
| `variant` | `'primary'` (primarySolid under onPrimary, AA in both schemes), `'secondary'` (default), `'ghost'`, `'danger'` |
| `size` | `'sm'` 24px, default 28px, `'lg'` 32px; at least 44px on coarse pointers |
| `icon`, `iconSize` | a kit icon name, 16px by default |
| `iconOnly` | `label` becomes `aria-label` and the tooltip |
| `kbd` | shortcut hint (`'Mod+Enter'`), drawn as kbd chips and set as `aria-keyshortcuts` |
| `pressed` | sets `aria-pressed`. A ghost button that is pressed shows the neutral selected fill, not indigo. |
| `title`, `disabled`, `type`, `onClick` | as named |

The label is in `.agnt-btn-label`. A `kbd` hint adds text to the button, so
leave it off a button whose exact text is a selector contract (for example the
panel's `Send`).

### `kit.chip(opts | label) → HTMLSpanElement`

`{ label, tone, icon, mono, title, onRemove(chipEl) }`. `tone` is one of
`accent success warning danger info agent chaos`.

### `kit.icon(name, size = 16) → SVGElement`, `kit.iconSvg(name, size) → string`, `kit.icons() → string[]`

These all use one outline family: a 24px grid, 1.75 stroke, round caps and
joins, and `currentColor`. Use 16px in controls and 20px in docks. The names
are `x check chevronDown chevronRight arrowRight plus minus more grip
pointer target pen square circle arrow type eraser undo redo trash camera send
paperclip palette devices ruler agent eye alert alertCircle info checkCircle
refresh play stop copy message bolt layers keyboard`.

### `kit.kbd(combo) → HTMLSpanElement`, `kit.keyLabels(combo) → string[]`, `kit.isMac()`

`kit.kbd('Mod+Enter')` renders `⌘ ↵` on macOS and `Ctrl Enter` elsewhere.
The recognised keys are `Mod Shift Alt Ctrl Enter Escape/Esc Arrow* Backspace
Delete Tab Space`.

### `kit.statusRow(opts) → { el, update(partial) }`

`{ tone, icon, text, detail, action: { label, onClick, variant, icon } }`. One
whole sentence and an optional action. The sentence wraps and is never
truncated, so the verb always shows. Only the detail line is clamped, to two
lines.

### `kit.stepper(opts) → controller`

This is the one activity stepper (receipt) for every agent loop. It replaces
the per-surface receipt variants.

```js
const r = kit.stepper({ flow: 'message', stage: 'sending' });  // flow: message | incident | check
panel.appendChild(r.el);
r.follow(clientId);          // advance from the activity bus
// or drive it yourself from your own observations:
r.set('working', 'checking overflow at 375px');
r.verify({ measure: '582px → 0px', detail: 'No horizontal overflow at 375px' });
```

The rail shows four stages: **Sent · Received · Working · Replied** (the
message flow) or **… · Verified** (the incident and check flows). Under the
rail is one sentence with the current state (`AI working · measuring
.layout`). There are also three side states. **Saved** means a logged ack: no
live agent took the message, and it is saved for your agent. **Held** means
forwarding is paused. **Failed** means not sent. `compact: true` shows only the
current sentence (use it beside the bug or in a bar).

| Method | |
|---|---|
| `set(stage, detail)` | Stages: `sending sent saved held received working replied verified failed`. Moves forward only. `failed` always wins. Setting the same stage again updates the detail. Returns whether anything changed. |
| `verify({ measure, detail, observed })` | Shows the verified stage, draws a check stroke, and shows `measure` as a tabular `display` line. Call it only after a fresh measurement on the page has passed. By default every earlier step reads as done (back-compatible). `observed: true` keeps the steps this stepper never actually reached hollow (`data-state="pending"` plus `data-unobserved`); an array such as `['sent', 'received']` names the observed steps explicitly. This keeps a fix that lands before the agent read the incident truthful. |
| `follow(ref)` | Subscribes to the bus. `message.ack` for this ref moves to sent, saved or failed. `message.read` naming this ref moves to received. `incident.sent` moves to sent or held. `incident.pulled` moves to received. `check.verified` or `incident.verified` moves to verified (the event's `observed` field is passed on to `verify()`). `check.failed` moves to "working · still failing". An agent action (`agent.exec`, or an `agent.tool` call) moves to working, but only on the newest open receipt, and only after its ack. `agent.reply` moves a message to replied. |
| `stage()`, `destroy()` | |

The element carries `data-stage` and `data-flow`. Each rail step carries
`data-slot` and `data-state` (`done live current held bad verified pending`),
plus `data-unobserved` on a step that `verify({ observed })` left hollow.
Future stages are muted text, never disabled buttons.

### `kit.modeShell(opts) → controller`

This is the shared chrome for sketch, design and responsive docks and HUDs.

```js
const shell = kit.modeShell({
  mode: 'sketch', label: 'Sketch', icon: 'pen',
  primary: { label: 'Attach sketch', onClick: attach },
  onClose: (reason) => teardown(reason),          // 'escape' | 'button' | 'api'
  hint: [['Escape', 'Exit'], ['Mod+Enter', 'Attach']],
});
shell.tools.append(kit.button({ icon: 'pointer', iconOnly: true, label: 'Select', variant: 'ghost' }));
const more = shell.collapse();                    // narrow widths
```

- **Header row.** The row holds a drag grip, then the mode's name with its
  20px icon, then `shell.tools` (a roving-focus `role="toolbar"`), then the
  same right-hand cluster on every mode: the primary action
  (`[data-agnt-primary]`) and Close (`[data-agnt-close]`, "Exit Sketch").
- **Frame and hint.** The page gets the 2px inset accent frame
  `#__devtool-mode-frame[data-mode]`. The hint is a bottom-centre pill made
  of kbd chips. Pass `frame: false` to skip the frame.
- **Escape.** Escape goes through `__devtoolOverlayStack`. Popovers pushed
  after the shell close first, and the next Escape closes the mode.
- **Mod+Enter.** This runs the primary action, except when focus is in an
  input on the host page.
- **Focus.** The shell remembers the element that had focus before it opened.
  It moves focus to `autofocus`, else the first tool, else the primary
  action. On close it gives focus back.
- **Placement.** The dock sits below the host's fixed or sticky top nav
  (`safeInsets`).
- **Events.** Opening and closing fire `devtool:mode` on `document` with
  `{ mode, open, reason }`, so the bug and other surfaces can step back.

The controller is `{ el, tools, actions, primaryButton, closeButton, frame,
hintEl, setHint(items | string | null), setPrimary({ label, disabled }),
collapse(opts), close(reason), isOpen() }`. `opts.id` sets the dock's id (the
default is `__devtool-mode-<mode>`), and `opts.mount` sets the root it mounts
into.

### `kit.collapse(bar, opts) → { more, menu, update, collapsed, destroy }`

This is the toolbar-collapse helper. Children marked `data-agnt-collapse="N"`
move into a "More tools" popover while the bar overflows, starting with the
highest `N`. They come back in their original order when there is room again.
Unmarked children, such as the primary action and Close, never move. A
`ResizeObserver` re-runs it. `opts.fits(bar)` overrides the overflow test.

### `kit.roving(toolbar) → { sync(activeButton) }`

Gives a toolbar one Tab stop. The arrow keys, Home and End move between its
buttons.

## Layout contract

```js
kit.layout.safeInsets({ gap = 16 })
// → { top, right, bottom, left, nav: { top, bottom } }
kit.layout.placeNear(target, panel, { avoid, gap, prefer, siblings = true, apply = true, insets, size })
// → { side: 'right'|'left'|'bottom'|'top'|'sheet', left, top, width?, maxHeight? }
kit.layout.place(targetRect, { width, height }, { width, height }, opts)   // pure
```

- **`safeInsets`** adds `gap` to whatever fixed or sticky bar the host pins to
  its top or bottom edge, such as an app header or a cookie bar. In the chrome
  shell it reads the content frame.
- **`placeNear`** never covers the target or any `avoid` element or rect. It
  avoids the target's siblings where it can, and stays inside the safe
  insets. It keeps its current side while that side is still clear, so it
  doesn't chase the target. When no side fits, it docks a sheet along the
  bottom, or along the top when the target is in the lower half, capped at
  45% of the viewport height. It writes `left`/`top` (plus `width`,
  `maxHeight` and `overflow` for a sheet) and sets `data-agnt-side` on the
  panel.
- **Layers.** The z ladder is `tokens.z`.

## Activity bus

```js
const off = __devtool_activity.on('agent.*', (ev) => …);  // kind, 'prefix.*' or '*'
__devtool_activity.last('agent.exec');
__devtool_activity.history();                               // last 50
__devtool_activity.publish('check.verified', { ref, measure: '582px → 0px', detail });
```

Every event also goes out as `devtool:activity` on `document`. An event is
`{ kind, ts, seq, frame, ...fields }`. Each frame (the chrome shell and each
content frame) has its own bus, fed by its own control socket.

**Derived kinds** come only from the proxy frames the page receives.
`publish()` refuses them, so no surface can fake agent progress.

| Kind | From | Fields |
|---|---|---|
| `message.ack` | `panel_ack` | `ref` (client_id), `status` (`delivered`/`logged`/`failed`), `error` |
| `message.read` | `panel_read` (a proxylog read returned these panel messages) | `refs` (client_ids) |
| `agent.exec` | `execute` (proxy exec) | `id`, `target`, `runsHere`, `fn`, `verb`, `selector`, `phrase`, `found` |
| `agent.exec.done` | `exec_done` (the page answered an agent exec and the agent got it) | `id` (matches `agent.exec`), `ok`, `ms`, `size`, `error`, `result` (≤2KB), `truncated` |
| `agent.tool` | `tool_event` | `name`, `action` (`call`/`done`/`error`), `detail`, `phrase` |
| `agent.reply` | `toast` (channel_reply, proxy toast) | `title`, `text`, `severity` |
| `agent.presence` | `activity` | `active` |
| `incident.sent` | `agent_loop` kind `incident` | `delivery` (`sent`/`paused`/`inbox`), `via`, `refs` (fingerprints), `items` |
| `incident.pulled` | `agent_loop` kind `pulled` | `refs` |

**Surface kinds** are published by a surface because it observed them
itself.

| Kind | Publish when | Fields |
|---|---|---|
| `message.sent` | the user sent a message, sketch, design option or report | `ref` (the client_id on the panel_message), `surface`, `label` |
| `check.verified` | a fresh re-measure on this page passed | `ref`, `measure`, `detail`, `observed` |
| `check.failed` | a fresh re-measure still fails | `ref`, `measure`, `detail` |
| `incident.verified` | the page saw the failed operation succeed | `ref` (fingerprint), `measure`, `detail`, `observed` |

`phrase` is always a plain sentence built from a fixed verb table and the
selector string the agent passed, for example "AI is measuring .layout",
"AI is editing dashboard.html" or "AI is checking the page". Raw JS never
reaches it. `kit.describeExec(code)` and `kit.describeTool(name, detail)` give
you the same descriptions.

## Spotlight

```js
kit.spotlight.show({ selector: '.layout', label: 'AI is measuring .layout', tone: 'agent', ttl: 4000 }) // → found?
kit.spotlight.show({ element, label: 'Verified · 0px overflow', tone: 'success' })
kit.spotlight.clear();  kit.spotlight.current();   // { selector, label, tone } | null
```

The spotlight rings the element the agent is touching. It draws a 2px ring in
the tone's `Fg` colour with a 5px soft halo and a 1px contrasting keyline, so
it reads on light and dark hosts. A tag above the ring (below it near the top
edge) carries the label. The spotlight sits at `z.annotation`, follows the
element while it moves, and fades after `ttl`. Tones are `agent` (the
default), `success`, `warning`, `danger` and `accent`.

It fires by itself: every `execute` frame that names a selector (`inspect`,
`highlight`, `getBox`, `screenshot(name, sel)`, `querySelector(…)` and so on)
rings that element in the frame where the exec runs, labelled with the
`agent.exec` phrase. In the chrome shell, `show({ selector })` is forwarded to
the active content frame. If the element is not on the page, nothing is drawn
and the event reports `found: false`.
