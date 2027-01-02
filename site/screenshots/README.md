# Mode screenshot harness

Generates the screenshots/videos of the browser-overlay modes (indicator,
sketch, design, responsive) and the audit/feature demos (element inspection,
layout diagnostics, accessibility, quality/API/loading audits, color palette,
responsive audit) used in `docs/api/frontend/*` and `docs/api/*`, plus the
`debug-to-e2e` workflow scene (audit tools diagnose a CSS containing-block
trap, the diagnosis becomes a site-wide regression check that goes red → fix →
green, then every failure condition of the Add-customer form is driven as
generated e2e cases against the mock `POST /api/customer` endpoint). It embeds the
**exact** proxy-injected `__devtool` bundle into a static demo page and drives
each mode with Playwright's bundled Chromium — no separately-installed browser
required. The static server also mirrors the proxy's `/__devtool_axe` endpoint
and mocks `/api/*` JSON endpoints (with latency) so the accessibility, API, and
loading audits run against real traffic.

Poster stills for `<ModeVideo>` come from each scene's final-frame PNG:

```bash
ffmpeg -y -i ../static/img/<scene>.png -vf scale=960:-1 ../static/img/<scene>-poster.webp
```

## Regenerate

```bash
# 1. Emit the injected bundle straight from the Go scripts package (authoritative)
go run ./site/screenshots/genbundle > site/screenshots/bundle.html   # agnt-allow

# 2. Capture PNGs (+ per-mode webm videos)
node site/screenshots/capture.mjs

# 3. (optional) Convert the dynamic ones to GIF
cd site/screenshots
ffmpeg -y -i videos/sketch-mode.webm -vf "fps=8,scale=720:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128[p];[s1][p]paletteuse=dither=bayer" ../static/img/sketch-mode.gif
ffmpeg -y -i videos/responsive-mode.webm -vf "fps=8,scale=720:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128[p];[s1][p]paletteuse=dither=bayer" ../static/img/responsive-mode.gif
```

## Narrated live-stack demo (debug-to-e2e-narrated.webm)

A second pipeline records the same workflow against the REAL agnt stack —
`serve-live.mjs` upstream, a real `agnt` daemon proxy injecting the bundle,
the floating panel's compose box sending a real `panel_message`, and a live
agent replying over `PROXY TOAST` — then adds section title cards, edge-tts
voice-over, and burned + WebVTT captions:

```bash
# 1. upstream + proxy
node site/screenshots/serve-live.mjs &            # 127.0.0.1:8021
#    agnt MCP: proxy {action:"start", id:"demo", target_url:"http://127.0.0.1:8021"}

# 2. record one take (an agent must answer the sync markers in SYNC_DIR:
#    touch reply-1 / reply-2 after replying via proxy {action:"toast"})
PROXY_URL=http://127.0.0.1:<proxy-port>/ SYNC_DIR=/tmp/demo-sync \
  node site/screenshots/record-live.mjs

# 3. titles + narration + captions (needs `pip install edge-tts`, ffmpeg)
node site/screenshots/narrate-assemble.mjs
```

The waits on the live agent are spliced out at assembly using the marks in
`videos/debug-to-e2e-live.json`; narration text/voice lives in
`narration.json`. Output: `videos/debug-to-e2e-narrated.webm` + `.vtt`.

## Scripted demo engine (`engine/` + `demos/`)

The engine turns a demo into a declarative, regenerable artifact: one
`demo.json` composes **cli** segments (VHS tapes), **browser** segments
(Playwright against the real agnt stack), and **card** segments (title cards)
into a single assembled webm — demos-as-code, re-runnable on every release.

```bash
make demo NAME=vhs-spiral                          # record + assemble
make demo NAME=vhs-spiral DEMOFLAGS=--only=fix     # re-record one segment
make demo NAME=vhs-spiral DEMOFLAGS=--assemble-only # re-cut from existing takes
make demo NAME=vhs-spiral DEMOFLAGS=--inspect      # contact sheets for picking cuts
```

- **cli segment**: `tape` lines are raw VHS commands; the engine adds
  Output/Set lines and runs `vhs`. `Set Framerate 10` is the default because
  VHS synthesizes frame timestamps at the nominal framerate — under load the
  capture loop drops frames and wall-clock time compresses (~3.5x speedup
  observed at 25fps on a loaded 6-core box). `trimSeconds` cuts idle tail.
- **browser segment**: an `.mjs` module exporting `run(driver, args)`. The
  driver wraps Playwright plus a **scripted agent**: `d.agentToast(...)` fires
  a real `PROXY TOAST` over the daemon socket, replacing record-live's live
  agent + SYNC_DIR marker dance with deterministic playback. Marks
  (`d.mark(name)`) + per-segment `keep` ranges splice out waits at assembly
  (endpoints: `"start"`, `"end"`, `"mark:<name>±<sec>"`).
