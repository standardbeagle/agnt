// "Design one. Change them all." Redesign, on a synthetic music venue's
// listings page, with the real AI path end to end:
//  - setup() starts the real `agnt run claude` in a PTY in the project
//    directory (the scripted stand-in bin/claude is the coding tool) and
//    re-creates the demo proxy under that session, so what the board sends is
//    typed into its terminal (session.mjs);
//  - one card is picked in Inspect and opened with Design > Redesign this
//    element: agnt's board takes its place on the page;
//  - on the board, by hand: the picture is dragged to the top and enlarged, the
//    band name gets the poster typeface (a page token) and a size, the card
//    takes its own paper stock (the --stock token) and square corners;
//  - Send to AI opens the Before/After review; the take throws unless it lists
//    those edits, and unless the message Claude receives holds each of them;
//  - the stand-in edits gig-card.js and styles.css from the message and reloads
//    the page through the proxy; the take measures EVERY card on the reloaded
//    page against what was set on the board, with no board left on it;
//  - then a ticket is bought on another card, and its live count must drop.
// Every lane line is the stand-in's real input or its real edit.
import fs from 'node:fs';
import path from 'node:path';
import {startSession, aiLog, until, PROJECT, RELOAD_GATE} from '../session.mjs';

const CARD = '#moth-parade';
const sayOver = (d, id, o = {}) => { const p = d.say(id, {wait: false, ...o}); p.catch(() => {}); return p; };
const bug = (d) => d.page.locator('[aria-label="Toggle agnt developer panel"]');
const panelOpen = (d) => d.page.evaluate(() => {
  const r = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document;
  const p = r.querySelector('#__devtool-panel');
  if (!p) return false;
  const b = p.getBoundingClientRect(), cs = getComputedStyle(p);
  return b.width > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0';
});
const togglePanel = async (d, open, o = {}) => {
  for (let i = 0; i < 3 && (await panelOpen(d)) !== open; i++) await d.click(bug(d), {ms: 500, after: 450, sfx: i === 0 && o.sfx !== false});
  if ((await panelOpen(d)) !== open) throw new Error(`agnt's panel did not ${open ? 'open' : 'close'}`);
};
const at = (x, y) => ({x, y, width: 1, height: 1});

// What each card on the page looks like now, from the browser.
const cards = (d) => d.cf().evaluate(() => [...document.querySelectorAll('#listings > .gig')].map((el) => {
  const css = (s) => getComputedStyle(s ? el.querySelector(s) : el);
  const art = el.querySelector('.gig-art').getBoundingClientRect(), pad = parseFloat(css().paddingLeft);
  const swatch = document.createElement('i');
  swatch.style.color = css().getPropertyValue('--stock');
  document.body.append(swatch);
  const stock = getComputedStyle(swatch).color;
  swatch.remove();
  return {id: el.id, order: [...el.children].map((c) => c.className), background: css().backgroundColor, stock,
    radius: css().borderTopLeftRadius, font: css('.gig-band').fontFamily, size: css('.gig-band').fontSize,
    art: [Math.round(art.width), Math.round(art.height)], inner: Math.round(el.getBoundingClientRect().width - 2 * pad)};
}));

export async function setup(d) {
  await fetch(`http://127.0.0.1:${d.env.UPSTREAM_PORT}/api/reset`, {method: 'POST'});
  const st = await startSession(d.env);
  await d.goto(d.env.PROXY_URL);
  await d.cf().waitForFunction(() => window.__devtool && window.__devtool_core && window.__devtool_core.isConnected(), undefined, {timeout: 15000});
  await d.page.waitForFunction(() => window.__devtool_core && window.__devtool_core.isConnected(), undefined, {timeout: 15000});
  await d.cf().waitForSelector('#listings > .gig', {timeout: 10000});
  await d.cf().evaluate(() => { try { localStorage.removeItem('__devtool_style_editor_pos'); } catch (e) { /* none */ } });
  const before = await cards(d);
  if (before.length !== 6 || before.some((c) => c.background !== 'rgb(255, 255, 255)' || c.size !== '15px' || c.order[0] !== 'gig-date')) {
    throw new Error('unexpected starting page: ' + JSON.stringify(before));
  }
  await d.sleep(1000);
  await d.moveTo(1180, 860, {ms: 0});
  return st;
}

