// "Book it without seeing it." agnt's accessibility audit on a synthetic
// clinic booking form. One take against the real agnt stack: the scripted AI
// runs window.__devtool.auditAccessibility() (axe-core, WCAG A and AA rules)
// and its 'comprehensive' mode (focus ring contrast) through PROXY EXEC,
// edits the working copy, reloads and runs both again. Counts, scores and
// selectors on screen are read live; the take throws when the report does not
// match what the voice says.
import {resetWorkCopy, WORK} from '../upstream.mjs';
import {applyEdits, execJSON, reload} from './shared.mjs';

const LANE = 600;
const ready = () => document.readyState === 'complete' && !!document.querySelector('#book');
const H = 'index.html';

const audit = (d) => execJSON(d, `window.__devtool.auditAccessibility().then(function(r){
  var by = r.raw.issuesByType, n = {};
  Object.keys(by).forEach(function(k){ n[k] = {count: by[k].count, impact: by[k].impact, sel: by[k].examples.map(function(e){return e.selector})}; });
  return {mode: r.mode, score: r.score, grade: r.grade, total: r.stats.totalIssues, by: n}; })`);
const ring = (d) => execJSON(d, `window.__devtool.auditAccessibility({mode:'comprehensive', raw:true}).then(function(r){
  var f = (r.fixable||[]).filter(function(x){return x.type==='focus-outline-contrast'});
  return {n: f.length, first: f[0] && f[0].message, sel: f.map(function(x){return x.selector})}; })`);
const nameOf = (d, sel) => execJSON(d, `window.__devtool.getA11yInfo(${JSON.stringify(sel)}).accessibleName || ''`);

const FIX = [
  [H, '<div class="field"><span>Full name</span><input id="name" name="name"></div>', '<div class="field"><label for="name">Full name</label><input id="name" name="name"></div>'],
  [H, '<div class="field"><span>Date of birth</span><input id="dob" name="dob"></div>', '<div class="field"><label for="dob">Date of birth</label><input id="dob" name="dob"></div>'],
  [H, '<span>Reason for visit</span>', '<label for="reason">Reason for visit</label>'],
  [H, 'class="icon" id="prev"', 'class="icon" id="prev" aria-label="Previous day"'],
  [H, 'class="icon" id="next"', 'class="icon" id="next" aria-label="Next day"'],
  [H, '<img id="doctor" src="/doctor.svg">', '<img id="doctor" src="/doctor.svg" alt="Dr. Osei in round glasses beside a red and green eye chart">'],
  ['styles.css', '--hint: #b3b3ab; --book: #8ccfa8;', '--hint: #4c4c46; --book: #0c7843;'],
];
const FIX_RING = [['styles.css', 'outline: 4px solid #f2a33c;', 'outline: 4px solid #111111;']];

export async function setup(d) {
  resetWorkCopy();
  await d.goto(d.env.PROXY_URL);
  await d.cf().waitForFunction(ready, undefined, {timeout: 20000});
  await audit(d);      // loads axe-core, so the take does not wait for it
  await d.sleep(600);
  return {};
}

export default async function run(d) {
  try { await film(d); } catch (e) { console.error('  FILM FAILED:', e && e.stack); throw e; }
}

