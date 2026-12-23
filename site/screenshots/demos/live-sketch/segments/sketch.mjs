// Live sketch, narrated, on Tidepool Finance. The Goals panel is an empty
// state. The user circles three slots in it freehand (agnt turns each closed
// loop into a clean ellipse) and scribbles a note, then sends the sketch
// through the real panel flow (Done → note → Send). The scripted AI works it
// the way a coding assistant does over MCP: reads the panel message and agnt's
// digest of the sketch from the proxy log, reads the circles from the page,
// reads the goals from the app's own API through the proxy, writes the goals
// section into the SOURCE (goals.js / goals.css from the showcase's 03-goals
// beat, with the ring sized to the drawn circles) and reloads. On that reload
// agnt ghosts the sketch back over the page with a measured verdict per
// circle; the take reads the verdicts back and throws unless every ring was
// built where its circle was drawn. Every lane line is a call this script
// really makes, with its real result.
import fs from 'node:fs';
import path from 'node:path';
import {proxylog, execJSON, reload} from './agent.mjs';
import {seed, APP, GOALS_STAGE} from '../seed.mjs';

const INK = '#f43f5e';                       // the dock's Red swatch
const NOTE = 'Turn these into my savings goals.';
const SCRIBBLE = 'rings · $ saved · on track?';
const MAX_DELTA = 8;

// A narration line that plays while the script acts. Its hold is caught, so a
// take that throws reports its own error instead of the hold's rejection.
const sayOver = (d, id, o = {}) => { const p = d.say(id, {wait: false, ...o}); p.catch(() => {}); return p; };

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
const inPageDrag = async (d, pts, ms, {from = 0, upTo} = {}) => {
  if (!from) await d.moveTo(pts[0].x, pts[0].y, {ms: 110});
  const z = d.uiZoom;
  await d.cf().evaluate(([P, dur, zz, f0, end]) => new Promise((done) => {
    const cv = window.__devtool_sketch.state.canvas;
    const pe = (type, p) => cv.dispatchEvent(new PointerEvent(type, {clientX: p.x / zz, clientY: p.y / zz, pointerId: 1,
      pointerType: 'mouse', isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, pressure: 0.5, bubbles: true, cancelable: true}));
    const stage = (p) => { try { parent.__agntStage.move(p.x, p.y); } catch (e) { /* no stage */ } };
    if (!f0) pe('pointerdown', P[0]);
    const N = end === null ? P.length - 1 : end;
    const t0 = performance.now();
    let last = f0;
    const step = () => {
      const u = Math.min(1, (performance.now() - t0) / dur);
      const k = f0 + Math.round(u * (N - f0));
      for (let i = last + 1; i <= k; i++) pe('pointermove', P[i]);
      if (k > last) stage(P[k]);
      last = k;
      if (u < 1) requestAnimationFrame(step);
      else { if (end === null) pe('pointerup', P[P.length - 1]); done(); }
    };
    requestAnimationFrame(step);
  }), [pts, ms, z, from, upTo === undefined ? null : upTo]);
  const lastPt = pts[upTo === undefined ? pts.length - 1 : upTo];
  await d.page.mouse.move(lastPt.x, lastPt.y);
  d.pointer = lastPt;
};

