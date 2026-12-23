// The same broken page, given to each way an AI can reach a browser. What the
// other ways return is measured on the page itself, without agnt, in a plain
// Playwright page opened before the take (setup); the take throws if any of it
// stops being true:
//   script      click Incidents, then expect the panel to be visible: passes
//   snapshot    the AI-mode accessibility tree Playwright MCP reads: the
//               panel's text, no positions (they are an option, off by default)
//   dev tools   console errors 0, every response 2xx
//   screenshot  a picture of the panel in the wrong place
// The MCP servers' own answers on this page are on the film's docs page.
import {HOUSE, LANE, SPILL_FIX, appReady, applyEdits, beat, call, diagnose, drawerRect, groups, guarded, laneLog, prepare, reload, showGroups,
  tagline, workDir} from '../../intro/kit.mjs';
import {demoDir, reset} from '../upstream.mjs';
import {fitWords} from '../../../engine/lib/util.mjs';

const WORK = workDir(demoDir);

async function withoutAgnt(d) {
  const ctx = await d.page.context().browser().newContext({viewport: {width: 1280, height: 720}});
  try {
    const p = await ctx.newPage();
    const errors = [], codes = [];
    p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('response', (r) => codes.push(r.status()));
    await p.goto(`http://127.0.0.1:${d.env.UPSTREAM_PORT}/`);
    await p.waitForFunction(appReady);
    await p.getByRole('button', {name: 'Incidents'}).click();
    const drawer = p.locator('#drawer');
    await drawer.waitFor({state: 'visible', timeout: 5000});
    await p.waitForTimeout(600); // the slide-in has ended
    const box = await drawer.evaluate((e) => { const r = e.getBoundingClientRect(); return {right: r.right, vw: innerWidth}; });
    const tree = await p.locator('body').ariaSnapshot({mode: 'ai'}); // what Playwright MCP hands an AI
    return {visible: await drawer.isVisible(), box, tree, errors, codes};
  } finally { await ctx.close(); }
}

