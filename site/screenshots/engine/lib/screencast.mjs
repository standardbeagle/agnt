// Hi-DPI takes (demo.json "capture": {"scale", "slow"}): CDP screencast frames
// written to disk as they arrive, turned into one constant-frame-rate take with
// ffmpeg's concat demuxer. Free of playwright (it only calls methods on the
// context, page and CDP session it is handed), so the pure helpers are
// unit-testable on hosts without a browser.
//
// Film time vs take time: with capture.slow = k the take is performed k times
// slower than the film plays. Every mark and frame time is FILM ms since t0:
// (wall ms - t0) / k. Screencast metadata.timestamp is wall-clock seconds (the
// same clock as Date.now()), so frames and marks share one zero.
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {ffAsync} from './util.mjs';

// The take's constant frame rate. Real capture runs ~20 fps at 3840x1960
// (~32 film fps at slow 1.6) and 60 fps at 1x, so 60 keeps every captured
// frame; the duplicates cost almost nothing to encode. The mezzanine resamples
// to the demo's fps.
export const TAKE_FPS = 60;
export const JPEG_QUALITY = 92;

// {scale, slow} for a spec's capture block, or null (the recordVideo path).
export const captureSettings = (spec) => (spec?.capture ? {scale: spec.capture.scale ?? 1, slow: spec.capture.slow ?? 1} : null);

// Film ms since t0 on the wall clock.
export const filmClock = (t0, slow = 1, now = Date.now) => () => (now() - t0) / slow;
export const frameFilmMs = (wallMs, t0, slow = 1) => (wallMs - t0) / slow;

// Which frame shows when, for the window [startMs, endMs] (film ms). frames:
// [{file, tMs}] in film ms, any order. The frame on screen at startMs is the
// last one at or before it (the first frame is held back when none is); every
// later frame starts at its own time; the last one is held to endMs, so a still
// page (no frames at all) holds exactly. Durations are whole microseconds and
// sum to the window. → {entries: [{file, us}], totalUs}
export const concatPlan = (frames, startMs, endMs) => {
  if (!(endMs > startMs)) throw new Error(`screencast: empty take window ${startMs}..${endMs} ms`);
  const sorted = [...frames].sort((a, b) => a.tMs - b.tMs);
  if (!sorted.length) throw new Error('screencast: no frames captured');
  let i0 = 0;
  for (let i = 0; i < sorted.length && sorted[i].tMs <= startMs; i++) i0 = i;
  const shown = [sorted[i0], ...sorted.slice(i0 + 1).filter((f) => f.tMs > startMs && f.tMs < endMs)];
  const us = (t) => Math.round((t - startMs) * 1000);
  const totalUs = us(endMs);
  const entries = [];
  shown.forEach((f, k) => {
    const a = k === 0 ? 0 : us(f.tMs);
    const b = k + 1 < shown.length ? us(shown[k + 1].tMs) : totalUs;
    if (b > a) entries.push({file: f.file, us: b - a});
  });
  return {entries, totalUs};
};

// The ffconcat script for a plan. Each image is opened at a 1 ms time base
// (`option framerate 1000`): the concat demuxer takes its output time base from
// the first file, and image2's default (1/25 s) would snap every frame time to
// a 40 ms grid. The last file is listed twice so its hold reaches the end (the
// demuxer gives the final entry no duration); the encode cuts at totalUs.
export const concatScript = (entries) => {
  const line = (file) => `file '${file.replace(/'/g, "'\\''")}'\noption framerate 1000\n`;
  let s = 'ffconcat version 1.0\n';
  for (const e of entries) s += line(e.file) + `duration ${(e.us / 1e6).toFixed(6)}\n`;
  if (entries.length) s += line(entries[entries.length - 1].file);
  return s;
};

