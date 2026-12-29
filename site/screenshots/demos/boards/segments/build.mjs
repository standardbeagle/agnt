// Sketch on the live app, narrated, on the finished Lumenfold launch page
// (with a Shop mega menu in this demo's working copy). Through the real UI
// (agnt panel → Sketch) the user makes three sketches, each attached to one
// panel message:
//   1. More → Page → "New page in this layout": the app's header, menu and
//      footer stay, <main> shows empty, and the checkout is wireframed in it.
//   2. More → Make room: the features panel is dragged down, the live page
//      opens a real gap above it, and a reviews strip is wireframed there.
//   3. With the Shop mega menu open, a new "Compare lamps" button is sketched
//      in its footer.
// Then Send. The scripted AI works it the way a coding assistant does: it
// reads the panel message from the proxy log, with agnt's description of each
// sketch, writes the source changes into the working copy (checkout.html in
// the app's own layout, the reviews section above the features, the new menu
// button, Pre-order → checkout) and reloads. The take throws unless agnt's
// descriptions say what was drawn (a new page in this layout; move
// section#features down with the reviews in its gap; Compare lamps in the
// menu), and unless the built page really has each change.
import fs from 'node:fs';
import path from 'node:path';
import {proxylog, reload} from './ai.mjs';
import {seed, APP} from '../seed.mjs';

const INK = '#f59e0b';                       // the dock's Amber swatch: brass on graphite
const ROOM = 300;                            // CSS px of new space above the features
const PAY = 'Payment · card, expiry, CVC';
const SUM = 'Order summary · Fold Pro $389';
const BUY = 'Pre-order · $389';
const REVIEWS = 'What reviewers say';
const QUOTES = ['Quote · Desk & Light', 'Quote · Studio Notes', 'Quote · Bench Weekly'];
const COMPARE = 'Compare lamps';

