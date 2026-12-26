// "One wait, not four." agnt's API audit and loading audit on a synthetic
// shift board whose four requests run one after another, each behind its own
// loader. One take against the real agnt stack: the scripted AI reloads the
// page and runs both audits through PROXY EXEC, calling the same in-page
// functions the MCP api_audit and loading_audit tools call
// (window.__devtool_audit_api.auditAPIEfficiency,
// window.__devtool_audit_loading.auditLoading). It then edits the working
// copy's app.js (one Promise.all, one loader), reloads, and audits again.
// Every number on screen is read live from agnt's own buffers (the fetch
// tracker and the loader timeline); the take throws when the direction the
// narration states does not hold.
import fs from 'node:fs';
import path from 'node:path';
import {resetWorkCopy, WORK} from '../upstream.mjs';

const LANE = 640;
const ready = () => document.getElementById('board')?.dataset.ready === '1';

// Real PROXY EXEC of an expression (a promise is awaited by the page);
// returns the value, JSON round-tripped through the page.
const execJSON = async (d, expr) => {
  const res = await d.agentExec(`Promise.resolve(${expr}).then(function(v){return JSON.stringify(v)})`);
  const body = JSON.parse(Buffer.from(res.split('\n').pop(), 'base64').toString());
  if (!body.success) throw new Error('proxy exec failed: ' + body.error);
  return typeof body.result === 'string' ? JSON.parse(body.result) : body.result;
};

// Reload through the proxy (real PROXY EXEC); wait for the bundle and the board.
const reload = async (d, onCamera) => {
  await d.agentExec('setTimeout(function(){location.reload()},30); "reloading"');
  await d.sleep(450);
  await d.cf().waitForFunction(() => !!(window.__devtool && window.__devtool_core && window.__devtool_core.isConnected()),
    undefined, {timeout: 15000});
  if (onCamera) await onCamera();
  await d.cf().waitForFunction(ready, undefined, {timeout: 15000});
};

// Both audits (the tools' own functions, raw form) plus agnt's loader
// timeline: how long loaders were on screen, first appear to last gone.
const measure = (d) => execJSON(d, `(function(){
  var api = window.__devtool_audit_api.auditAPIEfficiency({raw:true});
  var ld = window.__devtool_audit_loading.auditLoading({raw:true});
  var tl = window.__devtool_spinners.getTimeline();
  var calls = window.__devtool_api.getCalls().filter(function(c){return /\\/api\\//.test(c.url)})
    .sort(function(a,b){return a.timestamp-b.timestamp})
    .map(function(c){return {path:c.url.replace(/^https?:\\/\\/[^/]+/,''), ms:c.duration}});
  var first = Infinity, last = 0, open = 0;
  tl.forEach(function(r){ first = Math.min(first, r.appearedAt); if (r.disappearedAt == null) open++; else last = Math.max(last, r.disappearedAt); });
  var pick = function(f){return {type:f.type, severity:f.severity, message:f.message, chainLength:f.chainLength, wastedMs:f.wastedMs,
    serialWallMs:f.serialWallMs, depth:f.depth, serialMs:f.serialMs, parallelMs:f.parallelMs}};
  return {
    api: {score: api.score, grade: api.grade, findings: (api.findings||[]).map(pick)},
    loading: {score: ld.score, grade: ld.grade, findings: (ld.findings||[]).map(pick)},
    loaders: tl.length, open: open, span: tl.length ? last - first : null, calls: calls
  };
})()`);

const of = (m, audit, type) => m[audit].findings.filter((f) => f.type === type);
const secs = (ms) => (ms / 1000).toFixed(1) + ' s';

