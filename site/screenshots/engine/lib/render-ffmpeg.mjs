// The renderer: makes the pictures of the film assemble.mjs decided on, and the
// finished file, with ffmpeg. Every take becomes a uniform mezzanine, cards are
// recorded and cold opens cut into the same shape, all are joined, and one last
// encode lays captions, wordmark and logo on and mixes the sound.
import fs from 'node:fs';
import path from 'node:path';
import {cueTime, ffAsync, ffReport, fileFastKey, isTall, mezzKey, normalize, probeDur, scalePx} from './util.mjs';
import {DEFAULT_CARD_BRAND, cardMotionHTML, coldOpenHTML, wordmarkHTML} from './cards.mjs';
import {buildScreencastTake, slowAnimations, slowClock, startScreencast, takeCodec} from './screencast.mjs';
import {parseFreezes} from './pacing.mjs';

// Splice+normalize one take into its mezzanine with a hit skipping the encode.
export const cachedMezz = (takeFastKey, seg, view, {cacheDir, mezzOut}, deps) => {
  const {run, existsSync = fs.existsSync, copyFile = fs.copyFileSync, log = console.log} = deps;
  const key = mezzKey(takeFastKey, seg, view);
  const short = key.slice(0, 12);
  const cMezz = path.join(cacheDir, key + '.webm');
  if (existsSync(cMezz)) {
    try {
      copyFile(cMezz, mezzOut);
      log(`  cache hit  mezz ${short}`);
      return mezzOut;
    } catch { /* corrupt/unreadable cache → fall through and regenerate */ }
  }
  log(`  cache miss mezz ${short}`);
  const store = () => {
    try { copyFile(mezzOut, cMezz); } catch { /* cache write best-effort */ }
    return mezzOut;
  };
  // An async run (the interruptible ffmpeg encode) returns a promise.
  const r = run(mezzOut);
  return r && typeof r.then === 'function' ? r.then(store) : store();
};

// Splice a recorded take down to its keep pieces ([a, b] seconds) → one mezzanine file.
const spliceTake = async (seg, keep, workDir, view) => {
  const take = path.join(workDir, seg.id + '.webm');
  if (!keep) return take;
  const pieces = [];
  for (const [i, [a, b]] of keep.entries()) {
    const p = path.join(workDir, `${seg.id}-keep${i}.webm`);
    // A hi-res take's pieces stay near-lossless (the take codec; Matroska
    // when that is x264) until the one mezzanine encode.
    await ffAsync(['-i', take, '-ss', String(a), '-to', String(b), '-an',
      ...(view.hq ? takeCodec() : ['-c:v', 'libvpx-vp9', '-crf', '34', '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '5',
        '-row-mt', '1', '-pix_fmt', 'yuv420p']), '-r', String(view.fps), p]);
    pieces.push(p);
  }
  if (pieces.length === 1) return pieces[0];
  const lst = path.join(workDir, seg.id + '-keep.txt');
  fs.writeFileSync(lst, pieces.map((p) => `file '${p}'`).join('\n') + '\n');
  const joined = path.join(workDir, seg.id + '-spliced.webm');
  await ffAsync(['-f', 'concat', '-safe', '0', '-i', lst, '-c', 'copy', ...(view.hq ? ['-f', 'matroska'] : []), joined]);
  return joined;
};