// Several strokes in one round trip (the hook: no pause between loops). Each
// stroke: {pts, ms, from}; a stroke with from > 0 continues a press already
// down. Calls onStroke(i) in Node after the whole run (for marks).
const inPageStrokes = (d, strokes, gapMs = 90, {cursor = true} = {}) => d.cf().evaluate(([S, zz, gap, showCur]) => new Promise((done) => {
  const cv = window.__devtool_sketch.state.canvas;
  const pe = (type, p) => cv.dispatchEvent(new PointerEvent(type, {clientX: p.x / zz, clientY: p.y / zz, pointerId: 1,
    pointerType: 'mouse', isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, pressure: 0.5, bubbles: true, cancelable: true}));
  const stage = (p) => { if (!showCur) return; try { parent.__agntStage.move(p.x, p.y); } catch (e) { /* no stage */ } };
  const times = [];
  let si = 0;
  const run = () => {
    if (si >= S.length) { done(times); return; }
    const {pts: P, ms: dur, from: f0 = 0} = S[si];
    if (!f0) { stage(P[0]); pe('pointerdown', P[0]); }
    const t0 = performance.now();
    let last = f0;
    const step = () => {
      const u = Math.min(1, (performance.now() - t0) / dur);
      const k = f0 + Math.round(u * (P.length - 1 - f0));
      for (let i = last + 1; i <= k; i++) pe('pointermove', P[i]);
      if (k > last) stage(P[k]);
      last = k;
      if (u < 1) { requestAnimationFrame(step); return; }
      pe('pointerup', P[P.length - 1]);
      times.push(Math.round(performance.now()));
      si++;
      setTimeout(run, gap);
    };
    requestAnimationFrame(step);
  };
  run();
}), [strokes, d.uiZoom, gapMs, cursor]);

const inChrome = (d, fn, arg) => d.page.evaluate(fn, arg);
const chromeBox = async (loc) => {
  const b = await loc.first().boundingBox();
  if (!b) throw new Error('chrome element not visible');
  return {x: b.x, y: b.y, width: b.width, height: b.height};
};

const scrollToGoals = (d) => d.cf().evaluate(() => {
  const g = document.querySelector('#goals');
  const y = Math.round(g.getBoundingClientRect().top + scrollY - 14);
  scrollTo(0, y);
  return y;
});

// A hand-drawn loop: a circle with a little wobble that overlaps its start.
const loop = (cx, cy, r, n = 26) => {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const a = -Math.PI * 0.6 + (i / n) * Math.PI * 2.08;
    const k = 1 + 0.025 * Math.sin(i * 1.7);
    pts.push({x: cx + Math.cos(a) * r * k, y: cy + Math.sin(a) * r * k});
  }
  return pts;
};

const CIRCLES = `JSON.stringify(window.__devtool_sketch.toJSON().elements.filter(function(e){return e.type==='ellipse'}).map(function(e){
  return {x:Math.round(e.x), y:Math.round(e.y), w:Math.round(Math.abs(e.width)), h:Math.round(Math.abs(e.height))};
}).sort(function(a,b){return a.x-b.x}))`;

// What sits under each circle on the live page.
const UNDER = `JSON.stringify(window.__devtool_sketch.toJSON().elements.filter(function(e){return e.type==='ellipse'}).map(function(e){
  var x = e.x + e.width/2, y = e.y + e.height/2;
  var hit = document.elementsFromPoint(x, y).filter(function(n){for(var a=n;a;a=a.parentElement){if(String(a.id).indexOf('__dev')===0)return false}return n.tagName !== 'CANVAS'})[0];
  var c = hit && (hit.closest('#goals-empty') || hit);
  return c ? {sel: c.tagName.toLowerCase() + (c.id ? '#' + c.id : ''), text: (c.innerText||'').trim().split('\\n')[0].slice(0, 30)} : null;
}))`;

const VERDICTS = `JSON.stringify((window.__devtool_sketch.compareInfo()||{boxes:[]}).boxes.map(function(b){
  return {status:b.status, delta:b.delta, text:b.text, selector:b.selector||''}; }))`;

