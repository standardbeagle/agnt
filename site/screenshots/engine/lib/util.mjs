// Shared ffmpeg/process helpers for the demo engine.
import {execFileSync, spawn} from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import {runGroup} from './procs.mjs';
import {LOOK} from './look.mjs';

// Everything around the picture: the caption band and the letterbox.
export const BAND_COLOR = LOOK.deep;

// --- content-keyed assembly cache: pure key functions -----------------------
// Fields are NUL-joined before hashing so "a|b","c" and "a","b|c" cannot collide
// on a shared '|' separator.
const sha256 = (parts) =>
  crypto.createHash('sha256').update(parts.join('\0')).digest('hex');

// TTS cache key: a synthesized narration line is fully determined by voice, rate,
// and the spoken text (after the agnt→agent substitution). Any change re-synths.
export const ttsKey = (voice, rate, spoken) => sha256([voice, rate, spoken]);

// Mezzanine cache key: a spliced+normalized take is determined by the take's
// identity plus the cut/encode inputs (keep ranges, trim, viewport w/h, fps).
export const mezzKey = (takeFastKey, seg, view) => sha256([
  takeFastKey,
  JSON.stringify(seg.keep ?? null),
  String(seg.trimSeconds ?? ''),
  String(view.width), String(view.height), String(view.fps), String(view.band ?? ''),
  ...(view.hq ? ['hq'] : []),
  BAND_COLOR, 'tv',
]);

// Cheap content identity for a take file: size + mtime. Re-recording a take
// changes its bytes and therefore this fast-key, invalidating its mezzanine.
export const fileFastKey = (f) => {
  const s = fs.statSync(f);
  return `${s.size}:${s.mtimeMs}`;
};

// Chromium launch options shared by every Playwright launch in the demo engine.
// Two of Playwright's defaults starve headless Chromium of compositor frames on
// GPU-less hosts (WSL2 measured): its `--enable-unsafe-swiftshader` and the
// absence of `--disable-gpu`. Either one alone stalls Page.captureScreenshot
// past 3 s and leaves a 5 s recordVideo take with 24 frames; with both
// corrected the same take holds 147 frames and screenshots run at 17-20 fps.
// Measured 2026-09-11 against Playwright 1.60 on chromium, headless shell and
// system Chrome alike. Every launch goes through this so the fix cannot drift.
export const CHROMIUM_LAUNCH_OPTIONS = Object.freeze({
  ignoreDefaultArgs: ['--enable-unsafe-swiftshader'],
  args: ['--disable-gpu'],
});

// The engine's own launches add: Playwright's signal handlers off. The engine
// installs its own (lib/procs.mjs), which close every browser, stop the
// upstream's whole process group and only then exit. Playwright's SIGINT
// handler would otherwise race it and exit as soon as the browser is closed.
// Playwright's exit handler (SIGKILL to the browser's process group) stays.
export const ENGINE_CHROMIUM_LAUNCH_OPTIONS = Object.freeze({
  ...CHROMIUM_LAUNCH_OPTIONS,
  handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
});

// An engine launch: the shared options, a launch timeout, and for a hi-DPI
// screencast (scale != 1) the two flags without which Chromium sends 1x
// screencast frames (an emulated deviceScaleFactor alone does not do it;
// measured on build3, headless, these launch options). At scale 1 it is
// exactly {...ENGINE_CHROMIUM_LAUNCH_OPTIONS, timeout}.
export const engineLaunch = (scale, timeout) => {
  const extra = scale && scale !== 1 ? [`--force-device-scale-factor=${scale}`, '--high-dpi-support=1'] : [];
  return extra.length
    ? {...ENGINE_CHROMIUM_LAUNCH_OPTIONS, args: [...ENGINE_CHROMIUM_LAUNCH_OPTIONS.args, ...extra], timeout}
    : {...ENGINE_CHROMIUM_LAUNCH_OPTIONS, timeout};
};

// The one scale for constants written for a 1920-wide frame (band logo and
// brand widths, insets, wordmark and cold-open type): output.width / 1920 when
// the demo sets an output size, else 1 (and then scalePx returns n untouched,
// so a demo without `output` is byte-for-byte what it was).
export const frameScale = (spec) => (spec?.output ? spec.output.width / 1920 : 1);
export const scalePx = (n, k = 1) => (k === 1 ? n : Math.round(n * k));

// A frame taller than wide.
export const isTall = (view) => view?.height > view?.width;

