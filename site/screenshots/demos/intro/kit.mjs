// Shared by the sales films (intro, vs-browser-access, stop-being-the-messenger,
// point-dont-describe): the Pulse Ops console in a per-demo working copy, the
// real source edits of its story, and the agnt calls the takes make. Every
// value a film prints comes from one of these calls on the live page.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {BEATS} from '../../showcase/pulse-ops/beats.mjs';
import {applyEdits, cards, clearCards, execJSON, hideButton, incidentsRead, lines, proxylog, reload, swallowDetect, waitFor} from '../hero-pulse-ops/segments/agnt.mjs';
import {glidePath} from '../../engine/lib/stage.mjs';
import {fitWords} from '../../engine/lib/util.mjs';

export {applyEdits, cards, clearCards, execJSON, hideButton, incidentsRead, lines, proxylog, reload, swallowDetect, waitFor};

const SHOWCASE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'showcase', 'pulse-ops');
export const LANE = 640;
export const TITLE = 'Claude · via agnt';
export const HOUSE = 'wraps your AI coding tools, adds an augmented view of the browser';
export const call = (s) => ({t: 'call', s});
export const beat = (id) => BEATS.find((b) => b.id === id).edits;

// The fix agnt's content-spill finding names, as in hero-pulse-ops.
export const SPILL_FIX = [
  ['styles.css', 'grid-template-columns: repeat(4, minmax(190px, 1fr));', 'grid-template-columns: repeat(4, minmax(0, 1fr));'],
  ['styles.css', '.chart { width: 560px;', '.chart { width: 100%;'],
];
// The same fix for the films that go on to redesign a tile of the plain
// console: two tiles to a row, so a tile has the width for a larger reading.
export const WRAP_FIX = [
  ['styles.css', SPILL_FIX[0][1], 'grid-template-columns: repeat(2, minmax(0, 1fr));'],
  SPILL_FIX[1],
];

// "Who is on call for this site?" Click a map pin and the map's heading
// answers. It works for a site with an open incident and throws for one
// without: find() returns undefined. Both versions of the app get it.
const ON_CALL_BUG = 'const onCall = (site) => openIncidents.find((i) => i.site === site).owner;';
const ON_CALL_OK = "const onCall = (site) => openIncidents.find((i) => i.site === site)?.owner ?? 'no open incident';";
export const ON_CALL_FIX = [['app.js', ON_CALL_BUG, ON_CALL_OK]];
export const addOnCall = (dir, {fixed = false} = {}) => applyEdits(dir, [
  ['app.js', "$('#inc-count').textContent = incidents.length;", "openIncidents = incidents;\n    $('#inc-count').textContent = incidents.length;"],
  ['app.js', "$('#open-incidents').addEventListener(", `// who is on call for a site: click its pin
let openIncidents = [];
${fixed ? ON_CALL_OK : ON_CALL_BUG}
$('#pins').addEventListener('pointerdown', (e) => {
  const pin = e.target.closest('.pin');
  if (!pin) return;
  const site = pin.firstChild.textContent;
  $('.map-card h2, .map-card .card-head').textContent = \`\${site} · on call: \${onCall(site)}\`;
});

$('#open-incidents').addEventListener(`],
]);
export const mapHeading = (d) => d.cf().evaluate(() => document.querySelector('.map-card h2, .map-card .card-head').textContent);
export const lineOf = (dir, file, needle) => fs.readFileSync(path.join(dir, file), 'utf8').split('\n').findIndex((l) => l.includes(needle)) + 1;

export const workDir = (demoDir) => path.join(demoDir, 'out', '.work', 'app');
// A fresh copy of the generated template ('00-meh'), or of the finished
// console ('amazing').
export function resetWorkCopy(demoDir, version = '00-meh') {
  fs.rmSync(path.join(demoDir, '.agnt', 'designs'), {recursive: true, force: true}); // the last take's Redesign board
  const work = workDir(demoDir);
  fs.rmSync(work, {recursive: true, force: true});
  fs.mkdirSync(work, {recursive: true});
  const amazing = path.join(SHOWCASE, 'app', 'amazing');
  fs.cpSync(version === 'amazing' ? amazing : path.join(SHOWCASE, 'stages', version), work, {recursive: true});
  return work;
}
export function copyAmazing(work) {
  for (const f of ['styles.css', 'app.js', 'index.html']) fs.copyFileSync(path.join(SHOWCASE, 'app', 'amazing', f), path.join(work, f));
}
// Serve the working copy: the showcase upstream reads APP_DIR on every request.
export async function serve(demoDir) {
  process.env.APP_DIR = workDir(demoDir);
  await import(pathToFileURL(path.join(SHOWCASE, 'upstream.mjs')).href);
}

