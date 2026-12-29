// Tidepool Finance, meh to amazing (hero film). One continuous take against
// the real agnt stack; the app runs from a per-demo copy of the showcase
// (upstream.mjs), and each beat applies the showcase's real stage files
// (showcase/tidepool-finance/stages/*) to that copy, reloads through PROXY
// EXEC, and lets agnt measure again. The take throws when a proof fails:
//   1. a REAL backend 500 (the upstream's /__fault switch) shows $0.00 and
//      agnt files an http_5xx incident the AI pulls from its session inbox
//   2. chaos reproduces it: a chaos_swallowed_error; after the retry edit the
//      same chaos produces an honest error state, agnt's card turns Verified
//      and no new swallowed error is filed
//   3. the real flaky backend again: 500 then the retry's 200, and agnt's
//      http_5xx card turns Verified fixed (a source change and reload were
//      observed in between)
//   4. design audit F, then A after the tide restyle (read live, asserted)
//   5. a three-ellipse sketch over the empty Goals panel, sent through the
//      panel; the AI reads it (proxylog + sketch.toJSON) and builds the rings
import path from 'node:path';
import {APP, applyStage, resetWorkCopy} from '../upstream.mjs';
import {cards, clearCards, execJSON, incidentsRead, lines, proxylog, reload, swallowDetect, waitFor} from './agnt.mjs';
import {fitWords} from '../../../engine/lib/util.mjs';

const LANE = 640;
const TITLE = 'Claude · via agnt';
const INK = '#e0714f';
const NOTE = 'goal rings here: $ saved, on track?';
const call = (s) => ({t: 'call', s});
const netText = () => (document.querySelector('#cf-net') || {}).textContent || '';
const audit = (d) => execJSON(d, `__devtool.audit.auditDesign().then(function(r){return {score:r.score,grade:r.grade,n:(r.stats.errors||0)+(r.stats.warnings||0),types:Object.keys(r.findingsByType||{})}})`);

export async function setup(d) {
  resetWorkCopy();
  const up = d.env.UPSTREAM_URL.replace(/\/$/, '');
  await reload(d, () => /\$27,532/.test((document.querySelector('#cf-net') || {}).textContent || ''));
  await swallowDetect(d);
  await audit(d);                              // warms the lazy-loaded detector
  await d.sleep(1200);
  if (d.session) await incidentsRead(d.session.code).catch(() => {});
  await clearCards(d);
  // The bug as it happens in real life: the cash-flow API's cold cache
  // answers one real 500. The take opens on what the page does with it.
  await fetch(`${up}/__fault?path=/api/cashflow&count=1`, {method: 'POST'});
  await reload(d, () => /^\$0\.00$/.test(((document.querySelector('#cf-net') || {}).textContent || '').trim()));
  // agnt's error card would give the problem away before the voice gets to it.
  await d.page.evaluate(() => {
    const st = document.createElement('style');
    st.id = 'film-hide-cards';
    st.textContent = '#__devtool-agentloop{visibility:hidden}';
    window.__devtoolGetMountRoot().appendChild(st);
  });
  await d.sleep(250);
  const before = await d.snapshot();
  return {before, up};
}

