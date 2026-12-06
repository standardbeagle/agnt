// The demo app for sketch-build: the Lumen Studio showcase (Lumenfold's
// "Fold One" launch page) at its 02-design-mode beat, where Pricing is still a
// dashed "TODO: pricing tiers" box. seed() copies that stage into a per-demo
// working copy (out/.work/lumen/app), so the scripted AI's source edits never
// touch the showcase sources; the upstream serves the working copy and
// re-reads it on every request.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SHOWCASE = path.resolve(here, '..', '..', 'showcase', 'lumen-studio');
export const APP = path.join(here, 'out', '.work', 'lumen', 'app');
export const STAGE = '02-design-mode';

export function seed() {
  const src = path.join(SHOWCASE, 'stages', STAGE);
  fs.rmSync(APP, {recursive: true, force: true});
  fs.mkdirSync(APP, {recursive: true});
  for (const f of fs.readdirSync(src)) fs.copyFileSync(path.join(src, f), path.join(APP, f));
}
