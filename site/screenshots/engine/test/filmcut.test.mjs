// The one-pass renderer: the switch, and the manifest the engine writes for
// filmcut. A stand-in program answers here; the real one has its own tests, and
// `make demo-assemble-check` runs both together.
import './tmp.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chooseRenderer, costLine, cutPieces, cutTimeoutMs, effortOf, filmOverlays, filmcutRenderer, voiceLengths} from '../lib/filmcut.mjs';
import {ffmpegRenderer, subStyleFor} from '../lib/render-ffmpeg.mjs';
import {captionAt, captionHTML} from '../lib/cards.mjs';
import {dropOtherForm, frameListDur, takeFile, writeFrameList} from '../lib/screencast.mjs';
import {assemble} from '../lib/assemble.mjs';
import {inspectDemo} from '../lib/inspect.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'filmcut-'));

test('AGNT_DEMO_RENDERER picks the renderer; filmcut without it', () => {
  assert.equal(chooseRenderer({}, () => true), filmcutRenderer);
  assert.equal(chooseRenderer({AGNT_DEMO_RENDERER: 'filmcut'}, () => true), filmcutRenderer);
  assert.equal(chooseRenderer({AGNT_DEMO_RENDERER: 'ffmpeg'}, () => false), ffmpegRenderer, 'ffmpeg needs no program');
  assert.throws(() => chooseRenderer({AGNT_DEMO_RENDERER: 'flimcut'}), /ffmpeg or filmcut, not 'flimcut'/);
});

test('a missing program stops the run and says how to get it', () => {
  assert.throws(() => chooseRenderer({}, () => false), /no program at .*filmcut.*make filmcut.*AGNT_DEMO_RENDERER=ffmpeg/);
  assert.throws(() => chooseRenderer({AGNT_FILMCUT: '/gone'}, () => false), /\/gone: AGNT_FILMCUT names it/);
});

test('cutPieces takes a part of already cut footage', () => {
  const pieces = [[1, 3], [5, 6], [9, 12]];
  assert.deepEqual(cutPieces(pieces, 0, Infinity), pieces);
  assert.deepEqual(cutPieces(pieces, 0, 2.5), [[1, 3], [5, 5.5]], 'a tail trim');
  assert.deepEqual(cutPieces(pieces, 1, 4), [[2, 3], [5, 6], [9, 10]], 'a cold open over two cuts');
  assert.deepEqual(cutPieces(pieces, 2, 3), [[5, 6]]);
});

test('the effort is that of the ffmpeg renderer', () => {
  assert.deepEqual(effortOf({height: 1080}, {}), {crf: 33, cpuUsed: 5, realtime: true, threads: 4});
  assert.deepEqual(effortOf({height: 1440, hq: true}, {FLEET_RUN_CORES: '2'}), {crf: 30, cpuUsed: 2, realtime: false, threads: 2});
});

test('what a film cost is one line: the clock, the memory if it is known, and every phase', () => {
  const spent = {clock: 24.04, sound: 2, encoding: 20.26};
  assert.equal(costLine({spent, peakMemory: 211e6}), 'took 24.0s and up to 211 MB; seconds by phase: sound 2.0, encoding 20.3');
  assert.equal(costLine({spent}), 'took 24.0s; seconds by phase: sound 2.0, encoding 20.3');
});

