// Per-demo upstream for sketch-build: the Lumen Studio showcase upstream
// (deterministic /api/catalog), serving this demo's working copy of the app
// (seed.mjs) instead of the showcase's own sources. PORT comes from the
// engine (the port in demo.json's waitFor). Loopback only.
import path from 'node:path';
import {seed, SHOWCASE, APP} from './seed.mjs';

seed();
process.env.APP_DIR = APP;            // absolute: wins over the showcase's 'app'
process.env.HERO_DELAY_MS = '0';      // the hero is far above the fold here
await import(path.join(SHOWCASE, 'upstream.mjs'));
