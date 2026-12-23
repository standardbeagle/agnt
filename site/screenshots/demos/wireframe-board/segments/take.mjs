// Wireframe to page, for a page that does not exist yet. A new bike shop has
// only an empty index.html. The user opens agnt's design board from the panel's
// Tools menu, starts from the Landing page template, writes the headline, adds
// a Map, drags it up under the hero and looks at the board at all three widths,
// then presses Send to AI and Send. The scripted AI reads the request and the
// saved board, and builds the page with container queries at the board's
// widths. The take throws unless the board's files are really in .agnt/designs
// with the map after the hero, and unless the built page has the same blocks in
// the same order, and the same columns, as the board's own HTML export when
// both are laid out at 375, 768 and 1280px.
import fs from 'node:fs';
import path from 'node:path';
import {panelMessage, proxyPath, execJSON, reload} from './ai.mjs';
import {seed, APP} from '../seed.mjs';
import {sayOver, closePanel, openBoard, B, bclick, fill, inBoard, boardToast, send, laneLog, cut, swap} from './hand.mjs';

const NAME = 'Tern Cycles', SLUG = 'tern-cycles', HEADLINE = 'Harbour bikes, by the hour';
const ORDER = 'navbar,hero,map,heading,features,footer';
const WIDTHS = [375, 768, 1280];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const find = (n, pick) => pick(n) ? n : (n.children || []).map((c) => find(c, pick)).find(Boolean);
// The board's blocks, top to bottom, by stencil or by container name.
const blocksOf = (root) => root.children.map((c) => c.stencil || c.name.toLowerCase());

// Where the page's blocks sit at each width, laid out in an off-screen frame of
// that width: the blocks in order down the page, and how many columns the hero
// and the features have. Runs in the page.
const measure = `function(src, sel, widths){
  var cols=function(e){var x={}; [].forEach.call(e.children,function(c){x[Math.round(c.getBoundingClientRect().left)]=1}); return Object.keys(x).length};
  return Promise.all(widths.map(function(w){return new Promise(function(done,fail){
    var f=document.createElement('iframe'); f.style.cssText='position:fixed;left:-5000px;top:0;border:0;height:900px;width:'+w+'px';
    f.onload=function(){try{var D=f.contentDocument, at=Object.keys(sel).map(function(k){return {k:k,y:D.querySelector(sel[k]).getBoundingClientRect().top}}).sort(function(a,b){return a.y-b.y});
      var out={width:w,hero:cols(D.querySelector(sel.hero)),features:cols(D.querySelector(sel.features)),order:at.map(function(a){return a.k}).join(),spill:D.documentElement.scrollWidth-w};
      f.remove(); done(out);}catch(e){f.remove(); fail(e);}};
    if(src.html) f.srcdoc=src.html; else f.src=src.url;
    document.body.appendChild(f);});}));
}`;
const BIKE = `<svg viewBox="0 0 320 200" role="img" aria-label="A city bike"><g fill="none" stroke-linecap="round" stroke-linejoin="round"><g stroke="#16213a" stroke-width="7"><circle cx="82" cy="134" r="46"/><circle cx="240" cy="134" r="46"/></g><g stroke="#f0603f" stroke-width="9"><path d="M82 134 L122 74 L210 74 L156 134 Z M122 74 L156 134 M210 74 L240 134"/></g><g stroke="#16213a" stroke-width="7"><path d="M122 74 L114 52 M98 52 H130 M210 74 L202 44 H226"/><circle cx="156" cy="134" r="9"/></g></g></svg>`;

export async function setup(d) {
  seed();
  await reload(d);
  await closePanel(d);
  await d.sleep(400);
  return {};
}

