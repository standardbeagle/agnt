// The renderer: the whole film in one pass. Every take, card and cold open
// stays as it was recorded; filmcut (site/screenshots/filmcut) reads them from one
// manifest and encodes the film once, with a few pictures in memory. The browser
// draws captions, wordmark, logo and cold-open type as transparent pictures, and
// filmcut lays them on. It mixes the sound in the same run.
//
// The program is the one built from this repository (`make filmcut`), or the one
// AGNT_FILMCUT names. AGNT_DEMO_RENDERER=ffmpeg renders with ffmpeg instead
// (render-ffmpeg.mjs).
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {BAND_COLOR, isTall, probeDur, scalePx, writeJSON} from './util.mjs';
import {DEFAULT_CARD_BRAND, captionAt, captionHTML, captureCard, cardMotionHTML, coldOpenTypeAt, renderColdOpenType, renderPNG, wordmarkHTML} from './cards.mjs';
import {BAND_INSET, ffmpegRenderer, filmSound, finalVideoArgs, resolveBrand, subStyleFor} from './render-ffmpeg.mjs';
import {concatScript, takeFile, writeFrameList} from './screencast.mjs';
import {runGroup} from './procs.mjs';
import {execFileSync} from 'node:child_process';

const BUILT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'filmcut', 'target', 'release', 'filmcut');

// How long filmcut may take to measure a take or to draw a film's last picture. Both take
// seconds; the limit is for a busy machine, and ends a run that hangs.
const ASK_TIMEOUT_MS = 180_000;

// How long filmcut may take to cut a film of `seconds`. A film of 93 s takes 20 to 50 s on a busy
// machine and gets 8 minutes; so a cut that hangs ends here, and not with the limit of the whole take.
export const cutTimeoutMs = (seconds) => Math.round(120_000 + 4000 * seconds);

// The film's second that its poster shows, unless demo.json names another ("poster").
const POSTER_AT = 2;

// The filmcut program to run. A missing one is an error, never a silent fallback.
export const filmcutProgram = (env = process.env, existsSync = fs.existsSync) => {
  const file = env.AGNT_FILMCUT || BUILT;
  if (!existsSync(file)) {
    throw new Error(`films are made with filmcut, but there is no program at ${file}: ` +
      (env.AGNT_FILMCUT ? 'AGNT_FILMCUT names it' : 'build it with `make filmcut`, or name one with AGNT_FILMCUT') +
      '. AGNT_DEMO_RENDERER=ffmpeg makes this film without it');
  }
  return file;
};

// The renderer this run uses (its factory).
export const chooseRenderer = (env = process.env, existsSync = fs.existsSync) => {
  const name = env.AGNT_DEMO_RENDERER || 'filmcut';
  if (name === 'ffmpeg') return ffmpegRenderer;
  if (name !== 'filmcut') throw new Error(`AGNT_DEMO_RENDERER is ffmpeg or filmcut, not '${name}'`);
  filmcutProgram(env, existsSync);
  return filmcutRenderer;
};

// The lengths of narration files in seconds, in their order: as filmcut decodes them for the
// film, all in one run, or from ffprobe when ffmpeg renders. It runs before anything is
// recorded, as the synthesis does, so it may block.
export const voiceLengths = (files, env = process.env) => {
  if (chooseRenderer(env) === ffmpegRenderer) return files.map((f) => probeDur(f));
  return JSON.parse(execFileSync(filmcutProgram(env), ['lengths', ...files], {encoding: 'utf8', timeout: ASK_TIMEOUT_MS})).seconds;
};

// The part [from, to] (seconds of the joined pieces) of a take's pieces.
export const cutPieces = (pieces, from, to) => {
  const out = [];
  let at = 0;
  for (const [a, b] of pieces) {
    const lo = Math.max(a, a + from - at), hi = Math.min(b, a + to - at);
    if (hi > lo) out.push([lo, hi]);
    at += b - a;
  }
  return out;
};

// filmcut's words for the effort of the ffmpeg renderer's final encode.
export const effortOf = (view, env = process.env) => {
  const args = finalVideoArgs(view), of = (k) => args[args.indexOf(k) + 1];
  return {crf: +of('-crf'), cpuUsed: +of('-cpu-used'), realtime: of('-deadline') === 'realtime', threads: parseInt(env.FLEET_RUN_CORES, 10) || 4};
};

// The sound as filmcut's manifest has it. filmcut knows the film's length, and it
// sets one gain for the whole voice, so there is no loudness range to aim for.
export const manifestSound = ({voice: {lines, lufs, truePeakDb}, bed, effects, limiter}) =>
  ({voice: {lines, lufs, truePeakDb}, bed, effects, limiter});

// [0, total] without the ranges.
const outside = (ranges, total) => {
  const out = [];
  let at = 0;
  for (const [a, b] of ranges) { if (a > at) out.push([at, a]); at = Math.max(at, b); }
  if (at < total) out.push([at, total]);
  return out;
};

