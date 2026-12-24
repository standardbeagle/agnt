// "Design one. Change them all." Redesign, on a synthetic music venue's
// listings page, with the real AI path end to end:
//  - the film starts on the venue's Posters page, and its own Listings link leads
//    to the listings page the AI built;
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
import {SEED} from '../upstream.mjs';

const CARD = '#moth-parade';
// Start line `id` and carry on. `at(s)` waits until s seconds into the line,
// so a move lands on its words; `done` is the end of the line.
const speak = (d, id, o = {}) => {
  const t0 = d.now(), done = d.say(id, {wait: false, breathMs: 220, ...o});
  done.catch(() => {});
  return {done, at: (s) => d.sleep(Math.max(0, t0 + s * 1000 - d.now()))};
};
const bug = (d) => d.page.locator('[aria-label="Toggle agnt developer panel"]');
const panelOpen = (d) => d.page.evaluate(() => {
  const r = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document;
  const p = r.querySelector('#__devtool-panel');
  if (!p) return false;
  const b = p.getBoundingClientRect(), cs = getComputedStyle(p);
  return b.width > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0';
});
const togglePanel = async (d, open, o = {}) => {
  if ((await panelOpen(d)) === open) return;
  await d.click(bug(d), {ms: 450, after: 100, sfx: o.sfx !== false});
  await until(`agnt's panel ${open ? 'opening' : 'closing'}`, async () => (await panelOpen(d)) === open, 4000, 50);
};
const homeButton = async (d, {x, y}, minX = 0) => {
  if (!(await d.page.evaluate((h) => window.__devtool_indicator.setHome(...h), [x, y, minX]))) throw new Error('agnt\'s button did not move');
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
  await d.goto(new URL('posters.html', d.env.PROXY_URL).href);
  await d.cf().waitForFunction(() => window.__devtool && window.__devtool_core && window.__devtool_core.isConnected(), undefined, {timeout: 15000});
  await d.page.waitForFunction(() => window.__devtool_core && window.__devtool_core.isConnected(), undefined, {timeout: 15000});
  await d.cf().waitForSelector('#posters > .poster:nth-child(6)', {timeout: 10000});
  await d.cf().evaluate(() => { try { localStorage.removeItem('__devtool_style_editor_pos'); } catch (e) { /* none */ } });
  await d.sleep(1000);
  // agnt's button starts at the lower left, where the board's Properties will
  // be: drag it to the lower right, as anyone would, before the film starts.
  const b0 = await d.boxOf(bug(d)), y = b0.y + b0.height / 2;
  await d.moveTo(b0.x + b0.width / 2, y, {ms: 100});
  await d.page.mouse.down();
  // The recording zooms agnt's own UI, so the button travels uiZoom px for each
  // px the pointer does.
  const x0 = b0.x + b0.width / 2;
  await d.moveTo(x0 + (d.viewport.width - 70 - x0) / d.uiZoom, y, {ms: 500});
  await d.page.mouse.up();
  const home = await d.page.evaluate(() => ({...window.__devtool_indicator.state.position}));
  const b1 = await d.boxOf(bug(d));
  if (home.x < 1100 || b1.x + b1.width > d.viewport.width) throw new Error('the button is not at the lower right: ' + JSON.stringify(b1));
  await d.sleep(300);
  // The Posters page fills the lower right, so the button waits under the
  // navigation there and goes to its dragged place with the Listings page.
  await homeButton(d, {x: 20, y: home.y});
  await d.sleep(1200);
  await d.moveTo(1500, 700, {ms: 0});
  st.home = home;
  return st;
}

export default async function run(d) {
  const st = d.prep;
  try { await film(d); } finally { st.stop(); }
}

