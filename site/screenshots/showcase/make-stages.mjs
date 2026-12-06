// node make-stages.mjs <app-dir>
// Rebuilds <app-dir>/stages/ from the meh sources in <app-dir>/app/ and the
// beats in <app-dir>/beats.mjs: stages/00-meh/ is the live app/ files, then
// each beat's edits are applied cumulatively. A beat with {copy:'amazing'}
// swaps in app/amazing/; an edit whose old string is '*' replaces the whole
// file ('@amazing/x' reads app/amazing/x). Every other edit must match exactly once, so a drifted
// source fails loudly instead of producing a stage the story does not describe.
// Also checks the last stage equals app/amazing/.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const dir = path.resolve(process.argv[2] || '.');
const {BEATS} = await import(pathToFileURL(path.join(dir, 'beats.mjs')).href);
const appDir = path.join(dir, 'app');
const files = () => fs.readdirSync(appDir).filter((f) => fs.statSync(path.join(appDir, f)).isFile());

let cur = Object.fromEntries(files().map((f) => [f, fs.readFileSync(path.join(appDir, f), 'utf8')]));
const write = (name, set) => {
  const d = path.join(dir, 'stages', name);
  fs.rmSync(d, {recursive: true, force: true});
  fs.mkdirSync(d, {recursive: true});
  for (const [f, s] of Object.entries(set)) fs.writeFileSync(path.join(d, f), s);
};
fs.rmSync(path.join(dir, 'stages'), {recursive: true, force: true});
write('00-meh', cur);
for (const b of BEATS) {
  if (b.copy) {
    const src = path.join(appDir, b.copy);
    cur = {...cur, ...Object.fromEntries(fs.readdirSync(src).map((f) => [f, fs.readFileSync(path.join(src, f), 'utf8')]))};
  } else {
    for (const [f, from, to] of b.edits) {
      if (from === '*') {   // whole-file replacement; '@path' reads app/<path>
        cur[f] = to.startsWith('@') ? fs.readFileSync(path.join(appDir, to.slice(1)), 'utf8') : to;
        continue;
      }
      const s = cur[f];
      const n = s.split(from).length - 1;
      if (n !== 1) throw new Error(`${b.id}: edit to ${f} matched ${n} times: ${from.slice(0, 80)}`);
      cur[f] = s.replace(from, () => to);
    }
  }
  write(b.id, cur);
  console.log('stage', b.id, b.copy ? '(copy ' + b.copy + ')' : `(${b.edits.length} edits)`);
}
const amazing = path.join(appDir, 'amazing');
for (const f of fs.readdirSync(amazing)) {
  if (cur[f] !== fs.readFileSync(path.join(amazing, f), 'utf8')) throw new Error('last stage differs from app/amazing/' + f);
}
console.log('last stage == app/amazing ✓');
