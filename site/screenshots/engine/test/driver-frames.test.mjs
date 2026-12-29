// The browser driver against real Chromium, at the 1080p stage's uiZoom 1.5:
//   - d.lane(0) takes the lane log and the lane terminal down with the lane;
//   - a raw page that is not in an iframe ("contentFrame": "top") and one
//     whose app iframe has its own name are driven like agnt's content frame;
//   - d.boxOf returns frame px for a Locator from any frame, so a click at
//     its centre lands on the element (Playwright's own child-frame boxes
//     miss the zoom);
//   - waits in a cross-origin off-screen frame fire (Chromium stops
//     animation frames there, so Playwright's default polling never does).
// First: every temp file this file makes goes in a sandbox removed at exit.
import './tmp.mjs';
import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import {BrowserDriver, contentFrameFinder, waitInFrame, FRAME_POLL_MS} from '../lib/browser.mjs';
import {cardMotionHTML} from '../lib/cards.mjs';
import {installZoom, applyZoom} from '../lib/stage.mjs';
import {CHROMIUM_LAUNCH_OPTIONS} from '../lib/util.mjs';

// The playwright package alone is not enough: CI installs it with
// PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1, so the browser binary must exist too.
let chromium = null;
try { ({chromium} = await import('playwright')); } catch { /* skipped below */ }
const haveBrowser = !!chromium && fs.existsSync(chromium.executablePath());
const skip = (!chromium && 'playwright is not installed') || (!haveBrowser && 'playwright\'s Chromium is not downloaded');
const Z = 1.5;
const VIEW = {width: 1920, height: 980};

let browser, servers = [];
const serve = (html) => new Promise((r) => {
  const s = http.createServer((q, res) => { res.setHeader('content-type', 'text/html'); res.end(typeof html === 'function' ? html(q) : html); })
    .listen(0, '127.0.0.1', () => { servers.push(s); r(`http://127.0.0.1:${s.address().port}`); });
});
// Every clickable element counts its clicks and records mouse down/up.
const COUNTER = `<script>addEventListener('click', (e) => { e.target.dataset.hits = String(+(e.target.dataset.hits || 0) + 1); }, true);
addEventListener('mousedown', (e) => { window.down = e.target.id; }, true); addEventListener('mouseup', (e) => { window.up = e.target.id; }, true);</script>`;
const BTN = (id, l, t) => `<button id="${id}" style="position:absolute;left:${l}px;top:${t}px;width:160px;height:48px">${id}</button>`;

before(async () => { if (haveBrowser) browser = await chromium.launch(CHROMIUM_LAUNCH_OPTIONS); });
after(async () => { await browser?.close(); for (const s of servers) s.close(); });

// A page at uiZoom (as recordBrowser sets it up) and a driver on it.
const stagePage = async (url, frameName = '__devtool_content_frame') => {
  const ctx = await browser.newContext({viewport: VIEW});
  await ctx.addInitScript(installZoom, Z);
  const pg = await ctx.newPage();
  await pg.goto(url, {waitUntil: 'load'});
  await pg.evaluate(applyZoom, Z);
  const d = new BrowserDriver(pg, contentFrameFinder(pg, frameName), () => {}, {}, {uiZoom: Z, frameName});
  await d.stage();
  return {ctx, pg, d};
};
const hits = (frame, sel) => frame.locator(sel).evaluate((e) => +(e.dataset.hits || 0));

test('a closing card sets a long result smaller, so its words stay inside the plate', {skip}, async () => {
  const pg = await browser.newPage({viewport: {width: 1920, height: 1080}});
  const measure = async (chip) => {
    await pg.setContent(cardMotionHTML({title: 't', dur: 3, chip}, {width: 1920, height: 1080, band: 100}, undefined, {fromImg: 'data:image/gif;base64,R0lGODlhAQABAAAAACw='}));
    await pg.evaluate(() => document.fonts.ready.then(() => window.__go()));
    return pg.evaluate(() => {
      const c = document.querySelector('.chip'), words = document.createRange();
      words.selectNodeContents(c);
      return {px: parseFloat(getComputedStyle(c).fontSize), room: c.getBoundingClientRect().right - words.getBoundingClientRect().right};
    });
  };
  const short = await measure('Motion · F → A'), long = await measure('On a 500 · LIVE → RECONNECTING NOW');
  assert.equal(short.px, 50, 'a short result keeps its size');
  assert.ok(long.px < 34, `the long one is set smaller than its length alone asks, got ${long.px}`);
  assert.ok(long.room >= 20, `and ends ${Math.round(long.room)} px before the plate's edge`);
  await pg.close();
});

