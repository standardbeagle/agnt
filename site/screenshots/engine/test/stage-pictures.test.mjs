// Before/after pictures and labels on pages the stage does not control:
//   - snapshots decode and diff in Node (lib/pngpix.mjs), with the same
//     threshold and sampling the in-page version used;
//   - d.wipe and d.compare work under a page CSP that forbids data: images
//     (agnt's design library sends img-src 'self'): the picture is painted
//     onto a canvas instead of loaded as an <img>;
//   - d.label lands on its element on a raw top-level page that scrolls, with
//     and without a camera move.
// First: every temp file this file makes goes in a sandbox removed at exit.
import './tmp.mjs';
import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import zlib from 'node:zlib';
import {decodePng, diffPixels, snapshotPixels} from '../lib/pngpix.mjs';
import {BrowserDriver, contentFrameFinder} from '../lib/browser.mjs';
import {installZoom, applyZoom} from '../lib/stage.mjs';
import {CHROMIUM_LAUNCH_OPTIONS} from '../lib/util.mjs';

// A minimal PNG encoder for the pure tests: every row with the given filter.
const crcTable = Array.from({length: 256}, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, body) => { const t = Buffer.from(type, 'latin1'), len = Buffer.alloc(4), c = Buffer.alloc(4); len.writeUInt32BE(body.length); c.writeUInt32BE(crc(Buffer.concat([t, body]))); return Buffer.concat([len, t, body, c]); };
function encodePng(w, h, rgba, {alpha = true, filter = 0} = {}) {
  const bpp = alpha ? 4 : 3, stride = w * bpp, raw = Buffer.alloc((stride + 1) * h);
  let prevRow = Buffer.alloc(stride);        // the previous row, unfiltered
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(stride);
    for (let x = 0; x < w; x++) for (let k = 0; k < bpp; k++) row[x * bpp + k] = rgba[(y * w + x) * 4 + k];
    raw[y * (stride + 1)] = filter;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? row[i - bpp] : 0, b = prevRow[i], c = i >= bpp ? prevRow[i - bpp] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter];
      raw[y * (stride + 1) + 1 + i] = (row[i] - pred) & 255;
    }
    prevRow = row;
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = alpha ? 6 : 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const pattern = (w, h) => { const d = Buffer.alloc(w * h * 4); for (let i = 0; i < w * h; i++) { d[i * 4] = (i * 37) & 255; d[i * 4 + 1] = (i * 11) & 255; d[i * 4 + 2] = (i * 101) & 255; d[i * 4 + 3] = 255; } return d; };

