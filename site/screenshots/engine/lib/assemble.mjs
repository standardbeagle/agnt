// Assembly: decides what the film is — how long each segment runs and where it
// starts, where marks, narration, captions, effects and the wordmark fall, and
// whether the pacing holds. A renderer (render-ffmpeg.mjs) makes the pictures and
// the file. Generalized from narrate-assemble.mjs; that one-shot script stays
// untouched.
import {TTS_ATTEMPTS, edgeTTSVerdict, retryDelayMs, sleepSync} from './retry.mjs';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {resolveSayAnchor, speakWord, voiceFiles} from './narration.mjs';
import {checkVideoRange, cueTime, engineLaunch, frameScale, isTall, raiseHint, readyWaits, ffReport, readJSON, writeJSON, ttsKey} from './util.mjs';
import {DEFAULT_CARD_BRAND} from './cards.mjs';
import {minimaxSettings, runMiniMaxTTS, stripPauses} from './tts-minimax.mjs';
import {audioSettings, ensureAudioAssets, tidySfx} from './audio.mjs';
import {formatReport, lintOptions, lintTimeline, mergeIntervals} from './pacing.mjs';
import {closeBrowser, launchTracked} from './procs.mjs';
import {chooseRenderer} from './filmcut.mjs';
export {BRAND_POSITIONS, buildFinalMuxArgs, cachedMezz, enableExpr, finalVideoArgs, resolveBrand} from './render-ffmpeg.mjs';
// playwright (and its chromium browser) is imported lazily inside assemble(),
// only when a demo has at least one `card` segment. A demo built entirely from
// pre-recorded cli/browser takes assembles with ffmpeg alone — which is what
// lets the CI smoke run `--assemble-only` with no Chrome installed.

// --- content-keyed assembly cache seams -------------------------------------
// Both generate expensive artifacts (edge-tts audio, splice+normalize encodes)
// only on a miss. The actual generation is an injected `run` seam so unit tests
// can count invocations without ever spawning edge-tts or ffmpeg. A corrupt or
// unreadable cache entry falls through to a miss (regenerate); it is never a
// hard error. Cache writes are best-effort. Cache is per-demo + unbounded — out/
// is gitignored and hand-cleanable, so there is no eviction machinery.