export default async function run(d) {
  const st = d.prep;
  try { await film(d); } finally { st.stop(); }
}

async function film(d) {
  const cf = d.cf();
  const spot = cf.locator('#__devtool-board-spot'), board = cf.locator('[data-agnt-board]');
  const props = board.locator('.insp');
  const doc = () => cf.evaluate(() => { const b = window.__devtool_board; return b && b.current() ? JSON.parse(JSON.stringify(b.current().root)) : null; });
  const nodeOf = (root, tag) => root.children.find((c) => (tag === 'img' ? c.kind === 'image' : c.tag === tag));
  const group = async (name) => {
    const g = props.locator('details', {has: cf.locator(`xpath=./summary[normalize-space()="${name}"]`)}).last();
    const sum = props.locator('summary', {hasText: new RegExp(`^${name}$`)});
    await sum.scrollIntoViewIfNeeded();
    if (!(await g.evaluate((e) => e.open))) await d.click(sum, {ms: 450, after: 300});
  };
  // Drag one of the board's sliders with the visible cursor; returns its value.
  const slide = async (prop, to, ms) => {
    const s = props.locator(`input[aria-label="Adjust ${prop}"]`), z = d.uiZoom * d.cam.s;
    await s.scrollIntoViewIfNeeded();
    await d.sleep(150);
    const b = await d.boxOf(s);
    const v = await s.evaluate((e) => ({now: +e.value, min: +e.min, max: +e.max}));
    const thumb = 16 * z, x = (q) => b.x + thumb / 2 + (b.width - thumb) * (q - v.min) / (v.max - v.min), y = b.y + b.height / 2;
    await d.moveTo(x(v.now), y, {ms: 500});
    await d.sleep(120);
    await d.page.mouse.down();
    for (let i = 1; i <= 6; i++) await d.moveTo(x(v.now + (to - v.now) * i / 6), y, {ms: ms / 6});
    await d.sleep(150);
    await d.page.mouse.up();
    await d.sleep(350);
    return props.locator(`input[aria-label="${prop}"]`).inputValue();
  };

  // ── The page the AI built.
  const vo2 = sayOver(d, 'n2');
  await d.push('.wordmark', {scale: 1.025, ms: 5200});
  await vo2;
  const vo3 = sayOver(d, 'n3');
  await d.label(CARD, 'band, date, price: all one weight', {tone: 'bad', side: 'bottom'});
  await vo3;
  await d.clearLabels();
  await d.unfocus({ms: 500});

  // ── agnt, Inspect, one card, Redesign.
  const vo4 = sayOver(d, 'n4');
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 2600, sfx: false});
  await d.sleep(1200);
  await togglePanel(d, true);
  await d.click(d.page.locator('.__devtool-compose-bar .__devtool-inspect-btn'), {ms: 500, after: 350});
  await togglePanel(d, false, {sfx: false});
  const c0 = await d.boxOf(CARD);
  await d.click(at(c0.x + c0.width * 0.8, c0.y + 12 * d.uiZoom), {ms: 700, after: 600});
  const sel = await cf.evaluate(() => window.__devtool_style_editor.getState());
  if (sel.selector !== CARD) throw new Error('Inspect did not select the card: ' + JSON.stringify(sel));
  await d.click(cf.locator('#__devtool-style-design-menu-btn'), {ms: 600, after: 450});
  await d.click(cf.locator('#__devtool-style-redesign-btn'), {ms: 450, after: 200});
  await spot.locator('article img').waitFor({timeout: 15000});
  await vo4;
  d.beat('board');
  const vo5 = sayOver(d, 'n5');
  await d.label(spot, 'a copy, in the card’s own place', {tone: 'info', side: 'bottom', outline: false});
  await vo5;
  await d.clearLabels();

  // ── The picture: to the top, then as wide as the card.
  const vo6 = sayOver(d, 'n6');
  await d.focus(spot, {scale: 1.45, ms: 700});
  const img = spot.locator('article img').first();
  const i0 = await d.boxOf(img), a0 = await d.boxOf(spot.locator('article').first());
  await d.moveTo(i0.x + i0.width / 2, i0.y + i0.height / 2, {ms: 500});
  await d.page.mouse.down();
  const top = {x: a0.x + a0.width * 0.5, y: a0.y + 16};
  for (let i = 1; i <= 5; i++) {
    await d.moveTo(i0.x + i0.width / 2 + (top.x - i0.x - i0.width / 2) * i / 5, i0.y + i0.height / 2 + (top.y - i0.y - i0.height / 2) * i / 5, {ms: 130});
  }
  await d.sleep(200);
  await d.page.mouse.up();
  d.sfx('pop');
  await d.sleep(400);
  if ((await doc()).children[0].kind !== 'image') throw new Error('the picture did not move to the top');
  await d.click(img, {ms: 350, after: 450});
  await d.frame([props, spot], {pad: 14, ms: 600});
  await group('Size');
  const width = props.locator('input[aria-label="width"]');
  await d.click(width, {ms: 450, after: 100});
  await d.page.keyboard.press('Control+A');
  await d.page.keyboard.type('100%', {delay: 90});
  await d.page.keyboard.press('Enter');
  await d.sleep(350);
  const H = await slide('height', 104, 900);
  await vo6;

  // ── The band name: the poster typeface, then poster size.
  const vo7 = sayOver(d, 'n7');
  await d.click(spot.locator('article h3').first(), {ms: 500, after: 450});
  await group('Typography');
  await d.click(props.locator('[data-font-button]').first(), {ms: 400, after: 500});
  await d.click(props.locator('[data-font-option="--font-poster"]'), {ms: 450, after: 450});
  await d.click(props.locator('[data-board-back]'), {ms: 400, after: 350});
  const S = await slide('font-size', 46, 900);
  await vo7;

  // ── The paper: this card's own stock, by its token.
  const vo8 = sayOver(d, 'n8');
  const a1 = await d.boxOf(spot.locator('article').first());
  await d.click(at(a1.x + 9 * d.cam.s, a1.y + a1.height * 0.75), {ms: 500, after: 450});
  await group('Colour');
  const token = props.locator('[data-token-for="background-color"]');
  await token.scrollIntoViewIfNeeded();
  await d.moveTo(token, {ms: 600});
  await d.sleep(250);
  d.sfx('click');
  await token.selectOption('var(--stock)');
  await d.sleep(350);
  await d.label(props.locator('input[aria-label="background-color"]'), 'the token, not a hex', {tone: 'good', side: 'bottom'});
  await vo8;
  await d.clearLabels();

  // ── Square corners.
  const vo9 = sayOver(d, 'n9');
  await group('Borders');
  const R = await slide('border-radius', 0, 700);
  await vo9;

  const want = {H: `${H}px`, S: `${S}px`, R: `${R}px`};
  const root = await doc();
  const got = {bg: root.style.backgroundColor, radius: root.style.borderRadius, img: nodeOf(root, 'img').style, h3: nodeOf(root, 'h3').style};
  if (got.bg !== 'var(--stock)' || got.radius !== want.R || got.img.width !== '100%' || got.img.height !== want.H ||
      got.h3.fontSize !== want.S || got.h3.fontFamily !== 'var(--font-poster)' || want.R !== '0px') {
    throw new Error('the board does not hold the edits: ' + JSON.stringify({want, got}));
  }
  console.log('  designed', JSON.stringify(want));

  // ── Before and after, then send.
  await d.unfocus({ms: 500});
  await d.click(cf.locator('button:visible', {hasText: 'Send to AI'}).first(), {ms: 600, after: 200});
  await board.locator('.review .drawing').nth(1).waitFor({timeout: 15000});
  d.beat('review');
  const vo10 = sayOver(d, 'n10');
  const review = board.locator('.review');
  await d.sleep(500);
  const text = await review.innerText();
  for (const part of ['5 changed elements', 'var(--stock)', `→ ${want.S}`, `→ ${want.H}`, '120px → 100%', 'Moved from 4th to 1st']) {
    if (!text.includes(part)) throw new Error(`the review does not list "${part}": ` + text);
  }
  await d.focus(review, {scale: 1.2, ms: 900});
  await d.moveTo(review.locator('text=/^image/').first(), {ms: 700, at: [0.3, 0.5]});
  await vo10;
  const vo10b = sayOver(d, 'n10b');
  await d.click(review.locator('footer button', {hasText: 'Send to AI'}), {ms: 600, after: 300});
  d.sfx('whoosh');
  const sent = await until('the redesign reaching Claude', () => aiLog().find((e) => e.msg && e.msg.startsWith('from agnt browser: Redesign ')), 15000);
  const line = (cls) => sent.msg.split('\n').find((l) => l.startsWith('- s') && l.includes(`classes ["${cls}"]`)) || '';
  const need = [['gig', '→ "var(--stock)"'], ['gig', 'Use the token. Do not write the value.'], ['gig', `border-radius "12px" → "${want.R}"`],
    ['gig-art', 'moved s1[3] → s1[0]'], ['gig-art', 'width "120px" → "100%"'], ['gig-art', `→ "${want.H}"`],
    ['gig-band', '→ "var(--font-poster)"'], ['gig-band', `→ "${want.S}"`]];
  for (const [cls, part] of need) if (!line(cls).includes(part)) throw new Error(`the message lacks ${part} for .${cls}:\n${sent.msg}`);
  await d.unfocus({ms: 400});
  await until('the panel opening with the message', () => panelOpen(d), 5000);
  await d.sleep(500);
  await togglePanel(d, false, {sfx: false});
  // Put Properties away. The board stays up until the page really changes.
  await d.click(board.locator('button[aria-label="Close Properties"]'), {ms: 450, after: 300, sfx: false});
  await d.hideCursor();
  await vo10b;

  // ── Claude's side: what arrived, what it changed.
  await until('the edits in the source', () => { const l = aiLog(); const e = l.find((x) => x.error); if (e) throw new Error('Claude: ' + e.error); return l.find((x) => x.done); }, 20000);
  if (aiLog().some((e) => e.reloaded)) throw new Error('Claude reloaded the page too early');
  const edits = aiLog().filter((e) => e.edited);
  d.beat('received');
  const vo11 = sayOver(d, 'n11');
  const log = [];
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {pos: 'lane', maxLines: 15, title: 'Claude · via agnt run'}); };
  await d.lane(720, {ms: 500, fit: 'scale'});
  const bit = (cls, re) => { const m = re.exec(line(cls)); if (!m) throw new Error(`no ${re} in ${line(cls)}`); return m[0]; };
  await show({t: 'user', s: sent.msg.split('\n')[0].split(' (')[0]},
    {t: 'out', s: '.gig-band ' + bit('gig-band', /font-size/) + ' ' + bit('gig-band', /"15px"/) + ' → ' + bit('gig-band', new RegExp(`"${want.S}"`))});
  await d.sleep(1500);
  await show({t: 'out', s: bit('gig', /background-color/) + ' → ' + bit('gig', /"var\(--stock\)"/)},
    {t: 'hot', s: bit('gig', /Use the token\. Do not write the value\./)});
  await d.sleep(2000);
  const order = edits.find((e) => e.edited === 'gig-card.js');
  await show({t: 'call', s: 'Edit gig-card.js'}, {t: 'ok', s: '  ' + order.after.slice(0, 3).join(', ')});
  await d.sleep(900);
  for (const e of edits.filter((x) => x.rule)) {
    await show({t: 'call', s: `Edit styles.css  ${e.rule}`}, ...e.changes.map((c) => ({t: 'ok', s: `  ${c.prop}: ${c.to}`})));
    await d.sleep(700);
  }
  await vo11;

  // ── Reload: from the source alone.
  await cf.evaluate(() => { window.__preReload = true; });
  fs.writeFileSync(RELOAD_GATE, 'reload');
  await until('the reload', () => aiLog().find((e) => e.reloaded), 10000);
  await show({t: 'call', s: 'reload the page'});
  await d.cf().waitForFunction(() => !window.__preReload && window.__devtool_core && window.__devtool_core.isConnected() &&
    document.querySelectorAll('#listings > .gig').length === 6 && [...document.images].every((i) => i.complete), undefined, {timeout: 15000});
  fs.writeFileSync(RELOAD_GATE, 'reload reply');
  await until('the reply', () => aiLog().find((e) => e.replied), 5000);
  d.beat('reloaded');
  d.sfx('chime');
  const vo12 = sayOver(d, 'n12');
  await d.sleep(700);
  await d.unhud();
  await d.lane(0, {ms: 600});
  const after = await cards(d);
  const papers = new Set();
  for (const c of after) {
    papers.add(c.background);
    const ok = c.order.join() === 'gig-art,gig-date,gig-band,gig-note,gig-foot' && c.background === c.stock && c.radius === want.R &&
      /^"?Passion One/.test(c.font) && c.size === want.S && c.art[1] === Number(H) && Math.abs(c.art[0] - c.inner) <= 1;
    if (!ok) throw new Error('a card does not match the design: ' + JSON.stringify(c));
  }
  if (after.length !== 6 || papers.size !== 6) throw new Error('expected six cards on six papers: ' + JSON.stringify(after));
  if (await d.cf().evaluate(() => !!document.querySelector('#__devtool-board-spot, [data-agnt-board], #__devtool_overrides, #listings .gig *[style]'))) throw new Error('the reloaded page still carries a preview');
  const css = fs.readFileSync(path.join(PROJECT, 'styles.css'), 'utf8');
  if (!/background-color: var\(--stock\);/.test(css) || /!important|data-devtool/.test(css)) throw new Error('styles.css does not hold the token');
  console.log('  verified', JSON.stringify(after.map((c) => [c.id, c.background, c.size, c.art.join('x')])));
  d.beat('six');
  await d.push('.wordmark', {scale: 1.025, ms: 4000});
  await vo12;
  await d.say('n12b');

  // ── The real page still works: buy a ticket.
  const vo13 = sayOver(d, 'n13');
  const price = () => d.cf().locator('#slow-ferry .gig-price').innerText();
  const p0 = await price();
  await d.sleep(1500);
  await d.click('#slow-ferry .gig-buy', {ms: 700, after: 200});
  await until('the ferry count dropping', async () => (await price()) === '£12, 5 left', 5000);
  if (p0 !== '£12, 6 left') throw new Error('unexpected count before buying: ' + p0);
  const basket = await d.cf().locator('#basket').innerText();
  if (basket !== '1 × Slow Ferry') throw new Error('the basket says ' + basket);
  await d.label('#basket', 'ticket bought', {tone: 'good', side: 'bottom'});
  console.log('  bought', p0, '→', await price(), '·', basket);
  await vo13;

  // ── Tagline over a slow push.
  await d.clearLabels();
  await d.hideCursor();
  await d.unfocus({ms: 500});
  const vo14 = sayOver(d, 'n14a', {breathMs: 0});
  await d.push('.wordmark', {scale: 1.025, ms: 2600});
  await vo14;
  d.mark('tagline');
  await d.sleep(700);
}
