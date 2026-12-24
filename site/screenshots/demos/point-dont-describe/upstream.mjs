// The Pulse Ops console from this film's own working copy (out/.work/app), so
// its source edits never touch the showcase. The segment resets it per take.
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {applyEdits, beat, resetWorkCopy, serve} from '../intro/kit.mjs';

export const demoDir = path.dirname(fileURLToPath(import.meta.url));
export function reset() {
  const work = resetWorkCopy(demoDir);
  applyEdits(work, beat('01-layout')); // the drawer and pins are another film's story
  return work;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) { reset(); await serve(demoDir); }
