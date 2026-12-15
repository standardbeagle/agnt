// The cut back from the cold open: the same page before anything was drawn or
// built, with a small label, so the empty page reads as "earlier".
import {reload} from './ai.mjs';
import {seed} from '../seed.mjs';
import {closePanel} from './hand.mjs';

export async function setup(d) {
  seed();
  await reload(d);
  await closePanel(d);
  await d.sleep(400);
}

export default async function run(d) {
  if (await d.cf().evaluate(() => !!document.querySelector('.work'))) throw new Error('the page is not empty');
  await d.badge('Earlier', '', {mode: 'stamp', at: 'middle', holdMs: 1400, sfx: false});
  await d.sleep(1100);
  d.mark('cut');
  await d.sleep(500);
}
