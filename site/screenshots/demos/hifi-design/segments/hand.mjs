// The user's hand in this demo: agnt's panel, the sketch dock and the drawing,
// through the real UI. Points are CSS px of the content frame.
export const sayOver = (d, id, o = {}) => { const p = d.say(id, {wait: false, ...o}); p.catch(() => {}); return p; };
export const inChrome = (d, fn, arg) => d.page.evaluate(fn, arg);
export const chromeBox = async (loc) => {
  const b = await loc.first().boundingBox();
  if (!b) throw new Error('chrome element not visible: ' + loc);
  return {x: b.x, y: b.y, width: b.width, height: b.height};
};
export const rectOf = (d, sel) => d.cf().evaluate((s) => {
  const el = document.querySelector(s);
  if (!el) throw new Error('no ' + s);
  const r = el.getBoundingClientRect();
  return {x: r.left, y: r.top, w: r.width, h: r.height};
}, sel);

// A stroke: pointer events on the sketch canvas, timed inside the page so a
// loaded recorder cannot stall the ink, with the visible cursor following.
export const stroke = async (d, pts, ms) => {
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
  const end = pts[pts.length - 1];
  await d.page.mouse.move(end.x * z, end.y * z);
  d.pointer = {x: end.x * z, y: end.y * z};
};
export const line = (a, b, n = 14) => Array.from({length: n + 1}, (_, k) => {
  const u = k / n, e = u * u * (3 - 2 * u);
  return {x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e};
});
export const drawBox = async (d, r, ms = 500) => { await stroke(d, line({x: r.x, y: r.y}, {x: r.x + r.w, y: r.y + r.h}), ms); d.sfx('tick'); await d.sleep(80); };
export const at = (d, x, y) => ({x: x * d.uiZoom, y: y * d.uiZoom, width: 1, height: 1});
export const write = async (d, x, y, text) => {
  await d.click(at(d, x, y), {ms: 260, after: 90, sfx: false});
  await d.page.keyboard.type(text, {delay: 22});
  await d.page.keyboard.press('Enter');
  await d.sleep(110);
};
export const tool = (d, id) => d.click('#__devtool-tool-' + id, {ms: 300, after: 70});
// More → a tool that lives in its popover (Pin, Eraser).
export const moreTool = async (d, label) => {
  await d.click('#__devtool-sketch-more', {ms: 320, after: 220});
  await d.click(d.cf().locator('#__devtool-sketch button:visible', {hasText: label}).first(), {ms: 300, after: 120});
};

const panelOpen = async (d) => {
  await d.sleep(150);
  return inChrome(d, () => {
    const i = window.__devtool_indicator;
    if (i && i.state && typeof i.state.isExpanded === 'boolean') return i.state.isExpanded;
    const root = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document;
    const p = root.querySelector('#__devtool-panel');
    return !!p && getComputedStyle(p).visibility !== 'hidden' && p.getBoundingClientRect().height > 0;
  });
};
export const closePanel = (d) => inChrome(d, () => window.__devtool.indicator.togglePanel(false));
// Open agnt's panel with a click on its button; under the recorder the click
// does not always land, so make sure through the indicator's own API.
export const openPanel = async (d) => {
  if (await panelOpen(d)) return;
  await d.click(await chromeBox(d.page.locator('#__devtool-indicator')), {frame: 'chrome', ms: 520, after: 380});
  if (!(await panelOpen(d))) { await inChrome(d, () => window.__devtool.indicator.togglePanel(true)); await d.sleep(400); }
  if (!(await panelOpen(d))) throw new Error('the agnt panel did not open');
};
export const sketching = (d, on = true) => d.waitFor((want) => window.__devtool_sketch.state.isActive === want, on, {timeout: 6000});
export const openSketch = async (d) => {
  await openPanel(d);
  await d.click(await chromeBox(d.page.locator('button.__devtool-tool-btn', {hasText: 'Sketch'})), {frame: 'chrome', ms: 420, after: 250});
  await sketching(d);
  await d.sleep(200);
};
export const attach = async (d) => {
  await d.click('#__devtool-sketch-done', {ms: 420, after: 400});
  d.sfx('pop');
  await sketching(d, false);
};
export const typeMessage = async (d, text) => {
  await d.click(await chromeBox(d.page.locator('#__devtool-message')), {frame: 'chrome', ms: 300, sfx: false});
  await d.page.keyboard.type(text, {delay: 26});
  await d.sleep(200);
};
export const send = async (d) => {
  await d.click(await chromeBox(d.page.locator('button.__devtool-send')), {frame: 'chrome', ms: 360, after: 420});
  d.sfx('whoosh');
  await closePanel(d);
  await d.hideCursor();
};
export const chips = (d) => inChrome(d, () => {
  const root = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document;
  return [...root.querySelectorAll('.__devtool-chip')].map((c) => c.textContent.trim());
});
export const laneLog = (d, opts = {}) => {
  const log = [];
  return async (...lines) => { log.push(...lines); await d.hud(log, {pos: 'lane', maxLines: 16, ...opts}); };
};
export const cut = (s, n = 74) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
// Replace each [from, to] once in a source text; a missing or repeated anchor fails the take.
export const swap = (src, pairs) => pairs.reduce((s, [from, to]) => {
  if (s.split(from).length !== 2) throw new Error('edit: anchor missing or ambiguous: ' + from.slice(0, 60));
  return s.replace(from, () => to);
}, src);

