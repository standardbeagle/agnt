// Hi-DPI takes: which frame shows when, film time against take time, and
// (where Chromium is installed) one real take.
import './tmp.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync, spawnSync} from 'node:child_process';
import {buildScreencastTake, captureSettings, concatPlan, concatScript, filmClock, filmTimePage, frameFilmMs, slowClock, takeCodecArgs, TAKE_FPS} from '../lib/screencast.mjs';
import {outputView} from '../lib/assemble.mjs';
import {engineLaunch, frameScale, scalePx, ENGINE_CHROMIUM_LAUNCH_OPTIONS} from '../lib/util.mjs';
import {validateDemoSpec} from '../lib/schema.mjs';

test('concatPlan holds the frame on screen at the start and the last one to the end', () => {
  const f = (file, tMs) => ({file, tMs});
  const {entries, totalUs} = concatPlan([f('c', 2000), f('a', 100), f('b', 900), f('late', 5000)], 1000, 3000);
  assert.deepEqual(entries, [{file: 'b', us: 1000000}, {file: 'c', us: 1000000}]);
  assert.equal(totalUs, 2000000);
  assert.deepEqual(concatPlan([f('only', 50)], 1000, 1500).entries, [{file: 'only', us: 500000}], 'a still page holds exactly');
  assert.throws(() => concatPlan([], 0, 10), /no frames/);
  assert.throws(() => concatPlan([f('a', 0)], 10, 10), /empty take window/);
  assert.match(concatScript([{file: "it's.jpg", us: 40000}]), /file 'it'\\''s\.jpg'\noption framerate 1000\nduration 0\.040000\n/);
});

test('film time is take time divided by slow, for marks, frames and waits', async () => {
  let now = 1000;
  const clock = filmClock(1000, 1.6, () => now);
  now = 2600;
  assert.equal(clock(), 1000);
  assert.equal(frameFilmMs(2600, 1000, 1.6), 1000);
  const waits = [], keys = [];
  const pg = filmTimePage({waitForTimeout: async (ms) => waits.push(ms), keyboard: {type: async (t, o) => keys.push(o), press: async (k, o) => keys.push(o)}}, 2);
  await pg.waitForTimeout(100);
  await pg.keyboard.type('x', {delay: 30});
  await pg.keyboard.press('Enter');
  assert.deepEqual([waits, keys], [[200], [{delay: 60}, undefined]]);
  const timers = [], win = {performance: {now: () => 320}, requestAnimationFrame: (cb) => cb(7), setTimeout: (_f, ms) => timers.push(ms), setInterval: (_f, ms) => timers.push(ms)};
  slowClock(2, win); slowClock(2, win);
  assert.equal(win.performance.now(), 160);
  win.requestAnimationFrame((t) => assert.equal(t, 160));
  win.setTimeout(() => {}, 50); win.setInterval(() => {}, 10);
  assert.deepEqual(timers, [100, 20], 'installing it twice does not slow twice');
});

test('capture and output are opt-in, scaled in one place, and validated', () => {
  const base = {name: 'x', viewport: {width: 1920, height: 1080}, captionBand: 100, segments: [{id: 'a', type: 'card', title: 't', sub: 's'}]};
  assert.deepEqual(outputView(base), {width: 1920, height: 1080, fps: 25, band: 100}, 'without them the view is what it was');
  const big = {...base, output: {width: 2560, height: 1440}, capture: {scale: 2, slow: 1.6}};
  const v = outputView(big);
  assert.deepEqual([v.width, v.height, v.band, v.hq], [2560, 1440, 133, true]);
  assert.equal(scalePx(150, frameScale(big)), 200);
  assert.equal(captureSettings(base), null);
  assert.deepEqual(captureSettings({capture: {scale: 2}}), {scale: 2, slow: 1});
  assert.deepEqual(engineLaunch(1, 5), {...ENGINE_CHROMIUM_LAUNCH_OPTIONS, timeout: 5});
  assert.ok(engineLaunch(2, 5).args.includes('--force-device-scale-factor=2'));
  assert.ok(validateDemoSpec(big).ok);
  for (const [bad, re] of [[{capture: {scale: 9}}, /capture\.scale/], [{capture: {slow: 0.5}}, /capture\.slow/], [{capture: {fps: 2}}, /capture\.fps/],
    [{output: {width: 2561, height: 1440}}, /even/], [{output: {width: 2560, height: 1600}}, /aspect/]]) {
    assert.match(validateDemoSpec({...base, ...bad}).errors.join('\n'), re);
  }
  assert.match(takeCodecArgs(' V libx264 ').join(' '), /yuv444p.*matroska/);
  assert.match(takeCodecArgs('').join(' '), /libvpx-vp9/);
});

const haveFfmpeg = ['ffmpeg', 'ffprobe'].every((b) => spawnSync(b, ['-version'], {stdio: 'ignore'}).status === 0);
// concatScript lists the last picture twice, and ffmpeg 8's fps filter holds the second as long as the first: without the encode's -t
// this take is 6 s long.
test('a take is as long as its plan, also after a long still picture', {skip: !haveFfmpeg && 'ffmpeg is not installed'}, async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'take-length-')), dir = path.join(work, 'frames'), out = path.join(work, 'seg.webm');
  fs.mkdirSync(dir);
  for (const color of ['red', 'blue']) {
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=${color}:s=64x36`, '-frames:v', '1', path.join(dir, color + '.jpg')]);
  }
  const {totalUs} = await buildScreencastTake({frames: [{file: 'red.jpg', wallMs: 0}, {file: 'blue.jpg', wallMs: 1000}], dir, t0: 0,
    startMs: 0, endMs: 3500, out, width: 64, height: 36});
  assert.equal(totalUs, 3500000);
  const pictures = execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', out]);
  assert.equal(parseInt(pictures, 10), 3.5 * TAKE_FPS);
});

let chromium = null;
try { ({chromium} = await import('playwright')); } catch { /* skipped below */ }
const haveBrowser = !!chromium && fs.existsSync(chromium.executablePath());
test('a real take at scale 2, slow 1.6: size, length and smoothness', {skip: !haveBrowser && "playwright's Chromium is not installed"}, async () => {
  const {recordBrowser} = await import('../lib/browser.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'screencast-'));
  fs.writeFileSync(path.join(dir, 'seg.mjs'), `export default async (d) => {
    await d.page.evaluate(() => { document.body.innerHTML = '<div style="width:300px;height:300px;background:linear-gradient(red,blue)"></div>';
      document.body.firstChild.animate([{transform: 'none'}, {transform: 'translateX(1200px)'}], {duration: 4000, fill: 'forwards'}); });
    const skew = await d.page.evaluate(() => new Promise((done) => { const t0 = performance.now(); requestAnimationFrame((t) => done(t - t0)); }));
    if (!(skew >= 0 && skew < 500)) throw new Error('animation frames run on another clock: ' + skew);
    d.mark('moving'); await d.sleep(2000); d.mark('moved'); };`);
  const view = {width: 1920, height: 980};
  await recordBrowser({id: 'seg', type: 'browser', raw: true, contentFrame: 'top', url: 'data:text/html,<body style="margin:0">', script: 'seg.mjs'},
    {demoDir: dir, workDir: dir, viewport: view, env: {}, uiZoom: 1, capture: {scale: 2, slow: 1.6}});
  const marks = JSON.parse(fs.readFileSync(path.join(dir, 'seg.json'))).events, at = (n) => marks.find((m) => m.name === n).tMs;
  assert.ok(Math.abs(at('moved') - at('moving') - 2000) < 120, `d.sleep is film time: ${at('moved') - at('moving')}`);
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', path.join(dir, 'seg.webm')]));
  assert.deepEqual([probe.streams[0].width, probe.streams[0].height], [3840, 1960]);
  assert.ok(Math.abs(+probe.format.duration - at('end') / 1000) < 0.04, `${probe.format.duration} vs ${at('end')}`);
  const hashes = execFileSync('ffmpeg', ['-v', 'error', '-ss', String(at('moving') / 1000 + 0.2), '-t', '1.5', '-i', path.join(dir, 'seg.webm'), '-vf', 'scale=960:-2', '-f', 'framemd5', '-']).toString()
    .split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(',').pop().trim());
  const perSecond = new Set(hashes).size / 1.5;
  console.log('distinct frames per film second:', perSecond.toFixed(1));
  assert.ok(perSecond >= 24, `only ${perSecond} distinct frames per film second`);
});
