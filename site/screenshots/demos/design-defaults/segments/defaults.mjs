// "It refused the purple." (narrated, Lumen Studio). One take against the real
// agnt stack with a real agent session attached:
//   1. the user clicks the order summary in design mode; the dock opens
//   2. the AI's first proposal, a purple gradient in Poppins, goes in through
//      PROXY EXEC (__devtool.design.addAlternative) and design mode refuses it:
//      the product's own refusal card names each off-scheme value. The insert
//      beside it is that exact markup rendered off the record in setup().
//   3. the second try: three options built from the page's classes and tokens
//      land in the real slot; the fit guard flags the one that overflows
//   4. the user clicks Ship this; the AI reads the ship event (PROXYLOG QUERY),
//      writes its current_html into the working copy's index.html, reloads,
//      and design mode's own check reports "Matches preview"
// The take throws when the product does not say what the narration claims.
import fs from 'node:fs';
import path from 'node:path';
import {resetWorkCopy, WORK} from '../upstream.mjs';
import {execJSON, proxylog, reload, waitFor} from './agnt.mjs';
import {ghost, refuseGhost, unghost} from './look.mjs';
import {startAssistant} from './assistant.mjs';

const demoDir = path.resolve(WORK, '..', '..', '..');

// The AI's first proposal: off the page scheme on purpose (three colours and
// a font the page never uses).
const OFF = '<div style="background:linear-gradient(135deg,#7b2ff7,#f107a3);padding:20px;border-radius:16px;font-family:Poppins">' +
  '<div class="summary-name" style="color:#fff">Fold One</div><div class="summary-price" style="color:#fde68a">$289</div></div>' +
  '<button class="btn btn-buy" type="button" style="background:#fff;color:#7b2ff7;margin-top:16px">Add to bag</button>';
// The second try: the page's own classes and tokens, three different decisions.
const OPTIONS = [
  {note: 'split header', html: '<div class="summary-top"><div><div class="summary-name" id="sum-name">Fold One</div><div class="summary-line" id="sum-line">Graphite · Dome · Short arm</div></div><div class="summary-price" id="sum-price">$289</div></div><button class="btn btn-buy" type="button">Add to bag</button><div class="summary-note">Free shipping · ships in March · 30-night trial</div>'},
  {note: 'price first', html: '<div class="summary-line" style="text-transform:uppercase;letter-spacing:.1em;font-size:var(--t-12);margin:0">Your Fold One</div><div class="summary-price" id="sum-price" style="font-size:var(--t-44);line-height:1;margin:8px 0 6px">$289</div><div class="summary-line" id="sum-line">Graphite · Dome · Short arm</div><button class="btn btn-buy" type="button" style="margin-top:20px">Add to bag</button><div class="summary-note">Free shipping · ships in March</div>'},
  {note: 'one line', html: '<div style="display:flex;align-items:center;gap:24px;white-space:nowrap"><div class="summary-name" id="sum-name">Fold One</div><div class="summary-line" id="sum-line" style="margin:0">Graphite · Dome · Short arm</div><div class="summary-price" id="sum-price">$289</div><button class="btn btn-buy" type="button" style="width:auto">Add to bag</button></div>'},
];
const ORIGINAL_SUMMARY = /( *)<div class="summary">[\s\S]*?<div class="summary-note">[^<]*<\/div>\n\s*<\/div>/;

const SUM = '.summary:visible';
const DOCK = '.dock';
const GUARD = '.dock .guard';
const FIT = '.dock .check.fit';
const NEXT = 'button[aria-label="Next alternative"]';
const PREV = 'button[aria-label="Previous alternative"]';
const SHIP = 'button[aria-label="Ship this option"]';
const RESULT = '#__devtool-design-result .card';
// cue(d, id)(f): wait until the line `id` is a fraction f of the way through.
const cue = (d, id) => { const t = d.now(), ms = d.sayDurs[id] * 1000; return (f) => d.sleep(Math.max(0, t + ms * f - d.now())); };
const LANE = 600;