- **walkthrough segments**: `await d.walkthrough(stepsOrScriptId, opts)` runs the
  guided-tour overlay inside the take — the *same* tour a coding agent starts
  through the `walkthrough` MCP tool, over the same wire path (a `PROXY EXEC` of
  `window.__devtool.walkthrough.start`; `lib/daemon.mjs`'s
  `buildWalkthroughCall` mirrors `buildWalkthroughExec` in
  `internal/tools/walkthrough_tools.go`, and there is no separate walkthrough
  daemon verb). A tour is therefore authored once, not once for the docs and
  once for the video. Each step transition drops a `step:<n>` mark at its real
  time (`d.walkthroughStep(n)` waits on the overlay's own status, never a
  sleep); `d.walkthroughNext(n)` steps a `mode:"manual"` tour, `d.walkthroughStop()`
  ends it. `demos/walkthrough-tour` is the worked fixture.
- **--inspect** (cut-point authoring aid): picking `keep` endpoints used to be
  trial-and-error — cut, assemble, watch, adjust `mark:<name>±<s>`, repeat.
  `node engine/demo.mjs demos/<name> --inspect[=<seg-id>]` (or `make demo
  NAME=<name> DEMOFLAGS=--inspect`) instead renders each recorded take in
  `out/.work` into a **contact sheet** (one thumbnail/second via ffmpeg's
  `tile` filter) with a **timeline strip** beneath it, overlaying every mark
  from `<seg>.json` at its timestamp — so the endpoints can be read off in one
  look. Output lands in `out/inspect/<seg-id>.png` and the paths are printed.
  It is **read-only over the takes** (reads `<seg>.webm` + `<seg>.json`, writes
  only `out/inspect/`, never a mezzanine or the assembled output — so the
  assembly cache is untouched), needs neither the daemon nor edge-tts, and a
  **missing take is a loud per-segment message, not a crash**. The mark→x-pixel
  mapping and tile-grid layout are pure (`lib/inspect.mjs`), unit-tested via
  `make demo-engine-test`; `make demo-inspect-check` runs the real ffmpeg render
  on a fixture and loud-skips when ffmpeg is absent.
- **setup**: `demo.json` can spawn the upstream (`serve-live.mjs`) and
  start/stop the demo proxy over the daemon socket automatically — the daemon
  must already be running.
- **readiness waits**: how long the engine waits for something to come up
  is set per demo in `setup`, in ms. When a wait runs out, the error names the
  key to raise.

  | Key | Waits for | Default |
  |---|---|---|
  | `upstreamReadyMs` | `setup.waitFor` to answer after the upstream starts; a 503 means not yet (a cold `dotnet build` first needs minutes) | 20000 |
  | `reconcileMs` | agnt to apply the demo's `.agnt.kdl` (`setup.agntConfig`) | 30000 |
  | `browserLaunchMs` | Chromium to start (for the takes and for rendering cards) | 30000 |
  | `pageLoadMs` | the page to load through the proxy (also `d.goto`) | 30000 |
  | `frameReadyMs` | the app's content frame to attach | 15000 |
  | `injectReadyMs` | agnt's injected bundle to be live in each frame | 15000 |
  | `vhsTimeoutMs` | one cli segment's whole vhs run | 600000 |