// Everything that lies on the film, lowest first, as filmcut's overlays. `drawn`:
// {captions: [{file, size}] (one per cue, or null when not burned), wordmark,
// logo ({file, size} or null)}; each picture is laid on 1:1.
export const filmOverlays = (film, view, {captions, style, wordmark, logo, brand}) => {
  const {timeline, totalDur, cardRanges} = film;
  const out = [];
  const lay = (p, at, during, opacity) => { if (during.length) out.push({picture: p.file, ...at, during, ...(opacity === undefined ? {} : {opacity})}); };
  const inBand = (p) => view.height - view.band + Math.round((view.band - p.size[1]) / 2);
  for (const t of timeline) {
    if (!t.opening) continue;
    const {pictures, lead, at} = t.opening, tick = 1 / view.fps;
    pictures.forEach((p, i) => {
      const from = t.start + (lead + i) * tick;
      const place = {x: Math.round((view.width - p.size[0]) / 2), y: at.top ?? at.bottom - p.size[1]};
      lay(p, place, [[from, i + 1 < pictures.length ? from + tick : t.start + t.dur]]);
    });
  }
  captions?.forEach((p, i) => lay(p, captionAt(style, view, p.size), [[film.cues[i].start, film.cues[i].end]]));
  if (wordmark) {
    // Dim in the band; full strength while the name is spoken. A closing card
    // carries the wordmark itself.
    const at = {x: scalePx(BAND_INSET, view.k), y: inBand(wordmark)};
    lay(wordmark, at, outside(cardRanges, totalDur), 0.72);
    lay(wordmark, at, film.wordmark.ranges);
  }
  if (logo) {
    const [w, h] = logo.size, {pad} = brand;
    if (brand.mode === 'band') lay(logo, {x: view.width - w - pad, y: inBand(logo)}, [[0, totalDur]], brand.opacity);
    else {
      lay(logo, {x: brand.corner.endsWith('left') ? pad : view.width - w - pad, y: brand.corner.startsWith('top') ? pad : view.height - h - pad},
        cardRanges, brand.opacity);
    }
  }
  return out;
};

// A PNG with its size, from its header.
const sized = (file) => {
  const b = Buffer.alloc(24), fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, b, 0, 24, 0); } finally { fs.closeSync(fd); }
  return {file, size: [b.readUInt32BE(16), b.readUInt32BE(20)]};
};

// What a film cost, from filmcut's report: the time of each phase and the memory. The
// phases run side by side, so together they can take longer than the clock says.
export const costLine = ({spent, peakMemory}) => {
  const {clock, ...phases} = spent;
  const each = Object.entries(phases).map(([name, s]) => `${name} ${s.toFixed(1)}`).join(', ');
  return `took ${clock.toFixed(1)}s${peakMemory ? ` and up to ${Math.round(peakMemory / 1e6)} MB` : ''}; seconds by phase: ${each}`;
};

