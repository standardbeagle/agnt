---
sidebar_position: 15
---

# Agent Loop Cards and Chaos HUD

When agnt catches an error on a proxied page, the page says so. A card in the bottom-right corner names what failed and the cause, and carries one handoff track that shows what happened next: whether your AI coding assistant was told, whether it read the incident, whether it acted, and whether the page then observed the fix. While a proxy has chaos rules, a chaos HUD shows what is being injected.

These surfaces show what the incident pipeline did. They are not a second alert path. Your AI is told about an incident once, by the incident digest (see [get_incidents](../get_incidents.md)). The cards are a read-out of that same ping, so the page shows exactly the incidents your AI was told about, after the same deduplication and coalescing.

Both surfaces are built on the [UI kit](./ui-kit.md): the floating material (they follow the host page's light or dark scheme), the type ramp, the stroke icon set, kit buttons and chips, and the one activity stepper.

## Incident card

```
(x) Error                                         now   ×
POST /api/customers  500
TypeError: Cannot read properties of undefined (reading 'replace') at api.mjs:4
[api.mjs:4]
● Sent ── ○ Received ── ○ Working ── ○ Verified
Sent to your AI
Try the action again. agnt checks the next POST to /api/customers.
 > Details   Copy   Open in Errors
```

The title and detail are the incident's headline, which is also the first line of the digest your AI receives. A file reference in the detail gets its own chip (click to copy).

### The handoff track

The track is the kit stepper (`flow: 'incident'`). It moves forward only on an observed event:

| Step | Shown when |
|---|---|
| **Sent** | The pinger emitted a digest that includes this incident and handed it to the session's connector (`mcp`, or `stdin` under `agnt run`, shown as "typed into the agent terminal") |
| **Held** | Forwarding is paused for the session. The incident is recorded, not pushed |
| **Saved** | `alerts.push` has this connector off. The incident is recorded, not pushed |
| **Received** | A read of the session's inbox (`get_incidents`, `agnt incidents read`) returned this incident |
| **Working** | After that read, your AI acted on the page (a `proxy exec` or a tool call reported to the page). An action before the read never counts |
| **Verified** | The page observed the fix (see below) |

A fix can be observed before your AI read the incident or acted on the page. Then the steps that never happened stay hollow (the kit's `verify({ observed })`, marked `data-unobserved`), so the track shows only what was seen.

Cards the page can verify (HTTP 5xx, swallowed chaos faults) show the full track. Other cards (a JS error) show the compact one-sentence form. Future steps are muted text, never buttons. agnt never resubmits a request for you: the line under the track tells you to try the action again.

### Verified fixed, or only retried

A success only counts as a fix when it came from a **different page load** than the failure: a reload, a navigation, or a hot-module update the page pulled (Vite `?t=`, webpack `*.hot-update.*`). Every call api-tracker records carries its page load (`loadId`, new each time the bundle evaluates) and code revision (`rev`, bumped per hot update); `__devtool_api.pageLoad()` returns them, with `loadAt`, when that load started. The daemon also sends each card the incident's first occurrence (`first_seen`, unix ms): an incident first seen before the succeeding load started came from an earlier load, so a success after a reload verifies it even though the reloaded shell keeps no record of the original failure (1s of slack absorbs clock skew).

If the same request succeeds on the **same** load and revision as the failure, nothing observed changed: the fault went away, or the page just retried. The card then turns amber with the eyebrow **Succeeded on retry · no change observed**, the evidence line `500 → 201 on the same page load as the failure · nothing changed in between`, and the hint to reload after the fix. Its Verified node stays open, no `incident.verified` is published, and the card keeps watching: a success after a reload still verifies it. Without any page record of the failure, a success is never treated as verified.

When the page's own fetch/XHR record shows the same method and path answering below 400 after the card appeared, from a new page load or code revision, the same card changes in place:

- The request stays where it is. The original `500` stays, struck through, and the observed `201` rolls in beside it.
- The accent bar wipes from red to green and the Verified node draws its check.
- The eyebrow reads **Verified fixed**, and the evidence line reads **Observed on this page · 48s after the error, from a new page load**.
- The card holds for 10 seconds with a countdown line, paused while you hover or focus it, then folds toward the floating indicator. The incident stays in the incident list (`incidents()`), with its timeline.

The page publishes `incident.verified` on the activity bus (`ref` = fingerprint, `measure` = `500 → 201`, `observed` = the steps the page saw, which the kit stepper keeps). A recurrence reopens the card as failing.

### Swallowed errors, and the fix

With the Chaos tab's *Detect swallowed errors* switch on, an injected failure that draws no app error within 2 seconds is filed as `chaos_swallowed_error`. Its card tells the story first and names the detector only under Details:

```
(eye) Missing error feedback
3 injected requests failed. The page showed no error.
HTTP 500 · /api/report · 2s observation window
[No error shown to the user]
```

When the page later raises an error within 2 seconds of an injected failure, the daemon files that error as `chaos_reported_error` (severity info) instead of a new `browser_js` error: the page is reporting the injected failure, which is what a fixed error path does. On the page:

- If a swallowed card for that path is open, it resolves in place (also when your AI's read returns the report before any ping carried it: the `pulled` frame carries the headlines of what was read): **Failure now reported by the page** / "The page now reports the injected 500s on /api/report", with the evidence "Before 3 injected failures, no error shown · Now the page raised an error 41s later". No new card appears.
- Otherwise the report gets a quiet chaos-coloured card, **Expected · injected by chaos**, that leaves by itself.

Only the console error is observed, so the card says "Console reported it". Whether the user saw an error state is not checked, and Details says so.

### Actions

| Action | What it does |
|---|---|
| **Details** | Expands the card in place: the request and statuses, how often it happened, the detector (for chaos), the timeline with clock times (Captured, Sent, Read by your AI, AI working, Verified fixed, Card hidden…), and the raw error text your AI received. Escape collapses it while focus is inside. |
| **Copy** | Copies the headline and detail. A verified card copies three lines: the request, `Before: 500 · <cause>`, `Retry: 201 · observed on this page`. No request bodies or form values. |
| **Open in Errors** | Opens the panel on the Errors tab and fires `devtool:incident-open` with `{ fp, incident }` so the panel can select it. |
| **×** | Hides the card. It does not resolve the incident. "Card hidden · Undo" shows for 5 seconds. A hidden card comes back only when the incident happens again, and then counts only the new occurrences. |

A repeat of the same incident updates its card in place (`×3`). Errors, crashes, swallowed faults and chaos reports get cards. Plain warnings, such as a 4xx, stay in the inbox and the Errors tab, and the newest card from that digest says what rode along ("+1 warning sent with this · view in Errors"). Incidents of one **family** share a card: requests by method and path, anything else by source and title with the numbers taken out, so `Load failed (attempt 1/3)`, `(attempt 2/3)` and `(attempt 3/3)` are one card at `×3`, and a read naming any member fingerprint reaches it. At most three cards show at once; the rest are named by a "+N more incidents" row. The card that steps out is never the newest one and never the newest error or crash: of the others, the least severe goes first, then the oldest, so a burst of warnings cannot push the live 503 out of view. A card the page cannot verify leaves 8 seconds after your AI reads it.

The page is only sent incidents from its own proxy and from trusted callers. A report from an untrusted connection, such as a visitor on a public tunnel, is never shown as a caught error, and never re-filed as a chaos report. The `agent_loop` frame itself is sent only to trusted connections.

## Chaos HUD

The HUD has its own colour (the kit's `chaos` role) and a stroke bolt icon.

| State | HUD |
|---|---|
| No rules | hidden |
| Rules staged, injection off | dashed outline · **Ready · not injecting** · `500 on /api/report` · **Start injection** |
| Injecting | **Injecting** · `500 on /api/report` · `No matches yet` / `1 request` / `3 requests` · **Pause**, plus a 2px chaos line across the top of the page |
| Off after it ran | **Paused · rules kept** · count · **Resume** |
| Swallowed faults filed | adds `3 without error feedback` |

The count is the engine's affected-request counter, pushed at most every 250ms. With more than one rule the label reads `2 rules · <the most recently hit rule>`.

- **Confirmed state only.** While a control's request is pending, only that control is disabled ("Starting…"). If the proxy refuses or does not answer within 4 seconds, the HUD keeps the last confirmed state and says "Couldn't start injection · `<reason>`", with **Retry** in the same slot.
- **× End chaos** removes the rules and turns injection off, with "Chaos ended · rules removed · Undo" for 5 seconds. Undo re-adds the same rules and re-enables injection if it was on.
- **Popover.** Click the rule label: every rule with an on/off switch, its own hit count and a remove button; presets (Flaky API, Slow connection, Rate limited); the hit log (the last 5 requests a rule affected, `GET /api/report?kind=orders → 500 injected`); and Pause all / Clear rules. Escape closes it.
- **Placement.** The HUD sits bottom-centre by default, above the host's fixed bottom bar if it has one. With incident cards showing, it centres in the space left of the card stack. If that spot would cover the host's controls, nav or a page heading, or the incident stack or the indicator, it moves to the top centre (below any fixed top nav, see `safeInsets`) or the top right. While a mode (sketch, design, responsive) is open it prefers the top right. Drag it by its body to any of six edge slots; the slot is kept for the tab.

`chaos add_rule` stages a rule without enabling injection, and the tool's reply says whether the new rule is firing.

## API

```javascript
const al = window.__devtool_agentloop;
al.cards()          // visible cards: [{fp, kind, title, detail, count, delivery, pulled, fixed, fixedStatus, reported, stage}]
al.incidents()      // every incident shown on this page, newest first, including hidden and folded ones:
                    // [{fp, kind, title, detail, source, severity, count, delivery, via, pulled, fixed, fixedStatus,
                    //   reported, method, path, status, summary, visible, stage, firstSeen, lastSeen, timeline: [{step, at, detail}]}]
al.incident(fp)     // one of them, or null
al.onChange(fn)     // fn(incidents) on every change; returns an unsubscribe function
al.reopen(fp)       // bring a hidden or folded card back
al.focusLatest()    // focus the newest card (for keyboard commands)
al.openErrors(fp)   // open the panel's Errors tab for this incident
al.copyText(fp)     // the text Copy puts on the clipboard
al.hide(fp)         // the × (with Undo)
al.dismiss(fp)      // remove a card at once, silently
al.hud()            // {mode: 'armed'|'firing'|'paused', firing, armed, paused, rules, label, hits, swallowed} or null
al.chaos.start(); al.chaos.pause(); al.chaos.end(); al.chaos.undoEnd()
al.chaos.openRules(); al.chaos.closeRules()
al.chaos.setSlot('top-right'); al.chaos.slot()   // top-left|top-center|top-right|bottom-left|bottom-center|bottom-right
```

`incidents()` is the permanent destination for the cards: the panel can list it as an Incidents view. Every change also fires `devtool:incidents` on `document` with `{ incidents }`.

DOM hooks (inside the devtool shadow root): `#__devtool-agentloop` (card stack), `.__dtal-card[data-fp="<fingerprint>"]` with `data-kind` = `error` | `critical` | `warning` | `swallowed` | `expected` | `fixed` | `reported`, the kit stepper inside it (`.agnt-stepper[data-stage]`, `.agnt-step[data-slot][data-state]`), `[data-role="was"]` / `[data-role="now"]` status codes, `#__devtool-chaos-hud` with `data-state` = `armed` | `firing` | `paused` and `data-slot`, `[data-role="primary"]`, `[data-role="hits"]`, `[data-role="rules"]`, `[data-role="end"]`, `#__devtool-chaos-pop`, `#__devtool-chaos-line` and `#__devtool-chaos-ended`.

The old `[data-step]` chips are gone; read the stepper's `data-stage` instead.
