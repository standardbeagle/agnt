// The design library page (the proxy serves it to the local browser), the
// Button Matrix, the findings, the fix, a recheck of just that finding, and
// the re-rendered matrix.
import fs from 'node:fs';
import path from 'node:path';
import {WORK} from '../upstream.mjs';
import {designlib, buttonStates, storyKinds} from './designlib.mjs';

const LANE = 760;

export default async function run(d) {
  try { await film(d); } catch (e) { console.error('  FILM FAILED:', e && e.stack); throw e; }
}

const openButtonMatrix = async (d) => {
  const family = (await buttonStates(d)).family;
  // Prefer the overview's "components with findings" link; fall back to the
  // component card's Matrix link. Scroll it on camera, then click it.
  let link = d.cf().locator(`a[href="?matrix=${family}#matrix"]`).first();
  if (!(await link.count())) throw new Error('no Matrix link for the button family');
  await link.scrollIntoViewIfNeeded();
  await d.sleep(500);
  await d.click(link);
  await d.cf().waitForSelector('#compare', {timeout: 15000});
  await d.sleep(500);
};

async function film(d) {
  const log = [];
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {pos: 'lane', maxLines: 14}); };
  const call = (s) => ({t: 'call', s});
  const s0 = await buttonStates(d);
  const contrast = s0.findings.find((f) => f.kind === 'contrast');
  if (contrast.measured !== '1.80:1') throw new Error('narration says 1.8 to 1; measured ' + contrast.measured);

  // ── The library, then the Button Matrix.
  const vo4 = d.say('n4', {wait: false});
  const coverage = d.cf().getByText(/states checked in isolation/).first();
  if (await coverage.count()) { await d.sleep(1200); await d.label(coverage, 'every state rendered from the CSS', {tone: 'info'}); await d.sleep(2000); await d.clearLabels(); }
  else await d.sleep(3200);
  await openButtonMatrix(d);
  await vo4;

  const vo5 = d.say('n5', {wait: false});
  await d.cf().evaluate(() => document.querySelector('#compare').scrollIntoView({block: 'start'}));
  await d.sleep(800);
  d.beat('grid');
  await d.label('#compare tbody tr:first-child th, #compare tbody tr:first-child td:first-child', 'each row: a variant', {tone: 'info'}).catch(() => {});
  await d.sleep(1400);
  await d.label('#compare thead th:nth-child(3)', 'each column: a state from the CSS', {tone: 'info'}).catch(() => {});
  await d.sleep(1600);
  await d.label('#compare thead th:nth-child(4)', 'no focus ring', {tone: 'bad', only: true}).catch(() => {});
  await vo5;
  await d.clearLabels();

  // ── The findings.
  const vo6 = d.say('n6', {wait: false});
  const cards = d.cf().locator('section[aria-labelledby="findings"] .mx-card');
  if (await cards.count() !== 3) throw new Error(`expected three finding cards, saw ${await cards.count()}`);
  const callouts = ['no focus ring on any button', `hover text ${contrast.measured}, needs 4.5:1`, 'this rule matches nothing here'];
  for (let i = 0; i < 3; i++) {
    await cards.nth(i).evaluate((el) => el.scrollIntoView({block: 'center'}));
    await d.focus(cards.nth(i), {ms: 700});          // fit the card: selector, measurement, previews
    await d.label(cards.nth(i), callouts[i], {tone: i < 2 ? 'bad' : 'warn', only: true});
    await d.sleep(i < 2 ? 2300 : 1100);
  }
  await vo6;

  // ── Claude changes the rule the finding names, and crawls again.
  // Back to the two high findings: the rules they name are the ones Claude changes.
  await d.clearLabels();
  await d.unfocus({ms: 400, wait: false});
  await cards.nth(0).evaluate((el) => el.scrollIntoView({block: 'start'}));
  await d.lane(LANE, {side: 'right'});
  const vo7 = d.say('n7', {wait: false});
  const css = path.join(WORK, 'kiln.css');
  let src = fs.readFileSync(css, 'utf8');
  const edits = [['.btn:focus{outline:none}', '.btn:focus-visible{outline:2px solid var(--brand);outline-offset:2px}'],
    ['.btn--ghost:hover{background:var(--paper);color:#b8c2d0}', '.btn--ghost:hover{background:var(--wash);color:var(--ink)}']];
  for (const [from, to] of edits) {
    if (src.split(from).length !== 2) throw new Error('rule not found once in kiln.css: ' + from);
    src = src.replace(from, to);
  }
  fs.writeFileSync(css, src);
  const focus = s0.findings.find((f) => f.kind === 'no_visible_focus');
  const fixed = [focus.id, contrast.id];
  await show(call('Edit kiln.css'),
    {t: 'err', s: '- .btn:focus{outline:none}'}, {t: 'ok', s: '+ .btn:focus-visible{outline:2px solid …}'},
    {t: 'err', s: '- .btn--ghost:hover{… color:#b8c2d0}'}, {t: 'ok', s: '+ .btn--ghost:hover{… color:var(--ink)}'},
    call('design_library {action:"recheck", finding:[focus, contrast]}'));
  await vo7;
  d.mark('fix-a');                                  // the wait below is spliced out (keep in demo.json)
  const t0 = Date.now();
  await designlib(d, 'RECHECK', {finding: fixed});
  for (;;) {                                        // the recheck runs in the background, like a crawl
    const st = await designlib(d, 'STATUS');
    if (!st.crawl || !st.crawl.running) break;
    if (Date.now() - t0 > 180000) throw new Error('recheck did not finish in 3 minutes');
    await d.sleep(500);
  }
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  const rc = await designlib(d, 'STATES', {family: 'button', finding: fixed});
  d.mark('fix-b');
  if (rc.recheck?.status !== 'resolved' || (rc.recheck.results || []).some((r) => r.status !== 'resolved')) throw new Error('recheck did not resolve both findings: ' + JSON.stringify(rc.recheck));
  const s1 = await buttonStates(d);
  if (storyKinds(s1.findings) !== 'no_match') throw new Error('after the fixes: ' + storyKinds(s1.findings));
  await show({t: 'ok', s: `resolved · ${rc.recheck.states_re_rendered} states re-rendered on ${rc.recheck.routes} page${rc.recheck.routes === 1 ? "" : "s"} · ${secs}s`},
    {t: 'ok', s: `${s0.findings.length} → ${s1.findings.length} findings`});
  await d.sleep(900);

  // ── Payoff: the matrix again, framed as before.
  await d.unhud();
  await d.lane(0, {ms: 400});
  await d.page.reload({waitUntil: 'load'});
  await d.stage();
  await d.cf().waitForSelector('#compare', {timeout: 15000});
  // A reload restores the old scroll position (the findings); bring the matrix back.
  await d.cf().evaluate(() => { window.scrollTo(0, 0); document.querySelector('#compare').scrollIntoView({block: 'start'}); });
  const vo8 = d.say('n8', {wait: false});
  await d.sleep(400);
  await d.label('#compare thead th:nth-child(4)', 'focus rings: resolved', {tone: 'good'});
  await d.sleep(1200);
  await d.label('#compare thead th:nth-child(3)', 'hover text: resolved', {tone: 'good'});
  await vo8;
  await d.clearLabels();
  const vo9 = d.say('n9a', {wait: false, breathMs: 0});
  await d.sleep(1800);
  await vo9;
  d.mark('tagline');
  await d.sleep(600);
}