const appReady = () => !!document.querySelector('#finishes .swatch');
const place = () => {
  const el = [...document.querySelectorAll('.summary')].find((e) => e.getBoundingClientRect().height > 0);
  window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 24);
};
// The opening shot: the whole lamp in the configurator, with the price box beside it.
const wide = () => {
  const r = document.querySelector('.summary').getBoundingClientRect();
  window.scrollTo(0, r.bottom + window.scrollY - window.innerHeight + 40);
};
const add = (d, o) => execJSON(d, `window.__devtool.design.addAlternative(${JSON.stringify(o.html)}, ${JSON.stringify({label: 'variation', note: o.note, style: o.style})})`);
const short = (s, n = 34) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

// agnt restores the scroll position a moment after a reload: wait it out,
// then put the summary near the top and check it stayed there.
const settle = async (d, wait = 1200) => {
  await d.sleep(wait);
  for (let i = 0; i < 5; i++) {
    await d.cf().evaluate(place);
    await d.sleep(400);
    const y = await d.cf().evaluate(() => [...document.querySelectorAll('.summary')].find((e) => e.getBoundingClientRect().height > 0).getBoundingClientRect().top);
    if (Math.abs(y - 24) < 4) return;
  }
  throw new Error('could not scroll the order summary into place');
};

export async function setup(d) {
  resetWorkCopy();
  const ai = await startAssistant(d, demoDir, 'design-defaults');
  await reload(d, appReady);
  const cf = d.cf();
  await settle(d);
  // Render the refused proposal off the record, in the slot it asked for, so
  // the film can show what never reached the page.
  const orig = await cf.evaluate((off) => { const s = document.querySelector('.summary'); const o = s.innerHTML; s.innerHTML = off; return o; }, OFF);
  await d.sleep(500);
  const offShot = await d.snapshot({indicator: true});
  const crop = await d.box(SUM);
  await cf.evaluate((o) => { document.querySelector('.summary').innerHTML = o; }, orig);
  await d.sleep(300);
  fs.writeFileSync(path.join(WORK, '..', 'offshot.jpg'), Buffer.from(offShot.split(',')[1], 'base64'));
  console.log('  offShot crop', JSON.stringify(crop));
  // The user keeps the design dock pinned under the summary (a drag in the
  // product, remembered for the tab): the full dock, refusal card included.
  await cf.evaluate(() => {
    const r = document.querySelector('.summary').getBoundingClientRect();
    sessionStorage.setItem('__devtool_design:pin', JSON.stringify({left: Math.round(r.left), top: Math.round(r.bottom + 34)}));
  });
  return {offShot, crop, ai};
}

export default async function run(d) {
  try { await film(d); } catch (e) { console.error('  FILM FAILED:', e && e.stack); throw e; } finally { await d.prep.ai.stop(); }
}

