// Covers buildFinalMuxArgs — the pure final-mux filter-graph constructor in
// lib/assemble.mjs. It returns the ffmpeg argv (the args `ff` gets after its
// `-y -v error` prefix) so we assert the constructed command without ever
// spawning ffmpeg. The brand overlay (Part A) and the EBU R128 loudnorm
// (Part B) are both filters folded into the single final invocation.
// First: every temp file this file makes goes in a sandbox removed at exit.
import './tmp.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {buildFinalMuxArgs} from '../lib/assemble.mjs';

const fc = (r) => r.argv[r.argv.indexOf('-filter_complex') + 1];
const alwaysExists = () => true;
const NARR = [{mp3: '/w/vo-n1.mp3', at: 1.2}, {mp3: '/w/vo-n2.mp3', at: 5.0}];
// Without a caption band the logo shows over card segments only.
const CARDS = [[8, 12.5]];

// --- refactor parity: no-brand paths reproduce today's exact behavior --------

test('no brand + silent path → byte-identical stream-copy (no encode)', () => {
  const r = buildFinalMuxArgs(
    {name: 'd'},
    {silent: '/w/visual.webm', out: '/o/d.webm', srtPath: null},
    {voiced: [], totalDur: 10, view: {fps: 25}, demoDir: '/demo'});
  assert.deepEqual(r.argv, ['-i', '/w/visual.webm', '-c', 'copy', '/o/d.webm']);
  assert.equal(r.encodeCount, 0);
  assert.equal(r.path, 'silent');
});

test('no brand + narrated path → exactly one video encode, one output file', () => {
  const r = buildFinalMuxArgs(
    {name: 'd'},
    {silent: '/w/visual.webm', out: '/o/d.webm', srtPath: '/w/captions.srt'},
    {voiced: NARR, totalDur: 12.5, view: {fps: 25}, demoDir: '/demo'});
  assert.equal(r.encodeCount, 1);
  // one video-encode codec directive, and it is not a copy
  assert.equal(r.argv.filter((a) => a === '-c:v').length, 1);
  assert.ok(!r.argv.includes('copy'));
  // one output file = the last arg; no second output pass
  assert.equal(r.argv[r.argv.length - 1], '/o/d.webm');
  assert.equal(r.argv.filter((a) => a === '/o/d.webm').length, 1);
  // subtitle burn preserved, audio still delayed + amixed
  assert.match(fc(r), /subtitles=\/w\/captions\.srt/);
  assert.match(fc(r), /amix=inputs=2:normalize=0/);
});

// --- Part B: EBU R128 loudnorm on the narration chain, silent path untouched --

test('narrated filter graph applies EBU R128 loudnorm AFTER amix', () => {
  const r = buildFinalMuxArgs(
    {name: 'd'},
    {silent: '/w/visual.webm', out: '/o/d.webm', srtPath: '/w/captions.srt'},
    {voiced: NARR, totalDur: 12.5, view: {fps: 25}, demoDir: '/demo'});
  const g = fc(r);
  assert.match(g, /loudnorm=I=-16:TP=-1\.5:LRA=11/);
  // loudnorm must sit downstream of amix on the [voa] chain, not before it
  assert.ok(g.indexOf('amix=') < g.indexOf('loudnorm='), 'loudnorm should follow amix');
  assert.match(g, /amix=inputs=2:normalize=0,loudnorm=I=-16:TP=-1\.5:LRA=11\[voa\]/);
});

test('loudnorm never touches the silent (no-narration) path', () => {
  const r = buildFinalMuxArgs(
    {name: 'd'},
    {silent: '/w/visual.webm', out: '/o/d.webm', srtPath: null},
    {voiced: [], totalDur: 10, view: {fps: 25}, demoDir: '/demo'});
  assert.ok(!r.argv.join(' ').includes('loudnorm'));
});

// --- Part A: brand overlay folded into the SAME final invocation -------------

