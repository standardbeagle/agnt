// The Figma half. An editor with a signed-in account cannot be driven from a
// take, so figma/clip.mp4 was recorded separately, by hand, in the design file
// the export was built in. It is cropped: no account, file name or address.
//
// figma/clip.json ties the clip to the film:
//   export  the slug of the export whose layers it shows. The take throws
//           unless that is the export the "send" segment saved, so a new "send"
//           take needs a new build in Figma and a new clip.
//   shots   {name: [from, to]} in clip seconds. Each plays with its line and
//           holds its last frame until the line ends.
//   views   {name: [[at, x, y, width, ms], ...]}: camera moves, `at` seconds
//           into the shot, to that part of the clip (1440 units wide, 16:9).
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.join(here, '..');

export async function setup(d) {
  const clip = JSON.parse(fs.readFileSync(path.join(root, 'figma', 'clip.json'), 'utf8'));
  const dir = path.join(root, 'out', 'export'), slugs = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  if (slugs.length !== 1 || slugs[0] !== clip.export) throw new Error(`the clip shows export ${clip.export}, the page take saved ${slugs.join() || 'none'}`);
  await d.cf().waitForFunction(() => document.querySelector('video').readyState >= 4, undefined, {timeout: 20000});
  await d.cf().evaluate((t) => new Promise((r) => { const v = document.querySelector('video'); v.onseeked = r; v.currentTime = t; }), clip.shots.beside[0]);
  await d.hideCursor();
  return clip;
}

export default async function run(d) {
  const {shots, views} = d.prep;
  // Play a shot; resolves when its last frame is up.
  const play = (name) => d.cf().evaluate(([[from, to], moves]) => new Promise((done) => {
    const v = document.querySelector('video');
    for (const [at, x, y, w, ms] of moves) setTimeout(() => {
      const k = 1440 / w;
      v.style.transition = `transform ${ms}ms cubic-bezier(.45,0,.2,1)`;
      v.style.transform = `translate(${(-x / 14.4) * k}%, ${(-y / 8.1) * k}%) scale(${k})`;
    }, at * 1000);
    const go = () => {
      v.play();
      const tick = () => { if (v.currentTime >= to) { v.pause(); done(); } else requestAnimationFrame(tick); };
      tick();
    };
    if (Math.abs(v.currentTime - from) < 0.05) go();
    else { v.onseeked = () => { v.onseeked = null; go(); }; v.currentTime = from; }
  }), [shots[name], views[name] || []]);
  for (const [id, shot] of [['f1', 'beside'], ['f2', 'layers'], ['f3', 'padding'], ['f4', 'colour'], ['f5', 'notes']]) {
    d.beat(shot);
    const said = d.say(id, {wait: false, breathMs: 260}), played = play(shot);
    await Promise.all([said, played]);
  }
  d.beat('free');
  const last = d.say('f6', {wait: false, breathMs: 0});
  await play('end');
  await last;
  d.mark('tagline');
  await d.sleep(700);
}
