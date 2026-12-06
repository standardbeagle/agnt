// Upstream for vhs-spiral: the Orbit Arcade showcase lobby
// (../../showcase/orbit-arcade) at its first, broken stage, where a
// decorative sheen (.glare) lies over the hero card and eats every click on
// "Join lobby". The showcase's own upstream and a fresh copy of the 00-meh
// sources are placed in out/live/ on every start, so the blind rounds' edits
// and the measured fix land in a working copy and never touch the showcase.
// Loopback only; PORT comes from the engine.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SHOW = path.resolve(here, '..', '..', 'showcase', 'orbit-arcade');
const LIVE = path.join(here, 'out', 'live');
fs.rmSync(LIVE, {recursive: true, force: true});
fs.mkdirSync(path.join(LIVE, 'app'), {recursive: true});
for (const f of ['index.html', 'styles.css', 'app.js']) fs.copyFileSync(path.join(SHOW, 'stages', '00-meh', f), path.join(LIVE, 'app', f));
// Pristine copies for "restore the original" between the acts.
fs.cpSync(path.join(LIVE, 'app'), path.join(LIVE, 'orig'), {recursive: true});
fs.copyFileSync(path.join(SHOW, 'upstream.mjs'), path.join(LIVE, 'upstream.mjs'));
process.env.PORT = process.env.PORT || '8049';
await import(pathToFileURL(path.join(LIVE, 'upstream.mjs')).href);
