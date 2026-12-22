// The design library page (the proxy serves it to the local browser): a rule
// and the cell it makes, the Button Matrix, the three findings, the fix at the
// source lines they name, a recheck of just those findings, and the same
// cells before and after.
import fs from 'node:fs';
import path from 'node:path';
import {SRC} from '../upstream.mjs';
import {uncamera} from '../../../engine/lib/stage.mjs';
import {designlib, buttonStates, storyKinds} from './designlib.mjs';

const LANE = 800;                                  // the finding cards' text stays whole beside it
const GHOST = '.btn--ghost:hover{background:var(--paper);color:#b8c2d0}';

export default async function run(d) {
  try { await film(d); } catch (e) { console.error('  FILM FAILED:', e && e.stack); throw e; }
}

async function film(d) {
  const log = [];
  // The diff stays bright while the recheck runs under it.
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 14, dim: false, size: 1.15}); };
  const call = (s) => ({t: 'call', s});
  const s0 = await buttonStates(d);
  const contrast = s0.findings.find((f) => f.kind === 'contrast');
  const focus = s0.findings.find((f) => f.kind === 'no_visible_focus');
  if (contrast.measured !== '1.80:1') throw new Error('narration says 1.8 to 1; measured ' + contrast.measured);
  const at = (f) => `${f.edit?.file}:${f.edit?.line}`;
  if (at(focus) !== 'src/buttons.css:4' || at(contrast) !== 'src/buttons.css:6') throw new Error('source lines: ' + JSON.stringify([focus.edit, focus.edit_unavailable, contrast.edit]));
  const css = path.join(SRC, 'buttons.css');
  let src = fs.readFileSync(css, 'utf8');
  if (!src.includes(GHOST)) throw new Error('the ghost hover rule is not in ' + css);

  // ── One rule, and the cell it makes.
  await d.page.goto(`http://127.0.0.1:18231/__agnt/design-library/?matrix=${s0.family}#matrix`, {waitUntil: 'load'});
  await d.stage();
  const cf = d.cf();
  await cf.waitForSelector('#compare', {timeout: 15000});
  const toGrid = (block = 'start') => cf.evaluate((b) => document.querySelector('#compare').scrollIntoView({block: b}), block);
  const cell = (row, col) => cf.locator(`#compare tbody tr:nth-child(${row}) td:nth-child(${col + 1})`);
  if (!/^btn--ghost/.test((await cf.locator('#compare tbody tr:nth-child(3) th').textContent()).trim())) throw new Error('row 3 is not the ghost button');
  await cf.evaluate(() => Promise.all([...document.images].map((i) => { i.loading = 'eager'; return i.decode().catch(() => {}); })));
  await toGrid();
  await d.sleep(300);
  const before = await d.snapshot();                // the same framing comes back after the fix
  await d.lane(LANE, {side: 'right', ms: 0});
  await toGrid();
  await d.hud([{t: 'out', s: '.btn--ghost:hover {'}, {t: 'out', s: '  background: var(--paper);'}, {t: 'hot', s: '  color: #b8c2d0;'}, {t: 'out', s: '}'}], {title: 'src/buttons.css', pos: 'lane', dim: false, size: 1.5});
  await d.sleep(400);
  d.mark('lib-start');
  const vo4 = d.say('n4', {wait: false});
  await d.sleep(d.sayDurs.n4 * 1000 * 0.42);
  // The button's normal look and its hover, lit; the cells the frame cuts are dimmed.
  const span = async (a, b) => { const p = await d.box(a), q = await d.box(b); return {x: p.x, y: p.y, width: q.x + q.width - p.x, height: q.y + q.height - p.y}; };
  await d.label(await span(cell(3, 1), cell(3, 2)), '', {spot: true});
  await d.focus(await span(cell(3, 1), cell(3, 2)), {ms: 700, pad: 60});
  await d.label(cell(3, 2), 'this rule, rendered', {tone: 'bad', side: 'bottom'});
  await vo4;
  await d.clearLabels();
  await d.unhud();
  await d.unfocus({ms: 300});
  await d.lane(0, {ms: 400});
  await toGrid();

  // ── The Matrix, close enough to read: down the variants, across the
  // states, then the whole of it.
  const rows = await cf.locator('#compare tbody tr').count(), cols = (await cf.locator('#compare thead th').count()) - 1;
  if (rows !== 7 || cols !== 6) throw new Error(`the voice says seven by six; the matrix is ${rows} by ${cols}`);
  // Whole: every variant and every state in one frame.
  const top = await d.box(cf.locator('#compare thead')), last = await d.box(cf.locator('#compare tbody tr').last());
  // The whole grid stays in frame; the voice's two axes are lit on it in turn,
  // so no crop cuts a cell or its label.
  const vo5 = d.say('n5', {wait: false}), n5 = d.now(), by = (f) => d.sleep(Math.max(0, n5 + d.sayDurs.n5 * 1000 * f - d.now()));
  const s = Math.min(0.95, (d.pane().height - 24) / (last.y + last.height - top.y));
  await d._applyCam({s, tx: (d.viewport.width - top.width * s) / 2 - top.x * s, ty: 12 - top.y * s}, 600);
  d.beat('grid');
  await by(0.2);
  await d.label(await span('#compare tbody tr:first-child th', '#compare tbody tr:last-child th'), '7 variants', {tone: 'info', spot: true, only: true, side: 'right'});
  await by(0.45);
  await d.label(await span('#compare thead th:nth-child(2)', '#compare thead th:last-child'), '6 core states', {tone: 'info', spot: true, only: true, side: 'bottom'});
  await by(0.72);
  await d.clearLabels();
  await vo5;
  await d.sleep(250);
  await d.unfocus({ms: 350});

  // ── The findings: one line of voice each, the whole card lit.
  const cards = cf.locator('section[aria-labelledby="findings"] .mx-card');
  if (await cards.count() !== 3) throw new Error(`expected three finding cards, saw ${await cards.count()}`);
  const kinds = await cards.evaluateAll((els) => els.map((e) => e.textContent));
  if (!kinds[0].includes('keyboard focus') || !kinds[1].includes(contrast.rule) || !kinds[2].includes('.card .btn--link:hover')) throw new Error('finding cards are not in the order the voice names them');
  // A rect whole in the pane, clear of its edges: scaled down when it is wider.
  const fit = async (u, {max = 1, ms = 400, y = 24} = {}) => {
    const p = d.pane(), k = Math.min(max, (p.width - 48) / u.width, (p.height - y * 2) / u.height);
    await d._applyCam({s: k, tx: p.x + (p.width - u.width * k) / 2 - u.x * k, ty: y - u.y * k}, ms);
    await d.sleep(ms);
  };
  let lit = 0;
  const light = async (i, text, tone, line, close = ':scope > div:last-child', scale = 2.8, during = null) => {
    // Zoom out under the dimming, then clear it: nothing beside the close-up flashes at the edge.
    if (lit++) await d.unfocus({ms: 350});
    await d.clearLabels();
    await cards.nth(i).evaluate((el) => el.scrollIntoView({block: 'center'}));
    await d.sleep(150);
    const vo = d.say(line, {wait: false});
    await d.label(cards.nth(i), '', {spot: true, only: true});
    await d.sleep(350);
    await d.label(cards.nth(i), tone === 'warn' ? '' : text, {tone, side: 'bottom'});
    d.sfx(tone === 'bad' ? 'thud' : 'pop');
    // The whole card first, then the side that shows it: the pictures for the
    // two failures, the question itself for the third.
    await d.sleep(1100);
    // The question is read whole: the card fits the frame, nothing is cut.
    const near = await d.box(close ? cards.nth(i).locator(close) : cards.nth(i));
    if (tone === 'bad') near.x += 26;                // past the last letters of the text beside it
    // Lit before the move, so the text beside the pictures never slides past bright.
    await d.label(close ? cards.nth(i).locator(close) : cards.nth(i), '', {spot: true, only: true});
    if (close) await d.focus(near, {ms: 700, pad: 10, scale});
    else await d.frame([near], {ms: 700, pad: 24, max: scale});
    if (tone === 'warn') {
      await d.label(cards.nth(i).locator('code').first(), '', {tone});
      await d.label(cards.nth(i), text, {tone, side: 'top'});
    }
    if (tone === 'bad') await d.label(cards.nth(i).locator('figure').last(), text, {tone, side: 'bottom'});
    if (during) await during();
    await vo;
  };
  // The hook is the hover, so its finding comes first.
  await light(1, `${contrast.measured} · needs ${contrast.required}`, 'bad', 'n6a');
  // Two alike buttons prove one variant; the voice says seven, so the matrix's
  // whole keyboard-focus column takes over on those words. The frame is dimmed
  // through the jump, so the page is never seen moving.
  const n6b = d.now();
  await light(0, 'no focus ring', 'bad', 'n6b', undefined, undefined, async () => {
    await d.sleep(Math.max(0, n6b + 500 + d.sayDurs.n6b * 1000 * 0.52 - d.now()));
    await d.label({x: -100, y: -100, width: 1, height: 1}, '', {spot: true, only: true});
    await d.unfocus({ms: 0});
    await toGrid();
    const t = await d.box(cf.locator('#compare thead'));
    await d._applyCam({s, tx: (d.viewport.width - t.width * s) / 2 - t.x * s, ty: 12 - t.y * s}, 0);
    await d.label(await span('#compare thead th:nth-child(4)', '#compare tbody tr:last-child td:nth-child(4)'), '', {spot: true, only: true});
    await d.label('#compare thead th:nth-child(4)', '7 of 7: no focus ring', {tone: 'bad', side: 'right', outline: false});
  });
  await light(2, 'no link button was tested inside a .card', 'warn', 'n6c', null, 1.9);

  // ── Claude edits the lines the findings name.
  await d.unfocus({ms: 350});
  await d.clearLabels();
  await d.lane(LANE, {side: 'right'});
  await cards.nth(0).evaluate((el) => el.scrollIntoView({block: 'start'}));
  await d.sleep(150);
  // One finding at a time beside its edit, its text whole and large (its
  // pictures were just shown). The log opens with it, so the lane is never empty.
  const where = (i) => cards.nth(i).locator('.mx-where').first();
  const face = async (i, tone, ms) => {
    const u = (b) => uncamera(b, d.cam);
    const c = u(await d.box(cards.nth(i))), pics = u(await d.box(cards.nth(i).locator(':scope > div:last-child')));
    const r = {x: c.x, y: c.y, width: pics.x - c.x, height: c.height}, p = d.pane(), k = Math.min(1.4, (p.width - 48) / r.width);
    await d._applyCam({s: k, tx: p.x + (p.width - r.width * k) / 2 - r.x * k, ty: (p.height - r.height * k) / 2 - r.y * k}, ms);
    if (ms) await d.sleep(ms);
    await d.label({x: r.x * k + d.cam.tx, y: r.y * k + d.cam.ty, width: r.width * k, height: r.height * k}, '', {spot: true, only: true});
    await d.label(where(i), '', {tone});
  };
  await show({t: 'note', s: 'hover contrast'}, call('Edit ' + at(contrast)));
  await face(1, 'info', 400);
  const vo7 = d.say('n7a', {wait: false});
  const edits = [['.btn:focus{outline:none}', '.btn:focus-visible{outline:2px solid var(--brand);outline-offset:2px}'],
    [GHOST, '.btn--ghost:hover{background:var(--wash);color:var(--ink)}']];
  for (const [from, to] of edits) {
    if (src.split(from).length !== 2) throw new Error('rule not found once in src/buttons.css: ' + from);
    src = src.replace(from, to);
  }
  fs.writeFileSync(css, src);
  const fixed = [focus.id, contrast.id];
  // Each source line is outlined on its card as the voice and the log reach it.
  const said = d.now(), when = (f) => d.sleep(Math.max(0, said + d.sayDurs.n7a * 1000 * f - d.now()));
  await when(0.5);                                  // "darker hover text"
  await d.label(where(1), '', {tone: 'good'});
  await show({t: 'del', s: '.btn--ghost:hover { color: #b8c2d0 }'}, {t: 'add', s: '.btn--ghost:hover { color: var(--ink) }'});
  await when(0.72);                                // "a focus ring"
  await face(0, 'good', 0);
  await show({t: 'note', s: 'keyboard focus'}, call('Edit ' + at(focus)), {t: 'del', s: '.btn:focus { outline: none }'}, {t: 'add', s: '.btn:focus-visible {'}, {t: 'add', s: '  outline: 2px solid var(--brand) }'});
  await vo7;
  const vo7b = d.say('n7b', {wait: false});
  log.length = 0;                                   // the edits are done: the recheck gets the panel
  await show(call('design_library'), {t: 'more', s: '  {action: "recheck",'}, {t: 'more', s: `   finding: ["${focus.id.slice(0, 6)}…", "${contrast.id.slice(0, 6)}…"]}`});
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
  if (!(secs < 60)) throw new Error(`the voice says seconds; the recheck took ${secs} s`);
  const rc = await designlib(d, 'STATES', {family: 'button', finding: fixed});
  if (rc.recheck?.status !== 'resolved' || (rc.recheck.results || []).some((r) => r.status !== 'resolved')) throw new Error('recheck did not resolve both findings: ' + JSON.stringify({recheck: rc.recheck, status: await designlib(d, 'STATUS')}).slice(0, 2500));
  const s1 = await buttonStates(d);
  // The recheck's own before/after measurement for the hover text.
  const cm = (rc.recheck.results || []).find((r) => r.finding === contrast.id)?.measurements?.[0];
  if (!cm || cm.previous_measured !== contrast.measured || !/^14\.3/.test(cm.current_measured)) throw new Error('the voice says 1.8 to 14.3; recheck: ' + JSON.stringify(rc.recheck.results));
  if (storyKinds(s1.findings) !== 'no_match') throw new Error('after the fixes: ' + storyKinds(s1.findings));
  // Still inside the spliced wait: bring up the page that reports the result,
  // with the log beside it, so the film never shows a page loading.
  await d.page.reload({waitUntil: 'load'});
  await d.stage();
  await d.cf().waitForSelector('#compare', {timeout: 15000});
  await d.cf().evaluate(() => Promise.all([...document.images].map((i) => { i.loading = 'eager'; return i.decode().catch(() => {}); })));
  await toGrid();
  await d.sleep(300);
  const after = await d.snapshot();
  const th3 = await d.box('#compare thead th:nth-child(3)'), th4 = await d.box('#compare thead th:nth-child(4)');
  const r3 = await d.box('#compare tbody tr:nth-child(3)'), r4 = await d.box('#compare tbody tr:nth-child(4)');
  if (!/ghost/.test(await d.cf().locator('#compare tbody tr:nth-child(3)').textContent())) throw new Error('row 3 is not the ghost button');
  await d.lane(LANE, {side: 'right', ms: 0});
  await d.cf().evaluate(() => window.scrollTo(0, 0));
  await show();
  await d.sleep(900);
  d.mark('fix-b');
  const vo8a = d.say('n8a', {wait: false}), t8a = d.now();
  // The text of both results sits in the left part of their full-width rows:
  // that part fits beside the log, whole.
  const r0 = await d.box(d.cf().locator('.mx-review').first()), rn = await d.box(d.cf().locator('.mx-review').last());
  await fit({x: r0.x, y: r0.y, width: r0.width * 0.62, height: rn.y + rn.height - r0.y}, {max: 1.4, ms: 500, y: 130});
  // Only the result is lit: the matrix under it runs on behind the log.
  const ra = await d.box(d.cf().locator('.mx-review').first()), rb = await d.box(d.cf().locator('.mx-review').last());
  await d.label({x: ra.x, y: ra.y, width: ra.width, height: rb.y + rb.height - ra.y}, '', {spot: true});
  await show({t: 'ok', s: `${rc.recheck.states_re_rendered} states rendered again`}, {t: 'ok', s: `in ${secs} seconds`},
    {t: 'ok', s: 'keyboard focus resolved'}, {t: 'ok', s: 'hover contrast resolved'}, {t: 'warn', s: `${s1.findings.length} for you to review`});
  await d.sleep(Math.max(0, t8a + d.sayDurs.n8a * 1000 * 0.52 - d.now()));   // "The question stays with you"
  // The one left open is lit on its own row. The log stays: it goes under the
  // comparison, so nothing fades across the page.
  const open = d.cf().getByRole('link', {name: 'Rule not tested in its context'}).first().locator('xpath=..');
  const ro = await d.box(open);
  if (!(ro.y >= 0 && ro.height < 120)) throw new Error('the open question is not whole on screen: ' + JSON.stringify(ro));
  await d.label(open, '', {spot: true, only: true});
  await vo8a;

  // ── Payoff: only the cells the fix changed, large: hover and keyboard focus
  // of the two ghost buttons, from the same framing before and after. It
  // holds to the end card.
  const subject = {x: th3.x, y: r3.y, width: th4.x + th4.width - th3.x, height: r4.y + r4.height - r3.y};
  // Preparing the pictures takes about a second: the voice starts as they appear.
  const shown = d.compare(before, after, {labels: [`Before · ${cm.previous_measured}, no focus ring`, `After · ${cm.current_measured}, focus ring`], subject, pad: 0, crop: true, columns: ['Hover', 'Keyboard focus']});
  await Promise.race([shown, d.sleep(900)]);
  const vo8 = d.say('n8', {wait: false}), t8 = d.now();
  await shown;
  await d.clearLabels();
  await d.unhud();
  await d.compareLight(0);
  await d.sleep(Math.max(0, t8 + d.sayDurs.n8 * 1000 * 0.42 - d.now()));
  await d.compareLight(1);
  await vo8;
  await d.compareLight(null);
  await d.sleep(200);
  await d.say('n9a', {breathMs: 0});
  d.mark('tagline');
  await d.sleep(600);
}
