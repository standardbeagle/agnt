// The parent chain sent with a picked element. On a settings page the help
// tooltip opens far from its icon. The user picks it with agnt's element
// picker: the attachment carries the tooltip's ancestor chain with the
// containing block and the nearest stacking context marked (the chip shows it
// as a breadcrumb), plus its children. The message the AI receives says the
// tooltip is fixed, yet its containing block is the settings panel three
// levels up, because of a transform. Claude finds that transform (the panel's
// entrance animation holds its last frame, translateY(0)) and stops it
// holding. Then the other direction: further down the page an invite link
// spills out of its card. The user picks the row around it, and the message
// lists the row's children, with the link flagged as overflowing right.
//
// One take against the real agnt stack. The AI's side is the real `agnt mcp`
// server (../../nothing-happened/segments/mcp.mjs) under a real agent session:
//   proxylog panel_message        the message as the AI receives it
//   proxy exec elementContext()   the tooltip's containing block after the fix
// Every line on screen is read from the live page or those calls, and the take
// throws when a claim the voice makes does not hold. Source edits go to the
// working copy (out/live/app) the upstream serves.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {startMCP} from '../../nothing-happened/segments/mcp.mjs';

const demoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIVE = path.join(demoDir, 'out', 'live', 'app');
const LANE = 640;
const REPORT = 'This tooltip opens in the wrong place';
// fill-mode both holds the last keyframe (translateY(0)) forever, and an
// animation ending on `none` interpolates to the same identity matrix: only
// not filling forwards drops the transform once the slide-in ends.
const BAD = 'animation: rise 0.3s ease-out both;';
const GOOD = 'animation: rise 0.3s ease-out backwards;';
const REPORT2 = 'This link runs out of its card';
// A flex item with nowrap text never shrinks below its text unless min-width is 0.
const LINK = 'monospace; white-space: nowrap; }';
const LINK_FIX = 'monospace; white-space: nowrap; min-width: 0; overflow: hidden; text-overflow: ellipsis; }';

const edit = (file, from, to) => {
  const p = path.join(LIVE, file);
  const s = fs.readFileSync(p, 'utf8');
  const n = s.split(from).length - 1;
  if (n !== 1) throw new Error(`edit ${file}: old text matched ${n} times: ${from.slice(0, 60)}`);
  fs.writeFileSync(p, s.replace(from, () => to));
};
const lineOf = (file, needle) => fs.readFileSync(path.join(LIVE, file), 'utf8').split('\n').findIndex((l) => l.includes(needle)) + 1;

const panelZoom = (d, s, ms = 600) => d.page.evaluate(([k, t]) => {
  const root = (window.__devtoolGetMountRoot && window.__devtoolGetMountRoot()) || document;
  const p = root.getElementById ? root.getElementById('__devtool-panel') : document.getElementById('__devtool-panel');
  if (!p) return false;
  const r = p.getBoundingClientRect();
  const fit = Math.min(k, (innerHeight - 40) / r.height, (innerWidth * 0.6) / r.width);
  p.style.transformOrigin = (r.left < innerWidth / 2 ? 'left ' : 'right ') + (r.top > innerHeight / 3 ? 'bottom' : 'top');
  p.style.transition = 'transform ' + t + 'ms cubic-bezier(.3,0,.2,1)';
  p.style.transform = k === 1 ? '' : 'scale(' + fit + ')';
  return fit;
}, [s, ms]);

const ready = (d) => d.cf().waitForFunction(() => document.body && document.body.dataset.ready === '1'
  && !!(window.__devtool && window.__devtool_core && window.__devtool_core.isConnected()), undefined, {timeout: 15000});

// Where the tooltip opened, against where app.js meant it: 10px right of the
// icon, 6px above its top.
const gap = (d) => d.cf().evaluate(() => {
  const h = document.getElementById('retention-help').getBoundingClientRect();
  const t = document.getElementById('retention-tip').getBoundingClientRect();
  return {dx: Math.round(t.left - (h.right + 10)), dy: Math.round(t.top - (h.top - 6)), open: t.width > 0};
});

// The invite link against its row and the card around them (page px).
const spill = (d) => d.cf().evaluate(() => {
  const row = document.getElementById('invite');
  const r = row.getBoundingClientRect(), l = row.querySelector('.link').getBoundingClientRect();
  const c = row.closest('.panel').getBoundingClientRect();
  return {pastRow: Math.round(l.right - r.right), pastCard: Math.round(l.right - c.right), top: Math.round(c.top), vh: innerHeight};
});
const toInvite = (d, smooth) => d.cf().evaluate((s) => {
  const c = document.getElementById('invite').closest('.panel').getBoundingClientRect();
  window.scrollTo({top: scrollY + c.top - 90, behavior: s ? 'smooth' : 'auto'});
}, smooth);

