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
// content-keyed cache on every run, and assembly gets the files and their lengths from here.
import fs from 'node:fs';
import path from 'node:path';
import {cachedTTS, mapTakeTime, narrationTTS} from './assemble.mjs';
import {stripPauses} from './tts-minimax.mjs';
import {probeDur} from './util.mjs';

// The pause after a line before the next beat starts, in ms.
export const SAY_BREATH_MS = 350;

// "ID" is spoken as the letters, never the word "id" (MiniMax reads "id",
// "Id" and "TenantId" as the word). The voice is given "I D": rendered
// samples showed "I.D." makes MiniMax pause after each "D." as if a sentence
// ended (+1.3 s on one line), "I-D" comes out clipped (0.26 s, heard as "the
// idea" after "the"), and "I D" gives two clear letters (0.36-0.50 s) on both
// MiniMax and edge-tts with no added pause. The plural is "I D's".
// The rule works on one whitespace-separated script word and returns what
// the voice says for it (one or more words). It covers id / ID / Id, ids /
// IDs / ID's, an Id or ID closing a camelCase or PascalCase part (CustomerId,
// tenantID, customerIds, TenantIdColumn) and an id part of a snake_case or
// kebab-case name (tenant_id, id-token), which is then read with spaces.
// Words that merely contain the letters (idea, idle, valid, Idaho, UUID,
// Identity) are left alone, and so is any code-ish token (id=3, user.id,
// /users/:id, id(), `id`, a <#0.3#> pause), which a narrator would not read
// aloud anyway.
const SPOKEN_ID = 'I D';
const ID_PART = /^(?:id|ids|id's|id’s)$/i;
const speakIdPart = (p) => SPOKEN_ID + (/s$/i.test(p) ? "'s" : '');
const CODE_ISH = /[=/\\:{}[\]<>@#$%^&*+|~`]|\w\.\w|\w\(/;
export const speakIds = (word) => {
  if (CODE_ISH.test(word)) return word;
  const m = word.match(/^([^A-Za-z0-9_]*)(.*?)([^A-Za-z0-9_]*)$/s);
  const [, lead, core, trail] = m;
  if (!core || /[^A-Za-z0-9_\-'’]/.test(core)) return word;
  if (ID_PART.test(core)) return lead + speakIdPart(core) + trail;
  if (/[_-]/.test(core)) {
    const parts = core.split(/[_-]+/).filter(Boolean);
    const said = parts.map((p) => (ID_PART.test(p) ? speakIdPart(p) : speakIds(p)));
    return said.every((p, i) => p === parts[i]) ? word : lead + said.join(' ') + trail;
  }
  // camelCase / PascalCase: an Id or ID after a lowercase letter or digit, closing
  // the word (with an optional plural) or followed by the next capitalised part
  // (TenantIdColumn; not myIDE, where the capitals run on).
  const camel = core.replace(/(?<=[a-z0-9])I[dD](?:(s|'s|’s)$|(?=[A-Z][a-z]|$))/g,
    (_m, plural) => ' ' + SPOKEN_ID + (plural ? "'s" : '') + ' ');
  return camel === core ? word : lead + camel.trim().replace(/\s+/g, ' ') + trail;
};

// MiniMax reads "TODO" as "toe do". The voice is given the two words, in the
// plural with an apostrophe as in "I D's" ("to dos" may be read "doss").
const TODO_WORD = /^([^A-Za-z0-9_]*)todo(s|'s|’s)?([^A-Za-z0-9_]*)$/i;
// What the voice says for one script word; the captions are mapped back with it.
export const speakWord = (word) => {
  const m = !CODE_ISH.test(word) && word.match(TODO_WORD);
  return m ? `${m[1]}to do${m[2] ? "'s" : ''}${m[3]}` : speakIds(word);
};

// What the TTS voice is asked to pronounce: "agnt" is spoken as "agent", "ID"
// as its letters, "TODO" as "to do" (speakWord), and `<#sec#>` pauses go to MiniMax
// as written (edge-tts has no pause markup). A pause marker is a word break for
// speakWord, as it is for the caption mapping (restoreCueSpelling).
const PAUSE_SPLIT = /(\s*<#\d+(?:\.\d+)?#>\s*)/; // PAUSE_RE, as one capture
export const spokenText = (text, provider = 'edge') => {
  const t = text.replace(/\bagnt\b/gi, 'agent').split(PAUSE_SPLIT)
    .map((piece, i) => (i % 2 ? piece : piece.replace(/\S+/g, speakWord))).join('');
  return provider === 'minimax' ? t : stripPauses(t);
};

// Where a line's sound and its cues are left.
export const voiceFiles = (workDir, id) => ({mp3: path.join(workDir, 'vo-' + id + '.mp3'), srt: path.join(workDir, 'vo-' + id + '.srt')});

// Synthesize every narration line (cache-backed) → {id: seconds}. `lengths` measures all the
// files at once; the default needs ffprobe only, for a machine that speaks but makes no film.
export const synthNarration = (spec, workDir, deps = {}) => {
  const {run, lengths = (files) => files.map((f) => probeDur(f)), log} = deps;
  const lines = spec.narration?.segments || [];
  if (!lines.length) return {};
  const cacheDir = path.join(workDir, 'cache');
  fs.mkdirSync(cacheDir, {recursive: true});
  for (const n of lines) {
    const {mp3, srt} = voiceFiles(workDir, n.id);
    const tts = narrationTTS(spec.narration, {}, n);
    cachedTTS(tts.voice, tts.rate, spokenText(n.text, spec.narration.provider),
      {cacheDir, mp3Out: mp3, srtOut: srt}, {run: run || tts.run, ...(log ? {log} : {})});
  }
  const seconds = lengths(lines.map((n) => voiceFiles(workDir, n.id).mp3));
  return Object.fromEntries(lines.map((n, i) => [n.id, seconds[i]]));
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
