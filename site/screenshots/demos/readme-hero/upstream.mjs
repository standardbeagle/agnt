// Upstream for the README film: the Pulse Ops showcase app (Kestrel Grid),
// served from a per-demo working copy (out/.work/app) so the scripted AI's
// source edits never touch site/screenshots/showcase/. The copy adds one
// thing the README story needs: clicking a site pin opens a small site card.
// That handler works from the start; on the unfixed page the map's edge-fade
// overlay sits on top of every pin and swallows the click (agnt's
// click-interception finding), so the card only appears after the fix.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SHOWCASE = path.resolve(here, '..', '..', 'showcase', 'pulse-ops');
const WORK = path.join(here, 'out', '.work', 'app');

const PIN_CARD_JS = `
// ---- site card: click a pin to see the site --------------------------------
$('#pins').addEventListener('click', (e) => {
  const pin = e.target.closest('.pin');
  if (!pin) return;
  let card = $('#site-card');
  if (!card) { card = document.createElement('div'); card.id = 'site-card'; $('#map').appendChild(card); }
  const site = sites.find((s) => s.name === pin.textContent) || {};
  card.innerHTML = '<b>' + pin.textContent + '</b><span>' + (site.kind || 'site') + ' · ' +
    (pin.classList.contains('degraded') ? 'degraded' : 'online') + '</span>';
  card.style.left = pin.style.left;
  card.style.top = pin.style.top;
});
`;
const PIN_CARD_CSS = `
/* site card under a clicked pin */
#site-card { position: absolute; z-index: 3; transform: translate(-50%, 18px); background: #ffb547; border: 1px solid #ffb547;
  border-radius: 4px; padding: 8px 12px; box-shadow: 0 6px 16px rgba(0,0,0,.4); white-space: nowrap; pointer-events: none; }
#site-card b { display: block; color: #06101a; }
#site-card span { color: #2b2008; font-size: 14px; text-transform: capitalize; }
`;

export function resetWorkCopy() {
  fs.rmSync(WORK, {recursive: true, force: true});
  fs.mkdirSync(WORK, {recursive: true});
  fs.cpSync(path.join(SHOWCASE, 'stages', '00-meh'), WORK, {recursive: true});
  // The charts and tiles are fixed-width in the showcase and spill under the
  // event feed at this film's width. This film's story is the pins and the
  // panel, so the working copy starts with the fluid widths (the hero film
  // finds and fixes that spill on camera instead).
  const css = path.join(WORK, 'styles.css');
  let c = fs.readFileSync(css, 'utf8');
  for (const [a, b] of [['grid-template-columns: repeat(4, minmax(190px, 1fr));', 'grid-template-columns: repeat(4, minmax(0, 1fr));'],
    ['.chart { width: 560px;', '.chart { width: 100%;']]) {
    if (!c.includes(a)) throw new Error('readme-hero upstream: showcase CSS changed, cannot find ' + a);
    c = c.replace(a, b);
  }
  fs.writeFileSync(css, c);
  fs.appendFileSync(path.join(WORK, 'app.js'), PIN_CARD_JS);
  fs.appendFileSync(path.join(WORK, 'styles.css'), PIN_CARD_CSS);
  return WORK;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  resetWorkCopy();
  process.env.APP_DIR = WORK;
  await import(pathToFileURL(path.join(SHOWCASE, 'upstream.mjs')).href);
}
