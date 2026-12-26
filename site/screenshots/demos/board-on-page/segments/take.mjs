// An empty page file becomes a dashboard, designed on the live page. The user
// adds src/pages/Dashboard.tsx (three lines, returns nothing) to a running
// React app; its route and menu item appear, and the page is empty inside the
// app's layout. On that page they choose Tools → Design on this page → This
// page, add tiles, a chart, a map and a table to the real content area, and
// press Send to AI. The scripted AI reads the request and the saved board, and
// writes the same file from the app's own components.
//
// The take throws unless: the page was live and empty first; the board sat in
// the app's content area at its real width; the request names the route; and
// each built tile, map, chart and table has the left edge and width, within
// MAX_OFF px, and the order, its block had on the board.
import fs from 'node:fs';
import path from 'node:path';
import {panelMessage, proxyPath, reload} from './ai.mjs';
import {seed, APP} from '../seed.mjs';
import {sayOver, closePanel, designHere, where, B, C, dock, add, bclick, fill, boardToast, send, laneLog, cut} from './hand.mjs';

const FILE = path.join(APP, 'src', 'pages', 'Dashboard.tsx');
const EMPTY = 'export default function Dashboard() {\n  return null;\n}\n';
const TILES = {'Out now': 'out', 'Due back': 'due', Free: 'free'};
const PARTS = {map: ['Stands', 'StandMap', 'stands={shop.stands}'], chart: ['Pick-ups by hour', 'HourChart', 'hours={shop.hours}'], table: ['Out today', 'BookingTable', 'rows={shop.bookings}']};
const MAX_OFF = 3;
// cue(d, id)(f): wait until the line `id` is a fraction f of the way through.
const cue = (d, id) => { const t = d.now(), ms = d.sayDurs[id] * 1000; return (f) => d.sleep(Math.max(0, t + ms * f - d.now())); };
// A dev server rebuilds before it reloads the page: wait for the new bundle.
const rebuilt = async (d) => {
  const r = await fetch(`http://127.0.0.1:${d.env.UPSTREAM_PORT || 8497}/app.js`);
  if (!r.ok) throw new Error('the app did not build: ' + (await r.text()));
};

const pageState = (d) => d.cf().evaluate(() => ({path: location.pathname, title: document.querySelector('.top h1').textContent,
  empty: document.querySelector('main').children.length === 0, menu: [...document.querySelectorAll('.side a')].map((a) => a.textContent)}));
// Where each block is drawn on the page, in reading order.
const drawnAt = (d) => d.cf().evaluate(() => [...document.getElementById('__devtool-board-spot').shadowRoot.querySelectorAll('.s-card, .s-map, .s-chart, .s-table')].map((e) => {
  const r = e.getBoundingClientRect();
  return {kind: e.className.match(/s-(card|map|chart|table)/)[1], name: e.querySelector('.s-modal-title')?.textContent, x: Math.round(r.left), w: Math.round(r.width)};
}));
const builtAt = (d) => d.cf().evaluate(() => [...document.querySelectorAll('main .stat, main .panel')].map((e) => {
  const r = e.getBoundingClientRect();
  return {kind: e.matches('.stat') ? 'card' : e.querySelector('.map') ? 'map' : e.querySelector('.chart') ? 'chart' : 'table',
    name: e.matches('.stat') ? e.lastChild.textContent : undefined, x: Math.round(r.left), w: Math.round(r.width), y: Math.round(r.top), cutOff: e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1};
}));
const sameSpots = (plan, page) => plan.length === page.length && plan.every((p, i) => p.kind === page[i].kind && p.name === page[i].name &&
  Math.abs(p.x - page[i].x) <= MAX_OFF && Math.abs(p.w - page[i].w) <= MAX_OFF && !page[i].cutOff);

const tile = (name) => `<Stat name="${name}" value={shop.counts.${TILES[name]}} />`;
// Dashboard.tsx from the saved board: its rows, their order and gaps.
const source = (root, have) => {
  // .page and .row in the app's own styles already have the board's spacing.
  const look = (n) => ({...n.style, ...n.at?.tablet, ...n.at?.desktop});   // as drawn at desktop width
  const px = (n) => [look(n).padding, look(n).gap].map((v) => parseInt(v, 10) || 0).join();
  if (px(root) !== '24,16' || root.children.some((n) => n.kind === 'frame' && px(n) !== '0,16')) throw new Error('the board has other spacing than the app: ' + JSON.stringify(root));
  const used = new Set();
  const cell = (n) => {
    if (n.stencil === 'card') {
      if (!TILES[n.text]) throw new Error('the shop has no number called ' + n.text);
      used.add('Stat');
      return `        ${tile(n.text)}`;
    }
    const [title, part, data] = PARTS[n.stencil];
    used.add('Panel'); used.add(part);
    return `        <Panel title="${title}"><${part} ${data} /></Panel>`;
  };
  const rows = root.children.map((n) => {
    if (n.kind !== 'frame') return cell(n).slice(2);
    const tiles = n.children.every((c) => c.stencil === 'card');
    const cols = tiles ? 'repeat(auto-fit, minmax(180px, 1fr))' : look(n).gridTemplateColumns;
    return `      <div className="row" style={{gridTemplateColumns: '${cols}'}}>\n${n.children.map(cell).join('\n')}\n      </div>`;
  });
  for (const c of used) if (!have.includes(c)) throw new Error('the app has no component ' + c);
  return [...used].sort().map((c) => `import ${c} from '../components/${c}';\n`).join('') +
    `import type {Shop} from '../shop';\n\nexport default function Dashboard({shop}: {shop: Shop}) {\n  return (\n    <div className="page">\n${rows.join('\n')}\n    </div>\n  );\n}\n`;
};
// The board the request names, as saved in the project.
const savedBoard = async (d, pm) => {
  const m = /\.agnt\/designs\/([a-z0-9-]+)\.html/.exec(pm.message);
  if (!m) throw new Error('the request names no board: ' + pm.message);
  const file = `.agnt/designs/${m[1]}.json`;
  return {file, doc: JSON.parse(fs.readFileSync(path.join(await proxyPath(d.env), file), 'utf8'))};
};