export const filmcutRenderer = ({spec, view, demoDir, workDir, askTimeoutMs = ASK_TIMEOUT_MS, cutLimitMs = cutTimeoutMs}) => {
  const program = filmcutProgram();
  const visual = path.join(workDir, 'visual.webm');   // the whole film, with its sound
  const poster = path.join(workDir, 'poster.jpg'), mp4 = path.join(workDir, 'visual.mp4');
  const base = {width: view.width, height: view.height, fps: view.fps, band: view.band, ground: BAND_COLOR};
  const manifest = (id, film) => { const f = path.join(workDir, `${id}-film.json`); writeJSON(f, {...base, ...film}); return f; };
  const segment = ({id, take, cuts, push, full}) => ({id, take, cuts, push, full});
  const run = async (args, timeoutMs) => JSON.parse(await runGroup(program, args, {tag: 'filmcut', output: true, graceMs: 2000, timeoutMs}));
  const ask = (...args) => run(args, askTimeoutMs);
  // The length of a segment by filmcut's count. It is asked once for each manifest: a take does not change while its film is made.
  const measured = new Map();
  const measure = async (seg) => {
    const key = JSON.stringify(seg);
    if (!measured.has(key)) measured.set(key, (await ask('measure', manifest(seg.id, {segments: [seg]}))).seconds);
    return measured.get(key);
  };
  // A piece of the film: its take, the cuts of it, and its length.
  const piece = async (p) => ({...p, file: p.take, dur: await measure(segment(p))});
  const overlaid = {};
  return {
    takeDur: (seg) => measure({id: seg.id, take: takeFile(workDir, seg.id)}),
    take: async (seg, keep) => {
      const whole = await piece({id: seg.id, take: takeFile(workDir, seg.id)});
      const cuts = cutPieces(keep || [[0, whole.dur]], 0, seg.trimSeconds || Infinity);
      return keep || seg.trimSeconds ? piece({id: seg.id, take: whole.take, cuts}) : {...whole, cuts};
    },
    card: async (openBrowser, seg, prev) => {
      let fromImg = null;
      if (prev) {
        const jpg = path.join(workDir, seg.id + '-last.jpg');
        await ask('last', manifest(seg.id, {segments: [segment(prev)]}), jpg);
        fromImg = 'data:image/jpeg;base64,' + fs.readFileSync(jpg).toString('base64');
      }
      const brand = spec.cardBrand || DEFAULT_CARD_BRAND, browser = await openBrowser();
      let list;
      if (seg.animate === false) {
        const dir = path.join(workDir, seg.id + '-frames');
        fs.mkdirSync(dir, {recursive: true});
        const pg = await browser.newPage({viewport: {width: view.width, height: view.height}});
        await pg.setContent(cardMotionHTML(seg, view, brand, {fromImg}));
        await pg.waitForTimeout(120);
        await pg.screenshot({path: path.join(dir, 'still.jpg'), type: 'jpeg', quality: 95});
        await pg.close();
        list = path.join(dir, 'frames.ffconcat');
        fs.writeFileSync(list, concatScript([{file: 'still.jpg', us: Math.round((seg.dur || 3.5) * 1e6)}]));
      } else {
        list = writeFrameList(await captureCard(browser, seg, view, brand, fromImg, workDir, spec.capture?.slow ?? 1)).list;
      }
      const card = await piece({id: seg.id, take: list, full: true});   // it draws the whole frame, band included
      return {...card, cuts: [[0, card.dur]]};
    },
    coldOpen: async (openBrowser, seg, src, startSec) => {
      const p = await piece({id: seg.id, take: src.take, cuts: cutPieces(src.cuts, startSec, startSec + (seg.dur || 2)), push: seg.push ?? 1.07, full: src.full});
      if (!seg.text) return p;
      const {pattern, frames, lead} = await renderColdOpenType(await openBrowser(), seg, view, workDir);
      const pictures = Array.from({length: frames}, (_, i) => sized(pattern.replace('%03d', String(i).padStart(3, '0'))));
      return {...p, opening: {pictures, lead, at: coldOpenTypeAt(seg, view)}};
    },
    overlays: async (openBrowser, film) => {
      const draw = async (html, name, dpr = 1) => sized(await renderPNG(await openBrowser(), html, path.join(workDir, name), dpr, Math.max(1920, view.width)));
      if (film.voiced.length && spec.narration?.captions !== 'sidecar') {
        overlaid.style = subStyleFor(spec);
        overlaid.captions = [];
        for (const [i, c] of film.cues.entries()) overlaid.captions.push(await draw(captionHTML(c.text, overlaid.style, view), `caption-${i}.png`));
      }
      if (film.wordmark) overlaid.wordmark = await draw(wordmarkHTML(film.wordmark.name), 'wordmark.png', view.k);
      const brand = resolveBrand(spec.brand, demoDir, fs.existsSync, isTall(spec.viewport) ? 0 : view.band, view.k);
      if (brand && (brand.mode === 'band' || film.cardRanges.length)) {
        const src = `data:image/${path.extname(brand.image).slice(1).replace('jpg', 'jpeg').replace('svg', 'svg+xml')};base64,${fs.readFileSync(brand.image).toString('base64')}`;
        overlaid.brand = brand;
        overlaid.logo = await draw(`<img id="el" src="${src}" style="display:block;width:${brand.width}px">`, 'logo.png');
      }
    },
    join: async (film, minFreeze) => {
      const sound = film.voiced.length ? manifestSound(filmSound(film.voiced, film.audio, film.totalDur)) : undefined;
      const file = manifest('whole', {segments: film.timeline.map(segment), overlays: filmOverlays(film, view, overlaid), sound,
        effort: effortOf(view), stillSeconds: minFreeze,
        // A film that names no time for its poster may be shorter than the usual 2 s.
        poster: {file: poster, at: spec.poster ?? Math.min(POSTER_AT, film.totalDur / 2)}, ...(spec.mp4 ? {mp4} : {})});
      // The whole report stays beside the manifest, as evidence; that of an earlier cut must not pass for this one's.
      const kept = path.join(workDir, 'whole-report.json');
      fs.rmSync(kept, {force: true});
      const report = await run(['cut', file, visual], cutLimitMs(film.totalDur));
      writeJSON(kept, report);
      console.log(`  filmcut: ${report.encoded} pictures encoded for ${report.seconds.toFixed(1)}s, ${(report.bytes / 1e6).toFixed(2)} MB`);
      console.log(`  filmcut: ${costLine(report)}`);
      return report.still;
    },
    finish: async (film, out) => {
      fs.copyFileSync(visual, out.webm);
      fs.copyFileSync(poster, out.poster);
      if (spec.mp4) fs.copyFileSync(mp4, out.mp4);
    },
  };
};
