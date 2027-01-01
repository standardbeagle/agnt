---
name: narrated-demo
description: "Write, voice, render and review a narrated agnt demo video with the scripted engine in site/screenshots (demo.json + segment .mjs). Use when: demo video, narrated walkthrough, product film, rewrite a demo script, change the narration voice, a demo fails the pacing lint, a video needs to work shared on its own."
---

# Narrated demo videos

The engine lives in `site/screenshots/engine/` and is documented in `site/screenshots/README.md` (read it for the driver API). A demo is `site/screenshots/demos/<name>/demo.json` plus `segments/*.mjs`. Docs embed `/video/<name>.webm`, so keep directory names. This skill covers making a demo good, not the API.

## Before you film: the user's rules

- **Fix it, don't film it** (2026-12-17: "don't demo anything that is fixable so fix it"). Close every fixable gap in agnt first, say honestly what can't be fixed, and never film a feature that doesn't exist.
- **The user sees it first** (2026-12-16). Make a new showcase with them, and the promotional cut after. Publishing a film needs their yes.
- **Their taste outranks the judges' score.** Don't shorten the narration to please a panel (2026-12-24: the conciseness "is killing the phrasing").
- **No internal remarks** on screen or in the narration (2026-12-23). Replace them with text written by astra or neon.

## 1. The script: assume the viewer knows nothing

Every video gets shared alone, muted or not, by someone who has never heard of agnt. Write for that viewer.

1. **Open with context, on motion.** The first line says what we are looking at: *"Your AI coding assistant just built this power-grid dashboard."* Then the hook: *"It looks finished. Then you click Incidents."* No still frame in the first 2 s (`d.push` a slow drift).
2. **Say what agnt is the first time it is named,** in plain words: *"agnt wraps your AI coding tools, and gives them an augmented view of the browser and your build output."* The user approved this line; how it appears on screen is not fixed. A `d.badge('agnt', '…', {mode: 'stamp', at: 'bottom'})` is one option (keep it off the app's header and controls); small headers naming the two panes work too.
3. **Describe what the viewer sees and what should have happened.** A bug is invisible to someone who doesn't know the app: *"The incident panel should slide in at the right edge of the screen. Instead, it opens in the middle of the page, stuck under the charts."* Back it with labels: red "opens mid-page, under the charts", then amber "should be: a panel at the right edge" (`d.label(…, {only: true})`).
4. **Name each agnt feature as it appears; never assume the viewer knows the feature set.** "agnt's responsive mode resizes the live page to phone widths", "agnt's design audit scores the look: contrast, type and spacing", "agnt can simulate …".
5. **Ground it in the hard edge cases,** the ones nobody can reproduce by hand: *"agnt can also simulate the hard edge cases: here, an overloaded network in the middle of an emergency."* Then say why it matters: *"Operators would trust stale data."*
6. **Explain causes and fixes in plain words.** "A CSS transform on the main area traps the panel inside it", "Claude adds a status check and a retry with backoff". Not selector soup.
7. **Never call the AI "agent".** The voice says "agnt" as "agent", so the AI is "your coding assistant", "Claude" or "the AI". The pacing lint fails on it. Lane and HUD titles too ("Claude · via agnt").
8. **Tagline with weight** (a default, not a user rule; one caption landing on the end card works too): one way is to split it across the cut so the cut is the hesitation before the last word. `"agnt. <#0.15#> Give your AI"` said on the last shot (`d.say(id, {wait: false, breathMs: 0})` with a slow push, then `d.mark('tagline')` once it resolves), `"endAt": "mark:tagline+0.08"` on that segment, and `"eyes."` on the end card (`"at": "card-outro+0.05"`, `"minimax": {"vol": 1.4}`). Target about 0.4 s of audible silence before the last word: a hesitation, not a pregnant pause (0.8 s+ reads as a new sentence). If the segment's script ends right at the mark, hold ~0.6 s of footage after it, or the recorder stops before the voice ends and the last word overlaps (lint `vo-overlap`). Without `endAt` the take runs on through teardown and the gap balloons to ~1.1 s. `<#0.15#>` after "agnt." gives ~0.45 s, since MiniMax adds ~0.3 s at a full stop. The phrase must make sense on its own and pay off the video's story ("Your AI sees what … broke." for an error that reached the AI by itself). A whole tagline with pauses needs a card longer than 3 s. **End the cut-off half with `...`** (`"Your AI sees what you..."`): with no closing punctuation MiniMax often adds a made-up syllable ("what you dud", "get the spied").
9. **No unexplained visible defects.** Viewers notice every glitch on screen. Each visible bug is either one the video names, finds with agnt and fixes, or it is removed. Never claim agnt found a bug its checks don't detect; if a real bug class is missing, add the check to agnt (that is how `diagnoseLayoutIssues` got `content-spill`). Watch for artefacts of the film's own `uiZoom`: 1.5 on 1920 makes the page 1280 CSS px wide, so fixed-width tiles and charts spill into neighbouring columns. `hero-pulse-ops` names and fixes that spill on camera; `chaos-testing/upstream.mjs` removes it in the demo's working copy because its story is elsewhere. Never edit `showcase/` for a single demo.
10. **Keep it honest.** On-screen numbers come from real measurements through the real daemon and proxy; the take throws when a measured proof does not hold. Never hard-code audit numbers: read them live and assert direction or target. Framing lines ("just built this dashboard") are fine; claims about what agnt did are not framing.

Extra description costs time: the hero went 87 s to 117 s. Spend it on context and on naming features; cut adjectives and repeated beats instead.

## 2. The voice

House voice (approved 2026-12-06): MiniMax `English_captivating_female1`, G3 settings.

```json
"narration": {
  "provider": "minimax",
  "voice": "English_captivating_female1",
  "minimax": {"model": "speech-2.8-hd", "speed": 1.15, "pitch": -1, "timbre": -10},
  "segments": [ … ]
}
```

- Needs `MINIMAX_API_KEY` in the environment, never in demo.json. From BeagleTerm: `beaglectl secret run MINIMAX_AUTH_TOKEN -- …` and map it to `MINIMAX_API_KEY`. Pipe it to a remote host on stdin, never in argv.
- **Pauses:** `<#0.6#>` inside a line (0.01–10 s). MiniMax honours it; captions and edge-tts never see it.
- **Per-line overrides:** `"minimax": {"vol": 1.4}` on a segment. Do NOT slow or lower-pitch a line for gravitas: speed < 1 with pitch −2 came out grainy and slow. Use a pause and a little volume instead.
- **Tone (approved 2026-12-22, `component-states` round 8 is the reference):** a story with a point of view, not a list of points.
  - Open on a hook with a turn in it: *"Looks great. <#0.2#> Now watch Export."*
  - Give a beat of backstory: why the problem happens, or who it hurts.
  - Add two to four short asides per film, in plain words: *"That's not subtle."* *"Your call."* Never at the cost of a fact, and never about something the film doesn't show.
  - Put `<#0.15#>` to `<#0.3#>` right before the surprise, the number or the turn, not at every full stop.
  - Set `"minimax": {"emotion": "happy"}` on payoffs (the fix holds, F to A) and `"calm"` on caveats, risks and questions. Leave most lines without one: the contrast is what the ear hears.
  - **Talk, don't write copy (user, 2026-12-24).** One person showing a friend something they like: whole sentences, contractions, connecting words, the reason before the action. *"Let's start with the moths, because honestly, they're the best thing on here"*, not *"The moths. To the top."* Clipped fragments kill the phrasing. Give context before the first click, and let the film run longer rather than trim a line.
  - **Name the real thing (user, 2026-12-24).** *"All the features on the rest of the page still work, like the number of tickets remaining for each show"*, not *"everything works like it did before"*. Swap "everything", "the changes" and "it works" for the band, the count or the size on screen.
  - When you change a line in a finished film, fit the picture to the line. Takes are paced to the voice, so re-record the footage when a line changes; don't only remix the audio.
- Every take is cached in `out/.work/cache`, keyed on text and all settings, so re-renders are free and keep the approved read. MiniMax varies take to take; delete the cache entry for a fresh read.
- Captions are timed per sentence and split to fit the band; they keep the "agnt" spelling.
- `"insufficient balance"` (1008) with a valid key means the key's account has no pay-as-you-go credit (an expired plan's key keeps listing voices). The key's JWT payload has a `CreateTime`: check it to tell an old key from a new one.