export async function setup(d) {
  seed();
  await reload(d);
  await d.cf().evaluate(([ink]) => {
    const s = window.__devtool_sketch.state;
    s.strokeColor = ink; s.strokeWidth = 7; s.fontSize = 30; s.roughness = 1;
  }, [INK]);
  await scrollToGoals(d);
  // Sketch mode through the panel's Sketch button (the real flow, which wires
  // Done to attach the sketch to the next message), then the pen.
  await inChrome(d, () => window.__devtool.indicator.togglePanel(true));
  await d.sleep(500);
  await d.page.locator('button.__devtool-tool-btn', {hasText: 'Sketch'}).first().click();
  await d.cf().waitForFunction(() => window.__devtool_sketch.state.isActive, undefined, {timeout: 5000});
  await d.cf().evaluate(() => window.__devtool_sketch.setTool('freedraw'));
  await d.sleep(400);
  // Park the cursor where the first loop starts, so frame 0 is mid-gesture.
  const e = await d.box('#goals-empty');
  const col = (e.width - 2 * 18 * 1.5) / 3;
  const r = 75 * 1.5;
  const cy = e.y + 24 * 1.5 + r;
  const centers = [0, 1, 2].map((i) => ({x: e.x + i * (col + 18 * 1.5) + col / 2, y: cy}));
  // Frame 0 is mid-stroke: the first loop is already 40% drawn.
  const L0 = loop(centers[0].x, centers[0].y, r);
  const head = Math.round(L0.length * 0.4);
  await d.moveTo(L0[0].x, L0[0].y, {ms: 0});
  await inPageDrag(d, L0, 300, {upTo: head});
  await d.hideCursor();
  return {centers, r, empty: e, head};
}

