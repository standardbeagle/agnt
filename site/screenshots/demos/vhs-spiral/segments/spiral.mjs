// Three blind guesses vs one measured fix (v11), on the Orbit Arcade lobby.
// "Join lobby" ignores every click: a decorative sheen (.glare) lies over the
// hero card. Act 1: an AI assistant with no browser tool guesses three times
// (replayed sessions from attempts/*.json). Each guess is REALLY applied to
// the working copy and the page reloaded, and the cursor really clicks Join,
// so what the viewer sees is what each edit does: nothing. Act 2: the
// original files are restored, the user reports the bug in agnt's panel, and
// the same assistant, now through agnt, runs the layout check on the live
// page (PROXY EXEC, so agnt's panel shows the receipt and its agent spotlight
// rings the culprit), makes a one-line edit, reloads, re-runs the same check
// (the panel turns it into "Verified"), and the cursor clicks Join for real.
// The take throws when a claim the narration makes does not hold.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {hideButton} from '../../hero-pulse-ops/segments/agnt.mjs';

const demoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIVE = path.join(demoDir, 'out', 'live');
const APP = path.join(LIVE, 'app');
const attempts = [1, 2, 3].map((n) => JSON.parse(fs.readFileSync(path.join(demoDir, 'attempts', `${n}.json`), 'utf8')));
const LANE = 600;
const REPORT = 'Join lobby does nothing when I click it.';

// The assistant's check through agnt: what intercepts clicks on the page.
// One compact answer so agnt's panel can compare the two runs ("issues").
const CHECK = `(function(){var r=__devtool.diagnoseLayoutIssues();` +
  `var f=(r.findings||[]).filter(function(x){return x.check==='click-interception'});` +
  `var j=f.filter(function(x){return /#join\\b/.test(x.selector||'')})[0];` +
  `var by='';if(j){try{var e=document.querySelector(j.cause);by=e&&e.classList.length?'.'+e.classList[0]:String(j.cause)}catch(x){by=String(j.cause)}}` +
  `return JSON.stringify({issues:f.length,join:j?1:0,by:by,els:f.map(function(x){return String(x.selector||'').split(/\\s*>\\s*/).pop()}).join(' ')})})()`;

const applyEdit = (e) => {
  const f = path.join(APP, e.file);
  const src = fs.readFileSync(f, 'utf8');
  if (e.append) return fs.writeFileSync(f, src + '\n' + e.append + '\n');
  if (src.split(e.find).length !== 2) throw new Error(`attempt edit target not found once in ${e.file}`);
  fs.writeFileSync(f, src.replace(e.find, e.replace));
};
const restore = () => { for (const f of fs.readdirSync(path.join(LIVE, 'orig'))) fs.copyFileSync(path.join(LIVE, 'orig', f), path.join(APP, f)); };

const ready = async (d) => {
  for (let i = 0; ; i++) {
    await d.sleep(150);
    try { if (await d.cf().evaluate(() => !!window.__devtool && window.__devtool_core.isConnected() && !!document.getElementById('join') && document.querySelectorAll('#game-grid article').length > 0)) return; } catch { /* mid-navigation */ }
    if (i > 80) throw new Error('page never came back after reload');
  }
};
const reloadPlain = async (d) => { await d.cf().evaluate(() => location.reload()); await d.sleep(300); await ready(d); };
const reloadAgnt = async (d) => { await d.agentExec('setTimeout(function(){location.reload()},30); "reloading"'); await d.sleep(300); await ready(d); };
const joinText = (d) => d.cf().evaluate(() => document.getElementById('join').textContent.trim());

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

export async function setup(d) {
  restore();
  await reloadPlain(d);
  return {};
}

