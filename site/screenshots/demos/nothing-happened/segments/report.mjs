// "Nothing happened." On a dense dispatch board a dispatcher clicks Assign
// driver, nothing happens, and she types two words into agnt's panel. Nothing
// else: no selector, no screenshot, not even which button. The AI works it out
// from what agnt recorded, then fixes the chain of problems on that button.
//
// One take against the real agnt stack. The AI's side is the real `agnt mcp`
// server (segments/mcp.mjs) under a real agent session ("agentSession": true):
//   proxylog panel_message    her message
//   currentpage list          which page, and its error count
//   proxylog interaction      her last click: the element hit and where
//   proxylog http/mutation/error since the click: what followed (nothing)
//   diagnose layout           click-interception + containing-block-trap
//   diagnose click            the named button: obstructed, and by what
//   proxy exec inspect(...)   the culprit's position, stacking and containing block
//   proxy exec .click()       press the button once the layer is gone
//   proxylog error            the TypeError the handler throws
// Every answer on screen is read from those calls, and the take throws when a
// claim the voice makes does not hold. Source edits go to the working copy
// (out/live/app) the upstream serves; ./app is never touched.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {startMCP} from './mcp.mjs';
import {hideButton} from '../../hero-pulse-ops/segments/agnt.mjs';

const demoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIVE = path.join(demoDir, 'out', 'live', 'app');
const LANE = 600;
const REPORT = 'nothing happened';

const TOASTS_DIV = '    <div id="toasts" class="toasts" aria-live="polite"></div>\n';
const BAD_ZONE = 'const nearby = DRIVERS.filter((d) => d.zone === o.zone);';
const GOOD_ZONE = 'const nearby = DRIVERS.filter((d) => d.zone.toLowerCase() === o.zone.toLowerCase());';

const edit = (file, from, to) => {
  const p = path.join(LIVE, file);
  const s = fs.readFileSync(p, 'utf8');
  const n = s.split(from).length - 1;
  if (n !== 1) throw new Error(`edit ${file}: old text matched ${n} times: ${from.slice(0, 60)}`);
  fs.writeFileSync(p, s.replace(from, () => to));
};
const lineOf = (file, needle) => fs.readFileSync(path.join(LIVE, file), 'utf8').split('\n').findIndex((l) => l.includes(needle)) + 1;

// A close-up on agnt's real panel (as vhs-spiral): the stage camera moves the
// app only, so the panel is magnified in place; 1 restores it.
const panelZoom = (d, s, ms = 600) => d.page.evaluate(([k, t]) => {
  const root = (window.__devtoolGetMountRoot && window.__devtoolGetMountRoot()) || document;
  const p = root.getElementById ? root.getElementById('__devtool-panel') : document.getElementById('__devtool-panel');
  if (!p) return false;
  const r = p.getBoundingClientRect();
  const fit = Math.min(k, (innerHeight - 40) / r.height, (innerWidth * 0.6) / r.width);
  p.style.transformOrigin = (r.left < innerWidth / 2 ? 'left ' : 'right ') + (r.top > innerHeight / 3 ? 'bottom' : 'top');
  p.style.transition = 'transform ' + t + 'ms cubic-bezier(.3,0,.2,1)';
  p.style.transform = k === 1 ? '' : 'scale(' + fit + ')';
  return fit;
}, [s, ms]);

const ready = (d) => d.cf().waitForFunction(() => document.body && document.body.dataset.ready === '1'
  && !!(window.__devtool && window.__devtool_core && window.__devtool_core.isConnected()), undefined, {timeout: 15000});