async function film(d) {
  let cf = d.cf();
  let spot, board, props;
  const doc = () => cf.evaluate(() => { const b = window.__devtool_board; return b && b.current() ? JSON.parse(JSON.stringify(b.current().root)) : null; });
  const nodeOf = (root, tag) => root.children.find((c) => (tag === 'img' ? c.kind === 'image' : c.tag === tag));
  const group = async (name) => {
    const g = props.locator('details', {has: cf.locator(`xpath=./summary[normalize-space()="${name}"]`)}).last();
    const sum = props.locator('summary', {hasText: new RegExp(`^${name}$`)});
    await sum.evaluate((e) => e.scrollIntoView({block: 'center'}));
    if (!(await g.evaluate((e) => e.open))) await d.click(sum, {ms: 450, after: 300});
  };
  // Press at one point, carry to another with the visible cursor, let go.
  const dragTo = async (from, to, ms) => {
    await d.moveTo(from.x, from.y, {ms: 350});
    await d.page.mouse.down();
    for (let i = 1; i <= 6; i++) await d.moveTo(from.x + (to.x - from.x) * i / 6, from.y + (to.y - from.y) * i / 6, {ms: ms / 6});
    await d.sleep(150);
    await d.page.mouse.up();
    await d.sleep(200);
  };
  // Drag one of the board's sliders with the visible cursor; returns its value.
  const slide = async (prop, to, ms) => {
    const s = props.locator(`input[aria-label="Adjust ${prop}"]`), z = d.uiZoom * d.cam.s;
    await s.evaluate((e) => e.scrollIntoView({block: 'center'}));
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

  // ── The posters, and the page the AI built.
  d.push('.wordmark', {scale: 1.025, ms: 3600});
  await d.sleep(500);
  const n2 = speak(d, 'n2');
  await n2.at(3.7);
  for (let i = 0; i < 40; i++) { await d.page.mouse.wheel(0, 11); await d.sleep(22); }
  await n2.done;
  const n2b = speak(d, 'n2b');
  await d.unfocus({ms: 500});
  await d.click('nav a[href="./"]', {ms: 700, after: 100});
  cf = d.cf();
  await until('the listings page', () => d.cf().evaluate(() => document.querySelectorAll('#listings > .gig').length === 6 &&
    !!(window.__devtool_core && window.__devtool_core.isConnected())).catch(() => false), 10000, 50);
  cf = d.cf();
  await homeButton(d, d.prep.home);
  spot = cf.locator('#__devtool-board-spot');
  board = cf.locator('[data-agnt-board]');
  props = board.locator('.insp');
  const before = await cards(d);
  if (before.length !== 6 || before.some((c) => c.background !== 'rgb(255, 255, 255)' || c.size !== '15px' || c.order[0] !== 'gig-date')) {
    throw new Error('unexpected starting page: ' + JSON.stringify(before));
  }
  // "It all lines up": along the first row, then the second.
  await n2b.at(3.6);
  const cb = [];
  for (const c of before) cb.push(await d.boxOf('#' + c.id));
  await d.moveTo(cb[0].x + cb[0].width * 0.6, cb[0].y + 40, {ms: 500});
  await d.moveTo(cb[2].x + cb[2].width * 0.6, cb[2].y + 40, {ms: 900});
  await n2b.at(6.6);
  await d.label(CARD, 'band, date, price: all one weight', {tone: 'bad', side: 'bottom'});
  await n2b.done;
  await d.clearLabels();

  // The card in your head, and the words for it.
  const n3 = speak(d, 'n3');
  await n3.at(1.5);
  await d.moveTo(cb[1].x + cb[1].width * 0.62, cb[1].y + cb[1].height * 0.3, {ms: 600});
  await d.label(CARD, '', {spot: true});
  d.push('.wordmark', {scale: 1.03, ms: 4700});
  await n3.at(6.9);
  await d.label(CARD, '“Make it pop”', {tone: 'bad', side: 'bottom', spot: true, only: true});
  await n3.done;
  await d.clearLabels();
  await d.unfocus({ms: 500});

  // ── agnt, Inspect, one card, Redesign.
  const n4 = speak(d, 'n4');
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 4300, sfx: false});
  await n4.at(4.7);
  await togglePanel(d, true);
  await d.click(d.page.locator('.__devtool-compose-bar .__devtool-inspect-btn'), {ms: 450, after: 200});
  await togglePanel(d, false, {sfx: false});
  await d.moveTo(cb[1].x + cb[1].width * 0.6, cb[1].y + cb[1].height * 0.4, {ms: 500});
  await n4.done;
  const n4b = speak(d, 'n4b');
  const c0 = await d.boxOf(CARD);
  await d.click({x: c0.x + c0.width * 0.8, y: c0.y + 12 * d.uiZoom, width: 1, height: 1}, {ms: 500, after: 400});
  const sel = await cf.evaluate(() => window.__devtool_style_editor.getState());
  if (sel.selector !== CARD) throw new Error('Inspect did not select the card: ' + JSON.stringify(sel));
  await d.click(cf.locator('#__devtool-style-design-menu-btn'), {ms: 500, after: 350});
  await d.click(cf.locator('#__devtool-style-redesign-btn'), {ms: 400, after: 200});
  await spot.locator('article img').waitFor({timeout: 15000});
  await n4b.done;
  d.beat('board');
  const n5 = speak(d, 'n5');
  await d.label(spot, 'a copy, in the card’s own place', {tone: 'info', side: 'bottom', outline: false});
  await n5.at(1.9);
  await d.clearLabels();
  const s1 = await d.boxOf(spot);
  await d.moveTo(s1.x + s1.width * 0.5, s1.y + s1.height * 0.4, {ms: 400});
  await n5.at(2.7);
  for (const f of ['gig-card.js', 'styles.css']) {
    if (!fs.readFileSync(path.join(PROJECT, f)).equals(fs.readFileSync(path.join(SEED, f)))) throw new Error(`${f} changed before anything was sent`);
  }
  await d.label(spot, 'gig-card.js and styles.css: untouched', {tone: 'good', side: 'bottom', outline: false});
  await n5.done;
  await d.clearLabels();

  // ── The picture: to the top, then as wide as the card. Properties is moved
  // beside the card by its header first, so the two fill the picture together.
  const n6 = speak(d, 'n6');
  const img = spot.locator('article img').first();
  await d.click(img, {ms: 500, after: 250});
  const head = board.locator('.fp[aria-label="Properties"] .ph'), h0 = await d.boxOf(head), s0 = await d.boxOf(spot);
  await dragTo(at(h0.x + h0.width * 0.4, h0.y + h0.height / 2), {x: s0.x - 12 - h0.width * 0.6, y: h0.y + h0.height / 2}, 700);
  const p0 = await d.boxOf(board.locator('.fp[aria-label="Properties"]'));
  if (p0.x + p0.width > s0.x || p0.x + p0.width < s0.x - 30) throw new Error('Properties did not land beside the card: ' + JSON.stringify({p0, s0}));
  const wide = s0.x + s0.width - p0.x + 8, z = 1920 / wide;
  await d.focus({x: p0.x, y: 0, width: wide, height: 980 / z}, {scale: z, ms: 700});
  const i0 = await d.boxOf(img), a0 = await d.boxOf(spot.locator('article').first());
  await n6.at(4.1);
  for (const c of ['p >> nth=0', 'h3', 'p >> nth=1']) {
    const b = await d.boxOf(spot.locator('article').first().locator(c));
    await d.moveTo(b.x + 150 * d.cam.s, b.y + b.height / 2, {ms: 260});
  }
  await d.moveTo(i0.x + i0.width / 2, i0.y + i0.height / 2, {ms: 350});
  await n6.done;
  const n6b = speak(d, 'n6b');
  await dragTo(at(i0.x + i0.width / 2, i0.y + i0.height / 2), {x: a0.x + a0.width * 0.5, y: a0.y + 16 * d.cam.s}, 1000);
  d.sfx('pop');
  await d.sleep(300);
  if ((await doc()).children[0].kind !== 'image') throw new Error('the picture did not move to the top');
  await group('Size');
  await n6b.done;
  const n6c = speak(d, 'n6c');
  const width = props.locator('input[aria-label="width"]');
  await d.click(width, {ms: 450, after: 100});
  await d.page.keyboard.press('Control+A');
  await d.page.keyboard.type('100%', {delay: 90});
  await d.page.keyboard.press('Enter');
  await d.sleep(350);
  const H = await slide('height', 104, 500);
  await n6c.done;

  // ── The band name: the poster typeface, then poster size.
  const n7 = speak(d, 'n7');
  await d.click(spot.locator('article h3').first(), {ms: 500, after: 300});
  await n7.at(3.0);
  const dt = await d.boxOf(spot.locator('article p').first()), hb = await d.boxOf(spot.locator('article h3').first());
  await d.moveTo(hb.x + 95 * d.cam.s, hb.y + hb.height * 0.7, {ms: 400});
  await d.moveTo(dt.x + 95 * d.cam.s, dt.y + dt.height * 0.7, {ms: 500});
  await n7.at(4.6);
  await group('Typography');
  await d.click(props.locator('[data-font-button]').first(), {ms: 400, after: 350});
  await d.click(props.locator('[data-font-option="--font-poster"]'), {ms: 450, after: 300});
  await d.click(props.locator('[data-board-back]'), {ms: 400, after: 200});
  const S = await slide('font-size', 46, 900);
  await n7.done;

  // ── The paper: this card's own stock, by its token.
  const n8 = speak(d, 'n8');
  const a1 = await d.boxOf(spot.locator('article').first());
  await d.click(at(a1.x + 9 * d.cam.s, a1.y + a1.height * 0.75), {ms: 500, after: 450});
  await group('Colour');
  const token = props.locator('[data-token-for="background-color"]');
  await token.evaluate((e) => e.scrollIntoView({block: 'center'}));
  await d.moveTo(props.locator('input[aria-label="background-color"]'), {ms: 600});
  await n8.at(3.0);
  await d.moveTo(token, {ms: 500});
  const paper = await token.locator('option[value="var(--stock)"]').count();
  if (paper !== 1) throw new Error('the board does not offer the --stock token');
  await d.label(token, '--stock: the paper for this gig', {tone: 'info', side: 'bottom'});
  await n8.at(5.0);
  await d.clearLabels();
  d.sfx('click');
  await token.selectOption('var(--stock)');
  await n8.at(6.5);
  await d.label(props.locator('input[aria-label="background-color"]'), 'the token, not a hex', {tone: 'good', side: 'bottom'});
  await n8.done;
  await d.clearLabels();

  // ── Square corners.
  const n9 = speak(d, 'n9');
  await group('Borders');
  const R = await slide('border-radius', 0, 700);
  const a2 = await d.boxOf(spot.locator('article').first());
  await d.moveTo(a2.x + a2.width - 6 * d.cam.s, a2.y + 8 * d.cam.s, {ms: 700});
  await n9.done;

  const want = {H: `${H}px`, S: `${S}px`, R: `${R}px`};
  const root = await doc();
  const got = {bg: root.style.backgroundColor, radius: root.style.borderRadius, img: nodeOf(root, 'img').style, h3: nodeOf(root, 'h3').style};
  if (got.bg !== 'var(--stock)' || got.radius !== want.R || got.img.width !== '100%' || got.img.height !== want.H ||
      got.h3.fontSize !== want.S || got.h3.fontFamily !== 'var(--font-poster)' || want.R !== '0px') {
    throw new Error('the board does not hold the edits: ' + JSON.stringify({want, got}));
  }
  if (want.S !== '46px') throw new Error('the voice says forty-six, the board says ' + want.S);
  console.log('  designed', JSON.stringify(want));

  // ── Before and after, then send.
  const n9b = speak(d, 'n9b');
  await d.click(board.locator('button[aria-label="Close Properties"]'), {ms: 400, after: 50, sfx: false});
  await d.hideCursor();
  await d.unfocus({ms: 500});
  await d.push('.wordmark', {scale: 1.03, ms: 2300, wait: true});
  await n9b.done;
  await d.unfocus({ms: 300});
  await d.click(cf.locator('button:visible', {hasText: 'Send to AI'}).first(), {ms: 600, after: 200});
  await board.locator('.review .drawing').nth(1).waitFor({timeout: 15000});
  d.beat('review');
  const n10 = speak(d, 'n10');
  const review = board.locator('.review');
  await d.sleep(500);
  const text = await review.innerText();
  for (const part of ['5 changed elements', 'var(--stock)', `→ ${want.S}`, `→ ${want.H}`, '120px → 100%', 'Moved from 4th to 1st']) {
    if (!text.includes(part)) throw new Error(`the review does not list "${part}": ` + text);
  }
  // Both cards whole first; then in on the list, with both cards still whole.
  const pics = await d.boxOf(review.locator('.pictures')), dets = await d.boxOf(review.locator('.details'));
  const inks = [await d.boxOf(review.locator('.drawing').nth(0)), await d.boxOf(review.locator('.drawing').nth(1))];
  const H1 = d.viewport.height;
  await d.focus({x: pics.x, y: pics.y, width: pics.width, height: dets.y + dets.height - pics.y}, {pad: 40, ms: 800});
  await n10.at(3.3);
  const top = Math.min(inks[0].y, inks[1].y) - 12, tall = dets.y + dets.height + 8 - top;
  console.log('  review', JSON.stringify({top, tall, wide: dets.width, cards: inks}));
  await d.focus({x: dets.x, y: top, width: dets.width, height: tall}, {scale: Math.min(H1 / tall, 1920 / (dets.width + 24)), ms: 900});
  const db = await d.boxOf(review.locator('.details'));
  await d.moveTo(db.x + db.width * 0.94, db.y + 20, {ms: 400});
  await d.moveTo(db.x + db.width * 0.94, db.y + db.height - 20, {ms: 1500});
  await n10.done;
  const n10b = speak(d, 'n10b');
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
  // It opens at the end of a long message: scroll back to where it starts.
  await d.moveTo(d.page.locator('#__devtool-panel'), {ms: 500, at: [0.5, 0.4]});
  await n10b.done;
  const n10c = speak(d, 'n10c');
  for (let i = 0; i < 8; i++) { await d.page.mouse.wheel(0, -400); await d.sleep(40); }
  await d.sleep(1200);
  await n10c.done;

  // ── Claude's side: what arrived, what it changed.
  d.beat('received');
  const n11 = speak(d, 'n11');
  // The board stays up until the page really changes.
  await togglePanel(d, false, {sfx: false});
  // Off the lower right, where the reply's toast comes: a toast under the
  // pointer waits there.
  await d.moveTo(960, 640, {ms: 0});
  await d.hideCursor();
  const log = [];
  // A name with hyphens stays in one piece: a word joiner after each hyphen.
  const whole = (s) => s.replace(/-/g, '-\u2060');
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {pos: 'lane', maxLines: 15, title: 'Claude · via agnt run'}); };
  await d.lane(780, {ms: 500, fit: 'scale'});
  // The lane is on the left, so the button can go back there, off the cards.
  await d.page.evaluate(() => { window.__agntStage._bugX = 20; });
  await homeButton(d, {x: 780 / d.uiZoom + 16, y: d.prep.home.y}, 780 / d.uiZoom + 8);
  const bit = (cls, re) => { const m = re.exec(line(cls)); if (!m) throw new Error(`no ${re} in ${line(cls)}`); return m[0]; };
  await show({t: 'user', s: sent.msg.split('\n')[0].split(' (')[0]});
  await n11.at(2.6);
  await show({t: 'out', s: whole('.gig-band ' + bit('gig-band', /font-size/)) + ' ' + bit('gig-band', /"15px"/) + ' → ' + bit('gig-band', new RegExp(`"${want.S}"`))});
  await n11.at(4.9);
  await show({t: 'out', s: whole('.gig ' + bit('gig', /background-color/))}, {t: 'out', s: whole('→ ' + bit('gig', /"var\(--stock\)"/))});
  await n11.at(6.9);
  await show({t: 'hot', s: bit('gig', /Use the token\. Do not write the value\./)});
  await until('the edits in the source', () => { const l = aiLog(); const e = l.find((x) => x.error); if (e) throw new Error('Claude: ' + e.error); return l.find((x) => x.done); }, 20000);
  if (aiLog().some((e) => e.reloaded)) throw new Error('Claude reloaded the page too early');
  const edits = aiLog().filter((e) => e.edited);
  await n11.done;
  const n11b = speak(d, 'n11b'), order = edits.find((e) => e.edited === 'gig-card.js');
  await show({t: 'call', s: 'Edit gig-card.js'}, ...order.after.slice(0, 3).map((c, i) => ({t: 'ok', s: `  ${i + 1}. ${c}`})));
  await d.label('#slow-ferry', 'one component, all six cards', {tone: 'info', side: 'bottom', outline: false});
  await n11b.at(1.9);
  const rules = edits.filter((x) => x.rule);
  await show({t: 'call', s: 'Edit styles.css'});
  for (const [i, e] of rules.entries()) {
    await n11b.at(2.1 + i * 0.8);
    await show({t: 'ok', s: whole(`${e.rule}: ${e.changes.map((c) => c.prop).join(', ')}`)});
  }
  await n11b.done;
  await d.clearLabels();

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
  const n12 = speak(d, 'n12');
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
  d.push('.wordmark', {scale: 1.025, ms: 8000});
  await n12.done;
  const n12b = speak(d, 'n12b');
  // Six papers, each the one its poster is printed on.
  const gigs = await (await fetch(`http://127.0.0.1:${d.env.UPSTREAM_PORT}/api/gigs`)).json();
  for (const g of gigs) {
    const same = await d.cf().evaluate(({id, stock}) => {
      const i = document.createElement('i');
      i.style.color = `var(--${stock})`;
      document.body.append(i);
      const c = getComputedStyle(i).color;
      i.remove();
      return c === getComputedStyle(document.getElementById(id)).backgroundColor;
    }, g);
    if (!same) throw new Error(`${g.id} is not on ${g.stock}`);
  }
  const name = async (g) => { await d.label('#' + g.id, '', {tone: 'info'}); d.sfx('tick'); };
  await n12b.at(1.2);
  await d.unfocus({ms: 800}); // the whole of every card, for the frames
  await n12b.at(2.3);
  await name(gigs[0]);
  await n12b.at(3.5);
  await name(gigs[2]);
  await n12b.at(4.7);
  for (const i of [1, 3, 4, 5]) { await name(gigs[i]); await d.sleep(200); }
  await n12b.done;
  await d.sleep(200);
  await d.clearLabels();

  // ── The real page still works: buy a ticket.
  const n13 = speak(d, 'n13');
  const price = () => d.cf().locator('#slow-ferry .gig-price').innerText();
  const left = await price();
  await d.push('.wordmark', {scale: 1.025, ms: 4600, wait: true});
  // "The tickets remaining for each show", from card to card.
  for (const id of ['low-tide-choir', 'moth-parade', 'ada-marl', 'the-fuse-box']) {
    await d.label(`#${id} .gig-price`, '', {tone: 'info'});
    await d.sleep(260);
  }
  await n13.at(6.5);
  await d.clearLabels();
  // As near as the card allows without a neighbour's words in the picture.
  await d.frame(['#slow-ferry .gig-date', '#slow-ferry .gig-foot'], {scale: 3.55, max: 3.55, ms: 1100});
  await d.moveTo('#slow-ferry .gig-buy', {ms: 700});
  // Six is on screen while the voice says six; then the click.
  await n13.at(9.4);
  await d.click('#slow-ferry .gig-buy', {ms: 100, after: 100});
  await until('the ferry count dropping', async () => (await price()) === '£12, 5 left', 5000);
  if (left !== '£12, 6 left') throw new Error('unexpected count before buying: ' + left);
  const basket = await d.cf().locator('#basket').innerText();
  if (basket !== '1 × Slow Ferry') throw new Error('the basket says ' + basket);
  console.log('  bought', left, '→', await price(), '·', basket);
  await n13.done;
  // Back to the whole page: the ticket is in the sidebar, and its tag fits there.
  await d.hideCursor();
  await d.unfocus({ms: 600});
  await d.label('#basket', 'bought', {tone: 'good', side: 'bottom'});
  await d.sleep(1000);
  await d.clearLabels();

  // ── The tagline over a slow push.
  const n14 = speak(d, 'n14a', {breathMs: 0});
  d.push('.wordmark', {scale: 1.025, ms: 5600});
  await n14.done;
  d.mark('tagline');
  await d.sleep(700);
}
