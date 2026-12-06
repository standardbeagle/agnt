// Narration on a spliced take: `d.say` marks and `+mark:` anchors are carried
// through the segment's keep ranges (as a coldopen's `at` is), and a line said
// inside footage the splice cut away fails loud.
//
// And the closing-card lint: lint.maxOutro is honoured for both the card's
// length and the picture after the last word, and a line said over the card
// counts as the last word.
// First: every temp file this file makes goes in a sandbox removed at exit.
import './tmp.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolveSayAnchor} from '../lib/narration.mjs';
import {keepPieces, mapTakeTime, narrationAnchorSec, sayCutInside} from '../lib/assemble.mjs';
import {LINT_DEFAULTS, lintOptions, lintTimeline} from '../lib/pacing.mjs';
import {validateDemoSpec} from '../lib/schema.mjs';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

// A 20 s take: keep 0-4 s and 9-20 s (5 s of waiting spliced out).
const marks = [{name: 'wait', tMs: 4000}, {name: 'back', tMs: 9000}, {name: 'say:n1', tMs: 1500}, {name: 'say:n2', tMs: 11000},
  {name: 'say:n3', tMs: 6000}, {name: 'shown', tMs: 12500}];
const keep = [['start', 'mark:wait'], ['mark:back', 'end']];
const map = {pieces: keepPieces(keep, marks, 20), trimSeconds: 0};
const timeline = [{id: 'intro', start: 0}, {id: 'take', start: 3}];
const specSegs = [{id: 'intro'}, {id: 'take', keep}];
const marksById = new Map([['take', marks]]);
const mapById = new Map([['take', map]]);

test('a d.say line on a spliced take lands where its footage lands', () => {
  close(resolveSayAnchor('n1', timeline, marksById, specSegs, mapById), 3 + 1.5);          // first piece: unchanged
  close(resolveSayAnchor('n2', timeline, marksById, specSegs, mapById), 3 + 4 + (11 - 9));  // second piece: 5 s earlier
  // The same thing a coldopen's `at` uses.
  assert.equal(mapTakeTime(11, map), 6);
});

test('a d.say line inside spliced-out footage fails loud', () => {
  assert.throws(() => resolveSayAnchor('n3', timeline, marksById, specSegs, mapById), /cut away/);
  // No mapping handed in (an old caller): still refuses rather than drift.
  assert.throws(() => resolveSayAnchor('n2', timeline, marksById, specSegs), /keep ranges/);
});

test('a +mark: anchor on a spliced take maps through the keep ranges', () => {
  const seg = {start: 3, dur: 15};
  close(narrationAnchorSec('take+mark:shown', 2, seg, specSegs[1], marks, map), 3 + 4 + 3.5);
  close(narrationAnchorSec('take+mark:shown-0.5', 2, seg, specSegs[1], marks, map), 3 + 4 + 3);
  assert.throws(() => narrationAnchorSec('take+mark:wait+2', 2, seg, specSegs[1], marks, map), /outside its kept footage/);
  // Unspliced segments are unchanged.
  close(narrationAnchorSec('intro+mark:say:n1', 2, {start: 0, dur: 3}, {id: 'intro'}, marks, null), 1.5);
});

test('sayCutInside reports a splice that cuts under a spoken line', () => {
  // n1 at 1.5 s, 2 s long: inside 0-4. 3 s long: runs past the cut at 4 s.
  assert.equal(sayCutInside('n1', 2, timeline, marksById, mapById), null);
  close(sayCutInside('n1', 3, timeline, marksById, mapById), 2.5);
  assert.equal(sayCutInside('n1', 3, timeline, marksById, new Map()), null, 'no splice, no cut');
});

test('schema accepts keep together with narration said in the segment', () => {
  const {ok, errors} = validateDemoSpec({name: 'x', segments: [{id: 'take', type: 'browser', script: './s.mjs', keep}],
    narration: {voice: 'en-US-AndrewNeural', segments: [{id: 'n1', text: 'hello'}]}});
  assert.ok(ok, errors.join('; '));
});

// --- closing card ---------------------------------------------------------------

const outroFindings = (spec, {cardDur, lineAt, lineDur = 2}) => {
  const total = 40 + cardDur;
  return lintTimeline({total, lines: [{id: 'n9', at: lineAt, dur: lineDur, text: 'Keep the database.'}], outro: {start: 40, dur: cardDur}},
    lintOptions(spec)).filter((f) => f.code === 'outro-long');
};

test('lintOptions: the demo\'s lint block over the defaults', () => {
  assert.equal(lintOptions({}).maxOutro, 3);
  assert.equal(lintOptions({lint: {maxOutro: 5, strict: true}}).maxOutro, 5);
  assert.equal(lintOptions({lint: {maxOutro: 5}}).maxGap, LINT_DEFAULTS.maxGap);
});

test('maxOutro is honoured for the card length and for the picture after the last word', () => {
  // A 5 s CTA card with its line said over it from +0.35 s.
  assert.equal(outroFindings({}, {cardDur: 5, lineAt: 40.35}).length, 1, 'default 3 s: the 5 s card is flagged');
  assert.deepEqual(outroFindings({lint: {maxOutro: 5}}, {cardDur: 5, lineAt: 40.35}), [], 'maxOutro 5: a 5 s card passes');
  const long = outroFindings({lint: {maxOutro: 5}}, {cardDur: 5.5, lineAt: 40.35});
  assert.equal(long.length, 1);
  assert.match(long[0].msg, /closing card runs 5\.5s \(max 5s\)/);
  // The last word said before the card: 1 s of take + the 5 s card after it.
  const tail = outroFindings({lint: {maxOutro: 5}}, {cardDur: 5, lineAt: 37});
  assert.equal(tail.length, 1);
  assert.match(tail[0].msg, /6\.0s of picture after the last word \(max 5s\)/);
});

test('a last line said over the card counts as the last word', () => {
  // 3 s card, the line runs 40.35-42.35: 0.65 s of picture after it.
  assert.deepEqual(outroFindings({}, {cardDur: 3, lineAt: 40.35}), []);
  // The same card with the line ending before it: 3 s card + 1.5 s of take.
  assert.equal(outroFindings({}, {cardDur: 3, lineAt: 36.5}).length, 1);
});