// The recorder enlarges agnt's panel with CSS zoom, which a browser does not do,
// and that scales the open menu's fixed coordinates a second time. Put the menu
// back where agnt places it without the zoom: 6px above its button.
const menuAtButton = (d) => inChrome(d, () => {
  const root = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document;
  const menu = root.querySelector('.__devtool-tools-menu'), b = root.querySelector('button.__devtool-tools-btn').getBoundingClientRect();
  const z = menu.currentCSSZoom || 1, h = menu.getBoundingClientRect().height;
  if (z === 1) return;
  menu.style.left = b.left / z + 'px';
  menu.style.top = Math.max(8, (b.top - h) / z - 6) + 'px';
});
// agnt's panel → Tools → Design board: the board opens on the user's click.
// The take throws unless that click is what opened the editor.
export const openBoard = async (d) => {
  const editor = () => d.cf().evaluate(() => {
    const h = document.querySelector('[data-agnt-board]');
    return {open: !!(window.__devtool_board && window.__devtool_board.isOpen()), stage: !!(h && h.shadowRoot && h.shadowRoot.querySelector('.stage'))};
  });
  await openPanel(d);
  await d.click(await chromeBox(d.page.locator('button.__devtool-tools-btn')), {frame: 'chrome', ms: 420, after: 60});
  await menuAtButton(d);
  await d.sleep(300);
  const before = await editor();
  if (before.open || before.stage) throw new Error('the board was open before the click: ' + JSON.stringify(before));
  await d.click(await chromeBox(d.page.locator('.__devtool-tools-menu button.__devtool-tool-btn', {hasText: 'Design board'})), {frame: 'chrome', ms: 420, after: 300});
  await d.waitFor(() => !!(window.__devtool_board && window.__devtool_board.isOpen()), undefined, {timeout: 6000});
  const after = await editor();
  if (!after.open || !after.stage) throw new Error('Tools → Design board did not open the editor: ' + JSON.stringify(after));
  console.log('  Tools → Design board', JSON.stringify({before, after}));
  await d.sleep(300);
};
// The board editor lives in an open shadow root in the page.
export const B = (d, sel, opts) => d.cf().locator('[data-agnt-board] ' + sel, opts);
export const bclick = async (d, loc, o = {}) => {
  const l = loc.first();
  await l.scrollIntoViewIfNeeded();
  await d.click(l, {ms: 380, after: 220, ...o});
};
// Read the editor: fn runs in the page with the board's shadow root.
export const inBoard = (d, fn, arg) => d.cf().evaluate(([src, a]) => (0, eval)('(' + src + ')')(document.querySelector('[data-agnt-board]').shadowRoot, a), [fn.toString(), arg]);
export const boardToast = (d, re) => d.waitFor((s) => {
  const h = document.querySelector('[data-agnt-board]');
  return !!h && new RegExp(s).test(h.shadowRoot.textContent);
}, re.source, {timeout: 20000});
// Put text into an editor field the way a person does: click, select all, type, Enter.
export const fill = async (d, loc, text) => {
  await bclick(d, loc, {after: 80});
  await d.page.keyboard.press('Control+A');
  await d.page.keyboard.type(text, {delay: 24});
  await d.page.keyboard.press('Enter');
  d.sfx('tick');
  await d.sleep(160);
};
