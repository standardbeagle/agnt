// Per-demo upstream for debug-to-e2e: the Pulse Ops showcase (Kestrel Grid
// ops console, ../../showcase/pulse-ops) at its first, broken stage.
//
// Two copies of the app, both made fresh on every start so a take never
// touches the showcase sources:
//   out/live/app   served on PORT       the working copy the scripted AI edits
//   out/live/orig  served on PORT+100   the original, untouched — the e2e
//                                      tests run against it to prove they
//                                      fail on the bug they were written for
// Each copy is served by the showcase's own upstream (deterministic
// telemetry, files re-read on every request), run as a child with APP_DIR.
//
// Two small changes to the copies, outside the story's bugs: the charts get a
// fluid width (the meh app's fixed 560px charts are a phone-width bug the
// pulse-ops responsive beat owns, and they overflow at this demo's 1536px
// layout), and a site pin gets a click handler that selects it, so a click
// that lands has something to show. Loopback only; PORT comes from the engine.
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8050;
const SHOW = path.resolve(here, '..', '..', 'showcase', 'pulse-ops');
const LIVE = path.join(here, 'out', 'live');

const patch = (file, from, to) => {
  const src = fs.readFileSync(file, 'utf8');
  if (!src.includes(from)) throw new Error(`upstream patch: ${path.basename(file)} has no ${JSON.stringify(from.slice(0, 60))}`);
  fs.writeFileSync(file, src.replace(from, to));
};

const makeCopy = (dir) => {
  fs.rmSync(dir, {recursive: true, force: true});
  fs.mkdirSync(dir, {recursive: true});
  for (const f of ['index.html', 'styles.css', 'app.js']) fs.copyFileSync(path.join(SHOW, 'stages', '00-meh', f), path.join(dir, f));
  patch(path.join(dir, 'styles.css'), '.chart { width: 560px; height: 132px; display: block; }', '.chart { width: 100%; height: 132px; display: block; }');
  patch(path.join(dir, 'styles.css'), '.pin.degraded { border-color: #ff6b72; color: #ff9aa0; }',
    '.pin.degraded { border-color: #ff6b72; color: #ff9aa0; }\n.pin.selected { background: #ffb547; border-color: #ffb547; color: #06101a; }');
  patch(path.join(dir, 'app.js'), 'let sites = [];', 'let sites = [];\nlet selected = \'\';');
  patch(path.join(dir, 'app.js'), "`<button class=\"pin ${st[s.id]?.status === 'degraded' ? 'degraded' : ''}\"",
    "`<button class=\"pin ${st[s.id]?.status === 'degraded' ? 'degraded' : ''} ${s.name === selected ? 'selected' : ''}\"");
  patch(path.join(dir, 'app.js'), "$('#open-incidents').addEventListener",
    "$('#pins').addEventListener('click', (e) => {\n  const pin = e.target.closest('.pin');\n  if (!pin) return;\n  selected = pin.textContent;\n  document.querySelectorAll('.pin').forEach((p) => p.classList.toggle('selected', p === pin));\n});\n$('#open-incidents').addEventListener");
};

makeCopy(path.join(LIVE, 'app'));
makeCopy(path.join(LIVE, 'orig'));
fs.rmSync(path.join(LIVE, 'tests'), {recursive: true, force: true});

const kids = [];
const serve = (port, dir) => {
  const c = spawn(process.execPath, [path.join(SHOW, 'upstream.mjs')], {env: {...process.env, PORT: String(port), APP_DIR: dir}, stdio: 'inherit'});
  c.on('exit', (code) => { if (code) { console.error(`pulse-ops upstream :${port} exited ${code}`); process.exit(1); } });
  kids.push(c);
};
serve(PORT, path.join(LIVE, 'app'));
serve(PORT + 100, path.join(LIVE, 'orig'));
const down = () => { for (const c of kids) { try { c.kill('SIGTERM'); } catch { /* gone */ } } };
process.on('exit', down);
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { down(); process.exit(0); });