- **process teardown** (`lib/procs.mjs`): every child the engine starts (the
  upstream, each Chromium, vhs, `agnt incidents watch`) runs in its own
  process group and is stopped as a group, so the upstream's own children
  (hosts, dev servers) and Chromium's renderers go with it. Stopping is
  leader-first: SIGTERM to the leader alone so it can tear down in order,
  then after `setup.stopGraceMs` (default 10000; vhs and browsers 3000)
  SIGTERM and then SIGKILL to whatever is left of the group. Every exit path
  does this: a normal exit and a thrown take (the `finally` awaits it),
  SIGINT / SIGTERM / SIGHUP (browsers closed, proxies stopped, groups
  stopped, then exit 130 / 143 / 129; a second signal kills at once), any
  other exit (the leaders get SIGTERM), and the engine killed outright
  (SIGKILL, OOM): a small detached reaper (`lib/reaper.mjs`) holds a pipe
  from the engine and stops every group still listed when it closes. The
  engine's own Chromium launches turn Playwright's signal handlers off
  (`ENGINE_CHROMIUM_LAUNCH_OPTIONS`) so they cannot exit before the upstream
  is down. An upstream no longer receives a terminal's Ctrl-C directly (it is
  in its own group); the engine sends it SIGTERM. Every ffmpeg step of a
  render (head trim, splice, normalize, cards, cold opens, loudness and
  freeze scans, the final mux) runs the same way, asynchronously in a
  tracked group (`ffAsync` / `ffReport` in `lib/util.mjs`), so a signal stops
  ffmpeg at once and the engine exits with the signal's code; the old
  `execFileSync` held the signal until the encode ended. Once a signal has
  started the teardown, errors it causes in interrupted work (a closed
  browser, the take's own promise) are logged, not allowed to exit first
  with code 1. Chromium's group is found as a new process-group leader among
  the engine's children: from `/proc` on Linux, from `ps -A -o
  pid=,pgid=,ppid=` where there is no `/proc` (macOS).
- **narration-driven timing**: a narration line may omit `at`. The engine
  synthesizes every line **before** recording, so a take can pace itself to
  the voice: `await d.say('n3')` in a browser segment drops a `say:n3` mark and
  holds the take for the line's spoken length plus a breath (`{wait:false}`
  returns the hold as a promise so the script can act while the line plays);
  `Say n3` in a cli tape becomes a `Sleep` of the same length. At assembly the
  line is anchored to its `say:` mark. A segment that says lines may also
  declare `keep`: each `say:` mark is carried through the keep ranges to where
  its footage lands (the same mapping a coldopen's `at` uses), and a line said
  inside footage the splice cuts away fails the assembly. A cut that lands
  while a line is still being spoken logs a warning (the voice runs on over
  the next kept footage). To end a take tightly
  after its last line, drop `d.mark('tagline')` once the line's promise
  resolves and set `"endAt": "mark:tagline+0.08"` on the segment: the take is
  cut there (a tail trim, so earlier marks still line up) instead of running on
  through teardown. An `agentSession` ends only after the recording has closed,
  so the app never loses its proxy on camera. On a segment that also declares `keep`, `endAt` is carried
  through the keep ranges to where its footage lands in the spliced take (an
  `endAt` inside spliced-out footage fails loud).
- **raw segments and the content frame**: a browser segment with `"raw":
  true` records `url` straight, without agnt's proxy chrome. Stagecraft
  (`d.click`, `d.label`, `d.focus`, `d.lane`, `d.wipe`, ...) works on the
  segment's *content frame*: by default the iframe named
  `__devtool_content_frame` (agnt's chrome, or a raw page that names its app
  iframe so). A raw segment can say where its app is instead:
  `"contentFrame": "top"` for a page that is not in an iframe at all
  (`d.cf()` is then the page's main frame and selectors resolve there), or
  `"contentFrame": "<name>"` for an app iframe with another name (`d.lane`
  narrows that iframe). With `"top"` there is no iframe to narrow, so
  `d.lane(w)` covers its side of the frame (as `reflow:false` does) and the
  camera frames the app beside it; `fit` is ignored with a warning.
  `contentFrame` on a proxied segment is a spec error.
- **1080p stage** (`"viewport": {"width": 1920, "height": 1080}, "uiZoom":
  1.5`): the page lays out at 1280x720 CSS px and Chromium rasterizes it at
  1.5x, so UI text is large and crisp. Under the zoom Playwright reports a
  box inside a child frame without it (2/3 of its true position at 1.5), so
  a probe that clicks at `locator.boundingBox()` misses; use `d.boxOf(target)`
  for frame px (see the driver table). `"captionBand": 100` records every take
  100px short and pins it to the top, leaving a dark strip that only captions
  use; long caption cues are split to one line at clause boundaries
  (`captionMaxChars`, default 40 in the band, 64 otherwise).
  `"terminal": {...}` sets VHS defaults for every cli segment (e.g.
  `FontSize`, `Margin`, `MarginFill`, `WindowBar`, `BorderRadius`,
  `TypingSpeed`); Width/Height follow the stage.
- **Hi-DPI capture** (`"capture": {"scale": 2, "slow": 1.6}, "output":
  {"width": 2560, "height": 1440}`): browser takes and cards are recorded
  through the CDP screencast at `scale` device px per CSS px instead of
  Playwright's 1 Mbit/s video, intermediates stay near-lossless, and the film
  is built at `output` (same aspect as the viewport; logo, wordmark, caption
  band and captions scale with it). A full-frame move at 3840 px captures about
  20 frames a second, so `slow` performs the take that many times slower than
  it plays: 1.6 gives about 32. Scripts do not change: `d.sleep`, `d.sayDurs`,
  marks, CSS and Web Animations, page timers and `performance.now()` are all
  film time. Waits for real events (`waitForSelector`, a tool call) are not
  stretched, so on film they pass `slow` times faster. Use `d.now()` (film ms)
  for a script's own arithmetic; raw `Date.now()` counts wall time.
  Without these keys nothing about a demo's recording changes.
- **One-pass renderer**: the film is cut and encoded once by `filmcut/` (Rust),
  with a few pictures in memory. `make demo` builds it, which needs cargo, a C
  compiler, `libvpx-dev`, `libturbojpeg0-dev` and `libopus-dev`; before running
  the engine directly or through agnt's `demo` tool, build it with `make filmcut`.
  `AGNT_FILMCUT=<file>` names another build of the program; a missing program
  stops the run before anything is recorded. Hi-DPI takes stay as their
  captured frames (`out/.work/<seg>-frames/`), the browser draws captions,
  wordmark and logo as transparent pictures, and filmcut mixes the sound.
  `AGNT_DEMO_RENDERER=ffmpeg` needs no such program: ffmpeg then encodes takes,
  trims and the final cut one after another. `--assemble-only` with either
  renderer works on takes recorded for filmcut; Hi-DPI takes recorded for
  ffmpeg are one H.264 video, which filmcut refuses, so record those again.
  Whole runs (recording, browser and assembly), measured 2026-12-31 on 4 booked
  cores, ffmpeg → filmcut:

  | Film | Peak memory | Processor time | Elapsed |
  |---|---|---|---|
  | `drag-resize`, 106 s, 1080p | 862 → 857 MB | 568 → 370 s | 280 → 248 s |
  | `visual-regression`, 95 s, Hi-DPI to 1440p | 1986 → 1073 MB | 1643 → 239 s | 625 → 275 s |
  | a 71 s app film, Hi-DPI to 1080p | 826 → 581 MB | 384 → 77 s | 209 → 146 s |

  With filmcut the peak is the recording itself (Chromium), so book 4 cores and
  2 GB. Book 3 GB with ffmpeg: a film of many kinds of scene at 1440p peaked at
  2.5 GB. A still part is stored as one long picture: to grab what is on screen
  at a time, use `-vf "fps=30,select='gte(t,SEC)'"`; `ffmpeg -ss SEC` gives the
  next picture, up to a second later.
- **Who mixes the sound**: the renderer. filmcut does it in the run that cuts the
  film, as Opus at 128 kbit/s; the ffmpeg renderer has its own mix, with the same
  lines, music and effects at the same times. Two things differ on purpose: filmcut
  gives the whole voice one gain (ffmpeg's loudnorm moves it along the way), and its
  music plays to the end and fades out there (with ffmpeg it stops at the last word).
  The sound step alone, measured 2027-01-01 from the same takes, ffmpeg → filmcut:

  | Film | Peak memory | Processor time | Loudness, LUFS | True peak, dB |
  |---|---|---|---|---|
  | `drag-resize`, 107 s | 153 → 71 MB | 3.0 → 1.3 s | -16.1 → -16.0 | -3.7 → -4.0 |
  | `visual-regression`, 93 s | 152 → 62 MB | 2.5 → 1.1 s | -16.0 → -16.0 | -4.1 → -4.0 |
  | a 70 s app film | 155 → 48 MB | 1.9 → 0.9 s | -16.0 → -16.1 | -4.1 → -3.9 |
- **stagecraft** (browser driver, `lib/stage.mjs`): `d.focus(target, {scale,
  ms})` / `d.unfocus()` push a camera in on a Locator, a content-frame CSS
  selector, or a `{x,y,width,height}` viewport rect (`{frame:'chrome'}` for
  the top frame); `d.click(target)`, `d.type(target, text)`, `d.moveTo(x, y)`
  and `d.drag(points)` drive a visible cursor with a press ring;
  `d.label(target, text, {tone})` pins an outlined tag to an element (rides the
  camera); `d.badge(big, sub, {tone})` / `d.unbadge()` show a centred verdict
  card; `d.hud(lines, {title, pos})` / `d.hudAppend(line)` / `d.unhud()` show
  the agent's tool calls as a terminal panel (`{t:'call'|'out'|'ok'|'err'|
  'warn'|'note'|'hot', s}`; `hot` is a red line with no diff sign); `d.goto(url)` navigates and restores the stage. Every
  browser take is cut to start at page-ready, so no blank white frames lead it
  (`"keepHead": true` on a segment opts out). `demos/design-audit` is the
  reference narrated demo.
- **narration** (optional): edge-tts VO + burned/WebVTT captions, anchors
  `"<seg-id>"`, `"<seg-id>+<sec>"`, `"<seg-id>+end"`, or
  `"<seg-id>+mark:<name>±<sec>"` — anchoring a line to a recorded mark (e.g. a
  walkthrough's `step:2`) so a re-record on a slower machine moves the voice
  line with the step instead of desyncing. On a segment with `keep` ranges a
  mark anchor is mapped through them (a mark in spliced-out footage fails
  loud); on one with `trimSeconds` an anchor past the trim fails loud. If the
  voice is unavailable the run fails loud, unless
  `"optional": true` lets it assemble silent.
  **Voice provider:** edge-tts by default (`"voice": "en-US-AndrewNeural", "rate":
  "+6%"`, needs `edge-tts` on PATH). For MiniMax set `"provider": "minimax"`, a
  MiniMax `voice` id, and optional `"minimax": {"model": "speech-2.8-hd", "speed":
  1.15, "vol": 1, "pitch": -1, "timbre": -10, "intensity": 0, "emotion": "calm"}` (speed
  0.5–2, vol 0.1–10, pitch ±12, timbre/intensity ±100). It needs `MINIMAX_API_KEY` in the
  environment (never in demo.json). Captions are timed per sentence from
  MiniMax's subtitle file. Every take is cached per demo under `out/.work/cache` and
  keyed on the text and all sound settings, so a re-render reuses the approved
  read. MiniMax varies take to take, so deleting the cache gives a fresh read.
  A line may hold timed pauses, `"text": "agnt. <#0.6#> Give your AI <#0.9#>
  eyes."` (0.01–10 s). MiniMax honours them, edge-tts reads the line without
  them, and captions never show them. "ID" is always voiced as its letters:
  `id`, `ID`, `Id`, `ids`/`IDs`, and an Id closing a camelCase, PascalCase or
  snake_case name (`TenantId`, `customer_id`) go to the voice as "I D" ("I D's"
  for a plural), while `idea`, `valid`, `UUID` and code-ish tokens (`id=3`,
  `user.id`) are left alone (`speakIds` in `lib/narration.mjs`). Captions are
  mapped word for word back to the script's spelling ("agnt" is voiced as
  "agent", "TenantId" as "Tenant I D"), counting a full stop run
  straight into a capital ("browser.This", which MiniMax sometimes returns) as a
  word break. If the counts still differ, a full stop run straight into a
  lowercase word ("visible.agent's", agnt voiced as "agent") is tried as a break
  too, so a domain such as github.com stays one word whenever the counts already
  agree; if neither agrees, the log says the line keeps the voice's spelling
  (`restoreCueSpelling`). A line may also carry its own `"minimax":
  {...}` overrides, such as a louder last word (`"vol": 1.4`).
  **Transient voice failures are retried** (`lib/retry.mjs`): up to 4 attempts per
  line with 2, 4, 8 s backoff (capped at 30 s; a `Retry-After` wins, also capped)
  for a 5xx, a 429, a connection reset or timeout, and MiniMax's rate-limit and
  internal-error codes (1000, 1001, 1002, 1013, 1039). Auth, quota and request
  errors (HTTP 401/403/4xx, MiniMax 1004, 1008, 1026, 1027, 2013) fail at once
  with the reason and the line. edge-tts retries the same way, except after a
  kill signal or a bad voice or argument. Each retry is logged; when MiniMax's
  subtitle file stays unreadable, the line gets one caption cue and the log says so.
  VO is loudness-normalized
  to the EBU R128 web target (`I=-16 LUFS, TP=-1.5 dBTP, LRA=11`) as one
  mixed narration, so volume is even across demos with no per-clip tuning. (filmcut
  sets one gain and has no LRA target; the ffmpeg renderer runs one `loudnorm` pass.)