const VIEW = {width: 1920, height: 1080, fps: 30, band: 100};
test('overlays: type at the cold open, captions, wordmark and logo in the band', () => {
  const pic = (file, w, h) => ({file, size: [w, h]});
  const film = {totalDur: 20, cardRanges: [[17, 20]], cues: [{start: 3, end: 5}], wordmark: {ranges: [[3, 4]]},
    timeline: [{start: 0, dur: 2, opening: {pictures: [pic('t0', 801, 100), pic('t1', 801, 100)], lead: 2, at: {bottom: 932}}}, {start: 2, dur: 15}]};
  const style = subStyleFor({captionBand: 100, viewport: VIEW});
  const o = filmOverlays(film, VIEW, {captions: [pic('c', 600, 66)], style, wordmark: pic('w', 200, 50), logo: pic('l', 150, 40), brand: {mode: 'band', pad: 40, opacity: 0.6}});
  assert.deepEqual(o, [
    {picture: 't0', x: 560, y: 832, during: [[2 / 30, 3 / 30]]},
    {picture: 't1', x: 560, y: 832, during: [[3 / 30, 2]]},
    {picture: 'c', x: 660, y: 999, during: [[3, 5]]},
    {picture: 'w', x: 40, y: 1005, during: [[0, 17]], opacity: 0.72},
    {picture: 'w', x: 40, y: 1005, during: [[3, 4]]},
    {picture: 'l', x: 1730, y: 1010, during: [[0, 20]], opacity: 0.6},
  ]);
  const cards = filmOverlays({...film, timeline: []}, VIEW, {logo: pic('l', 220, 60), brand: {mode: 'cards', corner: 'bottom-left', pad: 32, opacity: 0.85}});
  assert.deepEqual(cards, [{picture: 'l', x: 32, y: 988, during: [[17, 20]], opacity: 0.85}]);
});

test('a caption is set as the burned ones are: line height, face, place and box of its style', () => {
  const band = subStyleFor({captionBand: 100, viewport: VIEW}), bottom = subStyleFor({viewport: VIEW});
  // 17.5 of 288 script units at 1080 px is a line of 65.6 px: 49.12 px type in this face.
  assert.match(captionHTML('a < b', band, VIEW), /local\("agnt Caption"\)[\s\S]*font:400 49\.12px[\s\S]*a &lt; b/);
  assert.doesNotMatch(captionHTML('x', band, VIEW), /background/);
  assert.match(captionHTML('x', bottom, VIEW), /background:rgba\(23,19,16,0\.373\)/);
  assert.deepEqual(captionAt(subStyleFor({narration: {captionLayout: 'lower-left'}, viewport: VIEW}), VIEW, [400, 40]), {x: 90, y: 943});
  assert.equal(captionAt(subStyleFor({narration: {captionLayout: 'top'}, viewport: VIEW}), VIEW, [400, 40]).y, 53);
});

test('a take is kept as frames or as a video, never both', () => {
  const dir = tmp(), frames = path.join(dir, 's-frames');
  fs.mkdirSync(frames);
  for (const f of ['a.jpg', 'b.jpg', 'c.jpg']) fs.writeFileSync(path.join(frames, f), f);
  fs.writeFileSync(path.join(dir, 's.webm'), 'old');
  assert.equal(takeFile(dir, 's'), path.join(dir, 's.webm'));
  const {list} = writeFrameList({frames: [{file: 'a.jpg', wallMs: 0}, {file: 'b.jpg', wallMs: 600}, {file: 'c.jpg', wallMs: 900}], dir: frames, t0: 0, startMs: 700, endMs: 1700});
  dropOtherForm(dir, 's', list);
  assert.equal(takeFile(dir, 's'), list);
  assert.equal(frameListDur(list), 1);
  assert.deepEqual(fs.readdirSync(frames).sort(), ['b.jpg', 'c.jpg', 'frames.ffconcat'], 'frames outside the window are gone');
  assert.equal(fs.existsSync(path.join(dir, 's.webm')), false);
  const runs = [];
  inspectDemo({viewport: VIEW, segments: [{id: 's', type: 'browser'}]}, {demoDir: dir, workDir: dir, outDir: path.join(dir, 'out')}, {},
    {run: (a) => runs.push(a), log: {log() {}, error: assert.fail}});
  assert.deepEqual(runs[0].slice(0, 6), ['-f', 'concat', '-safe', '0', '-i', list], '--inspect reads the frames');
  dropOtherForm(dir, 's', path.join(dir, 's.webm'));
  assert.equal(fs.existsSync(frames), false);
});

