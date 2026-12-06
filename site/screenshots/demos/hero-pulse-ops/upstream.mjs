// Upstream for the hero-pulse-ops film: the Pulse Ops showcase app, served from
// a per-demo working copy (out/.work/app) so the scripted AI's runtime source
// edits never touch site/screenshots/showcase/pulse-ops/app. The showcase
// upstream reads APP_DIR on every request (no-store), so an edit shows on the
// next reload. The segment's setup() resets the copy again before each take.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SHOWCASE = path.resolve(here, '..', '..', 'showcase', 'pulse-ops');
const WORK = path.join(here, 'out', '.work', 'app');

export function resetWorkCopy() {
  fs.rmSync(WORK, {recursive: true, force: true});
  fs.mkdirSync(WORK, {recursive: true});
  fs.cpSync(path.join(SHOWCASE, 'stages', '00-meh'), WORK, {recursive: true});
  fs.cpSync(path.join(SHOWCASE, 'app', 'amazing'), path.join(WORK, 'amazing'), {recursive: true});
  return WORK;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  resetWorkCopy();
  process.env.APP_DIR = WORK;
  await import(pathToFileURL(path.join(SHOWCASE, 'upstream.mjs')).href);
}
