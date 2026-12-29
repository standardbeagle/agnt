// "Eight audits. One button." The Full Page Audit, from the panel to the fix.
// One take against the real agnt stack: the Audit menu is clicked in agnt's
// panel, the result is attached and sent, and the message is read back from
// the proxy log. The scripted AI then runs the same function the button runs
// (window.__devtool.auditAll) through PROXY EXEC, edits the working copy in
// the order the report gives, reloads and runs it again. Every score on
// screen is read live; the take throws when one does not move as narrated.
import net from 'node:net';
import {resetWorkCopy, WORK} from '../upstream.mjs';
import {applyEdits, execJSON, liftPointer, reload} from './shared.mjs';
import {FIXES} from './fixes.mjs';

const LANE = 600;
const ready = () => document.body.dataset.ready === '1';
const NAMES = {accessibility: 'accessibility', security: 'security', seo: 'SEO', api: 'API calls', loading: 'loading', performance: 'performance', css: 'CSS', dom: 'page structure'};
const tone = (n) => (n >= 90 ? 'ok' : n >= 70 ? 'warn' : 'err');

const audit = (d) => execJSON(d, `window.__devtool.auditAll().then(function(r){return {overall:r.overallScore,grade:r.grade,order:r.priorityOrder,scores:r.scores,summary:r.summary}})`);

const apiCalls = (d) => execJSON(d, `window.__devtool_api.getCalls().filter(function(c){return /\\/api\\//.test(c.url)}).length`);

const proxylog = (d, filter) => new Promise((resolve, reject) => {
  const b64 = Buffer.from(JSON.stringify(filter)).toString('base64');
  const c = net.createConnection(d.env.AGNT_SOCKET || process.env.AGNT_SOCKET);
  let buf = '';
  c.on('connect', () => c.write(`PROXYLOG QUERY ${d.env.PROXY_ID} -- ${b64.length}\n${b64};;\n`));
  c.on('data', (x) => {
    buf += x;
    if (!buf.includes(';;')) return;
    c.end();
    const res = buf.split(';;')[0].trim();
    try { resolve(JSON.parse(Buffer.from(res.split('\n').pop(), 'base64').toString()).entries || []); } catch (e) { reject(new Error('PROXYLOG: ' + res.slice(0, 200))); }
  });
  c.on('error', reject);
});

export async function setup(d) {
  resetWorkCopy();
  await d.goto(d.env.PROXY_URL);
  await d.cf().waitForFunction(ready, undefined, {timeout: 20000});
  await d.sleep(700);
  return {};
}

export default async function run(d) {
  try { await film(d); } catch (e) { console.error('  FILM FAILED:', e && e.stack); throw e; }
}

