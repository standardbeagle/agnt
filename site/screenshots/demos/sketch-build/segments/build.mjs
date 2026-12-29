// Sketch → build, narrated, on the Lumen Studio launch page. Pricing is a
// dashed TODO box. Through the real panel flow (panel → Sketch → draw → label
// → Done → note → Send) the user wireframes three pricing cards over it; the
// boxes snap to the page and to each other, and each label binds to its box.
// The scripted AI then works it the way a coding assistant does over MCP:
// reads the panel message (and agnt's digest of the sketch) from the proxy
// log, reads the boxes from the page, pulls the tier features from the app's
// catalog API through the proxy, replaces the TODO in the page SOURCE (the
// upstream re-reads the working copy per request) and reloads. On that reload
// agnt itself ghosts the sketch back over the page with a measured verdict per
// box ("✓ Built here · Δ3px"); the take reads those verdicts back and throws
// unless all three boxes were built within 6px. Every lane line is a call this
// script really makes, with its real result.
import fs from 'node:fs';
import path from 'node:path';
import {proxylog, execJSON, reload} from './agent.mjs';
import {seed, APP} from '../seed.mjs';

const INDEX = path.join(APP, 'index.html');
const INK = '#f59e0b';                       // the dock's Amber swatch: brass on graphite
const NOTE = 'Build these pricing cards from the catalog.';
const LABELS = ['Fold One $289', 'Fold Pro $389 featured', 'Studio Kit $689'];
const TODO = '  <div class="todo">TODO: pricing tiers (waiting on final numbers from finance)</div>';
const MAX_DELTA = 6;                         // the narration says "within six pixels"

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

// Drag along many points quickly: the real mouse moves point to point and the
// visible cursor follows (d.drag glides 16ms steps per segment, too slow for a
// 26-point freehand loop).
const fastDrag = async (d, pts, ms) => {
  await d.moveTo(pts[0].x, pts[0].y, {ms: 260});
  await d.page.mouse.down();
  const t0 = Date.now();
  for (let i = 1; i < pts.length; i++) {
    await d.page.mouse.move(pts[i].x, pts[i].y, {steps: 2});
    await d.page.evaluate(([a, b]) => window.__agntStage.move(a, b), [pts[i].x, pts[i].y]);
    const due = t0 + (ms * i) / (pts.length - 1) - Date.now();
    if (due > 0) await d.sleep(due);
  }
  await d.page.mouse.up();
  d.pointer = pts[pts.length - 1];
};

