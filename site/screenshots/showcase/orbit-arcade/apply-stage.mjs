// Apply one story beat to the live sources: copies stages/<name>/* over app/
// (app/amazing/ is left alone). `node apply-stage.mjs 00-meh` resets the demo.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const name = process.argv[2];
const stages = fs.readdirSync(path.join(here, 'stages')).sort();
if (!stages.includes(name)) { console.error(`usage: node apply-stage.mjs <${stages.join('|')}>`); process.exit(2); }
// Drop live files that a later stage added but this one does not have.
const keep = new Set(fs.readdirSync(path.join(here, 'stages', name)));
for (const f of fs.readdirSync(path.join(here, 'app'))) {
  const p = path.join(here, 'app', f);
  if (fs.statSync(p).isFile() && !keep.has(f)) fs.rmSync(p);
}
for (const f of keep) fs.copyFileSync(path.join(here, 'stages', name, f), path.join(here, 'app', f));
console.log(`applied ${name}: ${[...keep].join(', ')}`);