test('the whole film goes to filmcut as one manifest', async () => {
  const dir = tmp(), workDir = path.join(dir, '.work'), outDir = path.join(dir, 'out');
  fs.mkdirSync(workDir);
  for (const id of ['a', 'b']) fs.writeFileSync(path.join(workDir, id + '.webm'), 'take');
  fs.writeFileSync(path.join(workDir, 'b.json'), JSON.stringify({events: [{name: 'x', tMs: 4000}]}));
  const film = fileURLToPath(new URL('../../demos/ci-fixture/takes/clip-a.webm', import.meta.url));
  // Every take is 10 s long; a cut one as long as its cuts. The film it "makes" is a real one.
  const program = path.join(dir, 'filmcut');
  fs.writeFileSync(program, `#!${process.execPath}
const fs = require('fs'), [what, file, out] = process.argv.slice(2), film = JSON.parse(fs.readFileSync(file));
fs.appendFileSync(${JSON.stringify(path.join(dir, 'asked'))}, what + ' ' + film.segments.map((s) => s.id + (s.cuts ? ' cut' : '')) + '\\n');
let at = 0;
const segments = film.segments.map((s) => { const seconds = s.cuts ? s.cuts.reduce((t, [a, b]) => t + b - a, 0) : 10; at += seconds; return {id: s.id, start: at - seconds, seconds}; });
if (what === 'cut') { fs.writeFileSync(film.poster.file, 'poster'); fs.copyFileSync(${JSON.stringify(film)}, out); fs.copyFileSync(file, ${JSON.stringify(path.join(dir, 'seen.json'))}); }
console.log(JSON.stringify({seconds: at, segments, ...(what === 'cut' ? {still: [[0, 1]], encoded: 3, bytes: 4, spent: {clock: 1}} : {})}));
`, {mode: 0o755});
  const was = {...process.env};
  Object.assign(process.env, {AGNT_DEMO_RENDERER: 'filmcut', AGNT_FILMCUT: program});
  try {
    const spec = {name: 'f', viewport: {width: 640, height: 400}, fps: 25, segments: [
      {id: 'open', type: 'coldopen', from: 'b', at: 'mark:x', dur: 2},
      {id: 'a', type: 'browser'},
      {id: 'b', type: 'browser', keep: [['start', 'mark:x+1'], ['mark:x+3', 'end']], trimSeconds: 7}]};
    fs.mkdirSync(outDir);
    fs.writeFileSync(path.join(outDir, 'f.mp4'), 'of an earlier film');
    const {out} = await assemble(spec, {demoDir: dir, workDir, outDir});
    assert.ok(fs.readFileSync(out).equals(fs.readFileSync(film)), 'a film without a voice is what filmcut wrote');
    assert.equal(fs.readFileSync(path.join(outDir, 'f-poster.jpg'), 'utf8'), 'poster');
    assert.equal(fs.existsSync(path.join(outDir, 'f.mp4')), false, 'an earlier film\'s MP4 does not stay beside this one');
  } finally {
    for (const k of ['AGNT_DEMO_RENDERER', 'AGNT_FILMCUT']) if (was[k] === undefined) delete process.env[k]; else process.env[k] = was[k];
  }
  const take = (id) => path.join(workDir, id + '.webm');
  const seen = JSON.parse(fs.readFileSync(path.join(dir, 'seen.json'), 'utf8'));
  assert.deepEqual(seen.segments, [
    {id: 'open', take: take('b'), cuts: [[4, 5], [7, 8]], push: 1.07},
    {id: 'a', take: take('a'), cuts: [[0, 10]]},
    {id: 'b', take: take('b'), cuts: [[0, 5], [7, 9]]},
  ]);
  // `b` is asked for twice by the assembly and once by the renderer: its whole take is measured once, and its cuts once.
  assert.deepEqual(fs.readFileSync(path.join(dir, 'asked'), 'utf8').trim().split('\n'),
    ['measure a', 'measure b', 'measure b cut', 'measure open cut', 'cut open cut,a cut,b cut']);
  const kept = JSON.parse(fs.readFileSync(path.join(workDir, 'whole-report.json'), 'utf8'));
  assert.deepEqual([kept.encoded, kept.bytes, kept.spent, kept.still], [3, 4, {clock: 1}, [[0, 1]]], 'the whole report is kept');
  assert.deepEqual([seen.poster, seen.mp4], [{file: path.join(workDir, 'poster.jpg'), at: 2}, undefined]);
  assert.deepEqual([seen.width, seen.height, seen.fps, seen.band, seen.stillSeconds, seen.overlays], [640, 400, 25, 0, 0.6, []]);
  const timing = JSON.parse(fs.readFileSync(path.join(outDir, 'f.timing.json'), 'utf8'));
  assert.deepEqual(timing.timeline.map((t) => [t.id, t.start, t.dur]), [['open', 0, 2], ['a', 2, 10], ['b', 12, 7]]);
  assert.deepEqual(timing.freezes, [[0, 1]], 'the pacing lint gets its still spans from filmcut');
});

