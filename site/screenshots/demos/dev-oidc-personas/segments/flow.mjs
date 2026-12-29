// Persona handoffs, narrated, on Harbor Desk: an equipment request flow with
// three people (Riley asks, Morgan approves, Sam ships). The app signs in
// through agnt's dev OIDC issuer with test users from the project's
// .agnt.kdl; the browser is Riley (default-persona).
//
// The developer stays on Riley's request page the whole time:
//   1. asks Claude, in agnt's panel, for the other people's steps;
//   2. the scripted Claude reads the panel message from the proxy log and
//      writes two handoff files into the proxy's project (.agnt/handoffs);
//   3. the developer starts a note for IT, then opens agnt's persona chip:
//      "Other people" lists both handoffs, filled in for request 42;
//   4. Approve as Morgan: agnt signs Morgan in through the app's own login
//      and approves; the page (polling) updates, the note is untouched and
//      the header still says Riley;
//   5. Claude runs Ship as Sam through the same endpoint its devauth tool
//      uses; the page shows Shipped;
//   6. the proxy log holds both runs as persona_handoff diagnostics.
// The take throws unless each of those holds in the real app and the real
// proxy log.
import fs from 'node:fs';
import path from 'node:path';
import {proxylog, proxyPath} from './ai.mjs';
import {seed} from '../seed.mjs';
import {fitWords} from '../../../engine/lib/util.mjs';

const ASK = "Add Morgan's approval and Sam's shipping as handoffs, so I can stay on Riley's page.";
const NOTE = 'Please leave it at reception, desk 4B.';
const APPROVE = {
  label: 'Approve as Morgan', persona: 'morgan', client: 'desk-web', page: '/requests/{id}',
  requests: [{method: 'POST', path: '/api/requests/{id}/approve', body: {note: 'budget OK'}}],
};
const SHIP = {
  label: 'Ship as Sam', persona: 'sam', client: 'desk-web', page: '/requests/{id}',
  requests: [{method: 'POST', path: '/api/requests/{id}/ship', body: {note: 'courier booked'}}],
};

const sayOver = (d, id, o = {}) => { const p = d.say(id, {wait: false, ...o}); p.catch(() => {}); return p; };
const inChrome = (d, fn, arg) => d.page.evaluate(fn, arg);
const chromeBox = async (loc) => {
  const b = await loc.first().boundingBox();
  if (!b) throw new Error('chrome element not visible');
  return {x: b.x, y: b.y, width: b.width, height: b.height};
};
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
const openPanel = async (d) => {
  if (await panelOpen(d)) return;
  await d.click(await chromeBox(d.page.locator('#__devtool-indicator')), {frame: 'chrome', ms: 520, after: 400});
  if (!(await panelOpen(d))) { await inChrome(d, () => window.__devtool.indicator.togglePanel(true)); await d.sleep(400); }
  if (!(await panelOpen(d))) throw new Error('the agnt panel did not open');
};
const closePanel = async (d) => { await inChrome(d, () => window.__devtool.indicator.togglePanel(false)); await d.sleep(250); };
const reqState = (d) => d.cf().evaluate(() => ({
  status: (document.getElementById('status') || {}).textContent || '',
  who: (document.querySelector('.me b') || {}).textContent || '',
  note: (document.getElementById('note') || {}).value || '',
  path: location.pathname,
}));
const waitStatus = async (d, want, ms = 8000) => {
  const t0 = Date.now();
  let s;
  while (Date.now() - t0 < ms) {
    s = await reqState(d);
    if (s.status === want) return s;
    await d.sleep(150);
  }
  throw new Error('the request page never showed "' + want + '": ' + JSON.stringify(s));
};

export async function setup(d) {
  seed(); // empties .agnt/handoffs, rewrites .agnt.kdl
  const up = `http://127.0.0.1:${d.env.UPSTREAM_PORT}/__reset`;
  const r = await fetch(up, {method: 'POST'});
  if (!r.ok) throw new Error('reset: ' + r.status);
  await d.cf().waitForFunction(() => /^\/requests\/42$/.test(location.pathname) && !!document.querySelector('.me b'), undefined, {timeout: 30000});
  await d.cf().evaluate(() => location.reload());
  await d.sleep(500);
  await d.cf().waitForFunction(() => !!(window.__devtool && window.__devtool_core && window.__devtool_core.isConnected()), undefined, {timeout: 15000});
  const s = await reqState(d);
  if (s.who !== 'Riley' || s.status !== 'Waiting for Morgan (manager)') throw new Error('not Riley on a fresh request: ' + JSON.stringify(s));
  await closePanel(d);
  return {};
}

