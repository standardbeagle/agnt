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
// cue(d, id)(f): wait until the line `id` is a fraction f of the way through.
const cue = (d, id) => { const t = d.now(), ms = d.sayDurs[id] * 1000; return (f) => d.sleep(Math.max(0, t + ms * f - d.now())); };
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
const BIKE = '<img src="tern.svg" alt="A white tern riding a city bike" width="640" height="420">';
const rack = (free, docks) => `<span class="fill" aria-hidden="true"><i style="width:${Math.round(free / docks * 100)}%"></i></span>`;   // how much of the stand is free
const PIN = '<svg class="pin" viewBox="0 0 40 52" aria-hidden="true"><path d="M20 51C8 34 2 28 2 19a18 18 0 0 1 36 0c0 9-6 15-18 32Z"/><circle cx="20" cy="19" r="10"/><path class="spokes" d="M20 9v20M10 19h20M13 12l14 14M27 12 13 26"/></svg>';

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
  await d.push('.empty', {scale: 1.35, ms: 5600, pad: 80});
  await vo2;
  const vo3 = sayOver(d, 'n3');
  await d.unfocus({ms: 500, wait: false});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3000, sfx: false});
  await vo3;
  const vo3b = sayOver(d, 'n3b');
  await openBoard(d);
  await vo3b;

  // 2. The Landing page template, named, with the shop's own headline.
  const vo4 = sayOver(d, 'n4'), in4 = cue(d, 'n4');
  await in4(0.18);
  await bclick(d, B(d, '.bar button', {hasText: 'New'}));
  await in4(0.38);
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
  const vo5 = sayOver(d, 'n5'), in5 = cue(d, 'n5');
  const below = () => inBoard(d, (root) => [...root.querySelectorAll('.frame .s-map, .frame .s-heading, .frame .s-card')].map((e) => e.className.match(/s-(map|heading|card)/)[1]).join());
  const why = B(d, '.frame .s-heading').nth(1);
  await in5(0.4);
  await bclick(d, why);
  await bclick(d, B(d, '.pal .tiles button', {hasText: /^Map$/}), {after: 400});
  if (await below() !== 'heading,heading,map,card,card,card') throw new Error('the map was not added after the second heading: ' + await below());
  const map = B(d, '.frame .s-map').first();
  await map.scrollIntoViewIfNeeded();
  await in5(0.6);
  await d.sleep(250);
  const from = await d.boxOf(map), to = await d.boxOf(why);
  await d.drag([{x: from.x + 90, y: from.y + 60}, {x: from.x + 100, y: from.y + 30}, {x: to.x + 110, y: to.y + to.height * 0.6}, {x: to.x + 112, y: to.y + to.height * 0.2}], {ms: 1300});
  d.sfx('tick');
  await d.sleep(350);
  if (await below() !== 'heading,map,heading,card,card,card') throw new Error('the drag did not move the map under the hero: ' + await below());
  await vo5;

  // 4. Every width at once, then each one.
  const vo6 = sayOver(d, 'n6'), in6 = cue(d, 'n6');
  await bclick(d, B(d, '.bar [data-bp="*"]'), {after: 300});
  await in6(0.32);
  await bclick(d, B(d, '.bar [data-bp="base"]'), {after: 300});
  await in6(0.56);
  await bclick(d, B(d, '.bar [data-bp="desktop"]'), {after: 900});
  d.mark('planned');
  await d.sleep(4700); // the cold open plays this shot
  await vo6;

  // 5. Send to AI: saved in the project, the request in agnt's panel.
  const vo7 = sayOver(d, 'n7'), in7 = cue(d, 'n7');
  await in7(0.16);
  await bclick(d, B(d, '.bar button', {hasText: 'Send to AI'}));
  await boardToast(d, /Review the request in the agnt panel/);
  await in7(0.93);
  await send(d);
  await vo7;

  // 6. The AI reads the request and the board.
  const vo8 = sayOver(d, 'n8'), in8 = cue(d, 'n8');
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
  await show({t: 'call', s: 'read your message'}, {t: 'user', s: cut(pm.message.split('\n')[0], 92)});
  await in8(0.3);
  await show({t: 'call', s: `Read .agnt/designs/${SLUG}.json`}, {t: 'ok', s: blocks.join(' · ')});
  await in8(0.74);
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
  <div class="map" data-block="map"><span class="you" style="left:${shop.visitor.x}%;top:${shop.visitor.y}%">You</span>${shop.stands.map((s) => `<span class="stand${s.name === shop.visitor.nearest ? ' nearest' : ''}" style="left:${s.x}%;top:${s.y}%">${PIN}<span class="tag"><b>${esc(s.name)}</b>${s.name === shop.visitor.nearest ? '<em>Nearest</em>' : ''}<span>${s.free} of ${s.docks} free</span>${rack(s.free, s.docks)}</span></span>`).join('')}</div>
  <h2 data-block="heading">${esc(shop.whyTitle)}</h2>
  <section class="cards" data-block="features">${shop.why.map((w) => `<article><h3>${esc(w.title)}</h3><p>${esc(w.text)}</p></article>`).join('')}</section>
  <footer data-block="footer"><span>© 2026 ${esc(shop.name)}</span>${shop.legal.map((l) => `<a href="#">${esc(l)}</a>`).join('')}</footer>
</main>`;
  const index = path.join(APP, 'index.html');
  fs.writeFileSync(index, swap(fs.readFileSync(index, 'utf8'), [['  <p class="empty">Tern Cycles website: nothing here yet.</p>', page]]));
  fs.appendFileSync(path.join(APP, 'styles.css'), `/* The landing page, from the board .agnt/designs/${SLUG}.json */
