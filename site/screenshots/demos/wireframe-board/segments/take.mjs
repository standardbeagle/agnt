// Wireframe to page. A bike shop's bookings page is empty. The user opens
// agnt's design board from the panel's Tools menu, starts from the Dashboard
// template, adds a Map, drags it above the chart and looks at the board at all
// three widths, then presses Send to AI and Send. The scripted AI reads the
// request and the saved board, and builds the page in the app's own look with
// container queries at the board's widths. The take throws unless the board's
// files are really in .agnt/designs with the map before the chart, and unless
// the built page has the same block order and the same number of columns as the
// board at 375, 768 and 1280px.
import fs from 'node:fs';
import path from 'node:path';
import {panelMessage, proxyPath, execJSON, reload} from './ai.mjs';
import {seed, APP} from '../seed.mjs';
import {sayOver, closePanel, openBoard, B, bclick, fill, inBoard, boardToast, send, laneLog, cut, swap} from './hand.mjs';

const NAME = 'Bookings', SLUG = 'bookings';
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));

// Blocks of the board's main column, in order, as drawn on its canvas.
const order = (d) => inBoard(d, (root) => [...root.querySelectorAll('.frame .s-chart, .frame .s-map, .frame .s-table')].map((e) => e.className.match(/s-(chart|map|table)/)[1]));
const track = (v) => { const m = /^repeat\((\d+),/.exec(v || '1fr'); return m ? Number(m[1]) : String(v || '1fr').trim().split(/\s+/).length; };
// Columns a node of the saved board has from a given width up.
const colsAt = (doc, node, width) => {
  let v = node.style.gridTemplateColumns;
  for (const bp of doc.breakpoints) if (bp.minWidth && bp.minWidth <= width && node.at?.[bp.id]?.gridTemplateColumns) v = node.at[bp.id].gridTemplateColumns;
  return track(v);
};
const find = (n, pick) => pick(n) ? n : (n.children || []).map((c) => find(c, pick)).find(Boolean);
// The built page at one width, in an off-screen frame of that width.
const MEASURE = `(function(){
  var one=function(w){return new Promise(function(done,fail){
    var f=document.createElement('iframe'); f.style.cssText='position:fixed;left:-5000px;top:0;border:0;height:900px;width:'+w+'px'; f.src='/?measure='+w;
    f.onload=function(){try{var D=f.contentDocument,W=f.contentWindow,c=function(s){return W.getComputedStyle(D.querySelector(s)).gridTemplateColumns.split(' ').length};
      var out={width:w,page:c('.desk'),stats:c('.stats'),order:[].map.call(D.getElementsByClassName('col')[0].children,function(e){return e.getAttribute('data-block')})}; f.remove(); done(out);}catch(e){f.remove(); fail(e);}};
    document.body.appendChild(f);});};
  return Promise.all([375,768,1280].map(one)).then(function(r){return JSON.stringify(r)});
})()`;

export async function setup(d) {
  seed();
  await reload(d);
  await closePanel(d);
  await d.sleep(400);
  return {};
}

export default async function run(d) {
  // 1. Tools → Design board.
  await d.sleep(600);
  const vo2 = sayOver(d, 'n2');
  await d.badge('agnt', 'wraps your AI coding tools · a live view of your browser', {mode: 'stamp', at: 'bottom', holdMs: 3000, sfx: false});
  await d.sleep(3300);                         // the empty page stays while the voice names it
  await openBoard(d);
  await vo2;

  // 2. The Dashboard template, named.
  const vo3 = sayOver(d, 'n3');
  await bclick(d, B(d, '.bar button', {hasText: 'New'}));
  await bclick(d, B(d, '.grid button', {hasText: 'Dashboard'}), {after: 350});
  await fill(d, B(d, 'input.name'), NAME);
  await vo3;

  // 3. A map, dragged above the chart.
  const vo4 = sayOver(d, 'n4');
  await bclick(d, B(d, '.bar [data-bp="tablet"]'), {after: 350});
  await bclick(d, B(d, '.frame .s-chart'));
  await bclick(d, B(d, '.pal .tiles button', {hasText: /^Map$/}), {after: 400});
  if ((await order(d)).join() !== 'chart,map,table') throw new Error('the map was not added after the chart: ' + await order(d));
  const map = B(d, '.frame .s-map').first(), chart = B(d, '.frame .s-chart').first();
  await map.scrollIntoViewIfNeeded();
  await d.sleep(250);
  const from = await d.boxOf(map), to = await d.boxOf(chart);
  await d.drag([{x: from.x + 90, y: from.y + 60}, {x: from.x + 100, y: from.y + 30}, {x: to.x + 110, y: to.y + 40}, {x: to.x + 112, y: to.y + 18}], {ms: 1300});
  d.sfx('tick');
  await d.sleep(350);
  if ((await order(d)).join() !== 'map,chart,table') throw new Error('the drag did not move the map above the chart: ' + await order(d));
  await vo4;

  // 4. Every width at once, then each one.
  const vo5 = sayOver(d, 'n5');
  await bclick(d, B(d, '.bar [data-bp="*"]'), {after: 1500});
  await bclick(d, B(d, '.bar [data-bp="base"]'), {after: 1500});
  await bclick(d, B(d, '.bar [data-bp="desktop"]'), {after: 900});
  d.mark('planned');
  await d.sleep(2600);
  await vo5;

  // 5. Send to AI: saved in the project, the request in agnt's panel.
  const vo6 = sayOver(d, 'n6');
  await bclick(d, B(d, '.bar button', {hasText: 'Send to AI'}));
  await boardToast(d, /build request is in the agnt panel/);
  await d.sleep(1200);
  await vo6;
  await send(d);

  // 6. The AI reads the request and the board.
  const vo7 = sayOver(d, 'n7');
  const pm = await panelMessage(d, (m) => m.message.includes(`"${NAME}"`));
  const dir = path.join(await proxyPath(d.env), '.agnt', 'designs');
  const files = fs.readdirSync(dir).filter((f) => f.startsWith(SLUG + '.')).sort();
  for (const f of [SLUG + '.html', SLUG + '.json']) if (!files.includes(f)) throw new Error('the board was not saved: ' + files);
  if (!pm.message.includes(`.agnt/designs/${SLUG}.html`)) throw new Error('the request does not name the board: ' + pm.message);
  const doc = JSON.parse(fs.readFileSync(path.join(dir, SLUG + '.json'), 'utf8'));
  const main = find(doc.root, (n) => n.name === 'Main'), statsNode = find(doc.root, (n) => n.name === 'Stats');
  const blocks = main.children.map((c) => c.stencil || c.name.toLowerCase());
  if (blocks.join() !== 'header,stats,map,chart,table') throw new Error('unexpected block order in the saved board: ' + blocks);
  const want = [375, 768, 1280].map((width) => ({width, page: colsAt(doc, doc.root, width), stats: colsAt(doc, statsNode, width), order: blocks}));
  const show = laneLog(d);
  await d.lane(700, {reflow: false});
  await show({t: 'call', s: 'proxylog  panel_message'}, {t: 'user', s: cut(pm.message.split('\n')[0], 92)});
  await d.sleep(600);
  await show({t: 'call', s: `Read .agnt/designs/${SLUG}.json`}, {t: 'ok', s: blocks.join(' · ')}, ...want.map((w) => ({t: 'out', s: `${w.width}px  page ${w.page} col · stats ${w.stats}`})));
  await vo7;

  // 7. The build, in the app's own look.
  const res = await fetch(new URL('/api/bookings', d.env.PROXY_URL));
  if (!res.ok) throw new Error('GET /api/bookings → ' + res.status);
  const data = await res.json();
  const sidebar = find(doc.root, (n) => n.stencil === 'sidebar');
  if (!sidebar) throw new Error('the board has no sidebar');
  const menu = ['Bookings', 'Bikes', 'Customers', 'Repairs', 'Settings'];
  const max = Math.max(...data.hours.map((h) => h.n));
  const page = `<main><div class="desk">
  <nav class="menu">${menu.map((m, i) => `<a${i ? '' : ' class="on"'} href="#">${m}</a>`).join('')}</nav>
  <div class="col">
    <div class="head" data-block="header"><h1>Today's bookings</h1><input type="search" aria-label="Search bookings" placeholder="Search"></div>
    <div class="stats" data-block="stats">${data.stats.map((s) => `<div class="stat"><b>${s.value}</b>${esc(s.name)}</div>`).join('')}</div>
    <div class="map" data-block="map">${data.stands.map((s) => `<span style="left:${s.x}%;top:${s.y}%">${esc(s.name)} · ${s.free} free</span>`).join('')}</div>
    <div class="chart" data-block="chart">${data.hours.map((h) => `<i style="height:${Math.round(100 * h.n / max)}%"><em>${h.h}</em></i>`).join('')}</div>
    <table class="list" data-block="table"><tr><th>Customer</th><th>Bike</th><th>Due back</th></tr>${data.rows.map((r) => `<tr><td>${esc(r.who)}</td><td>${esc(r.bike)}</td><td>${r.due}</td></tr>`).join('')}</table>
  </div>
</div></main>`;
  const html = path.join(APP, 'index.html');
  fs.writeFileSync(html, swap(fs.readFileSync(html, 'utf8'), [['<main>\n  <p class="empty">Bookings page: nothing here yet.</p>\n</main>', page]]));
  fs.appendFileSync(path.join(APP, 'styles.css'), `/* The bookings page, from the board .agnt/designs/${SLUG}.json */
main { container: desk / inline-size; }
.desk { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; padding: 16px 24px; }
.menu { display: flex; flex-wrap: wrap; gap: 4px; align-content: start; }
.menu a { padding: 8px 12px; border-radius: 6px; color: var(--soft); text-decoration: none; }
.menu a.on { background: #dfe6ff; color: var(--blue); font-weight: 600; }
.col { display: grid; gap: 14px; min-width: 0; }
.head { display: flex; justify-content: space-between; align-items: center; gap: 16px; }
.head h1 { margin: 0; font-size: 28px; }
.head input { width: 200px; min-width: 0; padding: 8px 12px; border: 1px solid var(--line); border-radius: 6px; font: inherit; }
.stats { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.stat { padding: 12px 16px; background: var(--card); border: 1px solid var(--line); border-radius: 8px; color: var(--soft); }
.stat b { display: block; font-size: 28px; line-height: 1.2; color: var(--ink); }
.map { position: relative; height: 150px; border-radius: 8px; background: linear-gradient(168deg, #dcebd9 0 52%, #bcd9f2 52.5%); }
.map span { position: absolute; transform: translate(-50%, -50%); padding: 4px 10px; border-radius: 99px; background: var(--coral); color: #2b0c04; font-size: 13px; font-weight: 600; white-space: nowrap; }
.chart { display: flex; align-items: flex-end; gap: 10px; height: 130px; padding: 12px 16px 28px; background: var(--card); border: 1px solid var(--line); border-radius: 8px; }
.chart i { position: relative; flex: 1; border-radius: 4px 4px 0 0; background: var(--blue); }
.chart em { position: absolute; left: 0; right: 0; bottom: -22px; text-align: center; font: 12px "Noto Sans", sans-serif; color: var(--soft); }
.list { width: 100%; border-collapse: collapse; background: var(--card); }
.list th, .list td { padding: 9px 14px; text-align: left; border-bottom: 1px solid var(--line); }
@container desk (min-width: 768px) { .stats { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
@container desk (min-width: 1024px) { .desk { grid-template-columns: 220px minmax(0, 1fr); } .menu { display: grid; } }
`);
  await show({t: 'call', s: 'Edit index.html  styles.css'}, {t: 'ok', s: '+ menu, stats, map, chart, bookings'}, {t: 'ok', s: '+ @container 768px · 1024px'});
  await d.sleep(1100);
  await d.unhud();
  await d.lane(0, {ms: 450});
  await d.cf().evaluate(() => window.__devtool_board.close());
  await reload(d);
  await d.cf().waitForSelector('.desk', {timeout: 8000});
  d.mark('built');
  d.beat('built');
  d.sfx('chime');
  const vo8 = sayOver(d, 'n8');
  await d.push('.col', {scale: 1.03, ms: 2600, pad: 40});
  await vo8;
  await d.unfocus({ms: 400});

  // 8. The same widths, measured on the built page, while the window narrows.
  const vo9 = sayOver(d, 'n9');
  const got = await execJSON(d, MEASURE);
  console.log('  board', JSON.stringify(want), '\n  page ', JSON.stringify(got));
  for (const [i, w] of want.entries()) {
    const g = got[i];
    if (g.page !== w.page || g.stats !== w.stats || g.order.join() !== w.order.join()) throw new Error(`at ${w.width}px the page differs from the board: ` + JSON.stringify([w, g]));
  }
  const check = laneLog(d);
  await d.lane(760, {ms: 1100, fit: 'reflow'});
  for (const g of got) { await check({t: 'ok', s: `${g.width}px  page ${g.page} col · stats ${g.stats}  same as the board`}); await d.sleep(700); }
  const pane = await d.cf().evaluate(() => ({w: innerWidth, page: getComputedStyle(document.querySelector('.desk')).gridTemplateColumns.split(' ').length}));
  if (pane.page !== 1) throw new Error('narrowing the window did not move the menu to the top: ' + JSON.stringify(pane));
  await vo9;
  const vo10 = sayOver(d, 'n10a', {breathMs: 0});
  await d.unhud();
  await d.lane(0, {ms: 600});
  await d.push('.col', {scale: 1.03, ms: 2200, pad: 40});
  await vo10;
  d.mark('tagline');
  await d.sleep(600);
}
