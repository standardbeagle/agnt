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
| `filmcut cut <film.json> <out.webm>` | the film: VP9, and Opus when the manifest has a `sound`; its `mp4` and its `poster` when the manifest names them |
| `filmcut lengths <sound>...` | `{"seconds": [...]}`: how long MP3 and WAV files are, in their order |

The first three print one JSON report: `seconds`, `segments` (`id`, `start`, `seconds`), and
for `cut` also `still` (spans in which nothing moves), `encoded` (pictures), `bytes`,
`spent` and `peakMemory`. The engine keeps the report of a film's cut as `whole-report.json`, beside
the manifest (`whole-film.json`) in the demo's `out/.work`. `cutShort` lists the takes that are cut short (below); it is left out when there are none.

## What a film costs

`spent` has the seconds of the run (`clock`) and of each phase: `sound`, `reading` (and decoding takes),
`scaling`, `overlays`, `still` (finding still spans), `encoding`, `mp4` (handing pictures to ffmpeg and waiting for it)
and `writing`. `peakMemory` is in bytes and without ffmpeg's; it is left out where the system does not tell it (it is
read from `/proc`).

The sound, the pictures (reading to still spans) and the encoder each have a thread, and the encoder has
helpers of its own (`effort.threads`). So the phases together take longer than the clock. A phase's seconds
include the time its thread waits for a processor, not the time it waits for another phase.

At most two drawn pictures wait for each encoder. A take has a picture and a decoder in memory only while its segment is
drawn. What grows with the film is its sound while it is mixed: 23 MB a minute, and half as much again for the limiter.
The encoded pictures wait in memory until the sound is done, which takes a second or two.

## What stops a film

An error ends the run with a message that names the file, and leaves no film, MP4 or poster, nor a part of one
(while it works, `cut` writes to `<out>.<process id>.part`; only a killed run leaves that behind). Before
the sound is mixed, `cut` opens every overlay and every picture of its frame lists. It refuses:

- a picture that is missing, half written or of another kind;
- a voice line that can still be heard at the end of the film (within 50 dB of its peak). Effects and music
  are cut off there;
- a voice line or an effect that is more than 10 s longer than the film. It is read no further than that. Music may be
  longer, and is read a second past the film's end; `lengths` refuses a file of more than an hour;
- an `attackMs` or `releaseMs` below 0;
- a poster at a time the film does not have;
- a film of more than an hour.

An MP4 needs `ffmpeg` on the `PATH`, with libx264; without it the film stops, too.

**A take cut short**, a WebM that ends inside one of its parts or before the size it gives, is still used. It
then ends one picture step after the last picture that was saved, not at the length the file says. A line on
stderr and `cutShort` in the report (`take`, `ends`, and `lost`, which is null when the file does not say how long
it was; seconds) tell what is missing. A cut that reaches into the lost part is an error.

## Using the film

**Colours.** A film is BT.601 in limited range, made from sRGB pictures. The WebM says so (matrix,
range, primaries, transfer), and so does its VP9 stream (matrix and range). BT.601 is what JPEG
pictures and recorded takes already have, so nothing is converted; a take that says it has another
matrix is refused, whether its WebM container says so or its VP9 stream. filmcut's MP4 has the same four labels, and one made from the WebM with ffmpeg takes them over. Keep all four: Chromium shows
an HD MP4 that names only its matrix up to 39 of 255 levels off.

**Held pictures.** In the WebM a picture that stays is one long frame, of up to a second (the MP4 has one per tick). Players show it
right, and land on it when they jump into it. ffmpeg's `-ss` does not: it gives the *next* picture,
up to a second late. Have ffmpeg fill the gaps, with the film's own frame rate:

```bash
ffmpeg -i film.webm -vf fps=30 ... film.mp4                                  # -ss is exact in this one
ffmpeg -i film.webm -vf fps=30,trim=start=22.4 -frames:v 1 still.webp        # a still straight from the WebM
```

Use the filter, not `-r 30`, which can make the film longer at its end.

## The MP4

It is made by one ffmpeg process, which gets the drawn pictures through a pipe and the mixed sound from a file while
filmcut cuts the film. So the finished film is not decoded again, and the MP4 is encoded from the pictures themselves, not
from the WebM. Decided on 2 January 2027, with the summit film (`asks-with-buttons`, 93 s, 1080p), 3 cores booked on a
busy 32-core machine, one run each:

| H.264 from | Encoder | Processor time | Memory | Size | PSNR, SSIM |
|---|---|---|---|---|---|
| the finished WebM (as before) | x264 `slow` | 108 s | 1361 MB | 28.2 MB | 43.1 dB, 0.9939 |
| the finished WebM | x264 `medium` | 74 s | 1312 MB | 28.1 MB | 43.1 dB, 0.9939 |
| the drawn pictures | x264 `medium` | 91 s | 604 MB | 19.8 MB | 46.5 dB, 0.9973 |
| the drawn pictures | x264 `faster` | 71 s | 459 MB | 18.0 MB | 45.6 dB, 0.9966 |
| **the drawn pictures** | **x264 `veryfast`** | **48 s** | **376 MB** | **17.5 MB** | **43.8 dB, 0.9958** |
| the drawn pictures | OpenH264, quantizer 26 | 25 s | 34 MB | 30.2 MB | 42.7 dB, 0.9939 |
| the drawn pictures | OpenH264, quantizer 22 | 25 s | 33 MB | 46.5 MB | 45.8 dB, 0.9960 |

x264 runs at `-crf 20`; from the drawn pictures with 3 threads, from the WebM with as many as it likes, as before.
Quality is every fifth picture's luma against the drawn pictures, which a lossless copy kept. The times from the drawn
pictures are of the encoder alone, and the sizes there are without the sound (about 2 MB).

**Why not in filmcut.** x264 is under the GPL and this repository under Apache 2.0, so it may be run but not linked.
OpenH264 has a licence that fits (BSD), and would save about 23 s of processor time and 340 MB a film. But for the picture
that `veryfast` gives it needs about twice the file (between the two rows above), which every viewer loads; and it brings 85,000 lines
of C++ and assembly to build. It would also need an MP4 writer and an AAC encoder, which were not tried. Handing the
pictures to ffmpeg is under 50 lines (`src/mp4.rs`). Look at it again if ffmpeg goes from the machines that make films.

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
  "stillSeconds": 0.6,
  "poster": {"file": "poster.jpg", "at": 2},
  "mp4": "film.mp4"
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
- **poster**: the film's picture at this second, captions and all, as a JPEG.
- **mp4**: the film as an MP4, too: H.264 with a picture per tick, and AAC at 160 kbit/s.

Text is never drawn here: the engine has the browser draw captions, cards and logos.
