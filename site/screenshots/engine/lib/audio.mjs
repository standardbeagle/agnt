// Original, synthesized sound for the demo videos: a quiet music bed and a
// handful of restrained UI effects. Everything here is generated sample by
// sample from code in this file (no downloaded or sampled audio), so the
// soundtrack is royalty-free by construction and byte-identical on every
// render.
//
//   music bed : 96 bpm, 8 bars (20 s) that loop seamlessly. Warm pad chords
//               (Dmaj7 - Bm7 - Gmaj7 - Asus), a soft sub pulse, a muted kick and
//               a faint shaker. No melody, so it never fights the voice.
//   effects   : click (cursor press), whoosh (wipe / lane / cut), chime (a
//               verified result), thud (a failure verdict), pop (a neutral
//               reveal), tick (a counter step), scratch (a record stopped by
//               hand: the story changes direction).
//
// The mix (lib/assemble.mjs buildFinalMuxArgs) loops the bed under the whole
// timeline, ducks it under the voice with a sidechain compressor, and places
// each effect at the time of the mark that asked for it.
import fs from 'node:fs';
import path from 'node:path';

export const SAMPLE_RATE = 48000;
// Bump when the synthesis changes, so cached renders of the bed regenerate.
export const AUDIO_VERSION = 3;

// --- small DSP helpers ------------------------------------------------------

// Deterministic white noise (LCG), so a render never changes between runs.
export const noise = (seed = 1) => {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s / 4294967296) * 2 - 1;
  };
};

const midiHz = (m) => 440 * Math.pow(2, (m - 69) / 12);
const TAU = Math.PI * 2;

// One-pole low-pass state: y += a * (x - y).
const lpCoef = (hz, sr) => 1 - Math.exp(-TAU * hz / sr);

// Encode float stereo (or mono) channels in [-1, 1] as a 16-bit PCM WAV.
export const encodeWav = (channels, sr = SAMPLE_RATE) => {
  const n = channels[0].length, ch = channels.length;
  const buf = Buffer.alloc(44 + n * ch * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * ch * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(ch, 22);
  buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * ch * 2, 28); buf.writeUInt16LE(ch * 2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * ch * 2, 40);
  let o = 44;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < ch; c++) {
      const v = Math.max(-1, Math.min(1, channels[c][i]));
      buf.writeInt16LE(Math.round(v * 32767), o); o += 2;
    }
  }
  return buf;
};

// Scale channels so the absolute peak is `peak`.
const normalizePeak = (channels, peak) => {
  let m = 0;
  for (const c of channels) for (let i = 0; i < c.length; i++) m = Math.max(m, Math.abs(c[i]));
  if (m > 0) for (const c of channels) for (let i = 0; i < c.length; i++) c[i] *= peak / m;
  return channels;
};

export const peakOf = (channels) => {
  let m = 0;
  for (const c of channels) for (let i = 0; i < c.length; i++) m = Math.max(m, Math.abs(c[i]));
  return m;
};

// --- music bed --------------------------------------------------------------

export const BED = {bpm: 96, bars: 8, beatsPerBar: 4};
export const bedSeconds = () => BED.bars * BED.beatsPerBar * 60 / BED.bpm;

// Two bars per chord. MIDI note numbers, low to high; [0] is the root.
const CHORDS = [
  [50, 57, 61, 64, 66],   // Dmaj9-ish: D A C# E F#
  [47, 54, 57, 62, 64],   // Bm7(add11): B F# A D E
  [43, 50, 54, 59, 62],   // Gmaj7: G D F# B D
  [45, 52, 55, 59, 62],   // A7sus: A E G B D
];