To audition voices or settings, synthesize the same four lines per candidate, level them all to −16 LUFS (`loudnorm=I=-16:TP=-1.5`) and put them on one page with the current voice first. Change one setting per variant.

## 3. Render and review

- **Render on a runner, never the hub, one demo at a time, booked:** `fleet-run hold --kind job --cores 4 --mem 2G -- node engine/demo.mjs demos/<name>` with `AGNT_DEMO_STRICT=1`. Parallel renders on a loaded box stretch takes and fail the pacing lint. Run `make filmcut` first: the engine cuts films with it. `AGNT_DEMO_RENDERER=ffmpeg` does without, but needs 3G and up to twice the time for a Hi-DPI film; figures are in `site/screenshots/README.md`. Demos sharing an upstream or proxy port must be serialised (flock the ports).
- **Strict pacing lint must be clean.** It fails on: silence > 2.5 s, a still cold open, a caption before its beat, an outro card longer than the demo's `maxOutro` (3 s default; a looping README film may want 5 s so the install command reads), a voice line running past the end (`vo-cut`), a line starting over the previous one (`vo-overlap`), and "agent" in narration. Read `out/<name>.timing.txt`; fix the script, not the lint.
- **Look at it:** a contact sheet (`ffmpeg -i X.webm -vf "fps=12/DUR,scale=640:-1,tile=4x3" -frames:v 1 sheet.jpg`), frames at each new beat (`-vf "fps=30,select='gte(t,SEC)'"`; `-ss` gives the next picture), loudness (`-af ebur128`, target −16 LUFS integrated), and the `.vtt`.
- **Transcribe the finished sound** with a speech recogniser and compare it with the script word for word, above all the tagline. The captions come from the script, so they look right when the voice is wrong.
- **Show the user,** in their browser through a loopback range-capable static server (video seeking needs HTTP Range; `python -m http.server` stalls). Iterate on their ear: you cannot hear the voice.
- Update the demo's page in `site/docs/demos/<name>.md` when the story changes.

## 4. Engine changes

Extend `engine/test/` for any engine change (`node --test engine/test/index.mjs` on a runner; the hub lacks playwright) and document it in `site/screenshots/README.md`. MiniMax lives in `lib/tts-minimax.mjs` (request, subtitles, pauses) and `lib/tts-minimax-worker.mjs` (the HTTP child); the voice is chosen by `narrationTTS` in `lib/assemble.mjs`.