- **brand** (optional): `"brand": {"image": "...", "position": "band", "opacity":
  0.6, "width": 150}` overlays a logo natively in the **one** final picture encode —
  no second encode. `image` resolves relative to the demo dir and must exist (a
  missing file is a hard error, never a silent unbranded output). The logo is
  never drawn over the recorded app: it sits in the caption band's right-hand
  slot, or over card segments only when there is no band (see *Picture, sound
  and pacing* below). The narrated path already re-encodes to burn subtitles,
  so the overlay is free there; the silent path (normally a stream-copy) takes
  its one necessary encode only when a brand is shown.

  This retires step 4 of the `create-demo-video` skill (a second full vp9 encode
  applied after assembly to stamp the logo — slower and a generation loss). Once
  a demo declares `brand`, drop that post-encode from the skill recipe; the skill
  edit itself lives in the skill repo, not here.

Output lands in `demos/<name>/out/<name>.webm` (gitignored), with
`out/<name>.timing.txt` / `.timing.json` (the timing report, below).

### Picture, sound and pacing (engine v11)

**Brand.** The logo never sits on the recorded product. With a caption band
it lives in the band's right-hand slot (150 px, 60% opacity) for the whole
video; without a band it shows over card segments only. `brand.position`
accepts `band`, `cards`, or a legacy corner name (moved into the band when
there is one, otherwise placed in that corner on cards only). The product
wordmark (`agnt`, or `cardBrand.name`) sits dim in the band's left slot and
turns full strength while a caption containing the name is on screen, so the
name is always visible when it is spoken (the voice says agnt as "agent").
It clears for a card, which carries the wordmark itself. A narration that never says the name keeps it dim throughout. `"wordmark": false` turns it off. In a frame
taller than wide the band holds the captions alone: no wordmark, and the logo shows on cards.