// Render the bed: stereo float channels, exactly bedSeconds() long, written
// circularly so the tail of the last chord wraps onto the head and the loop
// point is seamless.
export const renderBed = (sr = SAMPLE_RATE) => {
  const N = Math.round(bedSeconds() * sr);
  const L = new Float32Array(N), R = new Float32Array(N);
  const beat = 60 / BED.bpm;
  const add = (i, l, r) => { const k = ((i % N) + N) % N; L[k] += l; R[k] += r; };

  // Pad: each chord tone as three detuned voices of a soft (sine + 2 weak
  // harmonics) wave, slow attack, long release that overlaps the next chord.
  const chordLen = 2 * BED.beatsPerBar * beat;
  const att = 0.9, rel = 1.6;
  CHORDS.forEach((notes, ci) => {
    const t0 = ci * chordLen;
    const len = chordLen + rel;
    const n0 = Math.round(t0 * sr), nLen = Math.round(len * sr);
    notes.forEach((m, vi) => {
      const f = midiHz(m);
      const voices = [-7, 0, 7].map((cents, k) => ({
        f: f * Math.pow(2, cents / 1200),
        ph: (vi * 0.37 + k * 0.21) * TAU,
        pan: k === 0 ? 0.25 : k === 2 ? 0.75 : 0.5,
      }));
      const amp = (m < 48 ? 0.75 : 1) * 0.16;
      for (let j = 0; j < nLen; j++) {
        const t = j / sr;
        const env = t < att ? Math.sin((t / att) * Math.PI / 2) ** 2
          : t < chordLen ? 1
          : Math.max(0, 1 - (t - chordLen) / rel) ** 2;
        if (env <= 0) continue;
        const trem = 1 - 0.08 * (0.5 + 0.5 * Math.sin(TAU * 0.18 * (t0 + t) + vi));
        let l = 0, r = 0;
        for (const v of voices) {
          const p = v.ph + TAU * v.f * t;
          const s = Math.sin(p) + 0.18 * Math.sin(2 * p) + 0.06 * Math.sin(3 * p);
          l += s * (1 - v.pan); r += s * v.pan;
        }
        const a = amp * env * trem / 3;
        add(n0 + j, l * a, r * a);
      }
    });
  });

  // Sub pulse: the chord root an octave down, a soft pluck on beat 1 and on
  // the "and" of 2 of every bar.
  const pluck = (t0, hz, amp, dur = 0.9) => {
    const n0 = Math.round(t0 * sr), n = Math.round(dur * sr);
    for (let j = 0; j < n; j++) {
      const t = j / sr;
      const env = Math.min(1, t / 0.012) * Math.exp(-t / 0.32);
      const s = Math.sin(TAU * hz * t) + 0.12 * Math.sin(TAU * 2 * hz * t);
      add(n0 + j, s * amp * env, s * amp * env);
    }
  };
  // Muted kick: a pitch-dropping sine with a quick decay.
  const kick = (t0, amp) => {
    const n0 = Math.round(t0 * sr), n = Math.round(0.22 * sr);
    let ph = 0;
    for (let j = 0; j < n; j++) {
      const t = j / sr;
      const f = 46 + 40 * Math.exp(-t / 0.035);
      ph += TAU * f / sr;
      const s = Math.sin(ph) * Math.exp(-t / 0.08);
      add(n0 + j, s * amp, s * amp);
    }
  };
  // Shaker: high-passed noise, short envelope, alternating pan.
  const rnd = noise(7);
  const shaker = (t0, amp, pan) => {
    const n0 = Math.round(t0 * sr), n = Math.round(0.07 * sr);
    let lp = 0;
    const a = lpCoef(4000, sr);
    for (let j = 0; j < n; j++) {
      const t = j / sr;
      const x = rnd();
      lp += a * (x - lp);
      const hp = x - lp;
      const env = Math.min(1, t / 0.006) * Math.exp(-t / 0.022);
      add(n0 + j, hp * amp * env * (1 - pan), hp * amp * env * pan);
    }
  };
  const totalBeats = BED.bars * BED.beatsPerBar;
  for (let b = 0; b < totalBeats; b++) {
    const t = b * beat;
    const bar = Math.floor(b / BED.beatsPerBar), inBar = b % BED.beatsPerBar;
    const root = CHORDS[Math.floor(bar / 2)][0] - 12;
    if (inBar === 0) pluck(t, midiHz(root), 0.22);
    if (inBar === 1) pluck(t + beat / 2, midiHz(root), 0.14, 0.6);
    if (inBar === 0 || inBar === 2) kick(t, 0.20);
    shaker(t + beat / 2, 0.05, b % 2 ? 0.35 : 0.65);
  }

  // Gentle stereo low-pass on the sum, to keep the bed warm and out of the
  // speech band's top end.
  const a = lpCoef(2400, sr);
  for (const c of [L, R]) {
    // Two passes around the loop so the filter state at the loop point is
    // already settled (no click at the seam).
    let y = 0;
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < N; i++) { y += a * (c[i] - y); if (pass) c[i] = y; }
    }
  }
  return normalizePeak([L, R], 0.5);
};

