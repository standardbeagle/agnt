// With agnt. The walk to screen 3 is made once by the visible pointer; Claude
// (scripted) reads it from agnt's click history in the live page and plays it
// back through `proxy exec` after every reload. The cause comes from the real
// `diagnose` tool through `agnt mcp`, every control on the screen gets a check
// that runs in the page (checks.mjs), and the accessibility audit is agnt's
// own. The edits are real edits to the working copy (fixes.mjs). Everything on
// screen is read live; the take throws when a trip does not land on screen 3,
// a check that should hold does not, or a number the voice says is not so.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {WORK, resetWorkCopy} from '../upstream.mjs';
import {PATH} from '../tries.mjs';
import {FIXES} from '../fixes.mjs';
import {CHECKS, CONTROLS, checkCode} from '../checks.mjs';
import {applyEdits, execJSON} from '../../audit-accessibility/segments/shared.mjs';
import {startMCP} from '../../flow-history/segments/mcp.mjs';
import {hideButton} from '../../hero-pulse-ops/segments/agnt.mjs';

const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../out/.work/project');
const LANE = 600;
const need = (ok, what, got) => { if (!ok) throw new Error(`proof failed: ${what}; got ${JSON.stringify(got)}`); };
const until = (d, t0, ms) => d.sleep(Math.max(0, t0 + ms - d.now()));
const said = (d, id, share) => d.sayDurs[id] * 1000 * share;
const live = () => !!(window.__devtool && window.__devtool_core && window.__devtool_core.isConnected() && document.querySelector('#screen h1'));

const log = [];
const show = async (d, ...lines) => { log.push(...lines); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 14}); };

// --- the way there ----------------------------------------------------------
// readPath: the clicks and typed fields agnt recorded in this page.
const readPath = (d) => execJSON(d, `window.__devtool.interactions.getHistory(300)
  .filter(function (i) { return i.event_type === 'click' || i.event_type === 'input'; })
  .map(function (i) { return {type: i.event_type, sel: i.target.selector, value: i.value}; })`);
const playCode = (steps) => `(async function () {
  var dt = window.__devtool, t0 = performance.now();
  for (const s of ${JSON.stringify(steps)}) {
    await dt.waitForVisible(s.sel);
    var r = s.type === 'input' ? dt.fill(s.sel, s.value) : dt.clickElement(s.sel);
    if (r.error) throw new Error(s.sel + ': ' + r.error);
  }
  await dt.waitForVisible('body[data-step="3"] #wake');
  return {ms: Math.round(performance.now() - t0), step: document.body.dataset.step};
})()`;
// jump: reload the live page, play the path, and be on screen 3.
async function jump(d, st, {holdMs = 0} = {}) {
  const nav = await st.mcp.call('proxy', {action: 'navigate', id: d.env.PROXY_ID, direction: 'reload'});
  if (nav.isError) throw new Error('navigate failed: ' + nav.text);
  await d.waitFor(() => document.body.dataset.step === '1');
  await d.waitFor(live, undefined, {timeout: 15000});
  if (holdMs) await d.sleep(holdMs);
  const r = await execJSON(d, playCode(st.steps));
  need(r.step === '3' && r.ms < 1000, 'on screen 3 in less than a second', r);
  st.trips++;
  console.log(`  trip ${st.trips}: ${r.ms} ms`);
  return r;
}

