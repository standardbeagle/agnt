// Navigate → investigate → fix (v11). A customer disputes an invoice total.
// The user says so in agnt's panel (a real panel_message); the scripted AI
// reads it from the proxy log, drives the running app two pages deep with real
// PROXY EXEC navigation (agnt's panel logs each hop as a step, and its agent
// spotlight rings what the AI looks at), measures the invoice on the page,
// follows the extra $450 through the captured API response to billing.mjs,
// edits that source (the upstream re-imports out/.work/billing.mjs per
// request), reloads and runs the same measurement, which the panel turns into
// "Verified · diff 450 → 0". Every value on screen is read back live; the take
// throws when a claim the narration makes does not hold.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {proxylog, execJSON, reload} from './agent.mjs';
import {hideButton} from '../../hero-pulse-ops/segments/agnt.mjs';

const demoDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SRC = path.join(demoDir, 'app', 'billing.mjs');
const WORK = path.join(demoDir, 'out', '.work', 'billing.mjs');
const NOTE = 'Halyard says the total on INV-1042 is wrong. Find out why.';
const LANE = 600;

const usd = (n) => '$' + n.toLocaleString('en-US');

// The AI's check on the invoice page: line items against the total due. One
// compact answer, so agnt's panel can compare two runs ("diff" is a problem
// count), and it names #totalbar first, so the spotlight rings the total.
const MEASURE = `JSON.stringify((function(){
  var bar = document.querySelector('#totalbar');
  var c = function(s){ return Math.round(parseFloat(String(s).replace(/[$,]/g,''))*100)/100; };
  var items = [].map.call(document.querySelectorAll('#items td.li'), function(td){ return c(td.textContent); });
  var sum = items.reduce(function(a,b){return a+b}, 0);
  var total = c(bar.querySelector('#total').textContent);
  return {lines: items.length, sum: sum, total: total, diff: total - sum};
})())`;

// Real navigation through the proxy (the deferred-assign form of the daemon's
// navigate). agnt's panel logs it as "Opened <path>".
const goto = async (d, p, selector) => {
  const navJS = `(function(){var h=location.href;setTimeout(function(){location.assign(${JSON.stringify(p)});},0);return {navigating:true,from:h};})()`;
  for (let attempt = 0; attempt < 3; attempt++) {
    await d.cf().waitForFunction(() => window.__devtool && window.__devtool_core && window.__devtool_core.isConnected(), undefined, {timeout: 15000});
    await d.agentExec(navJS);
    const arrived = await d.page.waitForFunction((pp) => {
      const f = document.querySelector('iframe#__devtool_content_frame');
      try { return f && f.contentWindow && f.contentWindow.location.pathname === pp; } catch (e) { return false; }
    }, p, {timeout: 8000}).then(() => true).catch(() => false);
    if (arrived) break;
  }
  await d.cf().waitForFunction((sel) => !!document.querySelector(sel), selector, {timeout: 15000});
  await d.cf().waitForFunction(() => window.__devtool && window.__devtool_core && window.__devtool_core.isConnected(), undefined, {timeout: 15000});
};

// A close-up on agnt's real panel: the stage camera moves the app only, so
// the panel is magnified in place, anchored at its corner; 1 restores it.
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

// Keep agnt's indicator (and its receipt capsule) clear of a left lane. The
// engine's lane() does this when the indicator has a stored position; this
// covers the case where it has none yet.
const clearIndicator = (d, w) => d.page.evaluate((lw) => {
  const s = window.__devtool_indicator && window.__devtool_indicator.state;
  const bug = s && s.bug;
  if (!bug) return null;
  const r = bug.getBoundingClientRect();
  if (r.left >= lw + 8) return r.left;
  const k = bug.offsetWidth ? r.width / bug.offsetWidth : 1;
  const left = parseFloat(getComputedStyle(bug).left) || 0;
  bug.style.transition = 'left 400ms cubic-bezier(.65,0,.35,1)';
  const x = left + (lw + 24 - r.left) / k;
  bug.style.left = x + 'px';
  if (s.position) s.position = {x, y: s.position.y};
  return x;
}, w);

export async function setup(d) {
  fs.mkdirSync(path.dirname(WORK), {recursive: true});
  fs.copyFileSync(SRC, WORK);
  await reload(d);
  return {};
}

export default async function run(d) {
  try { await take(d); } catch (e) { console.error('  TAKE ERROR:', e && e.stack || e); throw e; }
}

