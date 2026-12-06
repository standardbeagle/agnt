import {stripPauses} from './tts-minimax.mjs';
// Pacing lint and the timing report, run at assembly.
//
// Every check here is pure (numbers in, findings out) so it is unit-tested
// without ffmpeg; assemble.mjs gathers the inputs (voice-over intervals, sound
// effect times, frozen-picture spans from ffmpeg freezedetect, recorded marks)
// and prints the report. A finding is {level: 'warn'|'error', code, at, msg}.
// By default every finding is a warning; `"lint": {"strict": true}` in
// demo.json (or AGNT_DEMO_STRICT=1) turns them into a failed render.
//
// Checks:
//   dead-air     a span longer than maxGap (2.5 s) with no voice, no sound
//                effect and a frozen picture. A `d.hold(reason, ms)` mark
//                excuses the span it covers.
//   cue-early    a narration line that declares `beat: "<mark>"` starts more
//                than 0.4 s before that mark: the caption names something
//                the picture has not shown yet.
//   outro-long   the closing card runs longer than maxOutro (3 s), or the
//                picture runs on more than maxOutro after the last word. Both
//                use the one threshold. The card's length is its whole time on
//                screen, voiced or not (the house rule caps a closing card,
//                not its silence); the last word is the end of the last voice
//                line wherever it falls, so a line said over the card moves
//                it into the card. Only checked when the video ends on a card.
//   cold-open    a frozen picture inside the first 2 s: a video has to open on
//                motion.
//   agent-word   narration says "agent" for the AI. The voice pronounces the
//                product name agnt as "agent", so the two collide; say "your
//                coding assistant", "the AI" or "Claude".
//   vo-cut       a voice line runs past the end of the video and is cut off.
//   vo-overlap   a voice line starts before the previous one has finished
//                (beyond the ~0.15 s of silence at the edges of a take), so
//                the two talk over each other.

export const LINT_DEFAULTS = Object.freeze({maxOverlap: 0.15, maxGap: 2.5, cueLead: 0.4, maxOutro: 3, hookWindow: 2, minFreeze: 0.6});

// The lint thresholds a demo renders with: the defaults, overridden by the
// spec's `lint` block (e.g. {"maxOutro": 5} for a longer closing card).
export const lintOptions = (spec = {}) => ({...LINT_DEFAULTS, ...(spec.lint || {})});

// Merge [a, b] intervals.
export const mergeIntervals = (xs) => {
  const s = xs.filter(([a, b]) => b > a).map(([a, b]) => [a, b]).sort((p, q) => p[0] - q[0]);
  const out = [];
  for (const iv of s) {
    const last = out[out.length - 1];
    if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]);
    else out.push(iv);
  }
  return out;
};

// [0, total] minus the given intervals.
export const complement = (xs, total) => {
  const out = [];
  let t = 0;
  for (const [a, b] of mergeIntervals(xs)) {
    if (a > t) out.push([t, Math.min(a, total)]);
    t = Math.max(t, b);
  }
  if (t < total) out.push([t, total]);
  return out.filter(([a, b]) => b - a > 1e-6);
};

// Parse ffmpeg freezedetect output (stderr at -v info) into [start, end] spans.
// A freeze still open at the end of the stream runs to `total`.
export const parseFreezes = (stderr, total) => {
  const spans = [];
  let open = null;
  for (const line of String(stderr).split('\n')) {
    let m = line.match(/freeze_start:\s*([\d.]+)/);
    if (m) { open = parseFloat(m[1]); continue; }
    m = line.match(/freeze_end:\s*([\d.]+)/);
    if (m && open !== null) { spans.push([open, parseFloat(m[1])]); open = null; }
  }
  if (open !== null) spans.push([open, total]);
  return spans;
};

// Dead air: time that has no voice, no effect (each effect counts for
// `sfxWindow` seconds around it) and a frozen picture, in runs longer than
// maxGap, minus spans a hold excuses.
export const deadAir = ({total, vo = [], sfx = [], freezes = [], holds = []}, {maxGap = LINT_DEFAULTS.maxGap, sfxWindow = 0.5} = {}) => {
  const motion = complement(freezes, total);
  const busy = [...vo, ...sfx.map((t) => [t - sfxWindow, t + sfxWindow]), ...motion, ...holds];
  return complement(busy, total).filter(([a, b]) => b - a > maxGap);
};

// Silences between voice lines (and at the head/tail), longest first.
export const voGaps = (vo, total) => complement(vo, total).map(([a, b]) => ({from: a, to: b, dur: b - a}))
  .sort((p, q) => q.dur - p.dur);

const r1 = (x) => x.toFixed(1);