export async function setup(d) {
  seed();
  await d.cf().evaluate(() => history.replaceState(null, '', '/bookings'));
  await reload(d);
  await d.cf().waitForSelector('table', {timeout: 8000});
  await closePanel(d);
  await d.sleep(400);
  return {};
}

export default async function run(d) {
  const cf = d.cf();
  if ((await pageState(d)).menu.includes('Dashboard')) throw new Error('the app already has a dashboard');

  // 1. The running app, then one new file beside its other pages.
  await d.sleep(1300); // the opening line runs on over this shot
  const vo2 = sayOver(d, 'n2'), in2 = cue(d, 'n2');
  await d.push('.body', {scale: 1.04, ms: 2200, pad: 20});
  await in2(0.42);
  await d.unfocus({ms: 400});
  await d.lane(700, {ms: 600});
  const pages = () => fs.readdirSync(path.dirname(FILE)).sort();
  const listing = (added) => pages().map((f) => (f === added ? {t: 'ok', s: '+ ' + f} : {t: 'out', s: '  ' + f}));
  await d.hud([{t: 'out', s: 'src/pages/'}, ...listing()], {pos: 'lane', maxLines: 16, title: 'Your project'});
  await in2(0.68);
  fs.writeFileSync(FILE, EMPTY);
  await rebuilt(d);
  d.sfx('tick');
  await d.hud([{t: 'out', s: 'src/pages/'}, ...listing('Dashboard.tsx'), {t: 'note', s: ''}, {t: 'call', s: 'Dashboard.tsx'},
    ...fs.readFileSync(FILE, 'utf8').trimEnd().split('\n').map((s) => ({t: 'out', s}))], {pos: 'lane', maxLines: 16});
  await vo2;

  // 2. The app has a new page: open it from the app's own menu.
  await reload(d);
  const item = cf.locator('.side a', {hasText: 'Dashboard'});
  await item.waitFor({timeout: 8000});
  d.beat('route');
  const vo3 = sayOver(d, 'n3'), in3 = cue(d, 'n3');
  await in3(0.36);
  await d.click(item, {ms: 600, after: 700});
  const live = await pageState(d);
  if (live.path !== '/dashboard' || live.title !== 'Dashboard' || !live.empty) throw new Error('the new page is not live and empty: ' + JSON.stringify(live));
  await d.unhud();
  await d.lane(0, {ms: 600});
  await vo3;

  // 3. Tools → Design on this page → This page.
  const vo4 = sayOver(d, 'n4');
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'middle', holdMs: 2600, sfx: false});
  await vo4;
  const vo4b = sayOver(d, 'n4b'), in4b = cue(d, 'n4b');
  await in4b(0.26);
  await designHere(d, 'This page');
  const at = await where(d);
  const room = await cf.evaluate(() => { const m = document.querySelector('main'), s = getComputedStyle(m); return m.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight); });
  console.log('  board', JSON.stringify(at), 'content area', room);
  if (!at || !at.onPage || at.state !== 'placed' || at.target.path !== '/dashboard' || Math.abs(at.width - room) > 1) throw new Error('the board is not in the content area: ' + JSON.stringify([at, room]));
  await vo4b;
  d.beat('placed');
  const vo5 = sayOver(d, 'n5'), in5 = cue(d, 'n5');
  await in5(0.72);

  // 4. The plan: three named tiles, a map and a chart, a table.
  await bclick(d, dock(d, 'Add'), {after: 300});
  await add(d, 'Grid');
  await vo5;
  // Building three tiles takes longer than naming them: a second line covers the clicks.
  const vo6 = sayOver(d, 'n6').then(() => sayOver(d, 'n6a'));
  for (const name of ['Out now', 'Due back', 'Free']) {
    await add(d, 'Card');
    if (name === 'Out now') await bclick(d, C(d, '.s-card').first(), {after: 200});   // opens its properties
    await fill(d, B(d, '.insp input[aria-label="Text"]'), name);
  }
  const blank = async () => {   // the free part of the canvas, below the blocks: selects the page
    const f = await d.boxOf(C(d, '.frame').first());
    await d.click({x: f.x + f.width * 0.45, y: f.y + f.height - 190, width: 1, height: 1}, {ms: 280, after: 200});
  };
  await blank();
  await vo6;
  const vo6b = sayOver(d, 'n6b');
  await add(d, 'Grid');
  await bclick(d, B(d, '.insp .chip', {hasText: '2 equal'}), {ms: 300, after: 200});
  await bclick(d, B(d, 'button[aria-label="Close Properties"]'), {ms: 260, after: 150});
  await add(d, 'Chart');
  await add(d, 'Map');
  const map = await d.boxOf(C(d, '.s-map').first()), chart = await d.boxOf(C(d, '.s-chart').first());
  await vo6b;
  const vo6c = sayOver(d, 'n6c');
  await d.drag([{x: map.x + 90, y: map.y + 50}, {x: map.x + 60, y: map.y + 52}, {x: chart.x + 160, y: chart.y + 50}, {x: chart.x + 130, y: chart.y + 48}], {ms: 1000});
  d.sfx('tick');
  await d.sleep(250);
  await blank();
  await add(d, 'Table');
  await bclick(d, B(d, 'button[aria-label="Close Blocks"]'), {ms: 260, after: 300});
  await d.hideCursor();
  const plan = await drawnAt(d);
  console.log('  plan ', JSON.stringify(plan));
  if (plan.map((b) => b.name || b.kind).join() !== 'Out now,Due back,Free,map,chart,table') throw new Error('the plan is not what the voice says: ' + JSON.stringify(plan));
  await vo6c;
  d.mark('planned');
  const vo6d = sayOver(d, 'n6d');
  await d.sleep(5100); // the cold open plays this shot
  await vo6d;

  // 5. Send to AI: the request says which page the plan belongs on.
  const vo7 = sayOver(d, 'n7'), in7 = cue(d, 'n7');
  await bclick(d, dock(d, 'Send to AI'));
  await boardToast(d, /Review the request in the agnt panel/);
  await in7(0.75);
  await send(d);
  await vo7;

  // 6. The AI reads it and fills in the file the route already has.
  const vo8 = sayOver(d, 'n8'), in8 = cue(d, 'n8');
  const pm = await panelMessage(d, (m) => m.message.includes('Dashboard'));
  if (!pm.message.includes('"/dashboard"')) throw new Error('the request does not name the page: ' + pm.message);
  const {file, doc} = await savedBoard(d, pm);
  const show = laneLog(d, {title: 'Claude · via agnt'});
  await d.lane(700, {reflow: false});
  await show({t: 'call', s: 'read your message'}, {t: 'user', s: cut(pm.message.split('\n')[0], 46)}, {t: 'ok', s: `goes on ${doc.target.path}, in ${doc.target.name}`});
  await in8(0.15);
  await show({t: 'call', s: `Read ${file}`}, {t: 'ok', s: plan.map((b) => b.name || b.kind).join(' · ')});
  await in8(0.33);
  const have = fs.readdirSync(path.join(APP, 'src', 'components')).map((f) => f.replace('.tsx', '')).sort();
  await show({t: 'call', s: 'Glob src/components/*.tsx'}, {t: 'ok', s: have.join(' · ')});
  await in8(0.72);
  if (fs.readFileSync(FILE, 'utf8') !== EMPTY) throw new Error('Dashboard.tsx changed before the edit');
  const code = source(doc.root, have);
  fs.writeFileSync(FILE, code);
  await rebuilt(d);
  console.log(code);
  await show({t: 'call', s: 'Edit src/pages/Dashboard.tsx'}, {t: 'err', s: '-  return null;'},
    ...['Stat', 'StandMap', 'HourChart', 'BookingTable'].map((c) => ({t: 'ok', s: '+  ' + code.match(new RegExp(`<${c} [^>]*/>`))[0]})));
  await vo8;
  await d.unhud();
  await d.lane(0, {ms: 450});
  await reload(d);
  await cf.waitForSelector('main .stat', {timeout: 8000});
  await d.sleep(200);
  if (await where(d)) throw new Error('the board is still open over the built page');
  const page = await builtAt(d);
  console.log('  built', JSON.stringify(page));
  if (!sameSpots(plan, page)) throw new Error('the page is not where the plan was: ' + JSON.stringify([plan, page]));
  d.mark('built');
  d.sfx('chime');
  d.beat('built');
  const vo9 = sayOver(d, 'n9');
  await d.sleep(3700);
  await vo9;

  const vo12 = sayOver(d, 'n12a', {breathMs: 0});
  await d.push('main', {scale: 1.03, ms: 2200, pad: 20});
  await vo12;
  d.mark('tagline');
  await d.sleep(600);
}
