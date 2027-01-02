// Covers buildFinalMuxArgs — the pure final-mux filter-graph constructor in
// lib/assemble.mjs. It returns the ffmpeg calls (each the args `ff` gets after
// its `-y -v error` prefix) so we assert the constructed commands without ever
// spawning ffmpeg. A narrated film takes two: the picture is encoded once, with
// the brand overlay (Part A) in it, then the sound is mixed, with the EBU R128
// loudnorm (Part B), over a copy of that video.
// First: every temp file this file makes goes in a sandbox removed at exit.
import './tmp.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {buildFinalMuxArgs} from '../lib/assemble.mjs';

const graphOf = (argv) => argv[argv.indexOf('-filter_complex') + 1];
// The call that makes the picture, and the one that adds the sound to it.
const pictureCall = (r) => r.calls[0];
const soundCall = (r) => { assert.equal(r.calls.length, 2); return r.calls[1]; };
const PICTURE = '/w/visual-final.webm';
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
  assert.deepEqual(r.calls, [['-i', '/w/visual.webm', '-c', 'copy', '/o/d.webm']]);
  assert.equal(r.encodeCount, 0);
  assert.equal(r.path, 'silent');
});

test('no brand + narrated path → the picture encoded once, then copied under the sound', () => {
  const r = buildFinalMuxArgs(
    {name: 'd'},
    {silent: '/w/visual.webm', picture: PICTURE, out: '/o/d.webm', srtPath: '/w/captions.srt'},
    {voiced: NARR, totalDur: 12.5, view: {fps: 25}, demoDir: '/demo'});
  assert.equal(r.encodeCount, 1);
  const pic = pictureCall(r), snd = soundCall(r);
  const codecs = (argv) => argv.filter((_, i) => argv[i - 1] === '-c:v');
  assert.deepEqual(codecs(pic), ['libvpx-vp9']);
  assert.deepEqual(codecs(snd), ['copy']);
  // the picture goes through its own file; only the second call writes the film
  assert.equal(pic.at(-1), PICTURE);
  assert.deepEqual(snd.slice(0, 2), ['-i', PICTURE]);
  assert.equal(snd.at(-1), '/o/d.webm');
  assert.ok(!pic.includes('/o/d.webm'));
  assert.ok(!snd.includes('/w/visual.webm'));
  // subtitle burn preserved, audio still delayed + amixed
  assert.match(graphOf(pic), /subtitles=\/w\/captions\.srt/);
  assert.match(graphOf(snd), /amix=inputs=2:normalize=0/);
});

// --- Part B: EBU R128 loudnorm on the narration chain, silent path untouched --

test('narrated filter graph applies EBU R128 loudnorm AFTER amix', () => {
  const r = buildFinalMuxArgs(
    {name: 'd'},
    {silent: '/w/visual.webm', picture: PICTURE, out: '/o/d.webm', srtPath: '/w/captions.srt'},
    {voiced: NARR, totalDur: 12.5, view: {fps: 25}, demoDir: '/demo'});
  const g = graphOf(soundCall(r));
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
  assert.ok(!r.calls.flat().join(' ').includes('loudnorm'));
});

// --- Part A: brand overlay folded into the SAME picture encode ---------------

test('brand + narrated → overlay in the same graph, still exactly one encode', () => {
  const r = buildFinalMuxArgs(
    {name: 'd', brand: {image: 'brand.png'}},
    {silent: '/w/visual.webm', picture: PICTURE, out: '/o/d.webm', srtPath: '/w/captions.srt'},
    {voiced: NARR, totalDur: 12.5, view: {fps: 25}, demoDir: '/demo', fileExists: alwaysExists, cardRanges: CARDS});
  assert.equal(r.encodeCount, 1);
  assert.equal(r.path, 'narrated-brand');
  const g = graphOf(pictureCall(r));
  assert.match(g, /overlay=/);
  assert.match(g, /\[1:v\]scale=220/); // input 1 = brand (0 silent)
  // the voice lines follow the picture in the sound's own call
  const s = graphOf(soundCall(r));
  assert.match(s, /loudnorm=I=-16/);
  assert.match(s, /\[1:a\]adelay/);
  assert.match(s, /\[2:a\]adelay/);
  // overlay consumes the subtitle-burned frames, not the raw [0:v]
  assert.match(g, /subtitles=.*\[subbed\]/);
  assert.match(g, /\[subbed\]\[logo\]overlay=/);
});