// Burned-caption ASS style, shared by the final mux and its tests.
const SUB_STYLE = 'FontName=DejaVu Sans,FontSize=9,PrimaryColour=&H00FFFFFF,BorderStyle=4,BackColour=&HA0101317,Outline=0,Shadow=0,MarginV=22';
// Lower-left third: clear of the bundle's bottom-right toast stack and above
// the indicator bubble, so captions never cover the proof on screen. Units are
// libass's default 384x288 script space for SRT input.
const SUB_STYLES = {
  bottom: SUB_STYLE,
  'lower-left': 'FontName=DejaVu Sans,FontSize=8.5,PrimaryColour=&H00FFFFFF,BorderStyle=4,BackColour=&H90101317,Outline=0,Shadow=0,Alignment=1,MarginL=18,MarginR=150,MarginV=26',
  // The caption band (spec.captionBand): a dark strip under the picture. The
  // engine's own caption face, centred between the agnt wordmark slot (left)
  // and the logo slot (right): MarginL/R reserve 70 script units (350 px at
  // 1920) on each side. MarginV centres one line in a 100 px band.
  band: 'FontName=agnt Caption,FontSize=17.5,PrimaryColour=&H00FFFFFF,BorderStyle=1,Outline=0,Shadow=0,Alignment=2,MarginL=62,MarginR=62,MarginV=4',
  top: 'FontName=DejaVu Sans,FontSize=8.5,PrimaryColour=&H00FFFFFF,BorderStyle=4,BackColour=&H90101317,Outline=0,Shadow=0,Alignment=8,MarginV=14',
};
// In a frame taller than wide the band is too narrow for three things: it holds
// the captions alone, set in proportion to its width.
const subStyleFor = (spec) => {
  const k = spec.narration?.captionLayout || (spec.captionBand ? 'band' : 'bottom');
  if (k === 'band' && isTall(spec.viewport)) {
    const size = (17.5 * spec.viewport.width / spec.viewport.height).toFixed(1);
    return SUB_STYLES.band.replace('FontSize=17.5', `FontSize=${size}`).replace('MarginL=62,MarginR=62', 'MarginL=14,MarginR=14');
  }
  if (!SUB_STYLES[k]) throw new Error(`narration.captionLayout invalid: '${k}' (use ${Object.keys(SUB_STYLES).join(', ')})`);
  return SUB_STYLES[k];
};

