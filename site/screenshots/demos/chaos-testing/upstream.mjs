// Upstream for the chaos-testing demo: the Pulse Ops showcase console
// (site/screenshots/showcase/pulse-ops), served from a per-demo copy so the
// scripted AI's runtime edits never touch the showcase sources. On start the
// copy is reset to the showcase's 01-layout stage: the console that still says
// LIVE when telemetry fails. Loopback only; PORT comes from the engine.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SHOWCASE = path.resolve(here, '../../showcase/pulse-ops');
export const APP = path.join(here, 'app');
export function resetApp() {
  fs.mkdirSync(APP, {recursive: true});
  const src = path.join(SHOWCASE, 'stages', '01-layout');
  for (const f of fs.readdirSync(src)) fs.copyFileSync(path.join(src, f), path.join(APP, f));
  fitFilmZoom(path.join(APP, 'styles.css'));
}

// The demo runs at uiZoom 1.5, so the page is 1280 CSS px wide and the content
// column is ~620 px: the showcase's 4 × 190 px tiles and 560 px charts would
// spill under the event feed. That spill is an artefact of the zoom, not this
// demo's bug, and nothing in the video names it, so make them fit the column
// (as they do at 1920 px). Fails loud if the showcase CSS drifts.
const FIT = [
  ['grid-template-columns: repeat(4, minmax(190px, 1fr));', 'grid-template-columns: repeat(4, minmax(0, 1fr));'],
  ['.chart { width: 560px;', '.chart { width: 100%;'],
];
function fitFilmZoom(file) {
  let css = fs.readFileSync(file, 'utf8');
  for (const [from, to] of FIT) {
    if (!css.includes(from)) throw new Error(`chaos-testing upstream: showcase styles.css no longer has "${from}"; update FIT`);
    css = css.replace(from, to);
  }
  fs.writeFileSync(file, css + NARROW);
}
// With the terminal lane open the page is ~850 CSS px wide, where four tiles
// beside two fixed columns clip their own numbers.
const NARROW = `
@media (max-width: 1100px) {
  .brand-sub, .avatar { display: none; }
  .pin { font-size: 12px; padding: 2px 4px; }
  .shell { grid-template-columns: 150px minmax(0, 1fr) 250px; gap: 16px; padding: 16px; }
  .tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
`;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  resetApp();
  process.env.PORT = process.env.PORT || '8041';
  process.env.APP_DIR = APP;
  await import(path.join(SHOWCASE, 'upstream.mjs'));
}
