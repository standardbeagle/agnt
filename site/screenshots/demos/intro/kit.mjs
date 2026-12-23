// Shared by the sales films (intro, vs-browser-access, stop-being-the-messenger,
// point-dont-describe): the Pulse Ops console in a per-demo working copy, the
// real source edits of its story, and the agnt calls the takes make. Every
// value a film prints comes from one of these calls on the live page.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {BEATS} from '../../showcase/pulse-ops/beats.mjs';
import {applyEdits, cards, clearCards, execJSON, incidentsRead, lines, proxylog, reload, swallowDetect, waitFor} from '../hero-pulse-ops/segments/agnt.mjs';
import {fitWords} from '../../engine/lib/util.mjs';

export {applyEdits, cards, clearCards, execJSON, incidentsRead, lines, proxylog, reload, swallowDetect, waitFor};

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
  const work = workDir(demoDir);
  fs.rmSync(work, {recursive: true, force: true});
  fs.mkdirSync(work, {recursive: true});
  const amazing = path.join(SHOWCASE, 'app', 'amazing');
  fs.cpSync(version === 'amazing' ? amazing : path.join(SHOWCASE, 'stages', version), work, {recursive: true});
  // The same place for a panel fixed to the viewport (56 px down, 100vh - 56 px
  // tall), but trapped in <main> it stays mid-page at every viewport height
  // instead of riding up over the header when the terminal lane opens.
  if (version === '00-meh') applyEdits(work, [['styles.css', '.drawer { position: fixed; right: 0; bottom: 0;', '.drawer { position: fixed; right: 0; top: 56px;']]);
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
export const designAudit = (d) => execJSON(d, '__devtool.audit.auditDesign().then(function(r){return {score:r.score,grade:r.grade,n:(r.stats.errors||0)+(r.stats.warnings||0)}})');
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
