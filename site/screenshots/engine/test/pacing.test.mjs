// Pacing lint and timing report (lib/pacing.mjs): pure, no ffmpeg.
// First: every temp file this file makes goes in a sandbox removed at exit.
import './tmp.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {complement, deadAir, formatReport, lintTimeline, mergeIntervals, parseFreezes, voGaps} from '../lib/pacing.mjs';

test('interval helpers merge and complement', () => {
  assert.deepEqual(mergeIntervals([[3, 4], [0, 1], [0.5, 2]]), [[0, 2], [3, 4]]);
  assert.deepEqual(complement([[1, 2], [3, 4]], 5), [[0, 1], [2, 3], [4, 5]]);
  assert.deepEqual(complement([], 2), [[0, 2]]);
});

test('parseFreezes reads freezedetect output, closing an open freeze at the end', () => {
  const err = `[freezedetect @ 0x1] lavfi.freezedetect.freeze_start: 1.2
[freezedetect @ 0x1] lavfi.freezedetect.freeze_duration: 3
[freezedetect @ 0x1] lavfi.freezedetect.freeze_end: 4.2
[freezedetect @ 0x1] lavfi.freezedetect.freeze_start: 9.5`;
  assert.deepEqual(parseFreezes(err, 12), [[1.2, 4.2], [9.5, 12]]);
});

test('dead air needs all three: no voice, no effect, a still picture', () => {
  const base = {total: 20, vo: [[0, 4], [10, 14]], freezes: [[4, 10]]};
  assert.deepEqual(deadAir(base), [[4, 10]]);
  // An effect splits it; only the part longer than 2.5 s is flagged.
  assert.deepEqual(deadAir({...base, sfx: [6.5]}), [[7, 10]]);
  // Motion (no freeze) is never dead air.
  assert.deepEqual(deadAir({...base, freezes: []}), []);
  // A declared hold excuses its span.
  assert.deepEqual(deadAir({...base, holds: [[4, 10]]}), []);
});

test('lintTimeline flags dead air, early cues, long outros, a still cold open and "agent"', () => {
  const lines = [
    {id: 'n1', at: 0.3, dur: 3, text: 'Someone saves a customer.'},
    {id: 'n2', at: 4, dur: 3, text: 'The agent reads the incident.', beatAt: 5},
    {id: 'n3', at: 12, dur: 2, text: 'Done.'},
  ];
  const f = lintTimeline({total: 20, lines, freezes: [[0.5, 1.5], [7, 11.5]], outro: {start: 15, dur: 5}});
  const codes = f.map((x) => x.code);
  assert.ok(codes.includes('dead-air'), codes.join());
  assert.ok(codes.includes('cue-early'));
  assert.equal(codes.filter((c) => c === 'outro-long').length, 2);  // card 5 s + 6 s tail
  assert.ok(codes.includes('cold-open'));
  assert.ok(codes.includes('agent-word'));
  assert.ok(f.every((x) => x.level === 'warn'));
});

test('a voice line running past the end is flagged vo-cut', () => {
  const f = lintTimeline({total: 10, lines: [{id: 'n9', at: 8, dur: 2.4, text: 'agnt. Try it.'}], freezes: []});
  assert.deepEqual(f.map((x) => x.code), ['vo-cut']);
});

test('a clean timeline lints clean', () => {
  const lines = [{id: 'n1', at: 0, dur: 4, text: 'Your coding assistant sees the page.'},
    {id: 'n2', at: 5, dur: 4, text: 'It fixes the source, and agnt reloads.', beatAt: 5.2}];
  assert.deepEqual(lintTimeline({total: 11, lines, freezes: [], outro: {start: 9, dur: 2}}), []);
});

test('voGaps lists silences longest first; formatReport prints the timeline and findings', () => {
  const g = voGaps([[1, 2], [5, 6]], 7);
  assert.deepEqual(g.map((x) => x.dur), [3, 1, 1]);
  const r = formatReport({name: 'demo', total: 7, timeline: [{id: 'a', start: 0, dur: 7}],
    lines: [{id: 'n1', at: 1, dur: 1, text: 'hi'}], sfx: [{name: 'click', at: 1}],
    findings: [{level: 'warn', code: 'dead-air', at: 2, msg: 'x'}], music: '-30 LUFS'});
  assert.match(r, /timing report · demo · 7\.0s/);
  assert.match(r, /n1 .* gap  1\.0s/);
  assert.match(r, /click×1/);
  assert.match(r, /warn dead-air/);
});

test('a voice line starting over the previous one is flagged vo-overlap', () => {
  const lines = (at2) => [{id: 'a', at: 1, dur: 2, text: 'one'}, {id: 'b', at: at2, dur: 1, text: 'two'}];
  const codes = (at2) => lintTimeline({total: 10, lines: lines(at2)}, {maxGap: 99}).map((x) => x.code);
  assert.deepEqual(codes(2.8), ['vo-overlap']);
  assert.deepEqual(codes(2.9), []); // within the silent edge of a take
  assert.deepEqual(codes(3.4), []);
});
