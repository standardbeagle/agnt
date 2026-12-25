// README film: the core loop in about a minute, made to be read muted at GitHub
// width (1280x720, labels and lane type at >= 26 px). One continuous take
// against the real agnt stack, Pulse Ops showcase app in a working copy:
//   Claude says "done" → the map pins ignore clicks and the Incidents panel
//   opens mid-page → agnt's layout check (diagnoseLayoutIssues through PROXY
//   EXEC) names each problem and its cause → the scripted AI applies the
//   showcase's real layout edits → agnt checks again: 0 → a pin click opens
//   the site card and the panel opens at the right edge.
// The take throws when a measurement does not hold. Numbers on screen are
// read live; the narration states only what the take asserts.
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {BEATS} from '../../../showcase/pulse-ops/beats.mjs';
import {resetWorkCopy} from '../upstream.mjs';
import {applyEdits, clearCards, execJSON, incidentsRead, reload} from './agnt.mjs';

const demoDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const WORK = path.join(demoDir, 'out', '.work', 'app');
const beat = (id) => BEATS.find((b) => b.id === id);

const LANE = 427;                 // the app pane gets 853 px, showing the full 1280 layout scaled
const TITLE = 'Claude · via agnt';
const PIN = '#pins .pin:has-text("Ashby Cross")';
const call = (s) => ({t: 'call', s});
const appReady = () => {
  const v = document.querySelector('#t-load .tile-val');
  return v && v.textContent.trim() !== '—' && document.querySelectorAll('#pins .pin').length > 0;
};
const diagnose = (d) => execJSON(d, `(function(){
  function nm(sel){try{var e=sel&&document.querySelector(sel);if(!e)return sel||'';if(e.id)return '#'+e.id;
    var c=(e.getAttribute('class')||'').trim().split(/\\s+/)[0];return e.localName+(c?'.'+c:'')}catch(x){return sel||''}}
  var r=__devtool.diagnoseLayoutIssues();
  return {count:r.count,findings:r.findings.map(function(f){return {check:f.check,el:nm(f.selector),cause:nm(f.cause),prop:f.cause_property}})}})()`);
const ORDER = ['containing-block-trap', 'click-interception', 'content-spill', 'ineffective-zindex', 'clipped-descendant'];
const groups = (fs0) => {
  const g = new Map();
  for (const f of fs0) {
    if (!g.has(f.check)) g.set(f.check, {n: 0, f});
    g.get(f.check).n++;
  }
  return [...g.entries()].map(([check, {n, f}]) => ({check, n, el: f.el, cause: f.cause}))
    .sort((a, b) => ORDER.indexOf(a.check) - ORDER.indexOf(b.check));
};
// Plain words for each check, so a muted viewer can read the lane.
const PLAIN = {
  'containing-block-trap': 'panel trapped by a transform',
  'click-interception': 'clicks eaten by an overlay',
  'content-spill': 'content spills out of its column',
  'ineffective-zindex': 'z-index has no effect',
  'clipped-descendant': 'content clipped',
};
const siteCard = (cf) => cf.evaluate(() => {
  const c = document.querySelector('#site-card');
  if (!c) return null;
  const r = c.getBoundingClientRect();
  return r.width > 0 ? c.textContent : null;
});

// The app replaces every pin on each one-second poll, and a press that spans a
// replacement never becomes a click. Resolves just after one, so the next click lands.
const pinsRedrawn = (cf) => cf.evaluate(() => new Promise((resolve, reject) => {
  const late = setTimeout(() => reject(new Error('the map pins were not redrawn within 5 s')), 5000);
  const seen = new MutationObserver(() => { seen.disconnect(); clearTimeout(late); resolve(); });
  seen.observe(document.querySelector('#pins'), {childList: true});
}));

export async function setup(d) {
  resetWorkCopy();
  await reload(d, appReady);
  await d.sleep(1200);
  if (d.session) await incidentsRead(d.session.code).catch(() => {});
  await clearCards(d);
  await d.sleep(300);
  return {};
}

export default async function run(d) {
  try { await take(d); } catch (e) { console.error('  TAKE ERROR:', e && e.stack || e); throw e; }
}

