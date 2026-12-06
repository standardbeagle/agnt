---
sidebar_position: 15
---

# Theming and Toasts

agnt's injected chrome (the panel, toasts, design and sketch tools) takes its
light or dark look from the **page you are working on**, not from your
operating system. A dark dashboard gets dark agnt chrome, a light app gets light
chrome, so the tools don't flash a white slab over a dark page.

## How the scheme is chosen

`window.__devtoolTokens` reads the host page, in this order:

1. The first opaque computed background of `<body>`, then `<html>`, then the
   element under the viewport centre. Relative luminance below 0.2 is dark.
   `rgb()`, `oklch()`/`oklab()` (Tailwind v4) and `color(srgb …)` values are
   all understood.
2. With nothing painted: explicit page hints (`class="dark"`, `data-theme`,
   `data-bs-theme`, `data-color-scheme`, `data-mode`,
   `<meta name="color-scheme">`), then the root `color-scheme`. An unpainted
   page is light, because the browser paints it white.
3. `prefers-color-scheme` only when the page gives nothing to go on yet.

The page is read when the bundle runs (after the page's stylesheets), at
`DOMContentLoaded` and `load`, shortly after load (for CSS-in-JS shells), when
`<html>`/`<body>` theme attributes change, and when the OS preference changes.
Behind the proxy, the page lives in a content frame inside agnt's shell; the
frame reports its reading to the shell, and the shell paints its own canvas
(the strip beside a docked panel) in the page's background colour.

```js
__devtoolTokens.scheme()
// { dark: true, source: 'host', luminance: 0.006, background: 'rgb(15, 17, 23)' }
// source: 'host' | 'canvas' | 'hint' | 'media' | 'override'

__devtoolTokens.setScheme('light') // 'dark' | 'light' | 'auto'; saved in localStorage
__devtoolTokens.probeHost()        // read the page again now
```

### For module authors

| API | Use |
|---|---|
| `theme()` / `isDark()` | Current palette / flag (hex values). |
| `onThemeChange(fn)` | Called with `scheme()` when the effective scheme flips. Also dispatched as the `devtool:theme-change` event on `document`. |
| `vars.<key>` | `'var(--agnt-<key>, <light value>)'`. Style strings built once with these follow the scheme live: the `--agnt-*` properties are written onto the shadow host `#__devtool-root` (plus `data-agnt-scheme="dark|light"`). |
| `glass()` | Translucent surface for the scheme: `{ background, border, blur, shadow, shield, text, textMuted }`. |
| `material(level)` | CSS declarations for the one surface material, built from `vars`. `'floating'` is glass, blur, the dual-ring host contrast shield and elevation 3. `'raised'` is an opaque surface, a border and elevation 2. `'inset'` is the inset surface with a hairline. |
| `shield()` | The dual-ring box-shadow on its own: an inner ring in the chrome's polarity and an outer ring in the opposite one, so a surface separates from a light, dark or split host. |
| `font` | `sans` (one UI stack: Inter if installed, else the platform UI face), `mono`, `numeric: 'tabular-nums'`. |
| `type`, `typeCss(role)` | The named type ramp, and ready CSS declarations for a role (see below). |
| `size`, `radius` | Raw scale. `radius`: `sm` 6px for controls and chips, `md` 10px for cards and inputs, `lg` 14px for floating surfaces, `pill`. |
| `space`, `control` | Spacing `1`-`6` = 4/8/12/16/20/24px. Control heights `sm` 24, `md` 28, `lg` 32, `coarse` 44 (touch). |
| `dur`, `ease` | Motion tokens: `fast` 120, `base` 180, `slow` 240, `deliberate` 360ms. Easings: `standard`, `emphasized` (arrivals), `exit`. |
| `motion()` | `{ reduce, transition(spec), dur, ease, t(props, dur, ease) }`. Under `prefers-reduced-motion`, every `dur` is 0 and `t()`/`transition()` return `'none'`. |
| `z` | The one layer ladder, by value: `highlight < overlay < annotation < panel < toast < critical`. |
| `parseColor(css)`, `luminance(css)`, `contrast(a, b)` | Colour helpers (WCAG relative luminance and contrast ratio). |

A module that captures hex values from `theme()` when it loads keeps that
scheme until it rebuilds: listen to `onThemeChange`, or build with `vars`.

### Type ramp

Roles are the contract, not pixel sizes. 12px is the floor.

| Role | Size / line | Weight | Use |
|---|---|---|---|
| `micro` | 12 / 16 | 600 | badges and eyebrows only, never body text or buttons |
| `caption` | 12 / 16 | 400 | secondary metadata, ruler labels |
| `meta` | 13 / 18 | 400 | timestamps, hints, detail lines |
| `control` | 13 / 18 | 500 | buttons, chips, tabs, inputs |
| `body` | 14 / 20 | 400 | messages, diagnoses |
| `bodyStrong` | 14 / 20 | 600 | emphasised body |
| `title` | 15 / 20 | 600 | card and dock titles |
| `display` | 16 / 22 | 600 | a measured headline (`582px → 0px`), tabular |
| `mono` | 13 / 18 | 450 | selectors, paths, hex, code, tabular |

### Colour roles

Besides the original keys (`primary`, `success`, `error`, `warning`, `info`,
`chaos`, `surface`, `text`, …), both palettes carry:

- **Roles:** `accent`, `agent` (cyan: what the agent is doing), `danger` (=
  `error`), and `chaos` (fuchsia: injected failure only).
- **Tone variants:** for every tone (`accent success warning danger info
  agent chaos`), `<tone>Fg` is AA text on the surface, and `<tone>Bg` and
  `<tone>Border` are the soft tint.
- **Filled buttons:** `primarySolid`, `primarySolidHover`, `dangerSolid` and
  `onPrimary`. A filled primary is a saturated indigo under white in both
  schemes, which fixes the old dark-scheme pastel button.
- **Text:** `textStrong`, `textSecondary` (message text), and `onTone` (text
  on a `<tone>Fg` fill).
- **Surfaces:** `surfaceInset`, `chipBg`, `hoverBg`, `activeBg`, `selectedBg`,
  `selectedBorder`, `hairline`, `scrim`.
- **Shield and elevation:** `shieldInner`, `shieldOuter`, `elev1`, `elev2`,
  `elev3`.

Each key is also a custom property: `--agnt-text-strong`, `--agnt-agent-fg`,
`--agnt-shield-outer`, and so on. Motion is written as `--agnt-dur-<name>`
(0ms under reduced motion) and `--agnt-ease-<name>`. The shadow host carries
`data-agnt-motion="full|reduce"`.

The buttons, chips, stepper, mode shell, layout helpers, activity bus and
spotlight built on these tokens are documented in [UI kit](./ui-kit.md).

## Toasts

`__devtool.toast` shows compact cards in a corner (bottom-right by default).
The cards use the floating material (glass and the host contrast shield) and
the type ramp: a `title` role title, `body` message, `control` actions, and a
`micro` ×N count. Icons come from the kit's outline set.

```js
__devtool.toast.show({ type: 'error', title: 'POST /api/customers → 500',
  message: "TypeError: Cannot read properties of undefined at api.mjs:4",
  key: 'incident:abc123',
  actions: [{ label: 'Details', onClick: openErrors }] })
__devtool.toast.show('Saved', { type: 'success' })
__devtool.toast.info('Palette extracted', 'Design mode')
```

- **Replace in place.** A toast whose `key` matches a visible toast updates
  that card (its timer restarts) instead of stacking. Without a key, a toast
  with a title of its own (not the default `Error` / `Warning`) is keyed by its
  title, so a mode's status updates are one card that changes. Errors are never
  keyed implicitly: two different errors both stay on screen.
- **Repeats fold.** An exact repeat of a visible toast shows a `×N` count on it.
- **Compact stack.** The newest toast is the full card nearest the corner;
  older ones fold to a one-line row and unfold while the pointer is over the
  stack. At most `maxVisible` (3) are kept; an open secret prompt never folds
  and is never evicted.
- **Corner sharing.** While agent-loop incident cards are showing in the same
  corner, the toast stack sits above them instead of overlapping.
- **Colours.** A hex colour in the message (`#7c3aed`) is shown with a swatch.
- **Durations.** 4s by default. Errors stay at least 6s and warnings 5s,
  unless `duration` is given. Hovering or keyboard focus inside a toast holds
  the timer. `duration: 0` keeps it open.
- **Motion.** Toasts enter with `base`/`emphasized` and leave with
  `fast`/`exit`. There is no motion under `prefers-reduced-motion`.
- `actions: [{ label, onClick, dismiss }]` adds buttons; a click runs
  `onClick` and dismisses the toast unless `dismiss: false`.

`toast.configure({ position, duration, maxVisible })` changes the defaults.
The [`proxy toast`](../proxy.md#toast) action reaches the same toasts from the agent.