test('brand + silent → one necessary encode with overlay (no more stream-copy)', () => {
  const r = buildFinalMuxArgs(
    {name: 'd', brand: {image: 'brand.png'}},
    {silent: '/w/visual.webm', out: '/o/d.webm', srtPath: null},
    {voiced: [], totalDur: 10, view: {fps: 25}, demoDir: '/demo', fileExists: alwaysExists, cardRanges: CARDS});
  assert.equal(r.encodeCount, 1);
  assert.equal(r.path, 'silent-brand');
  assert.equal(r.calls.length, 1);
  assert.ok(!pictureCall(r).includes('copy'));
  const g = graphOf(pictureCall(r));
  assert.match(g, /\[1:v\]scale=220/); // input 1 = brand (0 silent, no mp3)
  assert.match(g, /\[0:v\]\[logo\]overlay=/);
});

test('brand defaults (no band): width 220, opacity 0.85, top-right corner, cards only', () => {
  const r = buildFinalMuxArgs(
    {name: 'd', brand: {image: 'brand.png'}},
    {silent: '/w/visual.webm', out: '/o/d.webm', srtPath: null},
    {voiced: [], totalDur: 10, view: {fps: 25}, demoDir: '/demo', fileExists: alwaysExists, cardRanges: CARDS});
  const g = graphOf(pictureCall(r));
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
  const g = graphOf(pictureCall(r));
  assert.match(g, /scale=320:-1/);
  assert.match(g, /colorchannelmixer=aa=0\.5/);
  assert.match(g, /overlay=\d+:main_h-overlay_h-\d+/); // bottom-left
});

test('brand.image resolves relative to the demo dir', () => {
  const r = buildFinalMuxArgs(
    {name: 'd', brand: {image: 'assets/brand.png'}},
    {silent: '/w/visual.webm', out: '/o/d.webm', srtPath: null},
    {voiced: [], totalDur: 10, view: {fps: 25}, demoDir: '/demo/mine', fileExists: alwaysExists, cardRanges: CARDS});
  assert.ok(pictureCall(r).includes(path.resolve('/demo/mine', 'assets/brand.png')));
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
    {silent: '/w/visual.webm', picture: PICTURE, out: '/o/d.webm', srtPath: '/w/captions.srt'},
    {voiced: NARR, totalDur: 12.5, view: {fps: 25, band: 100}, demoDir: '/demo', fileExists: alwaysExists});
  const g = graphOf(pictureCall(r));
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
    {silent: '/w/visual.webm', picture: PICTURE, out: '/o/d.webm', srtPath: '/w/captions.srt'},
    {voiced: NARR, totalDur: 12.5, view: {fps: 25}, demoDir: '/demo', audio: AUDIO});
  const argv = soundCall(r), g = graphOf(argv);
  // inputs: 0 video, 1-2 voice, 3 bed (looped), 4 click, 5 whoosh
  const i = argv.indexOf('/w/bed.wav');
  assert.equal(argv[i - 1], '-i');
  assert.deepEqual(argv.slice(i - 3, i - 1), ['-stream_loop', '-1']);
  assert.equal(argv.filter((a) => a === '/w/click.wav').length, 1, 'one input per distinct effect');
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
});

// One graph holding both deadlocked ffmpeg on a 1440p film: the last call hung
// forever (2026-12-31, ffmpeg 7.0.2 and 8.0.1).
test('no filter graph holds both sound and picture, with everything a film can have', () => {
  const r = buildFinalMuxArgs(
    {name: 'd', brand: {image: 'brand.png'}},
    {silent: '/w/visual.webm', picture: PICTURE, out: '/o/d.webm', srtPath: '/w/captions.srt'},
    {voiced: NARR, totalDur: 12.5, view: {fps: 25, band: 100}, demoDir: '/demo', fileExists: alwaysExists, cardRanges: CARDS,
      audio: AUDIO, wordmark: {image: '/w/wordmark.png', ranges: [[1, 3.5]]}});
  const pic = graphOf(pictureCall(r)), snd = graphOf(soundCall(r));
  assert.match(pic, /\[\d+:v\]/);
  assert.doesNotMatch(pic, /\[\d+:a\]/);
  assert.match(snd, /\[\d+:a\]/);
  assert.doesNotMatch(snd, /\[\d+:v\]/);
});

