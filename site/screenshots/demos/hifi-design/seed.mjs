// The demo app for hifi-design: the timetable of an invented ferry line, written for this video. seed()
// copies app/ into a working copy (out/.work/project/app), so the scripted AI's
// source edits never touch the originals.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT = path.join(here, 'out', '.work', 'project');
export const PICTURE = path.join(here, 'assets', 'harbour.webp');
export const APP = path.join(PROJECT, 'app');

export function seed() {
  fs.rmSync(APP, {recursive: true, force: true});
  fs.rmSync(path.join(PROJECT, '.agnt'), {recursive: true, force: true});
  fs.cpSync(path.join(here, 'app'), APP, {recursive: true});
  // The wireframe the video starts from, saved earlier from the board editor.
  fs.mkdirSync(path.join(PROJECT, '.agnt', 'designs'), {recursive: true});
  fs.copyFileSync(path.join(here, 'tickets.json'), path.join(PROJECT, '.agnt', 'designs', 'tickets.json'));
  // Its deck plan, uploaded earlier. The harbour picture is uploaded on camera.
  const saved = path.join(PROJECT, '.agnt', 'designs', 'assets');
  fs.mkdirSync(saved, {recursive: true});
  for (const f of fs.readdirSync(path.join(here, 'assets'))) if (f !== path.basename(PICTURE)) fs.copyFileSync(path.join(here, 'assets', f), path.join(saved, f));
}
