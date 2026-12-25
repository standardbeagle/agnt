// Meet agnt: the tour. One take on the console an AI just built. Each beat is
// one thing agnt does, on the live page, and the take throws when a claim the
// voice makes does not hold: layout problems go to 0, the crash reaches the
// session by itself, the hidden outage is caught and then reported, the page
// fits a phone, the picked element arrives, the design grade climbs, and one tile
// designed on the page becomes all four.
import {liveLabel, panelLabel, textBox, HOUSE, LANE, ON_CALL_FIX, REBUILT, SPARK_FLOW, SPILL_FIX, addOnCall, appReady, applyEdits, applyRedesign, beat, call, cards, checkRedesign, clearCards, copyAmazing, designAudit, diagnose,
  digestLines, drawerRect, elementLines, enlargeReading, groups, guarded, hideButton, laneLog, lineOf, mapHeading, moveLabel, nextDigest, onlyTheCopy, onlyYourEdits, openRedesign, pickElement, prepare, recorded, reload, sendMessage,
  sendRedesign, showGroups, speak, swallowDetect, tagline, waitFor, workDir} from '../kit.mjs';
import {demoDir, reset} from '../upstream.mjs';

const WORK = workDir(demoDir);
const PIN = '#pins .pin:has-text("Harrow North")';
const ASK = 'looks like a template. make it a control room';

export async function setup(d) {
  reset();
  await reload(d, appReady);
  await swallowDetect(d);
  await designAudit(d); // warms the lazy-loaded detector
  await prepare(d);
  return {before: await d.snapshot()};
}