async function film(d) {
  const log = [];
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 17}); };
  const root = d.page;

  const vo1 = d.say('n1', {wait: false});
  const push = d.push('.hero', {scale: 1.12, ms: 9000});
  await vo1;
  await push;
  d.unfocus({ms: 900, wait: false});

  // agnt, and the button.
  const vo2 = d.say('n2', {wait: false});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'top', holdMs: 3600, sfx: false});
  await vo2;
  const vo2b = d.say('n2b', {wait: false});
  await d.sleep(1200);
  await root.evaluate(() => window.__devtool_indicator.togglePanel(true));
  await d.sleep(2000);
  await d.click(root.getByRole('button', {name: 'Tools'}).first(), {frame: 'chrome'});
  await d.sleep(350);
  await d.click(root.locator('#__devtool-audit-btn'), {frame: 'chrome'});
  await d.sleep(300);
  await liftPointer(d);
  d.beat('menu');
  await vo2b;
  const vo3 = d.say('n3', {wait: false});
  // The pointer visits single audits while the voice names them.
  await d.sleep(1300);
  for (const item of ['Security', 'Accessibility', 'Performance', 'DOM Complexity', 'CSS Quality']) {
    await d.moveTo(root.locator('#__devtool-audit-menu').getByText(item, {exact: true}).first(), {ms: 700});
    await d.sleep(520);
  }
  await d.click(root.getByText('Full Page Audit', {exact: true}).first(), {frame: 'chrome'});
  const att = await root.waitForFunction(() => {
    const a = (window.__devtool_indicator.state.attachments || []).find((x) => x.type === 'audit');
    return a ? {summary: (a.data && a.data.summary) || a.summary, r: a.data && a.data.result && {overall: a.data.result.overallScore, grade: a.data.result.grade, scores: a.data.result.scores}} : null;
  }, undefined, {timeout: 25000, polling: 150});
  const panel = await att.jsonValue();
  console.log('  panel:', JSON.stringify(panel));
  if (Object.keys(panel.r.scores).length !== 8) throw new Error('the voice says eight audits; the report has ' + Object.keys(panel.r.scores).length);
  if (panel.r.grade !== 'C') throw new Error('the voice says grade C; the panel says ' + panel.r.grade);
  await vo3;
  d.beat('grade');
  const vo4 = d.say('n4', {wait: false});
  await d.badge(`Grade ${panel.r.grade} · ${panel.r.overall}/100`, 'eight audits, one press', {mode: 'stamp', at: 'top', tone: 'warn', holdMs: 3200});
  await d.sleep(3400);
  await d.click(root.locator('.__devtool-send'), {frame: 'chrome'});
  let msg;
  for (let i = 0; i < 60 && !msg; i++) {
    msg = (await proxylog(d, {types: ['panel_message'], limit: 5})).map((e) => e.panel_message).filter(Boolean).pop();
    if (!msg) await d.sleep(150);
  }
  if (!msg) throw new Error('the sent audit is not in the proxy log');
  const text = JSON.stringify(msg);
  if (!text.includes(panel.r.overall + '/100')) throw new Error('the message lacks the score: ' + text.slice(0, 600));
  console.log('  message:', text.slice(0, 900));
  await vo4;

  // The AI reads the same report in full.
  await root.evaluate(() => window.__devtool_indicator.togglePanel(false));
  await d.lane(LANE, {fit: 'scale'});
  const a0 = await audit(d);
  const calls0 = await apiCalls(d);
  if (calls0 !== 10) throw new Error('the voice says ten requests; the page made ' + calls0);
  console.log('  before:', JSON.stringify(a0));
  if (a0.overall !== panel.r.overall) throw new Error(`panel said ${panel.r.overall}, the AI's run said ${a0.overall}`);
  const order = a0.order;
  if (order.slice(0, 4).join() !== 'accessibility,security,seo,api') throw new Error('the voice follows accessibility, security, SEO, API; the report says ' + order);
  d.beat('report');
  const vo5 = d.say('n5', {wait: false});
  await show({t: 'user', s: `Full Page Audit: ${a0.grade}, ${a0.overall}/100`}, {t: 'call', s: 'audit the whole page'});
  for (const k of order) { await show({t: tone(a0.scores[k]), s: `${String(a0.scores[k]).padStart(3)}  ${NAMES[k]}`}); await d.sleep(170); }
  await d.score('Full page  {n}/100', a0.overall, {tone: 'warn'});
  await vo5;

  // Fixes, worst area first.
  d.beat('fix');
  const vo6 = d.say('n6', {wait: false});
  await show({t: 'note', s: ''}, {t: 'call', s: 'Edit index.html, styles.css'});
  await d.focus('.words', {scale: 1.5, ms: 700});
  await d.label('.lede', 'too pale to read', {tone: 'bad', side: 'right'});
  await d.sleep(3000);
  await d.label('input[name=day]', 'no label', {tone: 'bad'});
  applyEdits(WORK, FIXES.accessibility);
  await d.sleep(4200); // the problem first, then the fix
  await show({t: 'ok', s: '+ labels, contrast, alt text'});
  await vo6;
  await d.clearLabels();
  const vo7 = d.say('n7', {wait: false});
  applyEdits(WORK, FIXES.security);
  await d.focus('.side', {scale: 1.5, ms: 700});
  await d.label('#slot-weather', 'API key sent from the browser', {tone: 'bad'});
  await d.sleep(4600);
  await show({t: 'err', s: "- const API_KEY = '…'"}, {t: 'ok', s: '+ key stays on the server'});
  await vo7;
  await d.clearLabels();
  const vo7b = d.say('n7b', {wait: false});
  await d.focus('.words', {scale: 1.5, ms: 700});
  await d.label('.words h2', 'not marked as the main heading', {tone: 'bad'});
  applyEdits(WORK, FIXES.seo);
  await d.sleep(4400);
  await show({t: 'ok', s: '+ title, description, headings'});
  await vo7b;
  await d.clearLabels();
  const vo8 = d.say('n8', {wait: false});
  await d.unfocus({ms: 600, wait: false});
  applyEdits(WORK, FIXES.api);
  applyEdits(WORK, FIXES.performance);
  await show({t: 'err', s: '10 requests, one after another'});
  await d.sleep(3400);
  await show({t: 'ok', s: '+ 3 requests, started together'});
  await d.sleep(300);
  await reload(d, ready);
  const calls = await apiCalls(d);
  if (calls !== 3) throw new Error('the voice says three requests; the page made ' + calls);
  await vo8;

  // The same audit.
  const vo9 = d.say('n9', {wait: false});
  await show({t: 'note', s: ''}, {t: 'call', s: 'audit the whole page'});
  await d.sleep(2600);
  const a1 = await audit(d);
  console.log('  after:', JSON.stringify(a1));
  if (a1.grade !== 'A') throw new Error('the voice says A; measured ' + a1.summary);
  for (const k of order) if (a1.scores[k] < a0.scores[k]) throw new Error(`${k} got worse: ${a0.scores[k]} → ${a1.scores[k]}`);
  for (const k of order.filter((x) => a1.scores[x] > a0.scores[x])) await show({t: 'ok', s: `${String(a0.scores[k]).padStart(3)} → ${a1.scores[k]}  ${NAMES[k]}`});
  await d.sleep(1000); // the A lands with the voice
  d.beat('after');
  await d.score('Full page  {n}/100', a1.overall, {tone: 'good'});
  await d.badge(`${a0.grade} → ${a1.grade}`, `${a0.overall} → ${a1.overall}, same page, same audit`, {mode: 'stamp', at: 'top', tone: 'good', holdMs: 2200});
  await vo9;

  await d.unhud();
  await d.unpill();
  await d.lane(0, {ms: 600});
  await d.hideCursor();
  const vo10 = d.say('n10a', {wait: false, breathMs: 0});
  await d.push('.hero', {scale: 1.08, ms: 2400});
  await vo10;
  d.mark('tagline');
  await d.sleep(700);
}
