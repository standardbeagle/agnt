// Pure, dependency-free validator for a demo.json spec.
//
//   import {validateDemoSpec} from './lib/schema.mjs';
//   const {ok, errors} = validateDemoSpec(spec);   // errors: string[]
//
// It mirrors the shapes the engine actually consumes (demo.mjs, lib/assemble.mjs)
// so an engine change that breaks a committed demo is caught by `make demo-check`
// instead of by the next hand-run. It NEVER throws on malformed input and NEVER
// touches the filesystem — every problem is collected into `errors` and returned.
// On-disk facts assembly still checks at runtime (a brand.image existing, a take
// being present) are out of scope here; this is a shape check only.

// Keep-range endpoint grammar, mirrored from lib/assemble.mjs endpointSec:
//   "start" | "end" | "mark:<name>[+|-<seconds>]"   (names may carry ':', e.g. step:2)
const KEEP_ENDPOINT = /^(start|end|mark:[A-Za-z0-9_:-]+(?:[+-][0-9.]+)?)$/;
// Narration anchor grammar, mirrored from lib/assemble.mjs narrationAnchorSec:
//   "<seg-id>" | "<seg-id>+<seconds>" | "<seg-id>+end"
//   | "<seg-id>+mark:<name>[+|-<seconds>]"   (e.g. a walkthrough "step:2" mark)
const NARRATION_ANCHOR = /^([A-Za-z0-9_-]+)(?:\+(?:end|[0-9.]+|mark:[A-Za-z0-9_:-]+(?:[+-][0-9.]+)?))?$/;
// Brand overlay positions, mirrored from lib/render-ffmpeg.mjs BRAND_POSITIONS.
// 'band' / 'cards' are the placements; the corners are legacy names (moved into
// the band when there is one, otherwise shown on cards only).
const BRAND_POSITIONS = ['band', 'cards', 'top-right', 'top-left', 'bottom-right', 'bottom-left'];
import {READY_WAIT_DEFAULTS} from './util.mjs';

const SEGMENT_TYPES = ['card', 'cli', 'browser', 'coldopen'];

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isString = (v) => typeof v === 'string';
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);

export function validateDemoSpec(spec) {
  const errors = [];
  const err = (m) => errors.push(m);

  if (!isObject(spec)) {
    return {ok: false, errors: ['spec must be a JSON object']};
  }

  if (!isString(spec.name) || spec.name.trim() === '') {
    err('name: required non-empty string');
  }
  if (spec.viewport !== undefined) {
    const v = spec.viewport;
    if (!isObject(v) || !isNumber(v.width) || !isNumber(v.height) || v.width <= 0 || v.height <= 0) {
      err('viewport: must be {width>0, height>0}');
    }
  }
  if (spec.fps !== undefined && (!isNumber(spec.fps) || spec.fps <= 0)) {
    err('fps: must be a positive number');
  }
  if (spec.capture !== undefined) {
    const c = spec.capture;
    if (!isObject(c)) err('capture: must be an object');
    else {
      for (const k of Object.keys(c)) if (!['scale', 'slow'].includes(k)) err(`capture.${k}: unknown setting`);
      if (c.scale !== undefined && !(isNumber(c.scale) && c.scale >= 1 && c.scale <= 3)) err('capture.scale: must be a number from 1 to 3');
      if (c.slow !== undefined && !(isNumber(c.slow) && c.slow >= 1 && c.slow <= 4)) err('capture.slow: must be a number from 1 to 4');
    }
  }
  if (spec.output !== undefined) {
    const o = spec.output, even = (n) => Number.isInteger(n) && n > 0 && n % 2 === 0;
    if (!isObject(o) || !even(o.width) || !even(o.height)) err('output: must be {width, height} in even whole pixels');
    else if (isObject(spec.viewport) && Math.abs(o.width * spec.viewport.height - o.height * spec.viewport.width) > spec.viewport.width) {
      err('output: must have the viewport\'s aspect ratio');
    }
  }
  if (spec.env !== undefined && !isObject(spec.env)) {
    err('env: must be an object');
  }
  if (spec.setup !== undefined) validateSetup(spec.setup, err);

  // Collect segment ids first so narration anchors can be cross-checked even
  // when some segments are otherwise malformed.
  const segIds = new Set();
  if (!Array.isArray(spec.segments) || spec.segments.length === 0) {
    err('segments: required non-empty array');
  } else {
    spec.segments.forEach((seg, i) => {
      if (isObject(seg) && isString(seg.id)) segIds.add(seg.id);
      validateSegment(seg, i, err);
    });
  }

  if (spec.narration !== undefined) validateNarration(spec.narration, segIds, err);
  if (spec.brand !== undefined) validateBrand(spec.brand, err);
  if (spec.audio !== undefined) validateAudio(spec.audio, err);
  if (spec.lint !== undefined) validateLint(spec.lint, err);
  if (spec.poster !== undefined && (!isNumber(spec.poster) || spec.poster < 0)) err('poster: must be a time in the film, in seconds');
  for (const k of ['mp4', 'animation']) if (spec[k] !== undefined && typeof spec[k] !== 'boolean') err(`${k}: must be a boolean`);
  if (spec.wordmark !== undefined && typeof spec.wordmark !== 'boolean') err('wordmark: must be a boolean');
  if (spec.captionMaxChars !== undefined && (!isNumber(spec.captionMaxChars) || spec.captionMaxChars < 20)) {
    err('captionMaxChars: must be a number >= 20');
  }
  // A cold open takes its picture from another segment.
  if (Array.isArray(spec.segments)) {
    spec.segments.forEach((seg, i) => {
      if (isObject(seg) && seg.type === 'coldopen' && isString(seg.from) && !segIds.has(seg.from)) {
        err(`segments[${i}].from: coldopen source ${JSON.stringify(seg.from)} is not a segment id`);
      }
    });
  }
  if (spec.cardBrand !== undefined) {
    const b = spec.cardBrand;
    if (!isObject(b) || !isString(b.name) || b.name.trim() === '') err('cardBrand.name: required non-empty string');
    else if (b.sub !== undefined && !isString(b.sub)) err('cardBrand.sub: must be a string');
  }

  return {ok: errors.length === 0, errors};
}