export default guarded(async (d) => {
  const cf = d.cf();
  const chaos = (verb, data) => d.session.conn.req(`CHAOS ${verb} ${d.env.PROXY_ID}`, data);
  const {show, fresh, clear} = laneLog(d);
  const resp = () => d.page.evaluate(() => window.__devtool.responsive.getState());
  try {
    // ── The hook: finished, apparently ──
    const v0 = d.say('i0', {wait: false});
    await d.push('.top-right', {scale: 1.2, ms: 3600});
    await v0;
    const v1 = d.say('i1', {wait: false});
    await d.push('.top-right', {scale: 1.45, ms: 1500});
    await d.click('#open-incidents', {ms: 380, after: 250});
    await d.unfocus({ms: 600});
    await panelLabel(d, 'should slide in at the right edge', {tone: 'bad'});
    await v1;
    await d.clearLabels();

    // ── One command ──
    const v2 = d.say('i2', {wait: false});
    await d.badge('agnt', HOUSE, {mode: 'stamp', at: 'bottom', holdMs: 4200, sfx: false});
    await d.sleep(1500);
    await d.lane(LANE, {ms: 700});
    await show({t: 'user', s: '$ agnt run claude'});
    await v2;

    // ── Layout: every problem, with its cause ──
    const v3 = speak(d, 'i3');
    await v3.at(1.1);
    await show({t: 'note', s: ''}, call('diagnose the layout'));
    const L0 = await diagnose(d);
    const G = groups(L0.findings);
    if (!G.some((g) => g.check === 'containing-block-trap')) throw new Error('the voice says agnt names why the panel is misplaced: ' + JSON.stringify(G));
    await showGroups(d, show, G.slice(0, 4));
    await d.score('Layout problems  {n}', L0.count, {tone: 'bad'});
    await v3.done;
    const v4 = speak(d, 'i4');
    applyEdits(WORK, [...beat('01-layout'), ...SPILL_FIX]);
    await fresh(call('Edit index.html, styles.css'), {t: 'add', s: 'the panel moved out of <main>'}, {t: 'add', s: 'overlay lets clicks through'}, {t: 'add', s: 'tiles shrink to their column'});
    await reload(d, appReady);
    const L1 = await diagnose(d);
    if (L1.count !== 0) throw new Error('the voice says zero: ' + JSON.stringify(L1.findings.slice(0, 3)));
    await v4.at(1.3);
    await show(call('checked again'));
    await v4.at(2.1);
    await show({t: 'ok', s: `${L0.count} → 0 problems`});
    await d.score('Layout problems  {n}', 0, {tone: 'good'});
    await v4.at(3);
    await d.click('#open-incidents', {ms: 420, after: 600});
    const r = await drawerRect(d);
    if (Math.abs(r.right - r.vw) > 20 || r.top < 0) throw new Error('the panel should sit at the right edge: ' + JSON.stringify(r));
    await v4.done;
    await d.click('#close-drawer', {ms: 350, after: 150});

    // ── A crash that reports itself ──
    await d.unpill();
    clear();
    const v5 = d.say('i5', {wait: false});
    await d.frame('.map-card', {pad: 24, ms: 700});
    const from = d.session.digests.length;
    const t0 = Date.now();
    await d.click(PIN, {ms: 450, after: 0});
    const dg = await nextDigest(d, from, t0);
    await fresh({t: 'note', s: 'arrived by itself'}, ...digestLines(dg.text));
    const line = lineOf(WORK, 'app.js', ON_CALL_FIX[0][1]);
    if (dg.loc !== `app.js:${line}`) throw new Error(`the error should name app.js:${line}; it says ${dg.loc}`);
    await v5;
    const v6 = d.say('i6', {wait: false});
    applyEdits(WORK, ON_CALL_FIX);
    await show(call(`Edit ${dg.loc}`), {t: 'add', s: "?? 'no open incident'"});
    await reload(d, appReady);
    await d.click(PIN, {ms: 400, after: 200});
    const head = await mapHeading(d);
    if (!/Harrow North · on call: no open incident/.test(head)) throw new Error('the same click should answer now: ' + head);
    await d.label(await textBox(d, '.map-card .card-head'), 'it answers', {tone: 'good', side: 'right'});
    await v6;
    await d.clearLabels();
    await clearCards(d);

    // ── Break the network on purpose ──
    const v7 = speak(d, 'i7');
    await d.frame(['#live', '.charts'], {pad: 30, ms: 700});
    await fresh(call('chaos: break it on purpose'));
    await v7.done;
    // Why it can: the runtime is in the page, and this is what it recorded.
    const v7a = speak(d, 'i7a');
    const log = await recorded(d);
    console.log('  recorded:', JSON.stringify(log));
    if (!(await cf.evaluate(() => typeof window.__devtool === 'object'))) throw new Error('the voice says the runtime is in the page');
    await v7a.at(1.2); // "a diagnostic runtime into every page"
    await show({t: 'ok', s: 'agnt runtime in this page'});
    await v7a.at(6.8); // "a record of every interaction"
    await show({t: 'note', s: `click · ${log.click}`}, {t: 'note', s: `${log.acts} interactions recorded`});
    await v7a.at(8.6); // "and every network request"
    await show({t: 'note', s: log.feed}, {t: 'note', s: `${log.http} requests recorded`});
    await v7a.done;
    const v7b = speak(d, 'i7b');
    await chaos('ADD-RULE', {chaos_rule: {id: 'fail-telemetry', type: 'http_error', enabled: true, url_pattern: '/api/telemetry',
      error_codes: [500], error_message: 'chaos: injected failure', probability: 1.0}});
    await fresh(call('break the telemetry on purpose'));
    await v7b.at(1.0); // "take the telemetry feed down"
    await chaos('ENABLE');
    await show({t: 'err', s: '500 on every call'});
    await v7b.at(2.6); // "And the page still says live"
    if (!/LIVE/.test(await cf.textContent('#live'))) throw new Error('the voice says the page still says live');
    await liveLabel(d, 'still says LIVE', {tone: 'bad'});
    const swal = await waitFor(async () => (await cards(d)).find((c) => /swallow/i.test(c.kind + ' ' + c.title)), 9000);
    if (!swal) throw new Error('agnt did not catch the hidden failure: ' + JSON.stringify(await cards(d)));
    await show({t: 'err', s: 'the page hid a failed request'});
    await v7b.done;
    const v8 = d.say('i8', {wait: false});
    applyEdits(WORK, beat('02-resilience'));
    await d.clearLabels();
    await reload(d);
    await cf.waitForFunction(() => /RECONNECTING/.test(document.querySelector('#live').textContent), undefined, {timeout: 8000});
    await show(call('Edit app.js'), {t: 'add', s: 'status check · retry with backoff'});
    await d.frame(['#live', '.charts'], {pad: 30, ms: 500}); // the badge has grown past the last framing
    await liveLabel(d, 'now it says so', {tone: 'good'});
    await v8;
    await chaos('CLEAR');
    await d.clearLabels();
    await d.unhud();
    await clearCards(d);
    await d.unfocus({ms: 400});
    await d.lane(0, {ms: 500});

    // ── Phone width ──
    const v9 = d.say('i9', {wait: false});
    await d.page.evaluate(() => { window.__devtool.responsive.open(); window.__devtool.responsive.setWidth(390); });
    const st = await waitFor(async () => { const s = await resp(); return s.analysisWidth === 390 && s.overflow > 0 && s.causes.length ? s : null; }, 8000, 200);
    if (!st) throw new Error('no sideways overflow at 390: ' + JSON.stringify(await resp()).slice(0, 300));
    await d.badge(`${st.overflow}px off the side`, `${st.causes.length} causes, each one named`, {tone: 'bad', mode: 'stamp', at: 'bottom', holdMs: 2200});
    await v9;
    const v10 = d.say('i10', {wait: false});
    applyEdits(WORK, beat('03-responsive'));
    await reload(d, appReady);
    await d.page.evaluate(() => window.__devtool.responsive.recheck());
    const fit = await waitFor(async () => { const s = await resp(); return s.analysisWidth === 390 && !s.measuring && s.overflow === 0 ? s : null; }, 8000, 200);
    if (!fit) throw new Error('the voice says it fits: ' + JSON.stringify(await resp()).slice(0, 300));
    await d.badge('Fits at 390px', `sideways scroll ${st.overflow} → 0`, {tone: 'good', mode: 'stamp', at: 'bottom', holdMs: 1600});
    await v10;
    await d.page.evaluate(() => window.__devtool.responsive.close());
    await clearCards(d);
    await d.sleep(400);

    // ── Your side: point at it ──
    const v11 = d.say('i11', {wait: false});
    await pickElement(d, '#t-load', '#t-load');
    const msg = await sendMessage(d, ASK);
    const showButton = await hideButton(d);
    await d.lane(LANE, {ms: 600});
    await fresh({t: 'user', s: `"${ASK}"`}, ...elementLines(msg).slice(0, 4).map((s) => ({t: 'out', s})));
    await v11;

    // ── The look, graded ──
    const v12 = d.say('i12', {wait: false});
    const A0 = await designAudit(d);
    if (A0.grade !== 'C') throw new Error(`the voice says a C; the audit says ${A0.grade} ${A0.score}`);
    await show(call('audit the design'), {t: 'err', s: `grade ${A0.grade} · ${A0.score}/100`});
    await d.score('Design  {n}/100', A0.score, {tone: 'bad'});
    await v12;
    const v13 = d.say('i13', {wait: false});
    copyAmazing(WORK);
    applyEdits(WORK, SPARK_FLOW);
    addOnCall(WORK, {fixed: true});
    await reload(d, appReady);
    await d.sleep(800);
    await clearCards(d); // a poll cut off by the reload logs a failed fetch
    const A1 = await designAudit(d);
    if (A1.grade !== 'A') throw new Error(`the voice says an A; the audit says ${A1.grade} ${A1.score}`);
    await show(call('rebuild it, audit again'), {t: 'ok', s: `grade ${A0.grade} → ${A1.grade} · ${A1.score}/100`});
    await d.score('Design  {n}/100', A1.score, {tone: 'good'});
    await v13;

    // ── Before and after ──
    await clearCards(d);
    await d.unhud();
    await d.unpill();
    await d.lane(0, {ms: 600});

    // ── Your side again: design one tile, get all four ──
    await showButton();
    const v13b = speak(d, 'i13b');
    await d.frame('.tiles', {pad: 30, ms: 800, wait: false});
    await v13b.at(2.6); // so that the copy opens on "choose Redesign"
    await d.unfocus({ms: 500});
    const tile = await openRedesign(d, WORK, REBUILT, {pace: 0.8});
    await enlargeReading(d, tile, {pace: 0.8});
    await v13b.done;
    const v13c = speak(d, 'i13c');
    await moveLabel(d, tile);
    await onlyTheCopy(d, tile);
    const sent = await sendRedesign(d, tile);
    await onlyYourEdits(d, tile, sent);
    await d.lane(LANE, {ms: 500, fit: 'scale'});
    await fresh({t: 'note', s: 'from your redesign'}, ...sent.lines.map((s) => ({t: 'out', s})));
    await v13c.done;
    applyRedesign(tile, sent);
    await show(call('Edit styles.css'), ...REBUILT.lines({S: sent.size}).map((s) => ({t: 'add', s})));
    await d.sleep(1000);
    await reload(d, appReady);
    await d.unhud();
    await d.lane(0, {ms: 500});
    const v13d = speak(d, 'i13d');
    d.sfx('chime');
    await d.push('.tiles', {scale: 1.04, ms: 3600});
    await checkRedesign(d, tile, sent);
    await v13d.done;
    await hideButton(d);
    await d.unfocus({ms: 400});

    const v14 = d.say('i14', {wait: false});
    await d.wipe(d.prep.before, {labels: ['BEFORE · looked finished', 'AFTER · checked live'], ms: 1900, to: 0.5, assert: true});
    await d.sleep(1100);
    await d.wipe(null, {ms: 1100, from: 0.5, to: 1});
    await d.push('#map', {scale: 1.2, ms: 2200});
    await v14;
    await tagline(d, 'i15a', '#map', 1.2, 1.28);
  } finally { await chaos('CLEAR').catch(() => {}); }
});