export default async function run(d) {
  const cf = d.cf();
  const dir = path.join(await proxyPath(d.env), '.agnt', 'handoffs');
  if (!fs.existsSync(dir)) throw new Error('no handoff directory in the proxy\'s project: ' + dir);

  // 1. Context, on motion: the flow and its three people.
  await d.hideCursor();
  const vo0 = sayOver(d, 'n0');
  const drift = d.push('#steps', {scale: 1.08, ms: 20000, pad: 60});
  await vo0;
  const vo0b = sayOver(d, 'n0b');
  await drift;
  await vo0b;
  await d.unfocus({ms: 500});

  // 2. agnt, named.
  const vo1 = sayOver(d, 'n1');
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'middle', holdMs: 3800, sfx: false});
  await vo1;

  // 3. agnt's dev sign-in: the persona chip in agnt's panel says Riley.
  d.beat('signin');
  const vo2 = sayOver(d, 'n2');
  await d.sleep(1600);
  await openPanel(d);
  const chip = d.page.locator('.__devtool-persona-button');
  await chip.first().waitFor({state: 'visible', timeout: 8000});
  const chipText = (await chip.first().textContent()).trim();
  if (chipText !== 'as: Riley') throw new Error('persona chip reads "' + chipText + '"');
  const cb = await chromeBox(chip);
  await d.sleep(4300); // the pointer lands as the voice names Riley
  await d.moveTo(cb.x + cb.width / 2, cb.y + cb.height / 2, {ms: 900});
  await vo2;

  // 4. The ask, in agnt's panel.
  d.beat('ask');
  const vo3 = sayOver(d, 'n3');
  await d.sleep(1300);
  await d.click(await chromeBox(d.page.locator('#__devtool-message')), {frame: 'chrome', ms: 360, sfx: false});
  await d.page.keyboard.type(ASK, {delay: 34});
  await d.click(await chromeBox(d.page.locator('button.__devtool-send')), {frame: 'chrome', ms: 380, after: 350});
  d.sfx('whoosh');
  await vo3;
  await closePanel(d);
  await d.hideCursor();

  // 5. Claude's side: the message from the proxy log, then two handoff files.
  d.beat('files');
  const vo4 = sayOver(d, 'n4');
  let pm = null;
  for (let i = 0; i < 40 && !pm; i++) {
    const plog = await proxylog(d.env, {types: ['panel_message'], limit: 5});
    pm = (plog.entries || []).map((e) => e.panel_message).filter((m) => m && String(m.message || '').includes('handoffs')).pop() || null;
    if (!pm) await d.sleep(250);
  }
  if (!pm) throw new Error('the panel message never reached the proxy log');
  const log = [];
  const show = async (...lines) => { log.push(...lines); await d.hud(log, {pos: 'lane', maxLines: 16, title: 'Claude · via agnt'}); };
  await d.lane(720, {ms: 500, fit: 'scale'});
  await show({t: 'call', s: 'read your message'}, {t: 'user', s: fitWords(pm.message, 70)});
  await d.sleep(1700);
  fs.writeFileSync(path.join(dir, 'approve.json'), JSON.stringify(APPROVE, null, 2) + '\n');
  await show({t: 'call', s: 'Write .agnt/handoffs/approve.json'}, {t: 'ok', s: '+ as morgan: POST /api/requests/{id}/approve'});
  await d.sleep(2600);
  fs.writeFileSync(path.join(dir, 'ship.json'), JSON.stringify(SHIP, null, 2) + '\n');
  await show({t: 'call', s: 'Write .agnt/handoffs/ship.json'}, {t: 'ok', s: '+ as sam: POST /api/requests/{id}/ship'});
  await vo4;
  await d.unhud();
  await d.lane(0, {ms: 500});

  // 6. Meanwhile, Riley's note for IT: a draft that must survive.
  const vo5a = sayOver(d, 'n5a');
  await d.sleep(300);
  await d.click('#note', {ms: 520, after: 200});
  await d.page.keyboard.type(NOTE, {delay: 30});
  await vo5a;

  // 7. The persona chip: Other people, ready for request 42.
  d.beat('people');
  const vo5 = sayOver(d, 'n5');
  await openPanel(d);
  await d.click(await chromeBox(chip), {frame: 'chrome', ms: 460, after: 500});
  const row = (name) => d.page.locator(`.__devtool-handoff[data-handoff="${name}"]`);
  await row('approve').first().waitFor({state: 'visible', timeout: 6000});
  for (const [name, who] of [['approve', 'Morgan'], ['ship', 'Sam']]) {
    const meta = (await row(name).locator('.__devtool-handoff-meta').first().textContent()).trim();
    if (!meta.startsWith(who + ' (test persona)') || !meta.includes('/api/requests/42/')) throw new Error(name + ' row is not ready for request 42: ' + meta);
  }
  const ab = await chromeBox(row('approve').locator('.__devtool-handoff-run'));
  await d.moveTo(ab.x + 40, ab.y + ab.height / 2, {ms: 500});
  await vo5;

  // 8. Approve as Morgan.
  d.beat('approve');
  const vo6 = sayOver(d, 'n6');
  await d.sleep(500);
  await d.click(ab, {frame: 'chrome', ms: 300, after: 200});
  const st = row('approve').locator('.__devtool-handoff-status');
  for (let i = 0; i < 60; i++) {
    const t = ((await st.first().textContent()) || '').trim();
    if (t.startsWith('✓')) break;
    if (t.startsWith('✗')) throw new Error('approve handoff failed: ' + t);
    await d.sleep(200);
  }
  const done = ((await st.first().textContent()) || '').trim();
  if (!done.startsWith('✓')) throw new Error('approve handoff never finished: ' + done);
  const after = await waitStatus(d, 'Approved · waiting for IT');
  if (after.who !== 'Riley' || after.note !== NOTE || after.path !== '/requests/42') throw new Error('the developer\'s page changed: ' + JSON.stringify(after));
  await vo6;
  await closePanel(d);
  await d.hideCursor();
  d.mark('approved');
  d.beat('approved');
  const vo6b = sayOver(d, 'n6b');
  await d.sleep(1100);
  await d.label('#status', 'approved by Morgan, live', {tone: 'good', only: true});
  await d.sleep(4600);
  await d.label('#note', 'your draft, untouched', {tone: 'good'});
  await vo6b;
  await d.clearLabels();

  // 9. Claude runs Ship as Sam, the way its devauth tool does.
  const vo7 = sayOver(d, 'n7');
  log.length = 0;
  await d.lane(720, {ms: 500, fit: 'scale'});
  await show({t: 'call', s: 'devauth  handoff ship  page /requests/42'});
  await d.sleep(2600); // Shipped lands with the voice
  const origin = `http://127.0.0.1:${d.env.PROXY_PORT}`;
  const res = await fetch(origin + '/__agnt/oidc/handoff', {method: 'POST', headers: {Origin: origin, 'content-type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({name: 'ship', page: '/requests/42'})});
  const out = await res.json().catch(() => ({}));
  if (!res.ok || !out.ok) throw new Error('ship handoff failed: ' + res.status + ' ' + JSON.stringify(out));
  await show({t: 'ok', s: fitWords(out.message, 74)});
  const shipped = await waitStatus(d, 'Shipped');
  if (shipped.who !== 'Riley' || shipped.note !== NOTE) throw new Error('the developer\'s page changed: ' + JSON.stringify(shipped));
  await vo7;

  // 10. The receipts: both runs in agnt's proxy log.
  d.mark('shipped');
  d.beat('shipped');
  const vo8 = sayOver(d, 'n8');
  const diag = await proxylog(d.env, {types: ['diagnostic'], limit: 50});
  const runs = (diag.entries || []).map((e) => e.diagnostic).filter((g) => g && g.event === 'persona_handoff');
  if (runs.length < 2) throw new Error('expected two persona_handoff entries in the proxy log, got ' + runs.length);
  await d.sleep(1200);
  await show({t: 'call', s: 'read the page’s diagnostics'});
  for (const g of runs.slice(-2)) await show({t: 'out', s: fitWords(g.message, 74)});
  await d.sleep(1200);
  await vo8;

  // 11. Tagline.
  await d.unhud();
  await d.lane(0, {ms: 500});
  const vo9 = sayOver(d, 'n9a', {breathMs: 0});
  await d.push('#steps', {scale: 1.08, ms: 2400, pad: 60});
  await vo9;
  d.mark('tagline');
  await d.sleep(600);
}