// The fix: one Promise.all and one loader for the whole board. Old text must
// match exactly once, so a drifted source fails the take.
const FIX_FROM = `async function loadBoard() {
  await step('shift', '/api/shift', 'Loading shift…');
  await step('routes', '/api/routes', 'Loading routes…');
  await step('drivers', '/api/drivers', 'Loading drivers…');
  await step('alerts', '/api/alerts', 'Loading alerts…');
  board.dataset.ready = '1';
}`;
const FIX_TO = `async function loadBoard() {
  const loader = showLoader(board, 'Loading the shift board…');
  const [shift, routes, drivers, alerts] = await Promise.all(
    ['/api/shift', '/api/routes', '/api/drivers', '/api/alerts'].map(get));
  loader.remove();
  render.shift(shift); render.routes(routes); render.drivers(drivers); render.alerts(alerts);
  board.dataset.ready = '1';
}`;
const applyFix = () => {
  const p = path.join(WORK, 'app.js');
  const s = fs.readFileSync(p, 'utf8');
  const n = s.split(FIX_FROM).length - 1;
  if (n !== 1) throw new Error(`fix: old loadBoard matched ${n} times`);
  fs.writeFileSync(p, s.replace(FIX_FROM, () => FIX_TO));
};

export async function setup(d) {
  resetWorkCopy();
  await d.goto(d.env.PROXY_URL);
  await d.cf().waitForFunction(ready, undefined, {timeout: 20000});
  await d.sleep(600);
  return {};
}

export default async function run(d) {
  try { await film(d); } catch (e) { console.error('  FILM FAILED:', e && e.stack); throw e; }
}