export async function setup(d) {
  reset();
  const plain = await withoutAgnt(d);
  console.log('  without agnt:', JSON.stringify({visible: plain.visible, box: plain.box, errors: plain.errors, codes: plain.codes}));
  if (!plain.visible) throw new Error('the voice says the script passes: the panel is visible');
  if (Math.abs(plain.box.right - plain.box.vw) < 100) throw new Error('the panel should be off its place on the plain page: ' + JSON.stringify(plain.box));
  if (!/Open incidents/.test(plain.tree) || /\[box=|\d+px/.test(plain.tree)) throw new Error('the voice says the panel is in the snapshot, without a position:\n' + plain.tree);
  if (plain.errors.length || plain.codes.some((c) => c < 200 || c > 299)) throw new Error('the voice says no errors and every request fine: ' + JSON.stringify(plain));
  await prepare(d);
  return {plain};
}

export default guarded(async (d) => {
  const {plain} = d.prep;
  const {show, fresh} = laneLog(d, 'the same page · four other ways in', 20);

  const v0 = d.say('c0', {wait: false});
  await d.push('.top-right', {scale: 1.35, ms: 3400});
  await d.click('#open-incidents', {ms: 420, after: 250});
  await d.unfocus({ms: 600});
  const r0 = await drawerRect(d);
  if (r0.vw - r0.right < 100) throw new Error('the panel should open away from the right edge: ' + JSON.stringify(r0));
  await d.label('#drawer', 'opens mid-page', {tone: 'bad'});
  await v0;
  await d.clearLabels();
  const v1 = d.say('c1', {wait: false});
  await d.lane(LANE, {ms: 700});
  await show({t: 'note', s: 'what does each one tell your AI?'});
  await v1;

  d.beat('script');
  const v2 = d.say('c2', {wait: false});
  await show({t: 'note', s: ''}, call('Playwright script'), {t: 'out', s: '  click Incidents'}, {t: 'out', s: '  expect(panel).toBeVisible()'});
  await d.sleep(2600);
  await show({t: 'ok', s: '  passed'});
  await v2;

  d.beat('snapshot');
  const v3 = d.say('c3', {wait: false});
  const row = fitWords(plain.tree.split('\n').find((l) => /Open incidents/.test(l)).trim(), 60);
  await show({t: 'note', s: ''}, call('page snapshot, for AI'), {t: 'out', s: '  ' + row}, {t: 'warn', s: '  text and roles · no position'});
  await v3;

  d.beat('devtools');
  const v4 = d.say('c4', {wait: false});
  await show({t: 'note', s: ''}, call('dev tools'), {t: 'ok', s: `  console errors: ${plain.errors.length}`}, {t: 'ok', s: `  requests: ${plain.codes.length} of ${plain.codes.length} fine`});
  await v4;

  d.beat('screenshot');
  const v5 = d.say('c5', {wait: false});
  await show({t: 'note', s: ''}, call('screenshot'), {t: 'warn', s: '  shows it · cannot say why'});
  await d.label('.drawer-head', 'you can see it · but not why', {tone: 'warn', side: 'bottom'});
  await v5;
  await d.clearLabels();
  await d.say('c6');

  d.beat('agnt');
  const v7 = d.say('c7', {wait: false});
  await d.badge('agnt', HOUSE, {mode: 'stamp', at: 'bottom', holdMs: 3600, sfx: false});
  await d.sleep(1800);
  await d.hud([call('diagnose the layout')], {title: 'Claude · via agnt', pos: 'lane', maxLines: 18});
  const L0 = await diagnose(d);
  const G = groups(L0.findings);
  const trap = G.find((g) => g.check === 'containing-block-trap');
  if (!trap || trap.el !== '#drawer' || trap.prop !== 'transform') throw new Error('the voice says a transform traps the panel: ' + JSON.stringify(G));
  const agnt = laneLog(d);
  await agnt.show(call('diagnose the layout'), {t: 'err', s: `${L0.count} problems, each with its cause`});
  await showGroups(d, agnt.show, G.slice(0, 4), 300);
  await d.score('Layout problems  {n}', L0.count, {tone: 'bad'});
  await d.label('.drawer-head', 'trapped here · by a transform on <main>', {tone: 'bad', side: 'bottom'});
  await v7;

  const v8 = d.say('c8', {wait: false});
  await d.clearLabels();
  applyEdits(WORK, [...beat('01-layout'), ...SPILL_FIX]);
  await reload(d, appReady);
  const L1 = await diagnose(d);
  if (L1.count !== 0) throw new Error('the voice says zero: ' + JSON.stringify(L1.findings.slice(0, 3)));
  await agnt.fresh(call('Edit index.html, styles.css'), call('check the layout again'), {t: 'ok', s: `${L0.count} → 0 problems`});
  await d.score('Layout problems  {n}', 0, {tone: 'good'});
  await d.click('#open-incidents', {ms: 420, after: 600});
  const r1 = await drawerRect(d);
  if (Math.abs(r1.right - r1.vw) > 20) throw new Error('the panel should open at the right edge: ' + JSON.stringify(r1));
  await d.label('.drawer-head', 'where it belongs', {tone: 'good'});
  await v8;
  await d.clearLabels();

  d.beat('more');
  const v9 = d.say('c9', {wait: false});
  await d.unpill();
  await agnt.fresh({t: 'note', s: 'and the layout check is one of them'});
  for (const s of ['build and server errors, file and line', 'browser errors, sent as they happen', 'a failing network, on demand', 'you point at the page, it gets the element', 'every fix checked again']) {
    await d.sleep(1100);
    await agnt.show({t: 'ok', s});
  }
  await v9;

  const v10 = d.say('c10', {wait: false});
  await fresh({t: 'note', s: 'keep them for what they do best'}, {t: 'out', s: 'Playwright: your test suite'}, {t: 'out', s: 'computer use: native apps'},
    {t: 'out', s: 'Chrome extension: sites you sign in to'}, {t: 'note', s: ''}, {t: 'ok', s: 'agnt: the app you are building'});
  await v10;
  await d.click('#close-drawer', {ms: 300, after: 100});
  await d.unhud();
  await d.lane(0, {ms: 500});
  await tagline(d, 'c11a', '.top-right', 1, 1.12);
});