test('brand + narrated → overlay in the same graph, still exactly one encode', () => {
  const r = buildFinalMuxArgs(
    {name: 'd', brand: {image: 'brand.png'}},
    {silent: '/w/visual.webm', out: '/o/d.webm', srtPath: '/w/captions.srt'},
    {voiced: NARR, totalDur: 12.5, view: {fps: 25}, demoDir: '/demo', fileExists: alwaysExists, cardRanges: CARDS});
  assert.equal(r.encodeCount, 1);
  assert.equal(r.path, 'narrated-brand');
  const g = fc(r);
  assert.match(g, /overlay=/);
  // loudnorm survives alongside the overlay
  assert.match(g, /loudnorm=I=-16/);
  // brand input is appended AFTER the mp3s so audio indices stay [1:a],[2:a]
  assert.match(g, /\[1:a\]adelay/);
  assert.match(g, /\[2:a\]adelay/);
  assert.match(g, /\[3:v\]scale=220/); // input 3 = brand (0 silent, 1-2 mp3)
  // overlay consumes the subtitle-burned frames, not the raw [0:v]
  assert.match(g, /subtitles=.*\[subbed\]/);
  assert.match(g, /\[subbed\]\[logo\]overlay=/);
  // still one output, one -c:v
  assert.equal(r.argv.filter((a) => a === '-c:v').length, 1);
  assert.equal(r.argv[r.argv.length - 1], '/o/d.webm');
});

test('brand + silent → one necessary encode with overlay (no more stream-copy)', () => {
  const r = buildFinalMuxArgs(
    {name: 'd', brand: {image: 'brand.png'}},
    {silent: '/w/visual.webm', out: '/o/d.webm', srtPath: null},
    {voiced: [], totalDur: 10, view: {fps: 25}, demoDir: '/demo', fileExists: alwaysExists, cardRanges: CARDS});
  assert.equal(r.encodeCount, 1);
  assert.equal(r.path, 'silent-brand');
  assert.ok(!r.argv.includes('copy'));
  const g = fc(r);
  assert.match(g, /\[1:v\]scale=220/); // input 1 = brand (0 silent, no mp3)
  assert.match(g, /\[0:v\]\[logo\]overlay=/);
  assert.equal(r.argv.filter((a) => a === '-c:v').length, 1);
});

test('brand defaults (no band): width 220, opacity 0.85, top-right corner, cards only', () => {
  const r = buildFinalMuxArgs(
    {name: 'd', brand: {image: 'brand.png'}},
    {silent: '/w/visual.webm', out: '/o/d.webm', srtPath: null},
    {voiced: [], totalDur: 10, view: {fps: 25}, demoDir: '/demo', fileExists: alwaysExists, cardRanges: CARDS});
  const g = fc(r);
  assert.match(g, /scale=220:-1/);
  assert.match(g, /colorchannelmixer=aa=0\.85/);
  assert.match(g, /overlay=main_w-overlay_w-\d+:\d+/); // top-right
  assert.match(g, /enable='between\(t,8\.000,12\.500\)'/); // never over the recorded app
});

test('brand overrides: width/opacity/position honored', () => {
  const r = buildFinalMuxArgs(
    {name: 'd', brand: {image: 'logo.png', width: 320, opacity: 0.5, position: 'bottom-left'}},
    {silent: '/w/visual.webm', out: '/o/d.webm', srtPath: null},
    {voiced: [], totalDur: 10, view: {fps: 25}, demoDir: '/demo', fileExists: alwaysExists, cardRanges: CARDS});
  const g = fc(r);
  assert.match(g, /scale=320:-1/);
  assert.match(g, /colorchannelmixer=aa=0\.5/);
  assert.match(g, /overlay=\d+:main_h-overlay_h-\d+/); // bottom-left
});

test('brand.image resolves relative to the demo dir', () => {
  const r = buildFinalMuxArgs(
    {name: 'd', brand: {image: 'assets/brand.png'}},
    {silent: '/w/visual.webm', out: '/o/d.webm', srtPath: null},
    {voiced: [], totalDur: 10, view: {fps: 25}, demoDir: '/demo/mine', fileExists: alwaysExists, cardRanges: CARDS});
  assert.ok(r.argv.includes(path.resolve('/demo/mine', 'assets/brand.png')));
});