**Captions.** When the tagline breaks over the cut to a card ("agnt. Give your AI" / "eyes."), the caption before the cut carries the whole sentence and nothing is burned in under the card; the `.vtt` keeps the spoken timing. Band captions are set in the engine's caption face (Instrument Sans at weight 650, `agnt Caption`), about 34 px tall on a 1920 frame, centred between
the wordmark and logo slots, one line at a time (`captionMaxChars`, default 40
in the band). Long cues break at clause boundaries (after `, ; : . ? !`) and
never end a line on an article or preposition (`breakLine` in
`lib/assemble.mjs`).

**Sound** (`lib/audio.mjs`, all synthesized in code, nothing downloaded). A
narrated demo gets a quiet music bed (96 bpm pad chords, sub pulse, muted
kick, no melody; a seamless 20 s loop) that sits at -30 LUFS where nobody
speaks and is sidechain-ducked about 10 dB under the voice (so about -24 dB
below a -16 LUFS voice), plus restrained effects placed at take marks:

| Effect | Fired by |
|---|---|
| `click` | `d.click` (opt out with `{sfx:false}`) |
| `whoosh` | `d.wipe`, `d.compare`, `d.lane(w)` opening, every cut into a card, the end of a cold open |
| `thud` / `chime` / `pop` | `d.badge` with tone `bad` / `good` / other |
| `chime` | `d.score` landing on a changed value with tone `good` |
| `scratch` | only `d.sfx('scratch')`: a record stopped by hand, 0.7 s, for the moment a story changes direction (it is loud: once per film) |
| any | `d.sfx(name, {offsetMs})` — `click whoosh chime thud pop tick scratch` |

The voice is loudness-normalized to -16 LUFS first, the bed and effects are
added at fixed levels, and a limiter (no auto-level) catches stray peaks, so
the master stays at -16 LUFS integrated. `"audio": false` keeps the old
voice-only mix; `"audio": {"music": false}` / `{"sfx": false}` drop one bus;
`musicLufs`, `duckDb` and `sfxGainDb` tune levels. Silent demos stay silent.

**Pacing lint and timing report** (`lib/pacing.mjs`, run at every assembly).
The thresholds are the defaults overridden by the demo's `lint` block.
The report lists each segment, each voice line with the silence before it,
the tail after the last word, the effects, and the findings:

- `dead-air` — more than 2.5 s with no voice, no effect and a still picture
  (ffmpeg `freezedetect`). `await d.hold(reason, ms)` excuses a deliberate still.
