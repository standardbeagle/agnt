// "Drag it on the page. Get it in the source." Inspect and the resize handles
// on a synthetic tea-shop page, with the real AI path end to end:
//  - setup() starts the real `agnt run claude` in a PTY in the project
//    directory (the scripted stand-in bin/claude is the coding tool) and
//    re-creates the demo proxy under that session, so browser messages are
//    typed into its terminal (session.mjs);
//  - the user opens Inspect from agnt's panel (Tools), picks the headline and
//    takes its font-weight from 800 to 400 in the style editor, live, then
//    attaches the change;
//  - Re-select, the photo: agnt draws resize handles. A corner drag shows the
//    live "W × H" readout; the take reads it at release and throws unless the
//    drag snapped to a 4px-grid size;
//  - on release the new size joins Inspect's Attach queue (nothing is sent
//    yet); the take reads the queue and throws unless it holds the same
//    W × H, then attaches it;
//  - both attachments go from the panel in one message with one line, and
//    the stand-in must receive the same W × H, marked as a resize;
//  - the stand-in edits styles.css for both and reloads through the proxy;
//    the take measures the reloaded page and throws unless the photo is
//    exactly W × H and the headline's weight is 400.
// Every lane line is the stand-in's real input or its real edit.
import {startSession, aiLog, until, PROJECT} from '../session.mjs';
import fs from 'node:fs';
import path from 'node:path';

const NOTE = 'Make the lighter headline permanent.';
const sayOver = (d, id, o = {}) => { const p = d.say(id, {wait: false, ...o}); p.catch(() => {}); return p; };
const bug = (d) => d.page.locator('[aria-label="Toggle agnt developer panel"]');
const panelOpen = (d) => d.page.evaluate(() => {
  const r = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document;
  const p = r.querySelector('#__devtool-panel');
  if (!p) return false;
  const b = p.getBoundingClientRect(), cs = getComputedStyle(p);
  return b.width > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0';
});
// Text anywhere in the content frame, agnt's shadow-mounted UI included.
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
  const r = document.querySelector('.plan-photo').getBoundingClientRect();
  return {w: Math.round(r.width * 100) / 100, h: Math.round(r.height * 100) / 100,
    fw: getComputedStyle(document.querySelector('.hero-title')).fontWeight};
});
const sp = (d, ms) => d.sleep(ms);
// cue(d, id)(f): wait until the line `id` is a fraction f of the way through.
const cue = (d, id) => { const t = d.now(), ms = d.sayDurs[id] * 1000; return (f) => d.sleep(Math.max(0, t + ms * f - d.now())); };