// Run every check. Inputs:
//   total       timeline length (s)
//   lines       [{id, at, dur, text, beatAt?}]  voice lines (beatAt resolved)
//   sfx         [seconds]
//   freezes     [[a, b]] frozen-picture spans
//   holds       [[a, b]] excused spans
//   outro       {start, dur} of the closing card, or null
export const lintTimeline = ({total, lines = [], sfx = [], freezes = [], holds = [], outro = null}, opts = {}) => {
  const o = {...LINT_DEFAULTS, ...opts};
  const findings = [];
  const add = (code, at, msg) => findings.push({level: 'warn', code, at, msg});
  const vo = lines.map((l) => [l.at, l.at + l.dur]);

  for (const [a, b] of deadAir({total, vo, sfx, freezes, holds}, {maxGap: o.maxGap})) {
    add('dead-air', a, `${r1(b - a)}s with no voice, no sound and a still picture (${r1(a)}s-${r1(b)}s); ` +
      'cut it, add motion, or excuse it with d.hold(reason, ms)');
  }
  for (const l of lines) {
    if (typeof l.beatAt === 'number' && l.at < l.beatAt - o.cueLead) {
      add('cue-early', l.at, `${l.id} starts ${r1(l.beatAt - l.at)}s before its picture beat (${r1(l.beatAt)}s): ` +
        `"${stripPauses(l.text).slice(0, 48)}"`);
    }
  }
  if (outro) {
    if (outro.dur > o.maxOutro + 0.05) add('outro-long', outro.start, `closing card runs ${r1(outro.dur)}s (max ${o.maxOutro}s)`);
    const lastWord = Math.max(0, ...vo.map(([, b]) => b));
    if (lines.length && total - lastWord > o.maxOutro + 0.05) {
      add('outro-long', lastWord, `${r1(total - lastWord)}s of picture after the last word (max ${o.maxOutro}s)`);
    }
  }
  for (const [a, b] of freezes) {
    if (a < o.hookWindow && b - a >= o.minFreeze) {
      add('cold-open', a, `still picture at ${r1(a)}s-${r1(Math.min(b, total))}s: open on motion (d.push / a coldopen segment)`);
      break;
    }
  }
  const byStart = [...lines].sort((p, q) => p.at - q.at);
  for (let i = 1; i < byStart.length; i++) {
    const p = byStart[i - 1], l = byStart[i];
    if (l.at < p.at + p.dur - o.maxOverlap) {
      add('vo-overlap', l.at, `${l.id} starts ${r1(p.at + p.dur - l.at)}s before ${p.id} ends: the lines talk over each other; ` +
        'move it later, or make the shot outlast the line (for a split tagline, footage past the endAt mark)');
    }
  }
  for (const l of lines) {
    if (l.at + l.dur > total + 0.05) {
      add('vo-cut', l.at, `${l.id} ends at ${(l.at + l.dur).toFixed(1)}s, after the video ends (${total.toFixed(1)}s): shorten the line or start it earlier`);
    }
    if (/\bagents?\b/i.test(l.text)) {
      add('agent-word', l.at, `${l.id} says "agent": the voice reads agnt as "agent" too; call the AI "your coding assistant", "the AI" or "Claude"`);
    }
  }
  return findings.sort((p, q) => p.at - q.at);
};

// A plain-text timing report: the timeline, the voice lines with their gaps,
// the effects, and the findings.
export const formatReport = ({name, total, timeline = [], lines = [], sfx = [], findings = [], music = null}) => {
  const out = [];
  out.push(`timing report · ${name} · ${r1(total)}s`);
  out.push('  segments: ' + timeline.map((t) => `${t.id} ${r1(t.start)}-${r1(t.start + t.dur)}`).join(' | '));
  let prev = 0;
  for (const l of [...lines].sort((a, b) => a.at - b.at)) {
    const gap = l.at - prev;
    out.push(`  ${l.id.padEnd(5)} ${r1(l.at).padStart(5)}-${r1(l.at + l.dur).padEnd(5)} gap ${r1(gap).padStart(4)}s  ${stripPauses(l.text).slice(0, 60)}`);
    prev = l.at + l.dur;
  }
  if (lines.length) out.push(`  tail after last word: ${r1(total - prev)}s`);
  const counts = {};
  for (const e of sfx) counts[e.name] = (counts[e.name] || 0) + 1;
  out.push('  sound: ' + (music ? `bed ${music} · ` : 'no bed · ') +
    (Object.keys(counts).length ? Object.entries(counts).map(([k, v]) => `${k}×${v}`).join(' ') : 'no effects'));
  if (!findings.length) out.push('  lint: clean');
  for (const f of findings) out.push(`  ${f.level === 'error' ? 'FAIL' : 'warn'} ${f.code.padEnd(10)} ${f.msg}`);
  return out.join('\n');
};