export default async function run(d) {
  const cf = d.cf();
  const sess = d.session;
  if (!sess) throw new Error('hero-tidepool needs "agentSession": true');
  const {up} = d.prep;
  const chaos = (verb, data) => sess.conn.req(`CHAOS ${verb} ${d.env.PROXY_ID}`, data);
  const fault = (n) => fetch(`${up}/__fault?path=/api/cashflow&count=${n}`, {method: 'POST'});
  const log = [];
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {title: TITLE, pos: 'lane', maxLines: 20}); };
  const fresh = async (...ls) => { log.length = 0; await show(...ls); };

  try {
    // ── HOOK: context first (this video is often seen alone), on a drift
    // across the dashboard, then the push in on "$0.00" ──
    const vo0 = d.say('n0', {wait: false});
    await d.push('.cashflow', {scale: 1.15, ms: 3200}); // slow drift: never a still frame
    await vo0;
    const vo1 = d.say('n1', {wait: false});
    const push = d.push('#cf-net', {scale: 2.1, ms: 2500});
    await d.sleep(2400);
    await d.label('#cf-net', 'saved this year?', {tone: 'bad'});
    await push;
    await vo1;

    // ── What the viewer is looking at, and what should have happened ──
    const vo1b = d.say('n1b', {wait: false});
    await d.unfocus({ms: 650});
    await d.label('#cf-net', 'should be: $27,532', {tone: 'warn', only: true});
    await vo1b;
    const vo1c = d.say('n1c', {wait: false});
    await d.label('#cf-net', '$0.00 · no error shown', {tone: 'bad', only: true});
    await vo1c;
    await d.clearLabels();

    // ── BEAT 1: the real 500, from agnt's incident inbox ──
    const vo2 = d.say('n2', {wait: false});
    // Name the product on screen as the voice does, for viewers with no context.
    await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3600, sfx: false});
    const c500 = await waitFor(async () => (await cards(d)).find((c) => /500/.test(c.title + ' ' + c.detail) && !c.fixed), 9000);
    if (!c500) throw new Error('no http 500 card after the real fault: ' + JSON.stringify(await cards(d)));
    await vo2;
    const vo2b = d.say('n2b', {wait: false});
    await d.page.evaluate(() => window.__devtoolGetMountRoot().querySelector('#film-hide-cards')?.remove());
    await d.sleep(2400); // the card alone, then the question
    await d.lane(LANE, {ms: 750});
    await fresh({t: 'user', s: 'why does cash flow say $0.00?'}, call('read agnt’s alerts'));
    let inc = [];
    await waitFor(async () => { inc = inc.concat(await incidentsRead(sess.code)); return inc.find((x) => x.source === 'http_5xx'); }, 6000, 400);
    const h5 = inc.find((x) => x.source === 'http_5xx');
    if (!h5 || !/cashflow/.test(h5.summary)) throw new Error('no http_5xx for /api/cashflow in the inbox: ' + JSON.stringify(inc).slice(0, 400));
    const [head, body] = h5.summary.split('\n');
    await show({t: 'err', s: 'http_5xx · ' + fitWords(head.replace(/^http_5xx\s*·?\s*/, ''), 60)});
    if (body) await show({t: 'note', s: '  ' + fitWords(body, 80)});
    await show({t: 'note', s: 'the page showed $0.00, no error'});
    await vo2b;

    // ── BEAT 2: reproduce with chaos → swallowed → fix → verified ──
    const vo3 = d.say('n3', {wait: false});
    await show({t: 'note', s: ''}, call('break the server on purpose'), {t: 'out', s: 'every call fails: 500'},
      {t: 'out', s: 'on /api/cashflow'});
    await chaos('ADD-RULE', {chaos_rule: {id: 'fail-cashflow', type: 'http_error', enabled: true, url_pattern: '/api/cashflow',
      error_codes: [500], error_message: 'chaos: injected failure', probability: 1.0}});
    await chaos('ENABLE');
    await vo3;
    const vo3b = d.say('n3b', {wait: false});
    await reload(d, () => /^\$0\.00$/.test(((document.querySelector('#cf-net') || {}).textContent || '').trim()));
    await d.label('#cf-net', '$0.00 again', {tone: 'bad'});
    const swal = await waitFor(async () => (await cards(d)).find((c) => /swallow/i.test(c.kind + ' ' + c.title)), 9000);
    if (!swal) throw new Error('no swallowed-error card: ' + JSON.stringify(await cards(d)));
    let sw = [];
    await waitFor(async () => { sw = sw.concat((await incidentsRead(sess.code)).filter((x) => x.source === 'chaos_swallowed_error')); return sw.length; }, 6000, 400);
    if (!sw.length) throw new Error('no chaos_swallowed_error in the inbox');
    await show(call('read agnt’s alerts'), {t: 'err', s: 'the page hid the error'},
      {t: 'note', s: '  ' + sw[0].summary.split('\n')[0].replace(/^chaos injected /, 'injected ').replace(/ — possible.*$/, '')});
    await d.score('Swallowed errors  {n}', sw.length, {tone: 'bad'});
    await vo3b;

    const vo4 = d.say('n4', {wait: false});
    await d.clearLabels();
    applyStage('01-retry');
    await show({t: 'note', s: ''}, call('Edit app.js'), {t: 'err', s: '- return r.json();'},
      {t: 'ok', s: '+ if (r.ok) return r.json(); // else retry 300·600ms'},
      {t: 'err', s: '- data = {months: []}; // TODO'}, {t: 'ok', s: '+ console.error(…); show "Try again"'});
    await reload(d, () => !!document.querySelector('#cf-error'));
    const tR = Date.now();
    await d.label('#cf-net', 'says it failed', {tone: 'good'});
    // Failures from before the reload can still close a 2s swallow window:
    // drain those, then judge only what the fixed page does.
    await waitFor(() => Date.now() - tR > 2600, 4000);
    await incidentsRead(sess.code).catch(() => {});
    const ver1 = await waitFor(async () => (await cards(d)).find((c) => c.fp === swal.fp && (c.reported || c.fixed)), 25000);
    console.log('  swallowed card reported after', Date.now() - tR, 'ms');
    if (!ver1) throw new Error('swallowed-error card never turned Verified: ' + JSON.stringify(await cards(d)));
    await vo4;
    d.beat('reported');
    const vo4b = d.say('n4b', {wait: false});
    const again = (await incidentsRead(sess.code)).filter((x) => x.source === 'chaos_swallowed_error').length;
    if (again) throw new Error(`narration says the page stopped swallowing; ${again} new swallowed`);
    await show(call('read agnt’s alerts'), {t: 'ok', s: 'no new swallowed errors'});
    await d.score('Swallowed errors  {n}', 0, {tone: 'good'});
    await vo4b;

    // ── BEAT 3: the real flaky backend → Verified fixed ──
    const vo5 = d.say('n5', {wait: false});
    await d.clearLabels();
    await chaos('CLEAR');
    await fault(1);
    await show({t: 'note', s: ''}, call('stop breaking the server'),
      {t: 'note', s: 'backend: next /api/cashflow → real 500'}, call('reload the page'));
    await reload(d, () => /\$27,532/.test((document.querySelector('#cf-net') || {}).textContent || ''));
    await d.label('#cf-net', '500, then the retry: 200', {tone: 'good'});
    // A success on the load that failed proves only that the fault went away:
    // agnt says "succeeded on retry" and waits for a success on a new load.
    const retried = await waitFor(async () => (await cards(d)).find((c) => c.fp === c500.fp && (c.kind === 'retried' || c.fixed)), 25000);
    if (!retried || retried.fixed) throw new Error('the retry alone should leave the 500 card unverified: ' + JSON.stringify(retried));
    await vo5;
    const vo5b = d.say('n5b', {wait: false});
    await show({t: 'note', s: 'agnt: succeeded on retry · no change observed'});
    await d.sleep(4000); // the card must still be unconvinced while the voice says so
    await show(call('reload the page'));
    await d.clearLabels();
    await reload(d, () => /\$27,532/.test((document.querySelector('#cf-net') || {}).textContent || ''));
    await d.label('#cf-net', 'fresh load: 200', {tone: 'good'});
    const tF = Date.now();
    const fixed = await waitFor(async () => (await cards(d)).find((c) => c.fp === c500.fp && c.fixed), 25000);
    console.log('  http card verified after', Date.now() - tF, 'ms');
    if (!fixed) throw new Error('http 500 card never turned Verified fixed: ' + JSON.stringify(await cards(d)));
    await show({t: 'ok', s: `verified · GET /api/cashflow → ${fixed.fixedStatus || 200} (was 500)`});
    await vo5b;
    await d.clearLabels();
    await d.unpill();

    // ── BEAT 4: design audit, then the tide restyle ──
    await clearCards(d);            // the incident receipts have had their moment
    const vo6 = d.say('n6', {wait: false});
    await fresh(call('audit the design'));
    const A0 = await audit(d);
    // The scoring curve is the product's to tune: the narration names no grade,
    // only that the audit finds problems here and that the grade climbs.
    if (!(A0.n > 0) || /[AB]/.test(A0.grade)) throw new Error(`narration says the audit names problems on a dated page; audit says ${A0.grade} ${A0.score} · ${A0.n} findings`);
    await show({t: 'err', s: `grade ${A0.grade} · ${A0.score}/100 · ${A0.n} findings`},
      {t: 'note', s: '  ' + A0.types.slice(0, 3).map((t) => t.replace(/-/g, ' ')).join(' · ')});
    await d.score('Design  {n}/100', A0.score, {tone: 'bad', ms: 400});
    await vo6;

    const vo7 = d.say('n7', {wait: false});
    applyStage('02-tide');
    await show({t: 'note', s: ''}, call(`Write styles.css · ${lines(path.join(APP, 'styles.css'))} lines`), {t: 'ok', s: '+ abyss · tide · seaglass · coral'},
      call(`Write app.js · ${lines(path.join(APP, 'app.js'))} lines`), {t: 'ok', s: '+ fluid area chart, sunburst, count-up'},
      {t: 'note', s: '  (the retry stays)'});
    await reload(d, () => !!document.querySelector('#tide') && /\$27,532/.test((document.querySelector('#cf-net') || {}).textContent || ''));
    await d.sleep(700);
    const A1 = await audit(d);
    if (!(A1.score >= A0.score + 15) || !/[AB]/.test(A1.grade)) throw new Error(`narration says the grade climbs; audit ${A0.grade} ${A0.score} → ${A1.grade} ${A1.score}`);
    await show(call('audit the design again'), {t: 'ok', s: `grade ${A0.grade} → ${A1.grade} · ${A0.score} → ${A1.score}/100`});
    await d.score('Design  {n}/100', A1.score, {tone: 'good'});
    await vo7;

    // ── BEAT 5: sketch the goals section ──
    await d.unhud();
    await d.unpill();
    await d.lane(0, {ms: 600});
    await cf.evaluate(() => document.querySelector('#goals').scrollIntoView({behavior: 'smooth', block: 'center'}));
    const vo8 = d.say('n8', {wait: false});
    await d.sleep(700);
    await cf.evaluate(([ink]) => { const s = window.__devtool_sketch; s.state.strokeColor = ink; s.state.strokeWidth = 5; s.state.fontSize = 24; s.state.roughness = 0; }, [INK]);
    await d.page.evaluate(() => window.__devtool.indicator.togglePanel(true));
    await d.sleep(350);
    await d.click(d.page.locator('button.__devtool-tool-btn', {hasText: 'Sketch'}).first(), {frame: 'chrome', ms: 450, after: 200});
    await cf.waitForFunction(() => window.__devtool_sketch.state.isActive, undefined, {timeout: 5000});
    await d.sleep(300);
    await d.click('#__devtool-tool-ellipse', {ms: 350, after: 100});
    const g = await d.box('#goals-empty');
    const cw = g.width / 3;
    for (let i = 0; i < 3; i++) {
      const cx = g.x + cw * i + cw / 2, cy = g.y + g.height * 0.5, r = Math.min(cw, g.height) * 0.36;
      // A short press-drag: sketch mode redraws on every pointer move, so
      // few, larger steps keep the stroke quick on camera.
      await d.moveTo(cx - r, cy - r, {ms: 260});
      await d.page.mouse.down();
      for (let k = 1; k <= 7; k++) {
        const x = cx - r + (2 * r * k) / 7, y = cy - r + (2 * r * k) / 7;
        await d.page.mouse.move(x, y);
        await d.page.evaluate(([a, b]) => window.__agntStage.move(a, b), [x, y]);
      }
      await d.page.mouse.up();
      d.pointer = {x: cx + r, y: cy + r};
    }
    await vo8;
    const vo8b = d.say('n8b', {wait: false});
    const sketchShot = await d.snapshot();
    await d.click(cf.locator('#__devtool-sketch-done'), {ms: 450, after: 450});
    await d.click(d.page.locator('#__devtool-message'), {frame: 'chrome', ms: 350});
    await d.page.keyboard.type(NOTE, {delay: 8});
    await d.click(d.page.locator('button', {hasText: 'Send'}).first(), {frame: 'chrome', ms: 350, after: 400});
    await vo8b;

    const vo9 = d.say('n9', {wait: false});
    await d.page.evaluate(() => window.__devtool.indicator.togglePanel(false));
    await d.hideCursor();
    await d.lane(LANE, {ms: 700});
    await fresh(call('read your message'));
    const pm = await waitFor(async () => (await proxylog(d, {types: ['panel_message'], limit: 5})).map((e) => e.panel_message).filter(Boolean).pop(), 6000, 300);
    if (!pm) throw new Error('panel message never reached the proxy log');
    const att = (pm.attachments || []).find((a) => a.type === 'sketch');
    if (!att) throw new Error('panel message carries no sketch: ' + JSON.stringify(pm).slice(0, 300));
    await show({t: 'user', s: pm.message.split('\n')[0]}, {t: 'out', s: '  + ' + fitWords(String(att.summary || 'sketch').toLowerCase(), 60)});
    await show(call('read your sketch'));
    const shapes = await execJSON(d, `(function(){return window.__devtool.sketch.toJSON().elements.filter(function(e){return e.type==='ellipse'}).map(function(e){var x=Math.min(e.x,e.x+e.width),y=Math.min(e.y,e.y+e.height),w=Math.abs(e.width),h=Math.abs(e.height);var el=document.elementFromPoint(x+w/2-scrollX,y+h/2-scrollY);var c=el&&el.closest('[id]');return {x:Math.round(x),y:Math.round(y),w:Math.round(w),h:Math.round(h),hit:c?'#'+c.id:''}})})()`).catch(() => null);
    const ellipses = shapes || [];
    if (ellipses.length !== 3) throw new Error('narration says three circles; sketch has ' + ellipses.length + ' ellipses');
    for (const s of ellipses) await show({t: 'out', s: `  ellipse ${s.w}×${s.h} → ${s.hit || '#goals'}`});
    applyStage('03-goals');
    await show(call('Write goals.js · one ring per /api/goals'), call('Edit index.html'),
      {t: 'err', s: '- <div class="empty" id="goals-empty">'}, {t: 'ok', s: '+ <div class="goal-list" id="goal-list">'});
    await reload(d, () => document.querySelectorAll('#goal-list .goal').length === 3);
    await cf.evaluate(() => document.querySelector('#goals').scrollIntoView({block: 'center'}));
    await vo9;

    const vo10 = d.say('n10', {wait: false});
    const pcts = await cf.evaluate(() => [...document.querySelectorAll('.ring-pct')].map((e) => e.textContent.trim()));
    await show({t: 'ok', s: `3 rings · ${pcts.join(' · ')}`});
    await d.unhud();
    await d.lane(0, {ms: 500});
    await d.sleep(900);
    await d.compare(sketchShot, null, {labels: ['Your sketch', 'What Claude built'], subject: '#goals', pad: 40});
    await vo10;
    await d.sleep(600);
    // agnt's own compare bar has had its beat: dismiss it, as its close button does.
    await cf.evaluate(() => window.__devtool_sketch.hideCompare());
    await d.uncompare();

    // ── REVEAL: full frame, $0.00 bank portal → the ocean dashboard ──
    await clearCards(d);            // late chaos receipts never cover the reveal
    await cf.evaluate(() => window.scrollTo({top: 0}));
    await d.sleep(900);
    const vo11 = d.say('n11', {wait: false});
    await d.wipe(d.prep.before, {labels: [`BEFORE · $0.00 · design grade ${A0.grade}`, `AFTER · $27,532 · design grade ${A1.grade} · verified`],
      ms: 2200, to: 0.5});
    await d.sleep(1500);
    await d.wipe(null, {ms: 1300, from: 0.5, to: 1});
    await cf.evaluate(() => window.scrollTo({top: document.querySelector('.cashflow').offsetTop - 30, behavior: 'smooth'}));
    await vo11;
    // The tagline's first word lands on the last shot; the cut to the card is
    // the pause before "Give your AI … eyes."
    const vo12 = d.say('n12a', {wait: false, breathMs: 0}); // the cut is the breath
    await d.push('.cashflow', {scale: 1.12, ms: 2400});
    await vo12;
    d.mark('tagline'); // endAt cuts here: a hesitation, not a pause
  } catch (e) {
    console.error('  TAKE ERROR:', e && e.stack || e);
    throw e;
  } finally {
    await chaos('CLEAR').catch(() => {});
  }
}
