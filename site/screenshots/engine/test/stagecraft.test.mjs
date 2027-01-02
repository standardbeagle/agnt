// Narration-driven timing (d.say / tape `Say`), the camera, the cursor glide and
// the page-load head trim — the pure parts, no chromium, ffmpeg or edge-tts.
// First: every temp file this file makes goes in a sandbox removed at exit.
import path from 'node:path';
import {tempDir} from './tmp.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {expandSays, vhsSeconds} from '../lib/vhs.mjs';
import {cameraFor, uncamera, glidePath} from '../lib/stage.mjs';
import {resolveSayAnchor, synthNarration, spokenText} from '../lib/narration.mjs';
import {validateDemoSpec} from '../lib/schema.mjs';
import {splitCues} from '../lib/assemble.mjs';
import {shiftMarks} from '../lib/browser-marks.mjs';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

test('vhsSeconds parses ms, s, m and bare numbers', () => {
  close(vhsSeconds('500ms'), 0.5);
  close(vhsSeconds('2.5s'), 2.5);
  close(vhsSeconds('1m'), 60);
  close(vhsSeconds('3'), 3);
});

test('expandSays: Say becomes Sleep of line+breath, marked at the estimated tape time', () => {
  const {tape, marks} = expandSays(
    ['Type "abcd"', 'Enter', 'Sleep 1s', 'Say n1', 'Type@10ms "xy"', 'Say n2'],
    '100ms', {n1: 2.0, n2: 1.0}, 500);
  assert.deepEqual(tape, ['Type "abcd"', 'Enter', 'Sleep 1s', 'Sleep 2.50s', 'Type@10ms "xy"', 'Sleep 1.50s']);
  // 4 chars x .1 + Enter .1 + 1s = 1.5s; then 2.5s of Say + 2 x .01 = 4.02s
  assert.deepEqual(marks, [{name: 'say:n1', tMs: 1500}, {name: 'say:n2', tMs: 4020}]);
});

test('expandSays: hidden time does not count, a Say while hidden drops no mark', () => {
  const {marks} = expandSays(['Hide', 'Type "long setup"', 'Sleep 5s', 'Show', 'Say a'], '50ms', {a: 1});
  assert.deepEqual(marks, [{name: 'say:a', tMs: 0}]);
});

test('expandSays: an unknown line id fails loud', () => {
  assert.throws(() => expandSays(['Say nope'], '50ms', {}), /no narration line nope/);
});

test('cameraFor centres the rect and clamps to the page edge', () => {
  const view = {width: 1920, height: 1080};
  const mid = cameraFor({x: 860, y: 440, width: 200, height: 200}, view, {scale: 2});
  close(mid.s, 2); close(mid.tx, 960 - 2 * 960); close(mid.ty, 540 - 2 * 540);
  // Top-left corner target: translate clamps at 0 so nothing past the edge shows.
  const corner = cameraFor({x: 0, y: 0, width: 100, height: 100}, view, {scale: 2});
  assert.equal(corner.tx, 0); assert.equal(corner.ty, 0);
  // Bottom-right: clamps at view*(1-s).
  const br = cameraFor({x: 1820, y: 980, width: 100, height: 100}, view, {scale: 2});
  close(br.tx, -1920); close(br.ty, -1080);
});

test('cameraFor fits with padding, capped at max and floored at 1', () => {
  const view = {width: 1920, height: 1080};
  assert.equal(cameraFor({x: 0, y: 0, width: 4000, height: 3000}, view).s, 1);
  assert.equal(cameraFor({x: 900, y: 500, width: 10, height: 10}, view).s, 2.6);
  close(cameraFor({x: 0, y: 0, width: 864, height: 440}, view, {pad: 48}).s, 1920 / 960);
});

test('uncamera inverts a camera transform', () => {
  const cam = {s: 2, tx: -300, ty: -100};
  const r = uncamera({x: 2 * 200 - 300, y: 2 * 150 - 100, width: 80, height: 40}, cam);
  assert.deepEqual(r, {x: 200, y: 150, width: 40, height: 20});
});