test('a lane that covers the page moves agnt\'s button off it, and closing puts the button back', {skip}, async () => {
  const {ctx, pg, d} = await stagePage(await serve('<body style="margin:0"><iframe name="__devtool_content_frame" srcdoc="<p>app</p>" style="position:fixed;inset:0;width:100%;height:100%;border:0"></iframe><i id="bug" style="position:fixed;bottom:20px;left:20px;width:40px;height:40px"></i></body>'));
  await pg.evaluate(() => {
    const bug = document.getElementById('bug'), state = {bug, position: {x: 20, y: 20}};
    window.__devtool_indicator = {state, setHome: (x, y, minX) => { state.position = {x, y}; state.minX = minX; bug.style.left = x + 'px'; }};
  });
  const at = () => pg.evaluate(() => { const {position, minX} = window.__devtool_indicator.state; return {x: position.x, minX}; });
  await d.lane(720, {reflow: false, ms: 0});
  const open = await at();
  assert.ok(open.x > 720 / Z && open.minX >= 720 / Z, `the button clears the 720 px lane, got ${JSON.stringify(open)}`);
  await d.lane(0, {reflow: false, ms: 0});
  assert.equal((await at()).x, 20, 'back where it was');
  await d.lane(720, {reflow: false, ms: 0, side: 'right'});
  assert.equal((await at()).x, 20, 'a right lane is nowhere near it');
  await ctx.close();
});

test('d.lane(0) removes the lane log and the lane terminal; other HUDs stay', {skip}, async () => {
  const app = await serve(`<body>${COUNTER}${BTN('b', 300, 200)}</body>`);
  const {ctx, pg, d} = await stagePage(await serve(`<body style="margin:0"><iframe name="__devtool_content_frame" src="${app}/" style="position:fixed;inset:0;width:100%;height:100%;border:0"></iframe></body>`));
  const present = (id) => pg.evaluate((i) => !!document.getElementById(i), id);
  await d.lane(640, {ms: 0});
  // The open lane has its own panel before anything is written in it.
  assert.equal(await pg.evaluate(() => Math.round(document.getElementById('__agnt_stage_lane').getBoundingClientRect().width)), 640);
  await d.hud([{t: 'call', s: 'proxy exec'}, {t: 'ok', s: 'done'}], {pos: 'lane', title: 'Claude · via agnt'});
  // A bad score goes quiet when the source is edited, not before.
  const tone = () => pg.evaluate(() => document.getElementById('__agnt_stage_pill').dataset.tone);
  await pg.evaluate(() => window.__agntStage.pill('Accessibility 16/100', 'bad'));
  await d.hud([{t: 'call', s: 'proxy exec'}, {t: 'ok', s: 'done'}, {t: 'err', s: 'grade F'}]);
  assert.equal(await tone(), 'bad');
  await d.hud([{t: 'call', s: 'proxy exec'}, {t: 'ok', s: 'done'}, {t: 'call', s: 'Edit index.html'}]);
  assert.equal(await tone(), 'stale');
  // A counted score never shows its final number in the old tone.
  const early = await pg.evaluate(() => new Promise((res) => {
    window.__agntStage.pill('Design {n}/100', 'bad', {to: 79});
    window.__agntStage.pill('Design {n}/100', 'good', {from: 79, to: 100, ms: 600});
    const seen = [], look = () => {
      const el = document.getElementById('__agnt_stage_pill');
      if (/100\/100/.test(el.textContent)) seen.push(el.dataset.tone);
      if (seen.length < 5) requestAnimationFrame(look); else res(seen);
    };
    look();
  }));
  assert.deepEqual([...new Set(early)], ['good']);
  await d.term('agnt monitor');
  assert.ok(await present('__agnt_stage_hud'));
  assert.ok(await present('__agnt_stage_term'));
  await d.lane(0, {ms: 0});
  await d.sleep(400);
  assert.equal(await present('__agnt_stage_hud'), false, 'lane log left drawn over the app');
  assert.equal(await present('__agnt_stage_term'), false, 'lane terminal left drawn over the app');
  assert.equal(await present('__agnt_stage_lane'), false, 'lane panel left drawn over the app');
  // A HUD elsewhere is not the lane's.
  await d.hud([{t: 'note', s: 'corner'}], {pos: 'bottom-left'});
  await d.lane(500, {ms: 0});
  await d.lane(0, {ms: 0});
  await d.sleep(400);
  assert.ok(await present('__agnt_stage_hud'), 'a bottom-left HUD survives the lane closing');
  // unhud() then hud() at once: the new HUD is not removed by the old fade-out.
  await d.unhud();
  await d.hud([{t: 'note', s: 'again'}], {pos: 'bottom-left'});
  await d.sleep(450);
  assert.ok(await present('__agnt_stage_hud'), 'a HUD shown right after unhud() survives its fade-out');
  await ctx.close();
});

