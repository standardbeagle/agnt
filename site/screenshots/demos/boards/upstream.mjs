// Per-demo upstream for boards: the Lumen Studio showcase upstream serving
// this demo's working copy (seed.mjs). PORT comes from the engine (the port
// in demo.json's waitFor). Loopback only.
import path from 'node:path';
import {seed, SHOWCASE, APP} from './seed.mjs';

seed();
process.env.APP_DIR = APP;
process.env.HERO_DELAY_MS = '0';
await import(path.join(SHOWCASE, 'upstream.mjs'));