async function film(d) {
  const log = [];
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 16}); };
  const call = (s) => ({t: 'call', s});

  // ── Context on motion, then the load itself, on camera.
  const vo1 = d.say('n1', {wait: false});
  const push = d.push('#board', {scale: 1.06, ms: 6700});
  await d.sleep(6700);
  await reload(d, () => d.beat('cascade'));
  await push;
  const m0 = await measure(d);
  const wf0 = of(m0, 'api', 'waterfall');
  const cas0 = of(m0, 'loading', 'spinner-cascade');
  console.log('  before:', JSON.stringify(m0));
  if (m0.open) throw new Error(`${m0.open} loaders still open after the board was ready`);
  if (m0.loaders !== 4) throw new Error(`narration says four loaders; agnt's timeline has ${m0.loaders}`);
  if (!(m0.span > 2500 && m0.span < 3500)) throw new Error(`narration says about three seconds of loaders; measured ${m0.span} ms`);
  await d.label('#board', `4 loaders, one at a time · ${secs(m0.span)}`, {tone: 'bad'});
  await vo1;
  const vo1b = d.say('n1b', {wait: false});
  await d.sleep(2400);
  await d.label('#board', 'should be: one short wait', {tone: 'warn', only: true});
  await vo1b;
  await d.sleep(300);

  // ── The API audit, through the AI's own tool call.
  await d.clearLabels();
  await d.unfocus({ms: 500, wait: false});
  d.beat('api');
  const vo2 = d.say('n2', {wait: false});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3400, sfx: false});
  await vo2;
  const vo2b = d.say('n2b', {wait: false});
  await d.lane(LANE, {fit: 'scale'});
  await show({t: 'user', s: 'the shift board feels slow to load'}, call('api_audit  proxy_id: demo-ld'));
  await d.sleep(2200);
  await show({t: 'out', s: `${m0.calls.length} API calls · grade ${m0.api.grade} · ${m0.api.score}/100`});
  await d.score('Loaders on screen  {n} ms', m0.span, {tone: 'bad'});
  await vo2b;

  // ── The waterfall, pinned to the panels it held up.
  if (wf0.length !== 1 || wf0[0].chainLength !== 4) throw new Error('expected one 4-call waterfall: ' + JSON.stringify(m0.api.findings));
  d.beat('waterfall');
  const vo3 = d.say('n3', {wait: false});
  await show({t: 'err', s: `waterfall · ${wf0[0].severity}`}, {t: 'out', s: `  ${wf0[0].message}`});
  const slots = {'/api/shift': '#slot-shift', '/api/routes': '#slot-routes', '/api/drivers': '#slot-drivers', '/api/alerts': '#slot-alerts'};
  let i = 0;
  for (const c of m0.calls) {
    i++;
    await show({t: 'out', s: `  ${i}  GET ${c.path}  ${c.ms} ms`});
    if (slots[c.path]) await d.label(slots[c.path], `${i} · waits for ${i === 1 ? 'nothing' : i - 1} · ${c.ms} ms`, {tone: i === 1 ? 'warn' : 'bad'});
    await d.sleep(1100);
  }
  await vo3;

  // ── The same thing from the viewer's side: the loader cascade.
  await d.clearLabels();
  if (cas0.length !== 1 || cas0[0].depth !== 4) throw new Error('narration says four loaders fire in a row: ' + JSON.stringify(m0.loading.findings));
  d.beat('loading');
  const vo4 = d.say('n4', {wait: false});
  await show({t: 'note', s: ''}, call('loading_audit  proxy_id: demo-ld'));
  await d.sleep(3600);
  await show(
    {t: 'err', s: `spinner-cascade · depth ${cas0[0].depth}`},
    {t: 'out', s: `  ${cas0[0].serialMs} ms serial`},
    {t: 'out', s: `  ~${cas0[0].parallelMs} ms if parallel`},
    {t: 'out', s: `  grade ${m0.loading.grade} · ${m0.loading.score}/100`});
  await d.label('#board', `${cas0[0].depth} loaders in a row · ${cas0[0].serialMs} ms`, {tone: 'bad'});
  await vo4;

  // ── The fix in the source, then the same reload.
  await d.clearLabels();
  d.beat('fix');
  const vo5 = d.say('n5', {wait: false});
  applyFix();
  await show({t: 'note', s: ''}, call('Edit colvin/app.js'),
    {t: 'err', s: "- await step('shift', …)"},
    {t: 'err', s: '- … then routes, drivers, alerts'},
    {t: 'ok', s: '+ await Promise.all([…4 requests])'},
    {t: 'ok', s: '+ one loader for the board'});
  await vo5;

  // ── Measured again: no waterfall, no cascade, a third of the wait.
  d.beat('after');
  const vo6 = d.say('n6', {wait: false});
  await show({t: 'note', s: ''}, call('reload · api_audit · loading_audit'));
  await reload(d);
  await d.sleep(500);
  const m1 = await measure(d);
  console.log('  after:', JSON.stringify(m1));
  if (m1.open) throw new Error(`${m1.open} loaders still open after the fix`);
  if (of(m1, 'api', 'waterfall').length) throw new Error('the fix left a waterfall: ' + JSON.stringify(m1.api.findings));
  if (m1.loading.findings.length) throw new Error('the fix left loader findings: ' + JSON.stringify(m1.loading.findings));
  if (m1.loaders !== 1) throw new Error(`the fix should show one loader; agnt saw ${m1.loaders}`);
  const ratio = m1.span / m0.span;
  if (!(ratio > 0.2 && ratio < 0.42)) throw new Error(`narration says about a third of the time; measured ${m1.span} / ${m0.span} = ${ratio.toFixed(2)}`);
  await d.sleep(700);
  await show(
    {t: 'ok', s: `waterfall: none · ${m1.api.score}/100`},
    {t: 'ok', s: `cascade: none · ${m1.loading.score}/100`},
    {t: 'ok', s: `loaders on screen ${m0.span} → ${m1.span} ms`});
  await d.score('Loaders on screen  {n} ms', m1.span, {tone: 'good'});
  await d.label('#board', `one loader · ready in ${secs(m1.span)} · was ${secs(m0.span)}`, {tone: 'good'});
  await vo6;

  // ── Tagline on the finished board.
  await d.clearLabels();
  await d.unhud();
  await d.unpill();
  await d.lane(0, {ms: 600});
  const vo7 = d.say('n7a', {wait: false, breathMs: 0});
  await d.push('#board', {scale: 1.05, ms: 2400});
  await vo7;
  d.mark('tagline');
  await d.sleep(700);
}
