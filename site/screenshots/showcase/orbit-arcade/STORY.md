# Orbit Arcade: from beta lobby to arcade cabinet

**Logline.** Kitebyte's game lobby works on the dev's 27-inch monitor and nowhere else: on a phone it's a 1140px page, and the big "Join lobby" button doesn't respond to clicks. agnt finds the six layout root causes and the five layout traps on the live page. Then design mode turns the flat cards into an acid-lime arcade cabinet that the audit scores 100/A.

Everything here is invented: the studio (Kitebyte), the product (Orbit Arcade), the six games, the players and the logo mark. The key art is SVG drawn in code: six posters in `app/app.js`, and procedural scenes in `app/amazing/art.js`. The lobby sets Righteous and Rubik (SIL OFL, sources in `fonts/`), embedded in `styles.css`. There are no image files or network calls.

## Run it

```bash
node upstream.mjs                      # http://127.0.0.1:8063/  (PORT overrides)
node apply-stage.mjs 00-meh            # reset the live sources (app/) to a beat
```

- `app/` holds the live sources an agent edits; it starts as the meh state.
- `app/amazing/` is the target.
- `stages/NN-*/` holds a full snapshot per beat: `00-meh`, `01-responsive`, `02-layout`, `03-neon` (= amazing).
- The upstream also serves `/amazing/` and `/__stage/<name>/` for side-by-side previews.
- The API is deterministic: `/api/games`, `/api/leaderboard?tick=N` (scores advance by tick, not by clock) and `/api/party`. The art and the starfield use seeded PRNGs, and shooting stars run on a fixed schedule.
- `prefers-reduced-motion` gets a single still frame, with no tilt, polling or animation.

## Measured through a real agnt proxy

These numbers come from build3, with the working-tree agnt build and a private daemon. The content frame ran `__devtool.diagnoseLayoutIssues()`, `__devtool_audit_design.auditDesign()` and `__devtool.auditAll()` at 1920x1080. The chrome frame ran `__devtool.responsive.open(); setWidth(375); getState()`.

| Stage | Layout issues | Responsive @375 | Page width @375 | Design audit | auditAll |
|---|---|---|---|---|---|
| 00-meh | **5** | **145 critical** | **1140px** | 79 / C (10 warnings) | a11y 100 |
| 01-responsive | 5 | 1 critical | 375px | 79 / C (10) | a11y 100 |
| 02-layout | **0** | 0 | 375px | 84 / B (9) | a11y 100 |
| 03-neon (amazing) | 0 | 0 | 375px | **100 / A (0)** | **A (93)**, a11y 92 |