- `cue-early` — a narration line with `"beat": "<mark>"` starts more than
  0.4 s before that mark (`d.beat(name)` drops one): the caption names
  something the picture has not shown yet.
- `outro-long` — the closing card runs over `maxOutro` (3 s), or the picture
  runs on more than `maxOutro` after the last word. One threshold covers both,
  and both are checked only when the video ends on a card. The card counts
  its whole time on screen, voiced or not: the house rule caps how long a
  closing card holds, and a line said over it does not make a long card
  shorter. The last word is the end of the last voice line wherever it falls,
  so a line said over the card moves it into the card and only the silent
  remainder counts as the tail. A longer CTA card (a command to copy plus a
  last line) needs `"lint": {"maxOutro": 5}`; 3 s is only the default.
- `cold-open` — a still picture inside the first 2 s.
- `agent-word` — narration says "agent" for the AI. Say "your coding
  assistant", "the AI" or "Claude".
- `vo-cut` — a voice line runs past the end of the video.
- `vo-overlap` — a voice line starts more than 0.15 s before the previous one ends, so the two talk over each other.

Findings are warnings; `"lint": {"strict": true}` (or `AGNT_DEMO_STRICT=1`)
fails the render instead. Thresholds: `lint.maxGap`, `cueLead`, `maxOutro`,
`hookWindow`, `minFreeze`.

**The look** lives in `lib/look.mjs`: one palette, three typefaces, the
selection-frame mark, and a fill / ink / on-dark colour for each tone (`bad`,
`warn`, `good`, `info`). Cards, labels, badges, the lane, the wipe and the
caption band all read it, so change it there. The faces are bundled in
`engine/fonts` (SIL Open Font License) and handed to Chromium and ffmpeg through
a private fontconfig file, so a film looks the same whichever machine renders
it; set `FONTCONFIG_FILE` yourself to override that. The orange corner frame is
the signature: it closes on whatever the film is pointing at (a labelled
element, a badge, the last picture on a card).

**Cards** (`lib/cards.mjs`) are recorded, not screenshotted. The film's last
picture fills the frame, then recedes in 0.6 s into the corner frame on the
right, uncovering the wordmark, the headline and the install command. Plates
open from one edge while empty and their words cut in whole, so no frame shows
half a letter: nothing types, nothing pretends to be copied. `sub` shows only on a card of 4 s or longer
(`SUB_MIN_SEC`); a 3 s closing card carries its headline and its command.
Optional `chip` is the result, docked under the frame at the picture's width:
`"Design grade · F → A"` puts the cause on the left and the result, larger, on the
right. Name the cause in two or three words; a bare value means nothing alone.
A long result is set smaller until it fits its plate.
`"drift": true` leans further into the picture while the card holds; `"large":
true` sets a bigger `sub`; `"dissolve": false` starts with the picture already
in its frame; `"animate": false` renders a still. A `cta` with a `url` and no `cmd` shows the address large. In a
frame taller than wide the picture stands above the words. Nothing is drawn in the
caption band. Closing cards default to 3 s (`lint.maxOutro`).

**Cold open** segment — a flash-forward that starts on motion:

```json
{"id": "hook", "type": "coldopen", "from": "audit", "at": "mark:verified-0.5", "dur": 2, "text": "F to A, live", "push": 1.07}
```