test('wordmark: dim in the band throughout, full strength while the name is spoken', () => {
  const r = buildFinalMuxArgs(
    {name: 'd'},
    {silent: '/w/visual.webm', picture: PICTURE, out: '/o/d.webm', srtPath: '/w/captions.srt'},
    {voiced: NARR, totalDur: 12.5, view: {fps: 25, band: 100}, demoDir: '/demo',
      wordmark: {image: '/w/wordmark.png', ranges: [[1, 3.5], [6, 7]]}});
  const g = graphOf(pictureCall(r));
  assert.ok(pictureCall(r).includes('/w/wordmark.png'));
  assert.match(g, /colorchannelmixer=aa=0\.72\[wmdim\]/);
  assert.match(g, /\[wmB\]overlay=40:main_h-100\+\(100-overlay_h\)\/2:shortest=1:enable='between\(t,1\.000,3\.500\)\+between\(t,6\.000,7\.000\)'/);
});

test('the band wordmark clears for a card', () => {
  const r = buildFinalMuxArgs({name: 'd'}, {silent: '/w/visual.webm', picture: PICTURE, out: '/o/d.webm', srtPath: '/w/captions.srt'},
    {voiced: NARR, totalDur: 12.5, view: {fps: 25, band: 100}, demoDir: '/demo', cardRanges: [[10, 12.5]],
      wordmark: {image: '/w/wordmark.png', ranges: [[1, 3.5]]}});
  assert.match(graphOf(pictureCall(r)), /\[wmdim\]overlay=[^\[]*:enable='not\(between\(t,10\.000,12\.500\)\)'/);
});

// A narration that never says the product name has no full-strength ranges.
// The looped wordmark image then feeds only the dim overlay: a second branch
// parked in nullsink never ends, and ffmpeg encoded forever (video-builder's
// inner demo, 2026-12-08).
test('wordmark never spoken: one branch of the looped image, no nullsink', () => {
  for (const ranges of [[], undefined]) {
    const r = buildFinalMuxArgs(
      {name: 'd'},
      {silent: '/w/visual.webm', picture: PICTURE, out: '/o/d.webm', srtPath: '/w/captions.srt'},
      {voiced: NARR, totalDur: 12.5, view: {fps: 25, band: 100}, demoDir: '/demo',
        wordmark: {image: '/w/wordmark.png', ranges}});
    const g = graphOf(pictureCall(r));
    assert.doesNotMatch(g, /nullsink/);
    assert.doesNotMatch(g, /split=2\[wmA\]\[wmB\]/);
    assert.doesNotMatch(g, /\[wmB\]/);
    assert.match(g, /format=rgba\[wmA\];\[wmA\]colorchannelmixer=aa=0\.72\[wmdim\]/);
    assert.match(g, /\[wmdim\]overlay=40:main_h-100\+\(100-overlay_h\)\/2:shortest=1/);
  }
});

test('in a frame taller than wide the band holds the captions alone', () => {
  const tall = {width: 1080, height: 1350};
  const r = buildFinalMuxArgs(
    {viewport: tall, captionBand: 100, narration: {segments: []}, brand: {image: 'logo.png', position: 'band'}},
    {silent: 's.webm', picture: PICTURE, out: 'o.webm', srtPath: 'c.srt'},
    {voiced: NARR, totalDur: 12.5, view: {...tall, fps: 25, band: 100}, demoDir: '/demo', fileExists: alwaysExists, cardRanges: [[10, 12.5]]});
  const g = graphOf(pictureCall(r));
  assert.match(g, /FontSize=14\.0,.*MarginL=14,MarginR=14/);
  assert.match(g, /\[logo\]overlay=main_w-overlay_w-32:32:enable='between\(t,10\.000,12\.500\)'/);
});
