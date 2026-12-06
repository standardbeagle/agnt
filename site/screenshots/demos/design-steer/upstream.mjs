// Upstream for design-steer: the Lumen Studio showcase (Lumenfold Fold One launch page),
// served from a per-demo working copy (out/.work/app) seeded from the showcase
// stage 02-design-mode, so the scripted AI's runtime source edits never touch
// site/screenshots/showcase/lumen-studio. The showcase upstream re-reads APP_DIR
// on every request (no-store), so an edit shows on the next reload. The
// segment's setup() resets the copy again before each take. Loopback only;
// PORT comes from the engine.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SHOWCASE = path.resolve(here, '..', '..', 'showcase', 'lumen-studio');
export const WORK = path.join(here, 'out', '.work', 'app');

export function resetWorkCopy(stage = '02-design-mode') {
  fs.rmSync(WORK, {recursive: true, force: true});
  fs.mkdirSync(WORK, {recursive: true});
  fs.cpSync(path.join(SHOWCASE, 'stages', stage), WORK, {recursive: true});
  return WORK;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  resetWorkCopy();
  process.env.APP_DIR = WORK;
  await import(pathToFileURL(path.join(SHOWCASE, 'upstream.mjs')).href);
}
