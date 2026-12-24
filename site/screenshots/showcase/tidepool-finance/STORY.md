# Tidepool Finance: the $0 cash flow

**Logline.** When Tidepool's cash-flow API hiccups, the dashboard tells Maren she saved **$0.00** this year, and it fails so quietly that nobody can see the problem. agnt breaks the API on purpose, catches the swallowed error, and watches the agent's retry turn a real 500 into "Verified fixed". Then the design audit (70/C → 100/A) restyles the bank portal into a calm ocean dashboard, and a three-circle sketch becomes the Goals section.

Everything here is invented: Tidepool, the "Harbor" and "Reserve" accounts, Maren Okafor, the merchants and the logo mark. There are no network calls: the drawings are inline SVG, and the two faces (Bodoni Moda and Figtree, SIL OFL, sources and licences in `fonts/`) are embedded in the stylesheet.

## Run it

```bash
node upstream.mjs                      # http://127.0.0.1:8064/  (PORT overrides)
node apply-stage.mjs 00-meh            # reset the live sources (app/) to a beat
curl -X POST 'http://127.0.0.1:8064/__fault?path=/api/cashflow&count=1'   # next request: a REAL 500
```

- `app/` holds the live sources; it starts as the meh state.
- `app/amazing/` is the target.
- `stages/` holds one snapshot per beat: `00-meh`, `01-retry`, `02-tide`, `03-goals` (= amazing).
- The upstream also serves `/amazing/` and `/__stage/<name>/`.
- The API data is fixed:
  - `/api/summary`, `/api/spending`, `/api/cashflow` (240ms latency), `/api/transactions` and `/api/goals`.
  - `/__fault` arms real backend 500s, which become `http_5xx` incidents. agnt marks chaos-injected 500s as synthetic and never turns them into `http_5xx` incidents, so the "Verified fixed" beat needs a real one.

## Measured through a real agnt proxy