export default async function run(d) {
  const cf = d.cf();
  const {centers, r, empty, head} = d.prep;
  const SY = await scrollToGoals(d);

  // 1. Ink from frame 0: three loops, each snapping to an ellipse.
  const vo1 = sayOver(d, 'n1');
  // All three loops in one go (frame 0 is mid-stroke), with a tick as each closes.
  const L = centers.map((c) => loop(c.x, c.y, r));
  // The ink is drawn in page coordinates, so the camera can ease in on the
  // panel while it goes down; the cursor sits this out (it would trail the
  // moving picture) and comes back for the note.
  await d.hideCursor();
  const pushed = d.push('#goals', {scale: 1.1, ms: 2400, pad: 40});
  const closed = await inPageStrokes(d, [{pts: L[0], ms: 420, from: head}, {pts: L[1], ms: 650}, {pts: L[2], ms: 650}], 120, {cursor: false});
  for (const t of closed) d.sfx('tick', {offsetMs: t - closed[closed.length - 1]});
  await pushed;
  await d.unfocus({ms: 700});
  d.pointer = L[2][L[2].length - 1];
  await d.page.mouse.move(d.pointer.x, d.pointer.y);
  const nEll = await cf.evaluate(() => window.__devtool_sketch.state.elements.filter((e) => e.type === 'ellipse').length);
  if (nEll !== 3) throw new Error(`expected 3 circles (closed loops → ellipses), got ${nEll}`);

  await vo1;

  // 2. The scribbled note, under the circles.
  const vo2 = sayOver(d, 'n2');
  await cf.evaluate(() => window.__devtool_sketch.setTool('text'));   // T
  await d.click({x: centers[1].x - 150, y: centers[1].y + r + 26, width: 1, height: 1}, {ms: 240, after: 100, sfx: false});
  await d.page.keyboard.type(SCRIBBLE, {delay: 34});
  await d.page.keyboard.press('Enter');
  await cf.evaluate(() => window.__devtool_sketch.setTool('select'));
  // Name the product on screen as the voice does, for viewers with no context.
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3600, sfx: false});
  await d.hideCursor();
  await d.push('#goals', {scale: 1.06, ms: 3200, pad: 40}); // keeps moving under the intro
  await vo2;
  await d.unfocus({ms: 500});

  // 3. Done → agnt's panel with the sketch chip; one line; Send.
  await d.click('#__devtool-sketch-done', {ms: 420, after: 350});
  d.sfx('pop');
  d.beat('chip');
  const vo3 = sayOver(d, 'n3');
  await d.sleep(600);
  await d.click(await chromeBox(d.page.locator('#__devtool-message')), {frame: 'chrome', ms: 300, sfx: false});
  await d.page.keyboard.type(NOTE, {delay: 28});
  await d.sleep(200);
  await d.click(await chromeBox(d.page.locator('button', {hasText: 'Send'})), {frame: 'chrome', ms: 360, after: 400});
  d.sfx('whoosh');
  await vo3;
  await inChrome(d, () => window.__devtool.indicator.togglePanel(false));
  await d.hideCursor();

  // 4. The AI's side: the message and agnt's digest of the sketch.
  const vo4 = sayOver(d, 'n4');
  const plog = await proxylog(d.env, {types: ['panel_message'], limit: 5});
  const pm = (plog.entries || []).map((e) => e.panel_message).filter(Boolean).pop();
  if (!pm) throw new Error('panel message never reached the proxy log');
  const att = (pm.attachments || []).find((a) => a.type === 'sketch');
  if (!att) throw new Error('the panel message carries no sketch attachment');
  const circles = await execJSON(d, CIRCLES);
  if (circles.length !== 3) throw new Error('expected 3 circles, got ' + JSON.stringify(circles));
  const clauses = String(att.summary || '').replace(/^\d+ shapes?: /, '').split(/;\s*(?=\d+\)\s)/).map((c) => c.replace(/^\d+\)\s*/, ''));
  const rowClause = (clauses.find((c) => /^row of 3/.test(c)) || '').match(/^row of 3 [^(]*\([^)]*\)( inside [^—;]+)?/);
  if (!rowClause) throw new Error('agnt did not read the circles as one row: ' + att.summary);
  const nm = String(att.summary || '').match(/note:? "([^"]+)"/);
  const noteClause = nm && `note "${nm[1]}"`;
  if (!noteClause) throw new Error('the scribbled note is missing from the digest: ' + att.summary);
  const under = await execJSON(d, UNDER);
  if (under.length !== 3 || under.some((u) => !u || u.sel !== 'div#goals-empty')) throw new Error('the circles are not all in #goals-empty: ' + JSON.stringify(under));

  const log = [];
  const show = async (...lines) => { log.push(...lines); await d.hud(log, {pos: 'lane', maxLines: 14}); };
  await d.lane(700, {reflow: false, side: 'right'});
  await show({t: 'call', s: 'proxylog  panel_message'}, {t: 'user', s: pm.message.split('\n')[0]});
  await d.sleep(500);
  await show({t: 'ok', s: 'sketch: ' + rowClause[0]}, {t: 'ok', s: noteClause.replace(/ over .*$/, '')});
  await d.sleep(500);
  await show({t: 'call', s: 'proxy exec  elementsFromPoint(each circle)'},
    {t: 'ok', s: `under all 3: ${under[0].sel} "${under[0].text}"`});
  await vo4;

  // 5. The data and the edit.
  const vo5 = sayOver(d, 'n5');
  const res = await fetch(new URL('/api/goals', d.env.PROXY_URL));
  if (!res.ok) throw new Error('GET /api/goals → ' + res.status);
  const goals = await res.json();
  await show({t: 'call', s: 'GET /api/goals'},
    {t: 'out', s: goals.map((g) => `${g.name} ${Math.round(100 * g.saved / g.target)}%`).join(' · ')});
  await d.sleep(600);
  const D = Math.round(circles.reduce((a, c) => a + (c.w + c.h) / 2, 0) / circles.length);
  const css = fs.readFileSync(path.join(GOALS_STAGE, 'goals.css'), 'utf8');
  const ringRule = '.ring { position: relative; width: 150px; height: 150px; }';
  if (!css.includes(ringRule)) throw new Error('goals.css: ring rule changed');
  fs.writeFileSync(path.join(APP, 'goals.css'), css.replace(ringRule, `.ring { position: relative; width: ${D}px; height: ${D}px; } /* from the sketch */`));
  fs.copyFileSync(path.join(GOALS_STAGE, 'goals.js'), path.join(APP, 'goals.js'));
  const idx = path.join(APP, 'index.html');
  let html = fs.readFileSync(idx, 'utf8');
  const swap = (a, b) => { if (html.split(a).length !== 2) throw new Error('edit: anchor missing or ambiguous: ' + a.slice(0, 50)); html = html.replace(a, b); };
  const emptyHtml = html.match(/ *<div class="empty" id="goals-empty">[\s\S]*?<\/div>\n/);
  if (!emptyHtml) throw new Error('edit: #goals-empty not found in index.html');
  swap(emptyHtml[0], '        <div class="goal-list" id="goal-list"></div>\n');
  swap('<h2 id="goals-title">Goals</h2>\n', '<h2 id="goals-title">Goals</h2>\n          <span class="muted" id="goals-sum"></span>\n');
  swap('<link rel="stylesheet" href="styles.css">\n', '<link rel="stylesheet" href="styles.css">\n  <link rel="stylesheet" href="goals.css">\n');
  swap('<script type="module" src="app.js"></script>\n', '<script type="module" src="app.js"></script>\n  <script type="module" src="goals.js"></script>\n');
  fs.writeFileSync(idx, html);
  await show({t: 'call', s: 'Write goals.js · goals.css'},
    {t: 'ok', s: `+ one ring per goal · Ø ${Math.round(D / 1)}px, from your circles`},
    {t: 'call', s: 'Edit index.html'},
    {t: 'err', s: '- <div class="empty" id="goals-empty">'},
    {t: 'ok', s: '+ <div class="goal-list" id="goal-list">'});
  await vo5;

  // 6. Reload full frame: the rings fill, and agnt ghosts the sketch back.
  await d.unhud();
  await d.lane(0, {reflow: false});
  await d.agentExec('setTimeout(function(){location.reload()},30); "reloading"');
  await d.sleep(350);
  await cf.waitForFunction(() => !!(window.__devtool && window.__devtool_core && window.__devtool_core.isConnected()), undefined, {timeout: 15000});
  await d.cf().evaluate((y) => scrollTo(0, y), SY);
  await d.cf().waitForSelector('#__devtool-sketch-ghost .sk-ghost-tag', {timeout: 8000});
  d.sfx('chime');
  d.beat('ghost');
  const vo6 = sayOver(d, 'n6');
  const verdicts = await execJSON(d, VERDICTS);
  const bad = verdicts.filter((v) => v.status !== 'built' || !(v.delta <= MAX_DELTA));
  if (verdicts.length !== 3 || bad.length) throw new Error('ghost verdicts: ' + JSON.stringify(verdicts));
  console.log('  verdicts', verdicts.map((v) => v.text).join(' | '));
  const pcts = await d.cf().evaluate(() => [...document.querySelectorAll('.ring-pct')].map((e) => parseInt(e.textContent, 10)));
  if (pcts.join() !== '77,75,35') throw new Error('rings show ' + pcts.join());
  await d.focus({x: empty.x - 20, y: empty.y - 60, width: empty.width + 40, height: 340 * 1.5}, {scale: 1.45, ms: 700});
  d.mark('verdict');
  await vo6;

  // 7. agnt's own Compare toggle, then the finished panel.
  const vo7 = sayOver(d, 'n7');
  await d.unfocus({ms: 600});
  await cf.waitForFunction(() => !document.getElementById('__devtool-sketch-ghost'), undefined, {timeout: 8000}).catch(() => {});
  const toggle = '#__devtool-sketch-compare-toggle';
  await d.click(toggle, {ms: 420, after: 900});
  await d.click(toggle, {ms: 200, after: 300});
  await d.hideCursor();
  await vo7;
  // The tagline's first word lands on the last shot; the cut to the card is
  // the pause before "Draw it."
  const vo8 = sayOver(d, 'n8a', {breathMs: 0}).then((r) => { d.mark('tagline'); return r; }); // cut on the voice, not the push
  await d.push('#goals', {scale: 1.08, ms: 2400, pad: 40});
  await vo8;
}