test('the sound is in the manifest, and the film filmcut writes is done', async () => {
  const workDir = tmp(), program = path.join(workDir, 'filmcut');
  const [out, poster, mp4] = ['out.webm', 'out.jpg', 'out.mp4'].map((f) => path.join(workDir, f));
  // It "makes" a film that is the manifest it was given.
  fs.writeFileSync(program, `#!${process.execPath}
const fs = require('fs'), film = JSON.parse(fs.readFileSync(process.argv[3]));
fs.copyFileSync(process.argv[3], process.argv[4]);
fs.writeFileSync(film.poster.file, 'poster at ' + film.poster.at);
fs.writeFileSync(film.mp4, 'mp4');
console.log(JSON.stringify({seconds: 9, segments: [], still: [], encoded: 1, bytes: 1, spent: {clock: 1}}));
`, {mode: 0o755});
  const film = {timeline: [{id: 'a', take: 'a.webm', cuts: [[0, 9]], start: 0, dur: 9}], totalDur: 9, cardRanges: [], cues: [],
    voiced: [{mp3: '/v/n1.mp3', at: 1.25}],
    audio: {bed: {file: '/a/bed.wav', gainDb: -9.5}, duckDb: 12, sfxGainDb: -3, sfx: [{name: 'click', at: 4, file: '/a/click.wav'}]}};
  const was = process.env.AGNT_FILMCUT;
  process.env.AGNT_FILMCUT = program;
  try {
    const renderer = filmcutRenderer({spec: {viewport: VIEW, poster: 7.5, mp4: true}, view: VIEW, demoDir: workDir, workDir});
    await renderer.join(film, 0.6);
    await renderer.finish(film, {webm: out, poster, mp4});
  } finally {
    if (was === undefined) delete process.env.AGNT_FILMCUT; else process.env.AGNT_FILMCUT = was;
  }
  assert.deepEqual([poster, mp4].map((f) => fs.readFileSync(f, 'utf8')), ['poster at 7.5', 'mp4']);
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')).sound, {
    voice: {lines: [{file: '/v/n1.mp3', at: 1.25}], lufs: -16, truePeakDb: -1.5},
    bed: {file: '/a/bed.wav', gainDb: -9.5, fadeIn: 0.6, fadeOut: 1.8, duck: {threshold: 0.005, ratio: 2, attackMs: 25, releaseMs: 600, knee: 3}},
    effects: {gainDb: -3, events: [{name: 'click', file: '/a/click.wav', at: 4}]},
    limiter: {limit: 0.84, attackMs: 5, releaseMs: 60},
  });
});

test('filmcut is asked once for the lengths of all voice files', () => {
  const dir = tmp(), program = path.join(dir, 'filmcut'), calls = path.join(dir, 'calls');
  fs.writeFileSync(program, `#!${process.execPath}
require('fs').appendFileSync(${JSON.stringify(calls)}, process.argv.slice(2).join(' ') + '\\n');
console.log(JSON.stringify({seconds: process.argv.slice(3).map((f) => f.length)}));
`, {mode: 0o755});
  assert.deepEqual(voiceLengths(['a.mp3', 'bcd.mp3'], {AGNT_FILMCUT: program}), [5, 7]);
  assert.equal(fs.readFileSync(calls, 'utf8'), 'lengths a.mp3 bcd.mp3\n');
});