These numbers come from build3, with the working-tree agnt build and a private daemon. A registered incident session (`agnt incidents watch --register`) was used, with real `CHAOS` rules and swallow detection on (the Chaos panel's switch).

**Beat 1, chaos and incidents** (`sc-chaos.mjs`):

| Step | What the page shows | What agnt recorded |
|---|---|---|
| healthy | Net cash flow **$27,532.00** | n/a |
| chaos `http_error 500 /api/cashflow`, meh page | **$0.00**, blank chart, no error | `chaos_swallowed_error`: "chaos injected 500 on /api/cashflow but the app produced no error within 2s" |
| same chaos, after the fix | "unavailable", error panel with *Try again* | 3 attempts (500, 500, 500), then `console.error("Cash flow failed to load: /api/cashflow answered HTTP 500")`; **0 new swallowed** |
| chaos cleared, real backend 500, meh page | **$0.00** | `http_5xx`: `GET /api/cashflow → 500 {"error":"warehouse query timed out (cold cache)"}`, incident card in the page |
| same flaky backend, after the fix | **$27,532.00** (1st call 500, retry 200) | card turns green: **VERIFIED FIXED · GET /api/cashflow → 200 (was 500)** |

**Design and quality** (`auditDesign()`, `auditAll()`, responsive at 375):

| Stage | Design audit | auditAll | Responsive @375 | Layout issues |
|---|---|---|---|---|
| 00-meh | **70 / C, 27 warnings** | A (92), a11y 76 | 477px page, 3 critical | 0 |
| 01-retry | 70 / C | A (92) | 477px, 3 critical | 0 |
| 02-tide | **100 / A, 0 warnings** | **A (94)**, a11y **100** | 375px, 0 critical | 0 |
| 03-goals | 100 / A, 0 warnings | A (94) | 375px, 0 | 0 |

Re-measured 2026-12-05 after the agnt fixes below: the design score is now a weighted deduction that no longer floors at 0, accessibility is scored per failing axe rule, and agnt's own tokens no longer cost the page. The responsive column is from the earlier run.

## Beat sheet

### Beat 1: "you saved $0 this year?" (chaos, incident, verified fixed)

**What the viewer sees.**
- The healthy dashboard.
- The agent arms chaos: a 500 on `/api/cashflow`, with the chaos HUD reading "500 on /api/cashflow · 1 hit · 1 swallowed".
- After a reload, Net cash flow reads **$0.00** and the chart is empty. The page looks calm.
- agnt's amber card says **"Page swallowed an injected 500 on /api/cashflow · no error shown to the user within 2s"** (`shots/agnt-01a-chaos-swallowed-incident.png`).

**Agnt calls.**
- `proxy {action:"chaos", chaos_operation:"add_rule", type:"http_error", url_pattern:"/api/cashflow", error_codes:[500]}`, then `enable`.
- `get_incidents {sources:["chaos_swallowed_error"]}`.

**Edit: `app.js`** (stage `01-retry`, plus one CSS rule).
- `getJSON` used to be `return (await fetch(url)).json()`. Now it checks `r.ok`, retries twice with backoff (300ms, 600ms) and then throws `"<url> answered HTTP <status>"`.
- `loadCashflow` used to have `catch { data = {months: []} // TODO }`. Now the catch calls `console.error(...)`, renders a visible error state with *Try again*, and never computes a total from nothing.

**Proof, part one.** The agent re-runs the same chaos. The page shows the error, the console carries the reason, and `get_incidents` returns **0 new swallowed errors** (`shots/agnt-01b-fix-under-chaos-error-state.png`).

**Proof, part two (verified fixed).**
- The agent clears chaos and replays the bug for real: the backend's cold-cache 500.
- The old page shows $0.00, and agnt files `http_5xx GET /api/cashflow → 500` (`shots/agnt-01c-real-500-incident.png`).
- With the fix live and the same flaky backend, the first call 500s, the retry succeeds and the page shows $27,532.00.
- agnt's card observes the same `GET /api/cashflow` answering 200 and turns green: **Verified fixed · GET /api/cashflow → 200 (was 500)** (`shots/agnt-01d-verified-fixed.png`).

### Beat 2: "it looks like a bank from 2014" (design audit)

**What the viewer sees.**
- `proxy exec __devtool.auditDesign()` returns **0 / F with 28 warnings** on the live page:
  - Low contrast everywhere: `#999` kinds, `#aaa` categories, white on `#e58a6d`, `#3fb99a` gains at 2.4:1.
  - `tiny-text` on the 11px labels.
  - `overused-font` (Roboto, 100% of text).
  - Four coloured account header strips and a flat six-colour donut.
- Each finding pins to its element.

**Edits.**
- `styles.css` is swapped for tide tokens:
  - Palette: abyss `#062a33`, deep, tide `#13606b`, current, seaglass `#7cc8b8`, shallows, foam, a cool mist background (not cream), and one warm accent (coral `#e0714f`) for money going out.
  - Type: Bodoni Moda for figures and Figtree for text, and a scale of 13/15/18/26/34/92.
- `app.js` gets fluid charts:
  - Count-up balances over a moving-water canvas.
  - A smooth Catmull-Rom cash-flow area chart that reveals left to right, with a hover crosshair and tooltip.
  - A two-ring spending sunburst (categories, then merchants) that spins in, with a hoverable legend and bars.
  - The beat 1 retry, kept.
- `index.html` gets the hero layout (net worth plus four account tiles with sparklines, over a drawn rock-pool floor).

**Proof.**
- Design audit **70/C (27) → 100/A (0)**; auditAll **92 → 94 (A)**; accessibility **76 → 100**.
- At 375px the page goes from 477px with 3 critical shifts to 375px with 0.
- Stills: `shots/1920-02-tide.png`, `shots/1920-02-tide-lower.png`.

### Beat 3: "put my goals here" (sketch to an agent-built section)

**What the viewer sees.**
- The restyled page still has an empty dashed **Goals** panel.
- The user opens sketch mode and draws three circles in it (`shots/agnt-02-sketch-goals.png`).
- They write "rings + $ saved, on track?" and press Done → Send.

**Agnt calls.**
- `proxylog {types:["panel_message"]}`, which carries the sketch attachment.
- `proxy exec __devtool.sketch.toJSON()` gives three ellipses and their boxes over `#goals-empty`.

**Edits.**
- `goals.js` is added: one SVG progress ring per `/api/goals` entry, each a porthole into the pool with the water at the saved share and the goal (kayak, life ring, Lisbon) floating on it, with the stroke animating to its percentage, count-up saved amounts, the monthly pace and months to go. It handles errors through the same `getJSON`.
- `goals.css` is added.
- `index.html` swaps the empty state for `#goal-list` and links the two files.

**Proof.**
- The three sketched circles become three live rings in the same slots: Sea kayak 77%, Six-month cushion 75%, Lisbon in spring 35%.
- The design audit stays at 100/A, and layout issues stay at 0.
- Stills: `shots/1920-03-goals-amazing.png` (hover on the cash-flow chart), `shots/1920-03-goals-amazing-lower.png` and `shots/390-amazing.png`.

## Video concepts (60s)

1. **"You saved $0."**
   - 0-3s hook: a big "$0.00" over a blank chart, with the caption "the API didn't even go down. It hiccuped."
   - The chaos HUD lights up and the amber "swallowed error" card slides in.
   - The agent makes its two-hunk edit, and the same chaos now produces an honest error.
   - Then the real backend flakes, and the card goes green with "VERIFIED FIXED · 200 (was 500)".
   - End on the ocean dashboard counting up to $27,532.
2. **"From F to A without a designer."**
   - 0-3s hook: the audit badge "0 / F · 28" stamped over the bank portal.
   - Findings pin to the elements: the 2.4:1 green, the 11px labels, the Roboto.
   - The stylesheet swap lands: water moves, numbers count up and the sunburst spins in.
   - The badge flips to "94 / A".
3. **"Draw it, get it."**
   - 0-3s hook: a hand-drawn coral circle on an empty "Goals" box.
   - Three circles, a scribbled note, Send.
   - The lane shows the agent reading the sketch JSON.
   - The rings fill to 77%, 75% and 35% in exactly the drawn slots.

## Product gaps found while building

- **The design audit flags agnt itself.** Impeccable's page-level `ai-color-palette` regex scans the document's inline styles, and agnt's injected token style (`--agnt-primary: #6366f1`, `--agnt-chaos: #a855f7`, `--agnt-chaos-deep: #7c3aed`) matches it. Every proxied page can lose 6 points for agnt's own CSS, which is why the amazing page tops out at 94/A instead of 100/A. Whether it fires depends on the page's other style text; Orbit Arcade's amazing page escaped it. Fix: exclude `--agnt-*` and agnt's own nodes from the corpus. **Fixed in agnt (re-measured 2026-12-05).** Every auditor now reads the page through `window.__devtool_page`, which excludes agnt's root, nodes, sheets and tokens; the amazing page scores 100/A.
- **Text-occlusion inside the donut.** Centred text over an SVG donut (a standard pattern) is reported as text-occlusion: "100% covered by overlapping text (svg)". The workaround was to render the centre label as SVG `<text>`. **Fixed in agnt (re-measured 2026-12-05).** A pointer-events:none label is no longer judged by what lies under it, and SVG graphics are not text.
- **"Verified fixed" never fires for chaos faults.** Chaos-injected 500s are suppressed from `http_5xx` by design, so a chaos-driven demo cannot reach the green card. A real backend fault switch (`/__fault`) was needed.
- **auditAll accessibility.** It reports **0** on the meh page, even though the axe-level problems are ordinary contrast misses. That looks like a scoring floor issue. **Fixed in agnt (re-measured 2026-12-05).** It was: one rule failing on 38 nodes cost 8 points per node. Scoring is now per rule (impact × (1 + log2 nodes), capped); the meh page scores 76.