// --- the list ---------------------------------------------------------------
// The film's own tick or cross on a control; the page cannot feel it.
const tick = (d, sel, ok) => d.cf().evaluate(([s, good]) => {
  let box = document.getElementById('film-ticks');
  if (!box) {
    box = document.createElement('div');
    box.id = 'film-ticks';
    box.style.cssText = 'position:fixed;inset:0;z-index:9;pointer-events:none';
    // They belong to screen 3: away while Back and Next are tried.
    const css = document.createElement('style');
    css.textContent = 'body:not([data-step="3"]) ~ #film-ticks { visibility: hidden; }';
    box.append(css);
    document.documentElement.append(box);
  }
  // On the corner of the control, or of the row that holds it, clear of its name.
  const e = document.querySelector(s), row = e.closest('.cabins label, .extras label') || e;
  const r = row.getBoundingClientRect(), x = e.id === 'quiet' || e.id === 'text' || e.id === 'wake' ? r.left : r.right;
  const m = document.createElement('b');
  m.textContent = good ? '✓' : '✕';
  m.style.cssText = `position:absolute;left:${x - 15}px;top:${r.top - 12}px;width:30px;height:30px;border-radius:50%;` +
    `display:grid;place-items:center;font:800 20px/1 sans-serif;color:#fff;background:${good ? '#0a7a4a' : '#cf2a10'};box-shadow:0 0 0 2px #fff`;
  box.append(m);
}, [sel, ok]);
// Also puts away agnt's marker, which otherwise stays on the last control.
const untick = (d) => d.cf().evaluate(() => { document.getElementById('film-ticks')?.remove(); window.__devtoolKit.spotlight.clear(); });
const check = (d, c) => execJSON(d, checkCode(c));
async function checkAll(d, {ms}) {
  const onScreen = await execJSON(d, CONTROLS);
  need([...onScreen].sort().join() === CHECKS.map((c) => c.sel).sort().join(), 'the list has every control on screen 3', onScreen);
  const failed = [], t0 = d.now();
  for (const [i, c] of CHECKS.entries()) {
    await until(d, t0, ms * i / CHECKS.length);
    const r = await check(d, c);
    await tick(d, c.sel, r.ok);
    d.sfx(r.ok ? 'tick' : 'thud');
    if (!r.ok) { failed.push({...c, why: r.why}); console.log(`  fails: ${c.name}: ${r.why}`); }
  }
  return failed;
}
const audit = (d) => execJSON(d, `window.__devtool.auditAccessibility().then(function (r) {
  var by = r.raw.issuesByType, n = {};
  Object.keys(by).forEach(function (k) { n[k] = {count: by[k].count, sel: by[k].examples.map(function (e) { return e.selector; })}; });
  return {mode: r.mode, grade: r.grade, total: r.stats.totalIssues, by: n}; })`);

export async function setup(d) {
  resetWorkCopy();
  fs.mkdirSync(PROJECT, {recursive: true});
  const mcp = startMCP({cwd: PROJECT, env: {AGNT_PROJECT_PATH: PROJECT}});
  await mcp.init();
  await d.goto(d.env.PROXY_URL);
  await d.waitFor(live, undefined, {timeout: 15000});
  await d.cf().evaluate(() => document.fonts.ready.then(() => true));
  await hideButton(d);
  await d.moveTo(1240, 700, {ms: 0});
  return {mcp, trips: 0, steps: []};
}

export default async function run(d) {
  const st = d.prep;
  try { await film(d, st); } catch (e) { console.error('  FILM FAILED:', e && e.stack); throw e; } finally { st.mcp.close(); }
}

