// The demo app for feature-flow: the finished Lumen Studio launch page (stage
// 04-amazing) with a Shop mega menu, as in the boards demo, and a small
// ticket tracker beside it. seed() copies the stage into a per-demo working
// copy (out/.work/project/app) so the scripted AI's source edits never touch
// the showcase, and resets the tracker's one ticket.
//
// The Shop menu here is a <details> element, not a script: the demo link the
// AI publishes serves this page through agnt's public plane, which never runs
// the page's own scripts (docs/public-walkthroughs.md §9), so the menu has to
// open without them for the requester to see what was added to it.
//
// The board editor and the share belong to the proxy's project: render with a
// daemon started in out/.work/project (seed it first).
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SHOWCASE = path.resolve(here, '..', '..', 'showcase', 'lumen-studio');
export const PROJECT = path.join(here, 'out', '.work', 'project');
export const APP = path.join(PROJECT, 'app');
export const TICKETS = path.join(PROJECT, 'tickets.json');
export const STAGE = '04-amazing';

export const TICKET = {
  id: 'LUM-42',
  title: 'Launch page: reviews, Compare lamps, and a checkout',
  requester: {name: 'Maya Lind', role: 'Product'},
  status: 'Open',
  body: ['Reviews on the launch page, above the features.',
    'A Compare lamps button in the Shop menu.',
    'Pre-order should open a real checkout page.'],
};

export function seed() {
  const src = path.join(SHOWCASE, 'stages', STAGE);
  fs.rmSync(APP, {recursive: true, force: true});
  fs.rmSync(path.join(PROJECT, '.agnt'), {recursive: true, force: true});
  fs.mkdirSync(APP, {recursive: true});
  for (const f of fs.readdirSync(src)) fs.copyFileSync(path.join(src, f), path.join(APP, f));
  addMegaMenu();
  forShare();
  fs.writeFileSync(TICKETS, JSON.stringify({...TICKET, activity: [
    {who: 'Maya Lind', at: '09:12', text: 'Filed this for launch week. Shop menu and launch page, please.'},
  ]}, null, 2));
}

const MEGA_HTML = `<details class="shop"><summary class="mega-toggle">Shop</summary>
  <div class="mega" id="mega">
    <div class="mega-cols">
      <div><h4>Lamps</h4><a href="#pricing">Fold One <span>$289</span></a><a href="#pricing">Fold Pro <span>$389</span></a><a href="#pricing">Studio Kit <span>$689</span></a></div>
      <div><h4>Shades</h4><a href="#configure">Dome</a><a href="#configure">Cone</a><a href="#configure">Drum</a></div>
      <div><h4>Explore</h4><a href="#features">How it folds</a><a href="#">Care guide</a><a href="#">Journal</a></div>
    </div>
    <div class="mega-foot"><span>Free shipping · 30-night trial</span></div>
  </div></details>`;

const MEGA_CSS = `/* Shop mega menu: a <details>, so it opens without script. */
.shop > summary { list-style: none; }
.shop > summary::-webkit-details-marker { display: none; }
.mega-toggle { font-size: var(--t-14); color: var(--bone-2); cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
.mega-toggle::after { content: ""; width: 6px; height: 6px; border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; transform: rotate(45deg) translateY(-2px); }
.shop[open] > .mega-toggle { color: var(--bone); }
.mega { position: absolute; top: calc(100% - 4px); left: 56px; right: 56px; background: var(--ink-1); border: 1px solid var(--line); border-radius: var(--r); padding: 28px 32px 0; box-shadow: 0 24px 60px rgba(0,0,0,.45); }
.mega-cols { display: grid; grid-template-columns: repeat(3, 1fr); gap: 32px; }
.mega h4 { margin: 0 0 12px; font: 500 var(--t-14) var(--sans); color: var(--bone-2); }
.mega-cols a { display: flex; justify-content: space-between; padding: 8px 0; color: var(--bone); text-decoration: none; border-bottom: 1px solid var(--line); }
.mega-cols a span { color: var(--brass); }
.mega-foot { display: flex; align-items: center; justify-content: space-between; min-height: 76px; margin-top: 20px; border-top: 1px solid var(--line); color: var(--bone-2); font-size: var(--t-14); }
`;

// On the dev server the page's scripts run, so Escape closes the menu too.
const MEGA_JS = `document.querySelector('#hero-lamp')?.style.setProperty('background', 'none'); // the script draws the lamp
const shop = document.querySelector('details.shop');
addEventListener('keydown', (e) => { if (e.key === 'Escape' && shop && shop.open) shop.open = false; });
`;

// The demo link serves the page under agnt's public policy: no page scripts, and
// fonts only from files. So the font is a file here, and a still of the lamp
// (hero-lamp.webp, its canvas captured) stands in until the script draws it.
function forShare() {
  const file = path.join(APP, 'styles.css');
  let css = fs.readFileSync(file, 'utf8');
  const embedded = /url\(data:font\/woff2;base64,[^)]*\)/g;
  if ((css.match(embedded) || []).length !== 1) throw new Error('seed: expected one embedded font in the showcase CSS');
  css = css.replace(embedded, 'url(jost.woff2)') + '\n.hero-canvas { background: url(hero-lamp.webp) center / cover no-repeat; }\n';
  fs.writeFileSync(file, css);
  fs.copyFileSync(path.join(SHOWCASE, 'fonts', 'jost.woff2'), path.join(APP, 'jost.woff2'));
  fs.copyFileSync(path.join(here, 'hero-lamp.webp'), path.join(APP, 'hero-lamp.webp'));
}

function addMegaMenu() {
  const file = path.join(APP, 'index.html');
  let html = fs.readFileSync(file, 'utf8');
  const links = '<nav class="links"><a href="#features">Design</a>';
  if (html.split(links).length !== 2) throw new Error('seed: the nav changed in the showcase; update addMegaMenu');
  html = html.replace(links, '<nav class="links">' + MEGA_HTML + '<a href="#features">Design</a>');
  html = html.replace('<link rel="stylesheet" href="styles.css">', '<link rel="stylesheet" href="styles.css">\n<link rel="stylesheet" href="mega.css">');
  html = html.replace('<script type="module" src="app.js"></script>', '<script type="module" src="app.js"></script>\n<script type="module" src="mega.js"></script>');
  fs.writeFileSync(file, html);
  fs.writeFileSync(path.join(APP, 'mega.css'), MEGA_CSS);
  fs.writeFileSync(path.join(APP, 'mega.js'), MEGA_JS);
}