test('a full lane log drops whole rows: no row is ever sliced under the title bar', {skip}, async () => {
  const app = await serve('<body></body>');
  const {ctx, pg, d} = await stagePage(await serve(`<body style="margin:0"><iframe name="__devtool_content_frame" src="${app}/" style="position:fixed;inset:0;width:100%;height:100%;border:0"></iframe></body>`));
  await d.lane(640, {ms: 0});
  const lines = [];
  for (let i = 0; i < 40; i++) lines.push({t: 'note', s: ''}, {t: i % 3 ? 'out' : 'call', s: `step ${i} with enough words to wrap across the lane at least once`});
  await d.hud(lines, {pos: 'lane', title: 'Claude · via agnt'});
  const r = await pg.evaluate(() => {
    const body = document.getElementById('__agnt_stage_hud').lastChild;
    const b = body.getBoundingClientRect(), pad = parseFloat(getComputedStyle(body).paddingTop);
    const rows = [...body.children].map((c) => c.getBoundingClientRect());
    return {scroll: body.scrollTop, top: b.top + pad, bottom: b.bottom, first: rows[0].top, last: rows[rows.length - 1].bottom,
      text: body.lastElementChild.textContent, n: rows.length};
  });
  assert.equal(r.scroll, 0, 'the lane log is not scrolled');
  assert.ok(r.first >= r.top - 0.5, `the first row starts inside the body (${r.first} < ${r.top})`);
  assert.ok(r.last <= r.bottom + 0.5, `the last row ends inside the body (${r.last} > ${r.bottom})`);
  assert.match(r.text, /step 39/, 'the newest line shows');
  assert.ok(r.n < lines.length, 'older rows were dropped');
  await ctx.close();
});

test('contentFrame "top": a raw page that is not in an iframe', {skip}, async () => {
  const url = await serve(`<body style="margin:0">${COUNTER}${BTN('t', 100, 300)}${BTN('u', 600, 300)}</body>`);
  const {ctx, pg, d} = await stagePage(url, 'top');
  assert.equal(d.cf(), pg.mainFrame());
  // Frame px: CSS (100,300) under zoom 1.5.
  const b = await d.boxOf('#t');
  assert.deepEqual([b.x, b.y, b.width, b.height], [150, 450, 240, 72]);
  await d.click('#t', {sfx: false, after: 50});
  assert.equal(await hits(pg.mainFrame(), '#t'), 1, 'd.click lands on a top-page target');
  // A drag between two targets, through boxOf.
  await d.drag(['#t', pg.locator('#u')], {ms: 100});
  assert.deepEqual(await pg.evaluate(() => [window.down, window.up]), ['t', 'u']);
  // No iframe to narrow: the lane covers its side, and closing it is clean.
  await d.lane(500, {ms: 0, fit: 'scale'});
  assert.equal(d.laneState.mode, 'cover');
  assert.deepEqual(d.pane(), {x: 500, y: 0, width: VIEW.width - 500, height: VIEW.height});
  await d.lane(0, {ms: 0});
  assert.equal(d.laneState.w, 0);
  await d.label('#t', 'here', {tone: 'good'});
  await d.focus('#t', {scale: 1.4, ms: 0});
  await d.unfocus({ms: 0});
  await ctx.close();
});

test('contentFrame "<name>": an app iframe with its own name, lane reflows it', {skip}, async () => {
  const app = await serve(`<body style="margin:0">${COUNTER}${BTN('b', 300, 200)}</body>`);
  const {ctx, pg, d} = await stagePage(await serve(`<body style="margin:0"><iframe id="side" name="other" src="about:blank"></iframe><iframe name="app" src="${app}/" style="position:fixed;inset:0;width:100%;height:100%;border:0"></iframe></body>`), 'app');
  await d.click('#b', {sfx: false, after: 50});
  assert.equal(await hits(d.cf(), '#b'), 1, 'd.click lands in the named frame');
  await d.lane(600, {ms: 0});
  assert.equal(await pg.locator('iframe[name="app"]').evaluate((f) => f.style.left), `${600 / Z}px`, 'the named iframe is the one narrowed');
  assert.equal(await pg.locator('iframe[name="other"]').evaluate((f) => f.style.left), '', 'another iframe is left alone');
  await d.lane(0, {ms: 0});
  await ctx.close();
});