test('a narrated film is not assembled before its lines were spoken', async () => {
  const dir = tmp(), program = path.join(dir, 'filmcut');
  fs.writeFileSync(program, `#!${process.execPath}
console.log(JSON.stringify({seconds: 10, segments: []}));
`, {mode: 0o755});
  fs.writeFileSync(path.join(dir, 'a.webm'), 'take');
  const was = process.env.AGNT_FILMCUT;
  process.env.AGNT_FILMCUT = program;
  try {
    const spec = {name: 'f', viewport: {width: 640, height: 400}, segments: [{id: 'a', type: 'browser'}], narration: {voice: 'v', segments: [{id: 'n1', at: 'a', text: 'hi'}]}};
    await assert.rejects(assemble(spec, {demoDir: dir, workDir: dir, outDir: dir}), /narration n1: it was not spoken/);
  } finally {
    if (was === undefined) delete process.env.AGNT_FILMCUT; else process.env.AGNT_FILMCUT = was;
  }
});

test('a filmcut that hangs while it measures is stopped, and the engine hears signals meanwhile', async () => {
  const workDir = tmp(), program = path.join(workDir, 'filmcut'), pid = path.join(workDir, 'pid');
  fs.writeFileSync(program, `#!${process.execPath}
require('fs').writeFileSync(${JSON.stringify(pid)}, String(process.pid));
setInterval(() => {}, 1000);
`, {mode: 0o755});
  fs.writeFileSync(path.join(workDir, 'a.webm'), 'take');
  const was = process.env.AGNT_FILMCUT;
  process.env.AGNT_FILMCUT = program;
  let turns = 0;
  const ticking = setInterval(() => { turns++; }, 20);
  try {
    const renderer = filmcutRenderer({spec: {viewport: VIEW}, view: VIEW, demoDir: workDir, workDir, askTimeoutMs: 1000});
    await assert.rejects(renderer.takeDur({id: 'a'}), /filmcut timed out after 1000 ms/);
  } finally {
    clearInterval(ticking);
    if (was === undefined) delete process.env.AGNT_FILMCUT; else process.env.AGNT_FILMCUT = was;
  }
  assert.ok(turns > 5, 'the event loop ran while filmcut did');
  assert.throws(() => process.kill(Number(fs.readFileSync(pid, 'utf8')), 0), /ESRCH/, 'the program is gone');
});

test('a cut may take longer the longer its film is, and less than the whole take may', () => {
  assert.equal(cutTimeoutMs(0), 120_000);
  assert.equal(cutTimeoutMs(93), 492_000);
});

test('a cut that hangs is stopped by its own limit, and leaves no report of an earlier one', async () => {
  const workDir = tmp(), program = path.join(workDir, 'filmcut'), pid = path.join(workDir, 'pid'), report = path.join(workDir, 'whole-report.json');
  fs.writeFileSync(program, `#!${process.execPath}
require('fs').writeFileSync(${JSON.stringify(pid)}, String(process.pid));
setInterval(() => {}, 1000);
`, {mode: 0o755});
  fs.writeFileSync(report, '{"encoded": 1}');
  const film = {timeline: [{id: 'a', take: 'a.webm', cuts: [[0, 9]], start: 0, dur: 9}], totalDur: 9, cardRanges: [], cues: [], voiced: []};
  const was = process.env.AGNT_FILMCUT, asked = [];
  process.env.AGNT_FILMCUT = program;
  try {
    const renderer = filmcutRenderer({spec: {viewport: VIEW}, view: VIEW, demoDir: workDir, workDir, cutLimitMs: (seconds) => { asked.push(seconds); return 1000; }});
    await assert.rejects(renderer.join(film, 0.6), /filmcut timed out after 1000 ms/);
  } finally {
    if (was === undefined) delete process.env.AGNT_FILMCUT; else process.env.AGNT_FILMCUT = was;
  }
  assert.deepEqual(asked, [9], 'the limit goes by the length of the film');
  assert.equal(fs.existsSync(report), false);
  assert.throws(() => process.kill(Number(fs.readFileSync(pid, 'utf8')), 0), /ESRCH/, 'the program is gone');
});
