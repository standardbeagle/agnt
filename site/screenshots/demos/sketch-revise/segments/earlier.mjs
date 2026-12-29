// The cut back from the cold open: the same page before anything was drawn or
// built, with a small label, so the empty page reads as "earlier".
import fs from 'node:fs';
import {reload} from './ai.mjs';
import {seed} from '../seed.mjs';
import {closePanel, sayOver} from './hand.mjs';

export async function setup(d) {
  seed();
  await reload(d);
  await closePanel(d);
  await d.sleep(400);
}

export default async function run(d) {
  if (await d.cf().evaluate(() => !!document.querySelector('.work'))) throw new Error('the page is not empty');
  const HOOK = JSON.parse(fs.readFileSync(new URL('../demo.json', import.meta.url), 'utf8')).segments[0].dur;
  await d.badge('Earlier', '', {mode: 'stamp', at: 'middle', holdMs: 2200, sfx: false});
  // The hook's line runs on into this segment: start after it, never over it.
  await d.sleep(Math.max(300, (0.4 + d.sayDurs.n1 - HOOK) * 1000 + 350));
  const vo1b = sayOver(d, 'n1b');
  await vo1b.at("so it's all about", 0);
  await d.focus('.stats', {scale: 1.05, ms: 3400}); // more would crop "House 3"
  await vo1b.at("And there's a big", 300);
  await d.unfocus({ms: 1200});
  await vo1b;
  d.mark('cut');
  await d.sleep(500);
}