// Near-lossless take encode. x264 4:4:4 crf 8 is much faster than VP9 at this
// size, but WebM cannot hold H.264, so the muxer is forced to Matroska while
// the file keeps the engine's <seg>.webm name (every reader probes content,
// not the extension). Without libx264: VP9 4:4:4 crf 10, a true WebM.
export const takeCodecArgs = (encoders) => (/\blibx264\b/.test(encoders || '')
  ? ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '8', '-pix_fmt', 'yuv444p', '-f', 'matroska']
  : ['-c:v', 'libvpx-vp9', '-crf', '10', '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '5', '-row-mt', '1', '-pix_fmt', 'yuv444p']);
let encoderList = null;
export const ffEncoders = () => (encoderList ??= execFileSync('ffmpeg', ['-hide_banner', '-encoders'], {stdio: ['ignore', 'pipe', 'ignore']}).toString());
export const takeCodec = () => takeCodecArgs(ffEncoders());

// --- in-page film clock -------------------------------------------------------
// Installed as an init script in every frame when slow > 1, so in-page JS
// animation runs in film time like CSS does under Animation.setPlaybackRate:
// performance.now() runs k times slower and requestAnimationFrame callbacks get
// that same clock (Chrome's own frame timestamps do not agree with it here),
// setTimeout / setInterval delays are k times longer. Date.now() is left on the
// wall clock (apps compare it with server time). Dual-context like the
// injection predicates: the page passes no `win`, the unit test a fake one.
export function slowClock(k, win) {
  win = win || (typeof window !== 'undefined' ? window : null);
  if (!win || !(k > 1) || win.__agntSlow) return;
  win.__agntSlow = k;
  const perf = win.performance, now = perf.now.bind(perf);
  perf.now = () => now() / k;
  const raf = win.requestAnimationFrame.bind(win), st = win.setTimeout.bind(win), si = win.setInterval.bind(win);
  win.requestAnimationFrame = (cb) => raf(() => cb(perf.now()));
  win.setTimeout = (fn, ms, ...a) => st(fn, (Number(ms) || 0) * k, ...a);
  win.setInterval = (fn, ms, ...a) => si(fn, (Number(ms) || 0) * k, ...a);
}

// Scripts call d.page.waitForTimeout and d.page.keyboard.type(..., {delay})
// directly; in a slowed take those are film ms too, so the page's waits and
// key spacing are stretched k times here, at one place, and the driver (which
// waits through the same page) and every segment script need no change.
// Real-event waits (waitForSelector, waitForFunction, polls) are not touched.
export const filmTimePage = (pg, slow) => {
  if (slow === 1) return pg;
  const wait = pg.waitForTimeout.bind(pg);
  pg.waitForTimeout = (ms) => wait(ms * slow);
  const kb = pg.keyboard;
  for (const m of ['type', 'press']) {
    const f = kb[m].bind(kb);
    kb[m] = (arg, opts) => f(arg, opts?.delay ? {...opts, delay: opts.delay * slow} : opts);
  }
  return pg;
};

// CSS transitions/animations and WAAPI run 1/slow as fast (the document
// timeline's playback rate), re-applied after every navigation; a cross-origin
// child frame in its own process gets its own CDP session.
export const slowAnimations = async (ctx, pg, cdp, slow) => {
  if (slow === 1) return;
  const rate = {playbackRate: 1 / slow};
  await cdp.send('Animation.enable');
  await cdp.send('Animation.setPlaybackRate', rate);
  const oopif = new Map();
  pg.on('framenavigated', async (f) => {
    try {
      if (f === pg.mainFrame()) { await cdp.send('Animation.setPlaybackRate', rate); return; }
      if (!oopif.has(f)) {
        oopif.set(f, ctx.newCDPSession(f).then(async (s) => { await s.send('Animation.enable'); return s; }, () => null));
      }
      const s = await oopif.get(f);
      if (s) await s.send('Animation.setPlaybackRate', rate);
    } catch { /* frame or page already gone */ }
  });
  pg.on('framedetached', (f) => oopif.delete(f));
};

// Record a page through Page.startScreencast: each JPEG goes to `dir` as it
// arrives (acked at once, never held), with its wall-clock time. stop() ends
// the screencast, waits for the writes and returns [{file, wallMs}].
export const startScreencast = async (cdp, {dir, maxWidth, maxHeight, quality = JPEG_QUALITY}) => {
  fs.mkdirSync(dir, {recursive: true});
  const frames = [], writes = new Set();
  let n = 0, untimed = 0, writeErr = null;
  const onFrame = ({data, metadata, sessionId}) => {
    cdp.send('Page.screencastFrameAck', {sessionId}).catch(() => {});
    const file = `f${String(++n).padStart(6, '0')}.jpg`;
    const ts = metadata?.timestamp;
    if (!(ts > 0)) untimed++;
    frames.push({file, wallMs: ts > 0 ? ts * 1000 : Date.now()});
    const w = fs.promises.writeFile(path.join(dir, file), Buffer.from(data, 'base64'))
      .catch((e) => { writeErr ??= e; })
      .finally(() => writes.delete(w));
    writes.add(w);
  };
  cdp.on('Page.screencastFrame', onFrame);
  await cdp.send('Page.startScreencast', {format: 'jpeg', quality, maxWidth, maxHeight, everyNthFrame: 1});
  return {
    async stop() {
      await cdp.send('Page.stopScreencast').catch(() => {});
      cdp.off('Page.screencastFrame', onFrame);
      await Promise.all([...writes]);
      if (writeErr) throw new Error(`screencast: writing a frame to ${dir} failed: ${writeErr.message}`);
      if (untimed) console.warn(`  screencast: ${untimed} frame(s) came without a timestamp; dated on arrival`);
      return frames;
    },
  };
};

// --- a take from captured frames ------------------------------------------------
// Two forms: one near-lossless video (the ffmpeg renderer), or the frames as they
// came, with the list that says when each shows (filmcut reads them directly).
const FRAME_LIST = 'frames.ffconcat';
const framesDir = (workDir, id) => path.join(workDir, id + '-frames');

// Where segment `id`'s recorded take is: its list of frames, else <id>.webm.
// Recording a take in one form removes the other (see dropOtherForm).
export const takeFile = (workDir, id, existsSync = fs.existsSync) => {
  const list = path.join(framesDir(workDir, id), FRAME_LIST);
  return existsSync(list) ? list : path.join(workDir, id + '.webm');
};
export const dropOtherForm = (workDir, id, kept) => {
  if (kept.endsWith('.webm')) fs.rmSync(framesDir(workDir, id), {recursive: true, force: true});
  else fs.rmSync(path.join(workDir, id + '.webm'), {force: true});
};

// Seconds a frame list runs.
export const frameListDur = (list) => [...fs.readFileSync(list, 'utf8').matchAll(/^duration ([\d.]+)$/gm)]
  .reduce((us, m) => us + Math.round(parseFloat(m[1]) * 1e6), 0) / 1e6;

// Write the list for the window [startMs, endMs] (film ms; start at the `ready`
// mark cuts the head) and drop the frames outside it → {list, totalUs, shown}.
export const writeFrameList = ({frames, dir, t0, slow = 1, startMs, endMs}) => {
  const film = frames.map((f) => ({file: f.file, tMs: frameFilmMs(f.wallMs, t0, slow)}));
  const {entries, totalUs} = concatPlan(film, startMs, endMs);
  const shown = new Set(entries.map((e) => e.file));
  for (const f of frames) if (!shown.has(f.file)) fs.rmSync(path.join(dir, f.file), {force: true});
  const list = path.join(dir, FRAME_LIST);
  fs.writeFileSync(list, concatScript(entries));
  console.log(`  screencast take: ${frames.length} frames captured, ${entries.length} shown over ${(totalUs / 1e6).toFixed(2)}s ` +
    `(${(entries.length / (totalUs / 1e6)).toFixed(1)} distinct/s)`);
  return {list, totalUs, shown: entries.length};
};

// One video of a frame list: constant `fps`, scaled to width x height (lanczos)
// when given, in video range (a JPEG is in full range, and ffmpeg 8 would keep
// that), written beside `out` and renamed into place.
export const encodeFrameList = async (list, out, {width, height, fps = TAKE_FPS, codec = null} = {}) => {
  const tmp = out.replace(/(\.\w+)$/, '.part$1');
  await ffAsync(['-f', 'concat', '-safe', '0', '-i', list, '-an',
    '-vf', `fps=${fps},scale=${width ? `${width}:${height}:flags=lanczos:` : ''}out_range=tv`, '-t', frameListDur(list).toFixed(6),
    ...(codec || takeCodec()), tmp]);
  fs.renameSync(tmp, out);
};

// Both in one: recorded frames → a video. The frame directory is removed either way.
export const buildScreencastTake = async ({frames, dir, t0, slow = 1, startMs, endMs, out, ...form}) => {
  try {
    const {list, totalUs, shown} = writeFrameList({frames, dir, t0, slow, startMs, endMs});
    await encodeFrameList(list, out, form);
    return {totalUs, shown};
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
};