test('glidePath eases from a to b and lands exactly on b', () => {
  const pts = glidePath({x: 0, y: 0}, {x: 100, y: 50}, 10);
  assert.equal(pts.length, 10);
  assert.deepEqual(pts[9], {x: 100, y: 50});
  assert.ok(pts[0].x < 10, 'starts slow');
  close(pts[4].x, 50, 1e-9);
});

test('shiftMarks rebases on the ready mark and drops page-load marks', () => {
  const {offsetMs, events} = shiftMarks(
    [{name: 'early', tMs: 100}, {name: 'ready', tMs: 900}, {name: 'say:n1', tMs: 1500}], 'ready');
  assert.equal(offsetMs, 900);
  assert.deepEqual(events, [{name: 'ready', tMs: 0}, {name: 'say:n1', tMs: 600}]);
  assert.equal(shiftMarks([{name: 'x', tMs: 5}], 'ready').offsetMs, 0);
});

test('resolveSayAnchor places a line at its segment start + say mark', () => {
  const timeline = [{id: 'a', start: 0}, {id: 'b', start: 4.2}];
  const marks = new Map([['b', [{name: 'say:n1', tMs: 1500}]]]);
  close(resolveSayAnchor('n1', timeline, marks, [{id: 'a'}, {id: 'b'}]), 5.7);
});

test('resolveSayAnchor fails loud: unsaid, said twice, keep ranges, past trimSeconds', () => {
  const tl = [{id: 'a', start: 0}, {id: 'b', start: 3}];
  assert.throws(() => resolveSayAnchor('n9', tl, new Map(), []), /no segment said it/);
  const twice = new Map([['a', [{name: 'say:n1', tMs: 1}]], ['b', [{name: 'say:n1', tMs: 1}]]]);
  assert.throws(() => resolveSayAnchor('n1', tl, twice, []), /more than one segment/);
  const one = new Map([['a', [{name: 'say:n1', tMs: 5000}]]]);
  assert.throws(() => resolveSayAnchor('n1', tl, one, [{id: 'a', keep: [['start', 'end']]}]), /keep ranges/);
  assert.throws(() => resolveSayAnchor('n1', tl, one, [{id: 'a', trimSeconds: 4}]), /trimSeconds/);
});

test('synthNarration returns each line duration through the TTS cache seam', (t) => {
  const runs = [], asked = [];
  const spec = {narration: {voice: 'v', rate: '+0%', segments: [{id: 'n1', text: 'agnt sees it'}, {id: 'n2', text: 'two'}]}};
  const durs = synthNarration(spec, path.join(tempDir(t, 'synth-test-'), 'cache'), {
    run: (v, r, spoken, mp3, srt) => { runs.push(spoken); require_write(mp3); require_write(srt); },
    lengths: (files) => { asked.push(files.map((f) => path.basename(f))); return [1.25, 0.5]; },
    log: () => {},
  });
  assert.deepEqual(durs, {n1: 1.25, n2: 0.5});
  assert.deepEqual(runs, ['agent sees it', 'two']);
  assert.deepEqual(asked, [['vo-n1.mp3', 'vo-n2.mp3']], 'all lengths are asked for at once');
  assert.equal(spokenText('Use agnt.'), 'Use agent.');
});

test('schema accepts a narration line with no at, and validates captionLayout', () => {
  const spec = {name: 's', segments: [{id: 'c', type: 'card', title: 't', sub: 's'}],
    narration: {voice: 'v', captionLayout: 'lower-left', segments: [{id: 'n1', text: 'hi'}]}};
  assert.deepEqual(validateDemoSpec(spec).errors, []);
  spec.narration.captionLayout = 'middle';
  assert.ok(validateDemoSpec(spec).errors.some((e) => /captionLayout/.test(e)));
});

import fs from 'node:fs';
function require_write(f) { fs.writeFileSync(f, 'x'); }

test('splitCues breaks a long cue into one-line chunks covering the same time', () => {
  const out = splitCues([{start: 1, end: 5, text: 'aaaa bbbb cccc dddd'}, {start: 6, end: 7, text: 'short'}], 9);
  assert.deepEqual(out.map((c) => c.text), ['aaaa bbbb', 'cccc dddd', 'short']);
  assert.equal(out[0].start, 1); assert.equal(out[1].end, 5); close(out[0].end, 3);
});

