// Per-demo upstream for live-sketch: the Tidepool Finance showcase upstream
// (fixed /api/* data), run from this demo's working copy (seed.mjs) so it
// serves the copy's app/. PORT comes from the engine (demo.json's waitFor).
// Loopback only.
import path from 'node:path';
import {seed, WORK} from './seed.mjs';

seed({upstream: true});
await import(path.join(WORK, 'upstream.mjs'));