export async function setup(d) {
  const st = await startSession(d.env);
  await d.goto(d.env.PROXY_URL);
  await d.cf().waitForFunction(() => window.__devtool && window.__devtool_core && window.__devtool_core.isConnected(), undefined, {timeout: 15000});
  await d.page.waitForFunction(() => window.__devtool_core && window.__devtool_core.isConnected(), undefined, {timeout: 15000});
  // The style editor opens at its default place (right side of the page).
  await d.cf().evaluate(() => { try { localStorage.removeItem('__devtool_style_editor_pos'); } catch (e) { /* none */ } });
  const before = await measure(d);
  if (before.w !== 236 || before.h !== 148 || before.fw !== '800') throw new Error('unexpected starting page: ' + JSON.stringify(before));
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

  // ── Context on motion: the page the AI built.
  const vo1 = sayOver(d, 'n1'), in1 = cue(d, 'n1');
  await d.push('.hero', {scale: 1.06, ms: 4200, pad: 40});
  await in1(0.33);
  await d.label('.hero-title', 'too heavy for the brand', {tone: 'bad'});
  await in1(0.45);
  await d.label('.plan-photo', 'too small for its card', {tone: 'bad'});
  await vo1;
  await d.clearLabels();
  await d.unfocus({ms: 600});

  // ── agnt, then Inspect (in the composer bar), then the headline.
  const vo2 = sayOver(d, 'n2');
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3400, sfx: false});
  await vo2;
  const vo2b = sayOver(d, 'n2b'), in2b = cue(d, 'n2b');
  await d.click(bug(d), {ms: 600, after: 500});
  if (!(await panelOpen(d))) { await d.click(bug(d), {ms: 200, after: 500, sfx: false}); }
  if (!(await panelOpen(d))) throw new Error("agnt's panel did not open");
  await in2b(0.24);
  await d.click(d.page.locator('.__devtool-compose-bar .__devtool-inspect-btn'), {ms: 500, after: 400});
  if (await panelOpen(d)) await d.click(bug(d), {ms: 400, after: 300, sfx: false});
  const t = await d.box('.hero-title');
  await d.moveTo(t.x + t.width * 0.35, t.y + t.height * 0.3, {ms: 700});
  await in2b(0.82);
  await d.click({x: t.x + t.width * 0.35, y: t.y + t.height * 0.3, width: 1, height: 1}, {ms: 150, after: 700});
  const sel = await cf.evaluate(() => window.__devtool_style_editor.getState());
  if (!sel.isOpen || !sel.hasSelection) throw new Error('Inspect did not select the headline: ' + JSON.stringify(sel));
  await vo2b;

  // ── The style editor: font-weight 800 → 400, live.
  d.beat('styles');
  const vo3 = sayOver(d, 'n3'), in3 = cue(d, 'n3');
  const fw = cf.locator('#__devtool-style-panel [data-property-row="font-weight"] input[type=number]').first();
  await fw.scrollIntoViewIfNeeded();
  await in3(0.27);
  await d.click(fw, {ms: 600, after: 200});
  await d.page.keyboard.press('Control+A');
  await in3(0.76);
  await d.page.keyboard.type('400', {delay: 200});
  await sp(d, 600);
  const live = await measure(d);
  if (live.fw !== '400') throw new Error('the live edit did not apply: font-weight ' + live.fw);
  if (!(await cf.evaluate(() => window.__devtool_style_editor.getState().isOpen))) throw new Error('the style editor closed while editing');
  await d.label('.hero-title', 'font-weight 800 → 400, live', {tone: 'good', only: true});
  await vo3;

  // ── Attach, Re-select, the photo.
  const vo4 = sayOver(d, 'n4'), in4 = cue(d, 'n4');
  await d.clearLabels();
  const attach = cf.locator('#__devtool-style-attach-btn');
  await d.click(attach, {ms: 600, after: 500});
  await in4(0.34);
  await d.click(cf.locator('#__devtool-style-panel button[title="Re-select element"]'), {ms: 700, after: 300});
  const p0 = await d.box('.plan-photo');
  await d.moveTo(p0.x + p0.width * 0.45, p0.y + p0.height * 0.4, {ms: 800});
  await in4(0.6);
  await d.click({x: p0.x + p0.width * 0.45, y: p0.y + p0.height * 0.4, width: 1, height: 1}, {ms: 150, after: 700});
  const onPhoto = await cf.evaluate(() => {
    const root = window.__devtoolGetMountRoot();
    const se = root.querySelector('[data-transform-handle="se"]');
    const r = document.querySelector('.plan-photo').getBoundingClientRect();
    return !!se && se.style.display !== 'none' && Math.abs(parseFloat(se.style.left) + 5 - r.right) < 2 && Math.abs(parseFloat(se.style.top) + 5 - r.bottom) < 2;
  });
  if (!onPhoto) throw new Error('the resize handles are not on the photo after Re-select');
  await vo4;

  // ── Drag the corner: the live readout, snapping.
  d.beat('drag');
  const vo5 = sayOver(d, 'n5'), in5 = cue(d, 'n5');
  const se = await d.boxOf(cf.locator('[data-transform-handle="se"]'));
  const z = d.uiZoom;
  const start = {x: se.x + se.width / 2, y: se.y + se.height / 2};
  // Aim past the target, come back, end a pixel or two off the grid: the
  // readout shows the snapped size throughout.
  const path_ = [[0, 0], [70, 40], [150, 96], [196, 134], [190, 128], [179, 123]].map(([dx, dy]) => ({x: start.x + dx * z, y: start.y + dy * z}));
  await d.moveTo(start.x, start.y, {ms: 700});
  await sp(d, 250);
  await d.page.mouse.down();
  for (let i = 1; i < path_.length; i++) {
    const a = path_[i - 1], b = path_[i];
    for (let k = 1; k <= 14; k++) {
      const x = a.x + (b.x - a.x) * k / 14, y = a.y + (b.y - a.y) * k / 14;
      await d.page.mouse.move(x, y);
      await d.page.evaluate(([xx, yy]) => window.__agntStage.move(xx, yy), [x, y]);
      await sp(d, i === 1 ? 88 : 84);
    }
    if (i === 3) await sp(d, 250);
  }
  await sp(d, 600);
  const readout = await shadowText(d, '[data-transform-readout]');
  const m = /^(\d+)\s*×\s*(\d+)$/.exec(readout || '');
  if (!m) throw new Error('no live size readout during the drag: ' + JSON.stringify(readout));
  const W = Number(m[1]), H = Number(m[2]);
  if (W % 4 || H % 4) throw new Error(`the drag did not snap to the grid: ${W} × ${H}`);
  console.log('  readout', W, '×', H);
  await in5(0.5);
  await d.label(cf.locator('[data-transform-readout]'), 'the size, live', {tone: 'good', side: 'left', only: true});
  await vo5;
  await d.clearLabels();

  // ── Release: the size joins the queue with the headline change; Attach.
  await d.page.mouse.up();
  d.mark('release');
  const queued = await until('the resize in the Attach queue', () => cf.evaluate(() => {
    const ch = window.__devtool_style_editor.getChanges();
    const w = ch.find((c) => c.property === 'width' && c.resize), h = ch.find((c) => c.property === 'height' && c.resize);
    return w && h ? {w: parseFloat(w.current), h: parseFloat(h.current)} : null;
  }), 4000, 100);
  if (queued.w !== W || queued.h !== H) throw new Error(`the queue holds ${queued.w} × ${queued.h}, the readout said ${W} × ${H}`);
  if (aiLog().some((e) => e.msg && /plan-photo|Geometry Edit/.test(e.msg))) throw new Error('the resize went to Claude on release; it should wait for Attach');
  const preview = await measure(d);
  if (preview.w !== W || preview.h !== H) throw new Error(`the preview is ${preview.w} × ${preview.h}, the readout said ${W} × ${H}`);
  d.beat('queued');
  const vo6 = sayOver(d, 'n6'), in6 = cue(d, 'n6');
  await d.label('.plan-photo', `queued: ${W} × ${H}`, {tone: 'good', only: true});
  await in6(0.6);
  // Two changes wait, so Attach lists them for review first; send from there.
  await d.click(attach, {ms: 600, after: 700});
  const review = await shadowText(d, '#__devtool-style-panel [role="dialog"][aria-label="Review changes"]');
  if (!new RegExp(`width \\S+ → ${W}px`).test(review || '') || !new RegExp(`height \\S+ → ${H}px`).test(review || '')) throw new Error('the review should list the new size: ' + JSON.stringify(review));
  await in6(0.88);
  await d.click(cf.locator('#__devtool-style-panel [data-review-send]'), {ms: 450, after: 400});
  if (await cf.evaluate(() => window.__devtool_style_editor.getChanges().length)) throw new Error('the changes are still waiting after Attach');
  d.sfx('pop');
  await vo6;
  await sp(d, 300);

  // ── Send both attachments from the panel, with one line.
  const vo7 = sayOver(d, 'n7'), in7 = cue(d, 'n7');
  await d.clearLabels();
  await d.click(bug(d), {ms: 600, after: 350});
  if (!(await panelOpen(d))) { await d.click(bug(d), {ms: 200, after: 600, sfx: false}); }
  const nBefore = aiLog().filter((e) => e.msg).length;
  await d.click(d.page.locator('#__devtool-message'), {ms: 500, sfx: false});
  await d.page.keyboard.type(NOTE, {delay: 24});
  await in7(0.8);
  await d.click(d.page.locator('button', {hasText: 'Send'}), {ms: 400, after: 300});
  d.sfx('whoosh');
  const note = await until('both changes reaching Claude', () => aiLog().filter((e) => e.msg).slice(nBefore).find((e) => e.msg.includes('style-edit')), 10000);
  if (!/font-weight:\s*800\s*→\s*400/.test(note.msg)) throw new Error('the headline change is not in the message: ' + note.msg.slice(0, 400));
  if (!new RegExp(`width:\\s*\\S+\\s*→\\s*${W}px \\(base style\\), resized with the handles`).test(note.msg)) throw new Error('the resize is not in the message: ' + note.msg.slice(0, 600));
  if (!new RegExp(`height:\\s*\\S+\\s*→\\s*${H}px`).test(note.msg)) throw new Error('Claude got a different height: ' + note.msg.slice(0, 600));
  await vo7;
  // Mark this page load, so the measurement below can only read the reloaded one.
  await d.cf().evaluate(() => { window.__dePreReload = true; });
  if (aiLog().some((e) => e.reloaded)) throw new Error('Claude reloaded the page before the editor was closed on camera');
  await d.click(bug(d), {ms: 400, after: 300, sfx: false});
  // The line starts while the editor closes, so the terminal slides in on its name.
  d.beat('received');
  const vo8 = sayOver(d, 'n8'), in8 = cue(d, 'n8');
  await d.click(cf.locator('#__devtool-style-panel button[title="Close"]'), {ms: 400, after: 150, sfx: false});
  await d.hideCursor();

  // ── Claude's side: what arrived, what it changed.
  const log = [];
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {pos: 'lane', maxLines: 15, title: 'Claude · via agnt run'}); };
  await d.lane(720, {ms: 500, fit: 'scale'});
  const lineOf = (re) => ((note.msg.match(re) || [''])[0]).trim();
  await show({t: 'user', s: note.msg.split('\n')[0]},
    {t: 'out', s: lineOf(/^\s+font-weight:.*$/m)},
    {t: 'out', s: lineOf(/^\s+width:.*resized with the handles$/m).replace(' (base style), resized with the handles', ' · resized')},
    {t: 'out', s: lineOf(/^\s+height:.*$/m).replace(/ \(base style\).*$/, '')});
  await in8(0.58);
  const edits = await until('both edits in styles.css', () => {
    const e = aiLog().filter((x) => x.edited);
    return e.length >= 2 ? e : null;
  }, 15000);
  for (const e of edits) {
    await show({t: 'call', s: `Edit styles.css  ${e.rule}`}, ...e.changes.map((c) => ({t: 'ok', s: `  ${c.prop}: ${c.from} → ${c.to}`})));
    await sp(d, 1300);
  }
  await until('the reload', () => aiLog().find((e) => e.reloaded), 10000);
  await show({t: 'call', s: 'reload the page'});
  await vo8;

  // ── The reloaded page, measured.
  await d.unhud();
  await d.lane(0, {ms: 500});
  await d.cf().waitForFunction(() => !window.__dePreReload && !!(window.__devtool && window.__devtool_core && window.__devtool_core.isConnected()) &&
    document.querySelector('.plan-photo') && document.querySelector('.plan-photo').complete, undefined, {timeout: 15000});
  const after = await measure(d);
  const css = fs.readFileSync(path.join(PROJECT, 'styles.css'), 'utf8');
  if (document_has_override(css)) throw new Error('styles.css carries an agnt override');
  if (after.w !== W || after.h !== H) throw new Error(`reloaded photo is ${after.w} × ${after.h}, dragged ${W} × ${H}`);
  if (after.fw !== '400') throw new Error('reloaded headline weight is ' + after.fw);
  const overrides = await d.cf().evaluate(() => !!document.getElementById('__devtool_overrides') || !!document.querySelector('main [style]'));
  if (overrides) throw new Error('the reloaded page still carries a preview override');
  console.log('  verified', JSON.stringify(after));
  d.beat('verified');
  d.sfx('chime');
  const vo9 = sayOver(d, 'n9'), in9 = cue(d, 'n9');
  await in9(0.46);
  await d.label('.plan-photo', `${after.w} × ${after.h}, from the source`, {tone: 'good'});
  await in9(0.8);
  await d.label('.hero-title', `font-weight ${after.fw}, from the source`, {tone: 'good'});
  await vo9;

  // ── Tagline over a slow push.
  await d.clearLabels();
  await sp(d, 450);
  const vo10 = sayOver(d, 'n10a', {breathMs: 0});
  await d.push('.hero', {scale: 1.06, ms: 2600, pad: 40});
  await vo10;
  d.mark('tagline');
  await sp(d, 700);
}

// The stylesheet must hold the values themselves, never agnt's preview rule.
function document_has_override(css) { return /data-devtool-oid|!important/.test(css); }
