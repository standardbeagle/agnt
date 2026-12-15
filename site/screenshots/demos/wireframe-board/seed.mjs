// The demo app for wireframe-board: an invented bike shop that has no website
// yet, only an empty index.html and its details in data/shop.json. seed() copies
// app/ into a working copy (out/.work/project/app), so the scripted AI's source
// edits never touch the originals.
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