export default async function run(d) {
  // 1. No page to draw on: Tools → Design board.
  await d.sleep(1600); // the opening line runs on over this shot
  const vo2 = sayOver(d, 'n2');
  await d.push('.empty', {scale: 1.35, ms: 4200, pad: 80});
  await vo2;
  const vo3 = sayOver(d, 'n3');
  await d.unfocus({ms: 500, wait: false});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3000, sfx: false});
  await d.sleep(3600);
  await openBoard(d);
  await vo3;

  // 2. The Landing page template, named, with the shop's own headline.
  const vo4 = sayOver(d, 'n4');
  await bclick(d, B(d, '.bar button', {hasText: 'New'}));
  await bclick(d, B(d, '.grid button', {hasText: 'Landing page'}), {after: 350});
  await fill(d, B(d, 'input.name'), NAME);
  await bclick(d, B(d, '.bar [data-bp="tablet"]'), {after: 350});
  const headline = B(d, '.frame .s-heading').first();
  await bclick(d, headline, {after: 250});
  await fill(d, B(d, '.insp input[aria-label="Text"]'), HEADLINE);
  const typed = (await headline.textContent()).trim();
  if (typed !== HEADLINE) throw new Error('the headline on the board reads: ' + typed);
  await vo4;

  // 3. A map, dragged up under the hero.
  const vo5 = sayOver(d, 'n5');
  const below = () => inBoard(d, (root) => [...root.querySelectorAll('.frame .s-map, .frame .s-heading, .frame .s-card')].map((e) => e.className.match(/s-(map|heading|card)/)[1]).join());
  const why = B(d, '.frame .s-heading').nth(1);
  await bclick(d, why);
  await bclick(d, B(d, '.pal .tiles button', {hasText: /^Map$/}), {after: 400});
  if (await below() !== 'heading,heading,map,card,card,card') throw new Error('the map was not added after the second heading: ' + await below());
  const map = B(d, '.frame .s-map').first();
  await map.scrollIntoViewIfNeeded();
  await d.sleep(250);
  const from = await d.boxOf(map), to = await d.boxOf(why);
  await d.drag([{x: from.x + 90, y: from.y + 60}, {x: from.x + 100, y: from.y + 30}, {x: to.x + 110, y: to.y + to.height * 0.6}, {x: to.x + 112, y: to.y + to.height * 0.2}], {ms: 1300});
  d.sfx('tick');
  await d.sleep(350);
  if (await below() !== 'heading,map,heading,card,card,card') throw new Error('the drag did not move the map under the hero: ' + await below());
  await vo5;

  // 4. Every width at once, then each one.
  const vo6 = sayOver(d, 'n6');
  await bclick(d, B(d, '.bar [data-bp="*"]'), {after: 1700});
  await bclick(d, B(d, '.bar [data-bp="base"]'), {after: 1900});
  await bclick(d, B(d, '.bar [data-bp="desktop"]'), {after: 900});
  d.mark('planned');
  await d.sleep(2600);
  await vo6;

  // 5. Send to AI: saved in the project, the request in agnt's panel.
  const vo7 = sayOver(d, 'n7');
  await bclick(d, B(d, '.bar button', {hasText: 'Send to AI'}));
  await boardToast(d, /Review the request in the agnt panel/);
  await d.sleep(1200);
  await vo7;
  await send(d);

  // 6. The AI reads the request and the board.
  const vo8 = sayOver(d, 'n8');
  const pm = await panelMessage(d, (m) => m.message.includes(`"${NAME}"`));
  const dir = path.join(await proxyPath(d.env), '.agnt', 'designs');
  const files = fs.readdirSync(dir).filter((f) => f.startsWith(SLUG + '.')).sort();
  for (const f of [SLUG + '.html', SLUG + '.json']) if (!files.includes(f)) throw new Error('the board was not saved: ' + files);
  if (!pm.message.includes(`.agnt/designs/${SLUG}.html`)) throw new Error('the request does not name the board: ' + pm.message);
  const doc = JSON.parse(fs.readFileSync(path.join(dir, SLUG + '.json'), 'utf8'));
  const blocks = blocksOf(doc.root);
  if (blocks.join() !== ORDER) throw new Error('unexpected block order in the saved board: ' + blocks);
  const id = (name) => `[data-b="${doc.root.children[blocks.indexOf(name)].id}"]`;
  const html = fs.readFileSync(path.join(dir, SLUG + '.html'), 'utf8');
  const want = await d.cf().evaluate(([fn, h, sel, w]) => (0, eval)('(' + fn + ')')({html: h}, sel, w), [measure, html, Object.fromEntries(blocks.map((k) => [k, id(k)])), WIDTHS]);
  console.log('  board', JSON.stringify(want));
  if (want.map((w) => w.hero + '/' + w.features).join(' ') !== '1/1 2/3 2/3') throw new Error('the voice describes other columns than the board has: ' + JSON.stringify(want));
  const show = laneLog(d);
  await d.lane(700, {reflow: false});
  await show({t: 'call', s: 'proxylog  panel_message'}, {t: 'user', s: cut(pm.message.split('\n')[0], 92)});
  await d.sleep(600);
  await show({t: 'call', s: `Read .agnt/designs/${SLUG}.json`}, {t: 'ok', s: blocks.join(' · ')});
  await d.sleep(600);
  await show(...doc.breakpoints.filter((b) => b.minWidth).map((b) => ({t: 'out', s: `layout can change from ${b.minWidth}px`})));
  await vo8;

  // 7. The build, with the board's headline and the shop's details.
  const res = await fetch(new URL('/api/shop', d.env.PROXY_URL));
  if (!res.ok) throw new Error('GET /api/shop → ' + res.status);
  const shop = await res.json();
  const heading = find(doc.root, (n) => n.stencil === 'heading').text;
  const page = `<main>
  <nav class="nav" data-block="navbar"><strong>${esc(shop.name)}</strong>${shop.menu.map((m) => `<a href="#">${esc(m)}</a>`).join('')}<a class="btn" href="#">Sign in</a></nav>
  <section class="hero" data-block="hero">
    <div><h1>${esc(heading)}</h1><p>${esc(shop.about)}</p><p class="cta"><a class="btn" href="#">Book a bike</a><a class="btn plain" href="#">See prices</a></p></div>
    <div class="shot">${BIKE}</div>
  </section>
  <div class="map" data-block="map">${shop.stands.map((s) => `<span style="left:${s.x}%;top:${s.y}%">${esc(s.name)} · ${s.free} free</span>`).join('')}</div>
  <h2 data-block="heading">${esc(shop.whyTitle)}</h2>
  <section class="cards" data-block="features">${shop.why.map((w) => `<article><h3>${esc(w.title)}</h3><p>${esc(w.text)}</p></article>`).join('')}</section>
  <footer data-block="footer"><span>© 2026 ${esc(shop.name)}</span>${shop.legal.map((l) => `<a href="#">${esc(l)}</a>`).join('')}</footer>
</main>`;
  const index = path.join(APP, 'index.html');
  fs.writeFileSync(index, swap(fs.readFileSync(index, 'utf8'), [['  <p class="empty">Tern Cycles website: nothing here yet.</p>', page]]));
  fs.appendFileSync(path.join(APP, 'styles.css'), `/* The landing page, from the board .agnt/designs/${SLUG}.json */
body { container: page / inline-size; }
main { display: flex; flex-direction: column; gap: 20px; padding: 16px 24px 24px; }
a { color: var(--soft); text-decoration: none; }
h1, h2, h3, p { margin: 0; }
.nav, footer { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 22px; }
.nav strong { font-size: 20px; color: var(--blue); }
.nav .btn { margin-left: auto; }
.btn { display: inline-block; padding: 9px 18px; border: 2px solid var(--blue); border-radius: 8px; background: var(--blue); color: #fff; font-weight: 600; }
.btn.plain { background: none; color: var(--blue); }
.hero { display: grid; grid-template-columns: minmax(0, 1fr); gap: 24px; align-items: center; }
.hero h1 { font-size: 38px; line-height: 1.15; }
.hero p { margin-top: 14px; color: var(--soft); font-size: 18px; }
.cta { display: flex; flex-wrap: wrap; gap: 12px; }
.hero .cta { font-size: 16px; }
.shot { display: grid; place-items: center; min-height: 280px; border-radius: 12px; background: #dfe6ff; }
.shot svg { width: 78%; max-width: 380px; }
.map { position: relative; height: 170px; border-radius: 12px; background: linear-gradient(178deg, #dcebd9 0 56%, #bcd9f2 57%); }
.map span { position: absolute; transform: translate(-50%, -50%); padding: 4px 10px; border-radius: 99px; background: var(--coral); color: #2b0c04; font-size: 14px; font-weight: 600; white-space: nowrap; }
h2 { text-align: center; font-size: 26px; }
.cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 16px; }
.cards article { padding: 16px 18px; border: 1px solid var(--line); border-radius: 10px; background: var(--card); }
.cards h3 { font-size: 18px; }
.cards p { margin-top: 4px; color: var(--soft); }
footer { padding-top: 16px; border-top: 1px solid var(--line); color: var(--soft); }
footer span { flex: 1; }
@container page (min-width: 768px) { .hero { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@container page (min-width: 1024px) { .hero h1 { font-size: 52px; } }
`);
  await show({t: 'call', s: 'Edit index.html  styles.css'}, {t: 'ok', s: `+ <h1>${heading}`}, {t: 'ok', s: '+ menu, picture, map, 3 cards, footer'}, {t: 'ok', s: '+ @container (min-width: 768px)'});
  await d.sleep(1100);
  await d.unhud();
  await d.lane(0, {ms: 450});
  await d.cf().evaluate(() => window.__devtool_board.close());
  await reload(d);
  await d.cf().waitForSelector('.hero', {timeout: 8000});
  d.mark('built');
  d.beat('built');
  d.sfx('chime');
  const vo9 = sayOver(d, 'n9');
  await d.sleep(2300);
  await d.cf().evaluate(() => scrollTo({top: document.documentElement.scrollHeight, behavior: 'smooth'}));
  await d.sleep(1500);
  await vo9;

  // 8. The same widths, measured on the built page, while the window narrows.
  const vo10 = sayOver(d, 'n10');
  const got = await execJSON(d, `(${measure})({url: '/?measure'}, ${JSON.stringify(Object.fromEntries(ORDER.split(',').map((k) => [k, `[data-block="${k}"]`])))}, ${JSON.stringify(WIDTHS)}).then(function(r){return JSON.stringify(r)})`);
  console.log('  page ', JSON.stringify(got));
  for (const [i, w] of want.entries()) {
    const g = got[i];
    if (g.hero !== w.hero || g.features !== w.features || g.order !== w.order || g.spill > 0) throw new Error(`at ${w.width}px the page differs from the board: ` + JSON.stringify([w, g]));
  }
  const check = laneLog(d);
  await d.cf().evaluate(() => scrollTo({top: 0, behavior: 'smooth'}));
  await d.lane(1060, {ms: 1300, fit: 'reflow'});
  const s = (n) => `${n} column${n > 1 ? 's' : ''}`;
  await check({t: 'call', s: 'proxy exec  measure the page'});
  for (const g of got) { await check({t: 'ok', s: `${g.width}px  top ${s(g.hero)} · cards ${s(g.features)} = board`}); await d.sleep(600); }
  const pane = await d.cf().evaluate(() => ({w: innerWidth, hero: new Set([...document.querySelector('.hero').children].map((e) => Math.round(e.getBoundingClientRect().left))).size}));
  if (pane.hero !== 1) throw new Error('narrowing the window did not stack the page: ' + JSON.stringify(pane));
  await vo10;
  const vo11 = sayOver(d, 'n11a', {breathMs: 0});
  await d.unhud();
  await d.lane(0, {ms: 600});
  await vo11;
  d.mark('tagline');
  await d.sleep(600);
}