// --- effects ----------------------------------------------------------------

// Each effect renders to stereo float channels at a fixed peak. The peaks set
// the effect's level against a voice normalized to -16 LUFS (true peak about
// -1.5 dBFS): they are meant to be felt more than heard.
export const SFX = {
  // A soft, short tick for a cursor press.
  click: (sr) => {
    const n = Math.round(0.06 * sr), L = new Float32Array(n);
    const rnd = noise(11);
    let lp = 0;
    const a = lpCoef(2500, sr);
    for (let i = 0; i < n; i++) {
      const t = i / sr, x = rnd();
      lp += a * (x - lp);
      L[i] = (x - lp) * Math.exp(-t / 0.0025) * 0.6 + Math.sin(TAU * 1900 * t) * Math.exp(-t / 0.012) * 0.5;
    }
    return normalizePeak([L, L.slice()], 0.12);
  },
  // Band-passed noise sweeping up and back down, panned left to right.
  whoosh: (sr) => {
    const dur = 0.55, n = Math.round(dur * sr);
    const L = new Float32Array(n), R = new Float32Array(n);
    const rnd = noise(23);
    let lo = 0, band = 0;
    for (let i = 0; i < n; i++) {
      const u = i / n;
      const fc = Math.min(sr / 6, 350 + 2600 * Math.sin(Math.PI * Math.min(1, u * 1.15)) ** 1.5);
      // State-variable band-pass, Chamberlin form.
      const f = 2 * Math.sin(Math.PI * fc / sr), q = 0.9;
      const x = rnd();
      lo += f * band;
      const hi = x - lo - q * band;
      band += f * hi;
      const env = Math.sin(Math.PI * u) ** 2;
      const pan = 0.2 + 0.6 * u;
      L[i] = band * env * (1 - pan); R[i] = band * env * pan;
    }
    return normalizePeak([L, R], 0.10);
  },
  // Two bell-like notes a fifth apart: the result is in and it is good.
  chime: (sr) => {
    const dur = 1.4, n = Math.round(dur * sr);
    const L = new Float32Array(n), R = new Float32Array(n);
    const note = (t0, hz, amp, pan) => {
      const n0 = Math.round(t0 * sr);
      for (let i = n0; i < n; i++) {
        const t = (i - n0) / sr;
        const env = Math.min(1, t / 0.004) * Math.exp(-t / 0.38);
        const s = (Math.sin(TAU * hz * t) + 0.22 * Math.sin(TAU * 2.76 * hz * t) * Math.exp(-t / 0.08)) * amp * env;
        L[i] += s * (1 - pan); R[i] += s * pan;
      }
    };
    note(0, 1046.5, 1, 0.42);
    note(0.10, 1568.0, 0.8, 0.58);
    return normalizePeak([L, R], 0.16);
  },
  // A low, soft thump with a falling pitch: a failure verdict lands.
  thud: (sr) => {
    const n = Math.round(0.45 * sr), L = new Float32Array(n);
    const rnd = noise(31);
    let ph = 0, lp = 0;
    const a = lpCoef(300, sr);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const f = 48 + 70 * Math.exp(-t / 0.06);
      ph += TAU * f / sr;
      lp += a * (rnd() - lp);
      L[i] = Math.sin(ph) * Math.exp(-t / 0.13) + lp * 2.5 * Math.exp(-t / 0.03);
    }
    return normalizePeak([L, L.slice()], 0.30);
  },
  // A neutral reveal: a short, rounded blip.
  pop: (sr) => {
    const n = Math.round(0.12 * sr), L = new Float32Array(n);
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const f = 620 + 260 * Math.exp(-t / 0.02);
      ph += TAU * f / sr;
      L[i] = Math.sin(ph) * Math.min(1, t / 0.003) * Math.exp(-t / 0.03);
    }
    return normalizePeak([L, L.slice()], 0.09);
  },
  // A counter step: tiny and high.
  tick: (sr) => {
    const n = Math.round(0.03 * sr), L = new Float32Array(n);
    for (let i = 0; i < n; i++) { const t = i / sr; L[i] = Math.sin(TAU * 2600 * t) * Math.exp(-t / 0.005); }
    return normalizePeak([L, L.slice()], 0.05);
  },
  // A needle dragged on a record: one groove (a buzzy chord with some hiss),
  // read forward, back, and forward to a stop. Its pitch and its level follow
  // the speed of the hand, so it is silent where the hand turns round.
  scratch: (sr) => {
    const dur = 0.7, n = Math.round(dur * sr), L = new Float32Array(n);
    const strokes = [[0, 0.14, 2.2], [0.14, 0.38, -3], [0.38, 0.7, 1.7]]; // [from, to, top speed]
    const rnd = noise(41);
    const saw = (hz, at) => 2 * (((hz * at) % 1 + 1) % 1) - 1;
    let at = 1, lp = 0; // seconds along the groove
    const a = lpCoef(Math.min(5200, sr / 3), sr);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const [from, to, top] = strokes.find(([, end]) => t < end) || strokes[2];
      const speed = top * Math.sin(Math.PI * (t - from) / (to - from));
      at += speed / sr;
      const groove = 0.5 * saw(196, at) + 0.35 * saw(293.7, at) + 0.25 * saw(466.2, at) + 0.45 * rnd();
      lp += a * (groove * Math.abs(speed) - lp);
      L[i] = lp;
    }
    return normalizePeak([L, L.slice()], 0.30);
  },
};
export const SFX_NAMES = Object.keys(SFX);

