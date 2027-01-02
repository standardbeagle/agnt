# filmcut

Cuts a demo film from its recorded takes in one pass, with a few pictures in memory
however long it is, and mixes its sound if the manifest has any.
The demo engine (`../engine`) writes the manifest and runs it, unless
`AGNT_DEMO_RENDERER=ffmpeg` is set.

```bash
make filmcut          # needs cargo, a C compiler, libvpx-dev, libturbojpeg0-dev and libopus-dev
make filmcut-test
```

`FILMCUT_LIBS=<folder>` links the static archives in `<folder>/lib` instead of the
system's libraries.

## Commands

| Command | Does |
|---|---|
| `filmcut measure <film.json>` | the length and start of each segment, encoding nothing |
| `filmcut last <film.json> <out.jpg>` | the last picture of the film, as a JPEG |
| `filmcut cut <film.json> <out.webm>` | the film: VP9, and Opus when the manifest has a `sound` |

Each prints one JSON report: `seconds`, `segments` (`id`, `start`, `seconds`), and
for `cut` also `still` (spans in which nothing moves), `encoded` (pictures), `bytes`,
`spent` and `peakMemory`. `cutShort` lists the takes that are cut short (below); it is left out when there are none.

## What a film costs

`spent` has the seconds of the run (`clock`) and of each phase: `sound`, `reading` (and decoding takes),
`scaling`, `overlays`, `still` (finding still spans), `encoding` and `writing`. `peakMemory` is in bytes, and
left out where the system does not tell it (it is read from `/proc`).

The sound, the pictures (reading to still spans) and the encoder each have a thread, and the encoder has
helpers of its own (`effort.threads`). So the phases together take longer than the clock. A phase's seconds
include the time its thread waits for a processor, not the time it waits for another phase.

At most two drawn pictures wait for the encoder. A take has a picture and a decoder in memory only while its segment is
drawn. What grows with the film is its sound while it is mixed: 23 MB a minute, and half as much again for the limiter.
The encoded pictures wait in memory until the sound is done, which takes a second or two.

## What stops a film

An error ends the run with a message that names the file, and leaves neither a film nor a part of one
(while it works, `cut` writes to `<out>.<process id>.part`; only a killed run leaves that behind). Before
the sound is mixed, `cut` opens every overlay and every picture of its frame lists. It refuses:

- a picture that is missing, half written or of another kind;
- a voice line that can still be heard at the end of the film (within 50 dB of its peak). Effects and music
  are cut off there;
- a film of more than an hour.

**A take cut short**, a WebM that ends inside one of its parts or before the size it gives, is still used. It
then ends one picture step after the last picture that was saved, not at the length the file says. A line on
stderr and `cutShort` in the report (`take`, `ends`, and `lost`, which is null when the file does not say how long
it was; seconds) tell what is missing. A cut that reaches into the lost part is an error.

## Using the film

**Colours.** A film is BT.601 in limited range, made from sRGB pictures. The WebM says so (matrix,
range, primaries, transfer), and so does its VP9 stream (matrix and range). BT.601 is what JPEG
pictures and recorded takes already have, so nothing is converted; a take that says it has another
matrix is refused. An MP4 made with ffmpeg takes the four labels over. Keep all four: Chromium shows
an HD MP4 that names only its matrix up to 39 of 255 levels off.

**Held pictures.** A picture that stays is one long frame, of up to a second. Players show it
right, and land on it when they jump into it. ffmpeg's `-ss` does not: it gives the *next* picture,
up to a second late. Have ffmpeg fill the gaps, with the film's own frame rate:

```bash
ffmpeg -i film.webm -vf fps=30 ... film.mp4                                  # -ss is exact in this one
ffmpeg -i film.webm -vf fps=30,trim=start=22.4 -frames:v 1 still.webp        # a still straight from the WebM
```

Use the filter, not `-r 30`, which can make the film longer at its end.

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
  "sound": {
    "voice": {"lines": [{"file": "vo-n1.mp3", "at": 2.2}], "lufs": -16, "truePeakDb": -1.5},
    "bed": {"file": "bed.wav", "gainDb": -9.5, "fadeIn": 0.6, "fadeOut": 1.8,
            "duck": {"threshold": 0.005, "ratio": 1.7, "attackMs": 25, "releaseMs": 600, "knee": 3}},
    "effects": {"gainDb": 0, "events": [{"name": "click", "file": "click.wav", "at": 4.1}]},
    "limiter": {"limit": 0.84, "attackMs": 5, "releaseMs": 60}
  },
  "effort": {"crf": 33, "cpuUsed": 5, "realtime": true, "threads": 4},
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
- **sound**: MP3 or WAV files, mono or stereo, at film seconds. The whole voice is
  measured (EBU R128) and gets one gain. `bed` is music, looped to the film's length
  and turned down while the voice speaks; a fade of 0 is none; `bed` and `limiter` may be null. The film
  gets it as Opus, stereo at 128 kbit/s. The values come from the engine's `filmSound`
  (`../engine/lib/render-ffmpeg.mjs`).

Text is never drawn here: the engine has the browser draw captions, cards and logos.
