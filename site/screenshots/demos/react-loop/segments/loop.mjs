// A page that looks fine and never rests: the berth plan fetches its berths
// again after every render. agnt reports the render storm by itself; the AI
// reads the warning, applies the one-line fix and reloads.
//
// One take against the real agnt stack. The AI's side is the real `agnt mcp`
// server (segments/mcp.mjs) under a real agent session ("agentSession": true):
//   get_incidents          the render_storm warning, as it arrived
//   proxylog http          how often the plan asked for its berths
//   proxy exec             __devtool.react.renders(), before and after
// Every answer on screen is read from those calls, and the take throws when a
// claim the voice makes does not hold. The edit is fix.json, applied to the
// working copy (out/live/app) the upstream serves; ./app is never touched.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {startMCP} from './mcp.mjs';
import {hideButton} from '../../hero-pulse-ops/segments/agnt.mjs';

const demoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIVE = path.join(demoDir, 'out', 'live', 'app');
const FIX = JSON.parse(fs.readFileSync(path.join(demoDir, 'fix.json'), 'utf8'));
const LANE = 600;

const ready = (d) => d.cf().waitForFunction(() => document.querySelectorAll('.berth').length === 6
  && !!(window.__devtool_core && window.__devtool_core.isConnected()), undefined, {timeout: 15000});

export async function setup(d) {
  if (!d.session) throw new Error('this take needs "agentSession": true');
  const sock = d.env.AGNT_SOCKET || process.env.AGNT_SOCKET;
  const mcp = startMCP({cwd: demoDir, env: {AGNT_SOCKET: sock, AGNT_SESSION_CODE: d.session.code}});
  await mcp.init();
  await ready(d);
  await hideButton(d);
  await d.hideCursor();
  return {mcp};
}