// Write the bed and every effect into dir (idempotent: files carrying the
// current AUDIO_VERSION are reused). Returns {bed, sfx: {name: path}}.
export const ensureAudioAssets = (dir, {sr = SAMPLE_RATE, write = fs.writeFileSync, exists = fs.existsSync} = {}) => {
  fs.mkdirSync(dir, {recursive: true});
  const bed = path.join(dir, `bed-v${AUDIO_VERSION}.wav`);
  if (!exists(bed)) write(bed, encodeWav(renderBed(sr), sr));
  const sfx = {};
  for (const name of SFX_NAMES) {
    const f = path.join(dir, `sfx-${name}-v${AUDIO_VERSION}.wav`);
    if (!exists(f)) write(f, encodeWav(SFX[name](sr), sr));
    sfx[name] = f;
  }
  return {bed, sfx};
};

// --- event list -------------------------------------------------------------

// Collapse effects of the same name that fire within `minGap` seconds of each
// other (a burst of clicks reads as one), clamp to the timeline, and sort.
export const tidySfx = (events, totalDur, minGap = 0.12) => {
  const out = [];
  const last = {};
  for (const e of [...events].sort((a, b) => a.at - b.at)) {
    if (!SFX[e.name]) throw new Error(`unknown sound effect '${e.name}' (use ${SFX_NAMES.join(', ')})`);
    if (e.at < 0 || e.at > totalDur - 0.05) continue;
    if (last[e.name] !== undefined && e.at - last[e.name] < minGap) continue;
    last[e.name] = e.at;
    out.push({name: e.name, at: +e.at.toFixed(3)});
  }
  return out;
};

// Resolved audio settings for a spec: defaults, with spec.audio overriding.
//   audio: false            → voice only (the old mix)
//   audio.music: false      → effects without the bed
//   audio.sfx: false        → bed without effects
//   audio.musicLufs         → bed level where nobody is speaking (default -30)
//   audio.duckDb            → how far the bed drops under the voice (default 10)
//   audio.sfxGainDb         → trim on the whole effects bus (default 0)
export const audioSettings = (spec) => {
  const a = spec.audio;
  if (a === false) return {music: false, sfx: false};
  const o = a && typeof a === 'object' ? a : {};
  return {
    music: o.music !== false,
    sfx: o.sfx !== false,
    musicLufs: typeof o.musicLufs === 'number' ? o.musicLufs : -30,
    duckDb: typeof o.duckDb === 'number' ? o.duckDb : 10,
    sfxGainDb: typeof o.sfxGainDb === 'number' ? o.sfxGainDb : 0,
  };
};