// A narration line that plays while the script acts. Its hold is caught, so a
// take that throws reports its own error instead of the hold's rejection.
// `await line.at('phrase')` holds until the voice gets to that phrase (by its
// place in the text), so a result lands with its words.
const LINES = Object.fromEntries(JSON.parse(fs.readFileSync(new URL('../demo.json', import.meta.url), 'utf8')).narration.segments.map((s) => [s.id, s.text]));
const pauses = (s) => [...s.matchAll(/<#([\d.]+)#>/g)].reduce((a, m) => a + Number(m[1]), 0);
const weight = (s) => { const t = s.replace(/<#[\d.]+#>/g, ''); return t.length + 5 * (t.match(/[.?!]/g) || []).length + 2 * (t.match(/,/g) || []).length; };
const sayOver = (d, id, o = {}) => {
  const t0 = Date.now();
  const p = d.say(id, {wait: false, ...o});
  p.catch(() => {});
  p.at = (phrase, leadMs = 150) => {
    const text = LINES[id], i = text.indexOf(phrase);
    if (i < 0) throw new Error(`${id} never says "${phrase}"`);
    const head = text.slice(0, i), sec = pauses(head) + (d.sayDurs[id] - pauses(text)) * weight(head) / weight(text);
    return d.sleep(Math.max(0, t0 + sec * 1000 - leadMs - Date.now()));
  };
  return p;
};
// Drawing by hand takes as long as the machine takes. What still runs on after
// a line has ended is cut from the film: `const done = cutAfter(d, vo, 'c1')`
// marks the end of the voice, `await done()` marks where the picture resumes,
// and demo.json's keep ranges drop the stretch between the two.
const cutAfter = (d, vo, name) => {
  const a = vo.then(() => d.mark(name + '-a'), () => {});
  return async () => { await a; await d.sleep(60); d.mark(name + '-b'); };
};
const inChrome = (d, fn, arg) => d.page.evaluate(fn, arg);
const chromeBox = async (loc) => {
  const b = await loc.first().boundingBox();
  if (!b) throw new Error('chrome element not visible');
  return {x: b.x, y: b.y, width: b.width, height: b.height};
};
// clickClear clicks a page control once agnt's receipt capsule (beside the
// indicator, up to 15s after an AI step) no longer lies over it: a click on
// the capsule opens agnt's panel instead. Bounded; throws if still covered.
const clickClear = async (d, sel, opts = {}) => {
  const t = await d.box(sel);
  const over = async () => {
    const pill = d.page.locator('#__devtool-receipt-pill');
    if (!(await pill.count())) return false;
    const live = await pill.first().evaluate((p) => getComputedStyle(p).opacity !== '0' && p.style.pointerEvents !== 'none');
    if (!live) return false;
    const b = await pill.first().boundingBox();
    return !!b && b.x < t.x + t.width && t.x < b.x + b.width && b.y < t.y + t.height && t.y < b.y + b.height;
  };
  for (let i = 0; i < 28 && await over(); i++) await d.sleep(250);
  if (await over()) throw new Error("agnt's receipt capsule still covers " + sel);
  await d.click(sel, {ms: 520, after: 250, ...opts});
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));

// Drag inside the page: synthetic pointer events on the sketch canvas, timed
// with requestAnimationFrame, the visible cursor following. Points are CSS px
// of the content frame.
const inPageDrag = async (d, pts, ms) => {
  const z = d.uiZoom;
  await d.moveTo(pts[0].x * z, pts[0].y * z, {ms: 240});
  await d.cf().evaluate(([P, dur, zz]) => new Promise((done) => {
    const cv = window.__devtool_sketch.state.canvas;
    const pe = (type, p) => cv.dispatchEvent(new PointerEvent(type, {clientX: p.x, clientY: p.y, pointerId: 1,
      pointerType: 'mouse', isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, pressure: 0.5, bubbles: true, cancelable: true}));
    const stage = (p) => { try { parent.__agntStage.move(p.x * zz, p.y * zz); } catch (e) { /* no stage */ } };
    pe('pointerdown', P[0]);
    const t0 = performance.now();
    let last = 0;
    const step = () => {
      const u = Math.min(1, (performance.now() - t0) / dur);
      const k = Math.round(u * (P.length - 1));
      for (let i = last + 1; i <= k; i++) pe('pointermove', P[i]);
      if (k > last) stage(P[k]);
      last = k;
      if (u < 1) requestAnimationFrame(step);
      else { pe('pointerup', P[P.length - 1]); done(); }
    };
    requestAnimationFrame(step);
  }), [pts, ms, z]);
  await d.page.mouse.move(pts[pts.length - 1].x * z, pts[pts.length - 1].y * z);
  d.pointer = {x: pts[pts.length - 1].x * z, y: pts[pts.length - 1].y * z};
};
const ease = (u) => u * u * (3 - 2 * u);
const line = (a, b, n = 12) => Array.from({length: n + 1}, (_, k) => {
  const e = ease(k / n);
  return {x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e};
});
// A box, drawn corner to corner with the Box tool (already selected).
const box = async (d, r, ms = 450) => { await inPageDrag(d, line({x: r.x, y: r.y}, {x: r.x + r.w, y: r.y + r.h}), ms); d.sfx('tick'); await d.sleep(60); };
// Text at a CSS point with the Text tool (already selected): inside a box it
// is that box's label.
const write = async (d, x, y, text) => {
  const z = d.uiZoom;
  await d.click({x: x * z, y: y * z, width: 1, height: 1}, {ms: 260, after: 90});
  await d.page.keyboard.type(text, {delay: 38});
  await d.page.keyboard.press('Enter');
  d.sfx('tick');
  await d.sleep(110);
};
const tool = (d, id) => d.click('#__devtool-tool-' + id, {ms: 300, after: 60});
// Saving the sketch takes a few seconds, so the next line can start
// with the click (next) instead of after a silent, still wait.
const attach = async (d, next) => {
  const vo = next ? sayOver(d, next) : null;
  await d.click('#__devtool-sketch-done', {ms: 420, after: 400});
  d.sfx('pop');
  await d.cf().waitForFunction(() => !window.__devtool_sketch.state.isActive, undefined, {timeout: 5000});
  return {vo};
};
// The panel is position: fixed (offsetParent is always null): ask the
// indicator, and give its enter transition a moment.
const panelOpen = async (d) => {
  await d.sleep(150);
  return inChrome(d, () => {
    const i = window.__devtool_indicator;
    if (i && i.state && typeof i.state.isExpanded === 'boolean') return i.state.isExpanded;
    const root = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document;
    const p = root.querySelector('#__devtool-panel');
    if (!p) return false;
    const r = p.getBoundingClientRect(), cs = getComputedStyle(p);
    return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden';
  });
};
const indicator = async (d) => d.click(await chromeBox(d.page.locator('#__devtool-indicator')), {frame: 'chrome', ms: 520, after: 400});
// Open agnt's panel with a click on the indicator; under the recorder the
// click does not always land on the bug (the previous take had the same
// fallback), so make sure through the indicator's own API.
const openPanel = async (d) => {
  if (await panelOpen(d)) return;
  await indicator(d);
  if (!(await panelOpen(d))) { await inChrome(d, () => window.__devtool.indicator.togglePanel(true)); await d.sleep(400); }
  if (!(await panelOpen(d))) throw new Error('the agnt panel did not open');
};
const openSketch = async (d) => {
  await openPanel(d);
  await d.click(await chromeBox(d.page.locator('button.__devtool-tool-btn', {hasText: 'Sketch'})), {frame: 'chrome', ms: 460, after: 250});
  await d.cf().waitForFunction(() => window.__devtool_sketch.state.isActive, undefined, {timeout: 5000});
  await d.cf().evaluate(([ink]) => { const s = window.__devtool_sketch.state; s.strokeColor = ink; s.strokeWidth = 4; s.fontSize = 24; }, [INK]);
  await d.sleep(250);
};
const rectOf = (d, sel) => d.cf().evaluate((s) => {
  const r = document.querySelector(s).getBoundingClientRect();
  return {x: r.left, y: r.top, w: r.width, h: r.height};
}, sel);
const scrollPage = (d, y) => d.cf().evaluate((top) => new Promise((done) => {
  scrollTo({top, behavior: 'smooth'});
  const t0 = performance.now();
  const tick = () => (Math.abs(scrollY - top) < 2 || performance.now() - t0 > 2500 ? done() : requestAnimationFrame(tick));
  tick();
}), y);

export async function setup(d) {
  seed();
  await reload(d);
  await inChrome(d, () => window.__devtool.indicator.togglePanel(false));
  await d.cf().evaluate(() => scrollTo(0, 0));
  await d.sleep(400);
  return {};
}

export default async function run(d) {
  const cf = d.cf();

  // 1. The shop before, once the hook's line has finished.
  const HOOK = JSON.parse(fs.readFileSync(new URL('../demo.json', import.meta.url), 'utf8')).segments[0].dur;
  await d.hideCursor();
  const drift = d.push('.hero', {scale: 1.06, ms: 4500, pad: 0});
  await d.sleep(Math.max(300, (0.4 + d.sayDurs.n1 - HOOK) * 1000 + 350));
  const vo1b = sayOver(d, 'n1b');
  await drift;
  await d.unfocus({ms: 700});
  await vo1b.at("there's no checkout");
  await d.label('a.nav-cta', 'no checkout yet', {tone: 'warn', outline: false});
  await vo1b.at("There aren't any");
  await d.clearLabels();
  await vo1b.at('And the Shop menu');
  await d.label('.mega-toggle', 'no way to compare lamps', {tone: 'warn', outline: false});
  await vo1b;
  await d.clearLabels();

  // agnt, named on screen as the voice does; then its panel → Sketch.
  const vo2 = sayOver(d, 'n2');
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'middle', holdMs: 3900, sfx: false});
  await vo2;

  // 2. A new page in this app's layout: More → Page → New page in this layout.
  const vo2b = sayOver(d, 'n2b');
  await openPanel(d);
  await vo2b.at('You open', 0);
  await openSketch(d);
  await vo2b.at('and you ask', 200);
  await d.click('#__devtool-sketch-more', {ms: 480, after: 300});
  await vo2b.at('And it keeps', 700);
  await d.click('#__devtool-sketch-page-new', {ms: 460, after: 500});
  const blank = await cf.evaluate(() => ({
    hidden: [...document.querySelectorAll('main > section')].every((s) => getComputedStyle(s).display === 'none'),
    header: getComputedStyle(document.querySelector('header.nav')).display !== 'none',
    footer: getComputedStyle(document.querySelector('footer')).display !== 'none',
    page: window.__devtool_sketch.toJSON().page,
  }));
  if (!blank.hidden || !blank.header || !blank.footer || !blank.page) throw new Error('New page in this layout did not empty main and keep the frame: ' + JSON.stringify(blank));
  await d.click('#__devtool-sketch-more', {ms: 380, after: 300}); // close the popover
  await vo2b;
  const vo3 = sayOver(d, 'n3');
  await vo3;

  // 3. The checkout, wireframed in the empty content area. Each line is
  // spoken over the strokes it describes, so no stretch goes quiet.
  const vo4 = sayOver(d, 'n4');
  const main = await rectOf(d, 'main');
  const top = Math.max(main.y + 28, 150);
  const pay = {x: 56, y: top, w: 680, h: 360};
  const sum = {x: 776, y: top, w: 448, h: 300};
  const buy = {x: 800, y: top + 220, w: 400, h: 56};
  await tool(d, 'rectangle');
  await vo4.at('The payment goes', 400);
  await box(d, pay, 1100);
  await tool(d, 'text');
  await write(d, pay.x + 24, pay.y + 34, PAY);
  await vo4;
  const vo4b = sayOver(d, 'n4b');
  const cut1 = cutAfter(d, vo4b, 'c1');
  await tool(d, 'rectangle');
  await box(d, sum, 900);
  await tool(d, 'text');
  await write(d, sum.x + 24, sum.y + 34, SUM);
  await vo4b.at("and there's a button", 300);
  await tool(d, 'rectangle');
  await box(d, buy, 500);
  await tool(d, 'text');
  await write(d, buy.x + 40, buy.y + 18, BUY);
  await cut1();
  await d.sleep(400);
  const {vo: vo5} = await attach(d, 'n5');

  // 4. Make room on the launch page, above the features.
  const fTop = await cf.evaluate(() => Math.round(document.querySelector('#features').getBoundingClientRect().top + scrollY));
  await vo5.at('The reviews', 0);
  await scrollPage(d, fTop - 130);
  const cutRoom = cutAfter(d, vo5, 'room');
  await openSketch(d);
  await cutRoom();
  const vo5b = sayOver(d, 'n5b');
  await d.click('#__devtool-sketch-more', {ms: 420, after: 280});
  await d.click('#__devtool-tool-room', {ms: 420, after: 250});
  const title = await rectOf(d, '#features .features-title');
  const grab = {x: title.x + 200, y: title.y + title.h / 2};
  await vo5b.at('and you drag', 300);
  await inPageDrag(d, line(grab, {x: grab.x, y: grab.y + ROOM}, 30), 2400);
  const moved = await cf.evaluate(() => {
    const f = document.querySelector('#features');
    return {margin: parseFloat(getComputedStyle(f).marginTop), rooms: window.__devtool_sketch.toJSON().elements.filter((e) => e.type === 'room').map((r) => ({gap: r.gap, selector: r.selector}))};
  });
  if (moved.rooms.length !== 1 || moved.rooms[0].gap !== ROOM || moved.margin < ROOM) throw new Error('Make room did not open the gap: ' + JSON.stringify(moved));
  await vo5b;

  // 5. The reviews strip, wireframed in the new space.
  const vo6 = sayOver(d, 'n6');
  const cut2 = cutAfter(d, vo6, 'c2');
  const gapTop = moved.rooms.length ? await cf.evaluate(() => window.__devtool_sketch.toJSON().elements.find((e) => e.type === 'room').y) : 130;
  await tool(d, 'text');
  await vo6.at("it's only there to show", 500);
  await write(d, 72, gapTop + 34, REVIEWS);
  await tool(d, 'rectangle');
  const cw = (1280 - 112 - 48) / 3;
  const cards = [0, 1, 2].map((i) => ({x: 56 + i * (cw + 24), y: gapTop + 84, w: cw, h: 180}));
  for (const [i, c] of cards.entries()) await box(d, c, 520);
  await cut2();
  const vo6b = sayOver(d, 'n6b');
  const cut3 = cutAfter(d, vo6b, 'c3');
  await tool(d, 'text');
  const who = ["So there's Desk", "there's Studio Notes", "and there's Bench"];
  for (const [i, c] of cards.entries()) { await vo6b.at(who[i], 1100); await write(d, c.x + 22, c.y + 34, QUOTES[i]); }
  await cut3();
  await d.sleep(400);
  const {vo: vo7} = await attach(d, 'n7');
  const cut4 = cutAfter(d, vo7, 'c4');

  // 6. The Shop menu, open, and its missing button.
  if (await panelOpen(d)) { await indicator(d); if (await panelOpen(d)) await inChrome(d, () => window.__devtool.indicator.togglePanel(false)); }
  await scrollPage(d, 0);
  await cut4();
  await d.click('.mega-toggle', {ms: 380, after: 450});
  await cf.waitForFunction(() => !document.getElementById('mega').hidden, undefined, {timeout: 4000});
  d.mark('menu-a');   // reopening agnt's sketch mode, seen twice already
  await openSketch(d);
  d.mark('menu-b');
  const vo7b = sayOver(d, 'n7b');
  const cut5 = cutAfter(d, vo7b, 'c5');
  const foot = await rectOf(d, '.mega-foot');
  const cmp = {x: foot.x + foot.w - 236, y: foot.y + 14, w: 220, h: 48};
  await tool(d, 'rectangle');
  await box(d, cmp, 700);
  await tool(d, 'text');
  await vo7b.at('and you call it', 1100);
  await write(d, cmp.x + 28, cmp.y + 12, COMPARE);
  await cut5();
  await d.sleep(400);
  const {vo: vo7c} = await attach(d, 'n7c');

  // 7. One message with the three sketches, no note: Send.
  await d.click(await chromeBox(d.page.locator('button.__devtool-send')), {frame: 'chrome', ms: 420, after: 450});
  d.sfx('whoosh');
  await vo7c;
  const vo8 = sayOver(d, 'n8');
  await inChrome(d, () => window.__devtool.indicator.togglePanel(false));
  await d.hideCursor();

  // 8. The AI's side: the message and agnt's description of each sketch.
  let pm = null;
  for (let i = 0; i < 40 && !pm; i++) {
    const plog = await proxylog(d.env, {types: ['panel_message'], limit: 5});
    // The newest message carrying the three sketches (the note's exact text
    // is checked below, not used to find it).
    pm = (plog.entries || []).map((e) => e.panel_message)
      .filter((m) => m && (m.attachments || []).filter((a) => a.type === 'sketch').length >= 3).pop() || null;
    if (!pm) await d.sleep(250);
  }
  if (!pm) throw new Error('the message with the three sketches never reached the proxy log');
  const sketches = (pm.attachments || []).filter((a) => a.type === 'sketch').map((a) => a.summary || '');
  const find = (re) => sketches.find((s) => re.test(s));
  const sNew = find(/^New page in this app's layout/);
  const sRoom = find(/make room: move section#features/);
  const sMenu = find(new RegExp(COMPARE));
  if (!sNew || !sRoom || !sMenu) throw new Error('agnt\'s sketch descriptions are missing a change:\n' + sketches.join('\n'));
  for (const w of [PAY, SUM, BUY]) if (!sNew.includes(w)) throw new Error('new page sketch lacks "' + w + '": ' + sNew);
  if (!/in the new space above section#features/.test(sRoom) || !QUOTES.every((q) => sRoom.includes(q)) || !sRoom.includes(REVIEWS)) {
    throw new Error('make-room sketch does not put the reviews in the gap: ' + sRoom);
  }
  const log = [];
  const show = async (...lines) => { log.push(...lines); await d.hud(log, {pos: 'lane', maxLines: 16}); };
  const cut = (s, n = 74) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  await d.lane(720, {ms: 500, fit: 'scale'});
  await show({t: 'call', s: 'read your message'}, {t: 'user', s: '3 sketches'});
  await vo8.at('So it knows that one');
  await show({t: 'out', s: cut(sNew)});
  await vo8.at('It knows that the features');
  await show({t: 'out', s: cut(sRoom.replace(/^\d+ shapes?: 1\) /, ''))});
  await vo8.at('And it knows that the button');
  await show({t: 'out', s: cut(sMenu.replace(/^\d+ shapes?: 1\) /, ''))});
  await vo8;

  // 9. The build: source edits in the working copy.
  const vo9 = sayOver(d, 'n9');
  const indexFile = path.join(APP, 'index.html');
  let src = fs.readFileSync(indexFile, 'utf8');
  const once = (needle, what) => { if (src.split(needle).length !== 2) throw new Error('edit: ' + what + ' is missing or ambiguous in index.html'); };
  const features = '<section id="features" class="features">';
  const footSpan = '<div class="mega-foot"><span>Free shipping · 30-night trial</span>';
  const cta = '<a class="btn btn-primary nav-cta" href="#configure">Pre-order</a>';
  once(features, 'the features section'); once(footSpan, 'the menu footer'); once(cta, 'the Pre-order link');
  const quotes = [['The joints hold any angle, and the light never flickers.', 'Desk & Light'],
    ['A lamp you rebuild for every job on the bench.', 'Studio Notes'],
    ['Warm at night, daylight for detail work, in one dial.', 'Bench Weekly']];
  const reviews = `<section class="reviews" aria-labelledby="reviews-title">\n  <h2 id="reviews-title">${esc(REVIEWS)}</h2>\n  <div class="review-cards">\n` +
    quotes.map(([q, by]) => `    <figure class="review"><blockquote>“${esc(q)}”</blockquote><figcaption>${esc(by)}</figcaption></figure>\n`).join('') +
    `  </div>\n</section>\n\n`;
  src = src.replace(features, reviews + features)
    .replace(footSpan, footSpan + `<a class="btn btn-outline mega-compare" href="#pricing">${esc(COMPARE)}</a>`)
    .replace(cta, '<a class="btn btn-primary nav-cta" href="checkout.html">Pre-order</a>')
    .replace('<link rel="stylesheet" href="mega.css">', '<link rel="stylesheet" href="mega.css">\n<link rel="stylesheet" href="reviews.css">');
  fs.writeFileSync(indexFile, src);
  fs.writeFileSync(path.join(APP, 'reviews.css'), `/* Reviews strip, from the sketch: above the features. */\n` +
    `.reviews { padding: 72px 56px 24px; border-top: 1px solid var(--line); }\n.reviews h2 { margin-bottom: 32px; }\n` +
    `.review-cards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 24px; }\n` +
    `.review { margin: 0; padding: 28px; background: var(--ink-1); border: 1px solid var(--line); border-radius: var(--r); }\n` +
    `.review blockquote { margin: 0 0 16px; font: 500 var(--t-20)/1.4 var(--display); color: var(--bone); }\n` +
    `.review figcaption { color: var(--brass); font-size: var(--t-14); letter-spacing: .04em; }\n` +
    `.mega-compare { padding: 10px 20px; font-size: var(--t-14); }\n` +
    `@media (max-width: 1000px) { .review-cards { grid-template-columns: minmax(0, 1fr); } .reviews { padding: 56px 24px 16px; } }\n`);
  const header = src.match(/<div id="announce"[\s\S]*?<\/header>/)[0].replace(/href="#(features|configure|pricing)"/g, 'href="index.html#$1"');
  const footer = src.match(/<footer class="footer">[\s\S]*?<\/footer>/)[0];
  const checkout = `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n` +
    `<title>Checkout · Lumenfold</title>\n<link rel="stylesheet" href="styles.css">\n<link rel="stylesheet" href="mega.css">\n<link rel="stylesheet" href="reviews.css">\n` +
    `<link rel="stylesheet" href="checkout.css">\n</head>\n<body>\n${header}\n\n<main class="co-stage"><div class="co">\n` +
    `  <section class="co-pay">\n    <h1>Payment</h1>\n    <label class="co-field">Card number<input placeholder="1234 5678 9012 3456"></label>\n` +
    `    <div class="co-pair"><label class="co-field">Expiry<input placeholder="MM / YY"></label><label class="co-field">CVC<input placeholder="123"></label></div>\n  </section>\n` +
    `  <aside class="co-sum">\n    <h2>Order summary</h2>\n    <table>\n      <tr><td>Fold Pro</td><td>$389</td></tr>\n      <tr><td>Shipping</td><td>Free</td></tr>\n` +
    `      <tr><td>Total</td><td>$389</td></tr>\n    </table>\n    <a class="btn btn-primary" href="#">${esc(BUY)}</a>\n  </aside>\n</div></main>\n\n${footer}\n` +
    `<script type="module" src="mega.js"></script>\n</body>\n</html>\n`;
  fs.writeFileSync(path.join(APP, 'checkout.html'), checkout);
  fs.writeFileSync(path.join(APP, 'checkout.css'), `/* Checkout, from the sketch: a new page in the app's layout. */\n` +
    `.co-stage { container: checkout / inline-size; padding: 40px 56px 80px; min-height: 60vh; }\n` +
    `.co { display: grid; grid-template-columns: minmax(0, 1fr); gap: 40px; }\n` +
    `@container checkout (min-width: 900px) { .co { grid-template-columns: 3fr 2fr; } }\n` +
    `.co h1 { font-size: var(--t-44); margin-bottom: 24px; }\n.co h2 { font-size: var(--t-28); margin-bottom: 16px; }\n` +
    `.co-field { display: grid; gap: 6px; margin-bottom: 16px; color: var(--bone-2); font-size: var(--t-14); }\n` +
    `.co-field input { padding: 14px 16px; border-radius: 12px; border: 1px solid var(--line); background: var(--ink-1); color: var(--bone); font: inherit; font-size: var(--t-16); }\n` +
    `.co-pair { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }\n` +
    `.co-sum { background: var(--ink-1); border: 1px solid var(--line); border-radius: var(--r); padding: 28px; align-self: start; }\n` +
    `.co-sum table { width: 100%; border-collapse: collapse; margin-bottom: 20px; }\n.co-sum td { padding: 10px 0; border-bottom: 1px solid var(--line); }\n` +
    `.co-sum td:last-child { text-align: right; }\n.co-sum tr:last-child td { font-weight: 600; border-bottom: 0; }\n.co-sum .btn { width: 100%; }\n`);
  await vo9.at('The checkout gets');
  await show({t: 'call', s: 'Write checkout.html  checkout.css'}, {t: 'ok', s: '+ the app\'s header, Shop menu and footer · payment | summary'});
  await vo9.at('The reviews go');
  await show({t: 'call', s: 'Edit index.html'}, {t: 'ok', s: '+ <section class="reviews"> above #features'});
  await vo9.at('and the button goes');
  await show({t: 'ok', s: '+ <a class="mega-compare">Compare lamps</a>'});
  await vo9.at('And Pre-order');
  await show({t: 'err', s: '- <a class="nav-cta" href="#configure">'}, {t: 'ok', s: '+ <a class="nav-cta" href="checkout.html">'});
  await vo9;

  // 10. Reload: the reviews in the room made for them, the new menu button,
  // Pre-order → the checkout in the app's own layout.
  await d.unhud();
  await d.lane(0, {ms: 500});
  // Claude reports back before it reloads (a real PROXY TOAST, as a live
  // session replies). The thread then reads "AI replied", so agnt's receipt
  // capsule clears after its short done hold instead of the 15s it keeps for
  // a step still in progress, and it no longer sits over the Shop toggle when
  // the menu is opened below.
  await d.agentToast("Built: the checkout in the app's layout, the reviews above the features, and Compare lamps in the Shop menu. Reloading.", 'success', 4200, 'Claude');
  await d.sleep(400);
  d.mark('c6-a');   // the reload and the scroll
  await reload(d);
  const built = await cf.evaluate(() => {
    const r = document.querySelector('section.reviews');
    return {reviewsBeforeFeatures: !!(r && r.nextElementSibling && r.nextElementSibling.id === 'features'), cards: r ? r.querySelectorAll('.review').length : 0,
      compare: !!document.querySelector('#mega .mega-compare')};
  });
  if (!built.reviewsBeforeFeatures || built.cards !== 3 || !built.compare) throw new Error('the build is missing a change: ' + JSON.stringify(built));
  const rTop = await cf.evaluate(() => Math.round(document.querySelector('section.reviews').getBoundingClientRect().top + scrollY));
  await scrollPage(d, rTop - 20);
  d.mark('c6-b');
  await d.sleep(450);   // the cold open starts 0.3s before 'built'
  d.mark('built');
  d.beat('built');
  const vo10 = sayOver(d, 'n10');   // the reviews; after its picture beat (cue-early)
  await d.sleep(HOOK * 1000);       // the cold open plays this stretch
  await vo10;
  // Back at the top, agnt's compare-with-sketch bar says the menu sketch is in
  // a part of the page that is closed now; it draws no mark over the hero.
  // Hold a beat so it reads, under the voice.
  const vo10b = sayOver(d, 'n10b');
  await scrollPage(d, 0);
  await d.sleep(300);
  await clickClear(d, 'a.nav-cta');
  await cf.waitForFunction(() => /checkout\.html$/.test(location.pathname) && !!document.querySelector('.co'), undefined, {timeout: 15000});
  await cf.waitForFunction(() => !!(window.__devtool_core && window.__devtool_core.isConnected()), undefined, {timeout: 15000});
  const page = await cf.evaluate(() => ({cols: getComputedStyle(document.querySelector('.co')).gridTemplateColumns.split(' ').length,
    header: !!document.querySelector('header.nav .mega-toggle'), footer: !!document.querySelector('footer.footer')}));
  if (page.cols !== 2 || !page.header || !page.footer) throw new Error('the checkout is not in the app layout with two columns: ' + JSON.stringify(page));
  await d.sleep(600);
  await vo10b;

  // 11. The Shop menu, on the new page too, with the button built from the
  // sketch.
  const vo10c = sayOver(d, 'n10c');
  await clickClear(d, '.mega-toggle', {after: 350});
  await cf.waitForFunction(() => !document.getElementById('mega').hidden, undefined, {timeout: 4000})
    .catch(() => { throw new Error('the Shop menu did not open after the click on its toggle'); });
  const cmpSeen = await cf.evaluate((want) => {
    const a = document.querySelector('#mega .mega-compare');
    if (!a) return 'no .mega-compare in the rebuilt menu';
    const r = a.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight)) return 'the button is not on screen: ' + JSON.stringify(r);
    return a.textContent.trim() === want ? '' : 'the button reads "' + a.textContent.trim() + '"';
  }, COMPARE);
  if (cmpSeen) throw new Error('Compare lamps is not built into the Shop menu: ' + cmpSeen);
  await d.label('#mega .mega-compare', 'built from your sketch', {tone: 'good', only: true});
  await d.sleep(900);
  await vo10c;
  await d.hideCursor();
  // The tag rides the camera; the push would crop it at the frame's edge.
  await d.clearLabels();
  const vo11 = sayOver(d, 'n11a', {breathMs: 0});
  await d.push('#mega', {scale: 1.08, ms: 2400, pad: 40});
  await vo11;
  d.mark('tagline');
  await d.sleep(700);
}