test('splitCues balances lines and never overlaps adjacent cues', () => {
  const out = splitCues([{start: 0, end: 4, text: 'one two three four five six seven eight nine ten eleven'}], 40);
  assert.equal(out.length, 2);
  assert.ok(Math.min(...out.map((c) => c.text.length)) >= 20, out.map((c) => c.text).join(' | '));
  const ov = splitCues([{start: 0, end: 2.05, text: 'a'}, {start: 2, end: 3, text: 'b'}], 40);
  assert.ok(ov[0].end <= ov[1].start);
});

// --- Phase V-A engine: camera panes, wipe/compare geometry, captions, marks ---
import {compareLayout, legiblePx, rectInside, unionRect, wipeDividerX, wipeSplitFor} from '../lib/stage.mjs';
import {breakLine, keepPieces, mapTakeTime} from '../lib/assemble.mjs';

test('cameraFor frames inside an app pane and never shows past the bounds', () => {
  const view = {width: 1920, height: 1080};
  const pane = {x: 620, y: 0, width: 1300, height: 1080};
  // Unzoomed, with a reflowed lane (bounds = pane): identity.
  const id = cameraFor(pane, view, {pane, bounds: pane, pad: 0});
  close(id.s, 1); close(id.tx, 0); close(id.ty, 0);
  // A target at the pane's left edge: the app's left edge stays on the pane edge.
  const edge = cameraFor({x: 640, y: 100, width: 80, height: 80}, view, {pane, bounds: pane, scale: 2});
  close(edge.s * 620 + edge.tx, 620);
  // A centred target lands on the pane's centre.
  const mid = cameraFor({x: 1220, y: 490, width: 100, height: 100}, view, {pane, bounds: pane, scale: 1.5});
  close(mid.s * 1270 + mid.tx, 620 + 650);
});

test('unionRect and rectInside', () => {
  assert.deepEqual(unionRect([{x: 10, y: 10, width: 10, height: 10}, {x: 30, y: 0, width: 5, height: 5}, null]),
    {x: 10, y: 0, width: 25, height: 20});
  assert.equal(unionRect([]), null);
  assert.ok(rectInside({x: 10, y: 10, width: 5, height: 5}, {x: 0, y: 0, width: 20, height: 20}, 2));
  assert.ok(!rectInside({x: 10, y: 10, width: 5, height: 5}, {x: 0, y: 0, width: 16, height: 20}, 2));
});

test('wipe split: BEFORE left of the divider, AFTER right, divider on the change', () => {
  // Divider at progress p sits at W*(1-p): p=0 → right edge (all BEFORE).
  close(wipeDividerX(0, 1920), 1920); close(wipeDividerX(1, 1920), 0);
  const r = {x: 1200, y: 100, width: 200, height: 50};
  const p = wipeSplitFor(r, 1920);
  const x = wipeDividerX(p, 1920);
  assert.ok(x >= r.x && x <= r.x + r.width, `divider ${x} misses ${JSON.stringify(r)}`);
  // Clamped so both sides stay visible.
  assert.ok(wipeSplitFor({x: 0, y: 0, width: 4, height: 4}, 1920) <= 0.95);
});

test('compareLayout fills the frame with two large tiles and zooms to the subject', () => {
  const view = {width: 1920, height: 980};
  const full = compareLayout(view, null);
  close(full.tile.width * 2 + 3 * full.tile.gap, 1920);
  // Whole-frame subject: the tile is the picture, with nothing letterboxed.
  close(full.img.width, full.tile.width); close(full.img.height, full.tile.height);
  assert.ok(full.tile.height + full.tile.labelH + 2 * full.tile.gap <= 980);
  assert.ok(full.tile.gap >= 48, 'room for the corner marks at the frame edge');
  // A small subject is shown larger (capped at 1.6x) and centred in the tile.
  const z = compareLayout(view, {x: 800, y: 400, width: 300, height: 200});
  close(z.scale, 1.6);
  close(z.img.left + z.scale * 950, z.tile.width / 2);
  assert.ok(z.img.left <= 0 && z.img.left >= z.tile.width - z.img.width);
  // crop: the tile is the subject and nothing else.
  const c = compareLayout(view, {x: 100, y: 300, width: 600, height: 400}, {crop: true});
  close(c.tile.width, 600 * c.scale); close(c.tile.height, 400 * c.scale);
  close(c.img.left, -100 * c.scale); close(c.img.top, -300 * c.scale);
  assert.ok(c.tile.width * 2 + 3 * c.tile.gap <= 1920 && c.tile.height + c.tile.labelH + 2 * c.tile.gap <= 980);
});