body { container: page / inline-size; }
main { display: flex; flex-direction: column; gap: 22px; padding: 16px 24px 0; }
a { color: inherit; text-decoration: none; }
a:hover { text-decoration: underline; text-decoration-thickness: 3px; text-underline-offset: 5px; }
a:focus-visible { outline: 3px solid var(--cap); outline-offset: 3px; }
h1, h2, h3, p { margin: 0; }
h1, h2, h3, .nav strong { font-weight: 900; letter-spacing: -.045em; }
.nav, footer { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 26px; font-weight: 600; }
.nav strong { font-size: 27px; line-height: 1.1; }
.nav .btn { margin-left: auto; }
.btn { display: inline-block; padding: 12px 20px 9px; border: 3px solid var(--cap); background: var(--cap); color: #fff; font-weight: 700; line-height: 1.3; }
.btn:hover { background: #fff; color: var(--cap); text-decoration: none; }
.btn.plain { background: none; color: var(--cap); }
.btn.plain:hover { background: #fff; }
.hero { display: grid; grid-template-columns: minmax(0, 1fr); gap: 24px; align-items: center; }
.hero h1 { font-size: 54px; line-height: .95; }
.hero p { max-width: 30em; margin-top: 18px; font-size: 18px; }
.cta { display: flex; flex-wrap: wrap; gap: 12px; }
.hero .cta { font-size: 17px; }
.shot img { display: block; width: 100%; height: auto; }
.map { container-type: inline-size; position: relative; height: 230px; margin: 0 -24px; border-block: 5px solid var(--cap); background: url(map.svg) center / cover; }
.stand { position: absolute; }
.pin { position: absolute; left: -20px; bottom: 0; width: 40px; height: 52px; fill: var(--cap); stroke: #fff; stroke-width: 2; }
.pin circle { fill: #fff; }
.pin .spokes { fill: none; stroke: var(--cap); }
.tag { position: absolute; left: 26px; bottom: 4px; width: max-content; padding: 8px 11px 9px; background: var(--card); border: 2px solid var(--cap); font-size: 16px; font-weight: 600; line-height: 1.2; }
.tag b { font-size: 21px; font-weight: 800; letter-spacing: -.03em; }
.tag em { margin-left: 8px; padding: 3px 7px 1px; background: #c4240f; color: #fff; font-size: 14px; font-style: normal; font-weight: 700; }
.tag > span { display: block; }
.fill { height: 9px; margin-top: 5px; border: 2px solid var(--cap); }
.fill i { display: block; height: 100%; background: var(--cap); }
.nearest .pin { left: -26px; width: 52px; height: 68px; fill: #c4240f; }
.nearest .tag { left: 32px; border-color: #c4240f; }
.nearest .fill i { background: #c4240f; }
.you { position: absolute; transform: translate(-50%, -100%); padding: 5px 9px 3px; background: #14577c; color: #fff; font-size: 15px; font-weight: 700; line-height: 1.2; }
.you::after { content: ""; position: absolute; left: 50%; top: calc(100% + 5px); width: 16px; height: 16px; margin-left: -8px; border: 3px solid #fff; border-radius: 50%; background: #14577c; box-shadow: 0 0 0 2px #14577c; }
@container (max-width: 860px) { .tag, .nearest .tag { left: 0; bottom: auto; top: 5px; transform: translateX(-50%); padding: 5px 8px 6px; font-size: 14px; } .tag b { font-size: 17px; } .tag em { margin-left: 5px; padding: 2px 5px 0; font-size: 12px; } }
@container (max-width: 480px) { .you { margin: -8px 0 0 -16px; } }
h2 { margin-top: 8px; text-align: center; font-size: 38px; line-height: 1.1; }
.cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 16px; }
.cards article { padding: 18px 20px 20px; border-top: 9px solid var(--cap); background: var(--card); }
.cards h3 { font-size: 24px; line-height: 1.1; letter-spacing: -.03em; }
.cards p { margin-top: 8px; }
footer { margin: 4px -24px 0; padding: 20px 24px 17px; background: var(--cap); color: #fff; }
footer span { flex: 1; }
@container page (min-width: 768px) { .hero { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@container page (min-width: 1024px) { .hero h1 { font-size: 72px; } .shot img { width: auto; height: 300px; margin: 0 auto; } }
`);
  const vo8b = sayOver(d, 'n8b');
  await show({t: 'call', s: 'Edit index.html  styles.css'}, {t: 'ok', s: `+ <h1>${heading}`}, {t: 'ok', s: '+ menu, picture, map, 3 cards, footer'}, {t: 'ok', s: '+ @container (min-width: 768px)'});
  await vo8b;
  await d.unhud();
  await d.lane(0, {ms: 450});
  await d.cf().evaluate(() => window.__devtool_board.close());
  await reload(d);
  await d.cf().waitForSelector('.hero', {timeout: 8000});
  d.mark('built');
  d.beat('built');
  d.sfx('chime');
  const vo9 = sayOver(d, 'n9'), in9 = cue(d, 'n9');
  await in9(0.92); // the map and its free bikes stay up while the voice is on them
  await d.cf().evaluate(() => scrollTo({top: document.documentElement.scrollHeight, behavior: 'smooth'}));
  await vo9;
  await d.sleep(900);

  // 8. The same widths, measured on the built page, while the window narrows.
  const vo10 = sayOver(d, 'n10'), in10 = cue(d, 'n10');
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
  await in10(0.52);
  await check({t: 'call', s: 'measure the page'});
  await d.sleep(900);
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
