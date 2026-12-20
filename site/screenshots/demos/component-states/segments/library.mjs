// The design library page (the proxy serves it to the local browser), the
// Button Matrix, the findings, the fix, a recheck of just that finding, and
// the re-rendered matrix.
import fs from 'node:fs';
import path from 'node:path';
import {WORK} from '../upstream.mjs';
import {designlib, buttonStates, storyKinds} from './designlib.mjs';

const LANE = 760;                                  // the finding cards' text stays whole beside it

export default async function run(d) {
  try { await film(d); } catch (e) { console.error('  FILM FAILED:', e && e.stack); throw e; }
}

const openButtonMatrix = async (d, family) => {
  // Prefer the overview's "components with findings" link; fall back to the
  // component card's Matrix link. Scroll it on camera, then click it.
  let link = d.cf().locator(`a[href="?matrix=${family}#matrix"]`).first();
  if (!(await link.count())) throw new Error('no Matrix link for the button family');
  await link.scrollIntoViewIfNeeded();
  await d.click(link);
  await d.cf().waitForSelector('#compare', {timeout: 15000});
};

async function film(d) {
  const log = [];
  // The diff stays bright while the recheck runs under it.
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {pos: 'lane', maxLines: 14, dim: false}); };
  const call = (s) => ({t: 'call', s});
  const s0 = await buttonStates(d);
  const contrast = s0.findings.find((f) => f.kind === 'contrast');
  if (contrast.measured !== '1.80:1') throw new Error('narration says 1.8 to 1; measured ' + contrast.measured);

  // ── The library, then the Button Matrix.
  const vo4 = d.say('n4', {wait: false});
  // The overview counts every component's states; the button is one of them.
  // Two numbers, two scopes, each named on screen.
  const coverage = d.cf().getByText(/states checked in isolation/).first();
  if (!(await coverage.count())) throw new Error('overview coverage line missing');
  const total = +((await coverage.textContent()).match(/(\d+) states checked in isolation/) || [])[1];
  const all = (await designlib(d, 'STATES', {})).summary.planned;
  if (total !== all) throw new Error(`overview says ${total} states, STATES says ${all}`);
  // The findings list first; the count when the voice says it.
  await d.sleep(d.sayDurs.n4 * 1000 * 0.52);
  await d.label(coverage, `${total} states across all components`, {tone: 'info', side: 'right'});
  await d.sleep(1700);
  await d.clearLabels();
  await openButtonMatrix(d, s0.family);
  await vo4;

  // The button's own sum, as the page prints it, then the grid.
  const vo5 = d.say('n5', {wait: false});
  const share = d.cf().locator('.mx-rendered').first();
  if (!(await share.textContent()).includes(`${s0.summary.pure} states`)) throw new Error('coverage sum: ' + await share.textContent());
  // The line is a full-width block; mark its words only.
  const box = await d.box(share);
  box.width *= await share.evaluate((el) => {
    const r = document.createRange(); r.selectNodeContents(el);
    return Math.min(1, r.getBoundingClientRect().width / el.getBoundingClientRect().width);
  });
  await d.label(box, `the button's share of the ${total}`, {tone: 'info', side: 'right'});
  await d.sleep(1700);
  await d.clearLabels();
  await d.cf().evaluate(() => document.querySelector('#compare').scrollIntoView({block: 'start', behavior: 'smooth'}));
  await d.sleep(700);
  d.beat('grid');
  const before = await d.snapshot();                // the same framing comes back after the fix
  const rows = await d.cf().locator('#compare tbody tr').count(), cols = (await d.cf().locator('#compare thead th').count()) - 1;
  if (!(rows > 0 && cols > 0)) throw new Error('empty matrix');
  await d.label('#compare tbody tr:first-child th, #compare tbody tr:first-child td:first-child', 'each row: a variant', {tone: 'info', only: true});
  await d.sleep(1300);
  await d.label('#compare thead th:nth-child(3)', 'each column: a state from the CSS', {tone: 'info', only: true});
  await vo5;
  await d.clearLabels();

  // ── The findings: one line of voice each, so a picture never lags its words.
  const cards = d.cf().locator('section[aria-labelledby="findings"] .mx-card');
  if (await cards.count() !== 3) throw new Error(`expected three finding cards, saw ${await cards.count()}`);
  const kinds = await cards.evaluateAll((els) => els.map((e) => e.textContent));
  if (!kinds[0].includes('keyboard focus') || !kinds[1].includes(contrast.rule)) throw new Error('finding cards are not in the order the voice names them');
  await cards.nth(0).evaluate((el) => el.scrollIntoView({block: 'start', behavior: 'smooth'}));
  const detail = async (i, text, hold) => {
    const pair = cards.nth(i).locator('.mx-pair');
    await d.focus(pair, {ms: 650, pad: 90, scale: 1.9});
    await d.label(pair, '', {spot: true, only: true});
    await d.label(pair.locator('figure').last(), text, {tone: 'bad', side: 'bottom'});
    d.sfx('thud');
    await hold;
    await d.clearLabels();
  };
  const vo6 = d.say('n6a', {wait: false});
  await d.sleep(1500);                              // "Three findings." over the three cards
  await detail(0, 'focused: no visible change', vo6);
  await detail(1, `${contrast.measured} · needs ${contrast.required}`, d.say('n6b', {wait: false}));
  const vo6c = d.say('n6c', {wait: false});         // nothing to compare here: the words go under the card
  await d.unfocus({ms: 500});
  await d.label(cards.nth(2), 'untested: no link inside a card', {tone: 'warn', only: true, side: 'bottom'});
  d.sfx('pop');
  await vo6c;

  // ── Claude changes the rule the finding names, and crawls again.
  // Back to the two high findings: the rules they name are the ones Claude changes.
  await d.clearLabels();
  await cards.nth(0).evaluate((el) => el.scrollIntoView({block: 'start'}));
  await d.lane(LANE, {side: 'right'});
  const vo7 = d.say('n7a', {wait: false});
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
  // The edit is the newest step while the voice names it (the lane dims
  // older steps); the recheck call follows.
  await show(call('Edit kiln.css'),
    {t: 'err', s: '- .btn:focus { outline: none }'}, {t: 'ok', s: '+ .btn:focus-visible {'}, {t: 'ok', s: '+   outline: 2px solid var(--brand) }'},
    {t: 'err', s: '- .btn--ghost:hover { color: #b8c2d0 }'}, {t: 'ok', s: '+ .btn--ghost:hover { color: var(--ink) }'});
  await vo7;
  const vo7b = d.say('n7b', {wait: false});
  await show(call('design_library {action:"recheck",'), {t: 'call', s: '  finding: [focus, contrast]}'});
  await vo7b;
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
  if (rc.recheck?.status !== 'resolved' || (rc.recheck.results || []).some((r) => r.status !== 'resolved')) throw new Error('recheck did not resolve both findings: ' + JSON.stringify({recheck: rc.recheck, status: await designlib(d, 'STATUS')}).slice(0, 2500));
  const s1 = await buttonStates(d);
  // The recheck's own before/after measurement for the hover text.
  const cm = (rc.recheck.results || []).find((r) => r.finding === contrast.id)?.measurements?.[0];
  if (!cm || cm.previous_measured !== contrast.measured || !cm.current_measured) throw new Error('recheck measurement missing: ' + JSON.stringify(rc.recheck.results));
  if (storyKinds(s1.findings) !== 'no_match') throw new Error('after the fixes: ' + storyKinds(s1.findings));
  // Still inside the spliced wait: bring up the page that reports the result,
  // with the log beside it, so the film never shows a page loading.
  await d.page.reload({waitUntil: 'load'});
  await d.stage();
  await d.cf().waitForSelector('#compare', {timeout: 15000});
  await d.cf().evaluate(async () => {
    window.scrollTo(0, 0);
    await Promise.all([...document.images].map((i) => { i.loading = 'eager'; return i.decode().catch(() => {}); }));
  });
  await d.lane(LANE, {side: 'right', ms: 0});
  await show();
  await d.sleep(900);
  d.mark('fix-b');
  await show({t: 'ok', s: `resolved · ${rc.recheck.states_re_rendered} states re-rendered on ${rc.recheck.routes} page${rc.recheck.routes === 1 ? "" : "s"} · ${secs}s`},
    {t: 'ok', s: `hover contrast ${cm.previous_measured} → ${cm.current_measured}`},
    {t: 'ok', s: `${s0.findings.length} → ${s1.findings.length} findings`});
  const vo8 = d.say('n8', {wait: false});           // over the result, then the matrix
  await d.sleep(1400);

  // ── Payoff: the matrix again, framed as before.
  await d.unhud();
  await d.lane(0, {ms: 400});
  await d.cf().evaluate(() => document.querySelector('#compare').scrollIntoView({block: 'start'}));
  await d.sleep(200);
  // Matched crops of the cells the fix changed: whole columns, variant names
  // through keyboard focus, and whole rows, the header through the fourth
  // variant, from the same framing before and after.
  const head = await d.box('#compare thead th:nth-child(1)'), right = await d.box('#compare thead th:nth-child(4)');
  const bottom = await d.box('#compare tbody tr:nth-child(4)');
  const fixedCells = {x: head.x, y: head.y, width: right.x + right.width - head.x, height: bottom.y + bottom.height - head.y};
  await d.compare(before, null, {labels: [`Before · hover ${cm.previous_measured} · no focus ring`, `After · hover ${cm.current_measured} · focus ring`], subject: fixedCells, pad: 0, crop: true});
  await d.sleep(Math.max(2600, d.sayDurs.n8 * 1000 - 5200));
  await d.uncompare();
  const review = d.cf().locator('#compare .mx-issue[data-severity="Review"]').first();
  await d.label(review, 'left for review', {tone: 'warn', side: 'bottom'});
  await vo8;
  await d.clearLabels();
  const vo9 = d.say('n9a', {wait: false, breathMs: 0});
  // A held final shot of the fixed matrix; the install command is on the card.
  d.push('#compare', {scale: 1.06, ms: 2600});
  await vo9;
  d.mark('tagline');
  await d.sleep(600);
}