Re-measured 2026-12-05 after the agnt fixes (design score no longer floors at 0; accessibility scored per failing axe rule, with axe's level rules now applied). The responsive columns are from the earlier run. The design and a11y figures of the first three stages were measured again on 2026-12-23 at 1280x653, after the lobby got its own key art and type; the 5 layout findings, the 1140px page and its 6 causes did not move.

## Beat sheet

### Beat 1: "it's a 1140px page on a phone" (responsive mode root causes)

**What the viewer sees.** The lobby on desktop looks fine. Drag responsive mode down to 375px: the workbench reads **BREAKS · 1140px page in a 375px viewport · +765px sideways scroll · 6 root causes · 145 elements past the edge** (`shots/agnt-01-responsive-mode-375-meh.png`). The pinned causes are:

- `#game-grid`: "fixed 260 + 260 + 260px columns", forcing +321px.
- `.layout`: "2 items in a row that never wrap", forcing +280px (the fixed party rail).
- `#board-table`: "min-width 720px", forcing +231px.

**Agnt call.** In the browser, `__devtool.responsive.setWidth(375)`. The panel's "Send to AI" delivers a `responsive_request`, which the agent reads with `proxylog {types:["responsive_request"]}`. The agent can also run `responsive_audit {proxy_id}` or `diagnose {action:"layout"}`.

**Edit: `styles.css`.**
- `.main` gets `min-width: 0`.
- `.games` changes from `repeat(3, minmax(260px,1fr))` to `repeat(auto-fill, minmax(240px,1fr))`.
- The `min-width: 720px` on the table is dropped.
- A `@media (max-width: 900px)` block stacks `.layout` and makes the rail static and full width.
- A `@media (max-width: 600px)` block hides the nav and the Region and Game columns.

**Proof.**
- 1140px becomes a 375px page that fits; critical shifts go 145 → 1.
- The one left is `#party-code`, which forces +26px. That is a planted bug for beat 2, and responsive mode names it.
- Stills: `shots/390-meh.png`, `shots/390-01-responsive.png`, `shots/agnt-01-responsive-mode-375-fixed.png`.

### Beat 2: "Join lobby doesn't work" (layout diagnostics)

**What the viewer sees.**
- Clicking **Join lobby** does nothing.
- The "Ready up" party bar, which is meant to be pinned to the bottom of the screen, isn't there. It is stuck at the bottom of the content column.
- The invite code reads `Invite K7-MO`.

**Agnt call.** `proxy {action:"exec", code:"__devtool.diagnoseLayoutIssues()"}` (or `diagnose {action:"layout"}`) returns 5 findings, each with its cause:

| check | element | cause |
|---|---|---|
| click-interception | `#join` | `.glare` (absolute decorative sheen overlays it) |
| click-interception | `#trailer` | `.glare` |
| ineffective-zindex | `#join` | `z-index: 10` on a static, non-flex element |
| containing-block-trap | `#ready-bar` | `#main { transform: translateZ(0) }` captures `position: fixed` |
| clipped-descendant | `#party-code` | `#party { overflow: hidden }` and `right: -26px` |

**Edit: `styles.css`.**
- `.glare` gets `pointer-events: none`.
- `.btn-join` and `.btn-ghost` get `position: relative`, so their z-index applies.
- The `transform: translateZ(0)` "Safari jank fix" on `.main` is removed. The fix belongs on the canvas, not on an ancestor of a fixed bar.
- `.ready-bar` gets `right: 280px`, so it stops at the rail. Without that, diagnose reported the rail's chat form intercepting `#ready` once the bar was really fixed.
- `.party-code` changes from `right: -26px` to `right: 16px`.

**Proof.**
- Layout issues go **5 → 0**, and Join responds.
- The ready bar is pinned to the viewport (`shots/1920-02-layout.png`).

### Beat 3: "make it feel like an arcade" (design mode, then the audit as the receipt)

**What the viewer sees.**
- The user picks a game card in design mode (`__devtool.design.start(); selectElement()`).
- The design panel docks beside it with instant on-scheme options while the agent works (`shots/agnt-03-design-mode-card.png`).
- The user chats "arcade cabinet, not SaaS: hard shadows, acid lime, make the cards tilt".
- The agent answers with `design.addAlternatives([...])`, and the user steps through them and ships one.

**Edits: the stylesheet swap plus one component.**
- `styles.css` is replaced by `app/amazing/styles.css`. It brings a token set (`--ink #0b0614`, `--lime #d4ff3a`, `--tang #ff6b2c`, `--hot #ff2e88`, `--gold`, `--cream`), a condensed display face stack, hard 5px offset shadows instead of glows, and a breakpoint ladder.
- `app.js` is replaced with these changes:
  - It renders procedural key art (`art.js`) as `<img>` data URIs.
  - The leaderboard becomes a ticker list: rows keyed by player, reordered with FLIP, with count-up scores, lime bump on change, and rank medals.
  - It adds a one-headline-at-a-time live feed.
- `fx.js` is added:
  - A seeded nebula plus three-layer parallax starfield, with shooting stars on a fixed schedule.
  - Pointer-driven card tilt with a moving glare.
  - Ripples on buttons.
- `index.html` gets small changes:
  - The feed strip is added.
  - The event line moves under the title.
  - "Ready up" is docked in the party rail on desktop and becomes a floating bar once the rail stacks.

**Proof.**
- The design audit goes **70 / C (16 warnings) → 100 / A (0)**.
- auditAll goes 90 → 93 (A), and accessibility 76 → 92.
- Layout issues stay 0 and responsive critical stays 0.
- Stills: `shots/1920-03-neon-amazing.png` (hovered card mid-tilt), `shots/1920-03-neon-amazing-lower.png` and `shots/390-amazing.png`.

The audit shaped the amazing state. The first neon pass (cyan and violet glows, a marquee, inline SVG art) scored **0 / F with 52 warnings**: dark-glow, ai-color-palette, bounce-easing, hero-eyebrow-chip and more. The arcade-cabinet identity is what the audit pushed toward, and it is more original for it.

## Video concepts (60s)

1. **"The button that doesn't click."**
   - 0-3s hook: a cursor hammers **JOIN LOBBY** and nothing happens, with a red ring on each click.
   - The agent runs `diagnoseLayoutIssues()`, and five labelled findings bloom on the page: the invisible glare over the button, the discarded z-index, the transform that kidnapped the fixed bar, the clipped invite code.
   - One stylesheet edit later the button clicks, and a hard cut lands on the neon lobby.
2. **"1140 pixels."**
   - 0-3s hook: a phone frame with the lobby sliding sideways off-screen, and a counter reading "1140px".
   - Drag the responsive handle from 1440 to 375 while the causes pin themselves: `#game-grid`, `.layout`, `#board-table`.
   - The agent edits, and the badge goes 1140 → 375.
   - Pull back to the amazing mobile lobby with the floating "READY UP" bar.
3. **"From beta to cabinet."**
   - 0-3s hook: a split screen, the flat lettered-block cards against the tilting arcade cards, with the audit badge flipping F → A.
   - Design mode on one card, three alternatives, "Ship this".
   - Tilt, ticker reorder and shooting stars, with the measured numbers burned in.

## Product gaps found while building

- **Inline SVG art.** `diagnoseLayoutIssues` reports clipped-descendant findings for SVG children with an **empty selector and cause**. The SVG's own viewport already clips them, so this is noise. The workaround was to ship art as `<img>` data URIs. **Fixed in agnt (re-measured 2026-12-05).** SVG drawing clipped by its own viewport is skipped, and selectors are never empty (SVG elements included).
- **Transformed card ancestors.** `containing-block-trap` flags `position: absolute` children of a transformed ancestor that is itself `position: relative`. The containing block is the same either way, so this is a false positive for any tilt card. The workaround was to keep the play button in flow. **Fixed in agnt (re-measured 2026-12-05).**
- **Click-interception edge cases.**
  - It counts content that sits under a floating bar at the current scroll position.
  - It flags visually hidden (`sr-only`) labels.
  - The workaround was to dock the bar in the rail and use `aria-label`.
  - **Fixed in agnt (re-measured 2026-12-05).** sr-only controls are skipped, and so is content under a fixed/sticky bar that scrolling uncovers.
- **No way to mark deliberate clipping.** A marquee is always a clipped-descendant finding. The workaround was a flip-in-place feed. **Fixed in agnt (re-measured 2026-12-05).** `data-agnt-ignore` (all checks, or a named list) marks it; the result's `ignored` counts what was suppressed.
- **auditAll accessibility.** It scores 0 on the meh page. The underlying findings look like ordinary contrast misses, so 0 seems harsh. Worth a look. **Fixed in agnt (re-measured 2026-12-05).** Scoring is per failing rule now; the meh page scores 76.