function validateSetup(setup, err) {
  if (!isObject(setup)) { err('setup: must be an object'); return; }
  if (setup.upstream !== undefined && !isString(setup.upstream)) err('setup.upstream: must be a string');
  if (setup.waitFor !== undefined && !isString(setup.waitFor)) err('setup.waitFor: must be a string URL');
  if (setup.agntConfig !== undefined && typeof setup.agntConfig !== 'boolean') err('setup.agntConfig: must be a boolean');
  if (setup.stopGraceMs !== undefined && (!isNumber(setup.stopGraceMs) || setup.stopGraceMs < 0)) err('setup.stopGraceMs: must be a non-negative number of ms');
  for (const k of Object.keys(READY_WAIT_DEFAULTS)) {
    if (setup[k] !== undefined && (!isNumber(setup[k]) || setup[k] <= 0)) err(`setup.${k}: must be a positive number of ms`);
  }
  if (setup.proxy !== undefined) {
    const p = setup.proxy;
    if (!isObject(p)) { err('setup.proxy: must be an object'); return; }
    if (!isString(p.id)) err('setup.proxy.id: required string');
    if (!isString(p.target)) err('setup.proxy.target: required string');
    if (!isNumber(p.port)) err('setup.proxy.port: required number');
    if (p.path !== undefined && !isString(p.path)) err('setup.proxy.path: must be a string (the project folder, from the demo\'s own)');
  }
}

function validateSegment(seg, i, err) {
  const at = `segments[${i}]`;
  if (!isObject(seg)) { err(`${at}: must be an object`); return; }
  if (!isString(seg.id) || seg.id.trim() === '') err(`${at}.id: required non-empty string`);
  if (!SEGMENT_TYPES.includes(seg.type)) {
    err(`${at} (${seg.id ?? '?'}): unknown segment type ${JSON.stringify(seg.type)} (expected ${SEGMENT_TYPES.join('/')})`);
    return; // without a known type the remaining per-type checks are meaningless
  }
  if (seg.type === 'card') validateCard(seg, at, err);
  else if (seg.type === 'cli') validateCli(seg, at, err);
  else if (seg.type === 'browser') validateBrowser(seg, at, err);
  else if (seg.type === 'coldopen') validateColdOpen(seg, at, err);
}

function validateColdOpen(seg, at, err) {
  if (!isString(seg.from)) err(`${at}.from: coldopen requires the id of the segment it shows`);
  if (seg.at !== undefined && !isNumber(seg.at) && !(isString(seg.at) && KEEP_ENDPOINT.test(seg.at))) {
    err(`${at}.at: must be seconds or start|end|mark:<name>[+|-<sec>]`);
  }
  if (seg.dur !== undefined && (!isNumber(seg.dur) || seg.dur < 0.8 || seg.dur > 5)) err(`${at}.dur: must be 0.8-5 seconds`);
  if (seg.text !== undefined && !isString(seg.text)) err(`${at}.text: must be a string`);
  if (seg.textAt !== undefined && !['top', 'middle', 'bottom'].includes(seg.textAt)) err(`${at}.textAt: must be top, middle or bottom`);
  if (seg.push !== undefined && (!isNumber(seg.push) || seg.push < 1 || seg.push > 1.4)) err(`${at}.push: must be 1-1.4`);
}