// Both versions: telemetry shown and pins placed.
export const appReady = () => {
  const v = document.querySelector('#t-load .tile-val .v, #t-load .tile-val');
  return !!v && v.textContent.trim() !== '—' && document.querySelectorAll('#pins .pin').length > 0;
};

export const diagnose = (d) => execJSON(d, `(function(){
  function nm(sel){try{var e=sel&&document.querySelector(sel);if(!e)return sel||'';if(e.id)return '#'+e.id;
    var c=(e.getAttribute('class')||'').trim().split(/\\s+/)[0];return e.localName+(c?'.'+c:'')}catch(x){return sel||''}}
  var r=__devtool.diagnoseLayoutIssues();
  return {count:r.count,findings:r.findings.map(function(f){return {check:f.check,el:nm(f.selector),cause:nm(f.cause),prop:f.cause_property}})}})()`);
const ORDER = ['containing-block-trap', 'click-interception', 'content-spill', 'ineffective-zindex', 'clipped-descendant'];
export const groups = (findings) => {
  const g = new Map();
  for (const f of findings) { if (!g.has(f.check)) g.set(f.check, {n: 0, ...f}); g.get(f.check).n++; }
  return [...g.values()].sort((a, b) => ORDER.indexOf(a.check) - ORDER.indexOf(b.check));
};
export const showGroups = async (d, show, gs, gap = 260) => {
  for (const g of gs) {
    await show({t: 'out', s: `${g.check} ×${g.n}`}, {t: 'note', s: `  ${g.el}${g.cause ? ' ← ' + g.cause : ''}${g.prop ? ' · ' + g.prop : ''}`});
    await d.sleep(gap);
  }
};
export const designAudit = (d) => execJSON(d, '__devtool.audit.auditDesign().then(function(r){return {score:r.score,grade:r.grade,problems:(r.stats.errors||0)+(r.stats.warnings||0)}})');
export const drawerRect = (d) => d.cf().evaluate(() => {
  const r = document.querySelector('#drawer').getBoundingClientRect();
  return {left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), width: Math.round(r.width), vw: innerWidth};
});

// A lane log: show() appends, fresh() starts over.
export const laneLog = (d, title = TITLE, maxLines = 18) => {
  const log = [];
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {title, pos: 'lane', maxLines}); };
  return {show, fresh: async (...ls) => { log.length = 0; await show(...ls); }, clear: () => { log.length = 0; }};
};

// The error digest agnt pushes to the session on its own, with the time it
// took from `since` (the moment of the click).
export const nextDigest = async (d, from, since, ms = 12000) => {
  let at = 0;
  const hit = await waitFor(async () => {
    const m = d.session.digests.slice(from).find((x) => /at app\.js:\d+/.test(x.message || ''));
    if (m && !at) at = Date.now();
    return m;
  }, ms, 25);
  if (!hit) throw new Error('no pushed error naming app.js:N reached the session: ' + JSON.stringify(d.session.digests.slice(from)));
  const loc = /at (app\.js:\d+)/.exec(hit.message)[1];
  console.log(`  digest after ${at - since} ms:`, JSON.stringify(hit.message));
  return {text: hit.message, loc, ms: at - since};
};
// What agnt recorded on this page so far, read from its log: the last click by
// the words on the thing clicked, the last answered telemetry call, and how
// many interactions and requests there are in all.
export async function recorded(d) {
  const read = async (type) => (await proxylog(d, {types: [type], omit_bodies: true})).map((e) => e[type]).filter(Boolean);
  const acts = await read('interaction'), http = await read('http');
  const last = (list, ok) => list.filter(ok).sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)).pop();
  const click = last(acts, (a) => a.event_type === 'click' && (a.target?.text || '').trim());
  const feed = last(http, (h) => /\/api\/telemetry/.test(h.url) && h.status_code === 200);
  if (!click || !feed) throw new Error(`the log should hold a click and an answered telemetry call: ${acts.length} interactions, ${http.length} requests`);
  return {click: click.target.text.trim().split('\n')[0], feed: `${feed.method} /api/telemetry · ${feed.status_code}`, acts: acts.length, http: http.length};
}
export const digestLines = (text) => text.replace(/ · pull: \S+/, '').split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 3).map((s) => ({t: 'err', s: fitWords(s, 118)}));