test('the default content frame missing names the fix', {skip}, async () => {
  const {ctx, d} = await stagePage(await serve('<body>no iframe</body>'));
  assert.throws(() => d.cf(), /contentFrame": "top"/);
  await ctx.close();
});

test('d.boxOf: frame px for Locators from the top page, the content frame and a side frame', {skip}, async () => {
  const app = await serve(`<body style="margin:0">${COUNTER}${BTN('b', 100, 100)}</body>`);
  const side = await serve(`<body style="margin:0">${COUNTER}${BTN('s', 40, 60)}</body>`);
  const {ctx, pg, d} = await stagePage(await serve(`<body style="margin:0">${COUNTER}${BTN('top', 20, 600)}
    <iframe name="__devtool_content_frame" src="${app}/" style="position:fixed;left:0;top:0;width:600px;height:400px;border:0"></iframe>
    <iframe name="side" src="${side}/" style="position:fixed;left:700px;top:0;width:500px;height:400px;border:0"></iframe></body>`));
  const sideFrame = pg.frames().find((f) => f.name() === 'side');
  // Playwright's own box in a child frame misses the zoom (the bug probes hit).
  const raw = await sideFrame.locator('#s').boundingBox();
  assert.equal(raw.x, 740, 'Playwright reports the child-frame box without the parent zoom');
  const cases = [
    [pg.mainFrame(), pg.locator('#top'), '#top', [30, 900]],
    [d.cf(), d.cf().locator('#b'), '#b', [150, 150]],
    [sideFrame, sideFrame.locator('#s'), '#s', [1110, 90]],
  ];
  for (const [fr, loc, sel, [x, y]] of cases) {
    const b = await d.boxOf(loc);
    assert.deepEqual([Math.round(b.x), Math.round(b.y)], [x, y], `${sel} box in frame px`);
    await pg.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    assert.equal(await hits(fr, sel), 1, `a raw mouse click at d.boxOf(${sel})'s centre lands`);
  }
  // Every coordinate-taking call goes through boxOf.
  await d.moveTo(sideFrame.locator('#s'), {ms: 50});
  assert.deepEqual(d.pointer, {x: 1110 + 120, y: 90 + 36});
  await d.click(sideFrame.locator('#s'), {sfx: false, after: 50});
  assert.equal(await hits(sideFrame, '#s'), 2, 'd.click on a side-frame Locator lands');
  await d.click(pg.locator('#top'), {sfx: false, after: 50});
  assert.equal(await hits(pg.mainFrame(), '#top'), 2, 'd.click on a top-page Locator lands');
  await ctx.close();
});

test('waitInFrame polls on animation frames in the top page, on an interval in child frames', () => {
  const frame = (parent) => ({parentFrame: () => parent, waitForFunction: (fn, arg, opts) => opts});
  assert.equal(waitInFrame(frame(null), () => true, null, {timeout: 5}).polling, 'raf');
  assert.equal(waitInFrame(frame({}), () => true, null, {}).polling, FRAME_POLL_MS);
  assert.equal(waitInFrame(frame({}), () => true, null, {polling: 'raf'}).polling, 'raf', 'an explicit polling wins');
});

test('d.waitFor fires in a cross-origin off-screen frame (animation frames stopped)', {skip}, async () => {
  const inner = await serve('<body>side</body>');
  const {ctx, pg, d} = await stagePage(await serve(`<body style="margin:0">
    <iframe name="__devtool_content_frame" src="${inner}/" style="position:fixed;left:0;top:0;width:600px;height:400px;border:0"></iframe>
    <iframe name="pre" src="${inner.replace('127.0.0.1', 'localhost')}/" style="position:fixed;left:100%;top:0;width:600px;height:400px;border:0"></iframe></body>`));
  const pre = pg.frames().find((f) => f.name() === 'pre');
  await pre.waitForLoadState('load');
  const rafRuns = (fr) => fr.evaluate(() => new Promise((r) => { let done = false; requestAnimationFrame(() => { done = true; r(true); }); setTimeout(() => { if (!done) r(false); }, 400); }));
  // The premise: Chromium has stopped animation frames in the preloaded frame.
  // Chromium throttles the frame once it has painted off screen: give it a
  // moment rather than probing the first frames.
  let stopped = false;
  for (let i = 0; i < 8 && !stopped; i++) stopped = !(await rafRuns(pre));
  assert.equal(stopped, true, 'expected Chromium to stop rAF in an off-screen cross-origin frame');
  assert.equal(await rafRuns(d.cf()), true);
  await pre.evaluate(() => setTimeout(() => { window.ready = 1; }, 150));
  const viaRaf = await pre.waitForFunction(() => window.ready === 1, null, {timeout: 1200}).then(() => 'fired', () => 'timeout');
  assert.equal(viaRaf, 'timeout', "Playwright's default (rAF) polling never fires there");
  await pre.evaluate(() => { window.ready = 0; setTimeout(() => { window.ready = 1; }, 150); });
  const t0 = Date.now();
  await d.waitFor(() => window.ready === 1, null, {frame: pre, timeout: 3000});
  assert.ok(Date.now() - t0 < 1500, 'd.waitFor fired');
  await ctx.close();
});

// A d.wipe label shows while its side of the divider has room for all of it,
// and only then: it is never cut by the divider or by the pane's edge.
test('d.wipe shows each label whole, on its own side of the divider', {skip}, async () => {
  const app = await serve(`<body style="margin:0;background:#fff">${BTN('b', 300, 200)}</body>`);
  const {ctx, pg, d} = await stagePage(await serve(`<body style="margin:0"><iframe name="__devtool_content_frame" src="${app}/" style="position:fixed;inset:0;width:100%;height:100%;border:0"></iframe></body>`));
  const before = await d.snapshot();
  const run = d.wipe(before, {ms: 1600, assert: false});
  const samples = [];
  for (let i = 0; i < 14; i++) {
    await pg.waitForTimeout(110);
    const s = await pg.evaluate(() => {
      const w = document.getElementById('__agnt_stage_compare');
      if (!w) return null;
      const box = (e) => e.getBoundingClientRect();
      const [tb, ta] = ['before', 'after'].map((k) => w.querySelector(`.w-tag[data-side="${k}"]`));
      return {wrap: box(w), bar: box(w.querySelector('.w-bar')), b: box(tb), a: box(ta),
        op: [getComputedStyle(tb).opacity, getComputedStyle(ta).opacity]};
    });
    if (s) samples.push(s);
  }
  await run;
  assert.ok(samples.some((s) => s.op.every((o) => o === '1')), 'both labels are up mid-wipe');
  assert.ok(samples.length >= 10, `sampled ${samples.length} frames of the wipe`);
  for (const s of samples) {
    const mid = s.bar.left + s.bar.width / 2;
    if (Number(s.op[0]) > 0) assert.ok(s.b.right <= mid, 'the divider never crosses BEFORE');
    if (Number(s.op[1]) > 0) assert.ok(s.a.left >= mid, 'the divider never crosses AFTER');
    if (mid - s.wrap.left > s.b.width + 160) assert.ok(Number(s.op[0]) > 0, 'BEFORE shown while it has room');
    if (s.wrap.right - mid > s.a.width + 320) assert.ok(Number(s.op[1]) > 0, 'AFTER shown while it has room');
  }
  await ctx.close();
});

// No browser: the driver only needs a page whose wait is cut short.
test('a take that throws under a playing line keeps its own error', async () => {
  const closed = new Error('Target page, context or browser has been closed');
  let cut;
  const pg = {viewportSize: () => ({width: 1920, height: 980}), waitForTimeout: () => new Promise((_, rej) => { cut = () => rej(closed); })};
  const d = new BrowserDriver(pg, () => null, () => {}, {}, {sayDurs: {n1: 5}});
  const unhandled = [];
  const seen = (e) => unhandled.push(e);
  process.on('unhandledRejection', seen);
  try {
    const vo = d.say('n1', {wait: false});
    cut();
    // unhandledRejection fires once the microtask queue drains, before this.
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(unhandled, []);
    await assert.rejects(vo, closed, 'whoever awaits the line still sees it');
  } finally {
    process.off('unhandledRejection', seen);
  }
});

test('d.boxOf: an element replaced while it is measured is looked up again; a hidden one still throws', async () => {
  const boxes = [null, {x: 1, y: 2, width: 3, height: 4}];
  const d = Object.assign(Object.create(BrowserDriver.prototype), {uiZoom: 1});
  assert.deepEqual(await d.boxOf({boundingBox: async () => boxes.shift()}), {x: 1, y: 2, width: 3, height: 4});
  await assert.rejects(d.boxOf({boundingBox: async () => null}), /not visible/);
});