test('brand.image missing on disk → hard error naming the resolved path', () => {
  assert.throws(
    () => buildFinalMuxArgs(
      {name: 'd', brand: {image: 'nope.png'}},
      {silent: '/w/visual.webm', out: '/o/d.webm', srtPath: null},
      {voiced: [], totalDur: 10, view: {fps: 25}, demoDir: '/demo', fileExists: () => false}),
    (e) => e.message.includes(path.resolve('/demo', 'nope.png')));
});

test('invalid brand.position → hard error listing the valid corners', () => {
  assert.throws(
    () => buildFinalMuxArgs(
      {name: 'd', brand: {image: 'brand.png', position: 'middle'}},
      {silent: '/w/visual.webm', out: '/o/d.webm', srtPath: null},
      {voiced: [], totalDur: 10, view: {fps: 25}, demoDir: '/demo', fileExists: alwaysExists, cardRanges: CARDS}),
    /position/);
});

// --- brand placement: never over the recorded product -------------------------

test('with a caption band a corner brand moves into the band slot, all the way through', () => {
  const r = buildFinalMuxArgs(
    {name: 'd', brand: {image: 'brand.png', position: 'top-right', width: 200, opacity: 0.8}},
    {silent: '/w/visual.webm', out: '/o/d.webm', srtPath: '/w/captions.srt'},
    {voiced: NARR, totalDur: 12.5, view: {fps: 25, band: 100}, demoDir: '/demo', fileExists: alwaysExists});
  const g = fc(r);
  assert.match(g, /scale=150:-1/);                         // capped to the band slot
  assert.match(g, /colorchannelmixer=aa=0\.6/);            // subdued
  assert.match(g, /overlay=main_w-overlay_w-40:main_h-100\+\(100-overlay_h\)\/2/);
  assert.doesNotMatch(g, /enable=/);
});

test('without a band and without cards a brand is left off rather than put on the app', () => {
  const r = buildFinalMuxArgs(
    {name: 'd', brand: {image: 'brand.png'}},
    {silent: '/w/visual.webm', out: '/o/d.webm', srtPath: null},
    {voiced: [], totalDur: 10, view: {fps: 25}, demoDir: '/demo', fileExists: alwaysExists});
  assert.equal(r.path, 'silent');
  assert.equal(r.encodeCount, 0);
});

// --- sound: bed ducked under the voice, effects at their marks ------------------

const AUDIO = {
  bed: {file: '/w/bed.wav', gainDb: -12.5}, duckDb: 10, sfxGainDb: 0,
  sfx: [{name: 'click', at: 1.5, file: '/w/click.wav'}, {name: 'whoosh', at: 4, file: '/w/whoosh.wav'},
    {name: 'click', at: 6.25, file: '/w/click.wav'}],
};

test('narrated + audio → voice loudnorm, looped bed sidechain-ducked by the voice, effects delayed to their marks', () => {
  const r = buildFinalMuxArgs(
    {name: 'd'},
    {silent: '/w/visual.webm', out: '/o/d.webm', srtPath: '/w/captions.srt'},
    {voiced: NARR, totalDur: 12.5, view: {fps: 25}, demoDir: '/demo', audio: AUDIO});
  const g = fc(r);
  // inputs: 0 video, 1-2 voice, 3 bed (looped), 4 click, 5 whoosh
  const i = r.argv.indexOf('/w/bed.wav');
  assert.equal(r.argv[i - 1], '-i');
  assert.deepEqual(r.argv.slice(i - 3, i - 1), ['-stream_loop', '-1']);
  assert.equal(r.argv.filter((a) => a === '/w/click.wav').length, 1, 'one input per distinct effect');
  assert.match(g, /loudnorm=I=-16:TP=-1\.5:LRA=11,aresample=48000/);
  assert.match(g, /\[vo\]asplit=2\[vom\]\[vosc\]/);
  assert.match(g, /\[3:a\].*atrim=0:12\.500.*volume=-12\.50dB/);
  assert.match(g, /\[bedraw\]\[vosc\]sidechaincompress=/);
  assert.match(g, /asplit=2\[s_click0\]\[s_click1\]/);
  assert.match(g, /adelay=1500\|1500/);
  assert.match(g, /adelay=6250\|6250/);
  assert.match(g, /adelay=4000\|4000/);
  assert.match(g, /\[vom\]\[bed\]\[sfx\]amix=inputs=3:normalize=0,alimiter=limit=0\.84:level=0/);
  assert.equal(r.encodeCount, 1);
  assert.equal(r.argv.filter((a) => a === '-c:v').length, 1);
});