// The person's side: open agnt's panel, pick `target` with the element picker,
// type the message and send. Returns the message as the AI receives it.
const panel = (d, open) => d.page.evaluate((on) => {
  window.__devtool.indicator.togglePanel(on);
  if (on && window.__devtool.indicator.switchTab) window.__devtool.indicator.switchTab('compose');
}, open);
export async function pickElement(d, target, want) {
  await panel(d, true);
  await d.sleep(350);
  await d.click(d.page.locator('.__devtool-compose-bar .__devtool-tool-btn', {hasText: 'Element'}).first(), {frame: 'chrome', ms: 380, after: 250});
  const b = await d.boxOf(target);
  const pad = {x: b.x + 14, y: b.y + 3, width: 4, height: 4}; // its own padding, not a child
  await d.moveTo(pad, {ms: 700});
  await d.sleep(300);
  await d.click(pad, {ms: 150, after: 300});
  const got = await d.page.evaluate(() => {
    const a = window.__devtool_indicator_internal.state.attachments.filter((x) => x.type === 'element').pop();
    return a ? a.data.selector : null;
  });
  if (got !== want) throw new Error(`the pick should attach ${want}; got ${got}`);
}
export async function sendMessage(d, text) {
  await d.click('#__devtool-message', {frame: 'chrome', ms: 380, after: 80});
  for (const w of text.split(/(?<= )/)) { await d.page.keyboard.insertText(w); await d.sleep(100); }
  await d.sleep(200);
  await d.click(d.page.locator('button', {hasText: 'Send'}).first(), {frame: 'chrome', ms: 380, after: 250});
  await panel(d, false);
  await d.hideCursor();
  const msg = await waitFor(async () => (await proxylog(d, {types: ['panel_message'], limit: 5}))
    .map((e) => (e.panel_message && e.panel_message.message) || '').find((m) => m.includes(text)), 8000, 200);
  if (!msg) throw new Error('the message never reached the proxy log');
  console.log('  panel_message:\n' + msg);
  return msg;
}
// The picked element's block of the message, shortened for the screen.
export const elementLines = (msg) => {
  const all = msg.split('\n');
  const at = all.findIndex((l) => /^- Element: `/.test(l));
  if (at < 0) throw new Error('the message carries no element: ' + msg);
  const end = all.findIndex((l, i) => i > at && !/^ {2}/.test(l));
  return all.slice(at, end < 0 ? undefined : end)
    .map((l) => l.replace(/^ {2}/, '').replace(/`ctx_[^`]*`: /g, '').replace(/ `[^`]*>[^`]*`/g, '').replace(/`/g, '').replace(/ {2,}/g, ' '))
    .map((l) => fitWords(l, 78));
};

// A take's own error is printed before it propagates: a narration line still
// playing would otherwise reject first and hide it.
export const guarded = (take) => async (d) => {
  if (!d.session) throw new Error('this take needs "agentSession": true');
  try { await take(d); } catch (e) { console.error('  TAKE ERROR:', (e && e.stack) || e); throw e; }
};
export async function prepare(d) {
  await reload(d, appReady);
  await d.sleep(1200);
  await incidentsRead(d.session.code).catch(() => {});
  await clearCards(d);
  await d.sleep(300);
}
export async function tagline(d, id, target, from, to) {
  const vo = d.say(id, {wait: false, breathMs: 0}).then((r) => { d.mark('tagline'); return r; });
  await d.push(target, {scale: to, ms: 2400});
  await vo;
}

// ── Redesign: one tile, designed on the page ──
// The shared scene of the sales films. The Frequency tile is opened in agnt's
// Redesign, its reading is made much larger and its label goes under it, the
// board is sent, and the source edit is built from the values in the message.
// `console` is what differs between the two versions of the app.
const TILE = '#t-freq';
const TILES = ['#t-load', '#t-freq', '#t-renew', '#t-lat'];
export const PLAIN = {reading: 'tile-val', size: 34, to: 64,
  edits: ({S}) => [
    ['styles.css', 'padding: 10px 16px; }\n.tile-label { color', 'padding: 10px 16px; display: flex; flex-direction: column; }\n.tile-label { order: 1; color'],
    ['styles.css', '.tile-val { font-size: 34px;', `.tile-val { font-size: ${S}px;`],
  ],
  lines: ({S}) => [`.tile-val { font-size: ${S}px }`, '.tile-label { order: 1 }']};
export const REBUILT = {reading: 'v', size: 46, to: 70, hugs: true,
  edits: ({S}) => [
    ['styles.css', 'overflow: hidden; min-height: 122px; }\n.tile-label { font', 'overflow: hidden; min-height: 122px; display: flex; flex-direction: column; }\n.tile-label { order: 1; font'],
    ['styles.css', '.tile-val .v { font: 700 46px/.9', `.tile-val .v { font: 700 ${S}px/.9`],
    ['styles.css', '.spark { margin:', '.spark { order: 2; margin:'],
  ],
  lines: ({S}) => [`.tile-val .v { font-size: ${S}px }`, '.tile-label { order: 1 }', '.spark { order: 2 }']};
// The rebuilt tile pins its sparkline to its foot, right below a 46px reading,
// so a larger reading or a label under it would run into the line, on the page
// and in Redesign's copy. Part of the prepared rebuild: the sparkline follows
// the reading instead, and the tile grows.
export const SPARK_FLOW = [['styles.css', '.spark { position: absolute; left: 0; right: 0; bottom: 0; width: 100%; height: 44px;',
  '.spark { margin: 4px -18px 0; width: calc(100% + 36px); height: 44px;']];

// Start line `id` and carry on. `at(s)` waits until s seconds into the line,
// so a move lands on its words; `done` is the end of the line.
export const speak = (d, id, o = {}) => {
  const t0 = d.now(), done = d.say(id, {wait: false, ...o});
  done.catch(() => {});
  return {done, at: (s) => d.sleep(Math.max(0, t0 + s * 1000 - d.now()))};
};

// The box of an element's words, without the empty rest of its line.
export async function textBox(d, sel) {
  const b = await d.box(sel), part = await d.cf().evaluate((q) => {
    const e = document.querySelector(q), r = document.createRange();
    r.selectNodeContents(e);
    return r.getBoundingClientRect().width / e.getBoundingClientRect().width;
  }, sel);
  return {...b, width: b.width * Math.min(1, part)};
}

// A label may cover neither a reading nor a heading that the page shows.
export async function clearTag(d) {
  const tags = await d.page.evaluate(() => {
    const k = window.__agntStage.rectScale();
    return [...document.querySelectorAll('.agnt-tag')].map((t) => { const b = t.getBoundingClientRect(); return {text: t.textContent, x: b.x * k, y: b.y * k, r: b.right * k, b: b.bottom * k}; });
  });
  if (!tags.length) throw new Error('no label to check');
  for (const l of await d.cf().locator('.tile-label, .tile-val, .card-head').all()) {
    if (!(await l.isVisible())) continue;
    const e = await d.box(l), hit = tags.find((t) => e.x < t.r && e.x + Math.min(e.width, 200) > t.x && e.y < t.b && e.y + e.height > t.y);
    if (hit) throw new Error(`the label "${hit.text}" covers "${await l.textContent()}"`);
  }
}

// Name the link state in the header's free space, left of it: a tag below it
// would cover the tiles.
export async function liveLabel(d, text, {tone}) {
  const b = await d.box('#live');
  await d.label('#live', '', {tone});
  await d.label({x: b.x - 12, y: 42, width: b.width, height: 1}, text, {tone, side: 'left', outline: false});
  await clearTag(d);
}

// Name something about the incidents panel in the panel's own empty lower
// half: a tag at its edge would cover the readings behind it.
export async function panelLabel(d, text, {tone, on = '#drawer'}) {
  const b = await d.box('#drawer');
  await d.label(on, '', {tone});
  await d.label({x: b.x + 12, y: d.pane().height * 0.6, width: b.width - 24, height: 1}, text, {tone, side: 'bottom', outline: false});
  await clearTag(d);
}

// The feed repeats the frequency on screen until release(); every other
// reading keeps moving. Point, don't describe and agnt vs browser access were
// filmed when Redesign still refused a component whose text changes. It no
// longer does, so a new take has no need of this.
export async function holdFrequency(d) {
  const url = '**/api/telemetry*';
  const freq = await d.cf().evaluate(() => parseFloat(document.querySelector('#t-freq .tile-val').textContent));
  if (!(freq > 49 && freq < 51)) throw new Error('no frequency to hold: ' + freq);
  const repeat = async (route) => {
    try {
      const response = await route.fetch();
      await route.fulfill({response, json: {...await response.json(), freq}});
    } catch { await route.abort().catch(() => {}); } // the page went away
  };
  await d.page.route(url, repeat);
  // A sample already on its way may still differ: wait for the held one.
  const text = freq.toFixed(3);
  await d.page.waitForResponse(/\/api\/telemetry/, {timeout: 8000});
  await d.page.waitForResponse(/\/api\/telemetry/, {timeout: 8000});
  await d.cf().waitForFunction((t) => document.querySelector('#t-freq .tile-val').textContent.startsWith(t), text, {timeout: 5000});
  return () => d.page.unroute(url, repeat);
}

// Each tile as the browser shows it.
const readTiles = (d, reading) => d.cf().evaluate(([ids, cls]) => ids.map((id) => {
  const t = document.querySelector(id), box = (e) => { const r = e.getBoundingClientRect(); return {top: r.top, bottom: r.bottom, left: r.left, right: r.right}; };
  const num = t.querySelector('.' + cls), label = t.querySelector('.tile-label'), spark = t.querySelector('.spark');
  const words = document.createRange();
  words.selectNodeContents(t.querySelector('.tile-val'));
  return {id, text: num.textContent, size: getComputedStyle(num).fontSize, tile: box(t), value: box(words), line: box(num).bottom, label: box(label), spark: spark && box(spark),
    spill: t.scrollWidth > t.clientWidth + 1 || t.scrollHeight > t.clientHeight + 1, styled: !!t.querySelector('[style]') || t.hasAttribute('style')};
}), [TILES, reading]);
const styles = (work) => ['index.html', 'styles.css', 'app.js'].map((f) => fs.readFileSync(path.join(work, f), 'utf8')).join('\0');

const board = (d) => {
  const cf = d.cf(), ui = cf.locator('[data-agnt-board]');
  return {cf, ui, spot: cf.locator('#__devtool-board-spot'), props: ui.locator('.insp'),
    doc: () => cf.evaluate(() => { const b = window.__devtool_board; return b && b.current() ? JSON.parse(JSON.stringify(b.current())) : null; })};
};
// The board's node for a class of the original, and where it is drawn.
const nodeId = (doc, cls) => {
  const id = Object.keys(doc.redesign.provenance).find((k) => doc.redesign.provenance[k].classes.includes(cls));
  if (!id) throw new Error('the board has no copy of .' + cls);
  return id;
};
const findNode = (n, id) => (n.id === id ? n : (n.children || []).map((c) => findNode(c, id)).find(Boolean));

// d.moveTo counts steps, so a page that is slow to draw stretches a move to
// many times its length. The board redraws at each one: here the clock decides
// where the cursor is, and `ms` holds on a busy machine too.
async function glide(d, x, y, ms) {
  await d.stage();
  const path = glidePath(d.pointer, {x, y}, 60), t0 = d.now();
  for (let i = 0; i < path.length;) {
    i = Math.min(path.length, Math.max(i + 1, Math.ceil((d.now() - t0 + 16) / ms * path.length)));
    const pt = path[i - 1];
    await d.page.mouse.move(pt.x, pt.y);
    await d.page.evaluate(([a, b]) => window.__agntStage.move(a, b), [pt.x, pt.y]);
    d.pointer = pt;
    await d.sleep(6);
  }
  d.pointer = {x, y};
}
async function press(d, target, {ms, ...o}) {
  const b = await d.onCamera(target, o);
  await glide(d, b.x + b.width / 2, b.y + b.height / 2, ms);
  await d.click(target, {...o, ms: 1});
}

// Open agnt's panel by its button, pick the tile in Inspect, choose
// Design > Redesign this element. Resolves once the copy is in the tile's place.
// `pace` below 1 shortens the moves and the rests between them.
export async function openRedesign(d, work, version, {pace = 1} = {}) {
  const cf = d.cf();
  const start = {source: styles(work), tiles: await readTiles(d, version.reading), work, version};
  if (start.tiles.some((t) => t.size !== version.size + 'px')) throw new Error('unexpected tiles to start from: ' + JSON.stringify(start.tiles));
  await press(d, d.page.locator('[aria-label="Toggle agnt developer panel"]'), {frame: 'chrome', ms: 450 * pace, after: 350 * pace});
  const inspect = d.page.locator('.__devtool-compose-bar .__devtool-inspect-btn');
  await inspect.evaluate((e) => e.scrollIntoView({block: 'nearest'})); // a long thread leaves the panel's tools below its fold
  await press(d, inspect, {frame: 'chrome', ms: 400 * pace, after: 150 * pace});
  await panel(d, false);
  const b = await d.boxOf(TILE);
  await press(d, {x: b.x + b.width - 14, y: b.y + 8, width: 1, height: 1}, {ms: 600 * pace, after: 250 * pace});
  const sel = await cf.evaluate(() => window.__devtool_style_editor.getState().selector);
  if (sel !== TILE) throw new Error('Inspect should have the frequency tile; it has ' + sel);
  await press(d, cf.locator('#__devtool-style-design-menu-btn'), {ms: 450 * pace, after: 300 * pace});
  const live = start.tiles.some((t) => t.spark) && await ink(d, TILE + ' .spark');
  await press(d, cf.locator('#__devtool-style-redesign-btn'), {ms: 350 * pace, after: 100 * pace});
  const {spot, doc} = board(d);
  await spot.locator('[data-b]').first().waitFor({timeout: 15000});
  const placed = await cf.evaluate(() => window.__devtool_board.where().state);
  if (placed !== 'placed') throw new Error('the copy is not in the tile’s place: ' + placed);
  start.ids = {reading: nodeId(await doc(), version.reading), label: nodeId(await doc(), 'tile-label')};
  d.beat('board');
  if (live) await realSparkline(d, nodeId(await doc(), 'spark'), live);
  return start;
}
// The opaque pixels of a canvas or of a picture, and their commonest colour.
// The page's own canvas has no size while the copy stands in its place, so it
// is read just before that.
const ink = (d, selector) => d.cf().evaluate(async (q) => {
  const spot = document.querySelector('#__devtool-board-spot'), e = (spot ? spot.shadowRoot : document).querySelector(q);
  if (!e || !/^(img|canvas)$/.test(e.localName)) return {problem: 'neither a picture nor a canvas: ' + (e && e.outerHTML)};
  if (e.decode) await e.decode();
  const c = document.createElement('canvas'), w = c.width = e.naturalWidth || e.width, h = c.height = e.naturalHeight || e.height;
  const x = c.getContext('2d');
  x.drawImage(e, 0, 0);
  const px = x.getImageData(0, 0, w, h).data, seen = {};
  let n = 0;
  for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 200) { n++; const k = [px[i], px[i + 1], px[i + 2]].join(); seen[k] = (seen[k] || 0) + 1; }
  return {w, h, n, color: Object.keys(seen).sort((p, r) => seen[r] - seen[p])[0]};
}, selector);
// The sparkline in the copy is a picture of the page's own: the same ink, not
// the box that stands in for a canvas agnt could not read.
async function realSparkline(d, id, live) {
  const copy = await ink(d, `[data-b="${id}"]`);
  if (copy.problem || copy.w !== live.w || copy.h !== live.h || copy.n < 50 || copy.n < live.n / 2 || copy.color !== live.color) {
    throw new Error('the sparkline in the copy is not the page’s: ' + JSON.stringify({copy, live}));
  }
  console.log('  sparkline in the copy', JSON.stringify({copy, live}));
}

const group = async (d, name) => {
  const {props, cf} = board(d);
  const sum = props.locator('summary', {hasText: new RegExp(`^${name}$`)}).last();
  await sum.waitFor({timeout: 5000});
  await sum.evaluate((e) => e.scrollIntoView({block: 'center'}));
  const g = props.locator('details', {has: cf.locator(`xpath=./summary[normalize-space()="${name}"]`)}).last();
  if (!(await g.evaluate((e) => e.open))) await press(d, sum, {ms: 350, after: 200});
};
// Drag one of the board's sliders with the visible cursor; the value it lands on.
const slide = async (d, prop, to, ms) => {
  const {props} = board(d);
  const s = props.locator(`input[aria-label="Adjust ${prop}"]`), z = d.uiZoom * d.cam.s;
  await s.evaluate((e) => e.scrollIntoView({block: 'center'}));
  await d.sleep(100);
  const b = await d.boxOf(s), v = await s.evaluate((e) => ({now: +e.value, min: +e.min, max: +e.max}));
  if (to > v.max) throw new Error(`${prop}: the slider ends at ${v.max}`);
  const thumb = 16 * z, x = (q) => b.x + thumb / 2 + (b.width - thumb) * (q - v.min) / (v.max - v.min), y = b.y + b.height / 2;
  await glide(d, x(v.now), y, 400);
  await d.page.mouse.down();
  await glide(d, x(to), y, ms);
  await d.page.mouse.up();
  await d.sleep(200);
  return Number(await props.locator(`input[aria-label="${prop}"]`).inputValue());
};

// The reading, much larger. A press on words selects the words, so the plain
// reading is picked beside them, and the rebuilt one, which hugs them, by its
// row in Layers.
export async function enlargeReading(d, start, {pace = 1} = {}) {
  const {spot, props} = board(d), {ids, version} = start;
  const b = await d.boxOf(spot.locator(`[data-b="${ids.reading}"]`));
  await press(d, {x: b.x + b.width * 0.6, y: b.y + b.height / 2, width: 1, height: 1}, {ms: 450 * pace, after: 200 * pace});
  if (version.hugs) {
    const row = props.locator('.tree > div', {hasText: /^span · \d/});
    await row.evaluate((e) => e.scrollIntoView({block: 'center'}));
    await press(d, row, {ms: 350 * pace, after: 200 * pace});
  }
  await selected(d, ids.reading);
  // The tile and its Properties, side by side, fill the picture.
  const p = await d.boxOf(props), t = await d.boxOf(spot), left = Math.max(0, Math.min(p.x, t.x) - 24);
  const wide = Math.max(p.x + p.width, t.x + t.width) + 24 - left, z = 1920 / wide;
  await d.focus({x: left, y: 0, width: wide, height: 980 / z}, {scale: z, ms: 500});
  await group(d, 'Typography');
  start.S = await slide(d, 'font-size', version.to, 1100);
}
const selected = async (d, id) => {
  const got = await board(d).spot.locator('.sel').first().getAttribute('data-b');
  if (got !== id) throw new Error(`${id} should be selected on the board; ${got} is`);
};
// The label, moved under it with the board's own key for that.
export async function moveLabel(d, start) {
  const {spot, ui, doc} = board(d), {ids, version} = start, z = d.uiZoom * d.cam.s;
  const label = spot.locator(`[data-b="${ids.label}"]`), b = await d.boxOf(label);
  await d.click({x: b.x + 84 * z, y: b.y + b.height / 2, width: 1, height: 1}, {ms: 450, after: 150});
  await selected(d, ids.label);
  for (let i = 0; i < (version.hugs ? 1 : 2); i++) {
    await d.page.keyboard.press('Alt+ArrowDown');
    d.sfx('pop');
    await d.sleep(260);
  }
  const root = (await doc()).root, kids = root.children.map((c) => c.id), at = kids.indexOf(ids.label);
  const over = kids.findIndex((k) => findNode(findNode(root, k), ids.reading));
  if (at < 0 || over < 0 || at <= over) throw new Error('the label should come after the reading: ' + JSON.stringify(kids));
  await d.sleep(250);
  await d.click(ui.locator('button[aria-label="Close Properties"]'), {ms: 350, after: 50, sfx: false});
  await d.unfocus({ms: 500});
}
// Nothing has changed yet: not the source, not the other three tiles.
export async function onlyTheCopy(d, start) {
  if (styles(start.work) !== start.source) throw new Error('the source changed before anything was sent');
  const now = await readTiles(d, start.version.reading);
  if (now.some((t) => t.id !== TILE && t.size !== start.version.size + 'px')) throw new Error('another tile changed: ' + JSON.stringify(now));
}

// Send to AI, the Before and After review, and Send again. Resolves to the
// message as the AI receives it.
export async function sendRedesign(d, start, {read = 1200} = {}) {
  const {cf, ui, doc} = board(d), {S, version, ids} = start;
  await onlyTheCopy(d, start);
  const design = await doc(), reading = findNode(design.root, ids.reading);
  if (reading.style.fontSize !== `${S}px`) throw new Error(`the board says ${reading.style.fontSize}, the slider ${S}`);
  await d.click(cf.locator('button:visible', {hasText: 'Send to AI'}).first(), {ms: 450, after: 100});
  const review = ui.locator('.review');
  await review.locator('.drawing').nth(1).waitFor({timeout: 15000});
  d.beat('review');
  const text = await review.innerText();
  for (const part of [`3 changed elements`, `${version.size}px → ${S}px`, 'Moved from 1st to ']) {
    if (!text.includes(part)) throw new Error(`the review does not list "${part}": ` + text);
  }
  await d.sleep(read);
  await d.click(review.locator('footer button', {hasText: 'Send to AI'}), {ms: 400, after: 100});
  d.sfx('whoosh');
  const msg = await waitFor(async () => (await proxylog(d, {types: ['panel_message'], limit: 5}))
    .map((e) => (e.panel_message && e.panel_message.message) || '').find((m) => m.startsWith('Redesign ')), 10000, 100);
  if (!msg) throw new Error('the redesign never reached the proxy log');
  console.log('  redesign message:\n' + msg);
  const line = (cls) => msg.split('\n').find((l) => l.startsWith('- s') && l.includes(`classes ["${cls}"]`)) || '';
  const size = /font-size "(\d+)px" → "(\d+)px"/.exec(line(version.reading));
  if (!size || +size[1] !== version.size || +size[2] !== S) throw new Error('the message lacks the reading’s old and new size: ' + line(version.reading));
  const moved = /moved s1\[0\] → s1\[\d\]/.exec(line('tile-label'));
  if (!moved) throw new Error('the message does not say the label moved: ' + line('tile-label'));
  await panel(d, false);
  await d.hideCursor();
  return {msg, size: +size[2],
    lines: [`.${version.reading === 'v' ? 'tile-val .v' : version.reading}  ${size[0].replace(/"/g, '')}`, '.tile-label  moved under the reading']};
}
// The live reading went on changing under the copy, and none of that is in what
// was sent: the changes are the reading's size and the label's move, with the
// reading's own move that follows from it.
export async function onlyYourEdits(d, start, sent) {
  const was = start.tiles.find((t) => t.id === TILE).text, now = (await readTiles(d, start.version.reading)).find((t) => t.id === TILE).text;
  if (now === was) throw new Error('the reading should have kept changing; it still says ' + was);
  const changes = sent.msg.split('\n').filter((l) => /^- s\d+ \|/.test(l)).map((l) => l.replace(/^- s\d+ \|.*?\] \| /, ''));
  const moves = changes.filter((c) => /^moved s1\[\d\] → s1\[\d\]$/.test(c)), sizes = changes.filter((c) => /^base font-size "\d+px" → "\d+px"( \(source [^)]*\))?$/.test(c));
  if (changes.length !== 3 || moves.length !== 2 || sizes.length !== 1 || !sent.msg.includes(': 3 changed nodes (2 structure, 1 style).')) {
    throw new Error('the message should carry the size and the move, nothing else: ' + JSON.stringify(changes));
  }
  if (sent.msg.includes(now)) throw new Error('the message carries the new reading ' + now);
  if (start.tiles.some((t) => t.spark) && (!/1 live canvas shown as a still picture/.test(sent.msg) || /shown as a placeholder/.test(sent.msg))) throw new Error('the message does not call the sparkline a live canvas');
  console.log('  only the edits were sent', JSON.stringify({was, now, changes}));
}
// The stand-in for Claude's edit: prepared, but its values are the message's.
export const applyRedesign = (start, sent) => applyEdits(start.work, start.version.edits({S: sent.size}));
// All four tiles, from the source alone, on the full-width page.
export async function checkRedesign(d, start, sent) {
  const {version} = start;
  const left = await d.cf().evaluate(() => !!document.querySelector('#__devtool-board-spot, [data-agnt-board], [data-agnt-board-replace], #__devtool_overrides'));
  if (left) throw new Error('the reloaded page still carries the board');
  const now = await readTiles(d, version.reading);
  for (const t of now) {
    const ok = t.size === `${sent.size}px` && t.label.top >= t.line - 1 && !t.spill && !t.styled && t.value.right <= t.tile.right - 8 && t.label.bottom <= t.tile.bottom - 4 &&
      (!t.spark || t.label.bottom <= t.spark.top + 2);
    if (!ok) throw new Error('a tile does not match the design: ' + JSON.stringify(t));
  }
  if (sent.size < version.size * 1.4) throw new Error('that is not much larger: ' + sent.size);
  const moved = await d.cf().waitForFunction(([ids, cls, was]) => {
    window.__seen = window.__seen || new Set();
    ids.forEach((id, i) => { if (document.querySelector(`${id} .${cls}`).textContent !== was[i]) window.__seen.add(id); });
    return window.__seen.size === ids.length;
  }, [TILES, version.reading, now.map((t) => t.text)], {timeout: 12000}).catch(() => null);
  if (!moved) throw new Error('the readings stopped updating');
  if ((await diagnose(d)).count !== 0) throw new Error('the redesign broke the layout: ' + JSON.stringify((await diagnose(d)).findings));
  console.log('  redesign verified', JSON.stringify(now.map((t) => [t.id, t.size])));
}
