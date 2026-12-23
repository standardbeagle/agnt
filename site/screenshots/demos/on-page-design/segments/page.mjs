// "Design on the real page." The whole on-page design pass on a synthetic
// courier landing page, with the real AI path end to end:
//  - setup() starts the real `agnt run claude` in a PTY in the project
//    directory (the scripted stand-in bin/claude is the coding tool) and
//    re-creates the demo proxy under that session (session.mjs);
//  - Inspect (the composer bar), the headline: the style editor's Typography rows take
//    the weight 800 → 600 and the colour to the brand navy, live; attach;
//  - Re-select, the button: agnt's quick palette beside it rounds the corners,
//    adds padding and sets the brand orange, live; attach;
//  - Re-select, the phone shot: a corner drag with the live "W × H" readout,
//    snapped to a 4px grid; on release the size joins the Attach queue (the
//    take checks nothing reached Claude), then it is attached;
//  - the three attachments go from the panel in one message with one line;
//  - the stand-in edits styles.css for all three and reloads through the
//    proxy; the take measures the reloaded page and throws unless every value
//    came back from the source.
// Every lane line is the stand-in's real input or its real edit.
import {startSession, aiLog, until, PROJECT} from '../session.mjs';
import fs from 'node:fs';
import path from 'node:path';

const NOTE = 'Make these design changes permanent.';
const NAVY = '#1b2a4a';
const ORANGE = '#f26b1d';
const HOVER = '#d9560f';
const sayOver = (d, id, o = {}) => { const p = d.say(id, {wait: false, ...o}); p.catch(() => {}); return p; };
const bug = (d) => d.page.locator('[aria-label="Toggle agnt developer panel"]');
const panelOpen = (d) => d.page.evaluate(() => {
  const r = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document;
  const p = r.querySelector('#__devtool-panel');
  if (!p) return false;
  const b = p.getBoundingClientRect(), cs = getComputedStyle(p);
  return b.width > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0';
});
const shadowText = (d, sel) => d.cf().evaluate((s) => {
  const root = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document;
  const el = root.querySelector(s) || document.querySelector(s);
  return el ? el.textContent.trim() : null;
}, sel);
const pageSays = (d, text) => d.cf().evaluate((t) => {
  const root = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document;
  return (root.textContent || '').includes(t) || document.body.innerText.includes(t);
}, text);
const measure = (d) => d.cf().evaluate(() => {
  const cs = (s) => getComputedStyle(document.querySelector(s));
  const r = document.querySelector('.hero-shot').getBoundingClientRect();
  const t = cs('.hero-title'), b = cs('.cta');
  return {w: Math.round(r.width * 100) / 100, h: Math.round(r.height * 100) / 100,
    fw: t.fontWeight, color: t.color, radius: b.borderTopLeftRadius, pad: b.paddingTop + ' ' + b.paddingLeft, bg: b.backgroundColor};
});
const sp = (d, ms) => d.sleep(ms);
// Stills for the review panel (out/shots), never part of the film.
const shot = async (d, name) => {
  const dir = path.join(path.dirname(PROJECT), '..', 'shots');
  fs.mkdirSync(dir, {recursive: true});
  await d.page.screenshot({path: path.join(dir, name + '.png')});
};
const pickAt = async (d, sel, fx = 0.4, fy = 0.4) => {
  const b = await d.box(sel);
  await d.moveTo(b.x + b.width * fx, b.y + b.height * fy, {ms: 700});
  await sp(d, 350);
  await d.click({x: b.x + b.width * fx, y: b.y + b.height * fy, width: 1, height: 1}, {ms: 150, after: 700});
};
const selected = (d) => d.cf().evaluate(() => {
  const s = window.__devtool_style_editor.getState();
  return s.isOpen && s.hasSelection;
});

export async function setup(d) {
  const st = await startSession(d.env);
  await d.goto(d.env.PROXY_URL);
  await d.cf().waitForFunction(() => window.__devtool && window.__devtool_core && window.__devtool_core.isConnected(), undefined, {timeout: 15000});
  await d.page.waitForFunction(() => window.__devtool_core && window.__devtool_core.isConnected(), undefined, {timeout: 15000});
  await d.cf().evaluate(() => { try { localStorage.removeItem('__devtool_style_editor_pos'); } catch (e) { /* none */ } });
  const before = await measure(d);
  if (before.w !== 164 || before.h !== 236 || before.fw !== '800' || before.radius !== '0px') throw new Error('unexpected starting page: ' + JSON.stringify(before));
  await sp(d, 1200);
  const b = await d.box('.hero-title');
  await d.moveTo(b.x + b.width * 0.7, b.y + b.height + 160, {ms: 0});
  return st;
}

