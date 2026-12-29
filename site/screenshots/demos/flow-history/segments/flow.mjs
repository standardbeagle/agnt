// "Every page. Every API call." (flow-history, Pro). Ledgerline, a three-page
// React order desk with its own API, is walked under agnt's flow recorder: the
// real `flow` MCP tool (licence gate included) is called through `agnt mcp`.
// The report's findings — N+1, duplicate, computable, React render storms — are
// read from the tool's own output; the AI's four fixes are real edits to the
// working copy (fixes.mjs); the flow is recorded again and the tool's compare
// proves the drop. The take throws when any claim the narration makes does
// not hold: the four finding kinds, hundreds of renders a second, 18 → 4 API
// calls, every finding fixed.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {APP, resetApp} from '../upstream.mjs';
import {FIXES, applyFix} from '../fixes.mjs';
import {startMCP} from './mcp.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(here, '../out/.work/project');
const LANE = 660;

const log = [];
const show = async (d, ...lines) => { log.push(...lines); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 17}); };
const waitAsync = async (pred, ms, step = 120) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = await pred(); if (v) return v; await new Promise((r) => setTimeout(r, step)); }
  return pred();
};

// Pages: wait until the page's data has rendered in the content frame.
const ordersReady = (d) => d.cf().waitForFunction(() => document.querySelectorAll('table.orders tbody tr').length === 8 &&
  !document.querySelector('table.orders .pill.wait') && /Dana/.test(document.querySelector('.who')?.textContent || ''), undefined, {timeout: 15000});