test('decodePng reads every filter type, RGB and RGBA', () => {
  const w = 9, h = 7, px = pattern(w, h);
  for (const alpha of [true, false]) {
    for (const filter of [0, 1, 2, 3, 4]) {
      const img = decodePng(encodePng(w, h, px, {alpha, filter}));
      assert.equal(img.width, w); assert.equal(img.height, h);
      assert.ok(img.data.equals(px), `filter ${filter}, ${alpha ? 'RGBA' : 'RGB'} round-trips`);
    }
  }
  assert.throws(() => decodePng(Buffer.from('not a png')), /not a PNG/);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 16; ihdr[9] = 6;
  assert.throws(() => decodePng(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IEND', Buffer.alloc(0))])), /bit depth 16/);
});

test('diffPixels: fraction inside the rect and the bbox of what changed', () => {
  const w = 64, h = 48, a = Buffer.alloc(w * h * 4, 255), b = Buffer.from(a);
  for (let y = 20; y < 28; y++) for (let x = 8; x < 24; x++) { const k = (y * w + x) * 4; b[k] = 0; b[k + 1] = 0; b[k + 2] = 0; }
  const A = {width: w, height: h, data: a}, B = {width: w, height: h, data: b};
  const all = diffPixels(A, B, null, w, h);
  assert.deepEqual(all.bbox, {x: 8, y: 20, width: 16, height: 8});
  assert.equal(diffPixels(A, B, {x: 8, y: 20, width: 16, height: 8}, w, h).fraction, 1);
  assert.equal(diffPixels(A, B, {x: 40, y: 0, width: 24, height: 48}, w, h).fraction, 0);
  assert.equal(diffPixels(A, A, null, w, h).bbox, null);
  // A change at or below the threshold (|dR|+|dG|+|dB| <= 60) is not one.
  const c = Buffer.from(a); for (let i = 0; i < c.length; i += 4) { c[i] = 235; c[i + 1] = 235; c[i + 2] = 235; }
  assert.equal(diffPixels(A, {width: w, height: h, data: c}, null, w, h).bbox, null);
  // Device px vs viewport px: a 2x screenshot maps back to viewport px.
  const a2 = Buffer.alloc(w * 2 * h * 2 * 4, 255), b2 = Buffer.from(a2);
  for (let y = 40; y < 56; y++) for (let x = 16; x < 48; x++) b2.fill(0, (y * w * 2 + x) * 4, (y * w * 2 + x) * 4 + 3);
  assert.deepEqual(diffPixels({width: w * 2, height: h * 2, data: a2}, {width: w * 2, height: h * 2, data: b2}, null, w, h).bbox, {x: 8, y: 20, width: 16, height: 8});
  assert.throws(() => diffPixels(A, {width: 1, height: 1, data: Buffer.alloc(4)}, null, w, h), /sizes differ/);
  assert.throws(() => snapshotPixels('data:image/jpeg;base64,AAAA'), /PNG data URL/);
});

// ---- real Chromium -------------------------------------------------------
let chromium = null;
try { ({chromium} = await import('playwright')); } catch { /* skipped below */ }
const haveBrowser = !!chromium && fs.existsSync(chromium.executablePath());
const skip = (!chromium && 'playwright is not installed') || (!haveBrowser && 'playwright\'s Chromium is not downloaded');
const Z = 1.5;
const VIEW = {width: 1920, height: 980};
// The design library's policy: no data: images, no inline script.
const CSP = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'";

let browser, servers = [];
const serve = (html, headers = {}) => new Promise((r) => {
  const s = http.createServer((q, res) => { res.setHeader('content-type', 'text/html'); for (const [k, v] of Object.entries(headers)) res.setHeader(k, v); res.end(html); })
    .listen(0, '127.0.0.1', () => { servers.push(s); r(`http://127.0.0.1:${s.address().port}/`); });
});
before(async () => { if (haveBrowser) browser = await chromium.launch(CHROMIUM_LAUNCH_OPTIONS); });
after(async () => { await browser?.close(); for (const s of servers) s.close(); });

const topPage = async (url, frameName = 'top') => {
  const ctx = await browser.newContext({viewport: VIEW});
  await ctx.addInitScript(installZoom, Z);
  const pg = await ctx.newPage();
  await pg.goto(url, {waitUntil: 'load'});
  await pg.evaluate(applyZoom, Z);
  const d = new BrowserDriver(pg, contentFrameFinder(pg, frameName), () => {}, {}, {uiZoom: Z, frameName});
  await d.stage();
  return {ctx, pg, d};
};
const BTN = `<button id="b" style="position:absolute;left:300px;top:200px;width:200px;height:60px;background:#fff;border:2px solid #333">Export</button>`;

test('d.wipe and d.compare under a CSP that forbids data: images', {skip}, async () => {
  const {ctx, pg, d} = await topPage(await serve(`<body style="margin:0;background:#fff">${BTN}</body>`, {'content-security-policy': CSP}));
  // The page really refuses a data: image (the old in-page path failed here).
  const loads = await pg.evaluate(() => new Promise((res) => { const i = new Image(); i.onload = () => res(true); i.onerror = () => res(false); i.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'; }));
  assert.equal(loads, false, 'the CSP blocks data: images');
  const before = await d.snapshot();
  assert.match(before, /^data:image\/png;base64,/);
  await pg.evaluate(() => { document.getElementById('b').style.background = '#1d4ed8'; });
  const after = await d.snapshot();
  const {bbox} = await d.diff(before, after);
  const b = await d.box('#b');
  assert.ok(bbox && Math.abs(bbox.x - b.x) <= 8 && Math.abs(bbox.y - b.y) <= 8, `the diff finds the button (${JSON.stringify(bbox)} vs ${JSON.stringify(b)})`);
  // The wipe asserts a real change under the divider, then draws BEFORE.
  await d.wipe(before, {ms: 200, to: 0.5, subject: '#b'});
  const shown = await pg.evaluate(() => {
    const w = document.getElementById('__agnt_stage_compare');
    const pic = w?.querySelector('.w-img');
    if (!pic || pic.tagName !== 'CANVAS') return {tag: pic?.tagName};
    // Sample the BEFORE picture where the button was: still white.
    const g = pic.getContext('2d');
    const k = pic.width / innerWidth;
    const [r, gg, bb] = g.getImageData(Math.round(400 * 1.5 * k), Math.round(230 * 1.5 * k), 1, 1).data;
    return {tag: pic.tagName, px: [r, gg, bb]};
  });
  assert.equal(shown.tag, 'CANVAS', 'BEFORE is painted on a canvas, not loaded as an image');
  assert.ok(shown.px.every((v) => v > 200), `BEFORE shows the white button (${shown.px})`);
  await d.wipe(null, {ms: 200});
  assert.equal(await pg.evaluate(() => !!document.getElementById('__agnt_stage_compare')), false, 'the finished wipe clears');
  await d.compare(before, after, {subject: '#b'});
  assert.deepEqual(await pg.evaluate(() => [...document.querySelectorAll('#__agnt_stage_compare canvas')].length), 2, 'both tiles painted');
  await d.uncompare();
  await ctx.close();
});

test('d.wipe still uses an <img> where data: images load', {skip}, async () => {
  const {ctx, pg, d} = await topPage(await serve(`<body style="margin:0;background:#fff">${BTN}</body>`));
  const before = await d.snapshot();
  await pg.evaluate(() => { document.getElementById('b').style.background = '#1d4ed8'; });
  await d.wipe(before, {ms: 200, to: 0.5, subject: '#b'});
  assert.equal(await pg.evaluate(() => document.querySelector('#__agnt_stage_compare .w-img')?.tagName), 'IMG');
  await d.wipe(null, {ms: 200});
  await ctx.close();
});

test('d.label lands on its element on a scrolled raw page, with and without a camera move', {skip}, async () => {
  const {ctx, pg, d} = await topPage(await serve(`<body style="margin:0;height:4000px"><button id="t" style="position:absolute;left:400px;top:1500px;width:180px;height:50px">t</button></body>`));
  await pg.evaluate(() => document.getElementById('t').scrollIntoView({block: 'center'}));
  const labelBox = () => pg.evaluate(() => {
    const boxes = document.querySelectorAll('#__agnt_stage_labels > div');
    const r = boxes[boxes.length - 1].getBoundingClientRect();
    return {cx: r.left + r.width / 2, cy: r.top + r.height / 2};
  });
  const elBox = async () => { const b = await pg.locator('#t').boundingBox(); return {cx: b.x + b.width / 2, cy: b.y + b.height / 2}; };
  const near = (a, b, what) => assert.ok(Math.abs(a.cx - b.cx) <= 6 && Math.abs(a.cy - b.cy) <= 6, `${what}: label at ${JSON.stringify(a)}, element at ${JSON.stringify(b)}`);
  await d.label('#t', 'here', {tone: 'good'});
  await pg.waitForTimeout(400);
  near(await labelBox(), await elBox(), 'scrolled, no camera');
  await d.focus('#t', {scale: 1.6, ms: 0});
  await pg.waitForTimeout(50);
  await d.label('#t', 'zoomed', {tone: 'info', only: true});
  await pg.waitForTimeout(400);
  near(await labelBox(), await elBox(), 'scrolled, camera at 1.6');
  near(await elBox(), {cx: d.viewport.width / 2, cy: d.viewport.height / 2}, 'the camera centres the element on a scrolled page');
  await d.unfocus({ms: 0});
  await pg.waitForTimeout(50);
  near(await labelBox(), await elBox(), 'the label follows the element back out');
  // A move the script did not wait for: the label waits, then lands right.
  await d.focus('#t', {scale: 1.4, ms: 400, wait: false});
  await d.label('#t', 'mid-move', {tone: 'bad', only: true});
  await pg.waitForTimeout(400);
  near(await labelBox(), await elBox(), 'labelled during a camera move');
  // A slow drift is not waited out: the label opens at once and rides along.
  await d.push('#t', {scale: 1.8, ms: 4000});
  const t0 = Date.now();
  await d.label('#t', 'mid-drift', {tone: 'bad', only: true});
  assert.ok(Date.now() - t0 < 2000, 'a label in a slow drift does not wait for its end');
  near(await labelBox(), await elBox(), 'labelled during a slow drift');
  await ctx.close();
});

test('d.label type is one size on the frame at any zoom, and its tag stays in the pane', {skip}, async () => {
  const {ctx, pg, d} = await topPage(await serve(`<body style="margin:0;height:900px"><button id="t" style="position:absolute;left:400px;top:300px;width:180px;height:50px">t</button><button id="r" style="position:absolute;right:4px;top:500px;width:60px;height:40px">r</button></body>`));
  const tag = () => pg.evaluate(() => {
    const t = [...document.querySelectorAll('#__agnt_stage_labels .agnt-tag')].pop(), b = t.getBoundingClientRect();
    return {h: b.height, left: b.left, right: b.right, w: innerWidth, text: t.textContent};
  });
  await d.label('#t', 'covered', {only: true});
  await pg.waitForTimeout(500);
  const plain = await tag();
  await d.focus('#t', {scale: 1.6, ms: 0});
  await d.label('#t', 'covered', {only: true});
  await pg.waitForTimeout(500);
  assert.ok(Math.abs((await tag()).h - plain.h) <= 2, `zoomed ${(await tag()).h}, plain ${plain.h}`);
  await d.unfocus({ms: 0});
  await d.label('#r', 'a longer line about this button · and its detail', {side: 'bottom', only: true});
  await pg.waitForTimeout(500);
  const t = await tag();
  assert.ok(t.left >= 0 && t.right <= t.w, `tag ${t.left}..${t.right} of ${t.w}`);
  assert.equal(t.text, 'a longer line about this buttonand its detail', 'the detail is its own line');
  await pg.evaluate(() => { const b = document.createElement('p'); b.id = 'below'; b.style.cssText = 'position:absolute;top:1400px;left:20px'; b.textContent = 'below'; document.body.appendChild(b); });
  await assert.rejects(d.label('#below', 'nobody can see this', {only: true}), /label "nobody can see this" on #below is 0% in view/);
  await ctx.close();
});

test('d.label takes a preferred side; a lane log can keep older steps bright', {skip}, async () => {
  const {ctx, pg, d} = await topPage(await serve(`<body style="margin:0;height:900px"><button id="t" style="position:absolute;left:400px;top:300px;width:180px;height:50px">t</button></body>`));
  const side = () => pg.evaluate(() => {
    const boxes = document.querySelectorAll('#__agnt_stage_labels > div'), box = boxes[boxes.length - 1];
    const b = box.getBoundingClientRect(), t = box.querySelector('.agnt-tag').getBoundingClientRect();
    return t.left >= b.right ? 'right' : t.top >= b.bottom ? 'bottom' : t.bottom <= b.top ? 'top' : 'left';
  });
  for (const want of ['right', 'bottom', 'top', 'left']) {
    await d.label('#t', 'x', {side: want, only: true});
    await pg.waitForTimeout(400);
    assert.equal(await side(), want);
  }
  // No side has room for the tag: it slides over the element, whole.
  await pg.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div id="wide" style="position:absolute;left:150px;top:4px;width:calc(100vw - 300px);height:calc(100vh - 8px)"></div>'));
  await d.label('#wide', 'visible in the picture · no cause', {only: true});
  await pg.waitForTimeout(400);
  assert.ok(await pg.evaluate(() => { const r = document.querySelector('.agnt-tag').getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }), 'the tag is cut by the frame');
  const lines = [{t: 'call', s: 'one'}, {t: 'call', s: 'two'}];
  const dimmed = () => pg.evaluate(() => [...document.querySelectorAll('#__agnt_stage_hud div')].filter((e) => e.style.opacity === '0.82').length);
  await d.hud(lines, {pos: 'lane'});
  assert.equal(await dimmed(), 1);
  // Earlier steps: the last two calls, each under the sign of how it ended.
  await d.hud([{t: 'call', s: 'zero'}, {t: 'call', s: 'one'}, {t: 'err', s: 'broke'}, {t: 'call', s: 'two'}, {t: 'ok', s: 'fine'}, {t: 'call', s: 'three'}, {t: 'out', s: 'now'}], {pos: 'lane'});
  assert.deepEqual(await pg.evaluate(() => [...document.getElementById('__agnt_stage_hud').lastChild.children].map((e) => e.textContent.trim().replace(/\u00a0/g, ' '))),
    ['✗ one', '✓ two', '› three', 'now']);
  // An empty pair of brackets is never split over two lines.
  await d.hud([{t: 'call', s: 'proxy exec auditAccessibility()'}, {t: 'call', s: 'measure_the_whole_page()'}], {pos: 'lane'});
  assert.equal(await pg.evaluate(() => { const b = document.getElementById('__agnt_stage_hud').lastChild; return b.scrollWidth <= b.clientWidth + 1 && ![...b.lastChild.childNodes].some((n) => /\($/.test(n.data || '')); }), true);
  // A step that is one long word keeps its mark on the same line.
  await d.hud([{t: 'call', s: 'one'}, {t: 'call', s: 'diagnoseTheWholeLayout()'}], {pos: 'lane'});
  assert.equal(await pg.evaluate(() => {
    const row = document.getElementById('__agnt_stage_hud').lastChild.lastChild, r = document.createRange();
    const topOf = (n) => { r.setStart(row.firstChild, n); r.setEnd(row.firstChild, n + 1); return Math.round(r.getBoundingClientRect().top); };
    return topOf(0) === topOf(2);
  }), true, 'the mark is alone on its line');
  // A long call steps its type down rather than touch the lane's edge, and a
  // hyphenated name is never split.
  await d.lane(620, {ms: 0});
  await d.hud([{t: 'call', s: 'one'}, {t: 'call', s: 'diagnoseLayoutIssues()'}, {t: 'out', s: 'the tile keeps its own z-index 20 there'}], {pos: 'lane'});
  assert.deepEqual(await pg.evaluate(() => {
    const body = document.getElementById('__agnt_stage_hud').lastChild, r = document.createRange();
    r.selectNodeContents(body.children[1]);
    const n = body.lastChild.lastChild, i = n.data.indexOf('z-');
    const y = (k) => { r.setStart(n, k); r.setEnd(n, k + 1); return Math.round(r.getBoundingClientRect().top); };
    const clear = (r.selectNodeContents(body.children[1]), body.getBoundingClientRect().right - r.getBoundingClientRect().right);
    return [clear >= 10, y(i) === y(i + 4)];
  }), [true, true]);
  // A title too long for the bar is set smaller, not cut.
  const bar = async (title) => {
    await d.hud([{t: 'call', s: 'one'}], {pos: 'lane', title});
    return pg.evaluate(() => { const t = document.getElementById('__agnt_stage_hud').firstChild.lastChild; return [t.scrollWidth <= t.clientWidth, t.style.fontSize !== '']; });
  };
  assert.deepEqual(await bar('Claude · via agnt'), [true, false]);
  assert.deepEqual(await bar('the same page · four other ways in · no'), [true, true]);
  // Large type closes up column spaces and keeps an aside's bracket with its word.
  await d.hud([{t: 'call', s: 'check'}, {t: 'ok', s: '  0 findings  (was 14)'}], {pos: 'lane'});
  assert.deepEqual(await pg.evaluate(() => { const row = document.getElementById('__agnt_stage_hud').lastChild.lastChild; return [row.textContent.replace(/\u00a0/g, ' '), row.querySelectorAll('wbr').length]; }), ['✓ 0 findings (was 14)', 0]);
  // A selector's or path's first mark never ends a line, nor does the dot of a file's ending.
  await d.hud([{t: 'call', s: 'check'}, {t: 'out', s: 'covered by .map-vignette in /srv/styles.css and page.e2e.mjs'}], {pos: 'lane'});
  assert.deepEqual(await pg.evaluate(() => [...document.getElementById('__agnt_stage_hud').lastChild.lastChild.querySelectorAll('wbr')].map((w) => w.previousSibling.textContent.split(/\s/).pop())), ['/srv/', 'page.']);
  await d.hud(lines, {dim: false});
  assert.equal(await dimmed(), 0);
  await ctx.close();
});

test("a lane centres agnt's failure bar on the app", {skip}, async () => {
  const {ctx, pg, d} = await topPage(await serve('<body style="margin:0"><iframe name="__devtool_content_frame" style="border:0;width:100%;height:100vh"></iframe><div id="__devtool-chaos-hud" data-slot="bottom-center" style="position:fixed;left:50%;translate:-50% 0;bottom:10px;width:640px;height:30px"></div><div id="__devtool-agentloop" style="position:fixed;right:16px;bottom:16px;width:380px;height:200px"></div></body>'), '__devtool_content_frame');
  const off = (pane) => pg.evaluate((left) => {
    const b = document.getElementById('__devtool-chaos-hud').getBoundingClientRect();
    return Math.abs((b.left + b.right) / 2 - (left + innerWidth) / 2) < 2;
  }, pane);
  assert.equal(await off(0), true, 'premise: centred on the window');
  await d.lane(620, {ms: 0, fit: 'scale'});
  const lane = await pg.evaluate(() => document.querySelector('iframe').getBoundingClientRect().left);
  assert.ok(lane > 100, 'premise: the lane is open');
  assert.equal(await off(lane), true);
  await pg.evaluate(() => { const st = document.getElementById('__devtool-chaos-hud').style; st.left = '20px'; st.translate = ''; });
  assert.equal(await off(lane), true, 'also where agnt makes room for its cards');
  const over = await pg.evaluate(() => {
    const [b, c] = ['__devtool-chaos-hud', '__devtool-agentloop'].map((id) => document.getElementById(id).getBoundingClientRect());
    return {overlap: b.top < c.bottom, left: b.left};
  });
  assert.equal(over.overlap, false, 'the cards sit above the bar');
  assert.ok(over.left >= lane, 'the bar stays off the lane');
  await pg.evaluate(() => { const st = document.getElementById('__devtool-chaos-hud').style; st.left = '50%'; st.translate = '-50% 0'; });
  await d.lane(0, {ms: 0});
  assert.equal(await off(0), true, 'back when the lane closes');
  await ctx.close();
});

// A plate is never on screen without its words, and a stamp stays inside the
// app pane beside an open lane, corner marks included.
test('labels and stamps land whole and inside the pane', {skip}, async () => {
  const {ctx, pg, d} = await topPage(await serve('<body style="margin:0;background:#fff"><button id="b" style="position:absolute;left:700px;top:300px;padding:20px 60px">Pay</button></body>'));
  await d.label('#b', 'covered', {only: true});
  const clipped = () => pg.evaluate(() => document.getAnimations().flatMap((a) => a.effect.getKeyframes()).filter((k) => k.clipPath && k.clipPath !== 'none').length);
  assert.equal(await clipped(), 0, 'a label is revealed by a clip, so its plate shows before its words');
  await d.clearLabels();
  await d.lane(740, {ms: 0});
  await d.badge('0 problems on every page', 'the same check, after the fix, on the same live data', {tone: 'good', mode: 'stamp', holdMs: 5000});
  assert.equal(await clipped(), 0, 'the stamp is revealed by a clip');
  await pg.evaluate(() => Promise.all(document.getElementById('__agnt_stage_badge').getAnimations({subtree: true}).map((a) => a.finished)));
  const at = await pg.evaluate(() => {
    const all = [...document.getElementById('__agnt_stage_badge').querySelectorAll('*')].map((e) => e.getBoundingClientRect()).filter((r) => r.width);
    return {left: Math.min(...all.map((r) => r.left)), right: Math.max(...all.map((r) => r.right)), w: innerWidth};
  });
  assert.ok(at.left >= 740 + 24 && at.right <= at.w - 24, `stamp ${at.left}..${at.right} in 740..${at.w}`);
  await ctx.close();
});
