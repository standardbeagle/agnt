// Assembly: uniform mezzanine segments (+ optional keep-range splicing for
// browser takes) → title cards → concat → optional edge-tts narration with
// burned + WebVTT captions. Generalized from narrate-assemble.mjs; that
// one-shot script stays untouched.
import {TTS_ATTEMPTS, edgeTTSVerdict, retryDelayMs, sleepSync} from './retry.mjs';
import {execFileSync, spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {resolveSayAnchor, speakIds, spokenText} from './narration.mjs';
import {engineLaunch, frameScale, raiseHint, readyWaits, ffAsync, ffReport, probeDur, normalize, readJSON, scalePx, writeJSON, ttsKey, mezzKey, fileFastKey} from './util.mjs';
import {buildScreencastTake, slowAnimations, slowClock, startScreencast, takeCodec} from './screencast.mjs';
import {minimaxSettings, runMiniMaxTTS, stripPauses} from './tts-minimax.mjs';
import {audioSettings, ensureAudioAssets, tidySfx} from './audio.mjs';
import {formatReport, lintOptions, lintTimeline, mergeIntervals, parseFreezes} from './pacing.mjs';
import {closeBrowser, launchTracked} from './procs.mjs';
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

// Splice+normalize one take into its mezzanine with a hit skipping the encode.
export const cachedMezz = (takeFastKey, seg, view, {cacheDir, mezzOut}, deps) => {
  const {run, existsSync = fs.existsSync, copyFile = fs.copyFileSync, log = console.log} = deps;
  const key = mezzKey(takeFastKey, seg, view);
  const short = key.slice(0, 12);
  const cMezz = path.join(cacheDir, key + '.webm');
  if (existsSync(cMezz)) {
    try {
      copyFile(cMezz, mezzOut);
      log(`  cache hit  mezz ${short}`);
      return mezzOut;
    } catch { /* corrupt/unreadable cache → fall through and regenerate */ }
  }
  log(`  cache miss mezz ${short}`);
  const store = () => {
    try { copyFile(mezzOut, cMezz); } catch { /* cache write best-effort */ }
    return mezzOut;
  };
  // An async run (the interruptible ffmpeg encode) returns a promise.
  const r = run(mezzOut);
  return r && typeof r.then === 'function' ? r.then(store) : store();
};

// The wordmark at a card's bottom right. spec.cardBrand ({name, sub}) sets it
// for demos of other products; without one it stays agnt's.
const DEFAULT_CARD_BRAND = {name: 'agnt', sub: 'dev'};
const escapeHTML = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const cardHTML = (kicker, title, sub, view, brand = DEFAULT_CARD_BRAND, cta = null) => `<!DOCTYPE html><html style="zoom:${(view.width / 1440).toFixed(4)}"><head><style>
  body { margin:0; width:1440px; height:${Math.round(view.height * 1440 / view.width)}px; background:#0f1117; color:#e6e9ef;
         font:15px -apple-system,'Segoe UI',Roboto,sans-serif; display:flex; align-items:center; }
  .wrap { padding-left:120px; max-width:1000px; }
  .kicker { color:#4f8cff; font-size:22px; font-weight:700; letter-spacing:.14em; text-transform:uppercase; margin-bottom:18px; }
  h1 { font-size:64px; line-height:1.12; margin:0 0 22px; font-weight:800; letter-spacing:-.01em; }
  .sub { color:#9aa3b2; font-size:26px; line-height:1.45; }
  .bar { position:fixed; left:0; top:0; bottom:0; width:10px; background:linear-gradient(#4f8cff,#22c55e); }
  .brand { position:fixed; right:56px; bottom:44px; color:#9aa3b2; font-size:20px; }
  .cmd { margin-top:34px; display:inline-flex; align-items:center; gap:14px; background:#161b26; border:1px solid #2c3446;
         border-radius:12px; padding:16px 26px; font:600 30px 'JetBrains Mono','DejaVu Sans Mono',monospace; color:#e6e9ef; }
  .cmd i { color:#22c55e; font-style:normal; }
  .url { margin-top:18px; color:#4f8cff; font-size:22px; font-weight:600; }
  .brand b { color:#e6e9ef; } .brand span { color:#4f8cff; }
</style></head><body><div class="bar"></div><div class="wrap">
  ${kicker ? `<div class="kicker">${kicker}</div>` : ''}<h1>${title}</h1><div class="sub">${sub}</div>
  ${cta?.cmd ? `<div class="cmd"><i>$</i>${escapeHTML(cta.cmd)}</div>` : ''}${cta?.url ? `<div class="url">${escapeHTML(cta.url)}</div>` : ''}
</div><div class="brand"><b>${escapeHTML(brand.name)}</b>${brand.sub ? `<span>·</span>${escapeHTML(brand.sub)}` : ''}</div></body></html>`;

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

// Splice a recorded take down to its keep ranges → one mezzanine file.
const spliceTake = async (seg, marks, workDir, view) => {
  const take = path.join(workDir, seg.id + '.webm');
  const takeDur = probeDur(take);
  if (!seg.keep?.length) return take;
  const pieces = [];
  for (const [i, [from, to]] of seg.keep.entries()) {
    const a = endpointSec(from, marks, takeDur);
    const b = endpointSec(to, marks, takeDur);
    if (b - a < 0.2) continue;
    const p = path.join(workDir, `${seg.id}-keep${i}.webm`);
    // A hi-res take's pieces stay near-lossless (the take codec; Matroska
    // when that is x264) until the one mezzanine encode.
    await ffAsync(['-i', take, '-ss', String(a), '-to', String(b), '-an',
      ...(view.hq ? takeCodec() : ['-c:v', 'libvpx-vp9', '-crf', '34', '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '5',
        '-row-mt', '1', '-pix_fmt', 'yuv420p']), '-r', String(view.fps), p]);
    pieces.push(p);
  }
  if (pieces.length === 1) return pieces[0];
  const lst = path.join(workDir, seg.id + '-keep.txt');
  fs.writeFileSync(lst, pieces.map((p) => `file '${p}'`).join('\n') + '\n');
  const joined = path.join(workDir, seg.id + '-spliced.webm');
  await ffAsync(['-f', 'concat', '-safe', '0', '-i', lst, '-c', 'copy', ...(view.hq ? ['-f', 'matroska'] : []), joined]);
  return joined;
};

// Burned-caption ASS style, shared by the final mux and its tests.
const SUB_STYLE = 'FontName=DejaVu Sans,FontSize=9,PrimaryColour=&H00FFFFFF,BorderStyle=4,BackColour=&HA0101317,Outline=0,Shadow=0,MarginV=22';
// Lower-left third: clear of the bundle's bottom-right toast stack and above
// the indicator bubble, so captions never cover the proof on screen. Units are
// libass's default 384x288 script space for SRT input.
const SUB_STYLES = {
  bottom: SUB_STYLE,
  'lower-left': 'FontName=DejaVu Sans,FontSize=8.5,PrimaryColour=&H00FFFFFF,BorderStyle=4,BackColour=&H90101317,Outline=0,Shadow=0,Alignment=1,MarginL=18,MarginR=150,MarginV=26',
  // The caption band (spec.captionBand): a dark strip under the picture. Bold
  // Noto Sans at ~41 px on a 1080 frame, centred between the agnt wordmark
  // slot (left) and the logo slot (right): MarginL/R reserve 70 script units
  // (350 px at 1920) on each side. MarginV centres one line in a 100 px band.
  band: 'FontName=Noto Sans,Bold=1,FontSize=11,PrimaryColour=&H00F4F6FA,BorderStyle=1,Outline=0,Shadow=0,Alignment=2,MarginL=70,MarginR=70,MarginV=7',
  top: 'FontName=DejaVu Sans,FontSize=8.5,PrimaryColour=&H00FFFFFF,BorderStyle=4,BackColour=&H90101317,Outline=0,Shadow=0,Alignment=8,MarginV=14',
};
const subStyleFor = (spec) => {
  const k = spec.narration?.captionLayout || (spec.captionBand ? 'band' : 'bottom');
  if (!SUB_STYLES[k]) throw new Error(`narration.captionLayout invalid: '${k}' (use ${Object.keys(SUB_STYLES).join(', ')})`);
  return SUB_STYLES[k];
};
// Longest caption line, in characters, before a cue is split. In the band the
// text sits between the wordmark and logo slots (about 1220 px at 1920).
// Rewrite cue text back to the script's spelling ("agnt" is voiced as
// "agent", "TenantId" as "Tenant I D"). Cues are mapped word for word onto the
// script: each script word stands for the words the voice said for it
// (speakIds), so the spoken word counts must agree. MiniMax sometimes drops
// the space after a full stop ("browser.This"), so a cue word is also split
// where sentence punctuation runs straight into a capital letter. A script
// word whose spoken words straddle two cues goes to the cue its first spoken
// word is in. If the counts still disagree, a full stop run straight into a
// lowercase word is tried as a break too ("visible.agent's": the voice says
// agnt as "agent", lowercase); a domain such as github.com stays one word
// whenever the counts already agree. When neither split agrees the cues keep
// the voice's spelling and onMismatch says so.
const CUE_SPLIT = /\s+|(?<=[.!?])(?=[A-Z])/;
const CUE_SPLIT_LOOSE = /\s+|(?<=[a-z][.!?])(?=[a-z])/i;
const cueWordsWith = (re) => (text) => text.trim().split(re).filter(Boolean);
export const restoreCueSpelling = (cues, scriptText, onMismatch = () => {}) => {
  const orig = stripPauses(scriptText).trim().split(/\s+/).filter(Boolean);
  // ends[k]: the spoken-word index just past script word k.
  const ends = [];
  for (const w of orig) ends.push((ends.at(-1) || 0) + speakIds(w).split(/\s+/).length);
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

export const captionMaxChars = (spec) => spec.captionMaxChars || (spec.captionBand ? 50 : 64);
// The single vp9 video-encode flag set the final mux uses whenever it re-encodes.
const VP9_VIDEO = ['-c:v', 'libvpx-vp9', '-crf', '33', '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '5', '-row-mt', '1'];
// Above 1080p (a demo with an `output` size) the one final encode spends the
// effort the extra pixels deserve: good-quality deadline, cpu-used 2, tiles.
const VP9_VIDEO_HI = ['-c:v', 'libvpx-vp9', '-crf', '30', '-b:v', '0', '-deadline', 'good', '-cpu-used', '2', '-row-mt', '1',
  '-tile-columns', '2', '-tile-rows', '1'];
export const finalVideoArgs = (view) => (view.hq && view.height > 1080 ? VP9_VIDEO_HI : VP9_VIDEO);
// EBU R128 single-pass loudness normalization for VO (standard web target).
const LOUDNORM = 'loudnorm=I=-16:TP=-1.5:LRA=11';

// --- brand placement ----------------------------------------------------------
// The logo never sits on the recorded product: it lives in the caption band
// (right-hand slot) when the demo has one, and otherwise shows only over card
// segments. The legacy corner positions are kept as names: with a band they
// move into the band; without one they place the logo on cards only.
// Sizes are px on a 1920-wide frame, scaled by frameScale (k) for `output`.
const BRAND_PAD = 32;
const BRAND_CORNERS = ['top-right', 'top-left', 'bottom-right', 'bottom-left'];
const brandXY = (corner, p) => ({
  'top-right': `main_w-overlay_w-${p}:${p}`,
  'top-left': `${p}:${p}`,
  'bottom-right': `main_w-overlay_w-${p}:main_h-overlay_h-${p}`,
  'bottom-left': `${p}:main_h-overlay_h-${p}`,
})[corner];
export const BRAND_POSITIONS = ['band', 'cards', ...BRAND_CORNERS];
// Band slot geometry (px on the output frame).
const BAND_LOGO_W = 150, BAND_LOGO_OPACITY = 0.6, BAND_INSET = 40;

// Resolve spec.brand into the pieces the overlay needs, or null when absent.
// A declared brand.image that is missing on disk is a hard error (no silent
// unbranded output). fileExists is injected so the check is unit-testable.
// k scales the 1920-frame sizes (brand.width included) to the output frame.
//   → {image, mode: 'band'|'cards', xy, width, opacity}
export const resolveBrand = (brand, demoDir, fileExists, band = 0, k = 1) => {
  if (!brand) return null;
  const image = path.resolve(demoDir, brand.image);
  if (!fileExists(image)) throw new Error(`brand.image not found on disk: ${image}`);
  const position = brand.position || (band ? 'band' : 'cards');
  if (!BRAND_POSITIONS.includes(position)) {
    throw new Error(`brand.position invalid: '${position}' (use ${BRAND_POSITIONS.join(', ')})`);
  }
  if (band && position !== 'cards') {
    return {image, mode: 'band', width: scalePx(Math.min(brand.width || BAND_LOGO_W, BAND_LOGO_W), k),
      opacity: Math.min(brand.opacity ?? BAND_LOGO_OPACITY, BAND_LOGO_OPACITY),
      xy: `main_w-overlay_w-${scalePx(BAND_INSET, k)}:main_h-${band}+(${band}-overlay_h)/2`};
  }
  const corner = BRAND_CORNERS.includes(position) ? position : 'top-right';
  return {image, mode: 'cards', xy: brandXY(corner, scalePx(BRAND_PAD, k)), width: scalePx(brand.width || 220, k), opacity: brand.opacity ?? 0.85};
};

// ffmpeg `enable` expression true inside any of the [a, b] ranges.
export const enableExpr = (ranges) => ranges.map(([a, b]) => `between(t,${a.toFixed(3)},${b.toFixed(3)})`).join('+');

// Scale the logo to width, keep aspect, apply opacity → a [logo] link, ready to
// overlay onto whatever base link the caller names.
const logoChain = (idx, brand) =>
  `[${idx}:v]scale=${brand.width}:-1,format=rgba,colorchannelmixer=aa=${brand.opacity}[logo]`;

// Final-mux filter-graph construction, extracted pure (args in → ffmpeg argv out)
// so it is unit-testable without ever spawning ffmpeg. Captions, brand,
// wordmark, voice loudness, music bed and effects are all folded into the ONE
// final invocation — never a second encode pass.
//
// opts:
//   voiced      [{mp3, at}]                 voice lines
//   totalDur, view ({fps, band}), demoDir, fileExists
//   cardRanges  [[a, b]]                     card segments on the timeline (brand on cards)
//   wordmark    {image, ranges, dim}          product wordmark in the band's left slot
//   audio       {bed: {file, gainDb}, duckDb, sfx: [{name, at, file}], sfxGainDb}
//
// Returns {argv, encodeCount, path}:
//   - argv:        the args passed to `ff` (i.e. after its `-y -v error` prefix).
//   - encodeCount: video encodes this invocation performs (0 = stream-copy).
//   - path:        'silent' | 'silent-brand' | 'narrated' | 'narrated-brand'.
export const buildFinalMuxArgs = (spec, {silent, out, srtPath}, opts) => {
  const {voiced, totalDur, view, demoDir, fileExists = fs.existsSync, cardRanges = [], wordmark = null, audio = null} = opts;
  const band = view.band || 0;
  const k = view.k || 1;
  const brand = resolveBrand(spec.brand, demoDir, fileExists, band, k);
  const VIDEO = finalVideoArgs(view);
  // A cards-only brand with no cards on the timeline has nowhere to go.
  const brandOn = brand && (brand.mode === 'band' || cardRanges.length > 0);
  const brandEnable = brand?.mode === 'cards' ? `:enable='${enableExpr(cardRanges)}'` : '';

  if (!voiced.length) {
    // Silent path. Without brand it stays a byte-identical stream-copy; with a
    // brand it gains its one necessary encode to burn the overlay in.
    if (!brandOn) {
      return {argv: ['-i', silent, '-c', 'copy', out], encodeCount: 0, path: 'silent'};
    }
    const graph = `${logoChain(1, brand)};[0:v][logo]overlay=${brand.xy}${brandEnable}[vout]`;
    return {
      argv: ['-i', silent, '-i', brand.image,
        '-filter_complex', graph, '-map', '[vout]',
        ...VIDEO, '-r', String(view.fps),
        '-t', String(totalDur), out],
      encodeCount: 1,
      path: 'silent-brand',
    };
  }

  // Inputs: 0 = silent video, 1..N = voice mp3s, then the music bed, then one
  // input per distinct effect, then the brand image, then the wordmark.
  const inputs = ['-i', silent];
  let next = 1;
  const audioIn = [], delays = [];
  voiced.forEach((v, i) => {
    inputs.push('-i', v.mp3);
    delays.push(`[${next}:a]adelay=${Math.round(v.at * 1000)}|${Math.round(v.at * 1000)}[a${i}]`);
    audioIn.push(next++);
  });
  const bed = audio?.bed ? {idx: next++} : null;
  if (bed) inputs.push('-stream_loop', '-1', '-i', audio.bed.file);
  const sfxEvents = audio?.sfx || [];
  const sfxIdx = {};
  for (const e of sfxEvents) {
    if (sfxIdx[e.name] === undefined) { sfxIdx[e.name] = next++; inputs.push('-i', e.file); }
  }
  const brandIdx = brandOn ? next++ : -1;
  if (brandOn) inputs.push('-i', brand.image);
  const wmOn = wordmark && band && wordmark.image;
  const wmIdx = wmOn ? next++ : -1;
  if (wmOn) inputs.push('-loop', '1', '-i', wordmark.image);

  // --- audio graph ---
  const voMix = `${delays.join(';')};${voiced.map((_, i) => `[a${i}]`).join('')}amix=inputs=${voiced.length}:normalize=0,${LOUDNORM}`;
  const parts = [];
  if (!bed && !sfxEvents.length) {
    parts.push(`${voMix}[voa]`);
  } else {
    const fmt = 'aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo';
    parts.push(`${voMix},${fmt}[vo]`);
    const buses = [];
    if (bed) {
      parts.push(`[vo]asplit=2[vom][vosc]`);
      buses.push('[vom]');
      const T = totalDur.toFixed(3), fadeOut = Math.max(0, totalDur - 1.8).toFixed(3);
      parts.push(`[${bed.idx}:a]${fmt},atrim=0:${T},asetpts=N/SR/TB,volume=${audio.bed.gainDb.toFixed(2)}dB,` +
        `afade=t=in:d=0.6,afade=t=out:st=${fadeOut}:d=1.8[bedraw]`);
      // Duck the bed under the voice. The voice bus sits at -16 LUFS; with the
      // detector threshold at -46 dBFS the speech overshoots by ~24 dB, so the
      // ratio that removes duckDb is 1 / (1 - duckDb / 24).
      const duck = Math.max(0, Math.min(20, audio.duckDb ?? 10));
      const ratio = duck > 0 ? Math.min(20, 1 / Math.max(0.05, 1 - duck / 24)) : 1;
      parts.push(`[bedraw][vosc]sidechaincompress=threshold=0.005:ratio=${ratio.toFixed(2)}:attack=25:release=600:knee=3[bed]`);
      buses.push('[bed]');
    } else buses.push('[vo]');
    if (sfxEvents.length) {
      const byName = {};
      sfxEvents.forEach((e, i) => { (byName[e.name] = byName[e.name] || []).push({...e, i}); });
      const evLinks = [];
      for (const [name, evs] of Object.entries(byName)) {
        const src = `[${sfxIdx[name]}:a]${fmt}`;
        if (evs.length === 1) parts.push(`${src}[s_${name}0]`);
        else parts.push(`${src},asplit=${evs.length}${evs.map((_, k) => `[s_${name}${k}]`).join('')}`);
        evs.forEach((e, k) => {
          const ms = Math.round(e.at * 1000);
          parts.push(`[s_${name}${k}]adelay=${ms}|${ms}[e${e.i}]`);
          evLinks.push(`[e${e.i}]`);
        });
      }
      const g = (audio.sfxGainDb ?? 0).toFixed(2);
      parts.push(evLinks.length === 1 ? `${evLinks[0]}volume=${g}dB[sfx]`
        : `${evLinks.join('')}amix=inputs=${evLinks.length}:normalize=0,volume=${g}dB[sfx]`);
      buses.push('[sfx]');
    }
    // Sum the buses; a limiter (no auto-level) only catches stray peaks, so
    // the voice's -16 LUFS normalization carries through to the mix.
    parts.push(`${buses.join('')}amix=inputs=${buses.length}:normalize=0,alimiter=limit=0.84:level=0:attack=5:release=60[voa]`);
  }

  // --- video graph ---
  const style = subStyleFor(spec);
  const burn = spec.narration?.captions !== 'sidecar';
  const subbed = burn ? `subtitles=${srtPath}:force_style='${style}'` : 'null';
  let v = '[0:v]' + subbed;
  let link = 0;
  const vparts = [];
  // The subtitle-burned frames keep the historical link name [subbed].
  const step = (filter) => { const n = link++ ? `v${link}` : 'subbed'; vparts.push(`${v}[${n}]`); v = `[${n}]` + filter; };
  if (wmOn) {
    // Dim wordmark always in the band; full strength while the name is spoken.
    const y = `main_h-${band}+(${band}-overlay_h)/2`;
    // The image input loops forever (-loop 1): every branch of it must end in
    // a shortest=1 overlay. A branch parked in nullsink never ends, and ffmpeg
    // then encodes forever (a narration that never names the product).
    const lit = wordmark.ranges?.length > 0;
    vparts.push(lit ? `[${wmIdx}:v]format=rgba,split=2[wmA][wmB]` : `[${wmIdx}:v]format=rgba[wmA]`);
    vparts.push(`[wmA]colorchannelmixer=aa=${wordmark.dim ?? 0.45}[wmdim]`);
    step(`[wmdim]overlay=${scalePx(BAND_INSET, k)}:${y}:shortest=1`);
    if (lit) step(`[wmB]overlay=${scalePx(BAND_INSET, k)}:${y}:shortest=1:enable='${enableExpr(wordmark.ranges)}'`);
  }
  if (brandOn) {
    vparts.push(logoChain(brandIdx, brand));
    step(`[logo]overlay=${brand.xy}${brandEnable}`);
  }
  vparts.push(`${v}[vout]`);
  const videoGraph = vparts.join(';');

  const argv = [...inputs,
    '-filter_complex', `${parts.join(';')};${videoGraph}`,
    '-map', '[vout]', '-map', '[voa]',
    ...VIDEO, '-r', String(view.fps),
    '-c:a', 'libopus', '-b:a', '128k',
    '-t', String(totalDur), out];
  return {argv, encodeCount: 1, path: brandOn ? 'narrated-brand' : 'narrated'};
};

// --- cards ------------------------------------------------------------------

// The animated card (default). One centred column: the product wordmark draws
// on, kicker / headline / sub rise in, and a closing card's install command
// types itself out with a caret and a "copied" flash. `fromImg` (a data URL of
// the previous segment's last frame) cross-dissolves into the card. Nothing is
// placed in the bottom caption band. All motion is CSS, keyed off `.go`.
export const cardMotionHTML = (seg, view, brand = DEFAULT_CARD_BRAND, {fromImg = null} = {}) => {
  const H = Math.round(view.height * 1440 / view.width);
  const bandPx = Math.round((view.band || 0) * 1440 / view.width);
  const cta = seg.cta || null;
  const cmd = cta?.cmd ? escapeHTML(cta.cmd) : '';
  // cta.typed:false shows the whole command from the card's first frame, with
  // no caret and no "copied" flash (an autoplaying README loop: the command
  // has to be readable at once, and nothing reaches a viewer's clipboard).
  const typed = cta?.typed !== false;
  return `<!DOCTYPE html><html style="zoom:${(view.width / 1440).toFixed(4)}"><head><meta charset="utf-8"><style>
  * { box-sizing: border-box; }
  body { margin:0; width:1440px; height:${H}px; overflow:hidden; color:#e9edf3;
         background: radial-gradient(900px 520px at 22% 18%, #182345 0%, rgba(11,13,18,0) 70%),
                     radial-gradient(700px 480px at 85% 90%, #0f2a22 0%, rgba(11,13,18,0) 70%), #0b0d12;
         font-family: 'Inter','Noto Sans','Segoe UI',system-ui,sans-serif; }
  .stage { position:absolute; left:0; right:0; top:0; bottom:${bandPx}px; display:flex; align-items:center; }
  .wrap { margin-left:150px; width:1140px; }
  .mark { display:inline-flex; align-items:center; gap:14px; font:800 46px/1 'JetBrains Mono','DejaVu Sans Mono',monospace;
          letter-spacing:-.03em; clip-path: inset(0 100% 0 0); }
  .mark i { width:15px; height:15px; border-radius:50%; background:#22c55e; box-shadow:0 0 18px #22c55e99; }
  .mark small { font:600 20px 'Noto Sans',sans-serif; color:#7d8799; letter-spacing:.02em; margin-left:6px; }
  .kicker { color:#7aa2ff; font-size:19px; font-weight:700; letter-spacing:.16em; text-transform:uppercase; margin:30px 0 14px; }
  h1 { font-size:${seg.title.length > 48 ? 58 : 68}px; line-height:1.07; margin:0 0 18px; font-weight:800; letter-spacing:-.022em; max-width:1120px; }
  .sub { color:#a7b0c0; font-size:25px; line-height:1.42; max-width:1000px; }
  .rise { opacity:0; transform: translateY(14px); }
  .go .mark { animation: draw .45s cubic-bezier(.6,0,.2,1) forwards; }
  .go .rise { animation: rise .55s cubic-bezier(.2,.8,.2,1) forwards; }
  .go .r1 { animation-delay:.18s } .go .r2 { animation-delay:.28s } .go .r3 { animation-delay:.40s } .go .r4 { animation-delay:.52s }
  ${seg.dissolve === false ? `.go .mark { animation-delay:-.2s } .go .r1 { animation-delay:-.16s } .go .r2 { animation-delay:-.12s } .go .r3 { animation-delay:-.02s } .go .r4 { animation-delay:.1s }` : ''}
  ${seg.drift ? `.go .wrap { transform-origin:0 50%; animation: drift ${seg.dur || 3}s linear forwards; }
  @keyframes drift { to { transform: scale(1.035); } }` : ''}
  @keyframes draw { to { clip-path: inset(0 0 0 0); } }
  @keyframes rise { to { opacity:1; transform:none; } }
  .row { display:flex; align-items:center; gap:18px; margin-top:34px; }
  .cmd { display:inline-flex; align-items:center; gap:14px; background:#141925; border:1px solid #2c3446; border-radius:14px;
         padding:18px 26px; font:600 32px 'JetBrains Mono','DejaVu Sans Mono',monospace; color:#e9edf3; min-width:520px; }
  .cmd b { color:#22c55e; font-weight:600; }
  .caret { display:inline-block; width:3px; height:34px; background:#e9edf3; margin-left:2px; animation: blink 1s steps(1) infinite; }
  @keyframes blink { 50% { opacity:0; } }
  .copy { font:700 18px 'Noto Sans',sans-serif; color:#7d8799; border:1px solid #2c3446; border-radius:10px; padding:10px 14px;
          transition: color .2s, border-color .2s, background .2s; }
  .copy.ok { color:#0b0d12; background:#22c55e; border-color:#22c55e; }
  .url { margin-top:16px; color:#7aa2ff; font-size:21px; font-weight:600; }
  .chip { display:inline-block; margin-left:18px; vertical-align:middle; font:800 26px 'Noto Sans',sans-serif; color:#4ade80;
          border:2px solid #22c55e; border-radius:999px; padding:8px 18px; }
  ${seg.large ? `.sub { font-size:34px } .cmd { font-size:42px; padding:20px 30px } .url { font-size:28px } h1 { font-size:80px }` : ''}
  .foot { margin-top:26px; color:#6f7a8c; font-size:17px; }
  .from { position:fixed; inset:0; width:1440px; height:${H}px; object-fit:cover; z-index:5; }
  .go .from { animation: fade .38s ease-in forwards; }
  @keyframes fade { to { opacity:0; } }
</style></head><body>
  ${fromImg ? `<img class="from" src="${fromImg}">` : ''}
  <div class="stage"><div class="wrap">
    <div class="mark"><i></i>${escapeHTML(brand.name)}${seg.chip ? `<span class="chip">${escapeHTML(seg.chip)}</span>` : ''}</div>
    ${seg.kicker ? `<div class="kicker rise r1">${escapeHTML(seg.kicker)}</div>` : '<div style="height:30px"></div>'}
    <h1 class="rise r2">${escapeHTML(seg.title)}</h1>
    <div class="sub rise r3">${escapeHTML(seg.sub)}</div>
    ${cmd ? (typed
      ? `<div class="row rise r4"><div class="cmd"><b>$</b><span id="t"></span><span class="caret"></span></div><div class="copy" id="cp">copy</div></div>`
      : `<div class="row rise r4"><div class="cmd"><b>$</b><span id="t">${cmd}</span></div></div>`) : ''}
    ${cta?.url ? `<div class="url rise r4">${escapeHTML(cta.url)}</div>` : ''}
    ${seg.footer ? `<div class="foot rise r4">${escapeHTML(seg.footer)}</div>` : ''}
  </div></div>
<script>
  window.__go = () => {
    document.body.classList.add('go');
    const cmd = ${JSON.stringify(typed ? cta?.cmd || '' : '')};
    if (!cmd) return;
    const el = document.getElementById('t');
    let i = 0;
    setTimeout(function type() {
      el.textContent = cmd.slice(0, ++i);
      if (i < cmd.length) setTimeout(type, 34);
      else setTimeout(() => { const c = document.getElementById('cp'); c.textContent = '✓ copied'; c.classList.add('ok'); }, 260);
    }, 700);
  };
</script></body></html>`;
};

// --- small ffmpeg helpers -----------------------------------------------------

// Integrated loudness (LUFS) of an audio file via ebur128.
export const measureLufs = async (file) => {
  const stderr = await ffReport(['-i', file, '-af', 'ebur128', '-f', 'null', '-']);
  const m = (stderr || '').match(/Integrated loudness:\s*\n\s*I:\s*(-?[\d.]+)\s*LUFS/);
  if (!m) throw new Error(`could not measure loudness of ${file}`);
  return parseFloat(m[1]);
};

// Frozen-picture spans of a video (freezedetect on a downscaled copy).
const detectFreezes = async (file, total, minFreeze) => {
  const stderr = await ffReport(['-i', file, '-an', '-vf', `scale=480:-2,freezedetect=n=0.003:d=${minFreeze}`, '-f', 'null', '-']);
  return parseFreezes(stderr || '', total);
};

// Last frame of a video as a JPEG data URL (for a card's cross-dissolve).
const lastFrameDataURL = async (file, workDir, id) => {
  const jpg = path.join(workDir, id + '-last.jpg');
  try {
    await ffAsync(['-sseof', '-0.15', '-i', file, '-frames:v', '1', '-q:v', '3', jpg]);
    return 'data:image/jpeg;base64,' + fs.readFileSync(jpg).toString('base64');
  } catch { return null; }
};

// Render an HTML fragment on a transparent page and screenshot its #el box.
const renderPNG = async (browser, html, file, dpr = 1) => {
  const pg = await browser.newPage({viewport: {width: 1920, height: 400}, deviceScaleFactor: dpr});
  await pg.setContent(`<!DOCTYPE html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:transparent}</style></head><body>${html}</body></html>`);
  await pg.waitForTimeout(80);
  await pg.locator('#el').screenshot({path: file, omitBackground: true});
  await pg.close();
  return file;
};

// The product wordmark chip for the band's left slot.
const WORDMARK_HTML = (name) => `<div id="el" style="display:inline-flex;align-items:center;gap:12px;padding:6px 4px;
  font:800 40px/1 'JetBrains Mono','DejaVu Sans Mono',monospace;letter-spacing:-.03em;color:#f4f6fa">
  <span style="width:13px;height:13px;border-radius:50%;background:#22c55e;box-shadow:0 0 14px #22c55e88"></span>${escapeHTML(name)}</div>`;

// One line of kinetic type for a cold open.
const COLDOPEN_HTML = (text) => `<div id="el" style="display:inline-block;padding:18px 34px;border-radius:22px;
  background:rgba(8,10,16,.78);font:800 84px/1.08 'Inter','Noto Sans',sans-serif;letter-spacing:-.02em;color:#fff;
  max-width:1680px;text-align:center;box-shadow:0 30px 80px rgba(0,0,0,.45)">${escapeHTML(text)}</div>`;

// Record an animated card: a short Playwright video of cardMotionHTML, cut to
// start when the animation starts, normalized like any other segment.
// A hi-res demo (view.hq) records the card through the screencast instead, at
// the output size, performed `slow` times slower like the takes.
const recordCard = async (browser, seg, view, brand, fromImg, workDir, slow = 1) => {
  if (view.hq) return recordCardHi(browser, seg, view, brand, fromImg, workDir, slow);
  const ctx = await browser.newContext({viewport: {width: view.width, height: view.height},
    recordVideo: {dir: workDir, size: {width: view.width, height: view.height}}});
  const t0 = Date.now();
  const pg = await ctx.newPage();
  await pg.setContent(cardMotionHTML(seg, view, brand, {fromImg}));
  await pg.evaluate(() => document.fonts && document.fonts.ready);
  await pg.waitForTimeout(150);
  const goMs = Date.now() - t0;
  await pg.evaluate(() => window.__go());
  const dur = seg.dur || 3;
  await pg.waitForTimeout(Math.round(dur * 1000) + 400);
  const video = pg.video();
  await ctx.close();
  const raw = path.join(workDir, seg.id + '-raw.webm');
  fs.renameSync(await video.path(), raw);
  const file = path.join(workDir, seg.id + '.webm');
  await ffAsync(['-i', raw, '-ss', (goMs / 1000).toFixed(3), '-t', String(dur), '-an',
    '-vf', `scale=${view.width}:${view.height},fps=${view.fps}`,
    '-c:v', 'libvpx-vp9', '-crf', '30', '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '5',
    '-row-mt', '1', '-pix_fmt', 'yuv420p', file]);
  return file;
};

const recordCardHi = async (browser, seg, view, brand, fromImg, workDir, slow) => {
  const size = {width: view.width, height: view.height};
  const dir = path.join(workDir, seg.id + '-frames');
  fs.rmSync(dir, {recursive: true, force: true});
  const ctx = await browser.newContext({viewport: size});
  if (slow !== 1) await ctx.addInitScript(slowClock, slow);
  const t0 = Date.now(), dur = seg.dur || 3;
  const pg = await ctx.newPage();
  const cdp = await ctx.newCDPSession(pg);
  await pg.setContent(cardMotionHTML(seg, view, brand, {fromImg}));
  await pg.evaluate(() => document.fonts && document.fonts.ready);
  await slowAnimations(ctx, pg, cdp, slow);
  const rec = await startScreencast(cdp, {dir, maxWidth: size.width, maxHeight: size.height});
  await pg.waitForTimeout(250);
  const startMs = (Date.now() - t0) / slow;
  await pg.evaluate(() => window.__go());
  await pg.waitForTimeout(Math.round(dur * 1000 * slow) + 200);
  const frames = await rec.stop();
  await ctx.close();
  const file = path.join(workDir, seg.id + '.webm');
  await buildScreencastTake({frames, dir, t0, slow, startMs, endMs: startMs + dur * 1000, out: file, ...size, fps: view.fps,
    codec: ['-c:v', 'libvpx-vp9', '-crf', '16', '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '5', '-row-mt', '1', '-pix_fmt', 'yuv420p']});
  return file;
};

// A cold open: `dur` seconds of another segment's picture starting at `at`
// (a take mark or seconds), with a slow push-in so the first frame already
// moves, and one line of kinetic type rising in over it.
const buildColdOpen = async (seg, src, startSec, textPNG, view, workDir) => {
  const dur = seg.dur || 2;
  const push = seg.push ?? 1.07;
  const out = path.join(workDir, seg.id + '.webm');
  const frames = Math.round(dur * view.fps);
  const W = view.width, H = view.height;
  // Upscale 2x before zoompan so the slow push does not stair-step.
  const zoom = `scale=${W * 2}:${H * 2},zoompan=z='1+${(push - 1).toFixed(4)}*on/${frames}':` +
    `x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${W}x${H}:fps=${view.fps}`;
  const args = ['-ss', startSec.toFixed(3), '-t', String(dur), '-i', src];
  let graph;
  if (textPNG) {
    args.push('-loop', '1', '-t', String(dur), '-i', textPNG);
    const shown = H - (view.band || 0);
    const y0 = seg.textAt === 'bottom' ? `${shown - scalePx(48, view.k)}-h` : seg.textAt === 'top' ? String(scalePx(48, view.k)) : String(Math.round(shown * 0.40));
    graph = `[0:v]${zoom}[bg];[1:v]format=rgba,fade=t=in:st=0.12:d=0.35:alpha=1[tx];` +
      `[bg][tx]overlay=x=(W-w)/2:y='${y0}+36*max(0,1-(t-0.12)/0.35)':shortest=1[v]`;
  } else graph = `[0:v]${zoom}[v]`;
  await ffAsync([...args, '-filter_complex', graph, '-map', '[v]', '-an', '-t', String(dur),
    '-c:v', 'libvpx-vp9', '-crf', '30', '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '5',
    '-row-mt', '1', '-pix_fmt', 'yuv420p', '-r', String(view.fps), out]);
  return out;
};

// --- assembly -------------------------------------------------------------------

// The browser assembly launches (cards, the wordmark, cold-open type) is
// closed on every way out, a failed lint or a thrown step included.
export const assemble = async (spec, dirs) => {
  const browsers = [];
  try {
    return await assembleWith(spec, dirs, browsers);
  } finally {
    for (const b of browsers) await closeBrowser(b);
  }
};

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

const assembleWith = async (spec, {demoDir, workDir, outDir}, browsers) => {
  const view = outputView(spec);
  const cacheDir = path.join(workDir, 'cache');
  fs.mkdirSync(cacheDir, {recursive: true});
  const marksById = new Map();   // seg id → recorded marks, for mark: anchors
  const mapById = new Map();     // seg id → take→mezzanine time mapping

  // Chromium renders cards, the wordmark and cold-open type. A demo with none
  // of those skips it, so `--assemble-only` on plain takes needs no browser.
  const brandName = spec.cardBrand?.name || DEFAULT_CARD_BRAND.name;
  const nameRe = new RegExp(`\\b${brandName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
  const wantWordmark = spec.wordmark !== false && view.band > 0 && (spec.narration?.segments || []).length > 0;
  const needBrowser = spec.segments.some((s) => s.type === 'card' || (s.type === 'coldopen' && s.text)) || wantWordmark;
  let browser = null, pg = null;
  if (needBrowser) {
    const {chromium} = await import('playwright');
    const waits = readyWaits(spec.setup);   // setup.browserLaunchMs, as for the takes
    browser = await launchTracked(() => chromium.launch(engineLaunch(1, waits.browserLaunchMs)))
      .catch((e) => { throw new Error(`card browser launch failed ${raiseHint('browserLaunchMs', waits.browserLaunchMs)}: ${e.message}`); });
    browsers.push(browser);
  }

  // --- 1. Mezzanine: takes spliced + normalized, then cards and cold opens --
  const timeline = spec.segments.map((seg) => ({id: seg.id, type: seg.type, seg, file: null}));
  for (const t of timeline) {
    const seg = t.seg;
    if (seg.type === 'card' || seg.type === 'coldopen') continue;
    const marksPath = path.join(workDir, seg.id + '.json');
    const marks = fs.existsSync(marksPath) ? readJSON(marksPath).events : [];
    marksById.set(seg.id, marks);
    const take = path.join(workDir, seg.id + '.webm');
    // endAt: end the take at a recorded mark (e.g. just after the last voice
    // line), cutting teardown footage. It resolves to a tail trim, so every
    // take-relative mark before it still lines up.
    if (seg.endAt) seg.trimSeconds = segmentTrimSec(seg, marks, probeDur(take));
    const pieces = seg.keep?.length ? keepPieces(seg.keep, marks, probeDur(take)) : null;
    mapById.set(seg.id, {pieces, trimSeconds: seg.trimSeconds || 0});
    t.file = path.join(workDir, seg.id + '-mezz.webm');
    await cachedMezz(fileFastKey(take), seg, view, {cacheDir, mezzOut: t.file}, {
      run: async (mezzOut) => normalize(await spliceTake(seg, marks, workDir, view), mezzOut, view, seg.trimSeconds),
    });
  }
  for (let i = 0; i < timeline.length; i++) {
    const t = timeline[i], seg = t.seg;
    if (seg.type === 'card') {
      if (seg.animate === false) {
        if (!pg) pg = await browser.newPage({viewport: {width: view.width, height: view.height}});
        const png = path.join(workDir, seg.id + '.png');
        await pg.setContent(cardHTML(seg.kicker, seg.title, seg.sub, view, spec.cardBrand, seg.cta));
        await pg.waitForTimeout(120);
        await pg.screenshot({path: png});
        t.file = path.join(workDir, seg.id + '.webm');
        await ffAsync(['-loop', '1', '-framerate', String(view.fps), '-i', png, '-t', String(seg.dur || 3.5), '-an',
          '-c:v', 'libvpx-vp9', '-crf', '34', '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '5',
          '-row-mt', '1', '-pix_fmt', 'yuv420p', t.file]);
      } else {
        const prev = timeline[i - 1]?.file;
        const fromImg = prev && seg.dissolve !== false ? await lastFrameDataURL(prev, workDir, seg.id) : null;
        t.file = await recordCard(browser, seg, view, spec.cardBrand || DEFAULT_CARD_BRAND, fromImg, workDir, spec.capture?.slow ?? 1);
      }
    } else if (seg.type === 'coldopen') {
      const src = timeline.find((x) => x.id === seg.from);
      if (!src?.file) throw new Error(`coldopen ${seg.id}: 'from' must name a recorded segment (got ${seg.from})`);
      let startSec;
      if (typeof seg.at === 'number') startSec = seg.at;
      else {
        const takeSec = endpointSec(seg.at || 'start', marksById.get(seg.from) || [], probeDur(src.file));
        startSec = mapTakeTime(takeSec, mapById.get(seg.from));
        if (startSec === null) throw new Error(`coldopen ${seg.id}: ${seg.at} falls outside the kept footage of ${seg.from}`);
      }
      startSec = Math.max(0, Math.min(startSec, probeDur(src.file) - (seg.dur || 2)));
      const textPNG = seg.text ? await renderPNG(browser, COLDOPEN_HTML(seg.text), path.join(workDir, seg.id + '-text.png'), view.k) : null;
      t.file = await buildColdOpen(seg, src.file, startSec, textPNG, view, workDir);
    }
  }
  if (pg) await pg.close();

  let acc = 0;
  for (const t of timeline) { t.start = acc; t.dur = probeDur(t.file); acc += t.dur; console.log('  seg', t.id, t.dur.toFixed(2) + 's'); }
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
      const mp3 = path.join(workDir, 'vo-' + n.id + '.mp3');
      const srt = path.join(workDir, 'vo-' + n.id + '.srt');
      const spoken = spokenText(n.text, spec.narration.provider);
      const tts = narrationTTS(spec.narration, {}, n);
      cachedTTS(tts.voice, tts.rate, spoken, {cacheDir, mp3Out: mp3, srtOut: srt}, {run: tts.run});
      const dur = probeDur(mp3);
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
  const fmt = (t, sep = '.') => {
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = (t % 60).toFixed(3).padStart(6, '0');
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${s.replace('.', sep)}`;
  };
  let vtt = 'WEBVTT\n\n', srtOut = '', idx = 0;
  for (const v of voiced) {
    for (const c of v.cues) {
      idx++;
      vtt += `${fmt(v.at + c.start)} --> ${fmt(v.at + c.end)}\n${c.text}\n\n`;
      srtOut += `${idx}\n${fmt(v.at + c.start, ',')} --> ${fmt(v.at + c.end, ',')}\n${c.text}\n\n`;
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
  let wordmark = null;
  if (wantWordmark) {
    const ranges = [];
    for (const v of voiced) for (const c of v.cues) if (nameRe.test(c.text)) ranges.push([Math.max(0, v.at + c.start - 0.2), v.at + c.end + 0.7]);
    const image = await renderPNG(browser, WORDMARK_HTML(brandName), path.join(workDir, 'wordmark.png'), view.k);
    wordmark = {image, ranges: mergeIntervals(ranges)};
  }
  if (browser) await browser.close();

  // --- 6. Concat, lint, mix + burn -------------------------------------------
  const lst = path.join(workDir, 'concat.txt');
  fs.writeFileSync(lst, timeline.map((t) => `file '${t.file}'`).join('\n') + '\n');
  const silent = path.join(workDir, 'visual.webm');
  await ffAsync(['-f', 'concat', '-safe', '0', '-i', lst, '-c', 'copy', silent]);

  const lintOpts = lintOptions(spec);
  const freezes = await detectFreezes(silent, totalDur, lintOpts.minFreeze);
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

  const out = path.join(outDir, spec.name + '.webm');
  let srtPath = null;
  if (voiced.length) {
    srtPath = path.join(workDir, 'captions.srt');
    fs.writeFileSync(srtPath, srtOut);
    fs.writeFileSync(path.join(outDir, spec.name + '.vtt'), vtt);
  }
  const cardRanges = timeline.filter((t) => t.type === 'card').map((t) => [t.start, t.start + t.dur]);
  const {argv} = buildFinalMuxArgs(spec, {silent, out, srtPath}, {voiced, totalDur, view, demoDir, cardRanges, wordmark, audio});
  await ffAsync(argv);
  console.log('assembled', out, totalDur.toFixed(1) + 's' + (voiced.length ? '' : ' (silent)'));
  return {out, vtt: voiced.length ? path.join(outDir, spec.name + '.vtt') : null, findings};
};