// Drag along many points inside the page: synthetic pointer events on the
// sketch canvas, timed with requestAnimationFrame, with the visible cursor
// following. One round trip per stroke, so a loaded recorder cannot stall the
// ink between points. Points are viewport px (no camera, no lane).
const inPageDrag = async (d, pts, ms) => {
  await d.moveTo(pts[0].x, pts[0].y, {ms: 220});
  const z = d.uiZoom;
  await d.cf().evaluate(([P, dur, zz]) => new Promise((done) => {
    const cv = window.__devtool_sketch.state.canvas;
    const pe = (type, p) => cv.dispatchEvent(new PointerEvent(type, {clientX: p.x / zz, clientY: p.y / zz, pointerId: 1,
      pointerType: 'mouse', isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, pressure: 0.5, bubbles: true, cancelable: true}));
    const stage = (p) => { try { parent.__agntStage.move(p.x, p.y); } catch (e) { /* no stage */ } };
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
  await d.page.mouse.move(pts[pts.length - 1].x, pts[pts.length - 1].y);
  d.pointer = pts[pts.length - 1];
};

const inChrome = (d, fn, arg) => d.page.evaluate(fn, arg);
// Chrome-frame (top document) boxes come back from Playwright in viewport px
// already, so they skip d.box's content-frame scaling.
const chromeBox = async (loc) => {
  const b = await loc.first().boundingBox();
  if (!b) throw new Error('chrome element not visible');
  return {x: b.x, y: b.y, width: b.width, height: b.height};
};

// Scroll the page so "Pricing" sits just under the top edge.
const scrollToPricing = (d) => d.cf().evaluate(() => {
  const h = document.querySelector('#pricing h2');
  const y = Math.round(h.getBoundingClientRect().top + scrollY - 10);
  scrollTo(0, y);
  return y;
});

// What the scripted AI reads back from the page: the sketch's boxes and the
// text labels agnt bound to them.
const BOXES = `(function(){
  var els = window.__devtool_sketch.toJSON().elements;
  var boxes = els.filter(function(e){return e.type==='rectangle'}).map(function(e){
    return {x:Math.round(Math.min(e.x,e.x+e.width)), y:Math.round(Math.min(e.y,e.y+e.height)),
      w:Math.round(Math.abs(e.width)), h:Math.round(Math.abs(e.height)), label:e.label||''};
  }).sort(function(a,b){return a.x-b.x});
  return JSON.stringify(boxes);
})()`;

// agnt's own measurement of the build against the sketch (what the ghost shows).
// What sits under the boxes on the live page: the insertion point.
const UNDER = `JSON.stringify(window.__devtool_sketch.toJSON().elements.filter(function(e){return e.type==='rectangle'}).map(function(e){
  var x = e.x + e.width/2, y = e.y + e.height/2;
  var hit = document.elementsFromPoint(x, y).filter(function(n){for(var a=n;a;a=a.parentElement){if(String(a.id).indexOf('__dev')===0)return false}return n.tagName !== 'CANVAS'})[0];
  var c = hit && (hit.closest('.todo') || hit);
  return c ? {sel: c.tagName.toLowerCase() + (c.className ? '.' + String(c.className).trim().split(/\\s+/).join('.') : ''), text: (c.textContent||'').trim().slice(0, 40), html: c.outerHTML} : null;
}))`;

const VERDICTS = `JSON.stringify((window.__devtool_sketch.compareInfo()||{boxes:[]}).boxes.map(function(b){
  return {status:b.status, delta:b.delta, text:b.text, selector:b.selector||''}; }))`;

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));

export async function setup(d) {
  seed();
  await reload(d);
  await d.cf().evaluate(([ink]) => {
    const s = window.__devtool_sketch.state;
    // The user's own stroke settings (More → Sketchy for the hand-drawn look).
    s.strokeColor = ink; s.strokeWidth = 4; s.fontSize = 24; s.roughness = 1;
  }, [INK]);
  await scrollToPricing(d);
  await inChrome(d, () => window.__devtool.indicator.togglePanel(false));
  await d.sleep(400);
  return {};
}

export default async function run(d) {
  const cf = d.cf();
  const SY = await scrollToPricing(d);

  // 1. Back to the start: the TODO, once the hook's line has finished.
  const HOOK = JSON.parse(fs.readFileSync(new URL('../demo.json', import.meta.url), 'utf8')).segments[0].dur;
  d.badge('Earlier', '', {mode: 'stamp', at: 'bottom', holdMs: 2200, sfx: false});
  await d.sleep(Math.max(400, (0.4 + d.sayDurs.n1 - HOOK) * 1000 + 350));
  const vo1b = sayOver(d, 'n1b');
  // Close enough to read the to-do's own small text, with the heading right out
  // of the frame (a gentler push cut it in half).
  await vo1b.at("It's a to-do", 500);
  const old = await d.box('.todo');
  await d.focus({x: old.x + old.width / 2 - 200, y: old.y + old.height / 2 - 60, width: 400, height: 120}, {scale: 1.9, ms: 1300});
  await vo1b.at("Aren't we all", 0);
  await d.unfocus({ms: 900});
  await vo1b;

  // Name the product on screen as the voice does; agnt's panel opens and
  // Sketch is picked, on camera.
  const vo2 = sayOver(d, 'n2');
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'middle', holdMs: 3900, sfx: false});
  await vo2;
  const vo2b = sayOver(d, 'n2b');
  await vo2b.at('what you', 0);
  await d.click(await chromeBox(d.page.locator('#__devtool-indicator')), {frame: 'chrome', ms: 520, after: 450});
  const open = await inChrome(d, () => {
    const p = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot().querySelector('#__devtool-panel') : document.querySelector('#__devtool-panel');
    return !!(p && p.offsetParent !== null);
  });
  if (!open) { await inChrome(d, () => window.__devtool.indicator.togglePanel(true)); await d.sleep(400); }
  await d.click(await chromeBox(d.page.locator('button.__devtool-tool-btn', {hasText: 'Sketch'})), {frame: 'chrome', ms: 420, after: 200});
  await cf.waitForFunction(() => window.__devtool_sketch.state.isActive, undefined, {timeout: 5000});
  await d.sleep(350);

  // 2. Three boxes over the TODO: edges snap to it and to each other.
  const todo = await d.box('.todo');
  const gap = 24 * 1.5;
  const w = (todo.width - 2 * gap) / 3;
  const h = 416 * 1.5;                       // drawn down to where the cards should end
  const boxes = [0, 1, 2].map((i) => ({x: todo.x + i * (w + gap), y: todo.y, width: w, height: h}));
  await d.click('#__devtool-tool-rectangle', {ms: 380, after: 80});
  await d.moveTo(boxes[0].x - 40, boxes[0].y - 30, {ms: 700});
  await vo2b.at('you draw three boxes', 200);
  for (const [i, b] of boxes.entries()) {
    const tt = Date.now();
    const pts = [];
    for (let k = 0; k <= 12; k++) { const u = k / 12, e = u * u * (3 - 2 * u); pts.push({x: b.x + b.width * e, y: b.y + b.height * Math.min(1, e * 1.04)}); }
    await inPageDrag(d, pts, i === 0 ? 1200 : 950);
    console.log('  box', i, Date.now() - tt, 'ms');
    d.sfx('tick');
    await d.sleep(i === 0 ? 400 : 250);
  }
  const nRect = await cf.evaluate(() => window.__devtool_sketch.state.elements.filter((e) => e.type === 'rectangle').length);
  if (nRect !== 3) throw new Error(`expected 3 drawn rectangles, got ${nRect}`);
  await vo2b;
  const vo3 = sayOver(d, 'n3');

  // 3. A label in each box (T, the text tool's shortcut).
  await cf.evaluate(() => window.__devtool_sketch.setTool('text'));   // T
  const names = ["There's the Fold One", "There's the Fold Pro", "And there's the Studio Kit"];
  for (let i = 0; i < 3; i++) {
    await vo3.at(names[i], 500);
    await d.click({x: boxes[i].x + 30, y: boxes[i].y + 40, width: 1, height: 1}, {ms: 220, after: 90, sfx: false});
    await d.page.keyboard.type(LABELS[i], {delay: 60});
    await d.page.keyboard.press('Enter');
    await d.sleep(110);
  }
  await cf.evaluate(() => window.__devtool_sketch.setTool('select'));
  await d.sleep(200);
  await vo3;

  // 4. Done → the panel reopens with the sketch attached; the note; Send.
  await d.click('#__devtool-sketch-done', {ms: 450, after: 350});
  d.sfx('pop');
  d.beat('chip');
  const vo5 = sayOver(d, 'n5');
  await vo5.at('you add a line', 600);
  await d.click(await chromeBox(d.page.locator('#__devtool-message')), {frame: 'chrome', ms: 300, sfx: false});
  await d.page.keyboard.type(NOTE, {delay: 40});
  await vo5.at('and you send it', 200);
  await d.click(await chromeBox(d.page.locator('button', {hasText: 'Send'})), {frame: 'chrome', ms: 380, after: 450});
  d.sfx('whoosh');
  await vo5;
  await inChrome(d, () => window.__devtool.indicator.togglePanel(false));
  await d.hideCursor();

  // 5. The AI's side: the message, the boxes, the catalog.
  const vo6 = sayOver(d, 'n6');
  const plog = await proxylog(d.env, {types: ['panel_message'], limit: 5});
  const pm = (plog.entries || []).map((e) => e.panel_message).filter(Boolean).pop();
  if (!pm) throw new Error('panel message never reached the proxy log');
  const att = (pm.attachments || []).find((a) => a.type === 'sketch');
  if (!att) throw new Error('the panel message carries no sketch attachment');
  const drawn = await execJSON(d, BOXES);
  const under = await execJSON(d, UNDER);
  if (under.length !== 3 || under.some((u) => !u || u.html !== under[0].html)) throw new Error('the boxes do not share one element under them: ' + JSON.stringify(under));
  if (drawn.length !== 3 || drawn.some((b) => !b.label)) throw new Error('expected 3 labelled boxes, got ' + JSON.stringify(drawn));
  const res = await fetch(new URL('/api/catalog', d.env.PROXY_URL));
  if (!res.ok) throw new Error('GET /api/catalog → ' + res.status);
  const catalog = await res.json();
  // Each label names a tier and its price; the features come from the catalog.
  const tiers = drawn.map((b) => {
    const m = b.label.match(/^(.*?)\s*\$(\d+)\s*(.*)$/);
    if (!m) throw new Error('label without a price: ' + b.label);
    const t = catalog.tiers.find((x) => x.name.toLowerCase() === m[1].trim().toLowerCase());
    if (!t) throw new Error('label names no catalog tier: ' + b.label);
    return {name: t.name, price: Number(m[2]), featured: /featured/i.test(m[3]), blurb: t.blurb, items: t.items};
  });
  // The row clause of agnt's digest: what the boxes are and where they sit.
  const digest = String(att.summary || '').replace(/^\d+ shapes?: /, '');
  const row = (digest.split(/;\s*\d+\)\s*/)[0] || digest).replace(/^1\)\s*/, '');

  const log = [];
  const show = async (...lines) => { log.push(...lines); await d.hud(log, {pos: 'lane', maxLines: 14}); };
  await d.lane(700, {ms: 500, fit: 'scale'});
  await show({t: 'call', s: 'read your message'},
    {t: 'user', s: pm.message.split('\n')[0]});
  // Keep agnt's own placement ("inside div.todo") when the digest has one.
  const rowShort = (row.match(/^row of \d+ (equal )?\w+ \([^)]*\)( inside [^—;]+)?/) || [row.replace(/ — labels: .*$/, '')])[0].trim();
  await vo6.at('a row of three');
  await show({t: 'ok', s: 'sketch: ' + rowShort});
  await vo6.at("what you've called them");
  await show({t: 'out', s: 'labels  ' + drawn.map((b) => b.label).join(' · ')});
  await vo6.at('It looks underneath');
  await show({t: 'call', s: 'find what each box covers'});
  await vo6.at('finds that old');
  await show({t: 'ok', s: `under all 3: ${under[0].sel} "${under[0].text.slice(0, 24)}…"`});
  await vo6.at('And then it goes');
  await show({t: 'call', s: 'GET /api/catalog'});
  await vo6.at('what you actually get');
  await show({t: 'out', s: `${catalog.tiers.length} tiers · ${tiers.map((t) => t.items.length).join(' / ')} features`});
  await vo6;

  // 6. The edit: the TODO becomes three cards, in the page's own classes.
  const vo7 = sayOver(d, 'n7');
  let src = fs.readFileSync(INDEX, 'utf8');
  // The element under the boxes, found in the source: it must occur once.
  if (!under[0].html.startsWith('<div class="todo">') || src.split(TODO).length !== 2) throw new Error('edit: the anchor under the boxes is missing or ambiguous in index.html');
  const rowH = Math.round(Math.max(...drawn.map((b) => b.h)));
  const card = (t) => `    <article class="tier${t.featured ? ' featured' : ''}"><h3>${esc(t.name)}</h3><div class="tier-price">$${t.price}</div>` +
    `<ul>${t.items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` +
    `<a class="btn ${t.featured ? 'btn-primary' : 'btn-outline'}" href="#configure">Configure</a></article>\n`;
  const tiersHtml = `  <div class="tiers" style="min-height:${rowH}px">\n${tiers.map(card).join('')}  </div>`;
  src = src.replace(TODO, tiersHtml);
  fs.writeFileSync(INDEX, src);
  await show({t: 'call', s: 'Edit index.html'},
    {t: 'err', s: '- <div class="todo">TODO: pricing tiers…'});
  await vo7.at('three real cards');
  await show({t: 'ok', s: `+ <div class="tiers" style="min-height:${rowH}px">`});
  for (const t of tiers) {
    await d.sleep(500);
    await show({t: 'ok', s: `+   <article class="tier${t.featured ? ' featured' : ''}"> ${t.name} $${t.price}`});
  }
  await vo7;

  // 7. Reload full frame. agnt ghosts the sketch back with a verdict per box.
  await d.unhud();
  await d.lane(0, {ms: 500});
  await d.agentExec('setTimeout(function(){location.reload()},30); "reloading"');
  await d.sleep(350);
  await d.cf().waitForFunction(() => !!(window.__devtool && window.__devtool_core && window.__devtool_core.isConnected()), undefined, {timeout: 15000});
  await d.cf().evaluate((y) => scrollTo(0, y), SY);
  await d.cf().waitForSelector('#__devtool-sketch-ghost .sk-ghost-tag', {timeout: 8000});
  await cf.evaluate(() => window.__devtool_sketch.compare(true)); // stays until dismissed: the voice reads it out
  d.sfx('chime');
  d.beat('ghost');
  const vo8 = sayOver(d, 'n8');
  const verdicts = await execJSON(d, VERDICTS);
  const bad = verdicts.filter((v) => v.status !== 'built' || !(v.delta <= MAX_DELTA));
  if (verdicts.length !== 3 || bad.length) throw new Error('ghost verdicts: ' + JSON.stringify(verdicts));
  console.log('  verdicts', verdicts.map((v) => v.text).join(' | '));
  // Read the verdicts close up: the first two cards and their tags.
  await vo8.at('It says built here', 700);
  const c1 = await d.box('.tier:nth-child(1)');
  const c2 = await d.box('.tier:nth-child(2)');
  await d.focus({x: c1.x - 20, y: c1.y - 70, width: c2.x + c2.width - c1.x + 40, height: 360}, {scale: 1.55, ms: 700});
  d.mark('verdict');
  await vo8.at('All three are', 500);
  await d.unfocus({ms: 900});
  await vo8;

  // 8. The sketch put away: the featured card, then all three prices.
  const vo9 = sayOver(d, 'n9');
  await cf.evaluate(() => window.__devtool_sketch.hideCompare());
  await d.focus('.tier.featured', {scale: 1.5, ms: 900, pad: 30});
  await vo9.at('and those are', 300);
  await d.unfocus({ms: 900});
  await vo9.at('So now', 0);
  const lean = d.push('.tiers', {scale: 1.05, ms: 3600, pad: 40});
  await vo9;
  await lean;
  await d.hideCursor();
  // The tagline's first word lands on the last shot; the cut to the card is
  // the pause before "built."
  const vo10 = sayOver(d, 'n10a', {breathMs: 0}); // the cut is the breath
  await d.focus('.tiers', {scale: 1.1, ms: 2400, pad: 40, wait: false});
  await vo10;
  d.mark('tagline'); // endAt cuts here: a hesitation, not a pause
  await d.sleep(700);
}