async function film(d, st) {
  d.beat('stop');
  const t1 = d.now(), vo1 = d.say('a1', {wait: false});
  await d.push('.picks', {scale: 1.03, ms: 2600, frame: 'content'});
  await until(d, t1, said(d, 'a1', 0.3));
  await d.badge('agnt', 'wraps your AI coding tools · gives them an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3600, sfx: false});
  await until(d, t1, said(d, 'a1', 0.72));
  await d.unfocus({ms: 500, wait: false});
  await d.lane(LANE, {ms: 600, fit: 'scale'});
  await show(d, {t: 'user', s: 'Step 3 of 6: the promo code box is dead'});
  await vo1;

  // The last walk by hand, and agnt's record of it.
  d.beat('lastwalk');
  const vo2 = d.say('a2', {wait: false});
  for (const [action, sel, text] of PATH) {
    await d.cf().locator(sel).waitFor();
    await d.click(sel, {ms: 190, after: 20});
    if (action === 'type') await d.page.keyboard.type(text, {delay: 22});
  }
  await d.waitFor(() => document.body.dataset.step === '3');
  st.steps = await readPath(d);
  const clicks = st.steps.filter((s) => s.type === 'click').length, typed = st.steps.filter((s) => s.type === 'input').length;
  console.log('  path:', JSON.stringify(st.steps));
  need(clicks === 8 && typed === 1, 'eight clicks and one typed field recorded', st.steps);
  await show(d, {t: 'call', s: 'read the clicks agnt recorded'}, {t: 'ok', s: `${clicks} clicks and a number plate: the way to screen 3`});
  await vo2;

  d.beat('jump');
  const vo3 = d.say('a3', {wait: false});
  await d.hideCursor();
  await d.sleep(300);
  await show(d, {t: 'call', s: 'reload, play the clicks back'});
  const j = await jump(d, st, {holdMs: 1300});
  await show(d, {t: 'ok', s: `screen 3 in ${(j.ms / 1000).toFixed(1)} s`});
  await d.badge(`${(j.ms / 1000).toFixed(1)} s`, 'from screen 1 to screen 3 · nobody clicked', {tone: 'good', mode: 'stamp', at: 'bottom', holdMs: 2600});
  await vo3;

  // Why the box is dead.
  d.beat('cause');
  const t4 = d.now(), vo4 = d.say('a4', {wait: false});
  await d.click('#promo', {ms: 600, after: 200});
  const focused = await d.cf().evaluate(() => document.activeElement.id);
  need(focused !== 'promo', 'the promo code box is dead here too', focused);
  await show(d, {t: 'call', s: 'diagnose click #promo'});
  const dg = await st.mcp.call('diagnose', {action: 'click', proxy_id: d.env.PROXY_ID, selector: '#promo'});
  console.log('  diagnose:', dg.text.replace(/\n/g, ' | '));
  need(dg.structured?.verdict === 'obstructed' && /resolves to .*Help chat/.test(dg.text), 'agnt names the help chat', dg.text);
  await until(d, t4, said(d, 'a4', 0.42));
  await show(d, {t: 'err', s: `${dg.structured.verdict}: the click lands on "Help chat"`});
  await until(d, t4, said(d, 'a4', 0.56));
  await d.label('#help-chat', 'the closed help chat', {tone: 'bad', side: 'left'});
  d.sfx('thud');
  await vo4;
  await d.clearLabels();

  d.beat('fix');
  const t5 = d.now(), vo5 = d.say('a5', {wait: false});
  await d.hideCursor();
  applyEdits(WORK, FIXES.chat);
  await show(d, {t: 'call', s: 'Edit styles.css'}, {t: 'add', s: 'visibility: hidden'});
  await until(d, t5, said(d, 'a5', 0.3));
  await jump(d, st);
  await show(d, {t: 'ok', s: 'back on screen 3'});
  await until(d, t5, said(d, 'a5', 0.5));
  await d.type('#promo', 'HARBOUR15', {ms: 350, after: 20, delay: 30});
  await d.click('#apply', {ms: 250, after: 60});
  await d.waitFor(() => document.querySelector('#promo-note').textContent === '15% off', undefined, {timeout: 5000});
  await d.label('#total', '15% off', {tone: 'good', side: 'left'});
  d.sfx('chime');
  await vo5;
  await d.clearLabels();

  // Every control on the screen.
  d.beat('list');
  const t6 = d.now(), vo6 = d.say('a6', {wait: false});
  await d.hideCursor();
  await jump(d, st);
  await show(d, {t: 'call', s: `check all ${CHECKS.length} controls on screen 3`});
  await until(d, t6, said(d, 'a6', 0.34));
  const failed = await checkAll(d, {ms: said(d, 'a6', 0.62)});
  need(CHECKS.length === 25 && failed.map((f) => f.sel).join() === '#breakfast-minus,#dog', 'two of 25 fail: breakfast and the dog', failed);
  await vo6;

  d.beat('found');
  const t7 = d.now(), vo7 = d.say('a7', {wait: false});
  await show(d, {t: 'ok', s: `${CHECKS.length - failed.length} of ${CHECKS.length} work`});
  await until(d, t7, said(d, 'a7', 0.33));
  const seen = await d.cf().evaluate(() => ({breakfasts: document.querySelector('#breakfast-count').textContent,
    dog: document.querySelector('#dog').checked, fare: document.querySelector('#fare').innerText.replace(/\s+/g, ' ')}));
  need(seen.breakfasts === '−1' && !seen.dog && /Bring the dog €25/.test(seen.fare), 'both faults show on the page', seen);
  await untick(d);
  await show(d, {t: 'err', s: 'Breakfast − goes below zero'});
  await d.label('#breakfast-count', 'minus one breakfasts', {tone: 'bad', side: 'left'});
  await until(d, t7, said(d, 'a7', 0.64));
  await show(d, {t: 'err', s: 'Bring the dog: off, still €25'});
  await d.label(d.cf().locator('label[for="dog"]'), 'switched off', {tone: 'bad', only: true, side: 'bottom'});
  await d.label(d.cf().locator('#fare li', {hasText: 'Bring the dog'}), 'still charged', {tone: 'bad', side: 'left'});
  await vo7;
  await d.clearLabels();

  d.beat('audit');
  const t8 = d.now(), vo8 = d.say('a8', {wait: false});
  await show(d, {t: 'call', s: 'audit the accessibility'});
  const a0 = await audit(d);
  console.log('  audit before:', JSON.stringify(a0));
  need(a0.mode === 'axe-core' && Object.keys(a0.by).sort().join() === 'color-contrast,label', 'two kinds of problem', a0);
  need(a0.by.label.count === 1 && a0.by.label.sel.some((s) => /wake/.test(s)), 'the wake-up slider has no name', a0.by.label);
  await until(d, t8, said(d, 'a8', 0.3));
  await show(d, {t: 'err', s: 'label: the wake-up slider has no name'});
  await d.label('#wake', 'no name', {tone: 'bad', side: 'bottom'});
  await until(d, t8, said(d, 'a8', 0.76));
  await show(d, {t: 'err', s: `color-contrast: small print, ${a0.by['color-contrast'].count} places`});
  await d.label('.cabins', 'small print too pale', {tone: 'warn', only: true});
  await vo8;

  // Fix one, jump back, check it. And again.
  d.beat('fixes');
  const t9 = d.now(), vo9 = d.say('a9', {wait: false});
  // The four of them at once: "each of those could've been its own bug report".
  const four = [['#wake', 'no name', 'right'], ['.cabins', 'too pale', 'bottom'], ['#breakfast-count', 'minus one', 'left'],
    [d.cf().locator('#fare li', {hasText: 'Bring the dog'}), 'still charged', 'left']];
  for (const [i, [target, text, side]] of four.entries()) {
    await d.label(target, text, {tone: 'bad', side, only: i === 0});
    d.sfx('pop');
    await d.sleep(350);
  }
  const rounds = [['breakfast', 0.47, '#breakfast-minus', 'Edit app.js: breakfasts stop at zero'], ['dog', 0.76, '#dog', 'Edit app.js: no dog, no dog fee']];
  for (const [fix, share, sel, hud] of rounds) {
    await until(d, t9, said(d, 'a9', share));
    await d.clearLabels();
    applyEdits(WORK, FIXES[fix]);
    await show(d, {t: 'call', s: hud});
    await d.sleep(500);
    await jump(d, st);
    // One less needs one on order first: both halves of the pair run.
    for (const c of CHECKS.filter((x) => x.sel === sel || (fix === 'breakfast' && x.sel === '#breakfast-plus'))) {
      const r = await check(d, c);
      need(r.ok, `${c.name} works after its fix`, r);
      await tick(d, c.sel, true);
    }
    d.sfx('chime');
    await show(d, {t: 'ok', s: `screen 3 again · ${fix === 'dog' ? 'dog off, €0' : 'stops at zero'}`});
  }
  await vo9;

  d.beat('clean');
  const t10 = d.now(), vo10 = d.say('a10', {wait: false});
  applyEdits(WORK, FIXES.names);
  await show(d, {t: 'call', s: 'Edit app.js, styles.css: name the slider, darken the small print'});
  await until(d, t10, said(d, 'a10', 0.24));
  await jump(d, st);
  const left = await checkAll(d, {ms: said(d, 'a10', 0.34)});
  need(!left.length, 'all 25 controls work', left);
  await show(d, {t: 'ok', s: `${CHECKS.length} of ${CHECKS.length} controls work`});
  await untick(d);
  const a1 = await audit(d);
  console.log('  audit after:', JSON.stringify(a1));
  need(a1.mode === 'axe-core' && a1.total === 0, 'the audit is clean', a1);
  await until(d, t10, said(d, 'a10', 0.82));
  await show(d, {t: 'ok', s: 'accessibility audit: 0 problems'});
  await d.badge(`${CHECKS.length} of ${CHECKS.length}`, `controls work · ${st.trips} trips to screen 3, 0 clicks by hand`, {tone: 'good', mode: 'stamp', at: 'bottom', holdMs: 5200});
  await vo10;

  // Tagline: first words on the last shot; the cut is the pause before "bug."
  const vo11 = d.say('a11', {wait: false, breathMs: 0});
  await d.push('aside', {scale: 1.05, ms: 2200, frame: 'content'});
  await vo11;
  d.mark('tagline');
  await d.sleep(650);
}