const orderReady = (d) => d.cf().waitForFunction(() => /Order #1043/.test(document.querySelector('h1')?.textContent || '') && document.querySelector('dl.card'), undefined, {timeout: 15000});
const cartReady = (d) => d.cf().waitForFunction(() => /items in cart/.test(document.querySelector('.sum')?.textContent || ''), undefined, {timeout: 15000});

export async function setup(d) {
  resetApp();
  fs.rmSync(PROJECT, {recursive: true, force: true});
  fs.mkdirSync(PROJECT, {recursive: true});
  const mcp = startMCP({cwd: PROJECT, env: {AGNT_PROJECT_PATH: PROJECT}});
  await mcp.init();
  const lic = await mcp.call('flow', {action: 'list'});
  if (lic.isError) throw new Error('flow list failed: ' + lic.text);
  await d.goto(d.env.PROXY_URL);
  await d.cf().waitForSelector('table.orders', {timeout: 15000});
  await ordersReady(d);
  await d.cf().waitForFunction(() => window.__devtool_core && window.__devtool_core.isConnected(), undefined, {timeout: 15000});
  const react = await d.cf().evaluate(() => window.__devtool.react.renders());
  if (react.react !== 'present') throw new Error('React render tracker did not see React: ' + JSON.stringify(react));
  await d.moveTo(1300, 700, {ms: 0});
  return {mcp};
}

// walk runs the three-page flow by clicking the app's own links.
async function walk(d) {
  await d.click('nav a[href="/"]', {frame: 'content'});
  await ordersReady(d);
  await d.sleep(2300); // long enough for a storm report (once its 1 s window closes)
  await d.click('a[href="/order?id=1043"]', {frame: 'content'});
  await orderReady(d);
  await d.sleep(700);
  await d.click('a.btn[href="/cart"]', {frame: 'content'});
  await cartReady(d);
  await d.sleep(600);
}

async function flow(st, args) {
  const r = await st.mcp.call('flow', args);
  console.log(`  flow ${args.action}:`, r.text.split('\n').slice(0, 30).join('\n    '));
  if (r.isError) throw new Error(`flow ${args.action} failed: ${r.text}`);
  return r;
}

export default async function run(d) {
  const st = d.prep;
  try {
    // 0s — context first, on a slow drift.
    const vo0 = d.say('n0', {wait: false});
    await d.push('table.orders', {scale: 1.08, ms: 8000, frame: 'content'});
    await vo0;

    // agnt, named in plain words; its flow recorder starts.
    const vo1 = d.say('n1', {wait: false});
    await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3200, sfx: false});
    await vo1;
    const vo1b = d.say('n1b', {wait: false});
    await flow(st, {action: 'start', proxy_id: d.env.PROXY_ID, name: 'before'});
    await d.badge('flow recorder · Pro', 'recording every page and every API call', {mode: 'stamp', at: 'bottom', holdMs: 4200});
    await vo1b;

    await d.unfocus({ms: 500, wait: false}); // the whole page from here on, and beside the lane
    d.beat('walk');
    const vo2 = d.say('n2', {wait: false});
    await walk(d);
    await vo2;

    // The report.
    const stop = await flow(st, {action: 'stop', proxy_id: d.env.PROXY_ID, raw: true});
    const rep = stop.structured && stop.structured.report;
    if (!rep) throw new Error('flow stop returned no report');
    const byKind = (k) => rep.findings.filter((f) => f.kind === k);
    const np1 = byKind('n_plus_one')[0], dup = byKind('duplicate')[0], comp = byKind('computable')[0];
    const storms = byKind('render_storm');
    const rowStorm = storms.find((f) => /OrderRow/.test(f.title));
    if (!np1 || np1.count !== 8) throw new Error('expected an N+1 of 8 status calls: ' + JSON.stringify(np1));
    if (!dup || dup.count !== 6 || dup.severity !== 'warning') throw new Error('expected /api/me ×6 duplicate: ' + JSON.stringify(dup));
    if (!comp || !/cart\/count/.test(comp.title)) throw new Error('expected the cart count as computable: ' + JSON.stringify(comp));
    if (!rowStorm || rowStorm.count < 200) throw new Error('expected an OrderRow storm of hundreds a second: ' + JSON.stringify(storms));
    if (rep.totals.calls !== 18) throw new Error('expected 18 API calls in the flow, got ' + rep.totals.calls);
    if ((rep.limits || []).length) throw new Error('recording hit a limit: ' + rep.limits.join('; '));
    st.before = rep;

    await d.lane(LANE, {fit: 'scale', ms: 600});
    d.beat('report');
    const vo3 = d.say('n3', {wait: false});
    await show(d, {t: 'call', s: 'flow stop'},
      {t: 'out', s: `${rep.pages.length} pages · ${rep.totals.calls} API calls · ${rep.totals.request_ms} ms of requests`},
      {t: 'warn', s: `${rep.findings.length} findings`});
    await vo3;

    // Back to the orders page (not recorded) to point at each finding.
    await d.click('nav a[href="/"]', {frame: 'content'});
    await ordersReady(d);

    d.beat('nplus1');
    const vo4 = d.say('n4', {wait: false});
    await d.sleep(3600);
    await show(d, {t: 'err', s: np1.title}, {t: 'out', s: np1.evidence[1]}, {t: 'out', s: np1.evidence[2]});
    await d.label('table.orders td:nth-child(4)', `${np1.count} status calls · ids from /api/orders`, {tone: 'bad', frame: 'content'});
    await vo4;
    await d.say('n4b');

    d.beat('dup');
    const vo5 = d.say('n5', {wait: false});
    await show(d, {t: 'err', s: dup.title});
    await d.clearLabels();
    await d.sleep(900);
    await d.label('.who', 'GET /api/me', {tone: 'bad', frame: 'content', side: 'bottom'});
    await d.sleep(1200);
    await d.label('.side', 'GET /api/me again', {tone: 'bad', frame: 'content'});
    await vo5;
    // The cart's own count, on the cart (not recorded).
    await d.clearLabels();
    const vo5b = d.say('n5b', {wait: false});
    await d.click('nav a[href="/cart"]', {frame: 'content'});
    await cartReady(d);
    await show(d, {t: 'err', s: comp.title}, {t: 'out', s: comp.evidence[1]});
    await d.label('.sum', 'GET /api/cart/count', {tone: 'bad', frame: 'content'});
    await vo5b;
    await d.clearLabels();
    await d.click('nav a[href="/"]', {frame: 'content'});
    await ordersReady(d);

    d.beat('storm');
    const vo6 = d.say('n6', {wait: false});
    await d.sleep(7000); // the voice gets to the rows
    await show(d, {t: 'err', s: rowStorm.title}, {t: 'out', s: rowStorm.evidence.slice(1).join(' · ')});
    await d.label('.ago', 'state update every 30 ms', {tone: 'bad', frame: 'content'});
    await d.label('table.orders tbody', `<OrderRow> ×${rowStorm.count} in 1 s`, {tone: 'bad', frame: 'content', side: 'bottom'});
    await vo6;
    await d.clearLabels();

    // The fixes: real edits to the working copy.
    d.beat('fix');
    const vo7 = d.say('n7', {wait: false});
    await d.sleep(1300);
    for (const fix of FIXES) {
      applyFix(APP, fix);
      await show(d, ...fix.hud.map((s) => ({t: 'ok', s})));
      await d.sleep(2000);
    }
    await vo7;

    // Same flow again, recorded as "after".
    d.beat('rerun');
    const vo8 = d.say('n8', {wait: false});
    await flow(st, {action: 'start', proxy_id: d.env.PROXY_ID, name: 'after'});
    await show(d, {t: 'call', s: 'flow start · after'});
    await walk(d);
    await vo8;
    const stop2 = await flow(st, {action: 'stop', proxy_id: d.env.PROXY_ID, raw: true});
    const rep2 = stop2.structured && stop2.structured.report;
    if (!rep2) throw new Error('second flow stop returned no report');
    if (rep2.totals.calls !== 4) throw new Error('expected 4 API calls after the fix, got ' + rep2.totals.calls + ': ' + stop2.text);
    if (rep2.findings.length) throw new Error('findings left after the fix: ' + stop2.text);

    const cmp = await flow(st, {action: 'compare', before: 'before', after: 'after', raw: true});
    const c = cmp.structured && cmp.structured.comparison;
    if (!c || c.findings.some((f) => f.status !== 'fixed')) throw new Error('compare: not every finding fixed: ' + cmp.text);
    d.beat('compare');
    d.sfx('chime');
    const vo9 = d.say('n9', {wait: false});
    await show(d, {t: 'call', s: 'flow compare before after'},
      ...c.summary.slice(0, 3).map((s) => ({t: 'ok', s})),
      {t: 'ok', s: `${c.findings.length} of ${c.findings.length} findings fixed`});
    await d.badge(`${c.totals[0].calls} → ${c.totals[1].calls}`, 'API calls in the same flow', {tone: 'good', mode: 'stamp', at: 'middle', holdMs: 3200});
    await vo9;

    // Tagline: first words on the last shot; the cut is the pause before "call."
    const vo10 = d.say('n10a', {wait: false, breathMs: 0});
    await d.push('table.orders', {scale: 1.05, ms: 2200, frame: 'content'});
    await vo10;
    d.mark('tagline');
    await d.sleep(650);
  } finally {
    st.mcp?.close();
  }
}