// The single vp9 video-encode flag set the final mux uses whenever it re-encodes.
const VP9_VIDEO = ['-c:v', 'libvpx-vp9', '-crf', '33', '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '5', '-row-mt', '1'];
// Above 1080p (a demo with an `output` size) the one final encode spends the
// effort the extra pixels deserve: good-quality deadline, cpu-used 2, tiles.
const VP9_VIDEO_HI = ['-c:v', 'libvpx-vp9', '-crf', '30', '-b:v', '0', '-deadline', 'good', '-cpu-used', '2', '-row-mt', '1',
  '-tile-columns', '2', '-tile-rows', '1'];
export const finalVideoArgs = (view) => (view.hq && view.height > 1080 ? VP9_VIDEO_HI : VP9_VIDEO);
// EBU R128 single-pass loudness normalization for VO (standard web target).
const LOUDNORM = 'loudnorm=I=-16:TP=-1.5:LRA=11';

// --- brand placement ----------------------------------------------------------
// The logo never sits on the recorded product: it lives in the caption band
// (right-hand slot) when the demo has one, and otherwise shows only over card
// segments. The legacy corner positions are kept as names: with a band they
// move into the band; without one they place the logo on cards only.
// Sizes are px on a 1920-wide frame, scaled by frameScale (k) for `output`.
const BRAND_PAD = 32;
const BRAND_CORNERS = ['top-right', 'top-left', 'bottom-right', 'bottom-left'];
const brandXY = (corner, p) => ({
  'top-right': `main_w-overlay_w-${p}:${p}`,
  'top-left': `${p}:${p}`,
  'bottom-right': `main_w-overlay_w-${p}:main_h-overlay_h-${p}`,
  'bottom-left': `${p}:main_h-overlay_h-${p}`,
})[corner];
export const BRAND_POSITIONS = ['band', 'cards', ...BRAND_CORNERS];
// Band slot geometry (px on the output frame).
const BAND_LOGO_W = 150, BAND_LOGO_OPACITY = 0.6, BAND_INSET = 40;

// Resolve spec.brand into the pieces the overlay needs, or null when absent.
// A declared brand.image that is missing on disk is a hard error (no silent
// unbranded output). fileExists is injected so the check is unit-testable.
// k scales the 1920-frame sizes (brand.width included) to the output frame.
//   → {image, mode: 'band'|'cards', xy, width, opacity}
export const resolveBrand = (brand, demoDir, fileExists, band = 0, k = 1) => {
  if (!brand) return null;
  const image = path.resolve(demoDir, brand.image);
  if (!fileExists(image)) throw new Error(`brand.image not found on disk: ${image}`);
  const position = brand.position || (band ? 'band' : 'cards');
  if (!BRAND_POSITIONS.includes(position)) {
    throw new Error(`brand.position invalid: '${position}' (use ${BRAND_POSITIONS.join(', ')})`);
  }
  if (band && position !== 'cards') {
    return {image, mode: 'band', width: scalePx(Math.min(brand.width || BAND_LOGO_W, BAND_LOGO_W), k),
      opacity: Math.min(brand.opacity ?? BAND_LOGO_OPACITY, BAND_LOGO_OPACITY),
      xy: `main_w-overlay_w-${scalePx(BAND_INSET, k)}:main_h-${band}+(${band}-overlay_h)/2`};
  }
  const corner = BRAND_CORNERS.includes(position) ? position : 'top-right';
  return {image, mode: 'cards', xy: brandXY(corner, scalePx(BRAND_PAD, k)), width: scalePx(brand.width || 220, k), opacity: brand.opacity ?? 0.85};
};

// ffmpeg `enable` expression true inside any of the [a, b] ranges.
export const enableExpr = (ranges) => ranges.map(([a, b]) => `between(t,${a.toFixed(3)},${b.toFixed(3)})`).join('+');

// Scale the logo to width, keep aspect, apply opacity → a [logo] link, ready to
// overlay onto whatever base link the caller names.
const logoChain = (idx, brand) =>
  `[${idx}:v]scale=${brand.width}:-1,format=rgba,colorchannelmixer=aa=${brand.opacity}[logo]`;

// The sound of a film as an ffmpeg graph ending in [voa]: the voice at its loudness
// target, the music bed ducked under it, the effects. Input 0 is the picture;
// the sound's inputs follow it: the voice lines, the bed, one per distinct effect.
// → {inputs (argv), parts (filter chains), next (the first free input index)}
export const soundGraph = (voiced, audio, totalDur) => {
  const inputs = [], delays = [];
  let next = 1;
  voiced.forEach((v, i) => {
    inputs.push('-i', v.mp3);
    delays.push(`[${next}:a]adelay=${Math.round(v.at * 1000)}|${Math.round(v.at * 1000)}[a${i}]`);
    next++;
  });
  const bed = audio?.bed ? {idx: next++} : null;
  if (bed) inputs.push('-stream_loop', '-1', '-i', audio.bed.file);
  const sfxEvents = audio?.sfx || [];
  const sfxIdx = {};
  for (const e of sfxEvents) {
    if (sfxIdx[e.name] === undefined) { sfxIdx[e.name] = next++; inputs.push('-i', e.file); }
  }

  const voMix = `${delays.join(';')};${voiced.map((_, i) => `[a${i}]`).join('')}amix=inputs=${voiced.length}:normalize=0,${LOUDNORM}`;
  const parts = [];
  if (!bed && !sfxEvents.length) {
    parts.push(`${voMix}[voa]`);
  } else {
    const fmt = 'aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo';
    parts.push(`${voMix},${fmt}[vo]`);
    const buses = [];
    if (bed) {
      parts.push(`[vo]asplit=2[vom][vosc]`);
      buses.push('[vom]');
      const T = totalDur.toFixed(3), fadeOut = Math.max(0, totalDur - 1.8).toFixed(3);
      parts.push(`[${bed.idx}:a]${fmt},atrim=0:${T},asetpts=N/SR/TB,volume=${audio.bed.gainDb.toFixed(2)}dB,` +
        `afade=t=in:d=0.6,afade=t=out:st=${fadeOut}:d=1.8[bedraw]`);
      // Duck the bed under the voice. The voice bus sits at -16 LUFS; with the
      // detector threshold at -46 dBFS the speech overshoots by ~24 dB, so the
      // ratio that removes duckDb is 1 / (1 - duckDb / 24).
      const duck = Math.max(0, Math.min(20, audio.duckDb ?? 10));
      const ratio = duck > 0 ? Math.min(20, 1 / Math.max(0.05, 1 - duck / 24)) : 1;
      parts.push(`[bedraw][vosc]sidechaincompress=threshold=0.005:ratio=${ratio.toFixed(2)}:attack=25:release=600:knee=3[bed]`);
      buses.push('[bed]');
    } else buses.push('[vo]');
    if (sfxEvents.length) {
      const byName = {};
      sfxEvents.forEach((e, i) => { (byName[e.name] = byName[e.name] || []).push({...e, i}); });
      const evLinks = [];
      for (const [name, evs] of Object.entries(byName)) {
        const src = `[${sfxIdx[name]}:a]${fmt}`;
        if (evs.length === 1) parts.push(`${src}[s_${name}0]`);
        else parts.push(`${src},asplit=${evs.length}${evs.map((_, k) => `[s_${name}${k}]`).join('')}`);
        evs.forEach((e, k) => {
          const ms = Math.round(e.at * 1000);
          parts.push(`[s_${name}${k}]adelay=${ms}|${ms}[e${e.i}]`);
          evLinks.push(`[e${e.i}]`);
        });
      }
      const g = (audio.sfxGainDb ?? 0).toFixed(2);
      parts.push(evLinks.length === 1 ? `${evLinks[0]}volume=${g}dB[sfx]`
        : `${evLinks.join('')}amix=inputs=${evLinks.length}:normalize=0,volume=${g}dB[sfx]`);
      buses.push('[sfx]');
    }
    // Sum the buses; a limiter (no auto-level) only catches stray peaks, so
    // the voice's -16 LUFS normalization carries through to the mix.
    parts.push(`${buses.join('')}amix=inputs=${buses.length}:normalize=0,alimiter=limit=0.84:level=0:attack=5:release=60[voa]`);
  }
  return {inputs, parts, next};
};

// Final-mux filter-graph construction, extracted pure (args in → ffmpeg argv out)
// so it is unit-testable without ever spawning ffmpeg. Captions, brand,
// wordmark, voice loudness, music bed and effects are all folded into the ONE
// final invocation — never a second encode pass.
//
// opts:
//   voiced      [{mp3, at}]                 voice lines
//   totalDur, view ({fps, band}), demoDir, fileExists
//   cardRanges  [[a, b]]                     card segments on the timeline (brand on cards)
//   wordmark    {image, ranges, dim}          product wordmark in the band's left slot
//   audio       {bed: {file, gainDb}, duckDb, sfx: [{name, at, file}], sfxGainDb}
//
// Returns {argv, encodeCount, path}:
//   - argv:        the args passed to `ff` (i.e. after its `-y -v error` prefix).
//   - encodeCount: video encodes this invocation performs (0 = stream-copy).
//   - path:        'silent' | 'silent-brand' | 'narrated' | 'narrated-brand'.
export const buildFinalMuxArgs = (spec, {silent, out, srtPath}, opts) => {
  const {voiced, totalDur, view, demoDir, fileExists = fs.existsSync, cardRanges = [], wordmark = null, audio = null} = opts;
  const band = view.band || 0;
  const k = view.k || 1;
  const brand = resolveBrand(spec.brand, demoDir, fileExists, isTall(spec.viewport) ? 0 : band, k);
  const VIDEO = finalVideoArgs(view);
  // A cards-only brand with no cards on the timeline has nowhere to go.
  const brandOn = brand && (brand.mode === 'band' || cardRanges.length > 0);
  const brandEnable = brand?.mode === 'cards' ? `:enable='${enableExpr(cardRanges)}'` : '';

  if (!voiced.length) {
    // Silent path. Without brand it stays a byte-identical stream-copy; with a
    // brand it gains its one necessary encode to burn the overlay in.
    if (!brandOn) {
      return {argv: ['-i', silent, '-c', 'copy', out], encodeCount: 0, path: 'silent'};
    }
    const graph = `${logoChain(1, brand)};[0:v][logo]overlay=${brand.xy}${brandEnable}[vout]`;
    return {
      argv: ['-i', silent, '-i', brand.image,
        '-filter_complex', graph, '-map', '[vout]',
        ...VIDEO, '-r', String(view.fps),
        '-t', String(totalDur), out],
      encodeCount: 1,
      path: 'silent-brand',
    };
  }

  // Inputs: 0 = silent video, then the sound's, then the brand image, then the
  // wordmark.
  const sound = soundGraph(voiced, audio, totalDur);
  const inputs = ['-i', silent, ...sound.inputs];
  let next = sound.next;
  const brandIdx = brandOn ? next++ : -1;
  if (brandOn) inputs.push('-i', brand.image);
  const wmOn = wordmark && band && wordmark.image;
  const wmIdx = wmOn ? next++ : -1;
  if (wmOn) inputs.push('-loop', '1', '-i', wordmark.image);

  // --- video graph ---
  const style = subStyleFor(spec);
  const burn = spec.narration?.captions !== 'sidecar';
  const subbed = burn ? `subtitles=${srtPath}:force_style='${style}'` : 'null';
  let v = '[0:v]' + subbed;
  let link = 0;
  const vparts = [];
  // The subtitle-burned frames keep the historical link name [subbed].
  const step = (filter) => { const n = link++ ? `v${link}` : 'subbed'; vparts.push(`${v}[${n}]`); v = `[${n}]` + filter; };
  if (wmOn) {
    // Dim wordmark always in the band; full strength while the name is spoken.
    const y = `main_h-${band}+(${band}-overlay_h)/2`;
    // The image input loops forever (-loop 1): every branch of it must end in
    // a shortest=1 overlay. A branch parked in nullsink never ends, and ffmpeg
    // then encodes forever (a narration that never names the product).
    const lit = wordmark.ranges?.length > 0;
    vparts.push(lit ? `[${wmIdx}:v]format=rgba,split=2[wmA][wmB]` : `[${wmIdx}:v]format=rgba[wmA]`);
    vparts.push(`[wmA]colorchannelmixer=aa=${wordmark.dim ?? 0.72}[wmdim]`);
    // A closing card carries the wordmark itself.
    const off = cardRanges.length ? `:enable='not(${enableExpr(cardRanges)})'` : '';
    step(`[wmdim]overlay=${scalePx(BAND_INSET, k)}:${y}:shortest=1${off}`);
    if (lit) step(`[wmB]overlay=${scalePx(BAND_INSET, k)}:${y}:shortest=1:enable='${enableExpr(wordmark.ranges)}'`);
  }
  if (brandOn) {
    vparts.push(logoChain(brandIdx, brand));
    step(`[logo]overlay=${brand.xy}${brandEnable}`);
  }
  vparts.push(`${v}[vout]`);
  const videoGraph = vparts.join(';');

  const argv = [...inputs,
    '-filter_complex', `${sound.parts.join(';')};${videoGraph}`,
    '-map', '[vout]', '-map', '[voa]',
    ...VIDEO, '-r', String(view.fps),
    '-c:a', 'libopus', '-b:a', '128k',
    '-t', String(totalDur), out];
  return {argv, encodeCount: 1, path: brandOn ? 'narrated-brand' : 'narrated'};
};

// Frozen-picture spans of a video (freezedetect on a downscaled copy).
const detectFreezes = async (file, total, minFreeze) => {
  const stderr = await ffReport(['-i', file, '-an', '-vf', `scale=480:-2,freezedetect=n=0.003:d=${minFreeze}`, '-f', 'null', '-']);
  return parseFreezes(stderr || '', total);
};

// Last frame of a video as a JPEG data URL (the picture a card's frame closes on).
const lastFrameDataURL = async (file, workDir, id) => {
  const jpg = path.join(workDir, id + '-last.jpg');
  try {
    await ffAsync(['-sseof', '-0.15', '-i', file, '-frames:v', '1', '-q:v', '3', jpg]);
    return 'data:image/jpeg;base64,' + fs.readFileSync(jpg).toString('base64');
  } catch { return null; }
};

// Render an HTML fragment on a transparent page and screenshot its #el box.
const renderPNG = async (browser, html, file, dpr = 1) => {
  const pg = await browser.newPage({viewport: {width: 1920, height: 400}, deviceScaleFactor: dpr});
  await pg.setContent(`<!DOCTYPE html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:transparent}</style></head><body>${html}</body></html>`);
  await pg.waitForTimeout(80);
  await pg.locator('#el').screenshot({path: file, omitBackground: true});
  await pg.close();
  return file;
};

// A still card: one screenshot, held.
const stillCard = async (browser, seg, view, brand, fromImg, workDir) => {
  const pg = await browser.newPage({viewport: {width: view.width, height: view.height}});
  const png = path.join(workDir, seg.id + '.png');
  await pg.setContent(cardMotionHTML(seg, view, brand, {fromImg}));
  await pg.waitForTimeout(120);
  await pg.screenshot({path: png});
  await pg.close();
  const file = path.join(workDir, seg.id + '.webm');
  await ffAsync(['-loop', '1', '-framerate', String(view.fps), '-i', png, '-t', String(seg.dur || 3.5), '-an',
    '-c:v', 'libvpx-vp9', '-crf', '34', '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '5',
    '-row-mt', '1', '-pix_fmt', 'yuv420p', file]);
  return file;
};

// Record an animated card: a short Playwright video of cardMotionHTML, cut to
// start when the animation starts, normalized like any other segment.
// A hi-res demo (view.hq) records the card through the screencast instead, at
// the output size, performed `slow` times slower like the takes.
const recordCard = async (browser, seg, view, brand, fromImg, workDir, slow = 1) => {
  if (view.hq) return recordCardHi(browser, seg, view, brand, fromImg, workDir, slow);
  const ctx = await browser.newContext({viewport: {width: view.width, height: view.height},
    recordVideo: {dir: workDir, size: {width: view.width, height: view.height}}});
  const t0 = Date.now();
  const pg = await ctx.newPage();
  await pg.setContent(cardMotionHTML(seg, view, brand, {fromImg}));
  await pg.evaluate(() => document.fonts && document.fonts.ready);
  await pg.waitForTimeout(150);
  const goMs = Date.now() - t0;
  await pg.evaluate(() => window.__go());
  const dur = seg.dur || 3;
  await pg.waitForTimeout(Math.round(dur * 1000) + 400);
  const video = pg.video();
  await ctx.close();
  const raw = path.join(workDir, seg.id + '-raw.webm');
  fs.renameSync(await video.path(), raw);
  const file = path.join(workDir, seg.id + '.webm');
  await ffAsync(['-i', raw, '-ss', (goMs / 1000).toFixed(3), '-t', String(dur), '-an',
    '-vf', `scale=${view.width}:${view.height},fps=${view.fps}`,
    '-c:v', 'libvpx-vp9', '-crf', '30', '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '5',
    '-row-mt', '1', '-pix_fmt', 'yuv420p', file]);
  return file;
};

const recordCardHi = async (browser, seg, view, brand, fromImg, workDir, slow) => {
  const size = {width: view.width, height: view.height};
  const dir = path.join(workDir, seg.id + '-frames');
  fs.rmSync(dir, {recursive: true, force: true});
  const ctx = await browser.newContext({viewport: size});
  if (slow !== 1) await ctx.addInitScript(slowClock, slow);
  const t0 = Date.now(), dur = seg.dur || 3;
  const pg = await ctx.newPage();
  const cdp = await ctx.newCDPSession(pg);
  await pg.setContent(cardMotionHTML(seg, view, brand, {fromImg}));
  await pg.evaluate(() => document.fonts && document.fonts.ready);
  await slowAnimations(ctx, pg, cdp, slow);
  const rec = await startScreencast(cdp, {dir, maxWidth: size.width, maxHeight: size.height});
  await pg.waitForTimeout(250);
  const startMs = (Date.now() - t0) / slow;
  await pg.evaluate(() => window.__go());
  await pg.waitForTimeout(Math.round(dur * 1000 * slow) + 200);
  const frames = await rec.stop();
  await ctx.close();
  const file = path.join(workDir, seg.id + '.webm');
  await buildScreencastTake({frames, dir, t0, slow, startMs, endMs: startMs + dur * 1000, out: file, ...size, fps: view.fps,
    codec: ['-c:v', 'libvpx-vp9', '-crf', '16', '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '5', '-row-mt', '1', '-pix_fmt', 'yuv420p']});
  return file;
};

// A cold open: `dur` seconds of another segment's picture starting at `at`
// (a take mark or seconds), with a slow push-in so the first frame already
// moves, and one line of type whose plate opens over it (coldOpenHTML).
const COLDOPEN_TYPE_SEC = 0.4;
const renderColdOpenType = async (browser, seg, view, workDir) => {
  const n = Math.max(2, Math.round(COLDOPEN_TYPE_SEC * view.fps));
  for (let i = 0; i < n; i++) {
    await renderPNG(browser, coldOpenHTML(seg.text, (i + 1) / n), path.join(workDir, `${seg.id}-text-${String(i).padStart(3, '0')}.png`), view.k);
  }
  return {pattern: path.join(workDir, `${seg.id}-text-%03d.png`), frames: n};
};
const buildColdOpen = async (seg, src, startSec, textSeq, view, workDir) => {
  const dur = seg.dur || 2;
  const push = seg.push ?? 1.07;
  const out = path.join(workDir, seg.id + '.webm');
  const frames = Math.round(dur * view.fps);
  const W = view.width, H = view.height;
  // Upscale 2x before zoompan so the slow push does not stair-step.
  const zoom = `scale=${W * 2}:${H * 2},zoompan=z='1+${(push - 1).toFixed(4)}*on/${frames}':` +
    `x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${W}x${H}:fps=${view.fps}`;
  const args = ['-ss', startSec.toFixed(3), '-t', String(dur), '-i', src];
  let graph;
  if (textSeq) {
    args.push('-framerate', String(view.fps), '-i', textSeq.pattern);
    const shown = H - (view.band || 0);
    const y0 = seg.textAt === 'top' ? String(scalePx(48, view.k)) : seg.textAt === 'middle' ? String(Math.round(shown * 0.40)) : `${shown - scalePx(48, view.k)}-h`;
    // The type starts on the third frame; its last picture is held to the cut.
    const lead = 2, hold = Math.max(0, frames - lead - textSeq.frames);
    graph = `[0:v]${zoom}[bg];[1:v]format=rgba,tpad=start=${lead}:color=black@0:stop=${hold}:stop_mode=clone[tx];` +
      `[bg][tx]overlay=x=(W-w)/2:y=${y0}:eof_action=repeat[v]`;
  } else graph = `[0:v]${zoom}[v]`;
  await ffAsync([...args, '-filter_complex', graph, '-map', '[v]', '-an', '-t', String(dur),
    '-c:v', 'libvpx-vp9', '-crf', '30', '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '5',
    '-row-mt', '1', '-pix_fmt', 'yuv420p', '-r', String(view.fps), out]);
  return out;
};

// The renderer's interface, in the order assembly calls it. A picture is
// {file, dur}; `film` is what assembly decided: {timeline, totalDur, voiced, cues
// (the captions to burn), cardRanges, wordmark ({name, ranges} or null), audio}.
export const ffmpegRenderer = ({spec, view, demoDir, workDir, cacheDir}) => {
  const takeFile = (seg) => path.join(workDir, seg.id + '.webm');
  const picture = (file) => ({file, dur: probeDur(file)});
  const silent = path.join(workDir, 'visual.webm');
  let wordmarkImage = null;
  return {
    // Seconds a recorded take lasts, before any cut.
    takeDur: (seg) => probeDur(takeFile(seg)),
    // A take cut to its keep pieces (null: all of it) and to seg.trimSeconds.
    take: async (seg, keep) => picture(await cachedMezz(fileFastKey(takeFile(seg)), seg, view,
      {cacheDir, mezzOut: path.join(workDir, seg.id + '-mezz.webm')},
      {run: async (mezzOut) => normalize(await spliceTake(seg, keep, workDir, view), mezzOut, view, seg.trimSeconds)})),
    // A card; it closes its frame on the last picture of `prev`, if there is one.
    card: async (browser, seg, prev) => {
      const fromImg = prev ? await lastFrameDataURL(prev.file, workDir, seg.id) : null;
      const brand = spec.cardBrand || DEFAULT_CARD_BRAND;
      return picture(seg.animate === false ? await stillCard(browser, seg, view, brand, fromImg, workDir)
        : await recordCard(browser, seg, view, brand, fromImg, workDir, spec.capture?.slow ?? 1));
    },
    // A cold open: seg.dur seconds of the picture `src` from startSec.
    coldOpen: async (browser, seg, src, startSec) => {
      const textSeq = seg.text ? await renderColdOpenType(browser, seg, view, workDir) : null;
      return picture(await buildColdOpen(seg, src.file, startSec, textSeq, view, workDir));
    },
    // What the browser draws to lie on the film. The last call that needs it.
    overlays: async (browser, film) => {
      if (film.wordmark) wordmarkImage = await renderPNG(browser, wordmarkHTML(film.wordmark.name), path.join(workDir, 'wordmark.png'), view.k);
    },
    // Put the segments together → the spans [a, b] where the picture stands still.
    join: async (film, minFreeze) => {
      const lst = path.join(workDir, 'concat.txt');
      fs.writeFileSync(lst, film.timeline.map((t) => `file '${t.file}'`).join('\n') + '\n');
      await ffAsync(['-f', 'concat', '-safe', '0', '-i', lst, '-c', 'copy', silent]);
      return detectFreezes(silent, film.totalDur, minFreeze);
    },
    // The finished film, with its sound, at `out`.
    finish: async (film, out) => {
      const {voiced, totalDur, cardRanges, audio} = film;
      let srtPath = null;
      if (voiced.length) {
        srtPath = path.join(workDir, 'captions.srt');
        fs.writeFileSync(srtPath, film.cues.map((c, i) => `${i + 1}\n${cueTime(c.start, ',')} --> ${cueTime(c.end, ',')}\n${c.text}\n\n`).join(''));
      }
      const wordmark = film.wordmark && {image: wordmarkImage, ranges: film.wordmark.ranges};
      const {argv} = buildFinalMuxArgs(spec, {silent, out, srtPath}, {voiced, totalDur, view, demoDir, cardRanges, wordmark, audio});
      await ffAsync(argv);
    },
  };
};