async function take(d) {
  const cf = d.cf();
  if (!d.session) throw new Error('readme-hero needs "agentSession": true');
  const log = [];
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {title: TITLE, pos: 'lane', maxLines: 13}); };
  const fresh = async (...ls) => { log.length = 0; await show(...ls); };
  // The trapped panel's Close button sits above the page top, so the take
  // closes it from script (no fake click on something off screen).
  const closeDrawer = async () => { await cf.evaluate(() => document.querySelector('#drawer').classList.remove('open')); await d.sleep(150); };
  const drawerMid = () => cf.evaluate(() => { const r = document.querySelector('#drawer').getBoundingClientRect(); return r.width > 0 && r.right < innerWidth - 40; });

  // ── HOOK: Claude's "done" is on screen from the first frame; the camera
  // drifts toward the map while the voice says it looks done ──
  await d.lane(LANE, {ms: 10, fit: 'scale'}); // the full 1280 layout, scaled: map, panel and Incidents all on camera
  await show({t: 'user', s: 'build the grid ops dashboard'}, {t: 'ok', s: 'Done. The dashboard is ready.'});
  const vo0 = d.say('n0', {wait: false});
  // The camera moves through the whole opening line (the cursor glide alone
  // reads as a still picture).
  await d.push(PIN, {scale: 1.25, ms: 4200});
  await vo0;
  const vo1a = d.say('n1a', {wait: false});
  await d.push(PIN, {scale: 1.5, ms: 1100}); // still before the click, so the cursor lands on the pin
  await d.click(PIN, {ms: 600, after: 120});
  if (await siteCard(cf)) throw new Error('narration says the pins ignore clicks; the site card opened');
  await d.label(PIN, 'click: nothing happens', {tone: 'bad'});
  await vo1a;

  // ── The second bug ──
  await d.clearLabels();
  await d.unfocus({ms: 450});
  const vo1b = d.say('n1b', {wait: false});
  await d.click('#open-incidents', {ms: 400, after: 250});
  if (!(await drawerMid())) throw new Error('narration says the panel opens mid-page; it did not');
  await d.label('#incident-list', 'Incidents: opens mid-page', {tone: 'bad', only: true});
  await vo1b;
  await d.clearLabels();
  await closeDrawer();

  // ── What agnt is, on screen while the voice says it; the lane waits ──
  const vo2 = d.say('n2', {wait: false});
  await d.push('.main', {scale: 1.06, ms: 2200});
  await d.label('.main', 'your live page, seen through agnt', {tone: 'info', only: true}); // after the push, which would carry it off the pane
  await vo2;
  await d.clearLabels();
  await show({t: 'note', s: ''}, {t: 'user', s: 'Check this page for layout problems.'});

  // ── The result, and each finding pinned on the page as it lands ──
  const L0 = await diagnose(d);
  const G0 = groups(L0.findings);
  const by = (c) => G0.find((g) => g.check === c);
  const trap = by('containing-block-trap'), eaten = by('click-interception'), zi = by('ineffective-zindex');
  if (L0.count !== 14 || !trap || !eaten || !zi || zi.n !== 4)
    throw new Error(`narration says fourteen problems: a trapped panel, eaten clicks and four z-index rules; got ${L0.count}: ` + G0.map((g) => `${g.check}×${g.n}`).join(','));
  d.beat('found');
  const vo2b = d.say('n2b', {wait: false});
  await d.sleep(1500);
  await show(call('diagnose the layout'));
  await d.sleep(2600);                         // the count lands on "fourteen"
  await show({t: 'err', s: `${L0.count} layout problems`});
  await d.score('Layout problems  {n}', L0.count, {tone: 'bad'});
  await vo2b;

  const vo3 = d.say('n3', {wait: false});
  await show({t: 'out', s: `${eaten.n} map pins blocked`});
  await d.frame(['#map'], {pad: 90, max: 1.35, ms: 600});
  await d.label('#map .map-vignette', `overlay blocks ${eaten.n} pins`, {tone: 'bad', only: true});
  await vo3;
  const vo3b = d.say('n3b', {wait: false});
  await show({t: 'out', s: `${trap.n} panel trapped`});
  await d.clearLabels();
  await d.unfocus({ms: 450});
  await d.click('#open-incidents', {ms: 400, after: 200});
  await d.label('#drawer', 'trapped · by main { transform }', {tone: 'bad', only: true});
  await vo3b;
  const vo3c = d.say('n3c', {wait: false});
  await d.clearLabels();
  await closeDrawer();
  await show({t: 'out', s: `${zi.n} z-index rules ignored`});
  await d.push('#t-load', {scale: 1.35, ms: 900});
  await d.label('#t-load .trend', 'z-index: 2 · ignored', {tone: 'bad', only: true});
  await vo3c;
  await d.clearLabels();

  // ── Fix, then agnt checks again ──
  await d.unfocus({ms: 500, wait: false});
  const vo4 = d.say('n4', {wait: false});
  applyEdits(WORK, beat('01-layout').edits);
  await fresh(call('Edit index.html, styles.css'),
    {t: 'ok', s: '+ panel moved out of <main>'}, {t: 'ok', s: '+ overlay: pointer-events: none'},
    {t: 'ok', s: '- .trend { z-index: 2 }'});
  await d.sleep(2200);
  await reload(d, appReady);
  const L1 = await diagnose(d);
  if (L1.count !== 0) throw new Error(`narration says zero; found ${L1.count}: ` + JSON.stringify(L1.findings.slice(0, 3)));
  await show({t: 'note', s: ''}, call('check the layout again'), {t: 'ok', s: `${L0.count} → 0 layout problems`});
  await d.score('Layout problems  {n}', 0, {tone: 'good', ms: 0});
  await vo4;

  // ── Proof on the page: the same clicks now work ──
  await d.push(PIN, {scale: 1.5, ms: 700});   // this click must land: the card is the proof
  await pinsRedrawn(cf);
  await d.click(PIN, {ms: 300, after: 120});
  if (!(await siteCard(cf))) throw new Error('narration says the pin opens; no site card after the fix');
  const vo5 = d.say('n5', {wait: false});      // said once the card is on screen
  await d.label(PIN, 'click: it opens', {tone: 'good'});
  await vo5;
  await d.clearLabels();
  const vo5b = d.say('n5b', {wait: false});
  await d.unfocus({ms: 500});
  await d.click('#open-incidents', {ms: 400, after: 350});
  const edge = await cf.evaluate(() => { const r = document.querySelector('#drawer').getBoundingClientRect(); return r.top >= 0 && r.right >= innerWidth - 1 && r.width > 100; });
  if (!edge) throw new Error('narration says the panel opens at the right edge; it did not');
  await d.label('#drawer', 'opens at the right edge', {tone: 'good', only: true});
  d.mark('payoff');
  await vo5b;
  await d.say('n5c');

  // ── A beat on the fixed page, then the card: the tagline is said whole on it ──
  await d.sleep(1400);                         // the open panel holds before the card's dissolve
  d.mark('tagline');
  await d.sleep(600);
}