async function film(d) {
  const cf = d.cf();
  const {offShot, crop} = d.prep;
  const st = () => cf.evaluate(() => window.__devtool.design.getState());
  const log = [];
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {pos: 'lane', maxLines: 18}); };
  const call = (s) => ({t: 'call', s});

  await cf.evaluate(wide);
  await d.sleep(150);
  // ── 0. Context first (this video is often seen alone), on a slow drift.
  const vo0 = d.say('n0', {wait: false}), in0 = cue(d, 'n0');
  await d.push('.config-grid', {scale: 1.03, ms: 2400});
  await in0(0.26);
  // Then in on the box, keeping it above the agnt badge that comes next.
  const low = async () => { const b = await d.box(SUM); return {x: b.x, y: b.y + 70, width: b.width, height: b.height}; };
  await cf.evaluate(() => window.scrollBy({top: 130, behavior: 'smooth'}));
  await d.sleep(700);
  await d.focus(await low(), {scale: 1.2, ms: 3000});
  await d.focus(await low(), {scale: 1.23, ms: 7000, wait: false});
  await vo0;
  const vo1w = d.say('n1', {wait: false});
  // Name the product on screen as the voice does, for viewers with no context.
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3600, sfx: false});
  await vo1w;

  // ── 1. The pick, in design mode.
  const vo1 = d.say('n1a', {wait: false}), in1 = cue(d, 'n1a');
  await cf.evaluate(() => { const r = document.querySelector('.summary').getBoundingClientRect(); window.scrollBy({top: r.top - 24, behavior: 'smooth'}); });
  await d.sleep(600);
  await cf.evaluate(place);
  const push = d.focus(SUM, {scale: 1.3, ms: 1300});
  await cf.evaluate(() => window.__devtool.design.start());
  await push;
  await in1(0.2);
  const sb = await d.box(SUM);
  await d.click({x: sb.x + sb.width - 26, y: sb.y + 14, width: 2, height: 2}, {ms: 600});
  await waitFor(() => cf.evaluate(() => window.__devtool.design.getState().hasSelection), 5000);
  await d.sleep(700);
  await d.frame([SUM, DOCK], {pad: 40, max: 1.6, ms: 800});
  await vo1;

  // ── 2. The AI's first try, shown for what it is, then refused by the product.
  const vo2 = d.say('n2', {wait: false});
  d.beat('ghost');
  await ghost(d, offShot, crop, {x: 70, y: 210, w: 520}, 'The AI’s first try');
  d.sfx('pop');
  await vo2;
  const rej = await add(d, {html: OFF, note: 'purple gradient'});
  if ((rej.clashes || []).filter((c) => !/^font /.test(c)).length !== 4 || rej.clashes.length !== 5) throw new Error('the voice says four colors and a font: ' + JSON.stringify(rej));
  if (rej.error !== 'off-scheme' || !(rej.clashes || []).length) throw new Error('the purple proposal was not refused: ' + JSON.stringify(rej));
  await waitFor(() => cf.locator(GUARD).first().isVisible(), 3000);
  if (!(await cf.locator(GUARD).first().isVisible())) throw new Error('design mode refused the option but its refusal card is not on screen (dock compact?)');
  await refuseGhost(d, 'Refused · never shown');
  d.sfx('thud');
  d.beat('refused');
  const vo3 = d.say('n3', {wait: false}), in3 = cue(d, 'n3');
  await in3(0.27);
  await unghost(d);
  await d.focus(GUARD, {pad: 36, ms: 700});
  await vo3;

  // ── 3. The second try, in the page's own classes. The lane opens once.
  await d.unfocus({ms: 500, wait: false});
  await d.lane(LANE, {fit: 'scale'});
  const vo4 = d.say('n4', {wait: false});
  const [entry] = await proxylog(d, {types: ['design_state'], limit: 1});
  const sc = (entry && entry.design_state && entry.design_state.scheme) || {};
  const vars = Object.keys(sc.css_vars || {}).filter((v) => !/^--t-/.test(v));
  await show({t: 'user', s: 'redesign the order summary'},
    call('read what you picked'),
    {t: 'out', s: `palette  ${(sc.palette || []).length} colors · ${vars.slice(0, 2).join(' ')}`},
    call('design.addAlternative(<purple gradient>)'),
    {t: 'err', s: `off-scheme: ${rej.clashes.map((c) => c.replace(/^(colour|font) /, '')).join(' ')}`});
  await d.frame([SUM, DOCK], {pad: 40, max: 1.8, ms: 700});
  await vo4;
  const idx = {};
  const land = async (o) => {
    await show(call(`design.addAlternative(<${o.note}>)`));
    const r = await add(d, o);
    if (!r.success) throw new Error(`${o.note} was refused: ${JSON.stringify(r)}`);
    idx[o.note] = r.index;
    await show({t: 'ok', s: `accepted · live in the slot`});
    d.sfx('pop');
    await d.sleep(500);
    return st();
  };
  // Each option lands in the real slot (the newest is shown) and is named there.
  let s = await land(OPTIONS[0]);
  d.beat('opt1');
  await d.say('n5');
  s = await land(OPTIONS[1]);
  if ((s.fitIssues || []).length) throw new Error('price first was flagged: ' + s.fitIssues.join('; '));
  d.beat('opt2');
  await d.say('n6');
  s = await land(OPTIONS[2]);
  const fit = s.fitIssues || [];
  if (!fit.some((f) => /past its/.test(f))) throw new Error('fit guard did not flag the overflowing option: ' + JSON.stringify(fit));
  await d.frame([SUM, FIT], {pad: 36, max: 1.8, ms: 600});
  d.beat('fit');
  const vo7 = d.say('n7', {wait: false}), in7 = cue(d, 'n7');
  await in7(0.55);
  await show({t: 'warn', s: `flagged · ${short(fit[0], 40)}`});
  await in7(0.86);
  await d.unhud();
  await d.lane(0, {ms: 500});
  await d.frame([SUM, DOCK], {pad: 40, max: 1.6, ms: 450});
  await vo7;

  const goTo = async (i) => {
    for (let k = 0; k < 6; k++) {
      const c = await st();
      if (c.currentIndex === i) return c;
      const sel = c.currentIndex > i ? PREV : NEXT;
      await d.click(sel, {ms: 140, after: 100});
      await d.sleep(250);
    }
    throw new Error('could not step to option ' + (i + 1));
  };

  // ── 4. Ship the split header from the dock; the AI writes it to source.
  const vo8a = d.say('n8', {wait: false}), in8a = cue(d, 'n8');
  s = await goTo(idx['split header']);
  if ((s.fitIssues || []).length) throw new Error('split header was flagged: ' + s.fitIssues.join('; '));
  await in8a(0.66);
  await d.click(SHIP, {ms: 360});
  await vo8a;
  d.beat('ship');
  const vo8 = d.say('n8b', {wait: false});
  const ev = await waitFor(async () => {
    const es = await proxylog(d, {types: ['design_chat'], limit: 5});
    return es.map((e) => e.design_chat).filter((c) => c && c.intent === 'ship').pop();
  }, 6000);
  if (!ev) throw new Error('no ship event reached the proxy log');
  const html = ev.current_html || ev.currentHTML;
  const file = path.join(WORK, 'index.html');
  const src = fs.readFileSync(file, 'utf8');
  const m = src.match(ORIGINAL_SUMMARY);
  if (!m) throw new Error('index.html: original summary markup not found');
  fs.writeFileSync(file, src.replace(m[0], () => m[1] + html));
  await d.lane(LANE, {fit: 'scale', ms: 500});
  await d.frame([SUM, DOCK], {pad: 40, max: 1.8, ms: 500, wait: false});
  await show(call('read your choice'), {t: 'out', s: short(ev.message || 'ship', 44)},
    call('Edit lumen/index.html'),
    {t: 'err', s: '- <div class="summary-name">Fold One</div>'},
    {t: 'ok', s: '+ <div class="summary-top">…Fold One…$289'});
  await vo8;
  const vo9 = d.say('n9', {wait: false});
  await show(call('reload the page'));
  await reload(d, appReady);
  await settle(d, 700);
  const verified = await waitFor(async () => {
    const t = await cf.locator(RESULT).first().textContent().catch(() => '');
    return /Matches preview/.test(t) ? t : null;
  }, 8000);
  if (!verified) throw new Error('design mode did not report "Matches preview" after the reload');
  d.sfx('chime');
  await d.unhud();
  await d.lane(0, {ms: 600});
  await d.focus(RESULT, {pad: 40, ms: 650});
  d.beat('verified');
  await vo9;
  await d.sleep(300);
  await d.frame([SUM, RESULT], {pad: 40, max: 1.6, ms: 700});
  await d.sleep(300);

  // ── Payoff: the refused proposal beside what shipped, same slot.
  await d.unfocus({ms: 500});
  const after = await d.snapshot({indicator: true});
  const box = await d.box(SUM);
  await d.compare(offShot, after, {labels: ['The AI’s first try · refused', 'Shipped · matches preview'], subject: box, pad: 60});
  d.beat('compare');
  await d.say('n10');
  // The tagline's first words land on the last shot; the cut to the card is
  // the pause before "palette."
  await d.say('n11a', {breathMs: 0}); // the cut is the breath
  d.mark('tagline'); // endAt cuts here: a hesitation, not a pause
  await new Promise((r) => setTimeout(r, 600)); // footage past the mark, so endAt (not the recorder stopping) makes the cut
}