// Run edge-tts for one line. Fails loud with its stderr, exit status or kill
// signal, and the line — a bare execFileSync throw hid why lines failed
// intermittently (service 403/429, supervisor kill).
// A transient failure (the service's 403/429/503, a dropped socket) is retried
// up to TTS_ATTEMPTS times with bounded backoff; a kill signal or a bad voice
// or argument fails at once (edgeTTSVerdict).
export const runEdgeTTS = (voice, rate, spoken, mp3Out, srtOut, spawn = spawnSync, {sleep = sleepSync, baseMs = 2000, log = (m) => process.stderr.write(m + '\n')} = {}) => {
  for (let attempt = 1; ; attempt++) {
    const r = spawn('edge-tts',
      ['--voice', voice, '--rate', rate, '--text', spoken, '--write-media', mp3Out, '--write-subtitles', srtOut],
      {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']});
    if (r.error) throw new Error(`edge-tts could not start: ${r.error.message}`);
    const verdict = edgeTTSVerdict(r);
    if (verdict === 'ok') return;
    const why = `edge-tts failed (${r.signal ? 'signal ' + r.signal : 'exit ' + r.status})`;
    if (verdict === 'fatal' || attempt >= TTS_ATTEMPTS) {
      throw new Error(`${why}${verdict === 'fatal' ? ', not retried' : `, gave up after ${attempt} attempts`} ` +
        `voice=${voice} rate=${rate} text="${spoken.slice(0, 60)}"\n${(r.stderr || '').trim()}`);
    }
    const wait = retryDelayMs(attempt + 1, {baseMs});
    log(`[edge-tts] "${spoken.slice(0, 40)}": attempt ${attempt} ${why}; retrying in ${wait} ms`);
    sleep(wait);
  }
};

// Synthesize one narration line (mp3 + srt) with a hit skipping edge-tts.
export const cachedTTS = (voice, rate, spoken, {cacheDir, mp3Out, srtOut}, deps) => {
  const {run, existsSync = fs.existsSync, copyFile = fs.copyFileSync, log = console.log} = deps;
  const key = ttsKey(voice, rate, spoken);
  const short = key.slice(0, 12);
  const cMp3 = path.join(cacheDir, key + '.mp3');
  const cSrt = path.join(cacheDir, key + '.srt');
  if (existsSync(cMp3) && existsSync(cSrt)) {
    try {
      copyFile(cMp3, mp3Out);
      copyFile(cSrt, srtOut);
      log(`  cache hit  tts ${short}`);
      return {mp3: mp3Out, srt: srtOut};
    } catch { /* corrupt/unreadable cache → fall through and regenerate */ }
  }
  log(`  cache miss tts ${short}`);
  run(voice, rate, spoken, mp3Out, srtOut);
  try { copyFile(mp3Out, cMp3); copyFile(srtOut, cSrt); } catch { /* cache write best-effort */ }
  return {mp3: mp3Out, srt: srtOut};
};

// The cache identity and synth seam for a demo's narration voice. edge-tts
// (the default) keys on voice + rate; MiniMax keys on every sound setting, so
// changing speed, pitch or timbre re-synthesizes. `edge` is injectable for tests.
// `line` (a narration segment) may override MiniMax settings for itself.
export const narrationTTS = (narration, {edge = runEdgeTTS, minimax = runMiniMaxTTS} = {}, line) => {
  if ((narration.provider || 'edge') === 'minimax') {
    const settings = minimaxSettings(narration, line);
    return {voice: 'minimax\0' + JSON.stringify(settings), rate: '',
      run: (_v, _r, spoken, mp3Out, srtOut) => minimax(settings, spoken, mp3Out, srtOut)};
  }
  return {voice: narration.voice, rate: narration.rate, run: edge};
};

// Keep-range endpoint grammar: "start" | "end" | "mark:<name>[+|-<seconds>]".
// A keep range [a, b] keeps footage from a to b; everything else in the take
// (e.g. scripted-agent latency) is spliced out. Mark names carry ':' so the
// walkthrough driver's per-step marks ("step:2") are addressable; the offset
// suffix stays unambiguous because '+'/'-' are not in the name charset.
export const endpointSec = (tok, marks, takeDur) => {
  if (tok === 'start') return 0;
  if (tok === 'end') return takeDur;
  const m = tok.match(/^mark:([A-Za-z0-9_:-]+)([+-][\d.]+)?$/);
  if (!m) throw new Error(`bad keep endpoint: ${tok}`);
  const e = marks.find((x) => x.name === m[1]);
  if (!e) throw new Error(`missing mark ${m[1]}`);
  return e.tMs / 1000 + (m[2] ? parseFloat(m[2]) : 0);
};

// A segment's endAt ("mark:<name>[+|-<sec>]") as a tail-trim length in seconds.
export const endAtSec = (seg, marks, takeDur) => {
  if (!/^mark:/.test(seg.endAt)) throw new Error(`segment ${seg.id}: endAt must be "mark:<name>[+|-<sec>]", got ${seg.endAt}`);
  const sec = endpointSec(seg.endAt, marks, takeDur);
  // A mark a hair past the last frame (the recorder stops as the script ends)
  // means the take already ends there: clamp. Further out is a script bug.
  if (!(sec > 0) || sec > takeDur + 0.5) {
    throw new Error(`segment ${seg.id}: endAt ${seg.endAt} = ${sec.toFixed(2)}s, outside the ${takeDur.toFixed(2)}s take`);
  }
  return Math.min(sec, takeDur);
};

// The tail trim a segment's mezzanine gets, in SPLICED time (normalize
// applies it after the keep ranges are joined). endAt names a take mark, so
// on a spliced segment it is carried through the keep ranges (mapTakeTime);
// an endAt in footage the splice removed fails loud. Without keep it is the
// take time, as before; without endAt the segment's own trimSeconds stands.
export const segmentTrimSec = (seg, marks, takeDur) => {
  if (!seg.endAt) return seg.trimSeconds;
  const sec = endAtSec(seg, marks, takeDur);
  if (!seg.keep?.length) return sec;
  const pieces = keepPieces(seg.keep, marks, takeDur);
  const local = mapTakeTime(sec, {pieces});
  if (local === null) throw new Error(`segment ${seg.id}: endAt ${seg.endAt} (${sec.toFixed(2)}s of the take) falls in footage its keep ranges cut away`);
  return local;
};

// Narration anchor grammar: "<seg-id>" (segment start), "<seg-id>+<sec>",
// "<seg-id>+end" (right-aligned: the line ENDS ~1s before the segment does), or
// "<seg-id>+mark:<name>[+|-<sec>]" — anchored to a recorded mark, e.g. the
// walkthrough driver's "step:2". `seg` is the timeline entry (start/dur),
// `specSeg` the demo.json segment, `marks` that segment's recorded events.
//
// Mark times are TAKE-relative while the timeline is mezzanine-relative. On a
// spliced segment `map` ({pieces, trimSeconds}, see mapTakeTime) carries the
// mark through the keep ranges, the way a coldopen's `at` is mapped; a mark
// the splice cut away fails loud. Without a map a spliced segment rejects mark
// anchors rather than drift. A tail-trimmed one rejects only anchors past the
// trim.
export const narrationAnchorSec = (tok, dur, seg, specSeg, marks, map = null) => {
  const m = tok.match(/^([A-Za-z0-9_-]+)(?:\+(end|[\d.]+|mark:[A-Za-z0-9_:-]+(?:[+-][\d.]+)?))?$/);
  if (!m) throw new Error(`bad narration anchor: ${tok}`);
  if (!seg) throw new Error(`narration anchor ${m[1]} not a segment`);
  if (!m[2]) return seg.start + 0.4;
  if (m[2] === 'end') return Math.max(seg.start + 0.4, seg.start + seg.dur - dur - 1.0);
  if (!m[2].startsWith('mark:')) return seg.start + parseFloat(m[2]);

  if (specSeg?.keep?.length && !map?.pieces) {
    throw new Error(`narration anchor ${tok}: segment ${m[1]} declares keep ranges — ` +
      'mark times are take-relative and would not line up; anchor with +<sec> instead');
  }
  const mm = m[2].match(/^mark:([A-Za-z0-9_:-]+)([+-][\d.]+)?$/);
  const e = (marks || []).find((x) => x.name === mm[1]);
  if (!e) throw new Error(`narration anchor ${tok}: missing mark ${mm[1]} in segment ${m[1]}`);
  const sec = e.tMs / 1000 + (mm[2] ? parseFloat(mm[2]) : 0);
  if (specSeg?.keep?.length) {
    const local = mapTakeTime(sec, map);
    if (local === null) {
      throw new Error(`narration anchor ${tok}: ${sec.toFixed(2)}s of segment ${m[1]}'s take falls outside its kept footage`);
    }
    return seg.start + local;
  }
  // A tail trim leaves earlier take times intact; only a line past it is lost.
  if (specSeg?.trimSeconds && sec >= specSeg.trimSeconds) {
    throw new Error(`narration anchor ${tok}: ${sec.toFixed(2)}s is past segment ${m[1]}'s trimSeconds ${specSeg.trimSeconds}`);
  }
  return seg.start + sec;
};


// --- captions ---------------------------------------------------------------

// Words a caption line should not end on: a stranded article or preposition
// reads as a cut-off sentence ("…so the" / "agent reads the").
const STRAND = new Set(['a', 'an', 'the', 'to', 'of', 'and', 'or', 'so', 'your', 'its', 'in', 'on', 'at', 'for',
  'with', 'by', 'from', 'is', 'are', 'it', 'that', 'this', 'as', 'but', 'than', 'into', 'every', 'each', 'one', 'about']);

// Choose break points for one cue: as few lines as fit maxChars, then the
// split that keeps lines near equal length, prefers clause boundaries (after
// , ; : . ? ! or a dash) and never strands an article/preposition at a line end.
export const breakLine = (text, maxChars) => {
  const words = text.split(/\s+/).filter(Boolean);
  if (text.length <= maxChars || words.length < 2) return [text];
  // Fewest lines that fit (greedy).
  let k = 0;
  for (let cur = '', i = 0; i <= words.length; i++) {
    const w = words[i];
    if (w === undefined) { if (cur) k++; break; }
    if (cur && (cur + ' ' + w).length > maxChars) { k++; cur = w; } else cur = cur ? cur + ' ' + w : w;
  }
  const lineCost = (i, j, target) => {   // words[i..j-1] as one line
    const s = words.slice(i, j).join(' ');
    if (s.length > maxChars && j - i > 1) return Infinity;
    let c = 10 * ((s.length - target) / target) ** 2;
    if (j < words.length) {
      const last = words[j - 1];
      if (/[.?!]["')]?$/.test(last)) c -= 4;
      else if (/[,;:]["')]?$|[—–-]$/.test(last) || words[j] === '—' || words[j] === '–') c -= 2.5;
      if (STRAND.has(last.toLowerCase().replace(/[^a-z']/g, ''))) c += 6;
    }
    return c;
  };
  const n = words.length;
  // Best split into exactly M lines (DP over break points).
  const solve = (M) => {
    const target = text.length / M;
    const best = Array.from({length: n + 1}, () => new Array(M + 1).fill(Infinity));
    const from = Array.from({length: n + 1}, () => new Array(M + 1).fill(-1));
    best[0][0] = 0;
    for (let m = 1; m <= M; m++) {
      for (let j = 1; j <= n; j++) {
        for (let i = m - 1; i < j; i++) {
          if (best[i][m - 1] === Infinity) continue;
          const c = best[i][m - 1] + lineCost(i, j, target);
          if (c < best[j][m]) { best[j][m] = c; from[j][m] = i; }
        }
      }
    }
    if (best[n][M] === Infinity) return null;
    const lines = [];
    for (let j = n, m = M; m > 0; m--) { const i = from[j][m]; lines.unshift(words.slice(i, j).join(' ')); j = i; }
    return {cost: best[n][M], lines};
  };
  // As few lines as fit; one extra line (at a small cost) when it avoids a
  // stranded word or lands on a clause boundary.
  const a = solve(k), b = n > k ? solve(k + 1) : null;
  const pick = b && (!a || b.cost + 3 < a.cost) ? b : a;
  return pick ? pick.lines : [text];
};

// Break long caption cues into one-line chunks, sharing the cue's time in
// proportion to characters, so a caption never wraps out of its band.
export const splitCues = (cues, maxChars) => {
  const out = [];
  for (const c of cues) {
    const chunks = breakLine(c.text, maxChars);
    if (chunks.length === 1) { out.push({...c}); continue; }
    const total = chunks.reduce((a, k) => a + k.length, 0);
    let t = c.start;
    chunks.forEach((k, i) => {
      const end = i === chunks.length - 1 ? c.end : t + (c.end - c.start) * (k.length / total);
      out.push({start: t, end, text: k});
      t = end;
    });
  }
  // Never show two cues at once: a line that starts before the previous one
  // ends (adjacent narration lines) cuts the previous one short.
  out.sort((x, y) => x.start - y.start);
  for (let i = 0; i + 1 < out.length; i++) {
    if (out[i].end > out[i + 1].start) out[i].end = Math.max(out[i].start + 0.05, out[i + 1].start);
  }
  return out;
};

// --- keep ranges and take-time mapping ---------------------------------------

// The keep ranges of a take as [a, b] seconds, dropping slivers the splice
// drops too (< 0.2 s).
export const keepPieces = (keep, marks, takeDur) => (keep || [])
  .map(([f, t]) => [endpointSec(f, marks, takeDur), endpointSec(t, marks, takeDur)])
  .filter(([a, b]) => b - a >= 0.2);

// Map a take-relative time to the segment's mezzanine time: through the keep
// pieces when the take was spliced, cut off by trimSeconds. null = cut away.
export const mapTakeTime = (sec, {pieces = null, trimSeconds = 0} = {}) => {
  let t = sec;
  if (pieces && pieces.length) {
    let acc = 0, hit = null;
    for (const [a, b] of pieces) {
      if (sec >= a && sec <= b) { hit = acc + sec - a; break; }
      acc += b - a;
    }
    if (hit === null) return null;
    t = hit;
  }
  if (trimSeconds && t > trimSeconds) return null;
  return t;
};

// A line said (d.say) on a spliced take: how far into the spoken line the
// splice cuts (its keep piece ends before the line does), or null.
export const sayCutInside = (id, dur, timeline, marksById, mapById) => {
  for (const t of timeline) {
    const m = (marksById.get(t.id) || []).find((e) => e.name === 'say:' + id);
    const pieces = m && mapById.get(t.id)?.pieces;
    if (!pieces?.length) continue;
    const sec = m.tMs / 1000;
    const piece = pieces.find(([a, b]) => sec >= a && sec <= b);
    if (piece && sec + dur > piece[1] + 0.05) return piece[1] - sec;
  }
  return null;
};

// Rewrite cue text back to the script's spelling ("agnt" is voiced as
// "agent", "TenantId" as "Tenant I D"). Cues are mapped word for word onto the
// script: each script word stands for the words the voice said for it
// (speakWord), so the spoken word counts must agree. MiniMax sometimes drops
// the space after a full stop ("browser.This"), so a cue word is also split
// where sentence punctuation runs straight into a capital letter (a dot that
// starts the word, as in ".NET", or stands inside an abbreviation, as in
// "I.D.", ends no sentence). A script
// word whose spoken words straddle two cues goes to the cue its first spoken
// word is in. If the counts still disagree, a full stop run straight into a
// lowercase word is tried as a break too ("visible.agent's": the voice says
// agnt as "agent", lowercase); a domain such as github.com stays one word
// whenever the counts already agree. When neither split agrees the cues keep
// the voice's spelling and onMismatch says so.
const CUE_SPLIT = /\s+|(?<=\S[.!?])(?=[A-Z](?!\.))/;
const CUE_SPLIT_LOOSE = /\s+|(?<=[a-z][.!?])(?=[a-z](?!\.))/i;
const cueWordsWith = (re) => (text) => text.trim().split(re).filter(Boolean);
export const restoreCueSpelling = (cues, scriptText, onMismatch = () => {}) => {
  const orig = stripPauses(scriptText).trim().split(/\s+/).filter(Boolean);
  // ends[k]: the spoken-word index just past script word k.
  const ends = [];
  for (const w of orig) ends.push((ends.at(-1) || 0) + speakWord(w).split(/\s+/).length);
  const spoken = ends.at(-1) || 0;
  const count = (fn) => cues.reduce((s, c) => s + fn(c.text).length, 0);
  let cueWords = cueWordsWith(CUE_SPLIT);
  const total = count(cueWords);
  if (total !== spoken) {
    const loose = cueWordsWith(CUE_SPLIT_LOOSE);
    if (count(loose) !== spoken) {
      onMismatch(`captions keep the voice's spelling: ${total} spoken words vs ${spoken} for the script`);
      return cues;
    }
    cueWords = loose;
  }
  let at = 0, k = 0;
  return cues.map((c) => {
    at += cueWords(c.text).length;
    const from = k;
    // A script word belongs here when its first spoken word does.
    while (k < orig.length && (k ? ends[k - 1] : 0) < at) k++;
    return {...c, text: orig.slice(from, k).join(' ')};
  }).filter((c) => c.text); // a cue holding only the tail of a split word
};

// The tagline breaks over the cut to the closing card ("agnt. Give your AI" /
// "eyes."). Burned in, the one word left under the card reads as a leftover, so
// the caption before the cut carries the whole sentence and the card has none.
// The sidecar keeps the spoken timing.
export const joinTagline = (cues, cardRanges) => cues.reduce((out, c) => {
  const prev = out.at(-1);
  const cut = cardRanges.find(([a, b]) => c.start >= a - 0.05 && c.start < b);
  if (cut && prev && prev.start < cut[0] && !/\s/.test(c.text.trim())) prev.text += ` ${c.text}`;
  else out.push({...c});
  return out;
}, []);

// Longest caption line, in characters, before a cue is split. In the band the
// text sits between the wordmark and logo slots (about 1220 px at 1920).
export const captionMaxChars = (spec) => spec.captionMaxChars || (spec.captionBand ? 40 : 64);

// Integrated loudness (LUFS) of an audio file via ebur128.
export const measureLufs = async (file) => {
  const stderr = await ffReport(['-i', file, '-af', 'ebur128', '-f', 'null', '-']);
  const m = (stderr || '').match(/Integrated loudness:\s*\n\s*I:\s*(-?[\d.]+)\s*LUFS/);
  if (!m) throw new Error(`could not measure loudness of ${file}`);
  return parseFloat(m[1]);
};

// --- assembly -------------------------------------------------------------------

// `dirs`: {demoDir, workDir, outDir}, and for a narrated film sayDurs, what synthNarration
// returned when it spoke the lines into workDir.
// The browser assembly launches is closed on every way out, a failed lint or a thrown step included.
export const assemble = async (spec, dirs) => {
  const browsers = [];
  try {
    return await assembleWith(spec, dirs, browsers);
  } finally {
    for (const b of browsers) await closeBrowser(b);
  }
};

// Where a finished film and what belongs to it are left.
export const outputFiles = (outDir, name) => ({webm: path.join(outDir, name + '.webm'), poster: path.join(outDir, name + '-poster.jpg'), mp4: path.join(outDir, name + '.mp4')});

// The frame the film is built on: the viewport, or `output` with the caption
// band scaled to it. k scales sizes written for a 1920-wide frame; hq (capture
// or output set) keeps intermediates near-lossless.
export const outputView = (spec) => {
  const band = spec.captionBand || 0;
  const view = {...(spec.output || spec.viewport), fps: spec.fps || 25,
    band: spec.output ? Math.round(band * spec.output.height / spec.viewport.height) : band};
  if (spec.output) view.k = frameScale(spec);
  if (spec.output || spec.capture) view.hq = true;
  return view;
};

const assembleWith = async (spec, {demoDir, workDir, outDir, sayDurs = {}}, browsers) => {
  const view = outputView(spec);
  const cacheDir = path.join(workDir, 'cache');
  fs.mkdirSync(cacheDir, {recursive: true});
  const marksById = new Map();   // seg id → recorded marks, for mark: anchors
  const mapById = new Map();     // seg id → take→mezzanine time mapping
  const renderer = chooseRenderer()({spec, view, demoDir, workDir, cacheDir});

  // Chromium draws cards, the wordmark and cold-open type. It starts when the
  // first of them is drawn, so `--assemble-only` on plain takes needs none.
  const openBrowser = async () => {
    if (browsers.length) return browsers[0];
    const {chromium} = await import('playwright');
    const waits = readyWaits(spec.setup);   // setup.browserLaunchMs, as for the takes
    browsers.push(await launchTracked(() => chromium.launch(engineLaunch(1, waits.browserLaunchMs)))
      .catch((e) => { throw new Error(`card browser launch failed ${raiseHint('browserLaunchMs', waits.browserLaunchMs)}: ${e.message}`); }));
    return browsers[0];
  };

  // --- 1. Segments: takes, then the cards and cold opens made from them ------
  const timeline = spec.segments.map((seg) => ({id: seg.id, type: seg.type, seg}));
  for (const t of timeline) {
    const seg = t.seg;
    if (seg.type === 'card' || seg.type === 'coldopen') continue;
    const marksPath = path.join(workDir, seg.id + '.json');
    const marks = fs.existsSync(marksPath) ? readJSON(marksPath).events : [];
    marksById.set(seg.id, marks);
    // endAt: end the take at a recorded mark (e.g. just after the last voice
    // line), cutting teardown footage. It resolves to a tail trim, so every
    // take-relative mark before it still lines up.
    if (seg.endAt) seg.trimSeconds = segmentTrimSec(seg, marks, await renderer.takeDur(seg));
    const pieces = seg.keep?.length ? keepPieces(seg.keep, marks, await renderer.takeDur(seg)) : null;
    mapById.set(seg.id, {pieces, trimSeconds: seg.trimSeconds || 0});
    Object.assign(t, await renderer.take(seg, pieces));
  }
  for (let i = 0; i < timeline.length; i++) {
    const t = timeline[i], seg = t.seg;
    if (seg.type === 'card') {
      const prev = timeline[i - 1];
      Object.assign(t, await renderer.card(openBrowser, seg, prev?.file ? prev : null));
    } else if (seg.type === 'coldopen') {
      const src = timeline.find((x) => x.id === seg.from);
      if (!src?.file) throw new Error(`coldopen ${seg.id}: 'from' must name a recorded segment (got ${seg.from})`);
      let startSec;
      if (typeof seg.at === 'number') startSec = seg.at;
      else {
        const takeSec = endpointSec(seg.at || 'start', marksById.get(seg.from) || [], src.dur);
        startSec = mapTakeTime(takeSec, mapById.get(seg.from));
        if (startSec === null) throw new Error(`coldopen ${seg.id}: ${seg.at} falls outside the kept footage of ${seg.from}`);
      }
      startSec = Math.max(0, Math.min(startSec, src.dur - (seg.dur || 2)));
      Object.assign(t, await renderer.coldOpen(openBrowser, seg, src, startSec));
    }
  }

  let acc = 0;
  for (const t of timeline) { t.start = acc; acc += t.dur; console.log('  seg', t.id, t.dur.toFixed(2) + 's'); }
  const totalDur = acc;
  const at = (id) => timeline.find((t) => t.id === id);
  console.log('  timeline', timeline.map((t) => `${t.id}@${t.start.toFixed(1)}`).join(' '), 'total', totalDur.toFixed(1) + 's');

  // Take marks → timeline seconds (null when the mark was cut away).
  const markTimes = (pred) => {
    const out = [];
    for (const t of timeline) {
      for (const m of marksById.get(t.id) || []) {
        if (!pred(m)) continue;
        const local = mapTakeTime(m.tMs / 1000, mapById.get(t.id));
        if (local !== null && local <= t.dur) out.push({m, at: t.start + local});
      }
    }
    return out;
  };

  // --- 2. Narration (optional) ----------------------------------------------
  // anchor grammar in narration.json: see narrationAnchorSec above.
  const voiced = [];
  if (spec.narration?.segments?.length) {
    const anchorSec = (tok, dur) => {
      const id = tok.split('+')[0];
      return narrationAnchorSec(tok, dur, at(id), spec.segments.find((s) => s.id === id), marksById.get(id), mapById.get(id));
    };
    const parseSRT = (file) => {
      const txt = fs.readFileSync(file, 'utf8').replace(/\r/g, '');
      const cues = [];
      for (const block of txt.split('\n\n')) {
        const m = block.match(/(\d+):(\d+):([\d.,]+)\s+-->\s+(\d+):(\d+):([\d.,]+)\n([\s\S]+)/);
        if (!m) continue;
        cues.push({
          start: (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3].replace(',', '.')),
          end: (+m[4]) * 3600 + (+m[5]) * 60 + parseFloat(m[6].replace(',', '.')),
          text: m[7].trim().replace(/\n/g, ' '),
        });
      }
      return cues;
    };
    for (const n of spec.narration.segments) {
      const {mp3, srt} = voiceFiles(workDir, n.id);
      const dur = sayDurs[n.id];
      if (!(dur > 0)) throw new Error(`narration ${n.id}: it was not spoken before the film is assembled (synthNarration)`);
      let cues = parseSRT(srt);
      cues = restoreCueSpelling(cues, n.text, (m) => console.warn(`  narration ${n.id}: ${m}`));
      const lineAt = n.at ? anchorSec(n.at, dur) : resolveSayAnchor(n.id, timeline, marksById, spec.segments, mapById);
      if (!n.at) {
        const cut = sayCutInside(n.id, dur, timeline, marksById, mapById);
        if (cut) console.warn(`  narration ${n.id}: a keep cut lands ${cut.toFixed(2)}s into the line; the voice runs on over the next kept footage`);
      }
      let beatAt;
      if (n.beat) {
        const hit = markTimes((m) => m.name === n.beat || m.name === 'beat:' + n.beat)[0];
        if (!hit) throw new Error(`narration line ${n.id}: beat '${n.beat}' names no recorded mark (drop it with d.beat('${n.beat}'))`);
        beatAt = hit.at;
      }
      voiced.push({...n, mp3, dur, at: lineAt, beatAt, cues: splitCues(cues, captionMaxChars(spec))});
    }
  }

  // --- 3. Captions -----------------------------------------------------------
  let vtt = 'WEBVTT\n\n';
  const burned = [];
  for (const v of voiced) {
    for (const c of v.cues) {
      vtt += `${cueTime(v.at + c.start)} --> ${cueTime(v.at + c.end)}\n${c.text}\n\n`;
      burned.push({start: v.at + c.start, end: v.at + c.end, text: c.text});
    }
  }

  // --- 4. Sound: music bed + effects ----------------------------------------
  const aset = audioSettings(spec);
  let audio = null;
  const sfxEvents = [];
  if (voiced.length && (aset.music || aset.sfx)) {
    const assets = ensureAudioAssets(path.join(cacheDir, 'audio'));
    audio = {duckDb: aset.duckDb, sfxGainDb: aset.sfxGainDb, sfx: []};
    if (aset.music) {
      const lufsFile = assets.bed + '.lufs.json';
      let bedLufs;
      try { bedLufs = readJSON(lufsFile).lufs; } catch { bedLufs = await measureLufs(assets.bed); writeJSON(lufsFile, {lufs: bedLufs}); }
      audio.bed = {file: assets.bed, gainDb: aset.musicLufs - bedLufs};
    }
    if (aset.sfx) {
      for (const {m, at: tt} of markTimes((mm) => mm.name.startsWith('sfx:'))) sfxEvents.push({name: m.name.slice(4), at: tt});
      // A soft whoosh on every cut into a card or out of a cold open.
      timeline.forEach((t, i) => {
        if (i > 0 && t.type === 'card') sfxEvents.push({name: 'whoosh', at: Math.max(0, t.start - 0.18)});
        if (t.type === 'coldopen') sfxEvents.push({name: 'whoosh', at: Math.max(0, t.start + t.dur - 0.25)});
      });
      audio.sfx = tidySfx(sfxEvents, totalDur).map((e) => ({...e, file: assets.sfx[e.name]}));
    }
  }

  // --- 5. Wordmark: the product name on screen whenever it is spoken ---------
  const brandName = spec.cardBrand?.name || DEFAULT_CARD_BRAND.name;
  const nameRe = new RegExp(`\\b${brandName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
  let wordmark = null;
  if (spec.wordmark !== false && view.band > 0 && !isTall(view) && voiced.length) {
    const ranges = [];
    for (const v of voiced) for (const c of v.cues) if (nameRe.test(c.text)) ranges.push([Math.max(0, v.at + c.start - 0.2), v.at + c.end + 0.7]);
    wordmark = {name: brandName, ranges: mergeIntervals(ranges)};
  }

  const cardRanges = timeline.filter((t) => t.type === 'card').map((t) => [t.start, t.start + t.dur]);
  const film = {timeline, totalDur, voiced, cues: joinTagline(burned, cardRanges), cardRanges, wordmark, audio};
  await renderer.overlays(openBrowser, film);
  await browsers[0]?.close();

  // --- 6. Join, lint, finish --------------------------------------------------
  const lintOpts = lintOptions(spec);
  const freezes = await renderer.join(film, lintOpts.minFreeze);
  const holds = markTimes((m) => m.name.startsWith('hold:')).map(({m, at: tt}) => [tt, tt + (m.durMs || 0) / 1000]);
  const last = timeline[timeline.length - 1];
  const findings = lintTimeline({
    total: totalDur, lines: voiced, sfx: (audio?.sfx || []).map((e) => e.at), freezes, holds,
    outro: last && last.type === 'card' ? {start: last.start, dur: last.dur} : null,
  }, lintOpts);
  const strict = spec.lint?.strict === true || process.env.AGNT_DEMO_STRICT === '1';
  if (strict) findings.forEach((f) => { f.level = 'error'; });
  const report = formatReport({name: spec.name, total: totalDur, timeline, lines: voiced, sfx: audio?.sfx || [], findings,
    music: audio?.bed ? `${aset.musicLufs} LUFS, ducked ${aset.duckDb} dB` : null});
  console.log(report);
  fs.mkdirSync(outDir, {recursive: true});
  fs.writeFileSync(path.join(outDir, spec.name + '.timing.txt'), report + '\n');
  writeJSON(path.join(outDir, spec.name + '.timing.json'), {
    total: totalDur, timeline: timeline.map(({id, type, start, dur}) => ({id, type, start, dur})),
    lines: voiced.map(({id, at: a, dur, text, beatAt}) => ({id, at: a, dur, text, beatAt})),
    sfx: audio?.sfx?.map(({name, at: a}) => ({name, at: a})) || [], freezes, holds, findings,
  });
  if (strict && findings.length) throw new Error(`pacing lint failed (${findings.length} finding(s)); see the timing report above`);

  const {webm: out, poster, mp4} = outputFiles(outDir, spec.name);
  // Not every renderer makes these, and an earlier film's must not pass for this one's.
  for (const f of [poster, mp4]) fs.rmSync(f, {force: true});
  if (voiced.length) fs.writeFileSync(path.join(outDir, spec.name + '.vtt'), vtt);
  await renderer.finish(film, {webm: out, poster, mp4});
  checkVideoRange(out);
  console.log('assembled', out, totalDur.toFixed(1) + 's' + (voiced.length ? '' : ' (silent)'));
  return {out, vtt: voiced.length ? path.join(outDir, spec.name + '.vtt') : null, findings};
};