// Seconds as a caption time: hh:mm:ss.mmm (WebVTT), or with ',' (SRT).
export const cueTime = (t, sep = '.') => {
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = (t % 60).toFixed(3).padStart(6, '0');
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${s.replace('.', sep)}`;
};

// Inside a booked fleet run (fleet-run / `fleet-run hold`) ffmpeg must stay
// within the cores the run booked: FLEET_RUN_CORES caps the encoder threads.
// It goes just before the output path, the last argument.
export const ffThreads = (args, cores = process.env.FLEET_RUN_CORES) => {
  const n = parseInt(cores, 10);
  if (!(n > 0) || args.length === 0 || args.includes('-threads')) return args;
  return [...args.slice(0, -1), '-threads', String(n), args[args.length - 1]];
};

export const ff = (args) =>
  execFileSync('ffmpeg', ['-y', '-v', 'error', ...ffThreads(args)], {stdio: ['ignore', 'inherit', 'inherit']});

// The same, interruptible: ffmpeg runs in a tracked process group and the
// event loop stays free, so a signal to the engine stops it at once and the
// engine exits with the signal's code. Every ffmpeg step of a render
// (recording and assembly) uses this; `ff` stays for the read-only tools
// (--inspect) and outside callers.
export const ffAsync = (args) => runGroup('ffmpeg', ['-y', '-v', 'error', ...ffThreads(args)], {tag: 'ffmpeg', graceMs: 2000});
// ffmpeg for its stderr report (ebur128, freezedetect), interruptible.
export const ffReport = (args) => runGroup('ffmpeg', ['-hide_banner', '-nostats', ...args], {tag: 'ffmpeg', capture: true, graceMs: 2000});

export const probeDur = (f) =>
  parseFloat(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString());

// A film is published in video range, whichever ffmpeg or renderer made it.
export const checkVideoRange = (file, probe = (f) => execFileSync('ffprobe',
  ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=color_range', '-of', 'csv=p=0', f]).toString().trim()) => {
  const range = probe(file);
  if (range !== 'tv') throw new Error(`${file}: its colour range is '${range}', not 'tv' (video range); some players do not show it`);
};

// Re-encode any segment source (vhs webm, playwright webm, card loop) into the
// uniform mezzanine every segment is concatenated from: vp9, fixed size/fps.
// With a caption band the take was recorded `band` px short and is pinned to
// the top, leaving a dark strip at the bottom that only captions use.
// A hi-res demo (view.hq: capture or output set) keeps the mezzanine visually
// lossless (crf 16) and downscales the 2x take with lanczos.
// The picture comes out in video range (levels 16-235): a take made from JPEGs
// can be in full range, which some players show wrongly or not at all.
export const normalize = (src, dst, {width, height, fps, band = 0, hq = false}, trimSeconds) => {
  const sc = (hq ? ':flags=lanczos' : '') + ':out_range=tv';
  return ffAsync(['-i', src, ...(trimSeconds ? ['-t', String(trimSeconds)] : []), '-an',
    '-vf', band
      ? `scale=${width}:${height - band}:force_original_aspect_ratio=decrease${sc},pad=${width}:${height}:(ow-iw)/2:0:color=${BAND_COLOR}`
      : `scale=${width}:${height}:force_original_aspect_ratio=decrease${sc},pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=${BAND_COLOR}`,
    '-c:v', 'libvpx-vp9', '-crf', hq ? '16' : '34', '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '5',
    '-row-mt', '1', '-pix_fmt', 'yuv420p', '-r', String(fps), dst]);
};

// Readiness waits: how long the engine waits for something to come up before
// it gives up. Each is a setup.* key in demo.json (an upstream that does a cold
// `dotnet build` first needs minutes, not 20 s); a missing key keeps the
// default. Choreography pauses inside a take are the script's, not these.
export const READY_WAIT_DEFAULTS = Object.freeze({
  upstreamReadyMs: 20000,   // setup.waitFor answering after the upstream starts
  reconcileMs: 30000,       // agnt applying the demo's .agnt.kdl (setup.agntConfig)
  browserLaunchMs: 30000,   // Chromium starting
  pageLoadMs: 30000,        // the first page load through the proxy
  frameReadyMs: 15000,      // the app's content frame attaching
  injectReadyMs: 15000,     // agnt's injected bundle live in each frame
  vhsTimeoutMs: 600000,     // one cli segment's whole vhs run
});
export const readyWaits = (setup) => Object.fromEntries(Object.entries(READY_WAIT_DEFAULTS)
  .map(([k, v]) => [k, (setup && typeof setup[k] === 'number') ? setup[k] : v]));
// The tail of a timeout error: how long it waited and which setting raises it.
export const raiseHint = (key, ms) => `after ${ms} ms (raise "setup.${key}" in demo.json)`;

export const waitForURL = (url, timeoutMs = READY_WAIT_DEFAULTS.upstreamReadyMs, setting = 'upstreamReadyMs') => new Promise((resolve, reject) => {
  const deadline = Date.now() + timeoutMs;
  const again = (why) => {
    if (Date.now() > deadline) return reject(new Error(`waitFor ${url}: ${why}, still not answering ${raiseHint(setting, timeoutMs)}`));
    setTimeout(attempt, 250);
  };
  // 503 is a stage that is up and says it is not ready; any other answer will do.
  const attempt = () => http.get(url, (res) => { res.resume(); if (res.statusCode === 503) again('503'); else resolve(); })
    .on('error', (e) => again(e.message));
  attempt();
});

// Start a background process; caller kills it in teardown. The engine itself
// starts its children with lib/procs.mjs spawnGroup (own process group,
// stopped as a group); this stays for scripts outside the engine.
export const spawnLogged = (cmd, args, tag, env) => {
  const p = spawn(cmd, args, {stdio: ['ignore', 'pipe', 'pipe'], ...(env ? {env: {...process.env, ...env}} : {})});
  p.stdout.on('data', (d) => process.stdout.write(`  [${tag}] ${d}`));
  p.stderr.on('data', (d) => process.stdout.write(`  [${tag}!] ${d}`));
  return p;
};

export const readJSON = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
export const writeJSON = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 2));

// fitWords shortens a line of tool output for the screen: it ends on a whole
// word with an ellipsis, so a film never shows half a word as if it were real.
export const fitWords = (text, max) => {
  const s = String(text);
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const whole = /\s/.test(s[max]) ? cut : cut.replace(/\s+\S*$/, '');
  return whole.replace(/[\s·,:;—–-]+$/, '') + '…';
};