async function take(d) {
  const log = [];
  const show = async (...lines) => { log.push(...lines); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 22}); };
  const call = (s) => ({t: 'call', s});
  const out = (s) => ({t: 'out', s});

  // --- the report, from the page -----------------------------------------------
  // Context first (this video is often seen alone), on a slow drift. The page is
  // full, so agnt's round button would sit on the invoice; the panel is the subject.
  const showButton = await hideButton(d);
  const vo1 = d.say('n1', {wait: false});
  await d.push('.kpis', {scale: 1.05, ms: 6000, wait: true});
  await vo1;
  // Name the product on screen as the voice does, for viewers with no context.
  const vo1a = d.say('n1a', {wait: false});
  await d.unfocus({ms: 900, wait: false});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3800, sfx: false});
  await vo1a;
  const vo1b = d.say('n1b', {wait: false});
  await showButton(); // the panel is hidden with it
  await d.page.evaluate(() => window.__devtool.indicator.togglePanel(true));
  await d.sleep(450);
  await panelZoom(d, 1.6);
  await d.sleep(700);                // let the zoom settle before clicking into it
  await d.click('#__devtool-message', {frame: 'chrome', ms: 300});
  // Word by word: per-key typing is slow under the recorder; the words still
  // land one at a time, readable on the magnified panel.
  for (const w of NOTE.split(/(?<= )/)) { await d.page.keyboard.insertText(w); await d.sleep(70); }
  await d.sleep(200);
  await d.click(d.page.locator('button', {hasText: 'Send'}).first(), {frame: 'chrome', ms: 350, after: 200});
  await vo1b;
  await d.hold('read the receipt', 600);

  // --- the AI picks it up --------------------------------------------------------
  const vo2 = d.say('n2', {wait: false});
  await panelZoom(d, 1, 300);
  await d.sleep(300);
  await d.page.evaluate(() => window.__devtool.indicator.togglePanel(false));
  await hideButton(d);
  await d.hideCursor();
  await d.lane(LANE, {ms: 700});
  await clearIndicator(d, LANE);
  let pm = null;
  for (let i = 0; i < 20 && !pm; i++) {
    const plog = await proxylog(d.env, {types: ['panel_message'], limit: 5});
    pm = (plog.entries || []).map((e) => e.panel_message).filter(Boolean).pop();
    if (!pm) await d.sleep(250);
  }
  if (!pm) throw new Error('panel message never reached the proxy log');
  await show(call('read the page message'), {t: 'user', s: pm.message.split('\n')[0]});
  await vo2;

  // --- hop 1: the invoice list -------------------------------------------------
  const vo3 = d.say('n3', {wait: false});
  await show(call('navigate /invoices'));
  await goto(d, '/invoices', '#invoice-list');
  d.sfx('tick');
  const row = await d.cf().evaluate(() => {
    const r = document.querySelector('tr[data-id="INV-1042"]');
    return {status: r.querySelector('.chip').textContent, total: r.querySelector('.num').textContent};
  });
  await d.focus('tr[data-id="INV-1042"]', {pad: 40, ms: 600, wait: false});
  await d.agentExec(`__devtool.inspect('tr[data-id="INV-1042"]')`);
  await show(out(`INV-1042 · ${row.status} · ${row.total}`));
  await vo3;

  // --- hop 2: the invoice ------------------------------------------------------
  const vo4 = d.say('n4', {wait: false});
  await show(call('navigate /invoices/INV-1042'));
  await d.unfocus({ms: 300, wait: false});
  await goto(d, '/invoices/INV-1042', '#total');
  d.sfx('tick');
  await d.cf().waitForFunction(() => /\$/.test(document.getElementById('total')?.textContent || ''), undefined, {timeout: 10000});
  await d.focus('#sheet', {pad: 30, ms: 700});
  d.beat('invoice');
  await vo4;

  // --- measure on arrival --------------------------------------------------------
  const vo5 = d.say('n5', {wait: false});
  await show(call('measure line items vs total'));
  const m0 = await execJSON(d, MEASURE);
  if (!(m0.diff > 0)) throw new Error('narration says the total is wrong; diff ' + JSON.stringify(m0));
  await d.sleep(2000);
  await show(out(`line items  ${usd(m0.sum)}`));
  await d.sleep(2600); // the voice gets to the total
  await show({t: 'err', s: `total due   ${usd(m0.total)}  +${usd(m0.diff)}`});
  await d.label('#totalbar', `says ${usd(m0.total)} · should be ${usd(m0.sum)}`, {tone: 'bad', side: 'bottom'});
  const over = await d.cf().evaluate((diff) => {
    const tds = [...document.querySelectorAll('#items td.li')];
    const i = tds.findIndex((td) => Math.round(parseFloat(td.textContent.replace(/[$,]/g, ''))) === diff);
    return i;
  }, m0.diff);
  await vo5;
  const vo5b = d.say('n5b', {wait: false});
  await d.sleep(3000);
  if (over >= 0) await d.label(`#li-${over}`, `the same ${usd(m0.diff)}, again?`, {tone: 'warn', side: 'top'});
  d.sfx('thud');
  await vo5b;

  // --- the API already sent it → the source ------------------------------------
  const vo6 = d.say('n6', {wait: false});
  await d.clearLabels();
  await show({t: 'note', s: ''}, call('read GET /api/invoices/INV-1042'));
  const hlog = await proxylog(d.env, {types: ['http'], url_pattern: '/api/invoices/INV-1042', limit: 5});
  const h = (hlog.entries || []).map((e) => e.http).filter(Boolean).pop();
  if (!h) throw new Error('API call never reached the proxy log');
  const body = JSON.parse(h.response_body || '{}');
  if (body.total !== m0.total) throw new Error(`narration says the API sent the page's total; API ${body.total}, page ${m0.total}`);
  await d.sleep(4500); // the voice asks first, then the log answers
  await show({t: 'warn', s: `"subtotal": ${body.subtotal}, "total": ${body.total}`}, out('the server sent it: not the page'));
  await vo6;

  const vo7 = d.say('n7', {wait: false});
  const lines = fs.readFileSync(WORK, 'utf8').split('\n');
  const ln = lines.findIndex((l) => /const total =/.test(l));
  if (!/overage/.test(lines[ln] || '')) throw new Error('billing.mjs lost the overage line');
  await show(call('search billing.mjs for total'));
  await d.sleep(2200);
  await show({t: 'err', s: `billing.mjs:${ln + 1}`}, {t: 'err', s: '  total = subtotal + overage'},
    out('overage is already a line item'));
  await vo7;

  // --- fix, reload, the same measurement ---------------------------------------
  const vo8 = d.say('n8', {wait: false});
  const before = lines[ln];
  lines[ln] = '  const total = subtotal; // overage is already a line item';
  lines.splice(ln - 1, 1);
  fs.writeFileSync(WORK, lines.join('\n'));
  await show({t: 'note', s: ''}, call('edit billing.mjs'), {t: 'err', s: '- total = subtotal + overage'}, {t: 'ok', s: '+ total = subtotal'});
  if (before === lines[ln - 1]) throw new Error('edit: no change');
  await d.sleep(1500);
  await show(call('reload, measure again'));
  await d.focus('#line-items', {pad: 24, ms: 600, wait: false});
  await reload(d);
  await d.cf().waitForFunction(() => /\$/.test(document.getElementById('total')?.textContent || ''), undefined, {timeout: 10000});
  await d.focus('#line-items', {pad: 24, ms: 300});
  const m1 = await execJSON(d, MEASURE);
  if (m1.diff !== 0 || m1.sum !== m0.sum) throw new Error('narration says the total now matches: ' + JSON.stringify(m1));
  await show({t: 'ok', s: `total due   ${usd(m1.total)}  matches`});
  d.sfx('chime');
  d.beat('fixed');
  await d.hold('the corrected total', 1400);
  await vo8;

  // --- back where the customer looks ---------------------------------------------
  const vo9 = d.say('n9', {wait: false});
  await d.unfocus({ms: 400, wait: false});
  await show(call('navigate /invoices'));
  await goto(d, '/invoices', '#invoice-list');
  const row1 = await d.cf().evaluate(() => document.querySelector('tr[data-id="INV-1042"] .num').textContent);
  if (row1 !== usd(m1.total)) throw new Error(`list shows ${row1}, expected ${usd(m1.total)}`);
  await d.focus('tr[data-id="INV-1042"]', {pad: 40, ms: 600, wait: false});
  await d.agentExec(`__devtool.inspect('tr[data-id="INV-1042"]')`);
  await show({t: 'ok', s: `INV-1042 · ${row1}`});
  await vo9;
  // The tagline's first words land on the last shot; the cut to the card is
  // the pause before "hurts."
  const vo10 = d.say('n10a', {wait: false, breathMs: 0});
  await d.label('tr[data-id="INV-1042"] .num', `now ${row1}`, {tone: 'good', side: 'top'});
  await vo10;
  await d.sleep(600); // footage past the line, so the cut is the pause
}