export async function setup(d) {
  if (!d.session) throw new Error('this take needs "agentSession": true');
  const sock = d.env.AGNT_SOCKET || process.env.AGNT_SOCKET;
  const mcp = startMCP({cwd: demoDir, env: {AGNT_SOCKET: sock, AGNT_SESSION_CODE: d.session.code}});
  await mcp.init();
  await ready(d);
  // The board as the dispatcher left it: ORD-2481 open in the drawer.
  const open = await d.cf().evaluate(() => document.getElementById('d-id').textContent);
  if (open !== 'ORD-2481') throw new Error('the drawer should show ORD-2481; it shows ' + open);
  // Start from an empty log so "her last click" is the one in this take.
  const c = await mcp.call('proxylog', {proxy_id: d.env.PROXY_ID, action: 'clear'});
  if (c.isError) throw new Error('proxylog clear: ' + c.text);
  await d.moveTo(1000, 520, {ms: 0});
  return {mcp};
}

export default async function run(d) {
  const {mcp} = d.prep;
  const PID = d.env.PROXY_ID;
  const log = [];
  const show = async (...lines) => { log.push(...lines); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 17}); };

  // --- the AI's tools: real MCP calls --------------------------------------------
  const tool = async (name, args) => {
    const r = await mcp.call(name, args);
    if (r.isError) throw new Error(`${name} ${JSON.stringify(args).slice(0, 120)}: ${r.text.slice(0, 300)}`);
    return r;
  };
  const proxylog = async (filter) => {
    const r = await tool('proxylog', {proxy_id: PID, raw: true, limit: 50, ...filter});
    const out = r.structured || JSON.parse(r.text);
    return (out.entries || []).map((e) => ({type: e.type, ts: e.timestamp, data: JSON.parse(e.data)}));
  };
  const exec = async (code) => {
    const r = await tool('proxy', {action: 'exec', id: PID, code});
    const m = String(r.structured?.message || r.text);
    if (r.structured && r.structured.success === false) throw new Error('proxy exec failed: ' + m);
    const v = (/Result: ([\s\S]*)\nDuration:/.exec(m) || [])[1];
    if (v === undefined) throw new Error('proxy exec: no result in ' + m.slice(0, 200));
    try { return JSON.parse(v); } catch { return v; }
  };
  const diagnoseLayout = async () => {
    const r = await tool('diagnose', {action: 'layout', proxy_id: PID, raw: true});
    const raw = r.structured?.raw || JSON.parse(r.text);
    const layout = raw.evidence?.layout || raw.layout || {};
    const f = layout.findings || [];
    console.log('  diagnose layout:', JSON.stringify(f.map((x) => [x.check, x.selector, x.cause, x.cause_property])));
    return f;
  };
  const reload = async () => {
    await tool('proxy', {action: 'exec', id: PID, code: 'setTimeout(function(){location.reload()},30); "reloading"'});
    await d.sleep(500);
    await ready(d);
    // The drawer slides in on load; mid-slide it hangs over the edge, and a
    // layout check would rightly say so.
    await d.cf().evaluate(() => Promise.all(document.getElementById('drawer').getAnimations().map((a) => a.finished)).then(() => true));
  };
  const assignText = () => d.cf().evaluate(() => document.getElementById('assign-driver').textContent.trim());
  const rowState = () => d.cf().evaluate(() => {
    const tr = document.querySelector('tr[data-id="2481"]');
    return tr ? [tr.cells[5].textContent.trim(), tr.cells[6].textContent.trim()] : null;
  });

  // --- 0s: context, on motion -------------------------------------------------------
  // Zoomed in, the button would slide over the table's last row.
  const showButton = await hideButton(d);
  const vo1 = d.say('n1', {wait: false});
  const push = d.push('#drawer', {scale: 1.25, ms: 3600});
  await d.moveTo(1500, 700, {ms: 1400});
  await push;
  await vo1;

  // The click, and nothing.
  const before = await rowState();
  await d.click('#assign-driver', {ms: 500, after: 600});
  d.beat('clicked');
  const vo2 = d.say('n2', {wait: false});
  await d.sleep(500);
  if ((await assignText()) !== 'Assign driver') throw new Error('the voice says nothing happens; the button changed');
  if (JSON.stringify(await rowState()) !== JSON.stringify(before)) throw new Error('the voice says nothing happens; the row changed');
  await d.label('#assign-driver', 'clicked · nothing happens', {tone: 'bad'});
  await d.sleep(1800);
  await d.label('#assign-driver', 'should be: the order goes to a driver', {tone: 'warn', only: true});
  await vo2;
  const vo2b = d.say('n2b', {wait: false});
  await d.clearLabels();
  await d.unfocus({ms: 500});

  // Two words in agnt's panel.
  await showButton();
  await d.page.evaluate(() => window.__devtool.indicator.togglePanel(true));
  await d.sleep(350);
  await panelZoom(d, 1.6);
  await d.sleep(500);
  await d.click('#__devtool-message', {frame: 'chrome', ms: 400});
  for (const w of REPORT.split(/(?<= )/)) { await d.page.keyboard.insertText(w); await d.sleep(160); }
  await d.sleep(250);
  await d.click(d.page.locator('button', {hasText: 'Send'}).first(), {frame: 'chrome', ms: 300, after: 300});
  await vo2b;

  // --- agnt, named; Claude reads the record -------------------------------------
  const vo3 = d.say('n3', {wait: false});
  await panelZoom(d, 1, 300);
  await d.sleep(300);
  await d.page.evaluate(() => window.__devtool.indicator.togglePanel(false));
  await d.hideCursor();
  await d.lane(LANE, {fit: 'scale'});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3400, sfx: false});
  let msg = null;
  for (let i = 0; i < 40 && !msg; i++) {
    msg = (await proxylog({types: ['panel_message'], limit: 5})).map((e) => e.data.message || '').find((m) => m.includes(REPORT));
    if (!msg) await d.sleep(200);
  }
  if (!msg) throw new Error('her message never reached the proxy log');
  console.log('  panel_message:', JSON.stringify(msg));
  await show({t: 'call', s: 'read her message'}, {t: 'user', s: `"${REPORT}"`});
  await d.sleep(700);
  const pages = (await tool('currentpage', {proxy_id: PID, action: 'list'})).structured?.sessions || [];
  const page = pages.find((p) => p.active) || pages[0];
  if (!page) throw new Error('currentpage listed no page');
  console.log('  currentpage:', JSON.stringify(page));
  await show({t: 'call', s: 'look at the open page'}, {t: 'out', s: `${page.page_title.split(' · ')[0]} · ${page.error_count} errors`});
  await d.sleep(600);

  // Her last click: what it hit, and where.
  let click = null;
  for (let i = 0; i < 30 && !click; i++) {
    const ents = await proxylog({types: ['interaction'], interaction_types: ['click'], limit: 10});
    click = ents.map((e) => ({...e.data.interaction, ts: e.ts})).filter((x) => x && x.target).pop() || null;
    if (!click) await d.sleep(200);
  }
  if (!click) throw new Error('no click in the interaction log');
  console.log('  last click:', JSON.stringify(click));
  const hit = click.target.selector;
  if (hit !== '#toasts') throw new Error('the voice says her click hit the empty toast box; the log says ' + hit);
  if (click.target.text) throw new Error('the voice says the box was empty; it has text: ' + click.target.text);
  const {client_x: cx, client_y: cy} = click.position || {};
  await show({t: 'call', s: 'find her last click'}, {t: 'err', s: `hit div${hit} at (${cx}, ${cy})`}, {t: 'out', s: 'no text, not a control'});
  const since = new Date(Date.parse(click.ts) - 1500).toISOString();
  const after = await proxylog({types: ['http', 'mutation', 'error'], since});
  console.log('  after the click:', JSON.stringify(after.map((e) => e.type)));
  const nReq = after.filter((e) => e.type === 'http').length, nMut = after.filter((e) => e.type === 'mutation').length;
  const nErr = after.filter((e) => e.type === 'error').length;
  if (nReq || nMut || nErr) throw new Error(`the voice says nothing followed the click; ${nReq} requests, ${nMut} mutations, ${nErr} errors`);
  await show({t: 'call', s: 'what followed the click'}, {t: 'out', s: '0 requests, changes or errors'});
  await d.frame(['.d-code', '.d-foot'], {scale: 1.45, ms: 600});
  await vo3;

  const vo4 = d.say('n4', {wait: false});
  await d.label('#toasts', 'her click · an empty, invisible box', {tone: 'bad'});
  d.beat('hit');
  await vo4;

  // --- which button: what is that box covering? ---------------------------------
  const vo5 = d.say('n5', {wait: false});
  await d.clearLabels();
  const f0 = await diagnoseLayout();
  const icpt = f0.find((x) => x.check === 'click-interception' && x.cause === '#toasts');
  const trap = f0.find((x) => x.check === 'containing-block-trap' && x.selector === '#toasts');
  if (!icpt || icpt.selector !== '#assign-driver') throw new Error('the voice says the box covers Assign driver: ' + JSON.stringify(f0));
  if (!trap || trap.cause !== '#drawer' || trap.cause_property !== 'transform') throw new Error('the voice says the drawer transform traps the toasts: ' + JSON.stringify(f0));
  const other = f0.filter((x) => x !== icpt && x !== trap);
  if (other.length) throw new Error('unexplained layout findings on the page: ' + JSON.stringify(other));
  await show({t: 'note', s: ''}, {t: 'call', s: 'diagnose the layout'}, {t: 'err', s: 'click-interception'}, {t: 'out', s: '#toasts covers #assign-driver'});
  const dc = await tool('diagnose', {action: 'click', proxy_id: PID, selector: '#assign-driver', raw: true});
  const dcr = dc.structured?.raw || JSON.parse(dc.text);
  console.log('  diagnose click:', JSON.stringify(dcr).slice(0, 600));
  if (dcr.verdict !== 'obstructed' || dcr.evidence?.atPoint?.selector !== '#toasts') throw new Error('diagnose click does not say #toasts obstructs Assign driver: ' + JSON.stringify(dcr).slice(0, 300));
  await show({t: 'call', s: 'test a click on Assign driver'}, {t: 'err', s: 'obstructed by #toasts'});
  await d.label('#assign-driver', 'she meant Assign driver', {tone: 'warn'});
  d.beat('meant');
  await vo5;

  // Why it is there: the drawer's transform traps the fixed toast area.
  const vo6 = d.say('n6', {wait: false});
  const ins = await exec(`JSON.stringify((function(){var r=__devtool.inspect('#toasts');return {pos:r.position&&r.position.position||r.stacking.position,z:r.stacking.zIndex,trap:r.container&&r.container.trappedBy}})())`);
  console.log('  inspect #toasts:', JSON.stringify(ins));
  if (ins.pos !== 'fixed' || !ins.trap || ins.trap.selector !== '#drawer' || ins.trap.property !== 'transform') throw new Error('inspect does not say fixed, trapped by the drawer transform: ' + JSON.stringify(ins));
  await show({t: 'err', s: 'containing-block-trap'}, {t: 'call', s: 'inspect the toast area'}, {t: 'out', s: `position ${ins.pos} · z-index ${ins.z}`},
    {t: 'out', s: `containing block: ${ins.trap.selector}`}, {t: 'out', s: `(its ${ins.trap.property})`});
  await d.label('#toasts', 'toast area · pinned here by the drawer', {tone: 'bad', only: true});
  d.beat('trap');
  await vo6;

  // --- fix 1: out of the drawer, click-through when empty -------------------------
  const vo7 = d.say('n7', {wait: false});
  await d.clearLabels();
  edit('index.html', TOASTS_DIV, '');
  edit('index.html', '<script src="app.js"></script>', '<div id="toasts" class="toasts" aria-live="polite"></div>\n<script src="app.js"></script>');
  edit('styles.css', '  right: 12px;\n  bottom: 10px;', '  left: 50%;\n  bottom: 64px;\n  transform: translateX(-50%);');
  edit('styles.css', '  z-index: 20;\n}', '  z-index: 20;\n  pointer-events: none;\n}');
  edit('styles.css', '.toast { background', '.toast { pointer-events: auto; background');
  await show({t: 'note', s: ''}, {t: 'call', s: 'Edit index.html'}, {t: 'ok', s: '+ #toasts out of the drawer'},
    {t: 'call', s: 'Edit styles.css'}, {t: 'ok', s: '+ toasts: foot of the board'}, {t: 'ok', s: '+ pointer-events: none'});
  await reload();
  const f1 = await diagnoseLayout();
  if (f1.length) throw new Error('the voice says nothing is in the way now: ' + JSON.stringify(f1));
  await show({t: 'call', s: 'reload, diagnose again'}, {t: 'ok', s: `0 findings  (was ${f0.length})`});
  d.sfx('chime');
  await vo7;

  // --- fix 2: press it through agnt, read the error ---------------------------------
  const vo8 = d.say('n8', {wait: false});
  const t1 = new Date(Date.now() - 500).toISOString();
  await exec("document.getElementById('assign-driver').click(); 'pressed'");
  await show({t: 'call', s: 'press Assign driver'});
  let err = null;
  for (let i = 0; i < 30 && !err; i++) {
    err = (await proxylog({types: ['error'], since: t1})).map((e) => e.data).pop() || null;
    if (!err) await d.sleep(200);
  }
  if (!err) throw new Error('the voice says the handler crashes; no error logged');
  console.log('  error:', JSON.stringify(err));
  const badLine = lineOf('app.js', 'sel.options[sel.selectedIndex].value');
  if (!/TypeError/.test(err.message) || !/reading 'value'/.test(err.message)) throw new Error('unexpected error: ' + err.message);
  const at = Number((/app\.js:(\d+):\d+/.exec(err.stack || '') || [])[1] || err.lineno);
  if (at !== badLine) throw new Error(`error at app.js:${at}, expected ${badLine}`);
  const reqs = (await proxylog({types: ['http'], since: t1, url_pattern: '/api/'})).length;
  if (reqs) throw new Error('the voice says no request went out; ' + reqs);
  const nOpts = await exec("String(document.getElementById('driver-select').options.length)");
  if (Number(nOpts) !== 0) throw new Error('the voice says the driver list is empty; it has ' + nOpts);
  await show({t: 'call', s: 'read the page’s errors'}, {t: 'err', s: "TypeError: reading 'value'"}, {t: 'out', s: `at app.js:${badLine} · 0 requests`},
    {t: 'out', s: '#driver-select: 0 options'});
  d.beat('crash');
  await d.focus('.field', {scale: 1.25, ms: 600, wait: false});
  await d.label('#driver-select', 'driver list: empty', {tone: 'bad', side: 'top'});
  await vo8;

  // --- fix 3: the zone match --------------------------------------------------------
  const vo9 = d.say('n9', {wait: false});
  const zl = lineOf('app.js', BAD_ZONE);
  const zone = await d.cf().evaluate(() => document.getElementById('d-zone').textContent);
  const zones = [...new Set(JSON.parse(fs.readFileSync(path.join(LIVE, 'data', 'drivers.json'), 'utf8')).map((x) => x.zone))];
  if (zone !== 'North' || !zones.includes('north')) throw new Error(`the voice says North vs north; order zone ${zone}, driver zones ${zones}`);
  await show({t: 'note', s: ''}, {t: 'call', s: `Read app.js:${zl}`}, {t: 'out', s: 'd.zone === o.zone'}, {t: 'err', s: `"north" ≠ "North"`});
  await d.sleep(900);
  edit('app.js', BAD_ZONE, GOOD_ZONE);
  await show({t: 'call', s: `Edit app.js:${zl}`}, {t: 'ok', s: '+ compare zones, any case'});
  await reload();
  const n2 = Number(await exec("String(document.getElementById('driver-select').options.length)"));
  if (!(n2 > 0)) throw new Error('the driver list is still empty after the fix');
  await show({t: 'ok', s: `#driver-select: ${n2} drivers`});
  // agnt's own card for the crash sits over the drawer's corner: she closes it.
  const hide = d.page.locator('#__devtool-agentloop [data-role="hide"]');
  for (let i = (await hide.count()) - 1; i >= 0; i--) await d.click(hide.nth(i), {frame: 'chrome', ms: 450, after: 300});
  if (await hide.count()) throw new Error('agnt card still on screen over the button');
  await d.clearLabels();
  await d.label('#driver-select', `${n2} drivers, nearest first`, {tone: 'good'});
  await vo9;

  // --- she clicks again ---------------------------------------------------------------
  await d.clearLabels();
  await hideButton(d);
  await d.lane(0, {ms: 500});
  await d.unhud();
  // The "Card hidden · Undo" row stays 5 s; it sits where the button is.
  for (let i = 0; i < 80 && (await d.page.locator('#__devtool-agentloop', {hasText: 'Card hidden'}).count()); i++) await d.sleep(100);
  if (await d.page.locator('#__devtool-agentloop', {hasText: 'Card hidden'}).count()) throw new Error('the Undo row is still over the button');
  const t2 = new Date(Date.now() - 300).toISOString();
  await d.frame(['.field', '.d-foot'], {scale: 1.3, ms: 500});
  await d.click('#assign-driver', {ms: 500, after: 200});
  d.beat('assigned');
  const vo10 = d.say('n10', {wait: false});
  await d.cf().waitForFunction(() => {
    const tr = document.querySelector('tr[data-id="2481"]');
    return tr && tr.cells[5].textContent.trim() === 'Assigned';
  }, undefined, {timeout: 6000});
  const [st, drv] = await rowState();
  const post = (await proxylog({types: ['http'], since: t2, url_pattern: '/api/orders/2481/assign'})).map((e) => e.data).pop();
  if (!post || post.method !== 'POST' || post.status_code !== 200) throw new Error('the voice says a real request went out: ' + JSON.stringify(post));
  // The button's own change can be logged before the row's: wait for the row.
  const rowChanges = (ms) => ms.filter((m) => /#rows\b/.test((m.target && m.target.selector) || '')).length;
  let muts = [];
  for (let i = 0; i < 20 && !rowChanges(muts); i++) {
    if (i) await d.sleep(200);
    muts = (await proxylog({types: ['mutation'], since: t2})).map((e) => e.data.mutation).filter(Boolean);
  }
  if (!muts.length) throw new Error('the voice says agnt shows the row change; no mutations logged');
  console.log('  after the fix:', st, drv, JSON.stringify(post).slice(0, 200), muts.length, 'mutations');
  console.log('  mutation targets:', JSON.stringify(muts.map((m) => [m.mutation_type, m.target && m.target.selector, m.triggered_by && m.triggered_by.target])));
  const inRows = rowChanges(muts);
  if (!inRows) throw new Error('the voice says agnt shows the row update; no mutation in #rows');
  await d.unfocus({ms: 500});
  await d.lane(LANE, {fit: 'scale'});
  await d.label('tr[data-id="2481"]', `${st} · ${drv}`, {tone: 'good'});
  log.length = 0;
  await show({t: 'call', s: 'read what the click did'}, {t: 'ok', s: `POST …/2481/assign → ${post.status_code}`},
    {t: 'ok', s: `${muts.length} DOM changes · ${inRows} in #rows`});
  const f2 = await diagnoseLayout();
  if (f2.length) throw new Error('layout findings came back: ' + JSON.stringify(f2));
  await show({t: 'call', s: 'diagnose the layout'}, {t: 'ok', s: '0 findings'});
  d.sfx('chime');
  await vo10;

  // The tagline starts on the last shot; the cut to the card is the pause
  // before the last word.
  const vo11 = d.say('n11a', {wait: false, breathMs: 0});
  await d.focus('tr[data-id="2481"]', {scale: 1.35, ms: 2600, wait: false});
  await vo11;
  d.mark('tagline');
  await d.sleep(600);
}
