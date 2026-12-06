// Upstream for the hero-tidepool film: the Tidepool Finance showcase app run
// from a per-demo copy (out/.work/tidepool: its upstream.mjs, app/ reset to the
// meh stage, and stages/), so the scripted AI's runtime source edits never
// touch site/screenshots/showcase/tidepool-finance. The showcase upstream reads
// app/ next to itself on every request (no-store) and keeps its real backend
// fault switch (POST /__fault). The segment's setup() resets app/ per take.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SHOWCASE = path.resolve(here, '..', '..', 'showcase', 'tidepool-finance');
export const ROOT = path.join(here, 'out', '.work', 'tidepool');
export const APP = path.join(ROOT, 'app');

// Put stage <name>'s files in app/ (dropping files the stage does not have;
// app/amazing/ stays). Returns the file names written.
export function applyStage(name) {
  const src = path.join(ROOT, 'stages', name);
  const keep = fs.readdirSync(src);
  for (const f of fs.readdirSync(APP)) {
    const p = path.join(APP, f);
    if (fs.statSync(p).isFile() && !keep.includes(f)) fs.rmSync(p);
  }
  for (const f of keep) fs.copyFileSync(path.join(src, f), path.join(APP, f));
  return keep;
}

export function resetWorkCopy() {
  fs.mkdirSync(ROOT, {recursive: true});
  fs.copyFileSync(path.join(SHOWCASE, 'upstream.mjs'), path.join(ROOT, 'upstream.mjs'));
  fs.rmSync(path.join(ROOT, 'stages'), {recursive: true, force: true});
  fs.cpSync(path.join(SHOWCASE, 'stages'), path.join(ROOT, 'stages'), {recursive: true});
  fs.rmSync(APP, {recursive: true, force: true});
  fs.mkdirSync(APP, {recursive: true});
  fs.cpSync(path.join(SHOWCASE, 'app', 'amazing'), path.join(APP, 'amazing'), {recursive: true});
  applyStage('00-meh');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  resetWorkCopy();
  await import(pathToFileURL(path.join(ROOT, 'upstream.mjs')).href);
}
