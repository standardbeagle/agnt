// The demo app for board-on-page: the staff site of an invented bike hire
// shop, a small React app whose routes are the files in src/pages. seed()
// copies app/ into a working copy (out/.work/project/app), so neither the
// user's new page nor the scripted AI's edits touch the originals.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT = path.join(here, 'out', '.work', 'project');
export const APP = path.join(PROJECT, 'app');

export function seed() {
  fs.rmSync(APP, {recursive: true, force: true});
  fs.rmSync(path.join(PROJECT, '.agnt'), {recursive: true, force: true});
  fs.cpSync(path.join(here, 'app'), APP, {recursive: true});
}