export default async function run(d) {
  const log = [];
  let title = 'AI assistant · no browser · replayed session';
  const show = async (...lines) => { log.push(...lines); await d.hud(log, {title, pos: 'lane', maxLines: 22}); };
  const kind = {in: 'user', out: 'out', edit: 'warn', verdict: 'ok'};
  // Click Join for real and prove the page ignored it.
  const tryJoin = async (times = 1) => {
    for (let i = 0; i < times; i++) await d.click('#join', {ms: i ? 120 : 450, after: 140});
    await d.sleep(200);
    const t = await joinText(d);
    if (t !== 'Join lobby') throw new Error(`narration says Join does nothing; it reads "${t}"`);
  };

  // --- 0s: the bug, on motion ---------------------------------------------------
  // agnt's button would sit on Join, and this assistant has no agnt yet.
  const showButton = await hideButton(d);
  const vo1 = d.say('n1', {wait: false});
  const push = d.push('#hero', {scale: 1.3, ms: 3600});
  await d.moveTo(900, 600, {ms: 700});
  await push;
  await vo1;
  const vo1b = d.say('n1b', {wait: false});
  await d.sleep(500);
  await tryJoin(1);
  await d.sleep(1700); // the voice: "a couple more times"
  await tryJoin(2);
  await d.label('#join', 'clicked 3× · nothing', {tone: 'bad'});
  await d.sleep(1300);
  await d.label('#join', 'should be: Joining…', {tone: 'warn', only: true});
  await vo1b;
  await d.clearLabels();

  // --- act 1: three blind rounds; each verdict waits for its line ----------------------------
  await d.lane(LANE, {ms: 600});
  await clearIndicator(d, LANE);
  await d.focus('#hero', {scale: 1.25, ms: 500, wait: false});
  await show({t: 'note', s: 'no browser tool: it cannot see the page'});
  const pace = [2300, 1200, 1000]; // ms a line stays before the next, under the voice
  for (let i = 0; i < 3; i++) {
    const a = attempts[i];
    const vo = d.say('n' + (i + 2), {wait: false});
    for (const ln of a.lines) {
      await show({t: kind[ln.kind] || 'out', s: ln.text});
      if (ln !== a.lines.at(-1)) await d.sleep(pace[i]);
    }
    await vo;
    const verdict = d.say(`n${i + 2}b`, {wait: false});
    applyEdit(a.edit);
    await reloadPlain(d);
    await tryJoin(i === 0 ? 2 : 1);
    await show({t: 'err', s: 'NOT FIXED · Join still ignores clicks'});
    d.sfx('thud');
    await d.pill(`attempts ${i + 1} · fixed 0`, {tone: 'bad'});
    await verdict;
  }

  // --- reset: the same assistant, through agnt ----------------------------------
  const vo5 = d.say('n5', {wait: false});
  d.sfx('whoosh');
  restore();
  await reloadPlain(d);
  await d.unpill();
  await showButton();
  title = 'Claude · via agnt';
  log.length = 0;
  await show({t: 'note', s: 'restored the original files'});
  await d.lane(0, {ms: 500});
  await d.unhud();
  await d.unfocus({ms: 400, wait: false});
  // Name agnt on screen as the voice does, before its panel opens.
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3400, sfx: false});
  await d.push('#hero', {scale: 1.1, ms: 2200, wait: true}); // keep moving under the badge
  await d.unfocus({ms: 400});
  await vo5;
  const vo5b = d.say('n5b', {wait: false});
  await d.page.evaluate(() => window.__devtool.indicator.togglePanel(true));
  await d.sleep(400);
  await panelZoom(d, 1.6);
  await d.sleep(600);
  await d.click('#__devtool-message', {frame: 'chrome', ms: 400});
  // Word by word: per-key typing is slow under the recorder; the words still
  // land one at a time, readable on the magnified panel.
  for (const w of REPORT.split(/(?<= )/)) { await d.page.keyboard.insertText(w); await d.sleep(70); }
  await d.click(d.page.locator('button', {hasText: 'Send'}).first(), {frame: 'chrome', ms: 300, after: 300});
  await vo5b;

  // --- measure: what is on top of Join ----------------------------------------
  const vo6 = d.say('n6', {wait: false});
  await panelZoom(d, 1, 300);
  await d.sleep(300);
  await d.page.evaluate(() => window.__devtool.indicator.togglePanel(false));
  await d.hideCursor();
  await d.lane(LANE, {ms: 600});
  await clearIndicator(d, LANE);
  await show({t: 'user', s: REPORT}, {t: 'call', s: 'check what intercepts clicks'});
  const c0 = JSON.parse(await d.agentExec(CHECK).then((res) => {
    const j = JSON.parse(Buffer.from(res.split('\n').pop(), 'base64').toString());
    if (!j.success) throw new Error('exec failed: ' + j.error);
    return typeof j.result === 'string' ? j.result : JSON.stringify(j.result);
  }));
  if (!c0.join || !c0.by) throw new Error('the check does not report Join covered: ' + JSON.stringify(c0));
  await show({t: 'err', s: `#join covered by ${c0.by}`}, ...(c0.issues > 1 ? [{t: 'out', s: `${c0.issues} controls blocked in all`}] : []));
  await d.focus('#hero', {scale: 1.25, ms: 500, wait: false});
  await d.agentExec(`__devtool.inspect('${c0.by}')`);
  await show({t: 'call', s: `inspect ${c0.by}`}, {t: 'out', s: 'a see-through sheen, on top'});
  await d.label(c0.by, 'invisible · on top of Join', {tone: 'bad'});
  d.beat('glare');
  await vo6;

  // --- one line, reload, the same check -----------------------------------------
  const vo7 = d.say('n7', {wait: false});
  await d.clearLabels();
  const css = path.join(APP, 'styles.css');
  const src = fs.readFileSync(css, 'utf8');
  const from = '.glare {\n  position: absolute;';
  if (src.split(from).length !== 2) throw new Error('styles.css lost the .glare rule');
  fs.writeFileSync(css, src.replace(from, '.glare {\n  pointer-events: none;\n  position: absolute;'));
  await show({t: 'note', s: ''}, {t: 'call', s: 'edit styles.css'}, {t: 'ok', s: '+ .glare { pointer-events: none }'});
  await d.sleep(600);
  await show({t: 'call', s: 'reload, check again'});
  await reloadAgnt(d);
  const c1 = JSON.parse((await d.agentExec(CHECK).then((res) => {
    const j = JSON.parse(Buffer.from(res.split('\n').pop(), 'base64').toString());
    return typeof j.result === 'string' ? j.result : JSON.stringify(j.result);
  })));
  if (c1.join || c1.issues !== 0) throw new Error('narration says nothing blocks Join now: ' + JSON.stringify(c1));
  await show({t: 'ok', s: `nothing on top of Join  (was ${c0.issues})`});
  d.sfx('chime');
  await vo7;

  // --- the moment: the click lands -------------------------------------------------
  await d.lane(0, {ms: 500});
  await d.unhud();
  await hideButton(d);
  await d.focus('#hero', {scale: 1.3, ms: 500});
  await d.click('#join', {ms: 500, after: 300});
  d.beat('joined');
  const vo8 = d.say('n8', {wait: false});   // said once the click has landed
  const t = await joinText(d);
  if (t === 'Join lobby') throw new Error('narration says Join responds; it did not');
  await d.label('#join', 'one click · it responds', {tone: 'good', side: 'bottom'});
  d.sfx('chime');
  await d.focus('#join', {scale: 1.5, ms: 4200, wait: false}); // slow push to the end, the button and its label in view
  await vo8;
  // The tagline starts on the last shot; the cut to the card is the pause
  // before "eyes."
  const vo9 = d.say('n9a', {wait: false, breathMs: 0});
  await vo9;
}