export default async function run(d) {
  const st = d.prep;
  try { await film(d); } finally { st.stop(); }
}

async function film(d) {
  const cf = d.cf();

  // ── Context on motion: the page the AI built, and what is off.
  const vo1 = sayOver(d, 'n1');
  await d.push('.layout', {scale: 1.05, ms: 5200, pad: 40});
  await sp(d, 700);
  await d.label('.hero-title', 'heavy, and a washed-out grey', {tone: 'bad'});
  await sp(d, 600);
  await d.label('.cta', 'flat, cramped button', {tone: 'bad'});
  await sp(d, 600);
  await d.label('.hero-shot', 'phone shot too small', {tone: 'bad'});
  await shot(d, '01-start');
  await vo1;
  await d.clearLabels();
  await d.unfocus({ms: 600});

  // ── agnt, then Inspect (in the composer bar), then the headline.
  const vo2 = sayOver(d, 'n2');
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'middle', holdMs: 3000, sfx: false});
  await sp(d, 1100);
  await d.click(bug(d), {ms: 600, after: 500});
  if (!(await panelOpen(d))) { await d.click(bug(d), {ms: 200, after: 500, sfx: false}); }
  if (!(await panelOpen(d))) throw new Error("agnt's panel did not open");
  await d.click(d.page.locator('.__devtool-compose-bar .__devtool-inspect-btn'), {ms: 500, after: 400});
  await shot(d, '02-inspect-pill');
  if (await panelOpen(d)) await d.click(bug(d), {ms: 400, after: 300, sfx: false});
  await pickAt(d, '.hero-title', 0.35, 0.3);
  if (!(await selected(d))) throw new Error('Inspect did not select the headline');
  await shot(d, '03-inspect-headline');
  await vo2;

  // ── The style editor: weight and colour, live.
  d.beat('styles');
  const vo3 = sayOver(d, 'n3');
  const fw = cf.locator('#__devtool-style-panel [data-property-row="font-weight"] input[type=number]').first();
  await fw.scrollIntoViewIfNeeded();
  await sp(d, 700);
  await d.click(fw, {ms: 600, after: 200});
  await d.page.keyboard.press('Control+A');
  await sp(d, 200);
  await d.page.keyboard.type('600', {delay: 180});
  await sp(d, 500);
  const hex = cf.locator('#__devtool-style-panel [data-property-row="color"] input[type=text]').first();
  await hex.scrollIntoViewIfNeeded();
  await d.click(hex, {ms: 600, after: 200});
  await d.page.keyboard.press('Control+A');
  await d.page.keyboard.type(NAVY, {delay: 90});
  await d.page.keyboard.press('Enter');
  await sp(d, 500);
  const live1 = await measure(d);
  if (live1.fw !== '600') throw new Error('the weight edit did not apply: ' + live1.fw);
  if (live1.color !== 'rgb(27, 42, 74)') throw new Error('the colour edit did not apply: ' + live1.color);
  if (!(await cf.evaluate(() => window.__devtool_style_editor.getState().isOpen))) throw new Error('the style editor closed while editing');
  await d.label('.hero-title', 'weight 800 → 600 · grey → navy, live', {tone: 'good', only: true});
  await shot(d, '04-style-editor-edited');
  await vo3;

  // ── Attach, Re-select, the button: the quick palette.
  const vo4 = sayOver(d, 'n4');
  await d.clearLabels();
  await d.click(cf.locator('#__devtool-style-attach-btn'), {ms: 600, after: 500});
  await d.click(cf.locator('#__devtool-style-panel button[title="Re-select element"]'), {ms: 700, after: 300});
  await pickAt(d, '.cta', 0.5, 0.5);
  if (!(await selected(d))) throw new Error('Inspect did not select the button');
  const pal = (id) => cf.locator(`#__devtool-palette [data-palette-ctl="${id}"] input`).first();
  await sp(d, 300);
  await shot(d, '05-palette-button');
  if (!(await pal('border-radius').isVisible())) {
    const type = await cf.evaluate(() => { const r = window.__devtoolGetMountRoot(); const p = r.querySelector('#__devtool-palette'); return p ? p.dataset.elementType : 'none'; });
    throw new Error('the quick palette has no corner radius control for the button (palette type ' + type + ')');
  }
  await d.click(pal('border-radius'), {ms: 600, after: 150});
  await d.page.keyboard.press('Control+A');
  await d.page.keyboard.type('12', {delay: 160});
  await sp(d, 400);
  await d.click(pal('padding'), {ms: 500, after: 150});
  await d.page.keyboard.press('Control+A');
  await d.page.keyboard.type('16', {delay: 160});
  await sp(d, 400);
  const bgIn = cf.locator('#__devtool-palette [data-palette-ctl="background-color"] input[type=color]').first();
  await d.moveTo(bgIn, {ms: 500});
  await bgIn.fill(ORANGE);
  await sp(d, 600);
  const live2 = await measure(d);
  if (live2.radius !== '12px' || live2.bg !== 'rgb(242, 107, 29)' || live2.pad !== '16px 16px') throw new Error('the palette edits did not apply: ' + JSON.stringify(live2));
  await d.label('.cta', 'rounded · roomier · brand orange, live', {tone: 'good', only: true});
  await shot(d, '06-palette-edited');
  await vo4;

  // ── The hover state: the editor's Edit menu, then a darker orange.
  const voH = sayOver(d, 'n4h');
  await d.clearLabels();
  const scopeSel = cf.locator('#__devtool-style-scope');
  await d.moveTo(scopeSel, {ms: 600});
  await sp(d, 250);
  await scopeSel.selectOption(':hover');
  await sp(d, 500);
  if ((await d.cf().evaluate(() => document.querySelector('.cta').getAttribute('data-agnt-force-state'))) !== 'hover') throw new Error('the hover state is not shown on the button');
  const bgHover = cf.locator('#__devtool-palette [data-palette-ctl="background-color"] input[type=color]').first();
  await d.moveTo(bgHover, {ms: 500});
  await bgHover.fill(HOVER);
  await sp(d, 600);
  const live3 = await measure(d);
  if (live3.bg !== 'rgb(217, 86, 15)') throw new Error('the hover edit does not show: ' + live3.bg);
  const baseInline = await d.cf().evaluate(() => document.querySelector('.cta').style.backgroundColor);
  if (baseInline !== 'rgb(242, 107, 29)') throw new Error('the hover edit changed the base style: ' + baseInline);
  await d.label('.cta', 'hover: a darker orange', {tone: 'good', only: true});
  await shot(d, '06b-hover-state');
  await voH;

  // ── Attach, Re-select, the phone shot: drag a corner.
  await d.clearLabels();
  await d.click(cf.locator('#__devtool-style-attach-btn'), {ms: 600, after: 400});
  await d.click(cf.locator('#__devtool-style-panel button[title="Re-select element"]'), {ms: 700, after: 300});
  d.beat('drag');
  const vo5 = sayOver(d, 'n5');
  await pickAt(d, '.hero-shot', 0.45, 0.4);
  const onShot = await cf.evaluate(() => {
    const root = window.__devtoolGetMountRoot();
    const se = root.querySelector('[data-transform-handle="se"]');
    const r = document.querySelector('.hero-shot').getBoundingClientRect();
    return !!se && se.style.display !== 'none' && Math.abs(parseFloat(se.style.left) + 5 - r.right) < 2 && Math.abs(parseFloat(se.style.top) + 5 - r.bottom) < 2;
  });
  if (!onShot) throw new Error('the resize handles are not on the phone shot');
  const se = await d.boxOf(cf.locator('[data-transform-handle="se"]'));
  const z = d.uiZoom;
  const start = {x: se.x + se.width / 2, y: se.y + se.height / 2};
  const path_ = [[0, 0], [30, 44], [62, 92], [84, 124], [80, 118], [77, 115]].map(([dx, dy]) => ({x: start.x + dx * z, y: start.y + dy * z}));
  await d.moveTo(start.x, start.y, {ms: 700});
  await sp(d, 250);
  await d.page.mouse.down();
  for (let i = 1; i < path_.length; i++) {
    const a = path_[i - 1], b = path_[i];
    for (let k = 1; k <= 14; k++) {
      const x = a.x + (b.x - a.x) * k / 14, y = a.y + (b.y - a.y) * k / 14;
      await d.page.mouse.move(x, y);
      await d.page.evaluate(([xx, yy]) => window.__agntStage.move(xx, yy), [x, y]);
      await sp(d, i === 1 ? 40 : 28);
    }
    if (i === 3) await sp(d, 250);
  }
  await sp(d, 600);
  const readout = await shadowText(d, '[data-transform-readout]');
  const m = /^(\d+)\s*×\s*(\d+)$/.exec(readout || '');
  if (!m) throw new Error('no live size readout during the drag: ' + JSON.stringify(readout));
  const W = Number(m[1]), H = Number(m[2]);
  if (W % 4 || H % 4) throw new Error(`the drag did not snap to the grid: ${W} × ${H}`);
  await shot(d, '07-resize-drag');
  await vo5;

  // ── Release: the size joins the Attach queue; nothing goes out yet.
  await d.page.mouse.up();
  const vo6 = sayOver(d, 'n6');
  const queued = await until('the resize in the Attach queue', () => cf.evaluate(() => {
    const ch = window.__devtool_style_editor.getChanges();
    const w = ch.find((c) => c.property === 'width' && c.resize), h = ch.find((c) => c.property === 'height' && c.resize);
    return w && h ? {w: parseFloat(w.current), h: parseFloat(h.current)} : null;
  }), 4000, 100);
  if (queued.w !== W || queued.h !== H) throw new Error(`the queue holds ${queued.w} × ${queued.h}, the readout said ${W} × ${H}`);
  if (aiLog().some((e) => e.msg && /hero-shot|Geometry Edit/.test(e.msg))) throw new Error('the resize went to Claude on release; it should wait for Attach');
  const preview = await measure(d);
  if (preview.w !== W || preview.h !== H) throw new Error(`the preview is ${preview.w} × ${preview.h}, the readout said ${W} × ${H}`);
  d.beat('queued');
  await d.label('.hero-shot', `queued: ${W} × ${H}`, {tone: 'good', only: true});
  await shot(d, '08-queued');
  await sp(d, 400);
  await d.click(cf.locator('#__devtool-style-attach-btn'), {ms: 600, after: 400});
  d.sfx('pop');
  await vo6;
  await sp(d, 300);

  // ── Send the three attachments from the panel, in one message.
  const vo7 = sayOver(d, 'n7');
  await d.clearLabels();
  await d.click(bug(d), {ms: 700, after: 600});
  if (!(await panelOpen(d))) { await d.click(bug(d), {ms: 200, after: 600, sfx: false}); }
  await shot(d, '09-panel-attachments');
  await d.click(d.page.locator('#__devtool-message'), {ms: 500, sfx: false});
  await d.page.keyboard.type(NOTE, {delay: 22});
  await sp(d, 300);
  await d.click(d.page.locator('button', {hasText: 'Send'}), {ms: 400, after: 500});
  d.sfx('whoosh');
  const note = await until('the changes reaching Claude', () => aiLog().find((e) => e.msg && (e.msg.match(/^style-edit:/gm) || []).length >= 3), 10000);
  if (!/font-weight:\s*800\s*→\s*600/.test(note.msg)) throw new Error('the weight change is not in the message: ' + note.msg.slice(0, 600));
  if (!/border-radius:.*→\s*12px/.test(note.msg)) throw new Error('the palette change is not in the message: ' + note.msg.slice(0, 600));
  if (!/background-color:.*→\s*#d9560f \(:hover\)/.test(note.msg)) throw new Error('the hover change is not in the message: ' + note.msg.slice(0, 800));
  if (!/rule: \.hero-title in \/styles\.css sets font-weight: 800/.test(note.msg)) throw new Error('the message does not name the headline rule: ' + note.msg.slice(0, 800));
  if (!new RegExp(`width:\\s*\\S+\\s*→\\s*${W}px \\(base style\\), resized with the handles`).test(note.msg)) throw new Error('the resize is not in the message: ' + note.msg.slice(0, 900));
  if (!new RegExp(`height:\\s*\\S+\\s*→\\s*${H}px`).test(note.msg)) throw new Error('Claude got a different height: ' + note.msg.slice(0, 900));
  await vo7;
  await d.cf().evaluate(() => { window.__opdPreReload = true; });
  if (aiLog().some((e) => e.reloaded)) throw new Error('Claude reloaded the page before the editor was closed on camera');
  await d.click(bug(d), {ms: 400, after: 300, sfx: false});
  await d.click(cf.locator('#__devtool-style-panel button[title="Close"]'), {ms: 500, after: 300, sfx: false});
  await d.hideCursor();

  // ── Claude's side: what arrived, what it changed.
  const edits = await until('all four edits in styles.css', () => {
    const e = aiLog().filter((x) => x.edited);
    return e.length >= 4 ? e : null;
  }, 15000);
  d.beat('received');
  const vo8 = sayOver(d, 'n8');
  const log = [];
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {pos: 'lane', maxLines: 16, title: 'Claude · via agnt run'}); };
  await d.lane(720, {reflow: false});
  await show({t: 'user', s: NOTE}, {t: 'out', s: `3 elements · the shot resized to ${W} × ${H}`});
  await sp(d, 600);
  for (const e of edits.filter((x) => x.kind === 'style_edit')) {
    await show({t: 'call', s: `Edit styles.css  ${e.rule}`}, ...e.changes.map((c) => ({t: 'ok', s: `  ${c.prop}: ${c.from} → ${c.to}`})));
    await sp(d, 700);
  }
  await until('the reload', () => aiLog().find((e) => e.reloaded), 10000);
  await show({t: 'call', s: 'proxy exec  location.reload()'});
  await shot(d, '10-claude-lane');
  await vo8;

  // ── The reloaded page, measured.
  await d.unhud();
  await d.lane(0, {ms: 500});
  await d.cf().waitForFunction(() => !window.__opdPreReload && !!(window.__devtool && window.__devtool_core && window.__devtool_core.isConnected()) &&
    document.querySelector('.hero-shot') && document.querySelector('.hero-shot').complete, undefined, {timeout: 15000});
  const after = await measure(d);
  const css = fs.readFileSync(path.join(PROJECT, 'styles.css'), 'utf8');
  if (/data-devtool-oid|!important/.test(css)) throw new Error('styles.css carries an agnt override');
  if (after.w !== W || after.h !== H) throw new Error(`reloaded shot is ${after.w} × ${after.h}, dragged ${W} × ${H}`);
  if (after.fw !== '600' || after.color !== 'rgb(27, 42, 74)') throw new Error('reloaded headline is ' + after.fw + ' ' + after.color);
  if (after.radius !== '12px' || after.bg !== 'rgb(242, 107, 29)' || after.pad !== '16px 16px') throw new Error('reloaded button is ' + JSON.stringify(after));
  if (await d.cf().evaluate(() => !!document.getElementById('__devtool_overrides') || !!document.getElementById('__devtool_scoped_edits') || !!document.querySelector('main [style]'))) throw new Error('the reloaded page still carries a preview override');
  if (!/\.cta:hover\s*\{[^}]*background-color:\s*#d9560f/.test(css)) throw new Error('styles.css has no .cta:hover rule with the hover colour');
  if (!/\.hero-title\s*\{[^}]*color:\s*var\(--ink\)/.test(css)) throw new Error('the headline colour was not written as the --ink token');
  console.log('  verified', JSON.stringify(after));
  d.beat('verified');
  d.sfx('chime');
  const vo9 = sayOver(d, 'n9');
  await d.label('.hero-title', `weight ${after.fw} · navy · from the source`, {tone: 'good'});
  await sp(d, 600);
  await d.label('.cta', `radius ${after.radius} · orange · from the source`, {tone: 'good'});
  await sp(d, 600);
  const cb = await d.box('.cta');
  await d.moveTo(cb.x + cb.width * 0.5, cb.y + cb.height * 0.5, {ms: 500});
  await sp(d, 400);
  const hovered = await d.cf().evaluate(() => getComputedStyle(document.querySelector('.cta')).backgroundColor);
  if (hovered !== 'rgb(217, 86, 15)') throw new Error('the reloaded button does not darken on hover: ' + hovered);
  await sp(d, 300);
  await d.label('.hero-shot', `${after.w} × ${after.h} · from the source`, {tone: 'good'});
  await shot(d, '11-verified');
  await vo9;

  // ── Tagline over a slow push.
  await d.clearLabels();
  await sp(d, 450);
  const vo10 = sayOver(d, 'n10a', {breathMs: 0});
  await d.push('.layout', {scale: 1.05, ms: 2600, pad: 40});
  await vo10;
  d.mark('tagline');
  await sp(d, 700);
}
