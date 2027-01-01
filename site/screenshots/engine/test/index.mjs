// Entry point so `node --test site/screenshots/engine/test/` (which resolves
// a directory to its package main) loads the whole suite. `node --test` from this
// directory with no path argument also discovers the *.test.mjs files directly.
// First: every temp file this file makes goes in a sandbox removed at exit.
import './tmp.mjs';
import fs from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import './schema.test.mjs';
import './narration-gating.test.mjs';
import './final-mux.test.mjs';
import './assembly-cache.test.mjs';
import './inspect.test.mjs';
import './publish.test.mjs';
import './injection-settle.test.mjs';
import './walkthrough-drive.test.mjs';
import './tmp.test.mjs';
import './chromium-launch.test.mjs';
import './stagecraft.test.mjs';
import './stage-pictures.test.mjs';
import './screencast.test.mjs';
import './card-brand.test.mjs';
import './audio.test.mjs';
import './pacing.test.mjs';
import './ff-threads.test.mjs';
import './tts-minimax.test.mjs';
import './tts-retry.test.mjs';
import './edge-tts-run.test.mjs';
import './keep-narration.test.mjs';
import './driver-frames.test.mjs';
import './daemon-progress.test.mjs';
import './procs.test.mjs';
import './endat-keep.test.mjs';
import './ready-waits.test.mjs';
import './cue-spelling.test.mjs';
import './fit-words.test.mjs';
import './spoken-ids.test.mjs';
import './filmcut.test.mjs';

test('every test file is listed above, so none is silently skipped', () => {
  const listed = fs.readFileSync(import.meta.filename, 'utf8');
  const missing = fs.readdirSync(import.meta.dirname).filter((f) => f.endsWith('.test.mjs') && !listed.includes(`'./${f}'`));
  assert.deepEqual(missing, []);
});