async function film(d) {
  const log = [];
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 17}); };
  const want = (a, rule, n) => { if ((a.by[rule] || {}).count !== n) throw new Error(`the voice says ${n} × ${rule}; the audit says ${JSON.stringify(a.by[rule])}`); };

  // What a screen reader gets for each box: no name.
  const vo1 = d.say('n1', {wait: false});
  const push = d.push('.panel', {scale: 1.14, ms: 8000});
  await push;
  await vo1;
  const vo1b = d.say('n1b', {wait: false});
  await d.sleep(4600);
  for (const s of ['#name', '#dob', '#reason']) {
    const n = await nameOf(d, s);
    if (n) throw new Error(`${s} has the name "${n}"`);
    // The corners close on each box in turn; one plate speaks for all three.
    await d.label(s, s === '#reason' ? '3 boxes, no names · a screen reader has nothing to say' : '', {tone: 'bad'});
    await d.sleep(350);
  }
  d.beat('noname');
  await vo1b;

  await d.clearLabels();
  d.unfocus({ms: 600, wait: false});
  const vo2 = d.say('n2', {wait: false});
  await d.lane(LANE, {fit: 'scale'});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3600, sfx: false});
  await vo2;
  const vo2b = d.say('n2b', {wait: false});
  await show({t: 'user', s: 'can everyone book a visit?'}, {t: 'call', s: 'audit the accessibility'});
  const a0 = await audit(d);
  console.log('  before:', JSON.stringify(a0));
  if (a0.mode !== 'axe-core') throw new Error('audit fell back to ' + a0.mode);
  if (a0.grade !== 'F' || a0.total !== 10) throw new Error(`the voice says F and ten problems; measured ${a0.grade}, ${a0.total}`);
  want(a0, 'label', 2); want(a0, 'select-name', 1); want(a0, 'button-name', 2); want(a0, 'image-alt', 1); want(a0, 'color-contrast', 4);
  await vo2b;

  d.beat('grade');
  const vo3 = d.say('n3', {wait: false});
  await show({t: 'err', s: `grade ${a0.grade} · ${a0.score}/100`});
  for (const k of Object.keys(a0.by)) { await show({t: a0.by[k].impact === 'critical' ? 'err' : 'warn', s: `${k} ×${a0.by[k].count}`}); await d.sleep(260); }
  await d.score('Accessibility  {n}/100', a0.score, {tone: 'bad'});
  await vo3;

  const vo4 = d.say('n4', {wait: false});
  await d.label('#name', 'no label', {tone: 'bad'});
  await d.label('#dob', 'no label', {tone: 'bad'});
  await d.label('#reason', 'no label', {tone: 'bad'});
  await d.sleep(1500);
  await d.label('.actions', '2 buttons, no names', {tone: 'bad', only: true});
  await d.sleep(2700);
  await d.label('#doctor', 'no description', {tone: 'bad', only: true});
  await vo4;
  const vo5 = d.say('n5', {wait: false});
  await d.label('section > .hint', '', {tone: 'warn', only: true});
  await d.label('#policy', '', {tone: 'warn'});
  await d.label('aside .hint', '', {tone: 'warn'});
  await d.sleep(2600);
  await d.label('#book', 'too pale, in four places', {tone: 'bad'});
  await vo5;

  await d.clearLabels();
  d.beat('fix');
  const vo6 = d.say('n6', {wait: false});
  applyEdits(WORK, FIX);
  await show({t: 'note', s: ''}, {t: 'call', s: 'Edit index.html, styles.css'});
  await d.sleep(2300);
  await show({t: 'ok', s: '+ <label for="name">  ×3'});
  await d.sleep(1300);
  await show({t: 'ok', s: '+ aria-label="Next day"'});
  await d.sleep(1100);
  await show({t: 'ok', s: '+ alt text'});
  await d.sleep(1200);
  await show({t: 'ok', s: '+ darker text and button'});
  await reload(d, ready);
  for (const s of ['#name', '#next', '#doctor']) {
    const n = await nameOf(d, s);
    if (!n) throw new Error(`${s} still has no name`);
    console.log('  name', s, n);
  }
  await vo6;

  // Keyboard: real Tab presses, then the deeper check of the ring.
  d.beat('tab');
  const vo7 = d.say('n7', {wait: false});
  await d.focus('form', {scale: 1.35, ms: 600});
  await d.sleep(3800);
  await d.cf().locator('#name').focus();
  for (let i = 0; i < 4; i++) { await d.sleep(1100); await d.page.keyboard.press('Tab'); }
  await d.sleep(500);
  const r0 = await ring(d);          // focuses each control in turn to measure its ring
  await d.cf().locator('#next').focus();
  console.log('  ring before:', JSON.stringify(r0));
  if (!(r0.n > 0)) throw new Error('the deeper check did not flag the focus ring');
  await vo7;
  const vo8 = d.say('n8', {wait: false});
  await show({t: 'note', s: ''}, {t: 'call', s: 'audit it in depth'});
  await d.sleep(2200);
  await show({t: 'err', s: `focus ring too faint ×${r0.n}`}, {t: 'out', s: (r0.first.match(/[\d.]+:1 \(min [\d.]+:1\)/) || [''])[0]});
  await d.sleep(1900);
  applyEdits(WORK, FIX_RING);
  await show({t: 'ok', s: '+ dark focus ring'});
  await reload(d, ready);
  await d.cf().locator('#name').focus();
  await d.page.keyboard.press('Tab');
  await d.sleep(450);
  await d.page.keyboard.press('Tab');
  await vo8;

  d.unfocus({ms: 600, wait: false});
  const vo9 = d.say('n9', {wait: false});
  const a1 = await audit(d);
  const r1 = await ring(d);
  console.log('  after:', JSON.stringify(a1), JSON.stringify(r1));
  if (a1.grade !== 'A' || a1.total !== 0 || r1.n !== 0) throw new Error(`after the fix: ${a1.grade}, ${a1.total} problems, ${r1.n} faint rings`);
  await show({t: 'note', s: ''}, {t: 'call', s: 'run both audits again'});
  await d.sleep(1600);
  await show({t: 'ok', s: `problems ${a0.total} → ${a1.total}`}, {t: 'ok', s: `faint rings ${r0.n} → ${r1.n}`});
  await d.sleep(1200); // the A lands with the voice
  d.beat('after');
  await d.score('Accessibility  {n}/100', a1.score, {tone: 'good'});
  await d.badge(`${a0.grade} → ${a1.grade}`, `${a0.score} → ${a1.score}, same page, same audit`, {mode: 'stamp', at: 'bottom', tone: 'good', holdMs: 3000});
  await vo9;
  const vo9b = d.say('n9b', {wait: false});
  await d.sleep(2200);
  await d.unhud();
  await d.unpill();
  await d.lane(0, {ms: 600});
  await d.hideCursor();
  await vo9b;
  const vo10 = d.say('n10a', {wait: false, breathMs: 0});
  await d.push('.panel', {scale: 1.08, ms: 2000});
  await vo10;
  d.mark('tagline');
  await d.sleep(700);
}
