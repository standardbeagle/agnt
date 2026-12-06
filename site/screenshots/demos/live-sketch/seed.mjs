// The demo app for live-sketch: the Tidepool Finance showcase (Maren's
// personal finance dashboard) at its 02-tide beat, where the Goals panel is
// still an empty state. seed() copies the showcase upstream and that stage
// into a per-demo working copy (out/.work/tidepool), so the scripted AI's
// source edits never touch the showcase sources. The copied upstream serves
// out/.work/tidepool/app and re-reads it on every request.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SHOWCASE = path.resolve(here, '..', '..', 'showcase', 'tidepool-finance');
export const WORK = path.join(here, 'out', '.work', 'tidepool');
export const APP = path.join(WORK, 'app');
export const STAGE = '02-tide';
// The beat the scripted AI builds toward (its goals.js / goals.css).
export const GOALS_STAGE = path.join(SHOWCASE, 'stages', '03-goals');

export function seed({upstream = false} = {}) {
  const src = path.join(SHOWCASE, 'stages', STAGE);
  fs.rmSync(APP, {recursive: true, force: true});
  fs.mkdirSync(APP, {recursive: true});
  fs.mkdirSync(path.join(WORK, 'stages'), {recursive: true});
  for (const f of fs.readdirSync(src)) fs.copyFileSync(path.join(src, f), path.join(APP, f));
  if (upstream) fs.copyFileSync(path.join(SHOWCASE, 'upstream.mjs'), path.join(WORK, 'upstream.mjs'));
}