test('wordmark: dim in the band throughout, full strength while the name is spoken', () => {
  const r = buildFinalMuxArgs(
    {name: 'd'},
    {silent: '/w/visual.webm', out: '/o/d.webm', srtPath: '/w/captions.srt'},
    {voiced: NARR, totalDur: 12.5, view: {fps: 25, band: 100}, demoDir: '/demo',
      wordmark: {image: '/w/wordmark.png', ranges: [[1, 3.5], [6, 7]]}});
  const g = fc(r);
  assert.ok(r.argv.includes('/w/wordmark.png'));
  assert.match(g, /colorchannelmixer=aa=0\.72\[wmdim\]/);
  assert.match(g, /\[wmB\]overlay=40:main_h-100\+\(100-overlay_h\)\/2:shortest=1:enable='between\(t,1\.000,3\.500\)\+between\(t,6\.000,7\.000\)'/);
});

test('the band wordmark clears for a card', () => {
  const r = buildFinalMuxArgs({name: 'd'}, {silent: '/w/visual.webm', out: '/o/d.webm', srtPath: '/w/captions.srt'},
    {voiced: NARR, totalDur: 12.5, view: {fps: 25, band: 100}, demoDir: '/demo', cardRanges: [[10, 12.5]],
      wordmark: {image: '/w/wordmark.png', ranges: [[1, 3.5]]}});
  assert.match(fc(r), /\[wmdim\]overlay=[^\[]*:enable='not\(between\(t,10\.000,12\.500\)\)'/);
});

// A narration that never says the product name has no full-strength ranges.
// The looped wordmark image then feeds only the dim overlay: a second branch
// parked in nullsink never ends, and ffmpeg encoded forever (video-builder's
// inner demo, 2026-12-08).
test('wordmark never spoken: one branch of the looped image, no nullsink', () => {
  for (const ranges of [[], undefined]) {
    const r = buildFinalMuxArgs(
      {name: 'd'},
      {silent: '/w/visual.webm', out: '/o/d.webm', srtPath: '/w/captions.srt'},
      {voiced: NARR, totalDur: 12.5, view: {fps: 25, band: 100}, demoDir: '/demo',
        wordmark: {image: '/w/wordmark.png', ranges}});
    const g = fc(r);
    assert.doesNotMatch(g, /nullsink/);
    assert.doesNotMatch(g, /split=2\[wmA\]\[wmB\]/);
    assert.doesNotMatch(g, /\[wmB\]/);
    assert.match(g, /format=rgba\[wmA\];\[wmA\]colorchannelmixer=aa=0\.72\[wmdim\]/);
    assert.match(g, /\[wmdim\]overlay=40:main_h-100\+\(100-overlay_h\)\/2:shortest=1/);
  }
});

test('in a frame taller than wide the band holds the captions alone', () => {
  const tall = {width: 1080, height: 1350};
  const {argv} = buildFinalMuxArgs(
    {viewport: tall, captionBand: 100, narration: {segments: []}, brand: {image: 'logo.png', position: 'band'}},
    {silent: 's.webm', out: 'o.webm', srtPath: 'c.srt'},
    {voiced: NARR, totalDur: 12.5, view: {...tall, fps: 25, band: 100}, demoDir: '/demo', fileExists: alwaysExists, cardRanges: [[10, 12.5]]});
  const g = argv[argv.indexOf('-filter_complex') + 1];
  assert.match(g, /FontSize=14\.0,.*MarginL=14,MarginR=14/);
  assert.match(g, /\[logo\]overlay=main_w-overlay_w-32:32:enable='between\(t,10\.000,12\.500\)'/);
});
