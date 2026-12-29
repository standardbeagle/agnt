// "Score: zero." The design audit, narrated, on the Lumen Studio launch page.
// One take against the real agnt stack: the scripted AI calls agnt's design
// and performance audits through PROXY EXEC (what MCP proxy exec sends),
// applies the showcase's own beat-01 source edits (showcase/lumen-studio/
// beats.mjs) to a per-demo working copy in three passes, reloads, and audits
// again. Every number on screen is read live; the take throws when the
// direction the narration states does not hold (fails → fewer tells → an A,
// a layout shift → none).
import fs from 'node:fs';
import path from 'node:path';
import {BEATS} from '../../../showcase/lumen-studio/beats.mjs';
import {resetWorkCopy, SHOWCASE, WORK} from '../upstream.mjs';
import {execJSON, reload} from './agnt.mjs';
import {hideButton} from '../../hero-pulse-ops/segments/agnt.mjs';

const EDITS = BEATS.find((b) => b.id === '01-audit').edits;
// The beat's edits in three passes: the markup tells, the design system, the jump.
const PASS = {
  markup: EDITS.filter(([f, from]) => f === 'index.html' && /grad-text|icon-tile|features">\n/.test(from)),
  system: EDITS.filter(([f, from]) => f === 'styles.css' || f === 'hero.svg' || (f === 'app.js' && /preview/.test(from))),
  jump: EDITS.filter(([f, from]) => (f === 'index.html' && /<img|announce/.test(from)) || (f === 'app.js' && /banner/.test(from))),
};
if (PASS.markup.length + PASS.system.length + PASS.jump.length !== EDITS.length) {
  throw new Error(`audit passes cover ${PASS.markup.length + PASS.system.length + PASS.jump.length} of ${EDITS.length} beat edits`);
}

// cue(d, id)(f): wait until the line `id` is a fraction f of the way through.
const cue = (d, id) => { const t = d.now(), ms = d.sayDurs[id] * 1000; return (f) => d.sleep(Math.max(0, t + ms * f - d.now())); };
const LANE = 600;
const appReady = () => !!document.querySelector('#finishes .swatch');
const design = (d) => execJSON(d, `window.__devtool.audit.auditDesign().then(function(r){return {score:r.score,grade:r.grade,n:(r.stats.errors||0)+(r.stats.warnings||0),types:Object.keys(r.findingsByType||{}),by:Object.fromEntries(Object.entries(r.findingsByType||{}).map(function(e){return [e[0],e[1].length]}))}})`);
const cls = (d) => execJSON(d, `(function(){var j=JSON.stringify(window.__devtool.auditPerformance({detailLevel:'full'}));var m=j.match(/"cls":\\{"value":([\\d.]+|null)/);return m&&m[1]!=='null'?parseFloat(m[1]):null})()`);
const must = (ok, what, got) => { if (!ok) throw new Error(`${what}: ${JSON.stringify(got)}`); };
const gradeTone = (g) => (g === 'A' || g === 'B' ? 'good' : g === 'C' ? 'warn' : 'bad');

// Apply [file, old, new] edits to the working copy; '*' replaces the file
// ('@amazing/x' = the showcase's finished file). Old text must match once.
const apply = (edits) => {
  for (const [f, from, to] of edits) {
    const p = path.join(WORK, f);
    const body = typeof to === 'string' && to.startsWith('@amazing/') ? fs.readFileSync(path.join(SHOWCASE, 'app', 'amazing', to.slice(9)), 'utf8') : to;
    if (from === '*') { fs.writeFileSync(p, body); continue; }
    const s = fs.readFileSync(p, 'utf8');
    const n = s.split(from).length - 1;
    if (n !== 1) throw new Error(`edit ${f}: old text matched ${n} times: ${from.slice(0, 50)}`);
    fs.writeFileSync(p, s.replace(from, () => body));
  }
};
const first = (s) => (s || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
const clip = (s, n = 40) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

export async function setup(d) {
  resetWorkCopy();
  await reload(d, appReady);
  await d.sleep(1600);                               // banner + late hero land
  await d.cf().evaluate(() => window.scrollTo(0, 0));
  const a0 = await design(d);                        // warms the lazy detector
  await d.sleep(300);
  const before = await d.snapshot({indicator: true});
  return {before, a0};
}

export default async function run(d) {
  try { await film(d); } catch (e) { console.error('  FILM FAILED:', e && e.stack); throw e; }
}

async function film(d) {
  const cf = d.cf();
  const {before} = d.prep;
  const log = [];
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {pos: 'lane', maxLines: 18}); };
  const call = (s) => ({t: 'call', s});

  // ── Hook: load the page on camera. The banner lands late and shoves the page.
  const vo1 = d.say('n1', {wait: false}), in1 = cue(d, 'n1');
  const push = d.push('h1', {scale: 1.15, ms: 4600});
  await in1(0.32);
  await d.agentExec('setTimeout(function(){location.reload()},30); "reloading"');
  await d.sleep(500);
  await cf.waitForFunction(() => !!(window.__devtool && window.__devtool_core && window.__devtool_core.isConnected()), undefined, {timeout: 15000}).catch(() => {});
  d.cf().waitForFunction(appReady, undefined, {timeout: 15000}).catch(() => {});
  await d.sleep(500);
  d.beat('jump');
  await d.sleep(1200);
  await cf.evaluate(() => window.scrollTo(0, 0));     // agnt restores the old scroll after a reload
  const shift0 = await cls(d);
  if (!(shift0 > 0.1)) throw new Error(`expected the meh page to shift on load (CLS ${shift0})`);
  await d.label('.hero', `layout shift on load · CLS ${shift0}`, {tone: 'bad'});
  await push;
  await in1(0.86);
  await d.label('h1', 'should be: loads in place', {tone: 'warn', only: true});
  await vo1;

  // ── The audit, through the AI's own tool call.
  await d.clearLabels();
  await d.unfocus({ms: 500, wait: false});
  const showButton = await hideButton(d); // beside the lane it would sit on the page's words
  await d.lane(LANE, {fit: 'scale'});
  const vo2 = d.say('n2', {wait: false});
  // Name the product on screen as the voice does, for viewers with no context.
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3400, sfx: false});
  // Let the agnt card hold before the grade stamp takes its place.
  await vo2;
  const vo2b = d.say('n2b', {wait: false}), in2 = cue(d, 'n2b');
  await show({t: 'user', s: 'make the launch page look like ours'});
  await in2(0.38);
  await show(call('audit the design'));
  const a0 = await design(d);
  // The payoff line says "F to A": hold the take to it.
  if (a0.grade !== 'F') throw new Error(`narration says the meh page grades F; the design audit says ${a0.grade} ${a0.score}`);
  await in2(0.86);
  d.beat('audit');
  await show({t: 'err', s: `grade ${a0.grade} · ${a0.score}/100 · ${a0.n} findings`});
  for (const t of a0.types.slice(0, 5)) await show({t: 'out', s: `  ${t.replace(/-/g, ' ')} ×${a0.by[t]}`});
  await d.score('Design audit  {n}/100', a0.score, {tone: 'bad'});
  await d.badge(`${a0.grade} · ${a0.score}/100`, `${a0.n} AI-design tells on a page that looks finished`, {tone: 'bad', mode: 'stamp', holdMs: 1900});
  await vo2b;
  await d.sleep(700);

  // ── The tells, pinned to their elements.
  await cf.evaluate(() => window.scrollTo(0, 0));
  const vo3 = d.say('n3', {wait: false}), in3 = cue(d, 'n3');
  await d.label('h1', 'gradient text', {tone: 'bad'});
  await in3(0.14);
  await d.label('.cta-row .btn-primary', 'purple-to-pink gradient', {tone: 'bad', only: true, side: 'bottom'});
  await in3(0.23);
  await d.label('.lede', 'low contrast', {tone: 'warn', only: true, side: 'bottom'});
  await in3(0.37);
  await d.clearLabels();
  await cf.evaluate(() => document.querySelector('#features').scrollIntoView({block: 'center', behavior: 'smooth'}));
  await d.sleep(700);
  await d.label('.icon-tile', 'icon tiles', {tone: 'warn'});
  await vo3;

  // ── Pass 1: the markup tells.
  await d.clearLabels();
  const vo4 = d.say('n4', {wait: false}), in4 = cue(d, 'n4');
  await in4(0.12);
  apply(PASS.markup);
  await show({t: 'note', s: ''}, call('Edit lumen/index.html'),
    {t: 'err', s: '- <h1 class="grad-text">'}, {t: 'ok', s: '+ <h1>'},
    {t: 'err', s: '- <div class="icon-tile t1">◎</div>  ×3'});
  await reload(d, appReady);
  await d.sleep(900);
  await cf.evaluate(() => document.querySelector('#features').scrollIntoView({block: 'center'}));
  const a1 = await design(d);
  if (!(a1.n < a0.n)) throw new Error(`pass 1 did not reduce the findings (${a0.n} → ${a1.n})`);
  if (['A', 'B'].includes(a1.grade)) throw new Error(`pass 1 already passes (${a1.grade}); the narration says it still fails`);
  must(a1.grade === 'F', 'narration says still an F', a1);
  await in4(0.62);
  await show(call('audit the design again'));
  await in4(0.8);
  await show({t: 'warn', s: `${a0.n} → ${a1.n} findings · grade ${a1.grade}`});
  await d.score('Design audit  {n}/100', a1.score, {tone: gradeTone(a1.grade)});
  d.beat('pass1');
  await vo4;

  // ── Pass 2: one design system.
  await cf.evaluate(() => window.scrollTo({top: 0, behavior: 'smooth'}));
  const vo5 = d.say('n5', {wait: false}), in5 = cue(d, 'n5');
  await in5(0.2);
  apply(PASS.system);
  await show({t: 'note', s: ''}, call('Edit lumen/styles.css'),
    {t: 'ok', s: '+ --ink-0 #0f0d0b  --bone #f2eadd  --brass #d9a65e'},
    {t: 'ok', s: '+ --t-12 … --t-76  (7-step type scale)'});
  await in5(0.52);
  await reload(d, appReady);
  await d.sleep(900);
  await cf.evaluate(() => window.scrollTo(0, 0));
  const a2 = await design(d);
  if (a2.grade !== 'A') throw new Error(`pass 2 did not reach an A (${a2.grade} ${a2.score})`);
  await in5(0.8);
  await show(call('audit the design again'));
  await in5(0.9);
  await show({t: 'ok', s: `${a1.n} → ${a2.n} findings · grade ${a2.grade} · ${a2.score}/100`});
  await d.score('Design audit  {n}/100', a2.score, {tone: 'good'});
  d.beat('pass2');
  await vo5;

  // ── Pass 3: the jump. Same reload, and nothing moves.
  const vo6 = d.say('n6', {wait: false}), in6 = cue(d, 'n6');
  await in6(0.08);
  await show({t: 'note', s: ''}, call('audit the speed'));
  await in6(0.2);
  await show({t: 'err', s: `layout shift ${shift0}`});
  await in6(0.62);
  apply(PASS.jump);
  await show({t: 'note', s: ''}, call('Edit lumen/index.html · app.js'),
    {t: 'ok', s: '+ <img … width="560" height="460">'},
    {t: 'err', s: '- setTimeout(() => banner…, 600)'});
  await d.sleep(500);
  await reload(d, appReady);
  await d.sleep(1600);
  const shift1 = await cls(d);
  if (!(shift1 !== null && shift1 < 0.01)) throw new Error(`pass 3 left a layout shift (CLS ${shift1})`);
  await show(call('audit the speed again'));
  await in6(0.92);
  await show({t: 'ok', s: `layout shift ${shift0} → ${shift1}`});
  d.beat('pass3');
  await vo6;

  // ── Payoff: same page, before and after.
  await d.unhud();
  await d.unpill();
  await d.lane(0, {ms: 600});
  await showButton();
  await cf.evaluate(() => window.scrollTo(0, 0));
  await d.sleep(150);
  d.beat('wipe');
  const vo7 = d.say('n7', {wait: false});
  await d.wipe(before, {labels: [`Before · ${a0.grade} · CLS ${shift0}`, `After · ${a2.grade} · CLS ${shift1}`], to: 0.5, ms: 1300});
  await d.sleep(2300);
  await d.wipe(null, {ms: 1100});
  await vo7;
  // The tagline's first word lands on the last shot; the cut to the card is
  // the pause before "Give your AI … eyes."
  const vo8 = d.say('n8a', {wait: false, breathMs: 0}); // the cut is the breath
  await d.push('h1', {scale: 1.08, ms: 2400});
  await vo8;
  d.mark('tagline'); // endAt cuts here: a hesitation, not a pause
}
