// Narration-driven timing.
//
// A narrated demo reads best when the picture waits for the voice, not the other
// way round. So the engine synthesizes every narration line BEFORE recording and
// hands the takes each line's spoken duration:
//
//   - browser segments call `await d.say('n3')`: the driver drops a `say:n3`
//     mark and holds the take for the line's duration (+ a breath);
//   - cli tapes write `Say n3`: the engine swaps it for a `Sleep` of the same
//     length and records where in the tape it fell (see lib/vhs.mjs).
//
// A narration line with no `at` is then anchored to its `say:<id>` mark at
// assembly (resolveSayAnchor), so a re-record on a slower box moves the voice
// with the beat instead of desyncing. Synthesis goes through the same
// content-keyed cache the assembler uses, so assembly is a cache hit.
import fs from 'node:fs';
import path from 'node:path';
import {cachedTTS, mapTakeTime, narrationTTS} from './assemble.mjs';
import {stripPauses} from './tts-minimax.mjs';
import {probeDur} from './util.mjs';

// The pause after a line before the next beat starts, in ms.
export const SAY_BREATH_MS = 350;

// What the TTS voice is asked to pronounce: "agnt" is spoken as "agent", and
// `<#sec#>` pauses go to MiniMax as written (edge-tts has no pause markup).
export const spokenText = (text, provider = 'edge') => {
  const t = text.replace(/\bagnt\b/gi, 'agent');
  return provider === 'minimax' ? t : stripPauses(t);
};

// Synthesize every narration line (cache-backed) → {id: seconds}.
export const synthNarration = (spec, workDir, deps = {}) => {
  const {run, probe = probeDur, log} = deps;
  const lines = spec.narration?.segments || [];
  if (!lines.length) return {};
  const cacheDir = path.join(workDir, 'cache');
  fs.mkdirSync(cacheDir, {recursive: true});
  const durs = {};
  for (const n of lines) {
    const mp3 = path.join(workDir, 'vo-' + n.id + '.mp3');
    const srt = path.join(workDir, 'vo-' + n.id + '.srt');
    const tts = narrationTTS(spec.narration, {}, n);
    cachedTTS(tts.voice, tts.rate, spokenText(n.text, spec.narration.provider),
      {cacheDir, mp3Out: mp3, srtOut: srt}, {run: run || tts.run, ...(log ? {log} : {})});
    durs[n.id] = probe(mp3);
  }
  return durs;
};

// Anchor a narration line that has no `at` to the `say:<id>` mark a take
// recorded for it. `timeline` entries carry {id, start}; `marksById` maps a
// segment id to its recorded marks; `specSegs` are the demo.json segments;
// `mapById` maps a segment id to its take→mezzanine mapping ({pieces,
// trimSeconds}, see mapTakeTime in assemble.mjs). On a segment with keep
// ranges the mark is carried through them, as a coldopen's `at` is; a line
// said inside footage the splice cut away fails loud.
// Returns the line's start time on the assembled timeline, in seconds.
export const resolveSayAnchor = (id, timeline, marksById, specSegs, mapById = new Map()) => {
  const hits = [];
  for (const t of timeline) {
    const m = (marksById.get(t.id) || []).find((e) => e.name === 'say:' + id);
    if (m) hits.push({t, m});
  }
  if (!hits.length) {
    throw new Error(`narration line ${id} has no "at" and no segment said it ` +
      `(add \`await d.say('${id}')\` to a browser segment or \`Say ${id}\` to a tape)`);
  }
  if (hits.length > 1) {
    throw new Error(`narration line ${id} is said by more than one segment: ${hits.map((h) => h.t.id).join(', ')}`);
  }
  const {t, m} = hits[0];
  const spec = specSegs.find((s) => s.id === t.id) || {};
  const sec = m.tMs / 1000;
  if (spec.keep?.length) {
    const map = mapById.get(t.id);
    if (!map?.pieces) {
      throw new Error(`narration line ${id}: segment ${t.id} declares keep ranges but has no keep mapping ` +
        '(resolveSayAnchor needs mapById from assembly)');
    }
    const local = mapTakeTime(sec, map);
    if (local === null) {
      throw new Error(`narration line ${id}: said at ${sec.toFixed(2)}s of ${t.id}'s take, which its keep ranges ` +
        `${map.trimSeconds ? 'or trim ' : ''}cut away: keep the footage the line is said over`);
    }
    return t.start + local;
  }
  if (spec.trimSeconds && sec >= spec.trimSeconds) {
    throw new Error(`narration line ${id}: said at ${sec.toFixed(2)}s, after segment ${t.id}'s trimSeconds ${spec.trimSeconds}`);
  }
  return t.start + sec;
};