function validateAudio(a, err) {
  if (a === false) return;
  if (!isObject(a)) { err('audio: must be false or an object'); return; }
  for (const k of ['music', 'sfx']) if (a[k] !== undefined && typeof a[k] !== 'boolean') err(`audio.${k}: must be a boolean`);
  for (const k of ['musicLufs', 'duckDb', 'sfxGainDb']) if (a[k] !== undefined && !isNumber(a[k])) err(`audio.${k}: must be a number`);
}

function validateLint(l, err) {
  if (!isObject(l)) { err('lint: must be an object'); return; }
  if (l.strict !== undefined && typeof l.strict !== 'boolean') err('lint.strict: must be a boolean');
  for (const k of ['maxGap', 'cueLead', 'maxOutro', 'hookWindow', 'minFreeze']) {
    if (l[k] !== undefined && (!isNumber(l[k]) || l[k] < 0)) err(`lint.${k}: must be a non-negative number`);
  }
}

function validateCard(seg, at, err) {
  if (!isString(seg.title)) err(`${at}.title: card requires a string title`);
  if (!isString(seg.sub)) err(`${at}.sub: card requires a string sub`);
  if (seg.kicker !== undefined && !isString(seg.kicker)) err(`${at}.kicker: must be a string`);
  if (seg.dur !== undefined && (!isNumber(seg.dur) || seg.dur <= 0)) err(`${at}.dur: must be a positive number`);
  for (const k of ['animate', 'dissolve', 'drift', 'large']) if (seg[k] !== undefined && typeof seg[k] !== 'boolean') err(`${at}.${k}: must be a boolean`);
  for (const k of ['chip']) if (seg[k] !== undefined && !isString(seg[k])) err(`${at}.${k}: must be a string`);
}

function validateCli(seg, at, err) {
  if (!Array.isArray(seg.tape) || !seg.tape.every(isString)) {
    err(`${at}.tape: cli requires an array of VHS command strings`);
  }
  if (seg.settings !== undefined && !isObject(seg.settings)) err(`${at}.settings: must be an object`);
  if (seg.trimSeconds !== undefined && !isNumber(seg.trimSeconds)) err(`${at}.trimSeconds: must be a number`);
}

function validateBrowser(seg, at, err) {
  if (!isString(seg.script)) err(`${at}.script: browser requires a string script path`);
  if (seg.raw !== undefined && typeof seg.raw !== 'boolean') err(`${at}.raw: must be a boolean`);
  if (seg.contentFrame !== undefined) {
    if (!isString(seg.contentFrame) || seg.contentFrame.trim() === '') err(`${at}.contentFrame: must be "top" or an iframe name`);
    else if (seg.raw !== true) err(`${at}.contentFrame: needs "raw": true (agnt's proxy chrome fixes the content frame)`);
  }
  if (seg.args !== undefined && !isObject(seg.args)) err(`${at}.args: must be an object`);
  if (seg.trimSeconds !== undefined && !isNumber(seg.trimSeconds)) err(`${at}.trimSeconds: must be a number`);
  if (seg.keep !== undefined) validateKeep(seg.keep, at, err);
  if (seg.endAt !== undefined) {
    if (!isString(seg.endAt) || !/^mark:[A-Za-z0-9_:-]+([+-][\d.]+)?$/.test(seg.endAt)) err(`${at}.endAt: must be "mark:<name>[+|-<sec>]"`);
    if (seg.trimSeconds !== undefined) err(`${at}.endAt: use endAt or trimSeconds, not both`);
  }
}

function validateKeep(keep, at, err) {
  if (!Array.isArray(keep)) { err(`${at}.keep: must be an array of [from, to] ranges`); return; }
  keep.forEach((range, j) => {
    const rat = `${at}.keep[${j}]`;
    if (!Array.isArray(range) || range.length !== 2) {
      err(`${rat}: must be a [from, to] pair`);
      return;
    }
    range.forEach((tok, k) => {
      const which = k === 0 ? 'from' : 'to';
      if (!isString(tok) || !KEEP_ENDPOINT.test(tok)) {
        err(`${rat}.${which}: bad keep endpoint ${JSON.stringify(tok)} (expected start|end|mark:<name>[+|-<sec>])`);
      }
    });
  });
}