export default async function run(d) {
  const {mcp} = d.prep;
  const PID = d.env.PROXY_ID;
  const log = [];
  const show = async (...lines) => { log.push(...lines); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 17}); };
  const tool = async (name, args) => {
    const r = await mcp.call(name, args);
    if (r.isError) throw new Error(`${name} ${JSON.stringify(args).slice(0, 120)}: ${r.text.slice(0, 300)}`);
    return r.structured || JSON.parse(r.text);
  };
  const storms = async () => (await tool('get_incidents', {session: d.session.code, sources: ['render_storm'], detail: 'full', raw: true})).incidents || [];
  // requests counts the plan's requests in the last ms, as the proxy saw them.
  const requests = async (ms) => {
    const since = new Date(Date.now() - ms).toISOString();
    const out = await tool('proxylog', {proxy_id: PID, types: ['http'], url_pattern: '/api/berths', since, raw: true, limit: 1000});
    return (out.entries || []).length;
  };
  const renders = () => d.cf().evaluate(() => window.__devtool_react.renders());

  // --- the page, on motion ---------------------------------------------------
  const vo1 = d.say('n1', {wait: false});
  await d.push('.tide', {scale: 1.3, ms: 3600});
  await d.unfocus({ms: 900, wait: false});
  await vo1;

  // --- what nobody sees ------------------------------------------------------
  const vo2 = d.say('n2', {wait: false});
  d.beat('hidden');
  const n = await requests(1000);
  console.log('  requests in the last second:', n);
  if (n < 20) throw new Error(`the voice says it asks over and over; ${n} requests in the last second`);
  await d.label('.plan svg', `${n} requests in the last second · for the same six berths`, {tone: 'bad'});
  await vo2;

  // --- the warning that was already there --------------------------------------
  const vo3 = d.say('n3', {wait: false});
  await d.clearLabels();
  await d.lane(LANE, {fit: 'scale'});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3400, sfx: false});
  const found = await storms();
  console.log('  get_incidents:', JSON.stringify(found));
  if (found.length !== 1) throw new Error(`the voice says one warning waits; the inbox has ${found.length}`);
  const text = found[0].payload || found[0].summary;
  const m = /^React render storm: <(\w+)> rendered (\d+) times in ([\d.]+) s/.exec(text);
  if (!m || m[1] !== 'BerthPlan') throw new Error('the warning does not name BerthPlan: ' + text);
  if (!/\nTrigger: state hook 1 \(useState\) set to a new object with the same value\n/.test(text)) throw new Error('the warning does not name the trigger the voice names: ' + text);
  await show({t: 'call', s: 'read the incident inbox'}, {t: 'err', s: `${found[0].severity}: React render storm`});
  await vo3;

  const vo4 = d.say('n4', {wait: false});
  await show({t: 'err', s: `<${m[1]}> · ${m[2]} renders in ${m[3]} s`});
  await d.label('.plan svg', `BerthPlan · ${m[2]} renders in ${m[3]} s`, {tone: 'bad'});
  d.beat('named');
  await d.sleep(2600);
  await show({t: 'out', s: 'trigger: state hook 1 (useState)'}, {t: 'out', s: 'a new object, the same value'});
  await vo4;

  // --- the cause ---------------------------------------------------------------
  const vo5 = d.say('n5', {wait: false});
  const file = path.join(LIVE, FIX.file);
  const src = fs.readFileSync(file, 'utf8');
  if (src.split(FIX.from).length !== 2) throw new Error('fix.json does not match the page once');
  const line = src.slice(0, src.indexOf(FIX.from)).split('\n').length;
  await show({t: 'note', s: ''}, {t: 'call', s: `Read ${FIX.file}:${line}`}, {t: 'err', s: FIX.from}, {t: 'out', s: 'a new query on every render'});
  d.beat('cause');
  await vo5;

  // --- the fix -----------------------------------------------------------------
  const vo6 = d.say('n6', {wait: false});
  await d.clearLabels();
  fs.writeFileSync(file, src.replace(FIX.from, () => FIX.to));
  await show({t: 'call', s: `Edit ${FIX.file}:${line}`}, {t: 'ok', s: FIX.to});
  d.beat('fixed');
  await vo6;

  await tool('proxy', {action: 'exec', id: PID, code: 'setTimeout(function(){location.reload()},30); "reloading"'});
  await d.sleep(500);
  await ready(d);
  const vo7 = d.say('n7', {wait: false});
  d.beat('quiet');
  await d.sleep(3200); // longer than a storm takes to be reported
  const after = await requests(2500);
  const r = await renders();
  const plan = r.components.find((c) => c.name === 'BerthPlan');
  const tide = r.components.find((c) => c.name === 'TideGauge');
  console.log('  after the fix:', after, 'requests;', JSON.stringify(r.components), JSON.stringify(r.storms));
  if (after) throw new Error(`the voice says the plan leaves the server alone; ${after} requests since`);
  if (r.storms.length) throw new Error('the voice says agnt stays quiet: ' + JSON.stringify(r.storms));
  if (!tide || tide.renders < 60) throw new Error('the voice says the tide still moves: ' + JSON.stringify(tide));
  await show({t: 'call', s: 'reload and count again'}, {t: 'ok', s: `BerthPlan: ${plan ? plan.renders : 0} re-render${plan && plan.renders === 1 ? '' : 's'}`}, {t: 'ok', s: '0 new requests · no storm'});
  await d.label('.plan svg', 'asked once, then quiet', {tone: 'good'});
  d.sfx('chime');
  await d.sleep(1800);
  await d.label('.tide', 'still moving · no warning', {tone: 'good', only: true});
  await vo7;

  // The tagline starts on the last shot; the cut to the card is the pause
  // before the last word.
  await d.clearLabels();
  const vo8 = d.say('n8a', {wait: false, breathMs: 0});
  await d.focus('.plan', {scale: 1.2, ms: 2600, wait: false});
  await vo8;
  d.mark('tagline');
  await d.sleep(600);
}