test('legiblePx: the type floor is 26 px on the 1080p frame', () => {
  assert.equal(legiblePx(1.5), 17.5);
  assert.ok(legiblePx(1.5) * 1.5 >= 26);
  assert.equal(legiblePx(1), 26);
});

test('breakLine prefers clause boundaries and never strands an article', () => {
  const lines = breakLine('One click sends the width and every finding to your coding assistant.', 40);
  assert.ok(lines.length <= 3 && lines.every((l) => l.length <= 40), lines.join(' | '));
  for (const l of lines.slice(0, -1)) assert.doesNotMatch(l, /\b(the|a|an|to|and|every|your)$/i, lines.join(' | '));
  const clause = breakLine('agnt runs a proxy in front of your app, so the assistant reads the measurements.', 50);
  assert.match(clause[0], /,$/, clause.join(' | '));
  assert.deepEqual(breakLine('short line', 40), ['short line']);
  // "about" is a preposition too: no line ends "…ask Claude about".
  const about = breakLine("So they ask Claude about it, right in agnt's panel.", 50);
  assert.ok(about.length === 2, about.join(' | '));
  assert.doesNotMatch(about[0], /\babout$/, about.join(' | '));
});

test('mapTakeTime maps take marks through keep ranges and trim', () => {
  const marks = [{name: 'a', tMs: 2000}, {name: 'b', tMs: 5000}];
  const pieces = keepPieces([['start', 'mark:a'], ['mark:b', 'end']], marks, 10);
  assert.deepEqual(pieces, [[0, 2], [5, 10]]);
  assert.equal(mapTakeTime(1, {pieces}), 1);
  assert.equal(mapTakeTime(3, {pieces}), null);     // spliced out
  assert.equal(mapTakeTime(6, {pieces}), 3);        // 2 s kept + 1 s into piece 2
  assert.equal(mapTakeTime(6, {trimSeconds: 5}), null);
  assert.equal(mapTakeTime(4, {}), 4);
});

test('schema: coldopen segments, card motion fields, audio, lint, brand band', () => {
  const ok = {name: 's', captionBand: 100, brand: {image: 'x.png', position: 'band'},
    audio: {music: true, musicLufs: -30}, lint: {strict: false, maxGap: 2.5}, wordmark: true,
    segments: [
      {id: 'hook', type: 'coldopen', from: 'take', at: 'mark:fixed-0.5', dur: 2, text: 'F to A in 40 seconds'},
      {id: 'take', type: 'browser', script: './t.mjs'},
      {id: 'out', type: 'card', title: 't', sub: 's', chip: 'F → A', animate: true},
    ],
    narration: {voice: 'v', segments: [{id: 'n1', text: 'hi', beat: 'fixed'}]}};
  assert.deepEqual(validateDemoSpec(ok).errors, []);
  const bad = structuredClone(ok);
  bad.segments[0].from = 'nope'; bad.segments[0].dur = 9; bad.audio = {music: 'yes'}; bad.lint = {strict: 1};
  bad.narration.segments[0].beat = 3;
  const errs = validateDemoSpec(bad).errors.join('\n');
  for (const k of ['from', 'dur', 'audio.music', 'lint.strict', 'beat']) assert.match(errs, new RegExp(k.replace('.', '\\.')));
  // A cold open may run to 5 s, long enough for a spoken first line over it.
  const at = (dur) => validateDemoSpec({...ok, segments: [{...ok.segments[0], dur}, ...ok.segments.slice(1)]}).errors;
  assert.deepEqual(at(5), []);
  assert.match(at(5.1).join('\n'), /dur: must be 0\.8-5 seconds/);
  const where = (textAt) => validateDemoSpec({...ok, segments: [{...ok.segments[0], textAt}, ...ok.segments.slice(1)]}).errors;
  assert.deepEqual(where('bottom'), []);
  assert.match(where('left').join('\n'), /textAt: must be top, middle or bottom/);
});
