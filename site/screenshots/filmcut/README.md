# filmcut

Cuts a demo film from its recorded takes in one pass, with one picture in memory.
The demo engine (`../engine`) writes the manifest and runs it; it is off unless
`AGNT_DEMO_RENDERER=filmcut` is set.

```bash
make filmcut          # needs cargo, a C compiler, libvpx-dev and libturbojpeg0-dev
make filmcut-test
```

`FILMCUT_LIBS=<folder>` links the static archives in `<folder>/lib` instead of the
system's libraries.

## Commands

| Command | Does |
|---|---|
| `filmcut measure <film.json>` | the length and start of each segment, encoding nothing |
| `filmcut last <film.json> <out.jpg>` | the last picture of the film, as a JPEG |
| `filmcut cut <film.json> <out.webm>` | the film, as silent VP9 |

Each prints one JSON report: `seconds`, `segments` (`id`, `start`, `seconds`), and
for `cut` also `still` (spans in which nothing moves), `encoded` (pictures) and
`bytes`.

## Manifest

Paths are relative to the manifest. An unknown field is an error.

```json
{
  "width": 1920, "height": 1080, "fps": 30,
  "band": 100, "ground": "#171310",
  "segments": [
    {"id": "intro", "take": "intro.webm", "cuts": [[0, 2.5], [4, 9]]},
    {"id": "hook", "take": "fix-frames/frames.ffconcat", "cuts": [[3, 5]], "push": 1.07}
  ],
  "overlays": [
    {"picture": "caption-0.png", "x": 660, "y": 999, "opacity": 1, "during": [[3, 5]]}
  ],
  "effort": {"crf": 33, "cpuUsed": 5, "realtime": true, "threads": 4, "lag": 0},
  "stillSeconds": 0.6
}
```

- **take**: a WebM of VP8 or VP9, or an ffconcat list of JPEG pictures with their
  durations (what the engine's screencast capture leaves).
- **cuts**: the parts of the take to show, in its seconds; all of it without them.
- **push**: zoom slowly in to this scale over the segment.
- **full**: the take is a picture of the whole frame, band included (a card).
- **band**: a strip of `ground` at the foot; takes are fitted above it.
- **overlays**: transparent PNGs laid on 1:1, in order, during the given film seconds.

Text is never drawn here: the engine has the browser draw captions, cards and logos.