`dur` seconds (0.8-5) of segment `from`'s picture starting at `at` (a take
mark endpoint, through any keep ranges, or seconds), with a slow push-in and
one line of type on a plate that opens from its left edge (`textAt`: `bottom`, the
default, `top` or `middle`: keep it off the picture's subject). A whoosh marks the cut back.

### Driver API added in engine v11

All existing calls keep working; new options are additive.

| Call | What it does |
|---|---|
| `d.click(target, {follow, scale, camMs, sfx, ...})` | Brings the target on camera first (`d.onCamera`), clicks with a click sound. `follow:true` pushes in on it (default scale 1.5) and stays. |
| `await d.onCamera(target, {frame})` → box | Pans the camera (same zoom) or pulls back so a content target sits inside the app pane; throws when a target (or a chrome-frame target under the lane) cannot be shown. |
| `await d.frame(targets, {pad, scale, ms, max, wait})` | Frames several things at once (array of selectors / Locators / rects / `{target, frame}`), e.g. the edited element and the design panel beside it. Chrome-frame targets are checked to be in the pane, not framed. |
| `await d.push(target, {from, scale, pad, ms = 2600, frame, wait = false})` | Hook helper: camera at `from` (default the whole pane) at once, then a long gentle ease in on `target` while the script carries on. Returns a promise for the end of the move. |
| `d.focus(target, {..., wait})`, `d.unfocus({ms, wait})` | Now frame inside the app pane beside an open lane. `wait:false` returns immediately; a `d.label`, `d.focus` or `d.frame` that follows waits for a move with a second or less to go, so it measures its element where it ends up; in a slow drift it measures at once and rides along. |
| `d.label(target, text, {tone, frame, only, side, spot, outline})` | 52 px-on-frame tag (38 px for its detail) at any camera zoom, 28 px or more from the pane's edges, on the side with free room (above, below, right, left), clear of the lane, the pill and other tags. Text after ` · ` goes on a second, smaller line. `only:true` clears earlier labels; `spot:true` dims the page around the target instead of outlining it; `outline:false` shows the tag alone (a box round a button reads as a focus ring); `side` (`top`, `bottom`, `right`, `left`) is tried first. The plate lands whole, words and all: it never shows empty. Throws when the element is out of view, so the tag would be cut by the frame edge. |
| `d.badge(big, sub, {tone, mode = 'modal', at = 'top', holdMs, sfx})` | `mode:'stamp'`: compact card over the undimmed page at `at` (`top`/`middle`/`bottom` of the app pane), leaves after `holdMs` (default 2200) without blocking. |
| `d.score(text, value, {tone, ms = 600, sfx})` | Counts to the value; the colour changes only when the count lands. |
| `d.hud(lines, {title, pos, maxLines, dim, size})` | The lane shows one step: the newest call and what came back, at 50 px on the frame (smaller, never under 36, when a step is long). Plain words are set in the interface face and calls, selectors and file edits in the monospaced one. The two steps before it stay as one dimmed line each, their call under the sign of how they ended; `dim:false` keeps the whole log. Type wraps only at word/punctuation boundaries with a hanging indent; `size` multiplies the lane's type. When the lane log is full, the oldest whole rows drop off (it never scrolls, so no row is sliced under the title bar). `{t:'note', s:''}` is a spacer. Default title `Claude · via agnt`; a title saying "agent" logs a warning. To shorten tool output for the lane, use `fitWords(text, max)` from `engine/lib/util.mjs`: it ends on a whole word with an ellipsis. |
| `d.lane(w, {ms, side = 'left', fit, reflow})` | `side:'right'`. `fit:'reflow'` narrows the app; if it then overflows sideways the lane switches to `fit:'scale'` (full layout, scaled into the pane) by itself. A left lane, `reflow:false` included, moves agnt's indicator clear instead of hiding it. agnt's failure bar gets its own row centred on the app, with its error cards above it. `reflow:false` still covers its side (for responsive mode). The lane's panel slides in with it, so a lane may open before its first `d.hud` line. |
| `d.term(title, {height})`, `d.termLine(text, {tone, id, keep})`, `d.termMark(id, text, {tone})`, `d.unterm()` | A terminal docked under the lane log in the lane's type scale (real process output, e.g. `agnt monitor`). A long title here or on the lane steps its type down (to 70 %) before it is cut. Tones `prompt`/`bad`/`good`/`mut`. |
| `await d.snapshot({indicator})` | Also hides toasts and the exec micro-toast (both frames); `indicator:true` hides agnt's indicator. |
| `await d.diff(a, b, rect)` → `{fraction, bbox}` | Pixel difference of two snapshots inside `rect`, and the box of everything that changed. |
| `d.wipe(before, {labels, labelsAt = 'bottom', ms, hold, from, to, subject, frame, assert = true})` | Covers the app pane only (an open lane stays live). Reading order: BEFORE left of the divider, AFTER right; the divider travels right to left, after a 300 ms hold on BEFORE. `labelsAt:'top'` keeps the tags off bottom-docked receipts. A hold (`to < 1`) is placed on `subject` (selector / rect) or on the changed pixels, and the take throws if nothing changed or the divider would miss the change. Labels sit at the foot of the picture and ride beside the divider; each shows, detail line included, only while its side has room for all of it. `wipe(null, {})` finishes from the last hold. |
| `d.compare(before, after, {labels, subject = 'auto', pad, crop})` | Two tiles filling the frame, staggered in, each showing the subject (default: what changed, padded) as large as it fits and no larger than its picture; AFTER gets the tick and the corners. `crop:true` trims each tile to the padded subject, so nothing beside it shows half cut. |
| `d.sfx(name, {offsetMs})`, `d.beat(name)`, `await d.hold(reason, ms)` | Marks for the sound track and the pacing lint (see above). |
| `d.pane()`, `d.bounds()` | The app's part of the frame / of page space, in viewport px. |
| `await d.boxOf(target, {frame})` → `{x, y, width, height}` | Where a target is on the recorded frame, in frame (viewport) px: the space of `d.moveTo`, `d.drag` and `page.mouse`. Takes a Locator from any frame (top page, content frame, a split's side frame, a `frameLocator` chain), a selector (content frame; `{frame:'chrome'}` for the top page) or a rect. Corrects for `uiZoom`, which Playwright's child-frame boxes miss. `d.box` is the same call. Every driver call that takes a target or coordinates goes through it. |
| `d.moveTo(x, y, {ms})` / `d.moveTo(target, {ms, at})`, `d.drag(points, {ms, frame})` | Coordinates are frame px; a target (or a drag point given as a target) is resolved through `d.boxOf` to its centre; `at: [x, y]` (fractions of the box) points elsewhere, e.g. a corner clear of a button's label. |
| `await d.waitFor(fn, arg, {frame = 'content', timeout, polling})` | `waitForFunction` in a frame (a Playwright Frame, `'content'` or `'chrome'`) that also fires in an off-screen frame: Chromium stops animation frames in a cross-origin frame off screen (a preloaded split), where Playwright's default rAF polling never fires. Child frames poll every 100 ms; the top page keeps rAF. The engine's own waits do the same (`waitInFrame`). |
| `d.lane(0)` | Closing the lane also removes the lane log (`d.hud(..., {pos:'lane'})`) and the lane terminal (`d.term`); a HUD at another position stays. |

Pure helpers exported from `lib/stage.mjs` for scripts and tests:
`cameraFor(rect, view, {scale, pad, min, max, pane, bounds})`,
`unionRect(rects)`, `rectInside(r, g, margin)`, `wipeSplitFor(rect, width)`,
`wipeDividerX(p, width)`, `compareLayout(view, subject, {gap, labelH, maxScale})`,
`legiblePx(z, px = 26)`.

### Publish a demo into the site

`make demo-publish NAME=<name>` — equivalently `node engine/demo.mjs
demos/<name> --publish`, or `demo {action: "publish", name: "<name>"}` from the
MCP tool; all three run `engine/lib/publish.mjs` — promotes a rendered demo's gitignored
`out/<name>.webm` into the assets `<ModeVideo/>` references —
no hand-run ffmpeg recipes:

```bash
make demo-publish NAME=vhs-spiral
```

| Asset | Path | How |
|-------|------|-----|
| clip | `site/static/video/<name>.webm` | copied verbatim; not committed on `main` (see below) |
| captions | `site/static/video/<name>.vtt` | copied **only** when an `out/<name>.vtt` sidecar exists; skipped silently for a silent demo |
| poster | `site/static/img/<name>-poster.webp` | what is on screen at 2 s, or at `"poster": <seconds>` in demo.json, scaled to 960 wide. filmcut leaves that picture beside the film (`out/<name>-poster.jpg`); without it (the ffmpeg renderer) it is taken from the film, always at 2 s |
| README/GitHub animation | `site/static/img/<name>-demo.webp` | **only** with `"animation": true` in demo.json: 8fps, 720 wide, infinite loop. Without it, one published earlier is removed |

For players that do not show a WebM, `"mp4": true` in demo.json has filmcut write `out/<name>.mp4` in the same run
([how, and what it costs](filmcut/README.md#the-mp4)). It is not published here; the ffmpeg renderer makes none and says so.

The source is `out/<demo.json name>.webm`; the published files are named after
the demo directory. A missing `out/<name>.webm` (or a missing ffmpeg) fails loud (nonzero exit, `run 'make demo
NAME=<name>' first`) and writes nothing — each artifact is rendered to a temp
file and moved into place only after every render succeeds, so a partial run
never leaves a stale poster or webp behind, and a re-run overwrites
deterministically. The command prints the ready-to-paste embed:

```jsx
<ModeVideo src="/video/<name>.webm" poster="/img/<name>-poster.webp" label="..." />
```

The clip itself is not committed on `main`: `go install` downloads the whole
repository and refuses more than 500 MB, so the site's videos live on the
`site-media` branch and `site/media.commit` names the commit in use. Put the
clip there, then commit `site/media.commit` with the other assets:

```bash
cd site && npm run media -- publish video/<name>.webm
```

`npm run build` and `npm start` fetch the pinned videos into `site/static/`;
`npm run media` does only that. A video in `site/static/` that differs from the
pinned one is never replaced without `--force`.

Verify the final-mux graph construction and the real ffmpeg output:

```bash
make demo-engine-test    # unit: constructed ffmpeg argv (overlay, loudnorm, one-encode, inspect geometry)
make demo-mux-check      # integration: brand pixels + EBU R128 loudness on a fixture
make demo-inspect-check  # integration: --inspect contact-sheet PNG + read-only over a fixture
make demo-assemble-check # integration: the ci-fixture assembled by ffmpeg
make filmcut-test        # unit: the one-pass renderer (Rust)
make demo-filmcut-check  # integration: the ci-fixture assembled by filmcut, the default
make demo-publish-check  # integration: --publish poster/webp geometry + nothing written on failure
```

`demo-mux-check` runs real ffmpeg on a synthetic fixture and loud-skips when
ffmpeg is absent; its loudness leg uses real edge-tts VO when available (the
-16 LUFS target is calibrated for speech).

`demos/vhs-spiral/` is the reference demo for a two-act story: "Join lobby"
on a working copy of the Orbit Arcade showcase ignores clicks, three replayed
blind guesses (`attempts/*.json`, each edit really applied) fail, then the same
assistant fixes it in one pass through the real proxy. `demos/debug-to-e2e/`
shows the panel receipts end to end (report, steps, "Verified · issues N → 0")
and runs generated Playwright tests red on an untouched copy of the app, green
on the fix. Both use a per-demo copy of a showcase app (see their
`upstream.mjs`), so takes never edit `showcase/`.

## Files

| File | Role | Committed |
|------|------|-----------|
| `genbundle/main.go` | Prints `scripts.GetCombinedScript()` — the real injected bundle | yes |
| `page.html` | Sample dashboard markup with an `<!--AGNT_BUNDLE-->` marker | yes |
| `capture.mjs` | Builds the page, serves it over http, drives each mode, captures PNG + webm | yes |
| `bundle.html`, `.serve/`, `videos/` | Generated artifacts | no (gitignored) |

Output PNGs/GIFs land in `site/static/img/` and are committed.

Prereqs: `npm i -D playwright && npx playwright install chromium`, plus `ffmpeg`
for the GIF step.