export async function setup(d) {
  if (!d.session) throw new Error('this take needs "agentSession": true');
  const sock = d.env.AGNT_SOCKET || process.env.AGNT_SOCKET;
  const mcp = startMCP({cwd: demoDir, env: {AGNT_SOCKET: sock, AGNT_SESSION_CODE: d.session.code}});
  await mcp.init();
  await ready(d);
  const c = await mcp.call('proxylog', {proxy_id: d.env.PROXY_ID, action: 'clear'});
  if (c.isError) throw new Error('proxylog clear: ' + c.text);
  await d.moveTo(1200, 640, {ms: 0});
  return {mcp};
}

// A failed proof is printed before it propagates: a narration line still
// playing would otherwise reject first and hide it.
export default async function run(d) {
  try { await take(d); } catch (err) { console.log('  TAKE FAILED: ' + (err && err.message)); throw err; }
}

async function take(d) {
  const {mcp} = d.prep;
  // The tallest view of the first story is the lane's, 980 px.
  // The second defect must not be an unexplained glitch in the first story.
  const s0 = await spill(d);
  console.log('  invite link at the start:', JSON.stringify(s0));
  if (s0.pastCard < 60) throw new Error('the invite link should spill out of its card from the start: ' + JSON.stringify(s0));
  if (s0.top < 980) throw new Error('the invite card is on camera in the opening: ' + JSON.stringify(s0));
  const PID = d.env.PROXY_ID;
  const log = [];
  const show = async (...lines) => { log.push(...lines); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 9}); };
  const tool = async (name, args) => {
    const r = await mcp.call(name, args);
    if (r.isError) throw new Error(`${name} ${JSON.stringify(args).slice(0, 120)}: ${r.text.slice(0, 300)}`);
    return r;
  };
  const proxylog = async (filter) => {
    const r = await tool('proxylog', {proxy_id: PID, raw: true, limit: 50, ...filter});
    const out = r.structured || JSON.parse(r.text);
    return (out.entries || []).map((e) => ({type: e.type, ts: e.timestamp, data: JSON.parse(e.data)}));
  };
  const exec = async (code) => {
    const r = await tool('proxy', {action: 'exec', id: PID, code});
    const m = String(r.structured?.message || r.text);
    if (r.structured && r.structured.success === false) throw new Error('proxy exec failed: ' + m);
    const v = (/Result: ([\s\S]*)\nDuration:/.exec(m) || [])[1];
    if (v === undefined) throw new Error('proxy exec: no result in ' + m.slice(0, 200));
    try { return JSON.parse(v); } catch { return v; }
  };
  const reload = async () => {
    await tool('proxy', {action: 'exec', id: PID, code: 'setTimeout(function(){location.reload()},30); "reloading"'});
    await d.sleep(500);
    await ready(d);
    await d.sleep(400); // the panel's entrance animation (0.3s) has ended
  };
  const chromeClick = async (loc, o = {}) => d.click(loc.first(), {frame: 'chrome', ms: 380, after: 200, ...o});

  // --- 0s: context, on motion; the tooltip opens far from its icon ------------
  const vo1 = d.say('n1', {wait: false});
  const push = d.push('.fields', {scale: 1.25, ms: 3000});
  await d.moveTo(1300, 520, {ms: 1600});
  await push;
  await d.click('#retention-help', {ms: 600, after: 400});
  const g0 = await gap(d);
  console.log('  tooltip offset before:', JSON.stringify(g0));
  if (!g0.open || Math.hypot(g0.dx, g0.dy) < 150) throw new Error('the voice says the tooltip opens far from its icon: ' + JSON.stringify(g0));
  d.beat('open');
  await vo1;

  const vo2 = d.say('n2', {wait: false});
  await d.label('#retention-tip', `opens ${g0.dx}px right, ${g0.dy}px down`, {tone: 'bad'});
  await d.sleep(1800);
  await d.label('#retention-help', 'should be: right beside this icon', {tone: 'warn'});
  await vo2;
  await d.clearLabels();

  // --- agnt, named; pick the tooltip ------------------------------------------------
  const vo3 = d.say('n3', {wait: false});
  // Pick at camera 1, with the whole form in view.
  await d.unfocus({ms: 500});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'top', holdMs: 3400, sfx: false});
  await vo3;
  const vo3b = d.say('n3b', {wait: false});
  await d.page.evaluate(() => { window.__devtool.indicator.togglePanel(true); window.__devtool.indicator.switchTab && window.__devtool.indicator.switchTab('compose'); });
  await d.sleep(350);
  await chromeClick(d.page.locator('.__devtool-compose-bar .__devtool-tool-btn', {hasText: 'Element'}), {after: 250});
  // Pick the tooltip box itself: aim at its top padding, above its title and
  // text (a click on the text picks the <p> inside it).
  const tb = await d.boxOf('#retention-tip');
  const pad = {x: tb.x + tb.width / 2 - 2, y: tb.y + 3, width: 4, height: 4};
  await d.moveTo(pad, {ms: 700});
  await d.sleep(350);
  await d.click(pad, {ms: 150, after: 350});
  const att = await d.page.evaluate(() => {
    const s = window.__devtool_indicator_internal && window.__devtool_indicator_internal.state;
    const a = s && s.attachments && s.attachments.filter((x) => x.type === 'element').pop();
    return a ? {selector: a.data.selector, breadcrumb: a.data.breadcrumb || '', ctx: a.data.context || null} : null;
  });
  console.log('  attachment:', JSON.stringify(att && {selector: att.selector, breadcrumb: att.breadcrumb}));
  if (!att || !/retention-tip/.test(att.selector)) throw new Error('the pick did not attach the tooltip: ' + JSON.stringify(att));
  if (!/section\.panel\(transform → containing block\)/.test(att.breadcrumb) || !/div#retention-tip\.tip$/.test(att.breadcrumb)) {
    throw new Error('the breadcrumb should end at the tooltip and mark the panel\'s transform: ' + att.breadcrumb);
  }
  const chip = d.page.locator('.__devtool-chip').last();
  await panelZoom(d, 1.6);
  await vo3b;

  // --- the breadcrumb on the chip ---------------------------------------------------
  d.beat('crumb');
  const vo4 = d.say('n4', {wait: false});
  await d.moveTo(chip, {ms: 500});
  await d.page.waitForFunction(() => {
    const c = document.getElementById('__devtool-root').shadowRoot.querySelector('.__devtool-preview-crumbs');
    return !!(c && c.textContent);
  }, undefined, {timeout: 5000});
  const crumb = await d.page.evaluate(() => {
    const root = document.getElementById('__devtool-root').shadowRoot;
    const c = root.querySelector('.__devtool-preview-crumbs');
    return c ? c.textContent : '';
  });
  if (crumb !== att.breadcrumb) throw new Error('the chip should show the breadcrumb: ' + JSON.stringify(crumb));
  // The popup's text is small on video: its marked parent again, read from it.
  await d.sleep(1500);
  const marked = crumb.split(' › ').find((s) => /containing block/.test(s));
  await d.badge(marked, 'from the breadcrumb on the chip · the parent that matters', {mode: 'stamp', at: 'top', holdMs: 6500, sfx: false});
  await vo4;

  // --- send it --------------------------------------------------------------------
  const vo4b = d.say('n4b', {wait: false});
  await d.click('#__devtool-message', {frame: 'chrome', ms: 400});
  for (const w of REPORT.split(/(?<= )/)) { await d.page.keyboard.insertText(w); await d.sleep(110); }
  await d.sleep(250);
  await chromeClick(d.page.locator('button', {hasText: 'Send'}), {after: 300});
  await panelZoom(d, 1, 300);
  await d.page.evaluate(() => window.__devtool.indicator.togglePanel(false));
  await d.hideCursor();
  await vo4b;
  await d.lane(LANE, {fit: 'scale'});
  let msg = null;
  for (let i = 0; i < 40 && !msg; i++) {
    msg = (await proxylog({types: ['panel_message'], limit: 5})).map((e) => e.data.message || '').find((m) => m.includes(REPORT));
    if (!msg) await d.sleep(200);
  }
  if (!msg) throw new Error('the message never reached the proxy log');
  console.log('  panel_message:\n' + msg);
  const lines = msg.split('\n');
  const at = lines.findIndex((l) => /^- Element: `/.test(l));
  const ctxLines = lines.slice(at, lines.findIndex((l, i) => i > at && !/^ {2}/.test(l)));
  const cbLine = ctxLines.find((l) => /^ {2}containing block: /.test(l)) || '';
  if (!/section\.panel `[^`]+` \(transform: matrix\(1, 0, 0, 1, 0, 0\)\) — a trap: not the viewport/.test(cbLine)) throw new Error('the message should name the panel transform as a trap: ' + cbLine);
  const anc = ctxLines.slice(ctxLines.findIndex((l) => /ancestors \(nearest first\)/.test(l)) + 1).filter((l) => /^ {4}\S/.test(l));
  if (!/^ {4}section\.panel .*CONTAINING BLOCK of this element/.test(anc[2] || '')) throw new Error('the voice says the panel is three levels up: ' + JSON.stringify(anc));
  const isLine = ctxLines.find((l) => /^ {2}is: /.test(l)) || '';
  if (!/position: fixed/.test(isLine)) throw new Error('the message should say the tooltip is fixed: ' + isLine);
  await show({t: 'call', s: 'read your message'}, {t: 'user', s: `"${REPORT}"`});
  await d.term('the message Claude receives · paths trimmed', {height: 700});
  let vo5 = null;
  for (const l of ctxLines.slice(0, 10)) {
    const s = l.replace(/^ {2}/, '').replace(/`ctx_[^`]*`: /g, '').replace(/ `[^`]*>[^`]*`/g, '').replace(/`/g, '').replace(/\s+\(/g, ' (').replace(/ {2,}/g, ' ');
    const tone = /containing block|CONTAINING BLOCK/.test(l) ? 'bad' : (/^- Element/.test(l) ? 'prompt' : 'mut');
    await d.termLine(s, {tone, keep: 14});
    if (!vo5) { d.beat('message'); vo5 = d.say('n5', {wait: false}); }
    await d.sleep(500);
  }
  await vo5;
  await d.say('n5b');

  // --- the cause, and the fix ----------------------------------------------------
  const vo6 = d.say('n6', {wait: false});
  await d.unterm();
  const ln = lineOf('styles.css', BAD.trim());
  if (!ln) throw new Error('the panel animation line is not in styles.css');
  await show({t: 'call', s: 'Grep styles.css  .panel · transform'}, {t: 'out', s: `styles.css:${ln}  animation: rise … both`},
    {t: 'note', s: 'holds translateY(0) forever: still a transform'});
  await vo6;
  const vo6b = d.say('n6b', {wait: false});
  edit('styles.css', BAD, GOOD);
  await show({t: 'call', s: `Edit styles.css:${ln}`}, {t: 'ok', s: '+ animation: rise … backwards'});
  await d.sleep(800);
  await reload();
  const ctx = await exec("JSON.stringify((function(){var c=__devtool.elementContext('#retention-tip');return {cb:c.containingBlock.selector,cause:c.containingBlock.cause,trap:c.containingBlock.trap}})())");
  console.log('  containing block after:', JSON.stringify(ctx));
  if (ctx.cb !== 'viewport' || ctx.trap) throw new Error('the voice says the containing block is the screen now: ' + JSON.stringify(ctx));
  await show({t: 'call', s: 'reload, check the tooltip'}, {t: 'ok', s: `containing block: ${ctx.cause}`});
  d.sfx('chime');
  await d.sleep(1200);

  // --- verify on the page ----------------------------------------------------------
  await d.lane(0, {ms: 500});
  await d.unhud();
  await d.focus('.fields', {scale: 1.25, ms: 600});
  await vo6b;
  const vo7 = d.say('n7', {wait: false});
  await d.click('#retention-help', {ms: 500, after: 400});
  const g1 = await gap(d);
  console.log('  tooltip offset after:', JSON.stringify(g1));
  if (!g1.open || Math.abs(g1.dx) > 1 || Math.abs(g1.dy) > 1) throw new Error('the voice says the tooltip sits beside its icon: ' + JSON.stringify(g1));
  await d.label('#retention-tip', 'beside its icon', {tone: 'good'});
  d.beat('fixed');
  await vo7;

  // --- the other direction: a row, and its children ---------------------------------
  await d.clearLabels();
  await d.cf().evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape'})));
  await d.unfocus({ms: 500});
  await toInvite(d, true);
  await d.sleep(900);
  const s1 = await spill(d);
  console.log('  invite link before:', JSON.stringify(s1));
  if (s1.pastCard < 60 || s1.top > 200) throw new Error('the voice says the link spills out of its card, on camera: ' + JSON.stringify(s1));
  d.beat('spill');
  const voC1 = d.say('c1', {wait: false});
  await d.label('#invite .link', `${s1.pastCard}px past its card`, {tone: 'bad'});
  await d.sleep(4200);
  await d.clearLabels();
  await d.page.evaluate(() => { window.__devtool.indicator.togglePanel(true); window.__devtool.indicator.switchTab && window.__devtool.indicator.switchTab('compose'); });
  await d.sleep(450);
  await chromeClick(d.page.locator('.__devtool-compose-bar .__devtool-tool-btn', {hasText: 'Element'}), {after: 250});
  const rb = await d.boxOf('#invite');
  const edge = {x: rb.x + rb.width * 0.6, y: rb.y + 6, width: 4, height: 4}; // the row's own padding, not a child
  await d.moveTo(edge, {ms: 600});
  await d.sleep(350);
  await d.click(edge, {ms: 120, after: 350});
  const att2 = await d.page.evaluate(() => {
    const a = window.__devtool_indicator_internal.state.attachments.filter((x) => x.type === 'element').pop();
    return a ? {selector: a.data.selector, children: a.data.context && a.data.context.children} : null;
  });
  console.log('  row attachment:', JSON.stringify(att2));
  if (!att2 || att2.selector !== '#invite') throw new Error('the pick did not attach the row: ' + JSON.stringify(att2));
  await voC1;

  const voC2 = d.say('c2', {wait: false});
  await d.click('#__devtool-message', {frame: 'chrome', ms: 300, after: 100});
  for (const w of REPORT2.split(/(?<= )/)) { await d.page.keyboard.insertText(w); await d.sleep(90); }
  await chromeClick(d.page.locator('button', {hasText: 'Send'}), {after: 250});
  await d.page.evaluate(() => window.__devtool.indicator.togglePanel(false));
  await d.hideCursor();
  log.length = 0;
  await d.lane(LANE, {fit: 'scale'});
  let msg2 = null;
  for (let i = 0; i < 40 && !msg2; i++) {
    msg2 = (await proxylog({types: ['panel_message'], limit: 5})).map((e) => e.data.message || '').find((m) => m.includes(REPORT2));
    if (!msg2) await d.sleep(200);
  }
  if (!msg2) throw new Error('the second message never reached the proxy log');
  console.log('  panel_message 2:\n' + msg2);
  const l2 = msg2.split('\n');
  const el2 = l2.find((l) => /^- Element: `/.test(l)) || '';
  const is2 = l2.find((l) => /^ {2}is: /.test(l)) || '';
  const k = l2.findIndex((l) => /^ {2}children: 3:$/.test(l));
  if (k < 0 || !/`#invite`/.test(el2)) throw new Error('the message should list the row\'s 3 children');
  const kids = l2.slice(k + 1, k + 4);
  const flagged = kids.filter((l) => /⚠/.test(l));
  if (!kids.every((l) => /^ {4}\S+ \d+×\d+ /.test(l))) throw new Error('the voice says each child has its size: ' + JSON.stringify(kids));
  if (flagged.length !== 1 || !/^ {4}code\.link .*⚠ overflows right$/.test(flagged[0])) throw new Error('the voice says one child, the link, is flagged as overflowing right: ' + JSON.stringify(kids));
  await show({t: 'call', s: 'read your message'}, {t: 'user', s: `"${REPORT2}"`});
  await d.term('from the message · the row and its children', {height: 560});
  const say2 = (l) => l.replace(/^ {2}/, '').replace(/`ctx_[^`]*`: /g, '').replace(/`/g, '');
  for (const l of [el2, is2, l2[k], ...kids.filter((x) => x !== flagged[0])]) { await d.termLine(say2(l), {tone: /^- Element/.test(l) ? 'prompt' : 'mut', keep: 14}); await d.sleep(140); }
  await voC2;
  await d.termLine(say2(flagged[0]), {tone: 'bad', keep: 14});
  d.beat('flag');
  await d.say('c3');

  const voC4 = d.say('c4', {wait: false});
  await d.unterm();
  const ln2 = lineOf('styles.css', LINK);
  edit('styles.css', LINK, LINK_FIX);
  await show({t: 'call', s: `Edit styles.css:${ln2}  .link`}, {t: 'ok', s: '+ min-width: 0 · ellipsis'});
  await reload();
  await toInvite(d, false);
  const kids2 = await exec("JSON.stringify(__devtool.elementContext('#invite').children.items.map(function(c){return {label:c.label,width:c.size.width,overflows:c.overflows||null}}))");
  const s2 = await spill(d);
  console.log('  after the fix:', JSON.stringify({children: kids2, ...s2}));
  if (kids2.length !== 3 || kids2.some((c) => c.overflows) || s2.pastRow > 0) throw new Error('the voice says the row fits its card: ' + JSON.stringify({kids2, s2}));
  await d.lane(0, {ms: 450});
  await d.unhud();
  await d.label('#invite .link', 'fits its card', {tone: 'good'});
  d.sfx('chime');
  await voC4;
  await d.sleep(500);

  const vo8 = d.say('n8a', {wait: false, breathMs: 0});
  await d.clearLabels();
  await d.focus('#invite', {scale: 1.2, ms: 2600, wait: false});
  await vo8;
  d.mark('tagline');
  await d.sleep(600);
}