function validateMiniMax(m, at, err) {
  if (!isObject(m)) { err(`${at}: must be an object`); return; }
  for (const k of Object.keys(m)) {
    if (!['model', 'speed', 'vol', 'pitch', 'timbre', 'intensity', 'emotion'].includes(k)) err(`${at}.${k}: unknown setting`);
  }
  if (m.model !== undefined && !isString(m.model)) err(`${at}.model: must be a string`);
  if (m.emotion !== undefined && !isString(m.emotion)) err(`${at}.emotion: must be a string`);
  const range = (k, lo, hi) => {
    if (m[k] !== undefined && !(typeof m[k] === 'number' && m[k] >= lo && m[k] <= hi)) err(`${at}.${k}: must be a number from ${lo} to ${hi}`);
  };
  range('speed', 0.5, 2); range('vol', 0.1, 10); range('pitch', -12, 12); range('timbre', -100, 100); range('intensity', -100, 100);
}

function validateNarration(narration, segIds, err) {
  if (!isObject(narration)) { err('narration: must be an object'); return; }
  if (!isString(narration.voice)) err('narration.voice: required string');
  if (narration.rate !== undefined && !isString(narration.rate)) err('narration.rate: must be a string');
  if (narration.provider !== undefined && !['edge', 'minimax'].includes(narration.provider)) {
    err('narration.provider: must be edge or minimax');
  }
  if (narration.minimax !== undefined) {
    if (narration.provider !== 'minimax') err('narration.minimax: set narration.provider to "minimax" to use it');
    validateMiniMax(narration.minimax, 'narration.minimax', err);
  }
  if (narration.captionLayout !== undefined && !['bottom', 'lower-left', 'top', 'band'].includes(narration.captionLayout)) {
    err('narration.captionLayout: must be bottom, lower-left, top or band');
  }
  if (narration.captions !== undefined && !['burn', 'sidecar'].includes(narration.captions)) {
    err('narration.captions: must be burn or sidecar');
  }
  if (narration.optional !== undefined && typeof narration.optional !== 'boolean') {
    err('narration.optional: must be a boolean');
  }
  if (narration.segments !== undefined) {
    if (!Array.isArray(narration.segments)) { err('narration.segments: must be an array'); return; }
    narration.segments.forEach((n, i) => {
      const at = `narration.segments[${i}]`;
      if (!isObject(n)) { err(`${at}: must be an object`); return; }
      if (!isString(n.id)) err(`${at}.id: required string`);
      if (!isString(n.text) || n.text.trim() === '') err(`${at}.text: required non-empty string`);
      if (n.beat !== undefined && !isString(n.beat)) err(`${at}.beat: must be a mark name`);
      if (isString(n.text)) {
        for (const m of n.text.matchAll(/<#([^#>]*)#>/g)) {
          if (!/^\d+(\.\d+)?$/.test(m[1]) || !(+m[1] >= 0.01 && +m[1] <= 10)) err(`${at}.text: pause ${m[0]} must be <#seconds#> with 0.01–10 s`);
        }
      }
      if (n.minimax !== undefined) {
        if (narration.provider !== 'minimax') err(`${at}.minimax: set narration.provider to "minimax" to use it`);
        else validateMiniMax(n.minimax, `${at}.minimax`, err);
      }
      // No `at`: the line is anchored to the take that says it (d.say / tape Say).
      if (n.at === undefined) return;
      if (!isString(n.at)) { err(`${at}.at: must be an anchor string`); return; }
      const m = n.at.match(NARRATION_ANCHOR);
      if (!m) { err(`${at}.at: bad narration anchor ${JSON.stringify(n.at)} (expected <seg-id>[+<sec>|+end])`); return; }
      if (!segIds.has(m[1])) {
        err(`${at}.at: narration anchor ${JSON.stringify(m[1])} references a missing segment id`);
      }
    });
  }
}

function validateBrand(brand, err) {
  if (!isObject(brand)) { err('brand: must be an object'); return; }
  if (!isString(brand.image) || brand.image.trim() === '') err('brand.image: required non-empty string path');
  if (brand.position !== undefined && !BRAND_POSITIONS.includes(brand.position)) {
    err(`brand.position: invalid ${JSON.stringify(brand.position)} (use ${BRAND_POSITIONS.join(', ')})`);
  }
  if (brand.width !== undefined && (!isNumber(brand.width) || brand.width <= 0)) err('brand.width: must be a positive number');
  if (brand.opacity !== undefined && (!isNumber(brand.opacity) || brand.opacity < 0 || brand.opacity > 1)) {
    err('brand.opacity: must be a number in [0, 1]');
  }
}
