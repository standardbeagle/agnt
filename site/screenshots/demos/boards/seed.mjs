// The demo app for boards: the finished Lumen Studio launch page (stage
// 04-amazing), plus a Shop mega menu in the nav (this demo's working copy
// only; the showcase has none). Its Pre-order button has no checkout to go
// to. seed() copies the stage into a per-demo working copy
// (out/.work/project/app) so the scripted AI's source edits never touch the
// showcase; the upstream serves the working copy and re-reads it on every
// request. The mega menu opens on click and stays open until its toggle or
// Escape closes it, so it can be sketched over. The board editor saves
// into the proxy's project directory. The engine starts the proxy without a
// project, so that is the daemon's working directory: render with a daemon
// started in out/.work/project (seed it first), and boards land in
// out/.work/project/.agnt/designs.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SHOWCASE = path.resolve(here, '..', '..', 'showcase', 'lumen-studio');
export const PROJECT = path.join(here, 'out', '.work', 'project');
export const APP = path.join(PROJECT, 'app');
export const STAGE = '04-amazing';

export function seed() {
  const src = path.join(SHOWCASE, 'stages', STAGE);
  fs.rmSync(APP, {recursive: true, force: true});
  fs.rmSync(path.join(PROJECT, '.agnt'), {recursive: true, force: true});
  fs.mkdirSync(APP, {recursive: true});
  for (const f of fs.readdirSync(src)) fs.copyFileSync(path.join(src, f), path.join(APP, f));
  addMegaMenu();
}

const MEGA_HTML = `
  <div class="mega" id="mega" hidden>
    <div class="mega-cols">
      <div><h4>Lamps</h4><a href="#pricing">Fold One <span>$289</span></a><a href="#pricing">Fold Pro <span>$389</span></a><a href="#pricing">Studio Kit <span>$689</span></a></div>
      <div><h4>Shades</h4><a href="#configure">Dome</a><a href="#configure">Cone</a><a href="#configure">Drum</a></div>
      <div><h4>Explore</h4><a href="#features">How it folds</a><a href="#">Care guide</a><a href="#">Journal</a></div>
    </div>
    <div class="mega-foot"><span>Free shipping · 30-night trial</span></div>
  </div>`;

const MEGA_CSS = `/* Shop mega menu */
.mega-toggle { background: none; border: 0; padding: 0; font: inherit; font-size: var(--t-14); color: var(--bone-2); cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
.mega-toggle::after { content: ""; width: 6px; height: 6px; border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; transform: rotate(45deg) translateY(-2px); }
.mega-toggle[aria-expanded="true"] { color: var(--bone); }
.mega { position: absolute; top: calc(100% - 4px); left: 56px; right: 56px; background: var(--ink-1); border: 1px solid var(--line); border-radius: var(--r); padding: 28px 32px 0; box-shadow: 0 24px 60px rgba(0,0,0,.45); }
.mega[hidden] { display: none; }
.mega-cols { display: grid; grid-template-columns: repeat(3, 1fr); gap: 32px; }
.mega h4 { margin: 0 0 12px; font: 600 var(--t-12) var(--sans); letter-spacing: .12em; text-transform: uppercase; color: var(--bone-2); }
.mega-cols a { display: flex; justify-content: space-between; padding: 8px 0; color: var(--bone); text-decoration: none; border-bottom: 1px solid var(--line); }
.mega-cols a span { color: var(--brass); }
.mega-foot { display: flex; align-items: center; justify-content: space-between; min-height: 76px; margin-top: 20px; border-top: 1px solid var(--line); color: var(--bone-2); font-size: var(--t-14); }
`;

const MEGA_JS = `// Shop mega menu: the toggle opens and closes it; Escape closes it.
const toggle = document.querySelector('.mega-toggle');
const mega = document.getElementById('mega');
const set = (open) => { mega.hidden = !open; toggle.setAttribute('aria-expanded', String(open)); };
toggle.addEventListener('click', () => set(mega.hidden));
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !mega.hidden) set(false); });
`;

function addMegaMenu() {
  const file = path.join(APP, 'index.html');
  let html = fs.readFileSync(file, 'utf8');
  const links = '<nav class="links"><a href="#features">Design</a>';
  const cta = '<a class="btn btn-primary nav-cta" href="#configure">Pre-order</a>';
  if (html.split(links).length !== 2 || html.split(cta).length !== 2) throw new Error('seed: the nav changed in the showcase; update addMegaMenu');
  html = html.replace(links, '<nav class="links"><button class="mega-toggle" type="button" aria-expanded="false" aria-controls="mega">Shop</button><a href="#features">Design</a>');
  html = html.replace(cta, cta + MEGA_HTML);
  html = html.replace('<link rel="stylesheet" href="styles.css">', '<link rel="stylesheet" href="styles.css">\n<link rel="stylesheet" href="mega.css">');
  html = html.replace('<script type="module" src="app.js"></script>', '<script type="module" src="app.js"></script>\n<script type="module" src="mega.js"></script>');
  fs.writeFileSync(file, html);
  fs.writeFileSync(path.join(APP, 'mega.css'), MEGA_CSS);
  fs.writeFileSync(path.join(APP, 'mega.js'), MEGA_JS);
}
